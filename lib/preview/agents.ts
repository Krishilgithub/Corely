/**
 * Sample data for the Agents, Catalogue, Budgets and Guardrails previews.
 *
 * These screens ship before their backend (see the ether.dev capability plan, Phase 1). Every
 * screen that reads from here shows a "Preview" note, and nothing here is ever saved. When the
 * backend for a screen lands, swap its import for an API call and delete what it no longer uses.
 *
 * Times are minutes before "now", so the sample stays fresh whenever it is opened.
 */

export type ToolMode = "allowed" | "approval" | "read_only";
export type AgentStatus = "live" | "paused" | "draft";
export type TriggerKind = "mention" | "schedule" | "event" | "new_item" | "manual";
export type StepKind = "read" | "decide" | "act" | "approval" | "failed";
export type RunStatus = "succeeded" | "failed" | "waiting_approval" | "running";

export interface AgentTool {
  /** Connector type, as SourceLogo and the Sources catalogue spell it. */
  connector: string;
  /** What the agent may do there, in plain words. */
  label: string;
  mode: ToolMode;
}

export interface AgentStep {
  kind: StepKind;
  title: string;
  detail?: string;
  connector?: string;
  /** Seconds after the run started. */
  atSec: number;
  costUsd?: number;
}

export interface AgentRun {
  id: string;
  status: RunStatus;
  trigger: string;
  startedMinsAgo: number;
  durationSec: number;
  costUsd: number;
  steps: AgentStep[];
}

export interface SampleAgent {
  id: string;
  name: string;
  /** One sentence: what the agent is for. */
  job: string;
  team: string;
  owner: string;
  status: AgentStatus;
  /** Why it is paused, when it is. */
  pausedReason?: string;
  trigger: { kind: TriggerKind; label: string };
  /** Connector types it may read. */
  sources: string[];
  tools: AgentTool[];
  /** Who can see and start it. */
  audience: string;
  budgetUsd: number;
  spentUsd: number;
  runs30d: number;
  succeeded30d: number;
  waitingApproval: number;
  minutesSaved30d: number;
  lastRunMinsAgo: number | null;
  runs: AgentRun[];
}

export const MODE_LABEL: Record<ToolMode, string> = {
  allowed: "Allowed",
  approval: "Ask first",
  read_only: "Read only",
};

export const TRIGGER_LABEL: Record<TriggerKind, string> = {
  mention: "When mentioned",
  schedule: "On a schedule",
  event: "When something happens",
  new_item: "On new items",
  manual: "When started",
};

export const STATUS_LABEL: Record<AgentStatus, string> = { live: "Live", paused: "Paused", draft: "Draft" };

