/**
 * Agentic Ask (AI-18): Claude may look things up and PROPOSE actions; a proposal is an Approval the
 * asker confirms later. Mocked Claude (tool_use then end_turn), real database.
 */
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import { describeDb } from "@/lib/test-utils";

process.env.CORELY_RERANK = "off";

const DIM = 1536;
const vec = (d: number) => {
  const v = new Array(DIM).fill(0);
  v[d] = 1;
  return v;
};

type Block = Record<string, unknown>;
const state = {
  user: null as unknown,
  workspace: null as unknown,
  visible: [] as string[],
  rounds: [] as Array<{ text: string; content: Block[]; stop: string }>,
};
const streamCalls: Array<{ system: string; tools?: Array<{ name: string }>; messages: Array<{ role: string; content: unknown }> }> = [];

vi.mock("@/lib/auth-server", () => ({
  auth: vi.fn(async () => {
    if (!state.user) throw new Error("Unauthorized");
    return { user: state.user, workspace: state.workspace };
  }),
}));
vi.mock("@/lib/rate-limit", () => ({ rateLimit: vi.fn(async () => ({ success: true, remaining: 10 })) }));
vi.mock("@/lib/embeddings", () => ({
  EMBEDDING_MODEL: "text-embedding-3-small",
  generateEmbedding: vi.fn(async (text: string) => (/holiday/i.test(text) ? vec(300) : vec(0))),
  isEmbeddingConfigured: () => true,
  toVectorLiteral: (v: number[]) => `[${v.join(",")}]`,
}));
vi.mock("@/lib/source-access", async (orig) => ({ ...(await orig<object>()), getVisibleSourceIds: vi.fn(async () => state.visible) }));
vi.mock("@/lib/anthropic", () => ({
  hasAnthropicKey: () => true,
  anthropic: {
    messages: {
      create: vi.fn(async () => ({ model: "claude-haiku-5-5", stop_reason: "end_turn", usage: { input_tokens: 5, output_tokens: 5 }, content: [{ type: "text", text: "q" }] })),
      parse: vi.fn(async () => { throw new Error("no rerank"); }),
    },
    beta: {
      messages: {
        stream: vi.fn((body: (typeof streamCalls)[number]) => {
          streamCalls.push(JSON.parse(JSON.stringify(body)));
          const round = state.rounds.shift() ?? { text: "Done.", content: [], stop: "end_turn" };
          const usage = { input_tokens: 100, output_tokens: 20, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 };
          const events = [
            { type: "message_start", message: { model: "claude-opus-5-5", usage } },
            { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: round.text } },
            { type: "message_delta", usage: { output_tokens: 20 } },
          ];
          return {
            async *[Symbol.asyncIterator]() {
              for (const e of events) yield e;
            },
            finalMessage: async () => ({ model: "claude-opus-5-5", stop_reason: round.stop, usage, content: [{ type: "text", text: round.text }, ...round.content] }),
            abort: () => {},
          };
        }),
      },
    },
  },
}));

async function readSse(res: Response) {
  const text = await res.text();
  return text
    .split("\n\n")
    .map((l) => l.replace(/^data: /, "").trim())
    .filter((l) => l && l !== "[DONE]")
    .map((l) => JSON.parse(l) as { type: string; [k: string]: unknown });
}

