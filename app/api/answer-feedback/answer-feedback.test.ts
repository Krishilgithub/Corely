import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

vi.mock("@/lib/auth-server", async () => (await import("@/lib/test-access-fixtures")).authMock);

const { describeDb } = await import("@/lib/test-utils");
const { prisma } = await import("@/lib/db");
const { actAs, createAccessFixture } = await import("@/lib/test-access-fixtures");
const { GET } = await import("./route");

type Item = { id: string; rating: string; note: string | null; canOpen: boolean; question: string | null };
type Body = { success: boolean; data: { totals: { positive: number; negative: number; withNotes: number }; total: number; items: Item[] } };

describeDb("answer feedback review: who may see it and what it shows (DB)", () => {
  let fx: Awaited<ReturnType<typeof createAccessFixture>>;
  let shared: string; // dev's conversation, shared with the workspace
  let privateAnswer: string; // dev's private conversation
  const list = async (qs = "") => GET(new NextRequest(`http://t/api/answer-feedback${qs}`));

  beforeAll(async () => {
    fx = await createAccessFixture();
    const chat = async (visibility: string, q: string, a: string, feedback: string | null, feedbackReason: string | null) => {
      const s = await prisma.chatSession.create({ data: { workspaceId: fx.workspace.id, title: q, userId: fx.users.dev.id, visibility } });
      await prisma.chatMessage.create({ data: { sessionId: s.id, sender: "user", text: q, createdAt: new Date(Date.now() - 1000) } });
      const m = await prisma.chatMessage.create({ data: { sessionId: s.id, sender: "corely", text: a, feedback, feedbackReason } });
      return m.id;
    };
    shared = await chat("workspace", "What shipped this week?", "The billing page.", "negative", "Missed the API release");
    privateAnswer = await chat("private", "My salary review notes?", "Secret answer", "positive", null);
    await chat("workspace", "Unrated question", "Unrated answer", null, null);
  });
  afterAll(async () => {
    await fx?.cleanup();
  });

  it("needs settings:manage", async () => {
    actAs(fx.users.dev);
    expect((await list()).status).toBe(403);
    actAs(null);
    expect((await list()).status).toBe(401);
  });

  it("lists rated answers with totals, and hides the content of conversations the admin can't read", async () => {
    actAs(fx.users.admin);
    const body = (await (await list()).json()) as Body;
    expect(body.data.totals).toEqual({ positive: 1, negative: 1, withNotes: 1 });
    expect(body.data.total).toBe(2);

    const open = body.data.items.find((i) => i.id === shared)!;
    expect(open).toMatchObject({ rating: "negative", note: "Missed the API release", canOpen: true, question: "What shipped this week?" });

    const hidden = body.data.items.find((i) => i.id === privateAnswer)!;
    expect(hidden).toMatchObject({ rating: "positive", canOpen: false, question: null });
  });

  it("filters by rating and by having a note", async () => {
    actAs(fx.users.admin);
    const negative = (await (await list("?rating=negative")).json()) as Body;
    expect(negative.data.items.map((i) => i.id)).toEqual([shared]);
    const withNotes = (await (await list("?notes=1")).json()) as Body;
    expect(withNotes.data.items.map((i) => i.id)).toEqual([shared]);
    // Totals stay for the whole workspace whatever the filter.
    expect(withNotes.data.totals.positive).toBe(1);
  });
});
