/** Workflow and approval routes: permissions, workspace scoping, ownership and the approval inbox (DB). */
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { describeDb } from "@/lib/test-utils";
import { actAs, authMock, createAccessFixture } from "@/lib/test-access-fixtures";

process.env.ENCRYPTION_KEY ||= "workflow-routes-test-key";
process.env.JOBS_RUN_INLINE = "false";
vi.mock("@/lib/auth-server", () => authMock);
vi.mock("@/lib/rate-limit", () => ({ rateLimit: vi.fn(async () => ({ success: true })) }));

const req = (url: string, method = "GET", body?: unknown) =>
  new Request(`http://localhost${url}`, { method, ...(body !== undefined ? { body: JSON.stringify(body), headers: { "content-type": "application/json" } } : {}) });
const p = <T extends Record<string, string>>(v: T) => ({ params: Promise.resolve(v) });

describeDb("workflow + approval routes (DB)", async () => {
  const { prisma } = await import("@/lib/db");
  const list = await import("./route");
  const one = await import("./[id]/route");
  const run = await import("./[id]/run/route");
  const runs = await import("./[id]/runs/route");
  const cancel = await import("./runs/[runId]/cancel/route");
  const actions = await import("./actions/route");
  const settings = await import("./settings/route");
  const inbox = await import("@/app/api/approvals/route");
  const decide = await import("@/app/api/approvals/[id]/decide/route");
  const count = await import("@/app/api/approvals/count/route");
  const { executeRun } = await import("@/lib/workflows/engine");
  const fx = await createAccessFixture();
  let workflowId = "";

  beforeAll(async () => {
    // A Slack connection with chat:write, so the post step can run once approved.
    const { encrypt } = await import("@/lib/crypto");
    await prisma.source.update({ where: { id: fx.sources.adminSlack.id }, data: { accessToken: encrypt("xoxb-r"), config: { scope: "chat:write" } } });
  });
  afterAll(async () => {
    await fx.cleanup();
  });

  it("only workflows:manage creates; viewers can read", async () => {
    actAs(fx.users.viewer);
    expect((await list.POST(req("/api/workflows", "POST", { title: "x" }))).status).toBe(403);
    expect((await list.GET()).status).toBe(200);
    actAs(null);
    expect((await list.GET()).status).toBe(401);

    actAs(fx.users.dev);
    const res = await list.POST(
      req("/api/workflows", "POST", {
        title: "Post updates",
        trigger: { type: "manual" },
        definition: { steps: [{ key: "post", type: "slack.post_message", config: { channel: "C1", text: "Hi {{ trigger.startedBy }}" } }] },
      })
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    workflowId = body.data.workflow.id;
    expect(body.data.workflow).toMatchObject({ ownerId: fx.users.dev.id, enabled: false, triggerSummary: "Started by hand" });
  });

  it("rejects invalid definitions and auto-approval from non-admins", async () => {
    actAs(fx.users.dev);
    const bad = await list.POST(req("/api/workflows", "POST", { title: "x", trigger: { type: "schedule", cron: "nope", timezone: "UTC" } }));
    expect(bad.status).toBe(400);
    const auto = await list.POST(
      req("/api/workflows", "POST", { title: "x", definition: { steps: [{ key: "p", type: "slack.post_message", config: { channel: "C1", text: "x" }, requiresApproval: false }] } })
    );
    expect(auto.status).toBe(403);
    actAs(fx.users.admin);
    const ok = await list.POST(
      req("/api/workflows", "POST", { title: "Auto", definition: { steps: [{ key: "p", type: "slack.post_message", config: { channel: "C1", text: "x" }, requiresApproval: false }] } })
    );
    expect(ok.status).toBe(200);
  });

  it("enabling a schedule computes nextRunAt; editing steps makes the editor the owner", async () => {
    actAs(fx.users.admin);
    const res = await one.PATCH(req(`/api/workflows/${workflowId}`, "PATCH", { enabled: true, trigger: { type: "schedule", cron: "0 9 * * 1-5", timezone: "Europe/London" } }), p({ id: workflowId }));
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.data.workflow.nextRunAt).toBeTruthy();
    expect(body.data.ownerChanged).toBe(true);
    expect(body.data.workflow.ownerId).toBe(fx.users.admin.id);
    // Turning it off clears the schedule; a title change alone keeps the owner.
    actAs(fx.users.dev);
    const off = await (await one.PATCH(req(`/api/workflows/${workflowId}`, "PATCH", { enabled: false, title: "Renamed" }), p({ id: workflowId }))).json();
    expect(off.data.workflow).toMatchObject({ enabled: false, nextRunAt: null, ownerId: fx.users.admin.id, title: "Renamed" });
    expect(await prisma.auditLog.count({ where: { workspaceId: fx.workspace.id, action: { in: ["workflow.create", "workflow.update", "workflow.enable", "workflow.disable"] } } })).toBeGreaterThanOrEqual(3);
  });

  it("runs, routes the approval to people who may decide, and executes on approve", async () => {
    actAs(fx.users.viewer);
    expect((await run.POST(req(`/api/workflows/${workflowId}/run`, "POST"), p({ id: workflowId }))).status).toBe(403);
    actAs(fx.users.dev);
    // Only the owner may pass input values.
    expect((await run.POST(req(`/api/workflows/${workflowId}/run`, "POST", { input: { x: "1" } }), p({ id: workflowId }))).status).toBe(403);
    const started = await run.POST(req(`/api/workflows/${workflowId}/run`, "POST"), p({ id: workflowId }));
    expect(started.status).toBe(202);
    const runId = (await started.json()).data.run.id;
    await executeRun(runId);

    // dev isn't the owner (admin took over) and has no workflows:approve: the inbox is empty for them.
    const devInbox = await (await inbox.GET(req("/api/approvals"))).json();
    expect(devInbox.data.approvals.filter((a: { runId: string }) => a.runId === runId)).toHaveLength(0);
    const approval = await prisma.approval.findFirstOrThrow({ where: { runId } });
    expect((await decide.POST(req(`/api/approvals/${approval.id}/decide`, "POST", { decision: "approve" }), p({ id: approval.id }))).status).toBe(404);

    actAs(fx.users.admin);
    const adminInbox = await (await inbox.GET(req("/api/approvals"))).json();
    const item = adminInbox.data.approvals.find((a: { id: string }) => a.id === approval.id);
    expect(item).toMatchObject({ canDecide: true, workflowTitle: "Renamed", kind: "workflow" });
    expect((await (await count.GET()).json()).data.pending).toBeGreaterThanOrEqual(1);

    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ ok: true, ts: "1.2", channel: "C1" })));
    vi.stubGlobal("fetch", fetchMock);
    try {
      const res = await decide.POST(req(`/api/approvals/${approval.id}/decide`, "POST", { decision: "approve" }), p({ id: approval.id }));
      const body = await res.json();
      expect(res.status).toBe(200);
      expect(body.data.approval.status).toBe("executed");
      expect(body.data.result).toMatchObject({ ts: "1.2" });
    } finally {
      vi.unstubAllGlobals();
    }
    const history = await (await runs.GET(req(`/api/workflows/${workflowId}/runs`), p({ id: workflowId }))).json();
    expect(history.data.runs[0]).toMatchObject({ id: runId, status: "queued" });
    expect(history.data.runs[0].steps[0]).toMatchObject({ key: "post", status: "succeeded" });
  });

  it("reports impact: runs, actions taken, time saved, and each workflow's recent runs", async () => {
    // Finish the approved run from the previous test.
    const last = await prisma.workflowRun.findFirstOrThrow({ where: { workflowId }, orderBy: { createdAt: "desc" } });
    await executeRun(last.id);
    // A time-saved figure is not a behaviour change: the owner stays.
    actAs(fx.users.dev);
    const current = await prisma.workflow.findUniqueOrThrow({ where: { id: workflowId } });
    const patched = await (await one.PATCH(req(`/api/workflows/${workflowId}`, "PATCH", { definition: { ...(current.definition as object), minutesSaved: 20 } }), p({ id: workflowId }))).json();
    expect(patched.data.ownerChanged).toBe(false);
    expect(patched.data.workflow).toMatchObject({ ownerId: fx.users.admin.id, minutesPerRun: 20, estimatedMinutesPerRun: 3 });

    const body = await (await list.GET()).json();
    const wf = body.data.workflows.find((w: { id: string }) => w.id === workflowId);
    expect(wf.recentRuns.length).toBeGreaterThanOrEqual(1);
    expect(wf.recentRuns[0].status).toBe("succeeded");
    expect(wf.stats).toMatchObject({ succeeded: 1, minutesSaved: 20 });
    expect(body.data.impact).toMatchObject({ days: 30, succeeded: 1, actions: 1, minutesSaved: 20 });
  });

  it("drafts a workflow from a sentence (template fallback without Claude), for managers only", async () => {
    const draft = await import("./draft/route");
    const key = process.env.ANTHROPIC_API_KEY;
    delete process.env.ANTHROPIC_API_KEY;
    try {
      actAs(fx.users.viewer);
      expect((await draft.POST(req("/api/workflows/draft", "POST", { sentence: "Every Monday post the leadership brief" }))).status).toBe(403);
      actAs(fx.users.dev);
      expect((await draft.POST(req("/api/workflows/draft", "POST", { sentence: "hi" }))).status).toBe(400);
      const res = await (await draft.POST(req("/api/workflows/draft", "POST", { sentence: "Every Monday send a weekly leadership brief of decisions and risks", timezone: "Europe/Paris" }))).json();
      expect(res.data).toMatchObject({ source: "template", templateId: "leadership-brief", draft: { enabled: false, trigger: { timezone: "Europe/Paris" } } });
      expect(await prisma.workflow.count({ where: { workspaceId: fx.workspace.id, title: "Monday leadership brief" } })).toBe(0);
    } finally {
      if (key !== undefined) process.env.ANTHROPIC_API_KEY = key;
    }
  });

  it("previews a draft for managers only, and stores and sends nothing", async () => {
    const preview = await import("./preview/route");
    const body = { title: "Try", trigger: { type: "manual" }, definition: { steps: [{ key: "post", type: "slack.post_message", config: { channel: "#x", text: "Hello {{ trigger.startedBy }}" } }] } };
    actAs(fx.users.viewer);
    expect((await preview.POST(req("/api/workflows/preview", "POST", body))).status).toBe(403);
    actAs(fx.users.dev);
    const [runsBefore, approvalsBefore] = await Promise.all([prisma.workflowRun.count(), prisma.approval.count()]);
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    try {
      const res = await (await preview.POST(req("/api/workflows/preview", "POST", body))).json();
      expect(res.data.steps[0]).toMatchObject({ status: "would_run", needsApproval: true, input: { channel: "#x" } });
      expect(res.data.steps[0].input.text).toMatch(/^Hello /);
    } finally {
      vi.unstubAllGlobals();
    }
    expect(fetchMock).not.toHaveBeenCalled();
    expect(await prisma.workflowRun.count()).toBe(runsBefore);
    expect(await prisma.approval.count()).toBe(approvalsBefore);
    expect((await preview.POST(req("/api/workflows/preview", "POST", { definition: { steps: [] } }))).status).toBe(400);
  });

  it("cancel needs workflows:run and the same workspace", async () => {
    actAs(fx.users.dev);
    const started = await (await run.POST(req(`/api/workflows/${workflowId}/run`, "POST"), p({ id: workflowId }))).json();
    actAs(fx.users.viewer);
    expect((await cancel.POST(req("/x", "POST"), p({ runId: started.data.run.id }))).status).toBe(403);
    actAs(fx.users.dev);
    expect((await cancel.POST(req("/x", "POST"), p({ runId: started.data.run.id }))).status).toBe(200);
    expect((await cancel.POST(req("/x", "POST"), p({ runId: started.data.run.id }))).status).toBe(409);
  });

  it("lists actions with connection state; only admins edit the HTTP allow-list", async () => {
    actAs(fx.users.viewer);
    const body = await (await actions.GET()).json();
    const linear = body.data.actions.find((a: { type: string }) => a.type === "linear.create_issue");
    expect(linear.availability).toMatchObject({ available: false });
    expect(body.data.actions.find((a: { type: string }) => a.type === "slack.post_message").schema.properties.channel).toBeTruthy();
    expect((await settings.PUT(req("/x", "PUT", { httpAllowedHosts: ["hooks.example.com"] }))).status).toBe(403);
    actAs(fx.users.admin);
    expect((await settings.PUT(req("/x", "PUT", { httpAllowedHosts: ["localhost"] }))).status).toBe(400);
    const ok = await settings.PUT(req("/x", "PUT", { httpAllowedHosts: ["hooks.example.com", "*.acme.io"] }));
    expect((await ok.json()).data.httpAllowedHosts).toEqual(["hooks.example.com", "*.acme.io"]);
    const ws = await prisma.workspace.findUniqueOrThrow({ where: { id: fx.workspace.id } });
    expect((ws.settings as Record<string, unknown>).workflowHttpAllowedHosts).toEqual(["hooks.example.com", "*.acme.io"]);
  });

  it("delete is workspace-scoped", async () => {
    actAs(fx.users.dev);
    expect((await one.DELETE(req("/x", "DELETE"), p({ id: "00000000-0000-4000-8000-000000000000" }))).status).toBe(404);
    expect((await one.DELETE(req("/x", "DELETE"), p({ id: workflowId }))).status).toBe(200);
    expect(await prisma.workflowRun.count({ where: { workflowId } })).toBe(0);
  });
});
