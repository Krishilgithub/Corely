import { describe, expect, it } from "vitest";
import { estimateCostUsd, normaliseAnswerModel, priceForModel, MODEL_PRICES } from "./llm-models";
import { calculateTemporalConfidence, freshnessReferenceDate } from "./freshness";

describe("estimateCostUsd", () => {
  it("prices input and output per million tokens", () => {
    // Opus 5.5: $4 in, $20 out
    expect(estimateCostUsd("claude-opus-5-5", { input_tokens: 1_000_000, output_tokens: 0 })).toBe(4);
    expect(estimateCostUsd("claude-opus-5-5", { input_tokens: 10_000, output_tokens: 2_000 })).toBeCloseTo(0.04 + 0.04, 6);
  });

  it("prices cache reads and writes", () => {
    const cost = estimateCostUsd("claude-opus-5-5", { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 1_000_000, cache_creation_input_tokens: 1_000_000 });
    expect(cost).toBeCloseTo(MODEL_PRICES["claude-opus-5-5"].cacheRead + MODEL_PRICES["claude-opus-5-5"].cacheWrite, 6);
  });

  it("applies Haiku 5.5's long-context tier above 100K prompt tokens", () => {
    expect(estimateCostUsd("claude-haiku-5-5", { input_tokens: 100_000, output_tokens: 1_000_000 })).toBeCloseTo(0.01 + 0.5, 6);
    expect(estimateCostUsd("claude-haiku-5-5", { input_tokens: 200_000, output_tokens: 1_000_000 })).toBeCloseTo(0.1 + 2.5, 6);
  });

  it("matches dated or suffixed ids and never prices an unknown model at zero", () => {
    expect(priceForModel("claude-haiku-5-5-20261001")).toBe(MODEL_PRICES["claude-haiku-5-5"]);
    expect(estimateCostUsd("some-future-model", { input_tokens: 1_000_000 })).toBeGreaterThan(0);
    expect(estimateCostUsd("claude-opus-5-5", {})).toBe(0);
  });

  it("normalises answer models", () => {
    expect(normaliseAnswerModel("claude-haiku-5-5")).toBe("claude-haiku-5-5");
    expect(normaliseAnswerModel("gpt-4")).toBe("claude-opus-5-5");
  });
});

describe("freshnessReferenceDate (AI-13)", () => {
  const createdAt = new Date("2026-01-01T00:00:00Z");
  const chunk = new Date("2026-02-01T00:00:00Z");
  const doc = new Date("2026-03-01T00:00:00Z");
  const row = new Date("2026-04-01T00:00:00Z");

  it("prefers the chunk's own time, then the document's source time, then the row update, then index time", () => {
    expect(freshnessReferenceDate({ chunkSourceUpdatedAt: chunk, documentSourceUpdatedAt: doc, documentUpdatedAt: row, createdAt })).toBe(chunk);
    expect(freshnessReferenceDate({ chunkSourceUpdatedAt: null, documentSourceUpdatedAt: doc, documentUpdatedAt: row, createdAt })).toBe(doc);
    expect(freshnessReferenceDate({ documentUpdatedAt: row, createdAt })).toBe(row);
    expect(freshnessReferenceDate({ createdAt })).toBe(createdAt);
  });

  it("an old message in an active Slack channel is not Fresh", () => {
    const oldMessage = new Date(Date.now() - 60 * 24 * 60 * 60 * 1000);
    const channelUpdatedToday = new Date();
    const ref = freshnessReferenceDate({ chunkSourceUpdatedAt: oldMessage, documentSourceUpdatedAt: channelUpdatedToday, createdAt: channelUpdatedToday });
    expect(calculateTemporalConfidence(ref, channelUpdatedToday, "slack_channel").label).toBe("Stale");
  });
});
