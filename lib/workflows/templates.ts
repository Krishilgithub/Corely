/**
 * Ready-made automations, grouped by the team that gets the time back. Each one opens the builder
 * filled in and turned off; nothing runs until someone saves it and switches it on. Steps that act in
 * another tool keep their default approval, so the first posts wait in Approvals.
 *
 * Templates lean on what Noviant already knows (decisions, blockers, deals, tickets across every
 * connected source), which is what a plain app-to-app automation tool can't do.
 * Pure data + helpers: shared by the Automations page and POST /api/workflows/draft (fallback match).
 */
import { minutesPerRun, runsPerWeek } from "./impact";

export type TemplateTeam = "leadership" | "engineering" | "sales" | "support" | "operations";

export const TEAM_LABEL: Record<TemplateTeam, string> = {
  leadership: "Leadership",
  engineering: "Engineering",
  sales: "Sales",
  support: "Support",
  operations: "Operations",
};

export interface TemplateTrigger {
  type: "manual" | "schedule" | "event";
  cron?: string;
  timezone?: string;
  event?: string;
  filters?: Array<{ field: string; operator: string; value?: string }>;
}

export interface TemplateStep {
  key: string;
  type: string;
  name?: string;
  config: Record<string, unknown>;
}

export interface WorkflowTemplate {
  id: string;
  team: TemplateTeam;
  title: string;
  /** The outcome, in one sentence. */
  desc: string;
  icon: string;
  /** Source logos shown on the card (what it reads from and posts to). */
  tools: string[];
  /** Extra words people use for this, for the sentence fallback match. */
  keywords: string[];
  draft: {
    title: string;
    desc: string;
    icon: string;
    trigger: TemplateTrigger;
    steps: TemplateStep[];
    minutesSaved?: number;
  };
}

const weekly = (cron: string): TemplateTrigger => ({ type: "schedule", cron, timezone: "UTC" });

