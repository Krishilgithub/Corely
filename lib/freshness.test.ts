import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { SYNCABLE_SOURCE_TYPES } from "./jobs/connectors";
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

  it("has a rate for every fileType literal any connector writes, and every source type (drift guard)", () => {
    const dir = path.resolve(__dirname, "../modules/sources/connectors");
    const found = new Set<string>();
    for (const name of fs.readdirSync(dir)) {
      if (!name.endsWith(".ts") || name.endsWith(".test.ts") || name.includes("harness")) continue;
      const text = fs.readFileSync(path.join(dir, name), "utf8");
      for (const line of text.split("\n")) {
        const at = line.search(/\bfileType:\s*(?:"|[\w.]+\s*(?:===|\?))/);
        if (at < 0) continue;
        for (const m of line.slice(at).matchAll(/"([a-z][a-z0-9_]*)"/g)) {
          if (!["blogpost"].includes(m[1])) found.add(m[1]);
        }
      }
      // Salesforce maps objects to file types in a table.
      if (name === "salesforce-render.ts") for (const m of text.matchAll(/"(salesforce_[a-z]+)"/g)) found.add(m[1]);
    }
    // The parsers' file kinds (OneDrive, Dropbox, Box, Outlook/Gmail attachments, Confluence attachments).
    for (const kind of ["pdf", "docx", "xlsx", "pptx", "text", "csv"]) found.add(kind);
    expect(found.has("confluence_page") && found.has("jira_issue") && found.has("salesforce_case")).toBe(true);
    const missing = [...found].filter((t) => DECAY_PER_DAY[t] === undefined);
    expect(missing, `add these to DECAY_PER_DAY in lib/freshness.ts: ${missing.join(", ")}`).toEqual([]);
    const missingSources = SYNCABLE_SOURCE_TYPES.filter((t) => DECAY_PER_DAY[t] === undefined);
    expect(missingSources).toEqual([]);
  });

  it("support and CRM activity age like email; their reference articles like docs", () => {
    expect(decayRateFor("teams_chat")).toBe(decayRateFor("slack_channel"));
    expect(decayRateFor("email_thread")).toBe(decayRateFor("gmail_thread"));
    expect(decayRateFor("zendesk_ticket")).toBeGreaterThan(decayRateFor("jira_issue"));
    expect(decayRateFor("zendesk_article")).toBe(decayRateFor("confluence_page"));
    expect(decayRateFor("salesforce_task")).toBeGreaterThan(decayRateFor("salesforce_account"));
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
