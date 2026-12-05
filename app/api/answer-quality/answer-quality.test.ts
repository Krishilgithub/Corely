import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

vi.mock("@/lib/auth-server", async () => (await import("@/lib/test-access-fixtures")).authMock);

const { describeDb } = await import("@/lib/test-utils");
const { prisma } = await import("@/lib/db");
const { actAs, createAccessFixture } = await import("@/lib/test-access-fixtures");
const { recordAnswerMetric } = await import("@/lib/answer-metrics");
const { GET } = await import("./route");

type Body = { success: boolean; data: { available: boolean; days: number; answers: number; noAnswerRate: number; feedback: { helpful: number; unhelpful: number; helpfulTopScore: number } } };

describeDb("answer quality: who may see it and what it counts (DB)", () => {
  let fx: Awaited<ReturnType<typeof createAccessFixture>>;
  let other: Awaited<ReturnType<typeof createAccessFixture>>;
  const get = async (qs = "") => GET(new NextRequest(`http://t/api/answer-quality${qs}`));

  beforeAll(async () => {
    fx = await createAccessFixture();
    other = await createAccessFixture();
    const answer = async (f: typeof fx, feedback: string | null, outcome: "answered" | "no_knowledge", topScore: number | null) => {
      const s = await prisma.chatSession.create({ data: { workspaceId: f.workspace.id, title: "q", userId: f.users.dev.id } });
      const m = await prisma.chatMessage.create({ data: { sessionId: s.id, sender: "corely", text: "a", feedback } });
      await recordAnswerMetric({ workspaceId: f.workspace.id, messageId: m.id, userId: f.users.dev.id, outcome, totalMs: 1500, topScore, cited: 1 });
    };
    await answer(fx, "positive", "answered", 0.8);
    await answer(fx, "negative", "answered", 0.2);
    await answer(fx, null, "no_knowledge", null);
    // Another workspace's answers never count here.
    await answer(other, "negative", "answered", 0.1);
  });
  afterAll(async () => {
    await fx?.cleanup();
    await other?.cleanup();
  });

  it("needs settings:manage", async () => {
    actAs(fx.users.dev);
    expect((await get()).status).toBe(403);
    actAs(null);
    expect((await get()).status).toBe(401);
  });

  it("summarises this workspace's answers with their ratings", async () => {
    actAs(fx.users.admin);
    const body = (await (await get("?days=7")).json()) as Body;
    expect(body.data).toMatchObject({ available: true, days: 7, answers: 3, noAnswerRate: 0.333 });
    expect(body.data.feedback).toMatchObject({ helpful: 1, unhelpful: 1, helpfulTopScore: 0.8 });
  });

  it("falls back to 30 days for an unknown window", async () => {
    actAs(fx.users.admin);
    const body = (await (await get("?days=12")).json()) as Body;
    expect(body.data.days).toBe(30);
  });

  it("deletes a metric with its answer", async () => {
    const m = await prisma.answerMetric.findFirstOrThrow({ where: { workspaceId: fx.workspace.id, outcome: "no_knowledge" } });
    await prisma.chatMessage.delete({ where: { id: m.messageId } });
    expect(await prisma.answerMetric.findUnique({ where: { id: m.id } })).toBeNull();
  });
});
