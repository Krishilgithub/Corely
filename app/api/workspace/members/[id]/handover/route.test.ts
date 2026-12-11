import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { describeDb } from "@/lib/test-utils";

vi.mock("@/lib/auth-server", async () => (await import("@/lib/test-access-fixtures")).authMock);

describeDb("member handover", async () => {
  const { prisma } = await import("@/lib/db");
  const { createAccessFixture, actAs } = await import("@/lib/test-access-fixtures");
  const { GET, POST } = await import("./route");

  let fx: Awaited<ReturnType<typeof createAccessFixture>>;
  const params = (id: string) => ({ params: Promise.resolve({ id }) });
  const post = (id: string, body: unknown) =>
    POST(new NextRequest(`http://test/api/workspace/members/${id}/handover`, { method: "POST", body: JSON.stringify(body) }), params(id));

  beforeAll(async () => {
    fx = await createAccessFixture();
    const wf = (title: string, createdById: string) =>
      prisma.workflow.create({
        data: {
          workspaceId: fx.workspace.id,
          title,
          desc: "",
          icon: "zap",
          iconBg: "",
          iconCol: "",
          triggerType: "Schedule",
          triggerIcon: "clock",
          triggerDesc: "",
          owner: "D",
          ownerBg: "",
          ownerName: "dev",
          createdById,
        },
      });
    await wf("Weekly digest", fx.users.dev.id);
    await wf("Stalled deals", fx.users.dev.id);
    await wf("Admin's own", fx.users.admin.id);
  });

  afterAll(async () => {
    await fx?.cleanup();
  });

  it("lists what a member owns", async () => {
    actAs(fx.users.admin);
    const body = await (await GET(new NextRequest("http://test"), params(fx.users.dev.id))).json();
    expect(body.data.automations.map((a: { title: string }) => a.title)).toEqual(["Stalled deals", "Weekly digest"]);
    expect(body.data.sources.map((s: { name: string }) => s.name)).toContain("Dev mailbox");
  });

  it("needs permission to manage members", async () => {
    actAs(fx.users.dev);
    expect((await post(fx.users.viewer.id, { toUserId: fx.users.dev.id })).status).toBe(403);
  });

  it("refuses handing over to the same person or to someone outside the workspace", async () => {
    actAs(fx.users.admin);
    expect((await post(fx.users.dev.id, { toUserId: fx.users.dev.id })).status).toBe(400);
    expect((await post(fx.users.dev.id, { toUserId: "00000000-0000-4000-8000-000000000000" })).status).toBe(400);
  });

  it("moves every automation to the new owner and logs it", async () => {
    actAs(fx.users.admin);
    const res = await post(fx.users.dev.id, { toUserId: fx.users.finance.id });
    expect(res.status).toBe(200);
    expect((await res.json()).data.automations).toBe(2);
    const owned = await prisma.workflow.findMany({ where: { workspaceId: fx.workspace.id, createdById: fx.users.finance.id } });
    expect(owned).toHaveLength(2);
    expect(owned.every((w) => w.ownerName === fx.users.finance.name)).toBe(true);
    expect(await prisma.workflow.count({ where: { workspaceId: fx.workspace.id, createdById: fx.users.admin.id } })).toBe(1);
    const audit = await prisma.auditLog.findFirst({ where: { workspaceId: fx.workspace.id, action: "member.handover" } });
    expect(audit).not.toBeNull();
  });
});
