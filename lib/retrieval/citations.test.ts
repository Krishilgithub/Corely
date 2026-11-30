import { describe, expect, it } from "vitest";
import { parseMarker, quoteAppearsIn, verifyCitations } from "./citations";

const sources = [
  { index: 1, text: "[Atlas plan]\nThe Atlas launch moved to May because the security review was not finished." },
  { index: 2, text: "[Pricing]\nFinance approved three pricing tiers in April: Starter, Team and Enterprise." },
];

describe("parseMarker", () => {
  it("parses lists and ranges", () => {
    expect(parseMarker("1")).toEqual([1]);
    expect(parseMarker("1, 3")).toEqual([1, 3]);
    expect(parseMarker("2-4")).toEqual([2, 3, 4]);
    expect(parseMarker("1–2")).toEqual([1, 2]);
    expect(parseMarker("1-500")).toEqual([1, 500]); // absurd range not expanded
  });
});

describe("verifyCitations", () => {
  it("keeps valid markers and records first-use order", () => {
    const r = verifyCitations("Pricing has three tiers [2]. Atlas slipped to May [1]. Again [2].", sources);
    expect(r.cited).toEqual([2, 1]);
    expect(r.invalid).toEqual([]);
    expect(r.text).toBe("Pricing has three tiers [2]. Atlas slipped to May [1]. Again [2].");
  });

  it("removes markers that point at no source, keeping valid parts of a list", () => {
    const r = verifyCitations("Atlas slipped [1, 7]. Something invented [5]. Done.", sources);
    expect(r.invalid).toEqual([7, 5]);
    expect(r.cited).toEqual([1]);
    expect(r.text).toBe("Atlas slipped [1]. Something invented. Done.");
  });

  it("does not treat markdown links as citations", () => {
    const r = verifyCitations("See [9](https://github.com/x).", sources);
    expect(r.invalid).toEqual([]);
    expect(r.text).toBe("See [9](https://github.com/x).");
  });

  it("verifies quotes against the cited source", () => {
    const r = verifyCitations('The plan says "the security review was not finished" [1].', sources);
    expect(r.quotes).toEqual([{ quote: "the security review was not finished", citations: [1], verified: true }]);
  });

  it("flags a quote that is not in the cited source, even if it is in another", () => {
    const r = verifyCitations('Finance said "three pricing tiers in April" [1].', sources);
    expect(r.quotes[0]).toMatchObject({ citations: [1], verified: false });
  });

  it("flags a fabricated quote", () => {
    const r = verifyCitations('The CEO wrote "we will cancel Atlas entirely" [1].', sources);
    expect(r.quotes[0].verified).toBe(false);
  });

  it("checks an uncited quote against every source, and tolerates case, punctuation and ellipses", () => {
    const r = verifyCitations('Someone wrote “Finance approved three pricing tiers … Starter, Team and Enterprise”.', sources);
    expect(r.quotes[0]).toMatchObject({ citations: [], verified: true });
    expect(quoteAppearsIn("THE ATLAS LAUNCH moved to may!", sources[0].text)).toBe(true);
  });

  it("finds the citation after the sentence end and ignores short scare quotes", () => {
    const r = verifyCitations('It is "Fresh". The doc: "Atlas launch moved to May". [1]', sources);
    expect(r.quotes).toHaveLength(1);
    expect(r.quotes[0]).toMatchObject({ citations: [1], verified: true });
  });
});
