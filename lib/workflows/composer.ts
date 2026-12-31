/**
 * "Describe it in a sentence": turn a plain request ("Every Friday, send #leadership the decisions we
 * made this week") into a workflow draft the person reviews in the builder.
 *
 * Safety: the draft is never saved here. It comes back turned off, is validated exactly like a save
 * (workflowBodySchema + checkSteps), and carries no approval overrides, so steps that act in other
 * tools keep their default approval. Claude only sees the action catalogue and the person's sentence,
 * never documents. Without a Claude key (or over budget) it falls back to the closest template.
 */
import { z } from "zod";
import { prisma } from "@/lib/db";
import { hasAnthropicKey } from "@/lib/anthropic";
import { checkBudget } from "@/lib/usage";
import { structuredCall } from "@/lib/memory/llm";
import { DEFAULT_ANSWER_MODEL } from "@/lib/llm-models";
import { actionAvailability, actionJsonSchema, listActions } from "@/lib/actions/registry";
import { MAX_STEPS, WORKFLOW_EVENTS } from "./definition";
import { checkSteps, workflowBodySchema, WorkflowSaveError } from "./save";
import { CONDITION_OPERATORS } from "./template";
import { STEP_OUTPUTS } from "./step-outputs";
import { matchTemplate, type WorkflowTemplate } from "./templates";
import { isValidTimeZone } from "./cron";

export const COMPOSER_MODEL = process.env.CORELY_COMPOSER_MODEL || DEFAULT_ANSWER_MODEL;

export const ICON_NAMES = [
  "GitBranch", "MessageSquare", "Mail", "FileText", "GitPullRequest", "Calendar", "Bell", "Users", "LineChart",
  "Sparkles", "BookOpen", "AlertTriangle", "TrendingUp", "BarChart3", "LifeBuoy",
] as const;

const EVENT_VALUES = WORKFLOW_EVENTS.map((e) => e.value) as [string, ...string[]];

/** What Claude returns. Step configs travel as JSON text: each action has its own shape. */
const ProposalSchema = z.object({
  understood: z.boolean().describe("false when the request can't be built from these actions and triggers"),
  explanation: z.string().describe("One or two plain sentences for the person: what the workflow does, or why it can't be built"),
  title: z.string(),
  desc: z.string(),
  icon: z.enum(ICON_NAMES),
  trigger: z.object({
    type: z.enum(["manual", "schedule", "event"]),
    cron: z.string().nullable().describe("5-field cron for schedule triggers, else null"),
    event: z.enum(EVENT_VALUES).nullable().describe("Event name for event triggers, else null"),
    filters: z.array(z.object({ field: z.string(), operator: z.enum(CONDITION_OPERATORS), value: z.string() })),
  }),
  steps: z.array(
    z.object({
      key: z.string().describe("lower_snake_case, unique"),
      type: z.string().describe("An action type from the catalogue"),
      name: z.string().nullable(),
      configJson: z.string().describe("The step's config as a JSON object, matching the action's input schema"),
      whenStep: z.string().nullable().describe("Key of an earlier condition step this step depends on, else null"),
      whenEquals: z.boolean().nullable(),
    })
  ),
  minutesSaved: z.number().nullable().describe("Minutes of a person's time one run saves, or null to estimate"),
});
type Proposal = z.infer<typeof ProposalSchema>;

export interface ComposedDraft {
  title: string;
  desc: string;
  icon: string;
  enabled: false;
  trigger: z.infer<typeof workflowBodySchema>["trigger"];
  steps: z.infer<typeof workflowBodySchema>["definition"]["steps"];
  minutesSaved?: number;
}

export type ComposeResult =
  | { source: "ai"; draft: ComposedDraft; explanation: string }
  | { source: "template"; draft: ComposedDraft; explanation: string; templateId: string }
  | { source: "none"; draft: null; explanation: string };

export class ComposeError extends Error {
  readonly status = 422;
  constructor(message: string) {
    super(message);
    this.name = "ComposeError";
  }
}

