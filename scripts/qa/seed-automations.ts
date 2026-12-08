/** QA only: workflows built from templates, with 30 days of run history, for Automations screenshots. */
import { prisma } from "@/lib/db";
import { TEMPLATES } from "@/lib/workflows/templates";
import { legacyTriggerColumns } from "@/lib/workflows/definition";

const email = process.argv[2] ?? "admin@acme-qa.test";
const plan: Array<{ id: string; enabled: boolean; runs: Array<"succeeded" | "failed" | "waiting_approval"> }> = [
  { id: "leadership-brief", enabled: true, runs: ["succeeded", "succeeded", "succeeded", "succeeded"] },
  { id: "blocker-alert", enabled: true, runs: [..."ssssssssfssssssssssf"].map((c) => (c === "s" ? "succeeded" : "failed")) },
  { id: "deal-followups", enabled: true, runs: Array(16).fill("succeeded") },
  { id: "support-themes", enabled: true, runs: ["succeeded", "succeeded", "succeeded", "waiting_approval"] },
  { id: "decision-log", enabled: false, runs: [] },
];

async function main() {
  const user = await prisma.user.findFirstOrThrow({ where: { email } });
  const workspaceId = user.workspaceId;
  for (const p of plan) {
    const t = TEMPLATES.find((x) => x.id === p.id)!;
    const trigger = t.draft.trigger.type === "schedule" ? { ...t.draft.trigger, timezone: "Europe/London" } : t.draft.trigger;
    const wf = await prisma.workflow.create({
      data: {
        workspaceId, title: t.draft.title, desc: t.draft.desc, icon: t.draft.icon, iconBg: "", iconCol: "", ...legacyTriggerColumns(trigger as never),
        triggerDesc: "", status: p.enabled ? "Active" : "Draft", owner: "AA", ownerBg: "", ownerName: user.name ?? user.email,
        trigger: trigger as object, definition: { steps: t.draft.steps, ...(t.draft.minutesSaved ? { minutesSaved: t.draft.minutesSaved } : {}) } as object,
        enabled: p.enabled, createdById: user.id, executions: p.runs.filter((r) => r !== "waiting_approval").length,
      },
    });
    const n = p.runs.length;
    for (let i = 0; i < n; i++) {
      const status = p.runs[i];
      const at = new Date(Date.now() - ((n - i) * 27) / n * 86_400_000 + 3_600_000);
      const run = await prisma.workflowRun.create({
        data: { workspaceId, workflowId: wf.id, status, trigger: "schedule", input: { steps: t.draft.steps, trigger: {} } as object, createdAt: at, startedAt: at, finishedAt: status === "waiting_approval" ? null : new Date(at.getTime() + 40_000), error: status === "failed" ? "Slack: channel_not_found" : null },
      });
      for (const [j, s] of t.draft.steps.entries()) {
        const stepStatus = status === "succeeded" ? "succeeded" : j === 0 ? "succeeded" : status === "failed" ? "failed" : "waiting_approval";
        await prisma.workflowRunStep.create({ data: { runId: run.id, stepKey: s.key, type: s.type, status: stepStatus, startedAt: at, finishedAt: at } });
      }
    }
  }
  console.log("seeded automations in", workspaceId);
}
main().finally(() => prisma.$disconnect());
