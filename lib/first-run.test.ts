import { describe, expect, it } from "vitest";
import { cleanTitle, questionFor, questionsFromDocuments } from "./first-run";

describe("first-run questions", () => {
  it("cleans titles the way people say them", () => {
    expect(cleanTitle("Atlas Migration Plan.docx (v3)")).toBe("Atlas Migration Plan");
    expect(cleanTitle("Board Deck – October.pdf")).toBe("Board Deck – October");
    expect(cleanTitle("  “Pricing Decision Log”  ")).toBe("Pricing Decision Log");
    expect(cleanTitle("12345")).toBe("");
    const long = cleanTitle("A very long document title that keeps going and going well past the limit we allow");
    expect(long.length).toBeLessThanOrEqual(61);
    expect(long.endsWith("…")).toBe(true);
  });

  it("words the question for the tool and the kind of document", () => {
    expect(questionFor({ title: "PLAT-398 SSO with Okta", sourceType: "linear" })).toBe("What's the latest on “PLAT-398 SSO with Okta”?");
    expect(questionFor({ title: "#atlas", sourceType: "slack" })).toBe("What was discussed in “#atlas” recently?");
    expect(questionFor({ title: "Pricing Decision Log (v4)", sourceType: "notion" })).toBe("What was decided in “Pricing Decision Log”?");
    expect(questionFor({ title: "Incident Review: Billing outage (Nov 12)", sourceType: "notion" })).toBe(
      "What went wrong in “Incident Review: Billing outage (Nov 12)” and what was done about it?"
    );
    expect(questionFor({ title: "Q4 Platform Roadmap", sourceType: "notion" })).toBe("What are the main goals in “Q4 Platform Roadmap”?");
    expect(questionFor({ title: "Onboarding Guide for Engineers", sourceType: "notion" })).toBe("What are the key steps in “Onboarding Guide for Engineers”?");
    expect(questionFor({ title: "Board Deck – October.pdf", sourceType: "google_drive" })).toBe("Summarize “Board Deck – October”");
    expect(questionFor({ title: "42", sourceType: "notion" })).toBeNull();
  });

  it("takes turns between sources and skips repeated titles", () => {
    const docs = [
      { title: "Q4 Platform Roadmap (v4)", sourceType: "notion" },
      { title: "Q4 Platform Roadmap (v3)", sourceType: "notion" },
      { title: "Pricing Decision Log", sourceType: "notion" },
      { title: "PLAT-412 Move sync jobs to the worker", sourceType: "linear" },
      { title: "Atlas Migration Plan.docx", sourceType: "google_drive" },
    ];
    const out = questionsFromDocuments(docs, 4);
    expect(out.map((q) => q.source)).toEqual(["notion", "linear", "google_drive", "notion"]);
    expect(out[3].text).toBe("What was decided in “Pricing Decision Log”?");
    expect(new Set(out.map((q) => q.text)).size).toBe(4);
  });

  it("returns fewer questions when there is little content", () => {
    expect(questionsFromDocuments([], 4)).toEqual([]);
    expect(questionsFromDocuments([{ title: "—", sourceType: "notion" }], 4)).toEqual([]);
  });
});
