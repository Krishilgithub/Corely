import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { describeDb } from "@/lib/test-utils";

vi.mock("@/lib/auth-server", async () => (await import("@/lib/test-access-fixtures")).authMock);

describeDb("GET /api/usage", async () => {
  const { prisma } = await import("@/lib/db");
  const { createAccessFixture, actAs } = await import("@/lib/test-access-fixtures");
  const { GET } = await import("./route");
  const { startOfMonthUtc } = await import("@/lib/usage");

  let fx: Awaited<ReturnType<typeof createAccessFixture>>;

  beforeAll(async () => {
    fx = await createAccessFixture();
    const { dev, viewer } = fx.users;
    const lastMonth = new Date(startOfMonthUtc().getTime() - 24 * 3600 * 1000);
    const row = (userId: string, feature: string, createdAt?: Date) => ({ workspaceId: fx.workspace.id, userId, feature, model: "test-model", ...(createdAt ? { createdAt } : {}) });
    await prisma.llmUsage.createMany({
      data: [
        row(dev.id, "ask"),
        row(dev.id, "ask"),
        row(dev.id, "bot"), // a Slack/Teams answer counts too
        row(dev.id, "embedding"), // not an answer
        row(dev.id, "rerank"),
        row(dev.id, "ask", lastMonth), // previous month
        row(viewer.id, "bot"), // someone else's
      ],
    });
  });

  afterAll(async () => {
    await fx?.cleanup();
  });

  it("myAnswersThisMonth counts the caller's ask and bot answers this month only", async () => {
    actAs(fx.users.dev);
    const res = await GET();
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data.myAnswersThisMonth).toBe(3);
    expect(body.data.llm).toBeUndefined(); // spend is for admins / billing only
  });

  it("gives people who can see spend a daily and per-person breakdown", async () => {
    actAs(fx.users.admin);
    const body = await (await GET()).json();
    expect(body.data.llm).toBeDefined();
    expect(Array.isArray(body.data.llm.daily)).toBe(true);
    expect(body.data.llm.daily.every((d: { day: string }) => /^\d{4}-\d{2}-\d{2}$/.test(d.day))).toBe(true);
    const names = body.data.llm.byPerson.map((p: { userId: string }) => p.userId);
    expect(names).toContain(fx.users.dev.id);
    expect(names).toContain(fx.users.viewer.id);
  });

  it("is per user", async () => {
    actAs(fx.users.viewer);
    const body = await (await GET()).json();
    expect(body.data.myAnswersThisMonth).toBe(1);
  });

  it("rejects signed-out callers", async () => {
    actAs(null);
    expect((await GET()).status).toBe(401);
  });
});
