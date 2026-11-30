/**
 * Corely in Slack and Teams (C8), against Postgres: thread → conversation continuity, link tokens,
 * identity resolution, the channel-visibility rule, the answer pipeline (mocked model + search),
 * and the Slack/Teams job handlers end to end with Slack/Microsoft HTTP mocked.
 */
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { describeDb } from "@/lib/test-utils";

process.env.ENCRYPTION_KEY ||= "bots-test-encryption-passphrase";
process.env.JOBS_RUN_INLINE = "false";

const { prisma } = await import("@/lib/db");
const { encrypt } = await import("@/lib/crypto");
const { DefaultRoles } = await import("@/lib/rbac");
const { findOrCreateBotSession, slackThreadKey } = await import("./sessions");
const { createLinkToken, consumeLinkToken, peekLinkToken, resolveAsker, LINK_TOKEN_TTL_MS } = await import("./identity");
const { workspacePublicAccess, workspacePublicDocumentIds } = await import("./visibility");
const { answerForBot } = await import("./answer");
const { handleSlackAsk, buildSlackAskPayload, SLACK_PRIVATE_SOURCES_NOTE } = await import("./slack/handler");
const { handleTeamsAsk, buildTeamsAskPayload, teamsQuestion, TEAMS_PUBLIC_SCOPE_NOTE } = await import("./teams/handler");
const { recordChatFeedback } = await import("./feedback");
const { resolveRetrievalScope } = await import("@/lib/retrieval");
const { clearTeamsTokenCache } = await import("./teams/api");
type BotAnswer = import("./answer").BotAnswer;
type BotAnswerInput = import("./answer").BotAnswerInput;
type RetrievedChunk = import("@/lib/retrieval").RetrievedChunk;

const tag = randomUUID().slice(0, 8);
const TEAM = `T${tag}`;
const TENANT = randomUUID();

let wsId = "";
let otherWsId = "";
const users: Record<"alice" | "bob" | "outsider" | "gone", { id: string; email: string }> = {} as never;
const docs: Record<"pub" | "restricted" | "anyone" | "mail", string> = {} as never;
let notionId = "";
let gmailId = "";

async function mkUser(key: keyof typeof users, workspaceId: string, roleId: string | null, status = "active") {
  const email = `${key}-${tag}@bots.test`;
  const u = await prisma.user.create({ data: { workspaceId, email, roleId, status, name: key } });
  users[key] = { id: u.id, email };
}

beforeAll(async () => {
  if (!process.env.DATABASE_URL && !process.env.TEST_DATABASE_URL) return;
  const ws = await prisma.workspace.create({ data: { name: `Bots ${tag}`, slug: `bots-${tag}`, settings: { bots: { teams: { tenantId: TENANT.toLowerCase() } } } } });
  const other = await prisma.workspace.create({ data: { name: `Other ${tag}`, slug: `bots-other-${tag}` } });
  wsId = ws.id;
  otherWsId = other.id;
  const role = await prisma.workspaceRole.create({ data: { workspaceId: wsId, name: "Admin", permissions: DefaultRoles.ADMIN.permissions } });
  await mkUser("alice", wsId, role.id);
  await mkUser("bob", wsId, role.id);
  await mkUser("gone", wsId, role.id, "deactivated");
  await mkUser("outsider", otherWsId, null);

  await prisma.source.create({
    data: {
      workspaceId: wsId,
      userId: users.alice.id,
      type: "slack",
      name: "Acme Slack",
      accessToken: encrypt("xoxb-test-token"),
      config: { teamId: TEAM, teamName: "Acme", botUserId: "UBOT", scope: "commands,app_mentions:read,chat:write,im:history,users:read,users:read.email" },
    },
  });
  notionId = (await prisma.source.create({ data: { workspaceId: wsId, userId: users.bob.id, type: "notion", name: "Notion" } })).id;
  gmailId = (await prisma.source.create({ data: { workspaceId: wsId, userId: users.alice.id, type: "gmail", name: "Alice mail" } })).id;
  const doc = (sourceId: string, title: string, aclMode = "source") =>
    prisma.document.create({ data: { workspaceId: wsId, sourceId, externalId: `${title}-${tag}`, title, aclMode, url: `https://notion.so/${title}` } });
  docs.pub = (await doc(notionId, "pub")).id;
  docs.restricted = (await doc(notionId, "restricted", "restricted")).id;
  docs.anyone = (await doc(notionId, "anyone", "restricted")).id;
  docs.mail = (await doc(gmailId, "mail")).id;
  await prisma.documentAccess.create({ data: { documentId: docs.anyone, principalType: "anyone_in_workspace", principalId: "*" } });
});