export const TEMPLATES: WorkflowTemplate[] = [
  {
    id: "leadership-brief",
    team: "leadership",
    title: "Monday leadership brief",
    desc: "Every Monday, the decisions, risks and blockers from last week across every tool, with owners and sources, posted to Slack.",
    icon: "Sparkles",
    tools: ["slack", "notion", "linear"],
    keywords: ["brief", "weekly", "summary", "leadership", "exec", "decisions", "risks", "monday", "update"],
    draft: {
      title: "Monday leadership brief",
      desc: "Last week's decisions, risks and blockers, with owners and sources.",
      icon: "Sparkles",
      trigger: weekly("0 8 * * 1"),
      minutesSaved: 60,
      steps: [
        {
          key: "ask",
          type: "corely.ask",
          config: {
            question:
              "Write a short leadership brief for the last 7 days: 1) decisions made, 2) risks and blockers raised, 3) notable project changes. One line each, with the owner and the source.",
          },
        },
        { key: "post_message", type: "slack.post_message", config: { channel: "#leadership", text: "*Monday brief*\n{{ steps.ask.answer }}" } },
      ],
    },
  },
  {
    id: "decision-log",
    team: "leadership",
    title: "Friday decision log",
    desc: "Every Friday, record the week's decisions in Memory so new joiners and Ask Noviant can find why things were decided.",
    icon: "BookOpen",
    tools: ["slack", "notion", "google_drive"],
    keywords: ["decision", "decisions", "log", "memory", "record", "remember", "friday", "why"],
    draft: {
      title: "Friday decision log",
      desc: "This week's decisions, saved to Memory.",
      icon: "BookOpen",
      trigger: weekly("0 16 * * 5"),
      minutesSaved: 30,
      steps: [
        {
          key: "ask",
          type: "corely.ask",
          config: { question: "What decisions did the team make in the last 7 days? One per line: the decision, who made it, why, and the source." },
        },
        {
          key: "create_memory",
          type: "corely.create_memory",
          config: { title: "Decisions this week", content: "{{ steps.ask.answer }}", category: "decision", visibility: "workspace" },
        },
      ],
    },
  },
  {
    id: "blocker-alert",
    team: "engineering",
    title: "Morning blocker check",
    desc: "Each weekday, find issues that are blocked, overdue or stuck for 5 days, with the owner and why, and post them before stand-up.",
    icon: "AlertTriangle",
    tools: ["linear", "github", "slack"],
    keywords: ["blocker", "blocked", "stuck", "overdue", "standup", "stand-up", "daily", "issues", "stale"],
    draft: {
      title: "Morning blocker check",
      desc: "Blocked, overdue and stuck issues before stand-up.",
      icon: "AlertTriangle",
      trigger: weekly("30 9 * * 1-5"),
      minutesSaved: 15,
      steps: [
        {
          key: "ask",
          type: "corely.ask",
          config: {
            question: "Which issues or pull requests are blocked, overdue, or haven't moved in 5 days? For each: title, owner, how long it has been stuck, and the reason if known. Say 'Nothing stuck' if none.",
            sourceTypes: ["linear", "jira", "github"],
          },
        },
        { key: "post_message", type: "slack.post_message", config: { channel: "#eng-standup", text: "*Stuck work*\n{{ steps.ask.answer }}" } },
      ],
    },
  },
  {
    id: "linear-digest",
    team: "engineering",
    title: "Weekly Linear digest to Slack",
    desc: "Every Monday, what changed in Linear last week with owners, posted to a Slack channel.",
    icon: "MessageSquare",
    tools: ["linear", "slack"],
    keywords: ["linear", "digest", "weekly", "changes", "sprint", "slack"],
    draft: {
      title: "Weekly Linear digest",
      desc: "Monday summary of Linear changes, posted to Slack.",
      icon: "MessageSquare",
      trigger: weekly("0 9 * * 1"),
      minutesSaved: 30,
      steps: [
        { key: "ask", type: "corely.ask", config: { question: "What changed in our Linear issues over the last week? List the most important updates with owners.", sourceTypes: ["linear"] } },
        { key: "post_message", type: "slack.post_message", config: { channel: "#general", text: "*Weekly Linear digest*\n{{ steps.ask.answer }}" } },
      ],
    },
  },
  {
    id: "insight-issue",
    team: "engineering",
    title: "Turn high-severity insights into issues",
    desc: "When Noviant spots a high-severity risk, draft a Linear issue so it gets an owner (after approval).",
    icon: "Bell",
    tools: ["linear"],
    keywords: ["insight", "risk", "issue", "ticket", "alert", "severity", "linear"],
    draft: {
      title: "Insight → Linear issue",
      desc: "High-severity insights become Linear issues after approval.",
      icon: "Bell",
      trigger: { type: "event", event: "insight.created", filters: [{ field: "severity", operator: "equals", value: "high" }] },
      steps: [
        {
          key: "create_issue",
          type: "linear.create_issue",
          config: { team: "ENG", title: "Insight needs attention ({{ trigger.kind }})", description: "Noviant raised a high-severity insight. Open /dashboard/insights for details." },
        },
      ],
    },
  },
  {
    id: "deal-followups",
    team: "sales",
    title: "Stalled deal follow-ups",
    desc: "Each weekday, list deals with no activity for a week, the last conversation and a suggested next step, sent to you in Noviant.",
    icon: "TrendingUp",
    tools: ["hubspot", "salesforce", "gmail"],
    keywords: ["deal", "deals", "pipeline", "follow", "follow-up", "followup", "crm", "hubspot", "salesforce", "sales", "customer"],
    draft: {
      title: "Stalled deal follow-ups",
      desc: "Deals that went quiet, with the last conversation and a next step.",
      icon: "TrendingUp",
      trigger: weekly("30 8 * * 1-5"),
      minutesSaved: 20,
      steps: [
        {
          key: "ask",
          type: "corely.ask",
          config: {
            question: "Which open deals have had no activity in the last 7 days? For each: the account, the last conversation in one line, and a suggested follow-up.",
            sourceTypes: ["hubspot", "salesforce", "gmail"],
          },
        },
        { key: "notify", type: "corely.notify", config: { to: "owner", title: "Deals to follow up today", message: "{{ steps.ask.answer | truncate: 1900 }}" } },
      ],
    },
  },
  {
    id: "pipeline-summary",
    team: "sales",
    title: "Weekly pipeline summary",
    desc: "Every Monday, deals that moved, slipped or closed last week, posted to the sales channel.",
    icon: "BarChart3",
    tools: ["hubspot", "salesforce", "slack"],
    keywords: ["pipeline", "forecast", "deals", "weekly", "sales", "revenue", "closed"],
    draft: {
      title: "Weekly pipeline summary",
      desc: "Deals that moved, slipped or closed last week.",
      icon: "BarChart3",
      trigger: weekly("0 9 * * 1"),
      minutesSaved: 45,
      steps: [
        {
          key: "ask",
          type: "corely.ask",
          config: { question: "Summarise last week's pipeline: deals that moved stage, slipped, were won or lost, with amounts and owners.", sourceTypes: ["hubspot", "salesforce"] },
        },
        { key: "post_message", type: "slack.post_message", config: { channel: "#sales", text: "*Pipeline this week*\n{{ steps.ask.answer }}" } },
      ],
    },
  },
  {
    id: "support-themes",
    team: "support",
    title: "Weekly support themes",
    desc: "Every Monday, the top recurring customer problems from tickets and chats, with counts and the doc to fix, posted to Slack.",
    icon: "LifeBuoy",
    tools: ["zendesk", "intercom", "slack"],
    keywords: ["support", "tickets", "customers", "complaints", "themes", "zendesk", "intercom", "recurring", "trends"],
    draft: {
      title: "Weekly support themes",
      desc: "Top recurring customer problems, with counts.",
      icon: "LifeBuoy",
      trigger: weekly("0 10 * * 1"),
      minutesSaved: 45,
      steps: [
        {
          key: "ask",
          type: "corely.ask",
          config: {
            question: "What were the top 5 recurring customer problems in support tickets and chats over the last 7 days? For each: a one-line description, roughly how many conversations, and which help article or product area would fix it.",
            sourceTypes: ["zendesk", "intercom"],
          },
        },
        { key: "post_message", type: "slack.post_message", config: { channel: "#support", text: "*Support themes this week*\n{{ steps.ask.answer }}" } },
      ],
    },
  },
  {
    id: "new-docs",
    team: "operations",
    title: "Summarise new documents after a sync",
    desc: "When a source syncs new or changed documents, get a short summary of what changed in Noviant.",
    icon: "FileText",
    tools: ["notion", "google_drive"],
    keywords: ["documents", "docs", "changed", "new", "sync", "summary", "notion", "drive"],
    draft: {
      title: "What's new after each sync",
      desc: "Summary of changed documents, sent as an in-app notification.",
      icon: "FileText",
      trigger: { type: "event", event: "source.synced", filters: [{ field: "added", operator: "greater_than", value: "0" }] },
      steps: [
        { key: "summarize", type: "corely.summarize", config: { sourceId: "{{ trigger.sourceId }}", since: "{{ trigger.startedAt }}", maxDocuments: 15 } },
        { key: "notify", type: "corely.notify", config: { to: "owner", title: "New in your sources ({{ steps.summarize.documentCount }})", message: "{{ steps.summarize.summary | truncate: 1500 }}" } },
      ],
    },
  },
  {
    id: "failure-alert",
    team: "operations",
    title: "Tell me when a workflow fails",
    desc: "When any automation fails, get a notification with a link to the run, so nothing breaks silently.",
    icon: "Bell",
    tools: [],
    keywords: ["fail", "failure", "error", "broken", "alert", "workflow", "notify"],
    draft: {
      title: "Workflow failure alert",
      desc: "A notification when a workflow run fails.",
      icon: "Bell",
      trigger: { type: "event", event: "workflow.completed", filters: [{ field: "status", operator: "equals", value: "failed" }] },
      minutesSaved: 5,
      steps: [
        {
          key: "notify",
          type: "corely.notify",
          config: { to: "owner", title: "A workflow failed", message: "Run {{ trigger.runId }} of workflow {{ trigger.workflowId }} failed. Open Automations to see why and run it again." },
        },
      ],
    },
  },
];

