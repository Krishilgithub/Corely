import { afterAll, beforeAll, expect, it } from "vitest";
import { describeDb } from "@/lib/test-utils";
import { createAccessFixture, type AccessFixture } from "@/lib/test-access-fixtures";
import { prisma } from "@/lib/db";
import { getDashboardData } from "./dashboard-data";

describeDb("dashboard home only shows what the user may read (DB)", () => {
  let fx: AccessFixture;

  beforeAll(async () => {
    fx = await createAccessFixture();
    const chat = await prisma.chatSession.create({ data: { workspaceId: fx.workspace.id, userId: fx.users.dev.id, title: "Private" } });
    await prisma.chatMessage.create({ data: { sessionId: chat.id, sender: "user", text: "How much is my salary?" } });
    const shared = await prisma.chatSession.create({
      data: { workspaceId: fx.workspace.id, userId: fx.users.admin.id, title: "Shared", visibility: "workspace" },
    });
    await prisma.chatMessage.create({ data: { sessionId: shared.id, sender: "user", text: "What is our roadmap?" } });
    await prisma.document.updateMany({ where: { workspaceId: fx.workspace.id }, data: { indexedAt: new Date(), indexStatus: "indexed" } });
  });
  afterAll(async () => {
    await fx?.cleanup();
  });

  const dataFor = async (u: { id: string }) => {
    const user = await prisma.user.findUniqueOrThrow({ where: { id: u.id }, include: { workspaceRole: true } });
    return getDashboardData({
      userId: user.id,
      userName: user.name,
      workspaceId: user.workspaceId,
      permissions: user.workspaceRole?.permissions,
      dateRange: "All Time",
    });
  };

  it("hides colleagues' private questions, sources and document counts", async () => {
    const data = await dataFor(fx.users.finance);
    const questions = data.recentQuestions.map((q) => q.text);
    expect(questions).toContain("What is our roadmap?");
    expect(questions).not.toContain("How much is my salary?");

    const sourceIds = (data.sources ?? []).map((s) => s.id);
    expect(sourceIds).not.toContain(fx.sources.devGmail.id);
    expect(sourceIds).toContain(fx.sources.adminDriveFinance.id);
    // Slack, shared mailbox, finance drive: one document each.
    expect(data.stats.documentsIndexed).toBe(3);
    expect(JSON.stringify(data.activity)).not.toContain("Dev mailbox");
  });

  it("writes suggested questions only from documents the user may open", async () => {
    const data = await dataFor(fx.users.finance);
    const text = data.suggestedQuestions.map((q) => q.text).join(" | ");
    expect(data.suggestionsFromContent).toBe(true);
    expect(text).toContain("Doc in Finance Drive");
    expect(text).not.toContain("Dev mailbox");
    expect(text).not.toContain("Dev private Notion");
    expect(text).not.toContain("Legacy restricted");
  });

  it("the owner sees their own", async () => {
    const data = await dataFor(fx.users.dev);
    expect(data.recentQuestions.map((q) => q.text)).toContain("How much is my salary?");
    expect((data.sources ?? []).map((s) => s.id)).toContain(fx.sources.devGmail.id);
  });
});