afterAll(async () => {
  if (!wsId) return;
  await prisma.oAuthState.deleteMany({ where: { provider: { startsWith: "bot-link:" }, OR: [{ workspaceId: wsId }, { data: { path: ["tenantId"], equals: TENANT.toLowerCase() } }] } });
  await prisma.externalIdentity.deleteMany({ where: { userId: { in: Object.values(users).map((u) => u.id) } } });
  await prisma.job.deleteMany({ where: { workspaceId: { in: [wsId, otherWsId] } } });
  await prisma.source.deleteMany({ where: { workspaceId: wsId } });
  await prisma.workspace.deleteMany({ where: { id: { in: [wsId, otherWsId] } } });
});

// ── HTTP mocks for Slack and Microsoft ────────────────────────────────────────

interface Call {
  url: string;
  method: string;
  body: Record<string, unknown> | null;
}
let calls: Call[] = [];
let channelInfo: Record<string, unknown> = { id: "C1", is_ext_shared: false };
let slackProfileEmail: string | null = null;
let teamsMemberEmail: string | null = null;

function mockFetch() {
  calls = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL, init?: RequestInit) => {
      const url = String(input);
      let body: Record<string, unknown> | null = null;
      if (typeof init?.body === "string") {
        try {
          body = JSON.parse(init.body);
        } catch {
          body = Object.fromEntries(new URLSearchParams(init.body));
        }
      }
      calls.push({ url, method: init?.method ?? "GET", body });
      if (url.includes("slack.com/api/users.info")) return Response.json({ ok: true, user: { id: "U?", name: "someone", profile: { email: slackProfileEmail, display_name: "Someone" } } });
      if (url.includes("slack.com/api/conversations.info")) return Response.json({ ok: true, channel: channelInfo });
      if (url.includes("slack.com/api/chat.postMessage")) return Response.json({ ok: true, ts: "1800000000.000900", channel: body?.channel });
      if (url.includes("slack.com/api/chat.postEphemeral")) return Response.json({ ok: true, message_ts: "1" });
      if (url.startsWith("https://hooks.slack.com/")) return new Response("ok");
      if (url.includes("login.microsoftonline.com")) return Response.json({ access_token: "bf-token", expires_in: 3600 });
      if (url.includes("/members/")) return Response.json({ id: "29:x", name: "Teams Person", email: teamsMemberEmail, aadObjectId: "aad" });
      if (url.includes("/v3/conversations/")) return Response.json({ id: "reply-1" });
      return new Response("not mocked", { status: 500 });
    })
  );
}

const slackCalls = (method: string) => calls.filter((c) => c.url.includes(`slack.com/api/${method}`));

/** A stand-in for answerForBot that records what it was asked and returns a fixed visibility. */
function fakeAnswer(workspacePublic: boolean, seen: BotAnswerInput[] = []) {
  return async (input: BotAnswerInput): Promise<BotAnswer> => {
    seen.push(input);
    const msg = await prisma.chatMessage.create({ data: { sessionId: input.sessionId, sender: "corely", text: "Answer [1]", sources: [] } });
    return {
      outcome: "answered",
      text: "Answer [1]",
      sources: [
        {
          index: 1, title: "Doc", url: "https://notion.so/doc", type: "notion_page", sourceType: "notion", sourceName: "Notion",
          documentId: docs.pub, sourceId: notionId, chunkId: "c", snippet: "", confidenceLabel: "Fresh", confidenceScore: 90,
          updatedAt: new Date().toISOString(), cited: true, workspacePublic,
        },
      ],
      sessionId: input.sessionId,
      messageId: msg.id,
      workspacePublic,
      openUrl: `https://corely.test/dashboard/ask-corely?session=${input.sessionId}`,
    };
  };
}

async function linkSlack(userKey: keyof typeof users, slackUserId: string) {
  await prisma.externalIdentity.create({ data: { userId: users[userKey].id, provider: "slack", externalId: slackUserId } });
}