export const SAMPLE_AGENTS: SampleAgent[] = [
  {
    id: "oncall-triage",
    name: "On-call triage",
    job: "Triage new incident tickets, find the likely cause in recent deploys and open a Linear issue for real bugs.",
    team: "Engineering",
    owner: "Maya Chen",
    status: "live",
    trigger: { kind: "mention", label: "@Corely in #oncall, or a Zendesk ticket tagged outage" },
    sources: ["github", "linear", "slack", "zendesk"],
    tools: [
      { connector: "linear", label: "Create an issue", mode: "approval" },
      { connector: "slack", label: "Reply in the thread", mode: "allowed" },
      { connector: "zendesk", label: "Add an internal note", mode: "allowed" },
      { connector: "github", label: "Read commits and deploys", mode: "read_only" },
    ],
    audience: "Engineering",
    budgetUsd: 150,
    spentUsd: 62.4,
    runs30d: 184,
    succeeded30d: 176,
    waitingApproval: 1,
    minutesSaved30d: 184 * 22,
    lastRunMinsAgo: 14,
    runs: [
      {
        id: "r-1042",
        status: "waiting_approval",
        trigger: "Zendesk ticket #4821 tagged outage",
        startedMinsAgo: 14,
        durationSec: 41,
        costUsd: 0.38,
        steps: [
          { kind: "read", title: "Read ticket #4821", detail: "\"Exports fail with a timeout for EU customers since this morning\"", connector: "zendesk", atSec: 0, costUsd: 0.02 },
          { kind: "read", title: "Searched deploys in the last 24 hours", detail: "3 deploys found; export-service v2.14 shipped at 08:12", connector: "github", atSec: 6, costUsd: 0.05 },
          { kind: "read", title: "Found 2 similar tickets", detail: "#4817 and #4819, both EU, both exports", connector: "zendesk", atSec: 14, costUsd: 0.04 },
          { kind: "decide", title: "Likely cause: export-service v2.14", detail: "The timeout started 6 minutes after the deploy and only affects the EU region it shipped to.", atSec: 22, costUsd: 0.19 },
          { kind: "act", title: "Posted a summary in #oncall", connector: "slack", atSec: 31, costUsd: 0.03 },
          { kind: "approval", title: "Create Linear issue \"EU exports time out after v2.14\"", detail: "Waiting for someone in Engineering to approve", connector: "linear", atSec: 41, costUsd: 0.05 },
        ],
      },
      {
        id: "r-1041",
        status: "succeeded",
        trigger: "@Corely in #oncall by Sam Ortiz",
        startedMinsAgo: 190,
        durationSec: 28,
        costUsd: 0.21,
        steps: [
          { kind: "read", title: "Read the Slack thread", connector: "slack", atSec: 0, costUsd: 0.02 },
          { kind: "read", title: "Searched recent incidents", detail: "Matched incident notes from 14 Nov in Notion", atSec: 7, costUsd: 0.04 },
          { kind: "decide", title: "Known issue, no new bug", detail: "Same symptoms as the cache warm-up issue fixed on 14 Nov; the fix is not on this host yet.", atSec: 18, costUsd: 0.12 },
          { kind: "act", title: "Replied in the thread with the runbook link", connector: "slack", atSec: 28, costUsd: 0.03 },
        ],
      },
      {
        id: "r-1039",
        status: "failed",
        trigger: "Zendesk ticket #4790 tagged outage",
        startedMinsAgo: 1460,
        durationSec: 12,
        costUsd: 0.06,
        steps: [
          { kind: "read", title: "Read ticket #4790", connector: "zendesk", atSec: 0, costUsd: 0.02 },
          { kind: "failed", title: "GitHub returned 401", detail: "The GitHub connection needs to be signed in again.", connector: "github", atSec: 12, costUsd: 0.04 },
        ],
      },
    ],
  },
  {
    id: "refund-requests",
    name: "Refund requests",
    job: "Check each refund request against the order and the refund policy, draft the reply, and ask a person before anything is sent.",
    team: "Support",
    owner: "Priya Nair",
    status: "live",
    trigger: { kind: "new_item", label: "New Intercom conversation tagged refund" },
    sources: ["intercom", "hubspot", "google_drive"],
    tools: [
      { connector: "intercom", label: "Reply to the customer", mode: "approval" },
      { connector: "hubspot", label: "Add a note to the contact", mode: "allowed" },
    ],
    audience: "Support",
    budgetUsd: 80,
    spentUsd: 71.2,
    runs30d: 312,
    succeeded30d: 301,
    waitingApproval: 3,
    minutesSaved30d: 312 * 9,
    lastRunMinsAgo: 6,
    runs: [
      {
        id: "r-2210",
        status: "waiting_approval",
        trigger: "Intercom conversation with a customer at Northwind",
        startedMinsAgo: 6,
        durationSec: 19,
        costUsd: 0.17,
        steps: [
          { kind: "read", title: "Read the conversation", connector: "intercom", atSec: 0, costUsd: 0.02 },
          { kind: "read", title: "Checked the refund policy", detail: "Refunds within 30 days for annual plans", connector: "google_drive", atSec: 5, costUsd: 0.03 },
          { kind: "read", title: "Found the order in HubSpot", detail: "Annual plan, bought 12 days ago", connector: "hubspot", atSec: 9, costUsd: 0.03 },
          { kind: "decide", title: "Eligible for a full refund", atSec: 14, costUsd: 0.06 },
          { kind: "approval", title: "Send the drafted reply", detail: "Waiting for someone in Support to approve", connector: "intercom", atSec: 19, costUsd: 0.03 },
        ],
      },
    ],
  },
  {
    id: "pipeline-brief",
    name: "Monday pipeline brief",
    job: "Every Monday, summarise the deals that moved, stalled or slipped and post the brief to #sales.",
    team: "Sales",
    owner: "Daniel Okafor",
    status: "live",
    trigger: { kind: "schedule", label: "Mondays at 8:00" },
    sources: ["salesforce", "gmail", "slack"],
    tools: [
      { connector: "slack", label: "Post in #sales", mode: "allowed" },
      { connector: "salesforce", label: "Read deals", mode: "read_only" },
    ],
    audience: "Sales",
    budgetUsd: 40,
    spentUsd: 9.8,
    runs30d: 4,
    succeeded30d: 4,
    waitingApproval: 0,
    minutesSaved30d: 4 * 90,
    lastRunMinsAgo: 3 * 1440 + 200,
    runs: [
      {
        id: "r-3004",
        status: "succeeded",
        trigger: "Monday 8:00",
        startedMinsAgo: 3 * 1440 + 200,
        durationSec: 64,
        costUsd: 2.41,
        steps: [
          { kind: "read", title: "Read 46 open deals", connector: "salesforce", atSec: 0, costUsd: 0.4 },
          { kind: "read", title: "Read last week's customer emails", connector: "gmail", atSec: 22, costUsd: 0.9 },
          { kind: "decide", title: "7 moved, 4 stalled, 2 slipped", atSec: 51, costUsd: 0.9 },
          { kind: "act", title: "Posted the brief in #sales", connector: "slack", atSec: 64, costUsd: 0.21 },
        ],
      },
    ],
  },
  {
    id: "invoice-follow-up",
    name: "Invoice follow-up",
    job: "Find invoices more than 14 days overdue and draft a reminder for each customer's account owner to send.",
    team: "Finance",
    owner: "Lena Fischer",
    status: "paused",
    pausedReason: "Reached its $30 monthly budget",
    trigger: { kind: "schedule", label: "Weekdays at 9:00" },
    sources: ["google_drive", "gmail", "hubspot"],
    tools: [{ connector: "gmail", label: "Send email", mode: "approval" }],
    audience: "Finance",
    budgetUsd: 30,
    spentUsd: 30,
    runs30d: 21,
    succeeded30d: 20,
    waitingApproval: 0,
    minutesSaved30d: 21 * 25,
    lastRunMinsAgo: 1 * 1440 + 120,
    runs: [],
  },
  {
    id: "candidate-updates",
    name: "Candidate updates",
    job: "Each Friday, tell hiring managers which candidates are waiting on them and for how long.",
    team: "People",
    owner: "Ana Silva",
    status: "live",
    trigger: { kind: "schedule", label: "Fridays at 15:00" },
    sources: ["google_calendar", "gmail", "slack"],
    tools: [{ connector: "slack", label: "Message hiring managers", mode: "allowed" }],
    audience: "People, hiring managers",
    budgetUsd: 25,
    spentUsd: 6.1,
    runs30d: 4,
    succeeded30d: 4,
    waitingApproval: 0,
    minutesSaved30d: 4 * 45,
    lastRunMinsAgo: 6 * 1440 + 30,
    runs: [],
  },
  {
    id: "release-notes",
    name: "Release notes drafter",
    job: "When a release is tagged on GitHub, write customer-facing release notes in Confluence for review.",
    team: "Product",
    owner: "Maya Chen",
    status: "draft",
    trigger: { kind: "event", label: "A release is tagged on GitHub" },
    sources: ["github", "linear"],
    tools: [{ connector: "confluence", label: "Create a page", mode: "approval" }],
    audience: "Product",
    budgetUsd: 20,
    spentUsd: 0,
    runs30d: 0,
    succeeded30d: 0,
    waitingApproval: 0,
    minutesSaved30d: 0,
    lastRunMinsAgo: null,
    runs: [],
  },
];

