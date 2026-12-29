import type { Queryable } from "./db.ts";
import type { AgentResult } from "./llm/agent.ts";

/** Persist the numbers for one answered question. Message text is never stored. */
export async function recordUsage(db: Queryable, result: Pick<AgentResult, "usage" | "stopReason">): Promise<void> {
  const u = result.usage;
  await db.query(
    `INSERT INTO llm_usage
       (model, stop_reason, iterations, tool_calls, input_tokens, output_tokens,
        cache_read_tokens, cache_write_tokens, cost_usd, latency_ms)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
    [
      u.model,
      result.stopReason,
      u.iterations,
      u.toolCalls,
      u.inputTokens,
      u.outputTokens,
      u.cacheReadTokens,
      u.cacheWriteTokens,
      u.costUsd,
      u.latencyMs,
    ],
  );
}

export interface UsageSummary {
  requests: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  costUsd: number;
  avgLatencyMs: number | null;
  p95LatencyMs: number | null;
  avgToolCalls: number | null;
}

export async function getUsageSummary(db: Queryable): Promise<UsageSummary> {
  const result = await db.query<Record<string, string | null>>(
    `SELECT count(*)                                   AS requests,
            coalesce(sum(input_tokens), 0)             AS input_tokens,
            coalesce(sum(output_tokens), 0)            AS output_tokens,
            coalesce(sum(cache_read_tokens), 0)        AS cache_read_tokens,
            coalesce(sum(cost_usd), 0)                 AS cost_usd,
            round(avg(latency_ms))                     AS avg_latency_ms,
            round(percentile_cont(0.95) WITHIN GROUP (ORDER BY latency_ms)) AS p95_latency_ms,
            round(avg(tool_calls), 2)                  AS avg_tool_calls
     FROM llm_usage`,
  );
  const row = result.rows[0]!;
  const numberOrNull = (v: string | null | undefined) => (v == null ? null : Number(v));
  return {
    requests: Number(row.requests),
    inputTokens: Number(row.input_tokens),
    outputTokens: Number(row.output_tokens),
    cacheReadTokens: Number(row.cache_read_tokens),
    costUsd: Number(row.cost_usd),
    avgLatencyMs: numberOrNull(row.avg_latency_ms),
    p95LatencyMs: numberOrNull(row.p95_latency_ms),
    avgToolCalls: numberOrNull(row.avg_tool_calls),
  };
}