function withTimezone<T extends { type: string }>(trigger: T, timezone: string): T {
  return trigger.type === "schedule" ? { ...trigger, timezone } : trigger;
}

export function draftFromTemplate(t: WorkflowTemplate, timezone: string): ComposedDraft {
  return {
    title: t.draft.title,
    desc: t.draft.desc,
    icon: t.draft.icon,
    enabled: false,
    trigger: withTimezone(t.draft.trigger, timezone) as ComposedDraft["trigger"],
    steps: t.draft.steps.map((s) => ({ ...s, config: { ...s.config } })),
    ...(t.draft.minutesSaved !== undefined ? { minutesSaved: t.draft.minutesSaved } : {}),
  };
}

function templateFallback(sentence: string, timezone: string, why: string): ComposeResult {
  const t = matchTemplate(sentence);
  if (!t) return { source: "none", draft: null, explanation: `${why} Pick a template below, or start from a blank workflow.` };
  return { source: "template", templateId: t.id, draft: draftFromTemplate(t, timezone), explanation: `${why} The closest template is "${t.title}": change anything before saving.` };
}

/** Compact catalogue for the prompt: one block per action, connected ones flagged. */
async function catalogue(workspaceId: string, userId: string): Promise<string> {
  const lines = await Promise.all(
    listActions().map(async (a) => {
      const avail = await actionAvailability(a, workspaceId, userId);
      const schema = JSON.stringify(actionJsonSchema(a));
      const outputs = STEP_OUTPUTS[a.type];
      return `- ${a.type} (${a.label}${a.external ? ", acts in another tool, needs approval" : ""}${avail.available ? "" : ", NOT CONNECTED YET"}): ${a.description}${outputs ? ` Outputs: ${outputs.join(", ")}.` : ""}\n  input: ${schema}`;
    })
  );
  return lines.join("\n");
}

const SYSTEM = `You design automations for Noviant, a company-knowledge assistant connected to the team's tools.
Turn the person's request into ONE workflow: a trigger and up to ${MAX_STEPS} ordered steps, using ONLY the actions in the catalogue.

Rules:
- Prefer reading company knowledge with corely.ask (it answers from every connected source with citations; set sourceTypes like ["linear"] or ["hubspot","gmail"] only when the request names tools) or corely.summarize (after a source.synced event).
- Pass results on with templates: {{ steps.<key>.<output> }} and {{ trigger.<field> }}. Filters: | truncate: 1500, | default: "x", | join: ", ".
- Schedule triggers use 5-field cron (minute hour day month weekday), e.g. "0 9 * * 1" is Mondays at 09:00, "30 8 * * 1-5" is weekdays at 08:30. Default to 09:00 when no time is given.
- Event triggers: ${WORKFLOW_EVENTS.map((e) => `${e.value} (${e.label}; fields ${e.fields.join(", ")})`).join("; ")}. Filters compare a field with an operator.
- Use the names the person gave (Slack channels like #leadership, email addresses, Linear team keys). When they didn't give one, use a sensible placeholder such as #general and say so in the explanation.
- Prefer a connected action; use a NOT CONNECTED one only when the request needs that tool, and mention that it must be connected.
- If an in-app message is enough ("tell me", "remind me"), use corely.notify to the owner.
- Never invent action types or config fields. configJson must be a JSON object valid for the action's input schema.
- Title: short (under 60 characters). desc: one sentence. explanation: one or two sentences, plain words, addressed to the person.
- If the request can't be built with these actions and triggers, set understood to false and explain what's missing.`;

