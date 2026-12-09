/**
 * How much time a workflow gives back: the numbers behind the Automations impact strip.
 *
 * A run saves the minutes a person would have spent doing its steps by hand. Each step type has a
 * conservative default (reading sources and writing an answer takes longer than pasting it into Slack);
 * a workflow can set its own figure (definition.minutesSaved) when the team knows better.
 * Pure: used by the API (30-day totals) and the builder (the "about N min per run" hint).
 */

/** Minutes a person spends doing one step by hand. Steps that only route or wait save nothing. */
export const STEP_MINUTES: Record<string, number> = {
  "corely.ask": 15, // find the right documents and write the answer
  "corely.summarize": 20, // read what changed and summarise it
  "corely.create_memory": 3,
  "corely.notify": 1,
  "corely.start_workflow": 0,
  condition: 0,
  "slack.post_message": 3,
  "email.send": 4,
  "linear.create_issue": 5,
  "linear.add_comment": 2,
  "jira.create_issue": 5,
  "jira.add_comment": 2,
  "jira.transition_issue": 1,
  "confluence.create_page": 10,
  "hubspot.create_note": 4,
  "hubspot.create_task": 3,
  "hubspot.update_deal_stage": 2,
  "http.request": 2,
};

/** Unknown external actions: a small, honest default. */
const DEFAULT_STEP_MINUTES = 2;
export const MAX_MINUTES_SAVED = 600;

export function stepMinutes(type: string): number {
  return STEP_MINUTES[type] ?? DEFAULT_STEP_MINUTES;
}

interface DefinitionLike {
  steps?: ReadonlyArray<{ type: string }>;
  minutesSaved?: number | null;
}

/** The estimate from the step types alone. */
export function estimateMinutesPerRun(def: DefinitionLike | null | undefined): number {
  return (def?.steps ?? []).reduce((n, s) => n + stepMinutes(s.type), 0);
}

/** What one successful run is worth: the workflow's own figure, else the estimate. */
export function minutesPerRun(def: DefinitionLike | null | undefined): number {
  const own = def?.minutesSaved;
  if (typeof own === "number" && Number.isFinite(own) && own >= 0) return Math.min(own, MAX_MINUTES_SAVED);
  return estimateMinutesPerRun(def);
}

/** "45 min", "3.5 h", "12 h": one decimal under 10 hours, whole hours above. */
export function formatMinutes(minutes: number): string {
  if (!Number.isFinite(minutes) || minutes <= 0) return "0 min";
  if (minutes < 60) return `${Math.round(minutes)} min`;
  const h = minutes / 60;
  return h < 10 ? `${(Math.round(h * 2) / 2).toString()} h` : `${Math.round(h)} h`;
}

/** Hours as a plain number for a counter, rounded to the nearest half hour. */
export function hoursValue(minutes: number): number {
  return Math.round((minutes / 60) * 2) / 2;
}

/** Runs a week a trigger implies, for template estimates ("saves about 2 h a week"). Events use a typical rate. */
export function runsPerWeek(trigger: { type: string; cron?: string }, typicalEventRuns = 3): number {
  if (trigger.type === "manual") return 1;
  if (trigger.type === "event") return typicalEventRuns;
  const parts = (trigger.cron ?? "").trim().split(/\s+/);
  if (parts.length !== 5) return 1;
  const [minute, hour, dom, , dow] = parts;
  const perDay = hour === "*" ? (minute.startsWith("*/") ? 24 * (60 / Number(minute.slice(2)) || 1) : 24) : hour.split(",").length;
  let days = 7;
  if (dom !== "*") days = 7 / 30; // monthly
  else if (dow === "1-5") days = 5;
  else if (dow !== "*") days = dow.split(",").length;
  return Math.max(0, perDay * days);
}

export interface ImpactTotals {
  /** Window, in days. */
  days: number;
  runs: number;
  succeeded: number;
  failed: number;
  /** Successful steps that acted in another tool (posted, filed, sent). */
  actions: number;
  minutesSaved: number;
}

/** Share of finished runs that succeeded, 0–100, or null with nothing finished. */
export function successRate(t: Pick<ImpactTotals, "succeeded" | "failed">): number | null {
  const done = t.succeeded + t.failed;
  return done === 0 ? null : Math.round((t.succeeded / done) * 100);
}