export function findSampleAgent(id: string): SampleAgent | undefined {
  return SAMPLE_AGENTS.find((a) => a.id === id);
}

/** Spend as a share of the budget, 0..1+ (0 when there is no budget). */
export function budgetShare(spentUsd: number, budgetUsd: number): number {
  return budgetUsd > 0 ? spentUsd / budgetUsd : 0;
}

export type BudgetTone = "ok" | "warning" | "error";

/** Warn from 80% of the budget, error once it is reached. */
export function budgetTone(spentUsd: number, budgetUsd: number): BudgetTone {
  const share = budgetShare(spentUsd, budgetUsd);
  if (budgetUsd > 0 && share >= 1) return "error";
  if (share >= 0.8) return "warning";
  return "ok";
}

export function formatUsd(value: number, digits = value < 10 ? 2 : 0): string {
  return value.toLocaleString("en-US", { style: "currency", currency: "USD", minimumFractionDigits: digits, maximumFractionDigits: digits });
}

export function minsAgoToIso(minsAgo: number, now = Date.now()): string {
  return new Date(now - minsAgo * 60_000).toISOString();
}

// ─── Describe an agent: a local stand-in for POST /api/agents/draft ─────────────────────────────

export interface AgentDraft {
  name: string;
  job: string;
  team: string;
  trigger: { kind: TriggerKind; label: string };
  sources: string[];
  tools: AgentTool[];
  budgetUsd: number;
  audience: string;
  /** Edge cases Corely would ask about before building. */
  questions: Array<{ id: string; question: string; options: string[] }>;
}

