/**
 * Sample data for the Budgets and Guardrails previews (Settings). Real figures are used where
 * they exist today: this month's AI spend and the workspace budget come from GET /api/usage.
 * Everything here is shown under a "Preview" note and never saved.
 */

export type LimitScope = "workspace" | "team" | "person" | "agent";
export type LimitAction = "notify" | "stop";

export interface SpendLimit {
  id: string;
  scope: LimitScope;
  name: string;
  monthlyUsd: number;
  spentUsd: number;
  warnAt: number;
  action: LimitAction;
}

export interface SpendRow {
  name: string;
  detail: string;
  spentUsd: number;
}

export const SAMPLE_LIMITS: SpendLimit[] = [
  { id: "l-eng", scope: "team", name: "Engineering", monthlyUsd: 400, spentUsd: 212.6, warnAt: 80, action: "notify" },
  { id: "l-support", scope: "team", name: "Support", monthlyUsd: 250, spentUsd: 204.9, warnAt: 80, action: "notify" },
  { id: "l-refunds", scope: "agent", name: "Refund requests", monthlyUsd: 80, spentUsd: 71.2, warnAt: 80, action: "stop" },
  { id: "l-invoices", scope: "agent", name: "Invoice follow-up", monthlyUsd: 30, spentUsd: 30, warnAt: 80, action: "stop" },
  { id: "l-person", scope: "person", name: "Everyone, each", monthlyUsd: 40, spentUsd: 0, warnAt: 90, action: "notify" },
];

export const SAMPLE_SPEND: Record<"people" | "teams" | "agents", SpendRow[]> = {
  people: [
    { name: "Maya Chen", detail: "Engineering · 412 answers", spentUsd: 38.2 },
    { name: "Priya Nair", detail: "Support · 296 answers", spentUsd: 27.4 },
    { name: "Daniel Okafor", detail: "Sales · 188 answers", spentUsd: 19.9 },
    { name: "Sam Ortiz", detail: "Engineering · 151 answers", spentUsd: 15.1 },
    { name: "Lena Fischer", detail: "Finance · 97 answers", spentUsd: 9.3 },
  ],
  teams: [
    { name: "Engineering", detail: "14 people · 2 agents", spentUsd: 212.6 },
    { name: "Support", detail: "11 people · 1 agent", spentUsd: 204.9 },
    { name: "Sales", detail: "9 people · 1 agent", spentUsd: 61.3 },
    { name: "Finance", detail: "4 people · 1 agent", spentUsd: 41.8 },
    { name: "People", detail: "3 people · 1 agent", spentUsd: 14.2 },
  ],
  agents: [
    { name: "Refund requests", detail: "Support · 312 runs", spentUsd: 71.2 },
    { name: "On-call triage", detail: "Engineering · 184 runs", spentUsd: 62.4 },
    { name: "Invoice follow-up", detail: "Finance · 21 runs, paused", spentUsd: 30 },
    { name: "Monday pipeline brief", detail: "Sales · 4 runs", spentUsd: 9.8 },
    { name: "Candidate updates", detail: "People · 4 runs", spentUsd: 6.1 },
  ],
};

/** Sample spend per day for the month so far, used when the workspace has too little real spend to draw. */
export function sampleDailySpend(daysElapsed: number): number[] {
  const out: number[] = [];
  for (let d = 0; d < daysElapsed; d++) {
    const weekday = d % 7 < 5;
    out.push(Math.round((weekday ? 21 + ((d * 7) % 9) : 6 + (d % 3)) * 100) / 100);
  }
  return out;
}

/**
 * Month-end forecast from spend so far: the daily average to date, times the days in the month.
 * Returns null before any day has passed.
 */
export function forecastMonth(spentUsd: number, daysElapsed: number, daysInMonth: number): number | null {
  if (daysElapsed <= 0) return null;
  return (spentUsd / daysElapsed) * daysInMonth;
}

export type GuardrailId = "personal_data" | "outside_email" | "money_records" | "secrets";

export interface Guardrail {
  id: GuardrailId;
  title: string;
  description: string;
  on: boolean;
  blocks30d: number;
}

export const SAMPLE_GUARDRAILS: Guardrail[] = [
  {
    id: "personal_data",
    title: "Hide personal data",
    description: "Masks email addresses, phone numbers, card numbers and ID numbers in answers, run logs and anything sent out.",
    on: true,
    blocks30d: 38,
  },
  {
    id: "outside_email",
    title: "Block messages to outside domains",
    description: "Emails and messages from agents and automations only go to your verified domains and the domains you allow below.",
    on: true,
    blocks30d: 4,
  },
  {
    id: "money_records",
    title: "Ask before money or customer-record changes",
    description: "Refunds, deal stages, invoices and contact changes always wait for a person, whatever the agent's own setting says.",
    on: true,
    blocks30d: 11,
  },
  {
    id: "secrets",
    title: "Keep secrets out of answers",
    description: "Leaves out API keys, passwords and tokens found in synced documents when answering or acting.",
    on: false,
    blocks30d: 0,
  },
];

export const SAMPLE_ALLOWED_DOMAINS = ["fieldwise.example", "northwind.example"];

export interface GuardrailBlock {
  id: string;
  minsAgo: number;
  actor: string;
  actorKind: "agent" | "automation" | "person";
  what: string;
  rule: GuardrailId;
}

export const SAMPLE_BLOCKS: GuardrailBlock[] = [
  { id: "b1", minsAgo: 22, actor: "Refund requests", actorKind: "agent", what: "Masked a card number in a drafted reply", rule: "personal_data" },
  { id: "b2", minsAgo: 95, actor: "Invoice follow-up", actorKind: "agent", what: "Blocked an email to billing@vendor.io", rule: "outside_email" },
  { id: "b3", minsAgo: 240, actor: "Refund requests", actorKind: "agent", what: "Held a $1,240 refund for approval", rule: "money_records" },
  { id: "b4", minsAgo: 1500, actor: "Sam Ortiz", actorKind: "person", what: "Masked 2 phone numbers in an answer", rule: "personal_data" },
  { id: "b5", minsAgo: 2900, actor: "Weekly churn digest", actorKind: "automation", what: "Held a deal-stage change for approval", rule: "money_records" },
];

export const GUARDRAIL_SHORT: Record<GuardrailId, string> = {
  personal_data: "Personal data",
  outside_email: "Outside domains",
  money_records: "Money and records",
  secrets: "Secrets",
};
