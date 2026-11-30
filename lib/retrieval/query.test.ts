import { describe, expect, it } from "vitest";
import { extractIdentifiers, likePattern, normaliseQuery } from "./query";

describe("extractIdentifiers", () => {
  it("finds ticket keys, codes, file names and quoted phrases", () => {
    const ids = extractIdentifiers('Why is PLAT-412 blocked by ERR_CONN_RESET in config.prod.ts and "rate limit exceeded"?');
    expect(ids).toEqual(expect.arrayContaining(["PLAT-412", "ERR_CONN_RESET", "config.prod.ts", "rate limit exceeded"]));
  });

  it("finds camelCase identifiers, issue numbers and git hashes", () => {
    const ids = extractIdentifiers("Did getVisibleSourceIds change in #1234 or commit 3f9a2b1c?");
    expect(ids).toEqual(expect.arrayContaining(["getVisibleSourceIds", "#1234", "3f9a2b1c"]));
  });

  it("ignores ordinary prose, apostrophes and brand names", () => {
    expect(extractIdentifiers("what's the team's plan for GitHub next quarter, e.g. hiring?")).toEqual([]);
    expect(extractIdentifiers("how many people joined in 2024")).toEqual([]);
  });

  it("de-duplicates case-insensitively and caps the list", () => {
    expect(extractIdentifiers("PLAT-1 plat-1 PLAT-1")).toHaveLength(1);
    expect(extractIdentifiers("A-1 B-2 C-3 D-4 E-5 F-6 G-7 H-8 I-9").length).toBeLessThanOrEqual(6);
  });
});

describe("likePattern", () => {
  it("escapes LIKE wildcards", () => {
    expect(likePattern("user_id")).toBe("%user\\_id%");
    expect(likePattern("100%")).toBe("%100\\%%");
    expect(likePattern("a\\b")).toBe("%a\\\\b%");
  });
});

describe("normaliseQuery", () => {
  it("collapses whitespace and caps length", () => {
    expect(normaliseQuery("  a \n\t b  ")).toBe("a b");
    expect(normaliseQuery("x".repeat(5000))).toHaveLength(1000);
  });
});
