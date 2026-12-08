import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

vi.mock("@/lib/auth-server", async () => (await import("@/lib/test-access-fixtures")).authMock);

const { describeDb } = await import("@/lib/test-utils");
const { prisma } = await import("@/lib/db");
const { actAs, createAccessFixture } = await import("@/lib/test-access-fixtures");
const { getDocumentAccessContext } = await import("@/lib/document-access");
const { GET } = await import("./route");

type Body = {
  data: {
    days: number;
    members: number;
    activePeople: number;
    questions: number;
    answeredRate: number;
    teams: { name: string; questions: number }[];
    unanswered: { total: number; privateCount: number; top: { text: string; times: number }[]; gaps: { term: string }[] };
    sources: { id: string; answers: number }[];
  };
};

const NOTHING = "I don't have enough information about that in the connected knowledge base.\n\n**What you can try:**";

describeDb("adoption: who may see it, and private questions stay private (DB)", () => {
  let fx: Awaited<ReturnType<typeof createAccessFixture>>;
  const get = async (qs = "") => GET(new NextRequest(`http://t/api/adoption${qs}`));

  beforeAll(async () => {
    fx = await createAccessFixture();
    const team = await prisma.team.create({
      data: {
        workspaceId: fx.workspace.id, name: "Platform", icon: "x", iconBg: "x", iconColor: "x", healthColor: "x", collab: "x",
        knowColor: "x", focus: "x", focusBg: "x", focusColor: "x", users: { connect: [{ id: fx.users.dev.id }] },
      },
    });
    expect(team.id).toBeTruthy();
    const turn = async (userId: string, visibility: string, question: string, answer: string, sources: object[] = []) => {
      const s = await prisma.chatSession.create({ data: { workspaceId: fx.workspace.id, userId, title: "t", visibility } });
      await prisma.chatMessage.create({ data: { sessionId: s.id, sender: "user", text: question } });
      await prisma.chatMessage.create({ data: { sessionId: s.id, sender: "corely", text: answer, sources, createdAt: new Date(Date.now() + 1000) } });
    };
    await turn(fx.users.dev.id, "workspace", "What is our SOC 2 audit timeline?", NOTHING);
    await turn(fx.users.finance.id, "workspace", "what is our soc 2 audit timeline", NOTHING);
    await turn(fx.users.dev.id, "private", "How much is my salary?", NOTHING);
    await turn(fx.users.dev.id, "private", "What's the roadmap?", "Here it is [1].", [
      { title: "x", sourceId: fx.sources.adminSlack.id },
      { title: "y", sourceId: fx.sources.devGmail.id },
    ]);
  });
  afterAll(async () => {
    await fx?.cleanup();
  });

  it("needs settings:manage", async () => {
    actAs(fx.users.dev);
    expect((await get()).status).toBe(403);
    actAs(null);
    expect((await get()).status).toBe(401);
  });

  it("counts questions and teams, and groups unanswered shared questions by wording", async () => {
    actAs(fx.users.admin);
    const { data } = (await (await get("?days=7")).json()) as Body;
    expect(data).toMatchObject({ days: 7, members: 4, activePeople: 2, questions: 4, answeredRate: 0.25 });
    expect(data.teams.find((t) => t.name === "Platform")).toMatchObject({ questions: 3 });
    expect(data.teams.find((t) => t.name === "No team")).toMatchObject({ questions: 1 });
    expect(data.unanswered).toMatchObject({ total: 3, privateCount: 1 });
    expect(data.unanswered.top).toEqual([expect.objectContaining({ times: 2 })]);
    expect(data.unanswered.gaps.map((g) => g.term)).toContain("audit");
  });

  it("never returns private question text, and lists only sources the admin can read", async () => {
    actAs(fx.users.admin);
    const res = await get();
    const text = await res.clone().text();
    expect(text).not.toContain("salary");
    expect(text).not.toContain("roadmap");
    const { data } = (await res.json()) as Body;
    const readable = new Set((await getDocumentAccessContext(fx.users.admin)).sourceIds);
    expect(data.sources.every((s) => readable.has(s.id))).toBe(true);
    expect(data.sources.find((s) => s.id === fx.sources.adminSlack.id)).toMatchObject({ answers: 1 });
    expect(data.sources.some((s) => s.id === fx.sources.devGmail.id)).toBe(readable.has(fx.sources.devGmail.id));
  });
});
