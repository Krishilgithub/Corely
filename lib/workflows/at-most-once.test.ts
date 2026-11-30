/**
 * At-most-once for external workflow actions (DB, corely_test). Slack and Linear are reached through
 * mocked fetch; nothing leaves the process.
 */
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { describeDb } from "@/lib/test-utils";

process.env.ENCRYPTION_KEY ||= "workflow-engine-test-key";

describeDb("workflow actions run at most once (DB)", async () => {
  const { prisma } = await import("@/lib/db");
  const { encrypt } = await import("@/lib/crypto");
  const engine = await import("./engine");
  const approvals = await import("./approvals");
  const { DefaultRoles } = await import("@/lib/rbac");
  const { getAction } = await import("@/lib/actions/registry");
  const { idempotencyUuid, stepIdempotencyKey } = await import("@/lib/actions/idempotency");

  const tag = randomUUID().slice(0, 8);
  let ws = "";
  let owner: Awaited<ReturnType<typeof loadUser>>;
  const fetchMock = vi.fn();
  const noSleep = async () => {};

  async function loadUser(id: string) {
    return prisma.user.findUniqueOrThrow({ where: { id }, include: { workspaceRole: true } });
  }

  async function makeWorkflow(steps: unknown[]) {
    return prisma.workflow.create({
      data: {
        workspaceId: ws, title: `AMO ${randomUUID().slice(0, 6)}`, desc: "", icon: "GitBranch", iconBg: "", iconCol: "",
        triggerType: "Manual", triggerIcon: "Play", triggerDesc: "", owner: "OW", ownerBg: "", ownerName: "Owner",
        createdById: owner.id, definition: { steps } as object, trigger: { type: "manual" },
      },
    });
  }

  const slackOk = (ts = "1700000000.000100") => new Response(JSON.stringify({ ok: true, channel: "C1", ts }), { status: 200 });
  const autoPost = (extra: Record<string, unknown> = {}) => ({ key: "post", type: "slack.post_message", config: { channel: "C1", text: "Deploy done" }, requiresApproval: false, ...extra });
  const notifyAfter = { key: "after", type: "corely.notify", config: { title: "After {{ steps.post.ts }}", message: "ok" } };
  const stepOf = (runId: string, key: string) => prisma.workflowRunStep.findFirstOrThrow({ where: { runId, stepKey: key } });
  const runOf = (runId: string) => prisma.workflowRun.findUniqueOrThrow({ where: { id: runId } });

  beforeAll(async () => {
    ws = (await prisma.workspace.create({ data: { name: `AMO ${tag}`, slug: `amo-${tag}` } })).id;
    const role = await prisma.workspaceRole.create({ data: { workspaceId: ws, name: "Admin", permissions: [...DefaultRoles.ADMIN.permissions] } });
    owner = await loadUser((await prisma.user.create({ data: { workspaceId: ws, email: `amo-${tag}@example.test`, name: "Olive", role: "member", roleId: role.id } })).id);
    await prisma.source.create({
      data: { workspaceId: ws, userId: owner.id, type: "slack", name: "Slack", accessToken: encrypt("xoxb-test"), config: { teamId: "T1", scope: "chat:write" } },
    });
    await prisma.source.create({ data: { workspaceId: ws, userId: owner.id, type: "linear", name: "Linear", accessToken: encrypt("lin_test"), config: {} } });
  });
  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
  });
  afterEach(() => vi.unstubAllGlobals());
  afterAll(async () => {
    await prisma.workspace.delete({ where: { id: ws } }).catch(() => {});
  });

  it("records the attempt (status running + idempotency key) before calling the tool", async () => {
    const wf = await makeWorkflow([autoPost()]);
    const run = await engine.startRun({ workspaceId: ws, workflowId: wf.id, trigger: "manual", createdById: owner.id });
    const seen: Array<{ status: string; output: unknown }> = [];
    fetchMock.mockImplementation(async () => {
      const s = await stepOf(run.id, "post");
      seen.push({ status: s.status, output: s.output });
      return slackOk();
    });
    expect((await engine.executeRun(run.id)).status).toBe("succeeded");
    const step = await stepOf(run.id, "post");
    expect(seen).toEqual([{ status: "running", output: { attempt: { key: stepIdempotencyKey(step.id), number: 1, startedAt: expect.any(String) } } }]);
    expect(step.output).toMatchObject({ ts: "1700000000.000100" });
  });

  it("a worker that crashed mid-call: the retry does not call Slack again, the step needs attention", async () => {
    const wf = await makeWorkflow([autoPost(), notifyAfter]);
    const run = await engine.startRun({ workspaceId: ws, workflowId: wf.id, trigger: "manual", createdById: owner.id });
    // First worker: recorded the attempt, called Slack, then died before saving the result.
    const step = await stepOf(run.id, "post");
    await prisma.workflowRun.update({ where: { id: run.id }, data: { status: "running", startedAt: new Date() } });
    await prisma.workflowRunStep.update({
      where: { id: step.id },
      data: { status: "running", input: { channel: "C1", text: "Deploy done" }, startedAt: new Date(), output: { attempt: { key: stepIdempotencyKey(step.id), number: 1 } } },
    });

    // The queue retries the job.
    expect((await engine.executeRun(run.id, { attempt: 2, maxAttempts: 4 })).status).toBe("needs_attention");
    expect(fetchMock).not.toHaveBeenCalled();
    const after = await stepOf(run.id, "post");
    expect(after.status).toBe("needs_attention");
    expect(after.error).toMatch(/Check in Slack whether this happened, then mark the step as done or retry it/);
    expect((await runOf(run.id)).status).toBe("needs_attention");
    expect(await prisma.notification.count({ where: { workspaceId: ws, userId: owner.id, title: `Check a workflow step: ${wf.title}` } })).toBe(1);
    expect(await prisma.auditLog.count({ where: { workspaceId: ws, action: "workflow.step_needs_attention", targetId: run.id } })).toBe(1);
    // Running the job again changes nothing and still calls nothing.
    expect((await engine.executeRun(run.id, { attempt: 3, maxAttempts: 4 })).status).toBe("needs_attention");
    expect(fetchMock).not.toHaveBeenCalled();

    // It counts as active (capacity) and can be canceled.
    expect(engine.ACTIVE_RUN_STATUSES).toContain("needs_attention");

    // The person checked Slack: it did post. Mark as done → the run continues with the next step.
    const user = { id: owner.id, name: owner.name, email: owner.email };
    await expect(engine.resolveStepAttention({ workspaceId: randomUUID(), runId: run.id, stepId: step.id, resolution: "done", user })).rejects.toMatchObject({ status: 404 });
    await engine.resolveStepAttention({ workspaceId: ws, runId: run.id, stepId: step.id, resolution: "done", user });
    await expect(engine.resolveStepAttention({ workspaceId: ws, runId: run.id, stepId: step.id, resolution: "retry", user })).rejects.toMatchObject({ status: 409 });
    expect((await runOf(run.id)).status).toBe("queued");
    expect((await engine.executeRun(run.id)).status).toBe("succeeded");
    expect(fetchMock).not.toHaveBeenCalled();
    expect((await stepOf(run.id, "post")).output).toMatchObject({ markedDone: true, markedDoneBy: "Olive" });
    expect((await stepOf(run.id, "after")).status).toBe("succeeded");
    expect(await prisma.auditLog.count({ where: { workspaceId: ws, action: "workflow.step_marked_done", targetId: run.id } })).toBe(1);
  });

  it("retry after checking runs the step exactly once more", async () => {
    const wf = await makeWorkflow([autoPost()]);
    const run = await engine.startRun({ workspaceId: ws, workflowId: wf.id, trigger: "manual", createdById: owner.id });
    const step = await stepOf(run.id, "post");
    await prisma.workflowRunStep.update({ where: { id: step.id }, data: { status: "running", output: { attempt: { key: stepIdempotencyKey(step.id), number: 1 } } } });
    expect((await engine.executeRun(run.id)).status).toBe("needs_attention");
    await engine.resolveStepAttention({ workspaceId: ws, runId: run.id, stepId: step.id, resolution: "retry", user: { id: owner.id, name: null, email: owner.email } });
    fetchMock.mockResolvedValueOnce(slackOk("1700000000.000999"));
    expect((await engine.executeRun(run.id)).status).toBe("succeeded");
    expect(fetchMock).toHaveBeenCalledOnce();
    const done = await stepOf(run.id, "post");
    expect(done.output).toMatchObject({ ts: "1700000000.000999" });
  });

  it("an ambiguous failure (500) is not retried for a non-idempotent action, on any attempt", async () => {
    const wf = await makeWorkflow([autoPost({ retries: 2 })]);
    const run = await engine.startRun({ workspaceId: ws, workflowId: wf.id, trigger: "manual", createdById: owner.id });
    fetchMock.mockResolvedValue(new Response("", { status: 500 }));
    expect((await engine.executeRun(run.id, { attempt: 1, maxAttempts: 4, sleep: noSleep })).status).toBe("needs_attention");
    expect(fetchMock).toHaveBeenCalledOnce();
    expect((await stepOf(run.id, "post")).error).toMatch(/doesn't tell us whether it worked .*Check in Slack/);

    // A clear refusal still fails normally, and 503 (Slack did nothing) is still retried.
    const wf2 = await makeWorkflow([autoPost({ retries: 1 })]);
    const run2 = await engine.startRun({ workspaceId: ws, workflowId: wf2.id, trigger: "manual", createdById: owner.id });
    fetchMock.mockReset();
    fetchMock.mockResolvedValueOnce(new Response("", { status: 503 })).mockResolvedValueOnce(slackOk());
    expect((await engine.executeRun(run2.id, { sleep: noSleep })).status).toBe("succeeded");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("an approved action that fails ambiguously asks for a check instead of failing the run", async () => {
    const wf = await makeWorkflow([{ key: "post", type: "slack.post_message", config: { channel: "C1", text: "x" } }, notifyAfter]);
    const run = await engine.startRun({ workspaceId: ws, workflowId: wf.id, trigger: "manual", createdById: owner.id });
    expect((await engine.executeRun(run.id)).status).toBe("waiting_approval");
    const approval = await prisma.approval.findFirstOrThrow({ where: { runId: run.id } });
    fetchMock.mockResolvedValue(new Response("", { status: 502 }));
    const out = await approvals.decideApproval({ approvalId: approval.id, user: owner, decision: "approve" });
    expect(fetchMock).toHaveBeenCalledOnce(); // no in-process retry of a 502
    expect(out.approval.status).toBe("failed");
    expect(out.approval.result).toMatchObject({ mayHaveRun: true, error: expect.stringMatching(/Check in Slack/) });
    expect(out.error).toMatch(/Check in Slack whether this happened/);
    expect((await stepOf(run.id, "post")).status).toBe("needs_attention");
    expect((await runOf(run.id)).status).toBe("needs_attention");

    // "It didn't happen": retrying a step that needs approval asks for approval again.
    const step = await stepOf(run.id, "post");
    await engine.resolveStepAttention({ workspaceId: ws, runId: run.id, stepId: step.id, resolution: "retry", user: { id: owner.id, name: null, email: owner.email } });
    expect((await engine.executeRun(run.id)).status).toBe("waiting_approval");
    expect(await prisma.approval.count({ where: { runId: run.id, status: "pending" } })).toBe(1);
  });

  it("an action gets a stable key, and Linear uses it as the client-generated id (a retry finds the issue)", async () => {
    const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
    const linear = getAction("linear.create_issue")!;
    const actor = { id: owner.id, workspaceId: ws, email: owner.email, name: owner.name, roleId: owner.roleId, workspaceRole: owner.workspaceRole };
    const key = "corely-step-abc";
    const id = idempotencyUuid(key);
    // First attempt: no issue with that id yet → create with it.
    const f1 = vi.fn()
      .mockResolvedValueOnce(json({ data: { issues: { nodes: [] } } }))
      .mockResolvedValueOnce(json({ data: { teams: { nodes: [{ id: "team-1", key: "ENG", name: "Eng" }] } } }))
      .mockResolvedValueOnce(json({ data: { issueCreate: { success: true, issue: { id, identifier: "ENG-1", url: "https://linear.app/x/ENG-1", title: "Bug" } } } }));
    expect(await linear.run({ workspaceId: ws, actor, fetch: f1, idempotencyKey: key }, { team: "ENG", title: "Bug" })).toMatchObject({ identifier: "ENG-1" });
    expect(JSON.parse(f1.mock.calls[0][1].body).variables).toEqual({ id });
    expect(JSON.parse(f1.mock.calls[2][1].body).variables.input).toMatchObject({ id, teamId: "team-1", title: "Bug" });
    // Retry after a crash: the issue exists → returned, nothing created.
    const f2 = vi.fn().mockResolvedValueOnce(json({ data: { issues: { nodes: [{ id, identifier: "ENG-1", url: "https://linear.app/x/ENG-1", title: "Bug" }] } } }));
    expect(await linear.run({ workspaceId: ws, actor, fetch: f2, idempotencyKey: key }, { team: "ENG", title: "Bug" })).toMatchObject({ identifier: "ENG-1", alreadyCreated: true });
    expect(f2).toHaveBeenCalledOnce();
  });
});
