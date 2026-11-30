import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { describeDb } from "@/lib/test-utils";

vi.mock("@/lib/auth-server", async () => (await import("@/lib/test-access-fixtures")).authMock);

describeDb("POST /api/workflows/runs/:runId/steps/:stepId (resolve a step that needs attention)", async () => {
  const { prisma } = await import("@/lib/db");
  const { createAccessFixture, actAs } = await import("@/lib/test-access-fixtures");
  const { POST } = await import("./route");

  let fx: Awaited<ReturnType<typeof createAccessFixture>>;
  let runId = "";
  let stepId = "";

  beforeAll(async () => {
    fx = await createAccessFixture();
    const wf = await prisma.workflow.create({
      data: {
        workspaceId: fx.workspace.id, title: "Post release", desc: "", icon: "GitBranch", iconBg: "", iconCol: "",
        triggerType: "Manual", triggerIcon: "Play", triggerDesc: "", owner: "AD", ownerBg: "", ownerName: "Admin",
        createdById: fx.users.admin.id, trigger: { type: "manual" },
        definition: { steps: [{ key: "post", type: "slack.post_message", config: { channel: "C1", text: "x" }, requiresApproval: false }] },
      },
    });
    const run = await prisma.workflowRun.create({
      data: {
        workspaceId: fx.workspace.id, workflowId: wf.id, status: "needs_attention", trigger: "manual",
        input: { trigger: {}, steps: [{ key: "post", type: "slack.post_message", config: { channel: "C1", text: "x" }, requiresApproval: false }], depth: 0 },
        steps: { create: [{ stepKey: "post", type: "slack.post_message", status: "needs_attention", error: "Check in Slack whether this happened" }] },
      },
      include: { steps: true },
    });
    runId = run.id;
    stepId = run.steps[0].id;
  });

  afterAll(async () => {
    await prisma.job.deleteMany({ where: { workspaceId: fx?.workspace.id } }).catch(() => {});
    await fx?.cleanup();
  });

  const call = (body: unknown, ids = { runId, stepId }) =>
    POST(new Request("http://test/x", { method: "POST", body: JSON.stringify(body) }), { params: Promise.resolve(ids) });

  it("needs workflows:run", async () => {
    actAs(null);
    expect((await call({ resolution: "done" })).status).toBe(401);
    actAs(fx.users.viewer);
    expect((await call({ resolution: "done" })).status).toBe(403);
  });

  it("validates the body and hides other workspaces' runs", async () => {
    actAs(fx.users.admin);
    expect((await call({ resolution: "maybe" })).status).toBe(400);
    expect((await call({ resolution: "done" }, { runId: randomUUID(), stepId })).status).toBe(404);
    expect((await call({ resolution: "done" }, { runId: "nope", stepId })).status).toBe(404);
  });

  it("marks the step done and queues the run; a second resolve is a conflict", async () => {
    actAs(fx.users.admin);
    const res = await call({ resolution: "done" });
    expect(res.status).toBe(200);
    expect((await prisma.workflowRunStep.findUniqueOrThrow({ where: { id: stepId } })).status).toBe("succeeded");
    expect((await prisma.workflowRun.findUniqueOrThrow({ where: { id: runId } })).status).toBe("queued");
    expect(await prisma.job.count({ where: { workspaceId: fx.workspace.id, type: "workflows.run" } })).toBe(1);
    expect((await call({ resolution: "retry" })).status).toBe(409);
  });
});