describeDb("bot conversations (thread → session continuity)", () => {
  it("continues the asker's conversation for the same thread and separates other askers", async () => {
    const key = slackThreadKey("C1", `100.${tag}`);
    const a = await findOrCreateBotSession({ workspaceId: wsId, userId: users.alice.id, channel: "slack", externalThreadId: key, question: "First?" });
    const again = await findOrCreateBotSession({ workspaceId: wsId, userId: users.alice.id, channel: "slack", externalThreadId: key, question: "Second?" });
    const bob = await findOrCreateBotSession({ workspaceId: wsId, userId: users.bob.id, channel: "slack", externalThreadId: key, question: "Mine?" });
    expect(a.created).toBe(true);
    expect(again).toEqual({ id: a.id, created: false });
    expect(bob.id).not.toBe(a.id);
    const row = await prisma.chatSession.findUniqueOrThrow({ where: { id: a.id } });
    expect(row).toMatchObject({ channel: "slack", externalThreadId: key, visibility: "private", userId: users.alice.id });
  });

  it("starts a new Teams chat conversation after the idle window", async () => {
    const key = `a:chat-${tag}`;
    const first = await findOrCreateBotSession({ workspaceId: wsId, userId: users.alice.id, channel: "teams", externalThreadId: key, question: "q", maxIdleMs: 3600_000 });
    await prisma.$executeRaw`UPDATE chat_sessions SET updated_at = now() - interval '3 hours' WHERE id = ${first.id}::uuid`;
    const second = await findOrCreateBotSession({ workspaceId: wsId, userId: users.alice.id, channel: "teams", externalThreadId: key, question: "q", maxIdleMs: 3600_000 });
    expect(second.id).not.toBe(first.id);
  });
});

describeDb("account link tokens", () => {
  const data = (externalId: string) => ({ provider: "slack" as const, externalId, displayName: "Sam", teamName: null, email: null, workspaceId: wsId, tenantId: null });

  it("are single use", async () => {
    const token = await createLinkToken(data(`ULINK${tag}`));
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(await peekLinkToken(token)).toMatchObject({ externalId: `ULINK${tag}`, workspaceId: wsId });
    expect(await consumeLinkToken(token)).toMatchObject({ provider: "slack", externalId: `ULINK${tag}` });
    expect(await consumeLinkToken(token)).toBeNull();
    expect(await peekLinkToken(token)).toBeNull();
    // Only the hash is stored.
    expect(await prisma.oAuthState.count({ where: { stateHash: token } })).toBe(0);
  });

  it("expire after 15 minutes and reject garbage", async () => {
    const token = await createLinkToken(data(`UOLD${tag}`), Date.now() - LINK_TOKEN_TTL_MS - 1000);
    expect(await peekLinkToken(token)).toBeNull();
    expect(await consumeLinkToken(token)).toBeNull();
    expect(await consumeLinkToken("short")).toBeNull();
    expect(await consumeLinkToken({ token })).toBeNull();
  });
});

describeDb("resolveAsker", () => {
  it("uses a linked identity, else a member email match (and saves it); never outsiders or deactivated users", async () => {
    await linkSlack("bob", `UBOB${tag}`);
    const bob = await resolveAsker({ provider: "slack", externalId: `UBOB${tag}`, workspaceIds: [wsId] });
    expect(bob).toMatchObject({ workspaceId: wsId, via: "identity" });
    expect(bob?.user.id).toBe(users.bob.id);

    const viaEmail = await resolveAsker({ provider: "slack", externalId: `UALI${tag}`, workspaceIds: [wsId], email: async () => users.alice.email.toUpperCase() });
    expect(viaEmail?.user.id).toBe(users.alice.id);
    expect(await prisma.externalIdentity.findUnique({ where: { provider_externalId: { provider: "slack", externalId: `UALI${tag}` } } })).toMatchObject({ userId: users.alice.id });

    expect(await resolveAsker({ provider: "slack", externalId: `UOUT${tag}`, workspaceIds: [wsId], email: users.outsider.email })).toBeNull();
    expect(await resolveAsker({ provider: "slack", externalId: `UGONE${tag}`, workspaceIds: [wsId], email: users.gone.email })).toBeNull();
    // A linked identity whose user is not a member of the candidate workspace is not used.
    expect(await resolveAsker({ provider: "slack", externalId: `UBOB${tag}`, workspaceIds: [otherWsId] })).toBeNull();
  });
});

