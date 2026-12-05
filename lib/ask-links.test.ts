import { describe, expect, it } from "vitest";
import { askHref, insightQuestion, memoryQuestion, sourceQuestion } from "./ask-links";

describe("ask links", () => {
  it("builds the Ask Corely link with an optional source scope", () => {
    expect(askHref("What's new?")).toBe("/dashboard/ask-corely?q=What%27s+new%3F");
    const href = askHref("Hi & bye", { sourceId: "11111111-1111-4111-8111-111111111111" });
    const params = new URL(href, "http://x").searchParams;
    expect(params.get("q")).toBe("Hi & bye");
    expect(params.get("source")).toBe("11111111-1111-4111-8111-111111111111");
  });

  it("words memory questions by kind and status", () => {
    expect(memoryQuestion({ title: "Use Postgres", category: "decision", status: "active" })).toBe(
      "Why did we decide “Use Postgres”, and has anything changed since?"
    );
    expect(memoryQuestion({ title: "Use Postgres", category: "decision", status: "superseded" })).toContain("What replaced");
    expect(memoryQuestion({ title: "Vendor lock-in", category: "risk" })).toContain("the risk “Vendor lock-in”");
    expect(memoryQuestion({ title: "Onboarding", category: "knowledge" })).toBe("What else do we know about “Onboarding”?");
    expect(memoryQuestion({ title: "Should Atlas ship behind a flag?", category: "discussion" })).toBe(
      "Should Atlas ship behind a flag? What do our documents and past decisions say?"
    );
  });

  it("words insight questions by kind and shortens long titles", () => {
    expect(insightQuestion({ title: "SSO blocked on legal", kind: "blocker" })).toContain("What is behind the blocker “SSO blocked on legal”");
    expect(insightQuestion({ title: "Pricing", kind: "contradiction" })).toContain("Which version is current");
    expect(insightQuestion({ title: "x", kind: "unknown" })).toBe("Tell me more about “x”.");
    const long = insightQuestion({ title: "word ".repeat(40), kind: "trend" });
    expect(long).toMatch(/…”/);
    expect(long.length).toBeLessThan(160);
  });

  it("asks what's new in a source", () => {
    expect(sourceQuestion({ name: "Engineering Slack" })).toBe("What's new in Engineering Slack this week? List the most important updates.");
  });
});