/** Typical minutes a week a template gives back (its own figure, else the step estimate, times its runs a week). */
export function templateMinutesPerWeek(t: WorkflowTemplate): number {
  return Math.round(minutesPerRun(t.draft) * runsPerWeek(t.draft.trigger));
}


const WORD_RE = /[a-z][a-z-]+/g;
const STOP = new Set(["the", "and", "for", "every", "each", "with", "from", "that", "this", "what", "our", "when", "into", "about", "send", "post", "me", "us", "to", "a"]);

/** Best template for a sentence, by shared words (used when Claude isn't configured). Null when nothing fits. */
export function matchTemplate(sentence: string): WorkflowTemplate | null {
  const words = new Set((sentence.toLowerCase().match(WORD_RE) ?? []).filter((w) => !STOP.has(w)));
  if (words.size === 0) return null;
  let best: { t: WorkflowTemplate; score: number } | null = null;
  for (const t of TEMPLATES) {
    const vocab = new Set([...t.keywords, ...(`${t.title} ${t.desc}`.toLowerCase().match(WORD_RE) ?? [])].filter((w) => !STOP.has(w)));
    let score = 0;
    for (const w of words) if (vocab.has(w)) score += t.keywords.includes(w) ? 2 : 1;
    if (!best || score > best.score) best = { t, score };
  }
  return best && best.score >= 2 ? best.t : null;
}
