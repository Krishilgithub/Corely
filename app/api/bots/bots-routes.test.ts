/**
 * Routes for Noviant in Slack and Teams (C8): Slack signature + timestamp window, the slash-command
 * ack → queued job flow, interactivity feedback, the Teams endpoint's JWT check, account linking
 * and the settings API.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { createHmac, randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import { exportJWK, generateKeyPair, SignJWT, type CryptoKey } from "jose";
import { describeDb } from "@/lib/test-utils";

vi.mock("@/lib/auth-server", async () => (await import("@/lib/test-access-fixtures")).authMock);

process.env.ENCRYPTION_KEY ||= "bots-route-test-passphrase";
process.env.JOBS_RUN_INLINE = "false";
const SECRET = "slack-signing-secret-for-bot-tests";
const APP_ID = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
const saved = { slack: process.env.SLACK_SIGNING_SECRET, appId: process.env.MICROSOFT_APP_ID, pw: process.env.MICROSOFT_APP_PASSWORD };
process.env.SLACK_SIGNING_SECRET = SECRET;

const { prisma } = await import("@/lib/db");
const { encrypt, decrypt } = await import("@/lib/crypto");
const { DefaultRoles } = await import("@/lib/rbac");
const { actAs } = await import("@/lib/test-access-fixtures");
const { createLinkToken } = await import("@/lib/bots/identity");
const commands = await import("./slack/commands/route");
const interactivity = await import("./slack/interactivity/route");
const teams = await import("./teams/messages/route");
const link = await import("./link/route");
const preview = await import("./link/preview/route");
const settings = await import("./route");

afterAll(() => {
  process.env.SLACK_SIGNING_SECRET = saved.slack;
  process.env.MICROSOFT_APP_ID = saved.appId;
  process.env.MICROSOFT_APP_PASSWORD = saved.pw;
});

function slackRequest(path: string, raw: string, options: { secret?: string; timestamp?: number; signature?: string } = {}) {
  const timestamp = options.timestamp ?? Math.floor(Date.now() / 1000);
  const signature = options.signature ?? `v0=${createHmac("sha256", options.secret ?? SECRET).update(`v0:${timestamp}:${raw}`).digest("hex")}`;
  return new NextRequest(`http://test${path}`, {
    method: "POST",
    body: raw,
    headers: { "content-type": "application/x-www-form-urlencoded", "x-slack-request-timestamp": String(timestamp), "x-slack-signature": signature },
  });
}

const commandBody = (fields: Record<string, string>) =>
  new URLSearchParams({ command: "/noviant", user_id: "U1", channel_id: "C1", response_url: "https://hooks.slack.com/commands/T/1/x", ...fields }).toString();

describe("Slack request verification (no database)", () => {
  it("rejects bad signatures, other secrets and timestamps outside the 5-minute window", async () => {
    const raw = commandBody({ team_id: "T1", text: "hi" });
    expect((await commands.POST(slackRequest("/api/bots/slack/commands", raw, { signature: "v0=deadbeef" }))).status).toBe(401);
    expect((await commands.POST(slackRequest("/api/bots/slack/commands", raw, { secret: "other" }))).status).toBe(401);
    expect((await commands.POST(slackRequest("/api/bots/slack/commands", raw, { timestamp: Math.floor(Date.now() / 1000) - 301 }))).status).toBe(401);
    expect((await commands.POST(slackRequest("/api/bots/slack/commands", raw, { timestamp: Math.floor(Date.now() / 1000) + 400 }))).status).toBe(401);
    expect((await interactivity.POST(slackRequest("/api/bots/slack/interactivity", "payload=%7B%7D", { signature: "v0=00" }))).status).toBe(401);
  });

  it("refuses when Slack is not configured, answers ssl_check and help without queueing", async () => {
    delete process.env.SLACK_SIGNING_SECRET;
    try {
      expect((await commands.POST(slackRequest("/api/bots/slack/commands", commandBody({ team_id: "T1" })))).status).toBe(503);
    } finally {
      process.env.SLACK_SIGNING_SECRET = SECRET;
    }
    expect((await commands.POST(slackRequest("/api/bots/slack/commands", "ssl_check=1&token=x"))).status).toBe(200);
    const help = await commands.POST(slackRequest("/api/bots/slack/commands", commandBody({ team_id: "T1", text: "help" })));
    expect(await help.json()).toMatchObject({ response_type: "ephemeral", text: expect.stringContaining("/noviant") });
  });

  it("rejects a response_url that is not Slack's", async () => {
    const raw = commandBody({ team_id: "T1", text: "q", response_url: "https://evil.example.com/hook" });
    expect((await commands.POST(slackRequest("/api/bots/slack/commands", raw))).status).toBe(400);
  });
});

// ── Teams JWT, with the Bot Framework metadata served from a local key ──────────

let teamsKey: CryptoKey;
let teamsJwks: object[] = [];
const teamsKid = "local-1";
const SERVICE_URL = "https://smba.trafficmanager.net/amer/";

async function teamsToken(over: { aud?: string; serviceurl?: string } = {}) {
  return new SignJWT({ serviceurl: over.serviceurl ?? SERVICE_URL })
    .setProtectedHeader({ alg: "RS256", kid: teamsKid })
    .setIssuer("https://api.botframework.com")
    .setAudience(over.aud ?? APP_ID)
    .setIssuedAt()
    .setExpirationTime("10m")
    .sign(teamsKey);
}

function teamsRequest(activity: unknown, auth: string | null) {
  return new NextRequest("http://test/api/bots/teams/messages", {
    method: "POST",
    body: JSON.stringify(activity),
    headers: { "content-type": "application/json", ...(auth ? { authorization: auth } : {}) },
  });
}

describe("Teams messaging endpoint (no database)", () => {
  beforeAll(async () => {
    const pair = await generateKeyPair("RS256");
    teamsKey = pair.privateKey;
    teamsJwks = [{ ...(await exportJWK(pair.publicKey)), kid: "local-1", endorsements: ["msteams"] }];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) =>
        String(url).includes("openidconfiguration") ? Response.json({ jwks_uri: "https://login.botframework.com/v1/.well-known/keys" }) : Response.json({ keys: teamsJwks })
      )
    );
  });
  afterAll(() => vi.unstubAllGlobals());

  it("is unavailable without the Azure Bot credentials", async () => {
    delete process.env.MICROSOFT_APP_ID;
    expect((await teams.POST(teamsRequest({}, null))).status).toBe(503);
  });

  it("rejects missing, malformed, foreign-audience and serviceUrl-mismatched tokens", async () => {
    process.env.MICROSOFT_APP_ID = APP_ID;
    process.env.MICROSOFT_APP_PASSWORD = "pw";
    const act = { type: "message", channelId: "msteams", serviceUrl: SERVICE_URL };
    expect((await teams.POST(teamsRequest(act, null))).status).toBe(401);
    expect((await teams.POST(teamsRequest(act, "Bearer nope"))).status).toBe(401);
    expect((await teams.POST(teamsRequest(act, `Bearer ${await teamsToken({ aud: "other-bot" })}`))).status).toBe(401);
    expect((await teams.POST(teamsRequest(act, `Bearer ${await teamsToken({ serviceurl: "https://smba.trafficmanager.net/emea/" })}`))).status).toBe(401);
    // Valid token, but an activity Noviant ignores (conversationUpdate): 200, nothing queued.
    expect((await teams.POST(teamsRequest({ ...act, type: "conversationUpdate" }, `Bearer ${await teamsToken()}`))).status).toBe(200);
  });
});

// ── Database-backed flows ─────────────────────────────────────────────────────

describeDb("bot routes (Postgres)", () => {
  const tag = randomUUID().slice(0, 8);
  const TEAM = `TR${tag}`;
  let wsId = "";
  let otherWsId = "";
  let admin = { id: "" };
  let viewer = { id: "" };
  let outsider = { id: "" };

  beforeAll(async () => {
    const ws = await prisma.workspace.create({ data: { name: `Bot routes ${tag}`, slug: `bot-routes-${tag}` } });
    const other = await prisma.workspace.create({ data: { name: `Bot other ${tag}`, slug: `bot-routes-o-${tag}` } });
    wsId = ws.id;
    otherWsId = other.id;
    const adminRole = await prisma.workspaceRole.create({ data: { workspaceId: wsId, name: "Admin", permissions: DefaultRoles.ADMIN.permissions } });
    const viewerRole = await prisma.workspaceRole.create({ data: { workspaceId: wsId, name: "Viewer", permissions: DefaultRoles.VIEWER.permissions } });
    admin = await prisma.user.create({ data: { workspaceId: wsId, email: `admin-${tag}@botroutes.test`, roleId: adminRole.id } });
    viewer = await prisma.user.create({ data: { workspaceId: wsId, email: `viewer-${tag}@botroutes.test`, roleId: viewerRole.id } });
    outsider = await prisma.user.create({ data: { workspaceId: otherWsId, email: `out-${tag}@botroutes.test` } });
    await prisma.source.create({
      data: { workspaceId: wsId, userId: admin.id, type: "slack", name: "Slack", accessToken: encrypt("xoxb-x"), config: { teamId: TEAM, teamName: "Acme", scope: "chat:write" } },
    });
  });

  afterEach(() => actAs(null));

  afterAll(async () => {
    await prisma.externalIdentity.deleteMany({ where: { userId: { in: [admin.id, viewer.id, outsider.id] } } });
    await prisma.oAuthState.deleteMany({ where: { workspaceId: wsId } });
    await prisma.job.deleteMany({ where: { workspaceId: { in: [wsId, otherWsId] } } });
    await prisma.job.deleteMany({ where: { type: "bots.teams.answer", payload: { path: ["conversationId"], equals: `conv-${tag}` } } });
    await prisma.source.deleteMany({ where: { workspaceId: wsId } });
    await prisma.workspace.deleteMany({ where: { id: { in: [wsId, otherWsId] } } });
  });

  it("acks /noviant within the request and queues the answer with the question encrypted", async () => {
    const res = await commands.POST(slackRequest("/api/bots/slack/commands", commandBody({ team_id: TEAM, text: "What is our launch date?" })));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ response_type: "ephemeral", text: "Looking that up in Noviant…" });
    const job = await prisma.job.findFirstOrThrow({ where: { workspaceId: wsId, type: "bots.slack.answer" } });
    const payload = job.payload as Record<string, unknown>;
    expect(payload).toMatchObject({ kind: "command", teamId: TEAM, slackUserId: "U1", channelId: "C1", responseUrl: "https://hooks.slack.com/commands/T/1/x" });
    expect(JSON.stringify(job.payload)).not.toContain("launch date");
    expect(decrypt(payload.questionEnc as string)).toBe("What is our launch date?");
    expect(job.maxAttempts).toBe(1);
  });

  it("tells people when their Slack workspace isn't connected", async () => {
    const res = await commands.POST(slackRequest("/api/bots/slack/commands", commandBody({ team_id: "TNOWHERE", text: "q" })));
    expect((await res.json()).text).toContain("isn't connected");
  });

  it("records Helpful/Not helpful only from the person who asked", async () => {
    await prisma.externalIdentity.create({ data: { userId: viewer.id, provider: "slack", externalId: `UV${tag}` } });
    const session = await prisma.chatSession.create({ data: { workspaceId: wsId, userId: viewer.id, title: "t", channel: "slack" } });
    const msg = await prisma.chatMessage.create({ data: { sessionId: session.id, sender: "corely", text: "a" } });
    const click = (user: string) =>
      interactivity.POST(
        slackRequest(
          "/api/bots/slack/interactivity",
          new URLSearchParams({ payload: JSON.stringify({ type: "block_actions", user: { id: user }, actions: [{ action_id: "corely_feedback_positive", value: msg.id }] }) }).toString()
        )
      );
    expect((await click("USOMEONEELSE")).status).toBe(200);
    expect((await prisma.chatMessage.findUniqueOrThrow({ where: { id: msg.id } })).feedback).toBeNull();
    expect((await click(`UV${tag}`)).status).toBe(200);
    expect((await prisma.chatMessage.findUniqueOrThrow({ where: { id: msg.id } })).feedback).toBe("positive");
  });

  it("queues a Teams question when the JWT is valid, once per activity", async () => {
    // The endpoint already cached the local key set (served from the stubbed metadata above).
    process.env.MICROSOFT_APP_ID = APP_ID;
    process.env.MICROSOFT_APP_PASSWORD = "pw";
    try {
      const act = {
        type: "message", id: `a-${tag}`, channelId: "msteams", serviceUrl: SERVICE_URL, text: "hello?",
        from: { id: "29:x", aadObjectId: "aad-1" }, recipient: { id: "28:bot" },
        conversation: { id: `conv-${tag}`, conversationType: "personal", tenantId: "t1" },
      };
      expect((await teams.POST(teamsRequest(act, `Bearer ${await teamsToken()}`))).status).toBe(200);
      expect((await teams.POST(teamsRequest(act, `Bearer ${await teamsToken()}`))).status).toBe(200);
      const jobs = await prisma.job.findMany({ where: { type: "bots.teams.answer", payload: { path: ["conversationId"], equals: `conv-${tag}` } } });
      expect(jobs).toHaveLength(1);
      expect(decrypt((jobs[0].payload as { questionEnc: string }).questionEnc)).toBe("hello?");
    } finally {
      delete process.env.MICROSOFT_APP_ID;
    }
  });

  it("links a Slack account once, only for members of the connected workspace, never stealing another's link", async () => {
    const body = (token: string) => new NextRequest("http://test/api/bots/link", { method: "POST", body: JSON.stringify({ token }), headers: { "content-type": "application/json" } });
    const data = (externalId: string) => ({ provider: "slack" as const, externalId, displayName: "Sam", teamName: null, email: null, workspaceId: wsId, tenantId: null });

    actAs(null);
    expect((await link.POST(body("x".repeat(43)))).status).toBe(401);

    const t1 = await createLinkToken(data(`UL${tag}`));
    actAs(outsider);
    expect((await link.POST(body(t1))).status).toBe(403);

    actAs(viewer);
    const pv = await preview.POST(body(t1));
    expect((await pv.json()).data).toMatchObject({ provider: "slack", displayName: "Sam", workspaceName: `Bot routes ${tag}` });
    expect((await link.POST(body(t1))).status).toBe(200);
    expect(await prisma.externalIdentity.count({ where: { provider: "slack", externalId: `UL${tag}`, userId: viewer.id } })).toBe(1);
    expect((await link.POST(body(t1))).status).toBe(410);
    expect(await prisma.auditLog.count({ where: { workspaceId: wsId, action: "bots.identity_link", userId: viewer.id } })).toBe(1);

    const t2 = await createLinkToken(data(`UL${tag}`));
    actAs(admin);
    expect((await link.POST(body(t2))).status).toBe(409);
  });

  it("shows bot status to members and lets only settings managers change it", async () => {
    actAs(viewer);
    const status = await (await settings.GET()).json();
    expect(status.data).toMatchObject({ canManage: false, slack: { configured: true, enabled: true, slashCommand: "/noviant" } });
    expect(status.data.slack.workspaces[0].missingScopes).toContain("commands");
    const patch = (json: unknown) => new NextRequest("http://test/api/bots", { method: "PATCH", body: JSON.stringify(json), headers: { "content-type": "application/json" } });
    expect((await settings.PATCH(patch({ slack: { enabled: false } }))).status).toBe(403);

    actAs(admin);
    expect((await settings.PATCH(patch({ teams: { tenantId: "nope" } }))).status).toBe(400);
    const ok = await settings.PATCH(patch({ slack: { channelReplies: "private" }, teams: { tenantId: "72F988BF-86F1-41AF-91AB-2D7CD011DB47" } }));
    expect(ok.status).toBe(200);
    const ws = await prisma.workspace.findUniqueOrThrow({ where: { id: wsId } });
    expect((ws.settings as { bots: unknown }).bots).toEqual({
      slack: { enabled: true, channelReplies: "private" },
      teams: { enabled: true, tenantId: "72f988bf-86f1-41af-91ab-2d7cd011db47" },
    });
    expect(await prisma.auditLog.count({ where: { workspaceId: wsId, action: "bots.settings_update" } })).toBe(1);
  });
});
