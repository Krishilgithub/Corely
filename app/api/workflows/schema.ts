import { z } from "zod";

/**
 * What a workflow definition may contain. Corely has no workflow engine yet, so
 * these are saved definitions only: nothing here is ever executed.
 *
 * Colours are not stored any more: the UI picks them from design tokens. The
 * legacy iconBg / iconCol / ownerBg columns are kept (the schema requires them)
 * and are written as empty strings.
 */
export const TRIGGER_TYPES = ["Schedule", "Event", "Condition"] as const;
export const WORKFLOW_STATUSES = ["Draft", "Active", "Inactive"] as const;

const TRIGGER_ICON: Record<(typeof TRIGGER_TYPES)[number], string> = {
  Schedule: "Clock",
  Event: "Zap",
  Condition: "LayoutGrid",
};

const fields = {
  title: z.string().trim().min(1, "Give the workflow a name.").max(120, "Keep the name under 120 characters."),
  desc: z.string().trim().max(1000, "Keep the description under 1,000 characters."),
  icon: z.string().trim().min(1).max(40),
  triggerType: z.enum(TRIGGER_TYPES),
  triggerDesc: z.string().trim().min(1, "Describe when the workflow should start.").max(200, "Keep the trigger under 200 characters."),
  status: z.enum(WORKFLOW_STATUSES),
  owner: z.string().trim().max(4),
  ownerName: z.string().trim().max(120),
};

export const workflowInputSchema = z.object({
  ...fields,
  desc: fields.desc.default(""),
  icon: fields.icon.default("GitBranch"),
  status: fields.status.default("Draft"),
  owner: fields.owner.optional(),
  ownerName: fields.ownerName.optional(),
});

// No defaults here: a field left out of a PATCH must stay as it is.
export const workflowUpdateSchema = z.object(fields).partial();

export function triggerIconFor(type: (typeof TRIGGER_TYPES)[number]) {
  return TRIGGER_ICON[type];
}
