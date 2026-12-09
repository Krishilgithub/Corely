/**
 * Validating and saving workflow definitions (used by app/api/workflows/**).
 *
 * Ownership rule: a workflow runs AS its owner (their sources, document ACLs and tool accounts). So
 * whoever changes WHAT it does (trigger or steps) becomes its owner; otherwise a colleague with
 * workflows:manage could edit someone else's workflow to read that person's private documents.
 * Auto-approval: an external step saved without approval needs settings:manage (workspace admin),
 * unless that exact step was already saved that way.
 */
import { z } from "zod";
import { hasPermission } from "@/lib/rbac";
import { WorkflowPermissions } from "@/lib/rbac";
import { getAction } from "@/lib/actions/registry";
import { definitionSchema, triggerSchema, type WorkflowDefinition, type WorkflowStep, type WorkflowTrigger } from "./definition";
import { hasTemplate } from "./template";

export const workflowBodySchema = z.object({
  title: z.string().trim().min(1, "Give the workflow a name.").max(120, "Keep the name under 120 characters."),
  desc: z.string().trim().max(1000, "Keep the description under 1,000 characters.").default(""),
  icon: z.string().trim().min(1).max(40).default("GitBranch"),
  trigger: triggerSchema.default({ type: "manual" }),
  definition: definitionSchema.default({ steps: [] }),
  enabled: z.boolean().default(false),
});
export const workflowPatchSchema = z.object({
  title: workflowBodySchema.shape.title.optional(),
  desc: z.string().trim().max(1000).optional(),
  icon: z.string().trim().min(1).max(40).optional(),
  trigger: triggerSchema.optional(),
  definition: definitionSchema.optional(),
  enabled: z.boolean().optional(),
});

export class WorkflowSaveError extends Error {
  readonly status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.name = "WorkflowSaveError";
    this.status = status;
  }
}

interface Editor {
  id: string;
  workspaceRole: { permissions: unknown } | null;
}

/** Check step types and the literal (non-template) values of each step against its action schema. */
export function checkSteps(definition: WorkflowDefinition): void {
  for (const step of definition.steps) {
    const action = getAction(step.type);
    if (!action) throw new WorkflowSaveError(`Step "${step.key}" uses an unknown action "${step.type}".`);
    const parsed = action.input.safeParse(step.config ?? {});
    if (parsed.success) continue;
    for (const issue of parsed.error.issues) {
      const top = issue.path[0];
      const value = typeof top === "string" ? (step.config ?? {})[top] : undefined;
      // Templated values are checked when the step runs.
      if (typeof value === "string" && hasTemplate(value)) continue;
      if (Array.isArray(value) && value.some((v) => typeof v === "string" && hasTemplate(v))) continue;
      const label = step.name || action.label;
      throw new WorkflowSaveError(`${label}: ${issue.path.length ? `${issue.path.join(".")} — ` : ""}${issue.message}`);
    }
  }
}

function sameStep(a: WorkflowStep, b: WorkflowStep | undefined): boolean {
  return Boolean(b) && JSON.stringify(a) === JSON.stringify(b);
}

/** Refuse new or changed auto-approved external steps from non-admins. */
export function checkAutoApproval(definition: WorkflowDefinition, previous: WorkflowDefinition | null, editor: Editor): void {
  const admin = hasPermission(editor.workspaceRole?.permissions, WorkflowPermissions.AUTO_APPROVE);
  for (const step of definition.steps) {
    const action = getAction(step.type);
    if (!action?.requiresApproval || step.requiresApproval !== false) continue;
    if (admin) continue;
    const before = previous?.steps.find((s) => s.key === step.key);
    if (!sameStep(step, before)) {
      throw new WorkflowSaveError(`Only a workspace admin can let “${step.name || action.label}” run without approval.`, 403);
    }
  }
}

/** Did the change touch what the workflow does (so the editor becomes its owner)? */
export function changesBehaviour(
  prev: { trigger: unknown; definition: unknown },
  next: { trigger?: WorkflowTrigger; definition?: WorkflowDefinition }
): boolean {
  const norm = (v: unknown) => JSON.stringify(v ?? null);
  return (next.trigger !== undefined && norm(next.trigger) !== norm(triggerSchema.safeParse(prev.trigger).data ?? prev.trigger)) ||
    // Only the steps: the time-saved figure (minutesSaved) doesn't change what the workflow reads or does.
    (next.definition !== undefined && norm(next.definition.steps) !== norm((definitionSchema.safeParse(prev.definition).data ?? (prev.definition as { steps?: unknown } | null))?.steps));
}

export function initialsOf(name: string | null | undefined, email: string): string {
  const words = (name || "").trim().split(/\s+/).filter(Boolean);
  if (words.length >= 2) return (words[0][0] + words[1][0]).toUpperCase();
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
  return email.slice(0, 2).toUpperCase();
}
