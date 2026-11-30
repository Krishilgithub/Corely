import { describe, expect, it } from "vitest";
import { calculateTemporalConfidence, DECAY_PER_DAY, DEFAULT_DECAY_PER_DAY, decayRateFor, freshnessReferenceDate } from "./freshness";

const DAY = 86_400_000;
const now = Date.UTC(2026, 10, 30);
const daysAgo = (d: number) => new Date(now - d * DAY);

describe("freshness decay by content kind", () => {
  // Every fileType the connectors and the upload route write today (grep `fileType:` in modules/sources/connectors).
  const connectorTypes = [
    "gmail_thread", "google_doc", "google_sheet", "google_slides", "pdf", "docx", "xlsx", "pptx", "csv", "txt", "markdown", "text",
    "calendar_event", "slack_channel", "slack_thread", "slack_channel_day", "notion_page", "notion_row",
    "github_issue", "github_pr", "github_doc", "github_readme", "github_release", "github_discussion",
    "linear_issue", "linear_project", "linear_project_update", "linear_document",
    // chunk metadata source_type fallbacks
    "google_drive", "gmail", "google_calendar", "slack", "notion", "github", "linear",
  ];

  it("has a rate for every kind the connectors produce", () => {
    for (const t of connectorTypes) expect(DECAY_PER_DAY[t], t).toBeTypeOf("number");
  });

  it("chat ages fastest, email and events next, reference docs slowest", () => {
    expect(decayRateFor("slack_channel")).toBeGreaterThan(decayRateFor("gmail_thread"));
    expect(decayRateFor("gmail_thread")).toBeGreaterThan(decayRateFor("linear_issue"));
    expect(decayRateFor("linear_issue")).toBeGreaterThan(decayRateFor("google_doc"));
    expect(decayRateFor("google_doc")).toBeGreaterThan(decayRateFor("pdf"));
  });

  it("falls back to the default for unknown or missing kinds, case-insensitively", () => {
    expect(decayRateFor(undefined)).toBe(DEFAULT_DECAY_PER_DAY);
    expect(decayRateFor("something_new")).toBe(DEFAULT_DECAY_PER_DAY);
    expect(decayRateFor("GitHub_PR")).toBe(DECAY_PER_DAY.github_pr);
  });

  it("scores and labels", () => {
    // A 30-day-old Slack thread is stale; a 30-day-old Google Doc is still fresh.
    expect(calculateTemporalConfidence(daysAgo(30), daysAgo(30), "slack_thread", now)).toEqual({ score: 55, label: "Aged" });
    expect(calculateTemporalConfidence(daysAgo(60), daysAgo(60), "slack_channel", now).label).toBe("Stale");
    expect(calculateTemporalConfidence(daysAgo(30), daysAgo(30), "google_doc", now)).toEqual({ score: 94, label: "Fresh" });
    expect(calculateTemporalConfidence(daysAgo(1000), daysAgo(1000), "pdf", now)).toEqual({ score: 0, label: "Stale" });
  });

  it("an upcoming date (calendar event, clock skew) counts as today, never above 100", () => {
    expect(calculateTemporalConfidence(new Date(now + 10 * DAY), daysAgo(1), "calendar_event", now).score).toBe(100);
  });

  it("measures from the chunk's own time first", () => {
    const chunk = daysAgo(90);
    const ref = freshnessReferenceDate({ chunkSourceUpdatedAt: chunk, documentSourceUpdatedAt: daysAgo(0), createdAt: daysAgo(0) });
    expect(ref).toBe(chunk);
    expect(calculateTemporalConfidence(ref, daysAgo(0), "slack_thread", now).label).toBe("Stale");
  });
});
