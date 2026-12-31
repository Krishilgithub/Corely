/**
 * Freshness score for a piece of knowledge: 100 when new, falling every day.
 * The fall rate depends on the kind of content: chat goes stale fastest,
 * reference docs slowest. Used by /api/ask, /api/v1/ask and by project memory.
 *
 * The kind is the document's fileType as the connectors set it (google_doc, gmail_thread,
 * github_pr, linear_issue…) or, when only chunk metadata is at hand, its source_type
 * (google_drive, gmail…). Unknown kinds use DEFAULT_DECAY_PER_DAY.
 */
export type FreshnessLabel = "Fresh" | "Aged" | "Stale";

/** Points lost per day when the kind is unknown: 200 days to zero. */
export const DEFAULT_DECAY_PER_DAY = 0.5;

/** Points lost per day, by content kind. Keep in step with the fileType values connectors write. */
export const DECAY_PER_DAY: Readonly<Record<string, number>> = {
  // Chat: a message is about "now" and ages fastest.
  slack_channel: 2.0,
  slack_channel_day: 2.0,
  slack_thread: 1.5,
  slack: 2.0,
  // Email and calendar: dated conversations and events.
  gmail_thread: 1.0,
  gmail: 1.0,
  calendar_event: 1.0,
  google_calendar: 1.0,
  // Work tracking: status changes over weeks.
  linear_issue: 0.4,
  linear_project_update: 0.6,
  linear_project: 0.3,
  linear_document: 0.2,
  linear: 0.4,
  github_issue: 0.3,
  github_pr: 0.3,
  github_discussion: 0.4,
  github_release: 0.25,
  github_doc: 0.15,
  github_readme: 0.15,
  github: 0.3,
  // Pages and documents: reference material that changes slowly.
  notion_page: 0.2,
  notion_row: 0.3,
  notion: 0.2,
  google_doc: 0.2,
  google_sheet: 0.3,
  google_slides: 0.2,
  google_drive: 0.2,
  // Wave 3b connectors. Chat and messaging.
  teams_channel: 2.0,
  teams_chat: 2.0,
  microsoft_teams: 2.0,
  whatsapp_chat: 2.0,
  whatsapp: 2.0,
  // Email and calendar.
  email_thread: 1.0,
  microsoft_outlook: 1.0,
  microsoft_calendar: 1.0,
  // Support conversations: resolved within days, then mostly history.
  zendesk_ticket: 0.8,
  zendesk_internal_notes: 0.8,
  intercom_conversation: 0.8,
  intercom_notes: 0.8,
  zendesk: 0.8,
  intercom: 0.8,
  // Help Center articles: reference material.
  zendesk_article: 0.2,
  intercom_article: 0.2,
  // CRM: activities age like email, records (accounts, deals) change over weeks.
  hubspot_email: 1.0,
  hubspot_call: 1.0,
  hubspot_meeting: 1.0,
  hubspot_note: 0.6,
  hubspot_ticket: 0.6,
  hubspot_deal: 0.4,
  hubspot_contact: 0.3,
  hubspot_company: 0.3,
  hubspot: 0.4,
  intercom_company: 0.3,
  salesforce_task: 1.0,
  salesforce_event: 1.0,
  salesforce_note: 0.6,
  salesforce_case: 0.6,
  salesforce_lead: 0.4,
  salesforce_opportunity: 0.4,
  salesforce_contact: 0.3,
  salesforce_account: 0.3,
  salesforce_knowledge: 0.2,
  salesforce: 0.4,
  // Work tracking (Jira, Asana) like Linear and GitHub issues.
  jira_issue: 0.4,
  jira_project: 0.3,
  jira: 0.4,
  asana_task: 0.4,
  asana_status_update: 0.6,
  asana_project: 0.3,
  asana: 0.4,
  // Wiki pages like Notion.
  confluence_page: 0.2,
  confluence_blogpost: 0.3,
  confluence_space: 0.2,
  confluence: 0.2,
  // File stores (their files carry the file kinds below).
  microsoft_onedrive: 0.2,
  dropbox: 0.2,
  box: 0.2,
  // Files (Drive, Slack and Notion attachments, uploads, OneDrive, Dropbox, Box, Confluence attachments).
  pdf: 0.15,
  docx: 0.2,
  doc: 0.2,
  xlsx: 0.3,
  pptx: 0.2,
  csv: 0.3,
  markdown: 0.2,
  md: 0.2,
  txt: 0.2,
  text: 0.2,
};

/** Daily decay for a content kind (case-insensitive), DEFAULT_DECAY_PER_DAY when unknown. */
export function decayRateFor(kind?: string | null): number {
  if (!kind) return DEFAULT_DECAY_PER_DAY;
  return DECAY_PER_DAY[kind.trim().toLowerCase()] ?? DEFAULT_DECAY_PER_DAY;
}

export function calculateTemporalConfidence(
  sourceUpdatedAt: Date | null,
  createdAt: Date,
  sourceType?: string,
  now: number = Date.now()
): { score: number; label: FreshnessLabel } {
  const referenceDate = sourceUpdatedAt ?? createdAt;
  // A date in the future (an upcoming calendar event, clock skew) counts as today.
  const ageInDays = Math.max(0, (now - referenceDate.getTime()) / (1000 * 60 * 60 * 24));

  let score = 100 - ageInDays * decayRateFor(sourceType);
  if (!Number.isFinite(score) || score < 0) score = 0;

  let label: FreshnessLabel = "Fresh";
  if (score < 50) label = "Stale";
  else if (score < 80) label = "Aged";

  return { score: Math.round(score), label };
}

/**
 * The date freshness should be measured from (AI-13), most specific first:
 *  1. the chunk's own time in its tool (a Slack message, an issue comment),
 *  2. the document's last change in its tool,
 *  3. when Noviant last updated the document row,
 *  4. when the chunk was indexed.
 * A Slack channel stored as one document therefore no longer makes a months-old
 * decision look "Fresh" just because someone posted in the channel today.
 */
export function freshnessReferenceDate(dates: {
  chunkSourceUpdatedAt?: Date | null;
  documentSourceUpdatedAt?: Date | null;
  documentUpdatedAt?: Date | null;
  createdAt: Date;
}): Date {
  return dates.chunkSourceUpdatedAt ?? dates.documentSourceUpdatedAt ?? dates.documentUpdatedAt ?? dates.createdAt;
}