function toCandidate(p: Proposal, timezone: string) {
  const trigger =
    p.trigger.type === "schedule"
      ? { type: "schedule" as const, cron: p.trigger.cron ?? "0 9 * * 1", timezone }
      : p.trigger.type === "event"
        ? { type: "event" as const, event: p.trigger.event ?? "", filters: p.trigger.filters }
        : { type: "manual" as const };
  const steps = p.steps.map((s) => {
    let config: Record<string, unknown> = {};
    try {
      const parsed = JSON.parse(s.configJson);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) config = parsed as Record<string, unknown>;
    } catch {
      /* invalid JSON: the step check below reports the missing fields */
    }
    return {
      key: s.key,
      type: s.type,
      ...(s.name ? { name: s.name } : {}),
      config,
      ...(s.whenStep && s.whenEquals !== null ? { when: { step: s.whenStep, equals: s.whenEquals } } : {}),
    };
  });
  const minutes = p.minutesSaved !== null && Number.isFinite(p.minutesSaved) ? Math.max(0, Math.min(600, Math.round(p.minutesSaved))) : undefined;
  return {
    title: p.title.slice(0, 120) || "New workflow",
    desc: p.desc.slice(0, 1000),
    icon: p.icon,
    enabled: false,
    trigger,
    definition: { steps, ...(minutes !== undefined ? { minutesSaved: minutes } : {}) },
  };
}

/** Validate like a save. Returns the draft, or the first problem in plain words. */
export function validateCandidate(candidate: unknown): { ok: true; draft: ComposedDraft } | { ok: false; error: string } {
  const parsed = workflowBodySchema.safeParse(candidate);
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "Invalid workflow." };
  if (parsed.data.definition.steps.length === 0) return { ok: false, error: "The workflow has no steps." };
  try {
    checkSteps(parsed.data.definition);
  } catch (err) {
    return { ok: false, error: err instanceof WorkflowSaveError ? err.message : "A step is invalid." };
  }
  const d = parsed.data;
  // Approval overrides never come from a draft: external steps keep their default (ask first).
  const steps = d.definition.steps.map((s) => {
    const copy = { ...s };
    delete copy.requiresApproval;
    return copy;
  });
  return {
    ok: true,
    draft: { title: d.title, desc: d.desc, icon: d.icon, enabled: false, trigger: d.trigger, steps, ...(d.definition.minutesSaved !== undefined ? { minutesSaved: d.definition.minutesSaved } : {}) },
  };
}

export async function composeWorkflow(args: { workspaceId: string; userId: string; sentence: string; timezone?: string }): Promise<ComposeResult> {
  const sentence = args.sentence.trim();
  const timezone = args.timezone && isValidTimeZone(args.timezone) ? args.timezone : "UTC";
  if (!hasAnthropicKey()) return templateFallback(sentence, timezone, "Drafting from a sentence needs Claude, which isn't set up on this server.");
  const ws = await prisma.workspace.findUnique({ where: { id: args.workspaceId }, select: { settings: true } });
  const budget = await checkBudget(args.workspaceId, ws?.settings ?? {});
  if (!budget.allowed) return templateFallback(sentence, timezone, "This workspace has used its monthly AI budget.");

  const user = `Catalogue of actions:\n${await catalogue(args.workspaceId, args.userId)}\n\nThe person's request:\n"""${sentence.replace(/"""/g, "'''")}"""`;
  let feedback = "";
  for (let attempt = 0; attempt < 2; attempt++) {
    const proposal = await structuredCall({
      workspaceId: args.workspaceId,
      userId: args.userId,
      feature: "workflow",
      model: COMPOSER_MODEL,
      system: SYSTEM,
      user: user + feedback,
      schema: ProposalSchema,
      maxTokens: 6000,
      effort: "low",
    });
    if (!proposal) break;
    if (!proposal.understood) return templateFallback(sentence, timezone, proposal.explanation.trim() || "Noviant couldn't build that from the available actions.");
    const checked = validateCandidate(toCandidate(proposal, timezone));
    if (checked.ok) return { source: "ai", draft: checked.draft, explanation: proposal.explanation.trim() };
    feedback = `\n\nYour previous draft was rejected: ${checked.error} Fix it and answer again.`;
  }
  throw new ComposeError("Noviant couldn't turn that into a workflow. Try naming the tool and when it should run, or start from a template.");
}
