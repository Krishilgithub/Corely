/**
 * What an executable workflow is (AI-03): a trigger plus ordered steps.
 *
 *   trigger:    { type: "manual" }
 *             | { type: "schedule", cron: "0 9 * * 1-5", timezone: "Europe/London" }
 *             | { type: "event", event: "source.synced", filters: [{ field: "added", operator: "greater_than", value: "0" }] }
 *   definition: { steps: [{ key: "ask", type: "corely.ask", config: { question: "…" } },
 *                         { key: "post", type: "slack.post_message", config: { channel: "#eng", text: "{{ steps.ask.answer }}" },
 *                           requiresApproval: true, when: { step: "check", equals: true } }] }
 *
 * Step configs are validated against the action's schema when the step runs (after templating), and
 * shallowly when saved (unknown step types and invalid literal values are rejected).
 */
import { z } from "zod";
import { CONDITION_OPERATORS } from "./template";
import { isValidCron, isValidTimeZone } from "./cron";
import { MAX_MINUTES_SAVED } from "./impact";

/** Events a workflow can start on (emitted through lib/events.ts). */
export const WORKFLOW_EVENTS = [
  { value: "source.synced", label: "A source finished syncing", fields: ["sourceId", "runId", "added", "updated", "deleted", "status"] },
  { value: "memory.created", label: "A memory was recorded", fields: ["memoryId", "category", "projectId"] },
  { value: "insight.created", label: "An insight was created", fields: ["insightId", "kind", "severity"] },
  { value: "approval.decided", label: "An approval was decided", fields: ["approvalId", "status", "actionType"] },
  { value: "workflow.completed", label: "Another workflow finished", fields: ["workflowId", "runId", "status"] },
] as const;
export type WorkflowEventType = (typeof WORKFLOW_EVENTS)[number]["value"];
const EVENT_VALUES = WORKFLOW_EVENTS.map((e) => e.value) as [WorkflowEventType, ...WorkflowEventType[]];

export const MAX_STEPS = 20;
export const MAX_FILTERS = 5;

export const filterSchema = z.object({
  field: z.string().trim().min(1, "Pick a field to filter on.").max(100).regex(/^[A-Za-z_][\w.-]*$/, "Use a field name such as sourceId or added."),
  operator: z.enum(CONDITION_OPERATORS),
  value: z.string().max(500).optional().default(""),
});
export type TriggerFilter = z.infer<typeof filterSchema>;

export const triggerSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("manual") }),
  z.object({
    type: z.literal("schedule"),
    cron: z.string().trim().min(1).max(100).refine(isValidCron, "That schedule isn't a valid cron expression (minute hour day month weekday)."),
    timezone: z.string().trim().min(1).max(64).default("UTC").refine(isValidTimeZone, "Unknown time zone."),
  }),
  z.object({
    type: z.literal("event"),
    event: z.enum(EVENT_VALUES),
    filters: z.array(filterSchema).max(MAX_FILTERS).optional().default([]),
  }),
]);
export type WorkflowTrigger = z.infer<typeof triggerSchema>;

export const STEP_KEY_RE = /^[a-z][a-z0-9_]{0,39}$/;

export const stepSchema = z.object({
  key: z.string().regex(STEP_KEY_RE, "Step keys are lower-case letters, digits and _ (e.g. post_update)."),
  type: z.string().min(1).max(64),
  name: z.string().trim().max(120).optional(),
  config: z.record(z.string(), z.unknown()).default({}),
  /** Omitted = the action's default. false on an external action needs a workspace admin. */
  requiresApproval: z.boolean().optional(),
  /** Run only when an earlier `condition` step came out true/false. */
  when: z.object({ step: z.string().regex(STEP_KEY_RE), equals: z.boolean() }).optional(),
  /** Per-step overrides. */
  retries: z.number().int().min(0).max(5).optional(),
  timeoutSeconds: z.number().int().min(5).max(300).optional(),
  /** Keep going when this step fails (its error is recorded). */
  continueOnError: z.boolean().optional(),
});
export type WorkflowStep = z.infer<typeof stepSchema>;

export const definitionSchema = z
  .object({
    steps: z.array(stepSchema).max(MAX_STEPS, `A workflow can have at most ${MAX_STEPS} steps.`).default([]),
    /** Minutes of someone's time one successful run saves (lib/workflows/impact.ts). Omitted = estimated from the steps. */
    minutesSaved: z.number().int().min(0).max(MAX_MINUTES_SAVED, `Keep the time saved under ${MAX_MINUTES_SAVED} minutes a run.`).optional(),
  })
  .superRefine((def, ctx) => {
    const seen = new Set<string>();
    def.steps.forEach((step, i) => {
      if (seen.has(step.key)) ctx.addIssue({ code: "custom", message: `Two steps use the key "${step.key}".`, path: ["steps", i, "key"] });
      if (step.when) {
        const target = def.steps.findIndex((s) => s.key === step.when!.step);
        if (target === -1 || target >= i) {
          ctx.addIssue({ code: "custom", message: `Step "${step.key}" depends on "${step.when.step}", which must be an earlier step.`, path: ["steps", i, "when"] });
        } else if (def.steps[target].type !== "condition") {
          ctx.addIssue({ code: "custom", message: `Step "${step.key}" can only depend on a condition step.`, path: ["steps", i, "when"] });
        }
      }
      seen.add(step.key);
    });
  });
export type WorkflowDefinition = z.infer<typeof definitionSchema>;

/** Read a stored trigger, falling back to manual for legacy or broken rows. */
export function readTrigger(value: unknown): WorkflowTrigger {
  const parsed = triggerSchema.safeParse(value);
  return parsed.success ? parsed.data : { type: "manual" };
}

export function readDefinition(value: unknown): WorkflowDefinition {
  const parsed = definitionSchema.safeParse(value);
  return parsed.success ? parsed.data : { steps: [] };
}

/** Legacy presentation columns (triggerType / triggerIcon) kept in step with the real trigger. */
export function legacyTriggerColumns(trigger: WorkflowTrigger): { triggerType: string; triggerIcon: string } {
  if (trigger.type === "schedule") return { triggerType: "Schedule", triggerIcon: "Clock" };
  if (trigger.type === "event") return { triggerType: "Event", triggerIcon: "Zap" };
  return { triggerType: "Manual", triggerIcon: "Play" };
}