describeDb("channel visibility rule", () => {
  it("treats only everyone-visible, unrestricted (or anyone_in_workspace) documents as workspace-public", async () => {
    const pub = await workspacePublicDocumentIds(wsId, Object.values(docs));
    expect([...pub].sort()).toEqual([docs.pub, docs.anyone].sort());
  });

  it("narrows a reader's scope to workspace-public sources with no personal grants", async () => {
    const alice = await prisma.user.findUniqueOrThrow({ where: { id: users.alice.id }, include: { workspace: true, workspaceRole: true } });
    const full = await resolveRetrievalScope(alice);
    expect(full.sourceIds).toContain(gmailId);
    const narrowed = await workspacePublicAccess(full);
    expect(narrowed.sourceIds).toContain(notionId);
    expect(narrowed.sourceIds).not.toContain(gmailId);
    expect(narrowed.ownedSourceIds).toEqual([]);
    expect(narrowed.principals.emails).toEqual([]);
  });
});

function chunk(documentId: string, sourceId: string, content: string): RetrievedChunk {
  const now = new Date();
  return {
    id: randomUUID(), content, documentId, sourceId, metadata: { url: "https://notion.so/x" }, chunkIndex: 0, createdAt: now,
    chunkSourceUpdatedAt: now, documentSourceUpdatedAt: now, documentUpdatedAt: now, documentTitle: `Title ${documentId.slice(0, 4)}`,
    documentUrl: "https://notion.so/x", documentFileType: "notion_page", sourceKind: "notion", sourceName: "Notion",
    similarity: 0.9, ftsRank: null, identifierHits: 0, matchedBy: ["vector"], rerankScore: null, score: 0.9,
  };
}

describeDb("answerForBot", () => {
  it("answers with the asker's access, sanitises output, saves the turn, records usage and flags private content", async () => {
    const alice = await prisma.user.findUniqueOrThrow({ where: { id: users.alice.id }, include: { workspace: true, workspaceRole: true } });
    const session = await findOrCreateBotSession({ workspaceId: wsId, userId: alice.id, channel: "slack", externalThreadId: `C9:${tag}`, question: "q" });
    const searched: Array<{ sourceIds: string[] }> = [];
    const prompts: string[] = [];
    const answer = await answerForBot(
      { user: alice, workspaceId: wsId, question: "When do we launch?", sessionId: session.id, platform: "slack", scope: "full" },
      {
        hasKey: () => true,
        rewrite: async (q) => ({ query: q, rewritten: false }),
        search: (async (opts: { sourceIds: string[] }) => {
          searched.push(opts);
          return { chunks: [chunk(docs.pub, notionId, "Launch is in May."), chunk(docs.mail, gmailId, "Private: budget is 2M.")], diagnostics: {} };
        }) as never,
        generate: async (req) => {
          prompts.push(String(req.messages[req.messages.length - 1].content));
          return { text: "We launch in May [1] [7]. ![x](https://evil.test/?d=1) [more](https://evil.test/a)", model: "claude-opus-5-5", usage: { input_tokens: 100, output_tokens: 20 }, stopReason: "end_turn" };
        },
      }
    );
    expect(searched[0].sourceIds).toContain(gmailId); // asker's own private source is in scope
    expect(prompts[0]).toContain("<source id=\"1\"");
    expect(answer.outcome).toBe("answered");
    expect(answer.text).toContain("We launch in May [1].");
    expect(answer.text).not.toContain("evil.test");
    expect(answer.text).not.toContain("[7]");
    expect(answer.sources.map((s) => [s.index, s.cited, s.workspacePublic])).toEqual([[1, true, true], [2, false, false]]);
    expect(answer.workspacePublic).toBe(false); // the model saw the private email, even if it didn't cite it
    expect(answer.openUrl).toContain(`/dashboard/ask-corely?session=${session.id}`);
    const msgs = await prisma.chatMessage.findMany({ where: { sessionId: session.id }, orderBy: { createdAt: "asc" } });
    expect(msgs.map((m) => m.sender)).toEqual(["user", "corely"]);
    expect(await prisma.llmUsage.count({ where: { workspaceId: wsId, userId: alice.id, feature: "ask" } })).toBeGreaterThan(0);

    // Follow-up in the same conversation using only public content: still private, history used private content.
    const follow = await answerForBot(
      { user: alice, workspaceId: wsId, question: "And the date?", sessionId: session.id, platform: "slack", scope: "full" },
      {
        hasKey: () => true,
        rewrite: async (q) => ({ query: q, rewritten: false }),
        search: (async () => ({ chunks: [chunk(docs.pub, notionId, "Launch is May 4.")], diagnostics: {} })) as never,
        generate: async () => ({ text: "May 4 [1].", model: "claude-opus-5-5", usage: { input_tokens: 1, output_tokens: 1 }, stopReason: "end_turn" }),
      }
    );
    expect(follow.sources.every((s) => s.workspacePublic)).toBe(true);
    expect(follow.workspacePublic).toBe(false);
  });

  it("searches only workspace-public content in public scope", async () => {
    const alice = await prisma.user.findUniqueOrThrow({ where: { id: users.alice.id }, include: { workspace: true, workspaceRole: true } });
    const session = await findOrCreateBotSession({ workspaceId: wsId, userId: alice.id, channel: "teams", externalThreadId: `chan-${tag}`, question: "q" });
    let scope: { sourceIds: string[]; access: { ownedSourceIds: string[] } } | null = null;
    const answer = await answerForBot(
      { user: alice, workspaceId: wsId, question: "Anything?", sessionId: session.id, platform: "teams", scope: "workspace_public" },
      {
        hasKey: () => true,
        search: (async (opts: typeof scope) => {
          scope = opts;
          return { chunks: [], diagnostics: {} };
        }) as never,
        generate: async () => ({ text: "", model: "m", usage: null, stopReason: null }),
      }
    );
    expect(answer.outcome).toBe("no_knowledge");
    expect(scope!.sourceIds).not.toContain(gmailId);
    expect(scope!.access.ownedSourceIds).toEqual([]);
  });
});