describeDb("POST /api/ask with tools (DB, mocked Claude)", async () => {
  const { prisma } = await import("@/lib/db");
  const { POST } = await import("./route");
  const { DefaultRoles } = await import("@/lib/rbac");
  const tag = randomUUID().slice(0, 8);
  let ws = "";
  let devId = "";
  let viewerId = "";
  let src = "";
  let hidden = "";

  const ask = (body: Record<string, unknown>) =>
    POST(new NextRequest("http://localhost/api/ask", { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json" } }));
  async function actAs(id: string) {
    const user = await prisma.user.findUnique({ where: { id }, include: { workspace: true, workspaceRole: true } });
    state.user = user;
    state.workspace = user!.workspace;
  }

  beforeAll(async () => {
    ws = (await prisma.workspace.create({ data: { name: `AskTools ${tag}`, slug: `ask-tools-${tag}` } })).id;
    const dev = await prisma.workspaceRole.create({ data: { workspaceId: ws, name: "Developer", permissions: [...DefaultRoles.DEVELOPER.permissions] } });
    const view = await prisma.workspaceRole.create({ data: { workspaceId: ws, name: "Viewer", permissions: [...DefaultRoles.VIEWER.permissions] } });
    devId = (await prisma.user.create({ data: { workspaceId: ws, email: `dev-${tag}@example.test`, name: "Dee Dev", role: "member", roleId: dev.id } })).id;
    viewerId = (await prisma.user.create({ data: { workspaceId: ws, email: `view-${tag}@example.test`, role: "member", roleId: view.id } })).id;
    src = (await prisma.source.create({ data: { workspaceId: ws, userId: devId, type: "linear", name: "Linear" } })).id;
    hidden = (await prisma.source.create({ data: { workspaceId: ws, userId: viewerId, type: "gmail", name: "Mail" } })).id;
    const doc = await prisma.document.create({ data: { workspaceId: ws, sourceId: src, externalId: `d-${tag}`, title: "ENG-1 Atlas launch", url: "https://linear.app/acme/issue/ENG-1", sourceUpdatedAt: new Date() } });
    await prisma.document.create({ data: { workspaceId: ws, sourceId: hidden, externalId: `h-${tag}`, title: "Secret salary mail", sourceUpdatedAt: new Date() } });
    const v = `[${vec(0).join(",")}]`;
    await prisma.$executeRaw`INSERT INTO document_chunks (id, workspace_id, document_id, source_id, content, chunk_index, metadata, embedding)
      VALUES (${randomUUID()}::uuid, ${ws}::uuid, ${doc.id}::uuid, ${src}::uuid, ${"[ENG-1]\nAtlas launches in May."}, 0, '{}'::jsonb, ${v}::vector)`;
  });

  beforeEach(async () => {
    streamCalls.length = 0;
    state.rounds = [];
    state.visible = [src];
    await actAs(devId);
  });

  afterAll(async () => {
    await prisma.workspace.delete({ where: { id: ws } }).catch(() => {});
  });

  it("offers propose tools to members with workflows:run, turns a tool call into an Approval card, and never runs it", async () => {
    const session = await prisma.chatSession.create({ data: { workspaceId: ws, userId: devId, visibility: "private", title: "T" } });
    state.rounds = [
      {
        text: "I'll draft that.",
        stop: "tool_use",
        content: [{ type: "tool_use", id: "tu_1", name: "propose_corely_create_memory", input: { title: "Atlas ships in May", content: "Decided in ENG-1.", category: "decision" } }],
      },
      { text: "I proposed a memory; confirm it below.", content: [], stop: "end_turn" },
    ];
    const res = await ask({ question: "Record a decision that Atlas ships in May", sessionId: session.id });
    const events = await readSse(res);

    expect(streamCalls).toHaveLength(2);
    const toolNames = (streamCalls[0].tools ?? []).map((t) => t.name);
    expect(toolNames).toEqual(expect.arrayContaining(["list_recent_documents", "propose_corely_create_memory"]));
    expect(toolNames).not.toContain("propose_slack_post_message"); // Slack not connected
    expect(streamCalls[0].system).toMatch(/only PROPOSE/);
    expect(streamCalls[0].system).toMatch(/Post a Slack message: Connect Slack first/);
    // Round two carries the assistant turn back and the tool result in one user message.
    const msgs = streamCalls[1].messages;
    expect(msgs[msgs.length - 2].role).toBe("assistant");
    const last = msgs[msgs.length - 1] as { role: string; content: Array<{ type: string; tool_use_id: string; content: string }> };
    expect(last.content[0]).toMatchObject({ type: "tool_result", tool_use_id: "tu_1" });
    expect(last.content[0].content).toMatch(/NOT been done/);

    const card = events.find((e) => e.type === "action_proposal")!.proposal as Record<string, unknown>;
    expect(card).toMatchObject({ kind: "ask", actionType: "corely.create_memory", status: "pending", canDecide: true });
    expect(card.summary).toContain("Atlas ships in May");

    const approval = await prisma.approval.findUniqueOrThrow({ where: { id: card.id as string } });
    expect(approval).toMatchObject({ status: "pending", requestedById: devId, runId: null });
    expect(approval.approverIds).toEqual([devId]);
    const saved = await prisma.chatMessage.findFirstOrThrow({ where: { sessionId: session.id, sender: "corely" } });
    expect(approval.chatMessageId).toBe(saved.id);
    // Nothing was executed.
    expect(await prisma.orgMemory.count({ where: { workspaceId: ws } })).toBe(0);
    expect(events.filter((e) => e.type === "text").map((e) => e.text).join("")).toContain("confirm it below");
  });

  it("rejects invalid proposals back to the model instead of creating them", async () => {
    state.rounds = [
      { text: "", stop: "tool_use", content: [{ type: "tool_use", id: "tu_x", name: "propose_corely_create_memory", input: { title: "" } }] },
      { text: "I need a title.", content: [], stop: "end_turn" },
    ];
    const before = await prisma.approval.count({ where: { workspaceId: ws } });
    await readSse(await ask({ question: "Record a memory" }));
    const last = streamCalls[1].messages.at(-1) as { content: Array<{ is_error?: boolean; content: string }> };
    expect(last.content[0].is_error).toBe(true);
    expect(last.content[0].content).toMatch(/invalid/);
    expect(await prisma.approval.count({ where: { workspaceId: ws } })).toBe(before);
  });

  it("viewers get read-only tools only", async () => {
    await actAs(viewerId);
    state.visible = [src];
    await readSse(await ask({ question: "When does Atlas launch?" }));
    expect((streamCalls[0].tools ?? []).map((t) => t.name)).toEqual(["list_recent_documents"]);
    expect(streamCalls[0].system).toMatch(/cannot take actions/);
  });

  it("list_recent_documents uses the caller's access, and runs even when retrieval found nothing", async () => {
    state.rounds = [
      { text: "", stop: "tool_use", content: [{ type: "tool_use", id: "tu_l", name: "list_recent_documents", input: { sinceDays: 7 } }] },
      { text: "ENG-1 changed.", content: [], stop: "end_turn" },
    ];
    // "holiday" embeds far from every chunk: no sources, but it asks for a listing.
    const events = await readSse(await ask({ question: "list recent holiday docs" }));
    expect(events.some((e) => e.type === "no_knowledge")).toBe(false);
    expect(events.find((e) => e.type === "tool_activity")).toMatchObject({ tool: "list_recent_documents" });
    const result = (streamCalls[1].messages.at(-1) as { content: Array<{ content: string }> }).content[0].content;
    expect(result).toContain("ENG-1 Atlas launch");
    expect(result).toContain("https://linear.app/acme/issue/ENG-1");
    expect(result).not.toContain("Secret salary");
  });

  it("still answers 'no knowledge' without calling Claude for ordinary questions with no sources", async () => {
    const events = await readSse(await ask({ question: "holiday party menu" }));
    expect(events.map((e) => e.type)).toEqual(["sources", "no_knowledge"]);
    expect(streamCalls).toHaveLength(0);
  });
});
