/**
 * Token prices in USD per million tokens, from Anthropic's public price list
 * (checked December 2026). Update this table when prices change; a model that
 * is not listed is reported with a null cost instead of a guess.
 */
interface Price {
  input: number;
  output: number;
  /** Reading a cached prefix. Defaults to 10% of the input price when not listed. */
  cacheRead?: number;
}

const PRICES: Record<string, Price> = {
  "claude-opus-5-6": { input: 4, output: 20, cacheRead: 0.2 },
  "claude-opus-5-5": { input: 4, output: 20, cacheRead: 0.2 },
  "claude-sonnet-5-6": { input: 2, output: 10, cacheRead: 0.1 },
  "claude-sonnet-5-5": { input: 2, output: 10, cacheRead: 0.1 },
  "claude-haiku-5-5": { input: 0.1, output: 0.5 },
};

/** Writing a prefix to the 5-minute cache costs 1.25x the input price. */
const CACHE_WRITE_MULTIPLIER = 1.25;

export interface TokenUsage {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
}

export function estimateCostUsd(model: string, usage: TokenUsage): number | null {
  const price = PRICES[model];
  if (!price) return null;
  const cacheRead = price.cacheRead ?? price.input * 0.1;
  const total =
    usage.inputTokens * price.input +
    usage.outputTokens * price.output +
    usage.cacheReadTokens * cacheRead +
    usage.cacheWriteTokens * price.input * CACHE_WRITE_MULTIPLIER;
  return total / 1_000_000;
}