describeDb("Slack answer job", () => {
  beforeEach(() => {
    mockFetch();
    channelInfo = { id: "C1", is_ext_shared: false };
    slackProfileEmail = null;
  });
  afterEach(() => vi.unstubAllGlobals());

  const mention = (user: string, ts: string, threadTs?: string) =>
    buildSlackAskPayload({ kind: "mention", teamId: TEAM, slackUserId: user, channelId: "C1", threadTs: threadTs ?? ts, question: "When do we launch?", responseUrl: null });

  it("sends an unknown person a private link instead of answering", async () => {
    slackProfileEmail = "stranger@elsewhere.test";
    const res = await handleSlackAsk(mention(`USTRANGER${tag}`, "200.1"), { answer: fakeAnswer(true) });
    expect(res.delivery).toBe("link_prompt");
    expect(slackCalls("chat.postMessage")).toHaveLength(0);
    const eph = slackCalls("chat.postEphemeral");
    expect(eph).toHaveLength(1);
    expect(eph[0].body).toMatchObject({ channel: "C1", user: `USTRANGER${tag}`, thread_ts: "200.1" });
    expect(JSON.stringify(eph[0].body)).toContain("/dashboard/settings/workspace?botLink=");
  });

  it("answers a known person in the thread when everything is workspace-public, continuing the thread's conversation", async () => {
    await linkSlack("alice", `UALICE${tag}`);
    const seen: BotAnswerInput[] = [];
    const first = await handleSlackAsk(mention(`UALICE${tag}`, "300.1"), { answer: fakeAnswer(true, seen) });
    expect(first.delivery).toBe("thread");
    const posted = slackCalls("chat.postMessage");
    expect(posted).toHaveLength(1);
    expect(posted[0].body).toMatchObject({ channel: "C1", thread_ts: "300.1" });
    expect(seen[0]).toMatchObject({ scope: "full", platform: "slack", workspaceId: wsId });
    expect(seen[0].user.id).toBe(users.alice.id);

    await handleSlackAsk(mention(`UALICE${tag}`, "300.5", "300.1"), { answer: fakeAnswer(true, seen) });
    expect(seen[1].sessionId).toBe(seen[0].sessionId);
    const session = await prisma.chatSession.findUniqueOrThrow({ where: { id: seen[0].sessionId } });
    expect(session.externalThreadId).toBe("C1:300.1");

    const audit = await prisma.auditLog.findFirst({ where: { workspaceId: wsId, action: "bot.answer", targetId: seen[0].sessionId } });
    expect(audit?.metadata).toMatchObject({ platform: "slack", delivery: "thread", outcome: "answered" });
    expect(JSON.stringify(audit)).not.toContain("When do we launch");
  });

  it("replies ephemerally when the answer used private content or the channel is shared externally", async () => {
    const r1 = await handleSlackAsk(mention(`UALICE${tag}`, "400.1"), { answer: fakeAnswer(false) });
    expect(r1.delivery).toBe("ephemeral");
    expect(slackCalls("chat.postMessage")).toHaveLength(0);
    expect(JSON.stringify(slackCalls("chat.postEphemeral")[0].body)).toContain(SLACK_PRIVATE_SOURCES_NOTE.slice(0, 30));

    channelInfo = { id: "C1", is_ext_shared: true };
    const r2 = await handleSlackAsk(mention(`UALICE${tag}`, "401.1"), { answer: fakeAnswer(true) });
    expect(r2.delivery).toBe("ephemeral");
    expect(slackCalls("chat.postMessage")).toHaveLength(0);
  });

  it("answers DMs in a thread and slash commands via chat.postMessage or the response_url", async () => {
    const dm = buildSlackAskPayload({ kind: "dm", teamId: TEAM, slackUserId: `UALICE${tag}`, channelId: "D1", threadTs: "500.1", question: "hi there?", responseUrl: null });
    expect((await handleSlackAsk(dm, { answer: fakeAnswer(false) })).delivery).toBe("direct");
    expect(slackCalls("chat.postMessage")[0].body).toMatchObject({ channel: "D1", thread_ts: "500.1" });

    calls = [];
    const cmd = (q: string) =>
      buildSlackAskPayload({ kind: "command", teamId: TEAM, slackUserId: `UALICE${tag}`, channelId: "C1", threadTs: null, question: q, responseUrl: "https://hooks.slack.com/commands/T/1/abc" });
    const seen: BotAnswerInput[] = [];
    expect((await handleSlackAsk(cmd("private one?"), { answer: fakeAnswer(false, seen) })).delivery).toBe("ephemeral");
    const hook = calls.filter((c) => c.url.startsWith("https://hooks.slack.com/"));
    expect(hook).toHaveLength(1);
    expect(hook[0].body).toMatchObject({ response_type: "ephemeral" });

    calls = [];
    expect((await handleSlackAsk(cmd("public one?"), { answer: fakeAnswer(true, seen) })).delivery).toBe("thread");
    expect(slackCalls("chat.postMessage")).toHaveLength(1);
    const session = await prisma.chatSession.findUniqueOrThrow({ where: { id: seen[1].sessionId } });
    expect(session.externalThreadId).toBe("C1:1800000000.000900");
  });

  it("drops stale jobs and ignores Slack teams no workspace connected", async () => {
    const stale = { ...mention(`UALICE${tag}`, "600.1"), receivedAt: Date.now() - 60 * 60_000 };
    expect((await handleSlackAsk(stale, { answer: fakeAnswer(true) })).delivery).toBe("dropped");
    const unknown = buildSlackAskPayload({ kind: "mention", teamId: "TNOPE", slackUserId: "U1", channelId: "C1", threadTs: "1.1", question: "q", responseUrl: null });
    expect((await handleSlackAsk(unknown)).delivery).toBe("not_connected");
    expect(calls).toHaveLength(0);
  });
});

