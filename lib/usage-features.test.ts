import { describe, expect, it } from "vitest";
import { USAGE_FEATURES, usageFeatureLabel } from "./usage";

describe("usage features", () => {
  it("has a separate feature for the Slack/Teams bots, with a label", () => {
    expect(USAGE_FEATURES).toContain("bot");
    expect(usageFeatureLabel("bot")).toBe("Slack and Teams bots");
    expect(usageFeatureLabel("ask")).toBe("Ask Noviant");
  });
  it("falls back to the stored value for legacy feature names", () => {
    expect(usageFeatureLabel("legacy-thing")).toBe("legacy-thing");
  });
});
