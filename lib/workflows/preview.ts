/**
 * Preview a workflow before it is saved or switched on: "what would this post?".
 *
 * Steps that only READ (Ask Noviant, summarise, conditions) run for real, as the person previewing, so
 * they see the actual answer. Every step that changes something (posting, filing an issue, sending
 * email, an HTTP call, a notification, a memory, starting another workflow) is rendered with the
 * earlier results filled in and shown as "would do", and is never called. Nothing is stored: no run,
 * no approval, no audit noise. The trigger gets sample data (the previewer's latest source for a sync
 * event, the filter values for event filters) so templated fields read naturally.
 */
import { prisma } from "@/lib/db";
import { getAction, validateActionInput } from "@/lib/actions/registry";
import { errorText, LIMITS, runActionWithRetries } from "./engine";
import { renderValue, type TemplateContext } from "./template";
import type { WorkflowDefinition, WorkflowTrigger } from "./definition";
import type { ActionActor } from "@/lib/actions/types";

/** Steps that only read: safe to run in a preview. Everything else is shown, never called. */
export const PREVIEW_RUNS: ReadonlySet<string> = new Set(["corely.ask", "corely.summarize", "condition"]);

export type PreviewStatus = "ran" | "would_run" | "skipped" | "failed";

export interface PreviewStep {
  key: string;
  type: string;
  label: string;
  status: PreviewStatus;
  /** Acts in another tool (so it would wait for approval unless turned off). */
  external: boolean;
  needsApproval: boolean;
  /** Plain words: what it did or would do. */
  summary: string | null;
  /** The input after templating (what would be sent). */
  input: Record<string, unknown> | null;
  output: unknown;
  error: string | null;
}

const DAY = 86_400_000;

/** Sample trigger data: realistic enough that `{{ trigger.* }}` reads naturally in the preview. */
export async function sampleTrigger(trigger: WorkflowTrigger, actor: ActionActor): Promise<Record<string, unknown>> {
  const now = new Date();
  if (trigger.type === "manual") return { startedBy: actor.name || actor.email, preview: true };
  if (trigger.type === "schedule") return { scheduledFor: now.toISOString(), preview: true };
  const fromFilters = Object.fromEntries((trigger.filters ?? []).filter((f) => f.operator === "equals" && f.value).map((f) => [f.field, f.value]));
  const sample: Record<string, unknown> = { preview: true, startedAt: new Date(now.getTime() - 7 * DAY).toISOString() };
  if (trigger.event === "source.synced") {
    const source = await prisma.source.findFirst({
      where: { workspaceId: actor.workspaceId, userId: actor.id },
      orderBy: { lastSyncedAt: { sort: "desc", nulls: "last" } },
      select: { id: true },
    });
    Object.assign(sample, { sourceId: source?.id ?? null, runId: "preview", added: 3, updated: 2, deleted: 0, status: "succeeded" });
  } else if (trigger.event === "insight.created") Object.assign(sample, { insightId: "preview", kind: "risk", severity: "high" });
  else if (trigger.event === "memory.created") Object.assign(sample, { memoryId: "preview", category: "decision", projectId: null });
  else if (trigger.event === "approval.decided") Object.assign(sample, { approvalId: "preview", status: "approved", actionType: "slack.post_message" });
  else if (trigger.event === "workflow.completed") Object.assign(sample, { workflowId: "preview", runId: "preview", status: "failed" });
  return { ...sample, ...fromFilters };
}

export async function previewWorkflow(args: {
  actor: ActionActor;
  title: string;
  trigger: WorkflowTrigger;
  definition: WorkflowDefinition;
  /** Injected in tests. */
  sleep?: (ms: number) => Promise<void>;
}): Promise<{ trigger: Record<string, unknown>; steps: PreviewStep[] }> {
  const { actor, definition } = args;
  const triggerData = await sampleTrigger(args.trigger, actor);
  const outputs: Record<string, unknown> = {};
  const ctx: TemplateContext = {
    trigger: triggerData,
    steps: outputs,
    workflow: { id: "preview", title: args.title },
    run: { id: "preview", startedAt: new Date().toISOString() },
    now: new Date().toISOString(),
  };
  const result: PreviewStep[] = [];
  let stopped: string | null = null;

  for (const step of definition.steps) {
    const action = getAction(step.type);
    const base = {
      key: step.key,
      type: step.type,
      label: step.name || action?.label || step.type,
      external: Boolean(action?.external),
      needsApproval: Boolean(step.requiresApproval ?? action?.requiresApproval),
    };
    if (stopped) {
      result.push({ ...base, status: "skipped", summary: stopped, input: null, output: null, error: null });
      continue;
    }
    if (!action) {
      result.push({ ...base, status: "failed", summary: null, input: null, output: null, error: `Unknown step type "${step.type}".` });
      stopped = "An earlier step failed.";
      continue;
    }
    if (step.when) {
      const cond = outputs[step.when.step] as { result?: unknown } | undefined;
      if (cond?.result !== step.when.equals) {
        const out = { skipped: true };
        outputs[step.key] = out;
        result.push({ ...base, status: "skipped", summary: `Skipped: "${step.when.step}" came out ${cond?.result === undefined ? "unknown" : String(cond.result)}.`, input: null, output: out, error: null });
        continue;
      }
    }

    ctx.now = new Date().toISOString();
    const rendered = renderValue(step.config ?? {}, ctx) as Record<string, unknown>;
    const valid = validateActionInput(step.type, rendered);
    if (!valid.ok) {
      result.push({ ...base, status: "failed", summary: null, input: rendered, output: null, error: `Invalid input: ${valid.error}` });
      if (!step.continueOnError) stopped = "An earlier step failed.";
      outputs[step.key] = { error: valid.error };
      continue;
    }
    const summary = safeSummary(action, valid.value);

    if (!PREVIEW_RUNS.has(step.type)) {
      // Never called in a preview. Later steps can still refer to it; give them a visible placeholder.
      outputs[step.key] = { preview: true };
      result.push({ ...base, status: "would_run", summary, input: valid.value, output: null, error: null });
      continue;
    }

    try {
      const output = await runActionWithRetries(action, {
        workspaceId: actor.workspaceId,
        actor,
        runId: null,
        workflowId: null,
        input: valid.value,
        timeoutSeconds: step.timeoutSeconds ?? LIMITS.defaultStepTimeoutSeconds,
        retries: 0,
        sleep: args.sleep,
      });
      outputs[step.key] = output;
      result.push({ ...base, status: "ran", summary, input: valid.value, output, error: null });
      if (step.type === "condition" && output.result === false && valid.value.stopIfFalse === true) stopped = "The condition was false, so the run would stop here.";
    } catch (err) {
      const message = errorText(err).slice(0, 500);
      outputs[step.key] = { error: message };
      result.push({ ...base, status: "failed", summary, input: valid.value, output: null, error: message });
      if (!step.continueOnError) stopped = "An earlier step failed.";
    }
  }
  return { trigger: triggerData, steps: result };
}

function safeSummary(action: { summarize: (i: never) => string }, input: Record<string, unknown>): string | null {
  try {
    return action.summarize(input as never);
  } catch {
    return null;
  }
}