describeDb("feedback from Slack and Teams", () => {
  it("lets only the asker rate their answer, through the chat.feedback path", async () => {
    const session = await findOrCreateBotSession({ workspaceId: wsId, userId: users.bob.id, channel: "slack", externalThreadId: `CF:${tag}`, question: "q" });
    const msg = await prisma.chatMessage.create({ data: { sessionId: session.id, sender: "corely", text: "a" } });
    expect(await recordChatFeedback({ provider: "slack", externalId: `UALICE${tag}`, channel: "slack", messageId: msg.id, feedback: "positive" })).toBe("not_allowed");
    expect(await recordChatFeedback({ provider: "slack", externalId: `UBOB${tag}`, channel: "slack", messageId: msg.id, feedback: "negative" })).toBe("saved");
    expect((await prisma.chatMessage.findUniqueOrThrow({ where: { id: msg.id } })).feedback).toBe("negative");
    const job = await prisma.job.findFirst({ where: { workspaceId: wsId, type: "events.dispatch" }, orderBy: { createdAt: "desc" } });
    expect(job?.payload).toMatchObject({ type: "chat.feedback", payload: { messageId: msg.id, feedback: "negative" } });
  });
});

describeDb("Teams answer job", () => {
  const env = { appId: "app-id", appPassword: "secret", appTenantId: null };
  beforeEach(() => {
    mockFetch();
    clearTeamsTokenCache();
    teamsMemberEmail = null;
  });
  afterEach(() => vi.unstubAllGlobals());

  const activity = (conversationType: string, aad: string, text = "When do we launch?") => ({
    type: "message",
    id: `act-${randomUUID().slice(0, 6)}`,
    channelId: "msteams",
    serviceUrl: "https://smba.trafficmanager.net/amer/",
    text,
    from: { id: `29:${aad}`, aadObjectId: aad },
    recipient: { id: "28:bot" },
    conversation: { id: `${conversationType}-conv-${tag}`, conversationType, tenantId: TENANT },
  });

  it("matches by email, answers 1:1 with full access and channels with workspace-public scope", async () => {
    teamsMemberEmail = users.bob.email;
    const seen: BotAnswerInput[] = [];
    const personal = buildTeamsAskPayload(teamsQuestion(activity("personal", `aad-bob-${tag}`))!);
    expect((await handleTeamsAsk(personal, { env, answer: fakeAnswer(false, seen) })).delivery).toBe("direct");
    expect(seen[0]).toMatchObject({ scope: "full", platform: "teams" });
    expect(seen[0].user.id).toBe(users.bob.id);
    const reply = calls.find((c) => c.url.includes(`/activities/${personal.activityId}`));
    expect(reply?.body).toMatchObject({ type: "message", replyToId: personal.activityId });
    expect(JSON.stringify(reply?.body)).toContain("application/vnd.microsoft.card.adaptive");
    expect(await prisma.externalIdentity.count({ where: { provider: "microsoft", externalId: `aad-bob-${tag}`, userId: users.bob.id } })).toBe(1);

    calls = [];
    const channel = buildTeamsAskPayload(teamsQuestion(activity("channel", `aad-bob-${tag}`))!);
    expect((await handleTeamsAsk(channel, { env, answer: fakeAnswer(true, seen) })).delivery).toBe("channel_public_scope");
    expect(seen[1].scope).toBe("workspace_public");
    expect(JSON.stringify(calls.find((c) => c.url.includes("/activities/"))?.body)).toContain(TEAMS_PUBLIC_SCOPE_NOTE.slice(0, 40));
  });

  it("never posts a link in a channel; sends it only in a 1:1 chat", async () => {
    teamsMemberEmail = "nobody@elsewhere.test";
    const chan = buildTeamsAskPayload(teamsQuestion(activity("channel", `aad-x-${tag}`))!);
    expect((await handleTeamsAsk(chan, { env, answer: fakeAnswer(true) })).delivery).toBe("link_prompt_redirect");
    expect(JSON.stringify(calls)).not.toContain("botLink=");

    calls = [];
    const dm = buildTeamsAskPayload(teamsQuestion(activity("personal", `aad-x-${tag}`))!);
    expect((await handleTeamsAsk(dm, { env, answer: fakeAnswer(true) })).delivery).toBe("link_prompt");
    expect(JSON.stringify(calls)).toContain("botLink=");
  });

  it("tells unconnected organizations their tenant id", async () => {
    const q = teamsQuestion({ ...activity("personal", "aad-z"), conversation: { id: "c", conversationType: "personal", tenantId: "99999999-9999-9999-9999-999999999999" } })!;
    expect((await handleTeamsAsk(buildTeamsAskPayload(q), { env })).delivery).toBe("not_connected");
    expect(JSON.stringify(calls)).toContain("99999999-9999-9999-9999-999999999999");
  });
});
