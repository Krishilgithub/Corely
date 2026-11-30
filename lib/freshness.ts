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
  // Files (Drive, Slack and Notion attachments, uploads).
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
 *  3. when Corely last updated the document row,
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
