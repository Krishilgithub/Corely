import { describe, expect, it } from "vitest";
import { formatHomeDate, suggestionSource } from "./ask-suggestions";

describe("suggestionSource", () => {
  it("maps the per-source suggestions to their tool", () => {
    expect(suggestionSource("What changed in our GitHub repositories this week?")).toBe("github");
    expect(suggestionSource("What decisions were made in Slack recently?")).toBe("slack");
    expect(suggestionSource("Summarize our most recent Notion pages")).toBe("notion");
    expect(suggestionSource("Find the latest planning document in Google Drive")).toBe("google_drive");
    expect(suggestionSource("Summarize the important emails from this week")).toBe("gmail");
    expect(suggestionSource("Which Linear issues are still open for the current cycle?")).toBe("linear");
  });

  it("returns null for generic questions", () => {
    expect(suggestionSource("What are the main projects we're working on?")).toBeNull();
    expect(suggestionSource("Who owns our onboarding process?")).toBeNull();
    // "linearly" is not Linear.
    expect(suggestionSource("Does revenue grow linearly?")).toBeNull();
  });
});

describe("formatHomeDate", () => {
  it("names the weekday, day and month", () => {
    const s = formatHomeDate(new Date(2026, 10, 30), "en-GB");
    expect(s).toContain("Monday");
    expect(s).toContain("30");
    expect(s).toContain("November");
  });
});
