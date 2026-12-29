import { describe, expect, it } from "vitest";
import { estimateCostUsd } from "../src/llm/pricing.ts";

const usage = (overrides: Partial<Parameters<typeof estimateCostUsd>[1]> = {}) => ({
  inputTokens: 0,
  outputTokens: 0,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
  ...overrides,
});

describe("estimateCostUsd", () => {
  it("prices input and output tokens per million", () => {
    // Opus 5.6: $4 in, $20 out per million tokens.
    expect(estimateCostUsd("claude-opus-5-6", usage({ inputTokens: 1_000_000, outputTokens: 500_000 }))).toBeCloseTo(14);
  });

  it("prices cache reads below and cache writes above the input price", () => {
    expect(estimateCostUsd("claude-opus-5-6", usage({ cacheReadTokens: 1_000_000 }))).toBeCloseTo(0.2);
    expect(estimateCostUsd("claude-opus-5-6", usage({ cacheWriteTokens: 1_000_000 }))).toBeCloseTo(5);
  });

  it("defaults the cache-read price to 10% of input when the model has none listed", () => {
    expect(estimateCostUsd("claude-haiku-5-5", usage({ cacheReadTokens: 1_000_000 }))).toBeCloseTo(0.01);
  });

  it("returns null for a model that is not in the price table", () => {
    expect(estimateCostUsd("some-future-model", usage({ inputTokens: 10 }))).toBeNull();
  });
});
