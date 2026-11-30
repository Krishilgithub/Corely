import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const events = vi.hoisted(() => ({ emitted: [] as Array<{ type: string; payload: Record<string, unknown> }> }));
vi.mock("@/lib/events", () => ({
  emitEvent: vi.fn(async (type: string, payload: Record<string, unknown>) => {
    events.emitted.push({ type, payload });
  }),
}));
vi.mock("@/lib/auth-server", async () => (await import("@/lib/test-access-fixtures")).authMock);

const { describeDb } = await import("@/lib/test-utils");
const { prisma } = await import("@/lib/db");
const { actAs, createAccessFixture } = await import("@/lib/test-access-fixtures");
const { POST } = await import("./route");

describeDb("answer feedback: reason, event, and who may rate (DB)", () => {
  let fx: Awaited<ReturnType<typeof createAccessFixture>>;
  let session: string;
  let question: string;
  let answer: string;
  const rate = (messageId: string, body: unknown) =>
    POST(new NextRequest("http://t/x", { method: "POST", body: JSON.stringify(body) }), { params: Promise.resolve({ sessionId: session, messageId }) });

  beforeAll(async () => {
    fx = await createAccessFixture();
    session = (await prisma.chatSession.create({ data: { workspaceId: fx.workspace.id, title: "t", userId: fx.users.dev.id, visibility: "private" } })).id;
    question = (await prisma.chatMessage.create({ data: { sessionId: session, sender: "user", text: "q" } })).id;
    answer = (await prisma.chatMessage.create({ data: { sessionId: session, sender: "corely", text: "a", sources: [{ documentId: fx.docs.adminSlack, cited: true }] } })).id;
  });
  afterAll(async () => {
    await fx?.cleanup();
  });

  it("stores the reason, emits chat.feedback once per change, and clears the reason with the rating", async () => {
    actAs(fx.users.dev);
    events.emitted = [];
    const res = await rate(answer, { feedback: "negative", reason: "outdated" });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ feedback: "negative", feedbackReason: "outdated" });
    expect(events.emitted).toEqual([{ type: "chat.feedback", payload: { messageId: answer, sessionId: session, feedback: "negative", reason: "outdated" } }]);
    await rate(answer, { feedback: "negative", reason: "outdated" });
    expect(events.emitted).toHaveLength(1); // unchanged: no event
    expect(await (await rate(answer, { feedback: null, reason: "ignored" })).json()).toMatchObject({ feedback: null, feedbackReason: null });
  });

  it("rejects bad values, questions (only answers are rated) and other people's private chats", async () => {
    actAs(fx.users.dev);
    expect((await rate(answer, { feedback: "meh" })).status).toBe(400);
    expect((await rate(answer, { feedback: "positive", reason: "x".repeat(501) })).status).toBe(400);
    expect((await rate(question, { feedback: "positive" })).status).toBe(404);
    actAs(fx.users.finance);
    expect((await rate(answer, { feedback: "positive" })).status).toBe(404);
    actAs(null);
    expect((await rate(answer, { feedback: "positive" })).status).toBe(401);
  });
});