interface Rule {
  words: RegExp;
  connector: string;
  tool?: { label: string; mode: ToolMode };
}

const CONNECTOR_RULES: Rule[] = [
  { words: /\bzendesk\b|\bticket/i, connector: "zendesk", tool: { label: "Add an internal note", mode: "allowed" } },
  { words: /\bintercom\b|\bconversation|\bchat with customers/i, connector: "intercom", tool: { label: "Reply to the customer", mode: "approval" } },
  { words: /\blinear\b|\bbug|\bissue/i, connector: "linear", tool: { label: "Create an issue", mode: "approval" } },
  { words: /\bjira\b/i, connector: "jira", tool: { label: "Create an issue", mode: "approval" } },
  { words: /\bgithub\b|\bdeploy|\bpull request|\brelease/i, connector: "github" },
  { words: /\bslack\b|#[a-z0-9-]+|\bchannel/i, connector: "slack", tool: { label: "Post a message", mode: "allowed" } },
  { words: /\bemail|\bgmail|\binbox|\breminder/i, connector: "gmail", tool: { label: "Send email", mode: "approval" } },
  { words: /\bsalesforce\b|\bdeal|\bpipeline|\bopportunit/i, connector: "salesforce" },
  { words: /\bhubspot\b|\bcontact|\blead/i, connector: "hubspot", tool: { label: "Add a note", mode: "allowed" } },
  { words: /\binvoice|\bspreadsheet|\bsheet|\bdrive\b|\bpolicy/i, connector: "google_drive" },
  { words: /\bcalendar|\bmeeting|\binterview/i, connector: "google_calendar" },
  { words: /\bnotion\b|\bwiki|\bdocs?\b/i, connector: "notion" },
  { words: /\bconfluence\b/i, connector: "confluence", tool: { label: "Create a page", mode: "approval" } },
];

const TEAM_RULES: Array<[RegExp, string]> = [
  [/\bincident|\bon-?call|\bdeploy|\bbug|\bgithub|\brelease/i, "Engineering"],
  [/\brefund|\bticket|\bsupport|\bcustomer/i, "Support"],
  [/\bdeal|\bpipeline|\blead|\bsales/i, "Sales"],
  [/\binvoice|\bpayment|\bfinance|\bbudget/i, "Finance"],
  [/\bcandidate|\bhiring|\binterview|\bonboard/i, "People"],
];

const DAY_RE = /\b(every|each)\s+(monday|tuesday|wednesday|thursday|friday|saturday|sunday|day|morning|week)s?\b/i;

function titleCase(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/** A short name from the sentence: its first few meaningful words. */
function nameFrom(sentence: string): string {
  const words = sentence
    .replace(/[^\w\s#-]/g, " ")
    .split(/\s+/)
    .filter((w) => w && !/^(when|every|each|a|an|the|and|to|for|of|in|on|new|any|all|then|please|corely)$/i.test(w));
  return titleCase(words.slice(0, 3).join(" ").toLowerCase()) || "New agent";
}

/**
 * Builds a draft agent from one sentence, by keywords. Good enough to show the flow in the
 * preview; the real draft will come from Claude with structured output (POST /api/agents/draft).
 */
export function draftAgentFromSentence(sentence: string): AgentDraft {
  const text = sentence.trim();
  const sources: string[] = [];
  const tools: AgentTool[] = [];
  for (const rule of CONNECTOR_RULES) {
    if (!rule.words.test(text) || sources.includes(rule.connector)) continue;
    sources.push(rule.connector);
    if (rule.tool) tools.push({ connector: rule.connector, ...rule.tool });
  }
  if (sources.length === 0) sources.push("slack");

  const team = TEAM_RULES.find(([re]) => re.test(text))?.[1] ?? "Everyone";
  const day = text.match(DAY_RE);
  const trigger: AgentDraft["trigger"] = day
    ? { kind: "schedule", label: `${titleCase(day[1].toLowerCase())} ${day[2].toLowerCase()} at 9:00` }
    : /\bwhen\b|\bnew\b|\bevery time\b/i.test(text)
      ? { kind: "new_item", label: `When a new item arrives in ${sources[0].replace("_", " ")}` }
      : /@corely|\bmention|\bask/i.test(text)
        ? { kind: "mention", label: "When someone mentions @Corely" }
        : { kind: "manual", label: "When someone starts it" };

  const questions: AgentDraft["questions"] = [];
  const writes = tools.filter((t) => t.mode !== "read_only");
  if (writes.some((t) => t.mode === "allowed")) {
    questions.push({
      id: "approval",
      question: "Should Corely act on its own, or ask a person first?",
      options: ["Ask first every time", "Act on its own, tell the team after", "Ask first only for customers"],
    });
  }
  if (trigger.kind === "new_item") {
    questions.push({
      id: "duplicates",
      question: "What if the same request comes in twice?",
      options: ["Handle it once and link the duplicate", "Handle each one"],
    });
  }
  questions.push({
    id: "unsure",
    question: "What should it do when it isn't sure?",
    options: ["Ask the owner in Slack", "Stop and leave a note", "Skip it"],
  });

  return {
    name: nameFrom(text),
    job: titleCase(text.replace(/\s+/g, " ")).replace(/\.?$/, "."),
    team,
    trigger,
    sources,
    tools,
    budgetUsd: 25,
    audience: team === "Everyone" ? "Everyone in the workspace" : team,
    questions: questions.slice(0, 3),
  };
}

export const EXAMPLE_SENTENCES: Array<{ team: string; sentence: string }> = [
  { team: "Engineering", sentence: "When a Zendesk ticket is tagged outage, check recent GitHub deploys and open a Linear issue if it's a real bug." },
  { team: "Support", sentence: "When a refund request arrives in Intercom, check the order in HubSpot and draft a reply." },
  { team: "Sales", sentence: "Every Monday, summarise deals that moved or stalled in Salesforce and post it to #sales." },
  { team: "Finance", sentence: "Every morning, find overdue invoices in the finance sheet and draft an email reminder." },
];

/**
 * Agent templates for the Automations gallery, by the same teams as automation templates. "Use"
 * opens the describe-an-agent wizard with the sentence filled in, so the draft (sources, tools and
 * what each may do) comes from the same builder as a typed sentence.
 */
export interface AgentTemplate {
  id: string;
  team: "leadership" | "engineering" | "sales" | "support" | "operations";
  title: string;
  sentence: string;
}

export const AGENT_TEMPLATES: AgentTemplate[] = [
  { id: "agent-oncall", team: "engineering", title: "On-call triage", sentence: "When a Zendesk ticket is tagged outage, check recent GitHub deploys and open a Linear issue if it's a real bug." },
  { id: "agent-release", team: "engineering", title: "Release notes drafter", sentence: "When a release is tagged on GitHub, write customer-facing release notes and post them to #product for review." },
  { id: "agent-refunds", team: "support", title: "Refund requests", sentence: "When a refund request arrives in Intercom, check the order in HubSpot and draft a reply for Support to approve." },
  { id: "agent-tickets", team: "support", title: "Ticket first answer", sentence: "When a new Zendesk ticket arrives, find the answer in Notion and add it as an internal note with sources." },
  { id: "agent-pipeline", team: "sales", title: "Monday pipeline brief", sentence: "Every Monday, summarise deals that moved or stalled in Salesforce and post it to #sales." },
  { id: "agent-leads", team: "sales", title: "New lead research", sentence: "When a new lead is added in HubSpot, research the company from past emails and add a note for the owner." },
  { id: "agent-invoices", team: "operations", title: "Invoice follow-up", sentence: "Every morning, find invoices more than 14 days overdue in the finance sheet and draft an email reminder." },
  { id: "agent-hiring", team: "operations", title: "Candidate updates", sentence: "Every Friday, tell hiring managers in Slack which candidates are waiting on them, from the interview calendar." },
  { id: "agent-weekly", team: "leadership", title: "Weekly decisions digest", sentence: "Every Friday, collect this week's decisions from Slack and Notion and email leadership a summary with sources." },
];

/** The wizard link for a template: /dashboard/agents/new with the sentence filled in. */
export function agentTemplateHref(t: AgentTemplate): string {
  return `/dashboard/agents/new?q=${encodeURIComponent(t.sentence)}`;
}
