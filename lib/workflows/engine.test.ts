/**
 * Workflow engine, approvals, scheduler and event triggers against a real database (corely_test).
 * Slack is reached through a mocked global fetch; nothing leaves the process.
 */
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { describeDb } from "@/lib/test-utils";

process.env.ENCRYPTION_KEY ||= "workflow-engine-test-key";

describeDb("workflow engine (DB)", async () => {
  const { prisma } = await import("@/lib/db");
  const { encrypt } = await import("@/lib/crypto");
  const engine = await import("./engine");
  const approvals = await import("./approvals");
  const triggers = await import("./triggers");
  const save = await import("./save");
  const { DefaultRoles } = await import("@/lib/rbac");

  const tag = randomUUID().slice(0, 8);
  let ws = "";
  let owner: { id: string; name: string | null; email: string; workspaceId: string; workspaceRole: { permissions: unknown } | null };
  let admin: typeof owner;
  let viewer: typeof owner;
  let sourceId = "";
  const fetchMock = vi.fn();
  const noSleep = async () => {};

  async function loadUser(id: string) {
    return prisma.user.findUniqueOrThrow({ where: { id }, include: { workspaceRole: true } });
  }

  async function makeWorkflow(steps: unknown[], extra: Record<string, unknown> = {}) {
    return prisma.workflow.create({
      data: {
        workspaceId: ws,
        title: `WF ${randomUUID().slice(0, 6)}`,
        desc: "",
        icon: "GitBranch",
        iconBg: "",
        iconCol: "",
        triggerType: "Manual",
        triggerIcon: "Play",
        triggerDesc: "",
        owner: "OW",
        ownerBg: "",
        ownerName: "Owner",
        createdById: owner.id,
        definition: { steps } as object,
        trigger: { type: "manual" },
        ...extra,
      },
    });
  }

  const slackOk = (ts = "1700000000.000100") =>
    new Response(JSON.stringify({ ok: true, channel: "C123", ts }), { status: 200, headers: { "content-type": "application/json" } });

  beforeAll(async () => {
    ws = (await prisma.workspace.create({ data: { name: `WF ${tag}`, slug: `wf-${tag}` } })).id;
    const memberRole = await prisma.workspaceRole.create({
      data: { workspaceId: ws, name: "Developer", permissions: [...DefaultRoles.DEVELOPER.permissions] },
    });
    const adminRole = await prisma.workspaceRole.create({ data: { workspaceId: ws, name: "Admin", permissions: [...DefaultRoles.ADMIN.permissions] } });
    const viewerRole = await prisma.workspaceRole.create({ data: { workspaceId: ws, name: "Viewer", permissions: [...DefaultRoles.VIEWER.permissions] } });
    const mk = (email: string, roleId: string, name: string) =>
      prisma.user.create({ data: { workspaceId: ws, email: `${email}-${tag}@example.test`, name, role: "member", roleId } });
    owner = await loadUser((await mk("owner", memberRole.id, "Olive Owner")).id);
    admin = await loadUser((await mk("admin", adminRole.id, "Ada Admin")).id);
    viewer = await loadUser((await mk("viewer", viewerRole.id, "Vic Viewer")).id);
    sourceId = (
      await prisma.source.create({
        data: { workspaceId: ws, userId: owner.id, type: "slack", name: "Slack", accessToken: encrypt("xoxb-test-token"), config: { teamId: "T1", scope: "channels:read,chat:write" } },
      })
    ).id;
  });

  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });
  afterAll(async () => {
    await prisma.workspace.delete({ where: { id: ws } }).catch(() => {});
  });

  it("runs steps in order with templating, conditions and skipped branches", async () => {
    const wf = await makeWorkflow([
      { key: "check", type: "condition", config: { left: "{{ trigger.count }}", operator: "greater_than", right: "1" } },
      { key: "yes", type: "corely.notify", config: { title: "Count is {{ trigger.count }}", message: "From {{ workflow.title }}" }, when: { step: "check", equals: true } },
      { key: "no", type: "corely.notify", config: { title: "small", message: "x" }, when: { step: "check", equals: false } },
      { key: "mem", type: "corely.create_memory", config: { title: "Saw {{ steps.check.result }}", content: "count {{ trigger.count }}" } },
    ]);
    const run = await engine.startRun({ workspaceId: ws, workflowId: wf.id, trigger: "manual", input: { count: 3 }, createdById: owner.id });
    expect(run.status).toBe("queued");
    expect(await prisma.job.count({ where: { id: run.jobId, type: engine.WORKFLOW_RUN_JOB } })).toBe(1);

    const result = await engine.executeRun(run.id);
    expect(result.status).toBe("succeeded");
    const steps = await prisma.workflowRunStep.findMany({ where: { runId: run.id } });
    const by = Object.fromEntries(steps.map((s) => [s.stepKey, s]));
    expect(by.check.status).toBe("succeeded");
    expect(by.check.output).toMatchObject({ result: true });
    expect(by.yes.status).toBe("succeeded");
    expect(by.no.status).toBe("skipped");
    expect(by.mem.input).toMatchObject({ title: "Saw true", content: "count 3" });

    const note = await prisma.notification.findFirst({ where: { workspaceId: ws, userId: owner.id, title: "Count is 3" } });
    expect(note?.message).toBe(`From ${wf.title}`);
    const memory = await prisma.orgMemory.findFirst({ where: { workspaceId: ws, title: "Saw true" } });
    expect(memory).toMatchObject({ authorId: owner.id, sourceName: "Workflow" });
    const updated = await prisma.workflow.findUniqueOrThrow({ where: { id: wf.id } });
    expect(updated.executions).toBe(1);
    // Running again does nothing.
    expect((await engine.executeRun(run.id)).status).toBe("succeeded");
  });

  it("fails a step with invalid input after templating, with a clear error", async () => {
    const wf = await makeWorkflow([{ key: "n", type: "corely.notify", config: { title: "{{ trigger.missing }}", message: "x" } }]);
    const run = await engine.startRun({ workspaceId: ws, workflowId: wf.id, trigger: "manual", createdById: owner.id });
    expect((await engine.executeRun(run.id)).status).toBe("failed");
    const r = await prisma.workflowRun.findUniqueOrThrow({ where: { id: run.id }, include: { steps: true } });
    expect(r.error).toMatch(/invalid input/i);
    expect(r.steps[0].status).toBe("failed");
  });

  it("pauses behind an approval, executes the action as the owner on approve, and resumes", async () => {
    const wf = await makeWorkflow([
      { key: "post", type: "slack.post_message", config: { channel: "#eng", text: "Hi <!channel> {{ trigger.who }}" } },
      { key: "after", type: "corely.notify", config: { title: "Posted {{ steps.post.ts }}", message: "ok" } },
    ]);
    const run = await engine.startRun({ workspaceId: ws, workflowId: wf.id, trigger: "manual", input: { who: "team" }, createdById: owner.id });
    expect((await engine.executeRun(run.id)).status).toBe("waiting_approval");
    expect(fetchMock).not.toHaveBeenCalled();

    const approval = await prisma.approval.findFirstOrThrow({ where: { runId: run.id } });
    expect(approval).toMatchObject({ status: "pending", actionType: "slack.post_message", requestedById: owner.id });
    expect(approval.summary).toContain("#eng");
    expect(approval.payload).toMatchObject({ channel: "#eng", text: "Hi <!channel> team" });
    // Approvers are told: the owner and members with workflows:approve.
    const notified = await prisma.notification.findMany({ where: { workspaceId: ws, link: `/dashboard/approvals?id=${approval.id}` } });
    expect(new Set(notified.map((n) => n.userId))).toEqual(new Set([owner.id, admin.id]));

    // A viewer can neither see nor decide it.
    expect(approvals.canDecide(viewer, approval)).toBe(false);
    await expect(approvals.decideApproval({ approvalId: approval.id, user: viewer, decision: "approve" })).rejects.toMatchObject({ status: 404 });
    expect(approvals.canDecide(owner, approval)).toBe(true);
    expect(approvals.canDecide(admin, approval)).toBe(true);
    expect(await approvals.countPendingFor(admin)).toBeGreaterThanOrEqual(1);

    fetchMock.mockResolvedValueOnce(slackOk("1700000000.000200"));
    const outcome = await approvals.decideApproval({ approvalId: approval.id, user: admin, decision: "approve" });
    expect(outcome.error).toBeUndefined();
    expect(outcome.approval.status).toBe("executed");
    expect(fetchMock).toHaveBeenCalledOnce();
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("https://slack.com/api/chat.postMessage");
    expect(init.headers.Authorization).toBe("Bearer xoxb-test-token");
    // Broadcast mention defused.
    expect(JSON.parse(init.body)).toMatchObject({ channel: "eng", text: "Hi @channel team" });

    // Deciding twice is refused.
    await expect(approvals.decideApproval({ approvalId: approval.id, user: owner, decision: "approve" })).rejects.toMatchObject({ status: 409 });

    expect((await prisma.workflowRun.findUniqueOrThrow({ where: { id: run.id } })).status).toBe("queued");
    expect((await engine.executeRun(run.id)).status).toBe("succeeded");
    expect(await prisma.notification.count({ where: { workspaceId: ws, title: "Posted 1700000000.000200" } })).toBe(1);
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(await prisma.auditLog.count({ where: { workspaceId: ws, action: "approval.approve", targetId: approval.id } })).toBe(1);
  });

  it("a rejection cancels the run and runs nothing", async () => {
    const wf = await makeWorkflow([{ key: "post", type: "slack.post_message", config: { channel: "C123", text: "x" } }]);
    const run = await engine.startRun({ workspaceId: ws, workflowId: wf.id, trigger: "manual", createdById: owner.id });
    await engine.executeRun(run.id);
    const approval = await prisma.approval.findFirstOrThrow({ where: { runId: run.id } });
    const out = await approvals.decideApproval({ approvalId: approval.id, user: owner, decision: "reject", reason: "not now" });
    expect(out.approval).toMatchObject({ status: "rejected", reason: "not now", decidedById: owner.id });
    const r = await prisma.workflowRun.findUniqueOrThrow({ where: { id: run.id }, include: { steps: true } });
    expect(r.status).toBe("canceled");
    expect(r.steps[0].status).toBe("failed");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("an action that fails after approval fails the run with the provider's message", async () => {
    const wf = await makeWorkflow([{ key: "post", type: "slack.post_message", config: { channel: "C999", text: "x" } }]);
    const run = await engine.startRun({ workspaceId: ws, workflowId: wf.id, trigger: "manual", createdById: owner.id });
    await engine.executeRun(run.id);
    const approval = await prisma.approval.findFirstOrThrow({ where: { runId: run.id } });
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ ok: false, error: "not_in_channel" }), { status: 200 }));
    const out = await approvals.decideApproval({ approvalId: approval.id, user: owner, decision: "approve" });
    expect(out.approval.status).toBe("failed");
    expect(out.error).toMatch(/isn't in that channel/);
    expect((await prisma.workflowRun.findUniqueOrThrow({ where: { id: run.id } })).status).toBe("failed");
  });

  it("retries transient errors in process, then hands the run back to the queue, then fails on the last attempt", async () => {
    const steps = [{ key: "post", type: "slack.post_message", config: { channel: "C1", text: "x" }, requiresApproval: false, retries: 1 }];
    // Recovers after one 503.
    const wf = await makeWorkflow(steps);
    const run = await engine.startRun({ workspaceId: ws, workflowId: wf.id, trigger: "manual", createdById: owner.id });
    fetchMock.mockResolvedValueOnce(new Response("", { status: 503 })).mockResolvedValueOnce(slackOk());
    expect((await engine.executeRun(run.id, { sleep: noSleep })).status).toBe("succeeded");
    expect(fetchMock).toHaveBeenCalledTimes(2);

    // Keeps failing: attempt 1 of 3 throws for the queue to retry; the step goes back to pending.
    const wf2 = await makeWorkflow(steps);
    const run2 = await engine.startRun({ workspaceId: ws, workflowId: wf2.id, trigger: "manual", createdById: owner.id });
    fetchMock.mockResolvedValue(new Response("", { status: 503 }));
    await expect(engine.executeRun(run2.id, { attempt: 1, maxAttempts: 3, sleep: noSleep })).rejects.toThrow();
    const step = await prisma.workflowRunStep.findFirstOrThrow({ where: { runId: run2.id } });
    expect(step.status).toBe("pending");
    expect(step.error).toMatch(/Will retry/);
    // Last attempt: the run fails.
    expect((await engine.executeRun(run2.id, { attempt: 3, maxAttempts: 3, sleep: noSleep })).status).toBe("failed");
    expect(await prisma.notification.count({ where: { workspaceId: ws, userId: owner.id, title: { startsWith: "Workflow failed" } } })).toBeGreaterThanOrEqual(1);
  });

  it("does not retry permanent errors", async () => {
    const wf = await makeWorkflow([{ key: "post", type: "slack.post_message", config: { channel: "C1", text: "x" }, requiresApproval: false }]);
    const run = await engine.startRun({ workspaceId: ws, workflowId: wf.id, trigger: "manual", createdById: owner.id });
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ ok: false, error: "channel_not_found" }), { status: 200 }));
    expect((await engine.executeRun(run.id, { attempt: 1, maxAttempts: 3, sleep: noSleep })).status).toBe("failed");
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it("cancel stops a run between steps and expires its approvals", async () => {
    const wf = await makeWorkflow([{ key: "post", type: "slack.post_message", config: { channel: "C1", text: "x" } }]);
    const run = await engine.startRun({ workspaceId: ws, workflowId: wf.id, trigger: "manual", createdById: owner.id });
    await engine.executeRun(run.id);
    expect(await engine.cancelRun(run.id, ws, "Canceled by test")).toBe(true);
    expect((await prisma.approval.findFirstOrThrow({ where: { runId: run.id } })).status).toBe("expired");
    expect(await engine.cancelRun(run.id, ws, "again")).toBe(false);
    // Another workspace can't cancel it.
    expect(await engine.cancelRun(run.id, randomUUID(), "x")).toBe(false);

    const run2 = await engine.startRun({ workspaceId: ws, workflowId: wf.id, trigger: "manual", createdById: owner.id });
    await engine.cancelRun(run2.id, ws, "early");
    expect((await engine.executeRun(run2.id)).status).toBe("canceled");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("expires overdue approvals and fails their runs", async () => {
    const wf = await makeWorkflow([{ key: "post", type: "slack.post_message", config: { channel: "C1", text: "x" } }]);
    const run = await engine.startRun({ workspaceId: ws, workflowId: wf.id, trigger: "manual", createdById: owner.id });
    await engine.executeRun(run.id);
    const approval = await prisma.approval.findFirstOrThrow({ where: { runId: run.id } });
    await prisma.approval.update({ where: { id: approval.id }, data: { expiresAt: new Date(Date.now() - 1000) } });
    await expect(approvals.decideApproval({ approvalId: approval.id, user: owner, decision: "approve" })).rejects.toMatchObject({ status: 409 });
    expect((await prisma.approval.findUniqueOrThrow({ where: { id: approval.id } })).status).toBe("expired");
    expect((await prisma.workflowRun.findUniqueOrThrow({ where: { id: run.id } })).status).toBe("failed");

    const run2 = await engine.startRun({ workspaceId: ws, workflowId: wf.id, trigger: "manual", createdById: owner.id });
    await engine.executeRun(run2.id);
    await prisma.approval.updateMany({ where: { runId: run2.id }, data: { expiresAt: new Date(Date.now() - 1000) } });
    const res = await approvals.expireApprovals();
    expect(res.expired).toBeGreaterThanOrEqual(1);
    expect((await prisma.workflowRun.findUniqueOrThrow({ where: { id: run2.id } })).status).toBe("failed");
  });

  it("Ask proposals can only be confirmed by the person who asked", async () => {
    const { getAction } = await import("@/lib/actions/registry");
    const { toActor } = await import("@/lib/actions/actor");
    const proposal = await approvals.createProposal({
      workspaceId: ws,
      requester: toActor({ ...owner, roleId: null }),
      action: getAction("corely.create_memory")!,
      input: { title: "Decision: ship Friday", content: "We ship Friday.", category: "decision", visibility: "workspace" },
    });
    expect(approvals.canDecide(admin, proposal)).toBe(false);
    await expect(approvals.decideApproval({ approvalId: proposal.id, user: admin, decision: "approve" })).rejects.toMatchObject({ status: 404 });
    // The asker may edit before confirming; the edit is validated.
    await expect(
      approvals.decideApproval({ approvalId: proposal.id, user: owner, decision: "approve", payloadOverride: { title: "", content: "x" } })
    ).rejects.toMatchObject({ status: 422 });
    const out = await approvals.decideApproval({
      approvalId: proposal.id,
      user: owner,
      decision: "approve",
      payloadOverride: { title: "Decision: ship Monday", content: "We ship Monday.", category: "decision" },
    });
    expect(out.approval.status).toBe("executed");
    expect(out.approval.summary).toContain("ship Monday");
    expect(await prisma.orgMemory.count({ where: { workspaceId: ws, title: "Decision: ship Monday", authorId: owner.id, sourceName: "Ask Noviant" } })).toBe(1);
  });

  it("caps active runs per workspace", async () => {
    const wf = await makeWorkflow([{ key: "n", type: "corely.notify", config: { title: "t", message: "m" } }]);
    const before = engine.LIMITS.activeRunsPerWorkspace;
    const active = await prisma.workflowRun.count({ where: { workspaceId: ws, status: { in: engine.ACTIVE_RUN_STATUSES } } });
    engine.LIMITS.activeRunsPerWorkspace = active + 1;
    try {
      await engine.startRun({ workspaceId: ws, workflowId: wf.id, trigger: "manual", createdById: owner.id });
      await expect(engine.startRun({ workspaceId: ws, workflowId: wf.id, trigger: "manual", createdById: owner.id })).rejects.toBeInstanceOf(engine.WorkflowLimitError);
    } finally {
      engine.LIMITS.activeRunsPerWorkspace = before;
    }
  });

  it("fails runs whose owner is no longer a member", async () => {
    const leaver = await prisma.user.create({ data: { workspaceId: ws, email: `leaver-${tag}@example.test`, role: "member", status: "deactivated" } });
    const wf = await makeWorkflow([{ key: "n", type: "corely.notify", config: { title: "t", message: "m" } }], { createdById: leaver.id });
    const run = await engine.startRun({ workspaceId: ws, workflowId: wf.id, trigger: "manual", createdById: owner.id });
    expect((await engine.executeRun(run.id)).status).toBe("failed");
    expect((await prisma.workflowRun.findUniqueOrThrow({ where: { id: run.id } })).error).toMatch(/owner is no longer/);
  });

  it("starts due scheduled workflows once per slot and moves nextRunAt on", async () => {
    const due = new Date(Date.now() - 60_000);
    const wf = await makeWorkflow([{ key: "n", type: "corely.notify", config: { title: "t", message: "m" } }], {
      enabled: true,
      trigger: { type: "schedule", cron: "0 9 * * *", timezone: "Europe/London" },
      nextRunAt: due,
    });
    const first = await triggers.runDueSchedules(new Date());
    expect(first.started).toBeGreaterThanOrEqual(1);
    const runs = await prisma.workflowRun.findMany({ where: { workflowId: wf.id } });
    expect(runs).toHaveLength(1);
    expect(runs[0].trigger).toBe("schedule");
    const after = await prisma.workflow.findUniqueOrThrow({ where: { id: wf.id } });
    expect(after.nextRunAt!.getTime()).toBeGreaterThan(Date.now());
    await triggers.runDueSchedules(new Date());
    expect(await prisma.workflowRun.count({ where: { workflowId: wf.id } })).toBe(1);
    expect(triggers.computeNextRunAt({ type: "schedule", cron: "0 9 * * *", timezone: "UTC" }, false)).toBeNull();
    expect(triggers.computeNextRunAt({ type: "manual" }, true)).toBeNull();
  });

  it("starts event-triggered workflows whose filters match, once per event, never from their own runs", async () => {
    const wf = await makeWorkflow([{ key: "n", type: "corely.notify", config: { title: "Synced {{ trigger.added }}", message: "m" } }], {
      enabled: true,
      trigger: { type: "event", event: "source.synced", filters: [{ field: "added", operator: "greater_than", value: "0" }] },
    });
    const meta = { workspaceId: ws, type: "source.synced", emittedAt: new Date().toISOString() };
    expect((await triggers.handleWorkflowEvent({ sourceId, added: 0 }, meta)).started).toBe(0);
    expect((await triggers.handleWorkflowEvent({ sourceId, added: 2 }, meta)).started).toBe(1);
    // The same event dispatched again (job retry) starts nothing new.
    expect((await triggers.handleWorkflowEvent({ sourceId, added: 2 }, meta)).started).toBe(0);
    // Its own output never re-triggers it, and deep chains stop.
    expect((await triggers.handleWorkflowEvent({ sourceId, added: 5, _workflow: { workflowId: wf.id } }, { ...meta, emittedAt: "x" })).started).toBe(0);
    expect((await triggers.handleWorkflowEvent({ sourceId, added: 5, _workflow: { workflowId: randomUUID(), depth: 3 } }, { ...meta, emittedAt: "y" })).started).toBe(0);
    // Other workspaces' events don't reach it.
    expect((await triggers.handleWorkflowEvent({ added: 9 }, { ...meta, workspaceId: randomUUID(), emittedAt: "z" })).started).toBe(0);
    const run = await prisma.workflowRun.findFirstOrThrow({ where: { workflowId: wf.id } });
    expect(run.trigger).toBe("event");
    expect((await engine.executeRun(run.id)).status).toBe("succeeded");
    expect(await prisma.notification.count({ where: { workspaceId: ws, title: "Synced 2" } })).toBe(1);
  });

  it("save checks: unknown steps, literal values and auto-approval need an admin", () => {
    expect(() => save.checkSteps({ steps: [{ key: "a", type: "nope.nothing", config: {} }] })).toThrow(/unknown action/);
    expect(() => save.checkSteps({ steps: [{ key: "a", type: "slack.post_message", config: { channel: "bad channel!", text: "x" } }] })).toThrow(/Channel|channel/);
    // Templated values are only checked at run time.
    expect(() => save.checkSteps({ steps: [{ key: "a", type: "slack.post_message", config: { channel: "{{ trigger.c }}", text: "{{ steps.x.y }}" } }] })).not.toThrow();
    const auto = { steps: [{ key: "a", type: "slack.post_message", config: { channel: "C1", text: "x" }, requiresApproval: false }] };
    expect(() => save.checkAutoApproval(auto, null, owner)).toThrow(/workspace admin/);
    expect(() => save.checkAutoApproval(auto, null, admin)).not.toThrow();
    // A non-admin may keep an auto-approved step an admin saved, unchanged.
    expect(() => save.checkAutoApproval(auto, auto, owner)).not.toThrow();
    const changed = { steps: [{ ...auto.steps[0], config: { channel: "C2", text: "x" } }] };
    expect(() => save.checkAutoApproval(changed, auto, owner)).toThrow(/workspace admin/);
    // Internal steps never need approval.
    expect(() => save.checkAutoApproval({ steps: [{ key: "n", type: "corely.notify", config: {}, requiresApproval: false }] }, null, owner)).not.toThrow();
    expect(save.changesBehaviour({ trigger: { type: "manual" }, definition: { steps: [] } }, { trigger: { type: "manual" } })).toBe(false);
    expect(save.changesBehaviour({ trigger: { type: "manual" }, definition: { steps: [] } }, { definition: auto })).toBe(true);
  });
});
