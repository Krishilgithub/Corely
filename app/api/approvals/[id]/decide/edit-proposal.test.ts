/** Editing an Ask proposal before confirming: the decide route takes the edited payload (DB, corely_test). */
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { describeDb } from "@/lib/test-utils";

vi.mock("@/lib/auth-server", async () => (await import("@/lib/test-access-fixtures")).authMock);

describeDb("POST /api/approvals/:id/decide with an edited payload", async () => {
  const { prisma } = await import("@/lib/db");
  const { createAccessFixture, actAs } = await import("@/lib/test-access-fixtures");
  const { createProposal } = await import("@/lib/workflows/approvals");
  const { getAction } = await import("@/lib/actions/registry");
  const { toActor } = await import("@/lib/actions/actor");
  const { POST } = await import("./route");

  let fx: Awaited<ReturnType<typeof createAccessFixture>>;
  const proposalFor = async (user: { id: string }, input: Record<string, unknown>) => {
    const u = await prisma.user.findUniqueOrThrow({ where: { id: user.id }, include: { workspaceRole: true } });
    return createProposal({ workspaceId: fx.workspace.id, requester: toActor(u), action: getAction("corely.create_memory")!, input });
  };
  const decide = (id: string, body: unknown) =>
    POST(new Request(`http://test/api/approvals/${id}/decide`, { method: "POST", body: JSON.stringify(body) }), { params: Promise.resolve({ id }) });

  beforeAll(async () => {
    fx = await createAccessFixture();
  });
  afterAll(async () => {
    await prisma.orgMemory.deleteMany({ where: { workspaceId: fx?.workspace.id } }).catch(() => {});
    await fx?.cleanup();
  });

  it("runs the action with the asker's edits, and the summary describes the edited action", async () => {
    const p = await proposalFor(fx.users.dev, { title: "Decision: ship Friday", content: "We ship Friday.", category: "decision" });
    actAs(fx.users.dev);
    const res = await decide(p.id, { decision: "approve", payload: { title: "Decision: ship Monday", content: "We ship Monday.", category: "decision" } });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data.approval.status).toBe("executed");
    expect(body.data.approval.summary).toContain("ship Monday");
    expect(body.data.approval.payload).toMatchObject({ title: "Decision: ship Monday" });
    expect(await prisma.orgMemory.count({ where: { workspaceId: fx.workspace.id, title: "Decision: ship Monday" } })).toBe(1);
    expect(await prisma.orgMemory.count({ where: { workspaceId: fx.workspace.id, title: "Decision: ship Friday" } })).toBe(0);
  });

  it("rejects an invalid edit (422) and leaves the proposal pending", async () => {
    const p = await proposalFor(fx.users.dev, { title: "Keep", content: "x" });
    actAs(fx.users.dev);
    const res = await decide(p.id, { decision: "approve", payload: { title: "", content: "x" } });
    expect(res.status).toBe(422);
    expect((await prisma.approval.findUniqueOrThrow({ where: { id: p.id } })).status).toBe("pending");
  });

  it("only the asker can confirm (another person gets 404, even with an edit)", async () => {
    const p = await proposalFor(fx.users.dev, { title: "Mine", content: "x" });
    actAs(fx.users.admin);
    expect((await decide(p.id, { decision: "approve", payload: { title: "Hijack", content: "y" } })).status).toBe(404);
    expect((await prisma.approval.findUniqueOrThrow({ where: { id: p.id } })).status).toBe("pending");
  });
});
