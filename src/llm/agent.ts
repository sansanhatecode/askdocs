import type Anthropic from "@anthropic-ai/sdk";
import { estimateCostUsd, type TokenUsage } from "./pricing.ts";
import { SYSTEM_PROMPT } from "./prompt.ts";
import { toolDefinitions, type ToolRunner } from "./tools.ts";

type Message = Anthropic.Beta.BetaMessage;
type MessageParam = Anthropic.Beta.BetaMessageParam;
type CreateParams = Anthropic.Beta.MessageCreateParamsNonStreaming;

/** The one SDK call the loop needs, as an interface so tests can supply a fake. */
export interface LlmClient {
  createMessage(params: CreateParams): Promise<Message>;
}

export interface AgentOptions {
  model: string;
  effort: "low" | "medium" | "high" | "xhigh" | "max";
  maxTokens: number;
  /** Upper bound on model calls per question, so a confused model cannot loop forever. */
  maxIterations: number;
  /** Let the API re-run a request on a fallback model when a safety classifier declines it. */
  refusalFallback: boolean;
}

export interface AgentSource {
  source: string;
  heading: string;
  score: number;
  /** True when the answer text mentions this file. */
  cited: boolean;
}

export interface AgentUsage extends TokenUsage {
  /** Model that produced the final response (differs from the requested one after a fallback). */
  model: string;
  iterations: number;
  toolCalls: number;
  costUsd: number | null;
  latencyMs: number;
}

export type AgentStopReason = NonNullable<Message["stop_reason"]> | "max_iterations";

export interface AgentResult {
  answer: string;
  sources: AgentSource[];
  stopReason: AgentStopReason;
  usage: AgentUsage;
  /**
   * Conversation to pass as `history` for the next question. Only a turn that
   * finished normally is appended, so the stored history is always a valid,
   * append-only transcript (assistant content is kept exactly as returned,
   * including thinking and tool blocks, which the API requires on replay).
   */
  messages: MessageParam[];
}

export interface AgentDeps {
  llm: LlmClient;
  runTool: ToolRunner;
  options: AgentOptions;
  /** Called once per model call with numbers only (no prompt or answer text). */
  onModelCall?: (entry: Record<string, unknown>) => void;
}

const FALLBACK_BETA = "server-side-fallback-2026-07-01";

/**
 * Answer one question with a tool-calling loop:
 *
 *   1. send the conversation and the tool definitions to Claude;
 *   2. if Claude asks for tools (stop_reason "tool_use"), run them and send the
 *      results back in a single user message;
 *   3. repeat until Claude answers (stop_reason "end_turn") or a limit is hit.
 */
export async function runAgent(deps: AgentDeps, history: MessageParam[], question: string): Promise<AgentResult> {
  const { llm, runTool, options } = deps;
  const messages: MessageParam[] = [...history, { role: "user", content: question }];
  const hits = new Map<string, AgentSource>();
  const usage: AgentUsage = {
    model: options.model,
    iterations: 0,
    toolCalls: 0,
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    costUsd: 0,
    latencyMs: 0,
  };

  const finish = (stopReason: AgentStopReason, answer: string, keepTurn: boolean): AgentResult => ({
    answer,
    stopReason,
    usage,
    sources: [...hits.values()]
      .map((s) => ({ ...s, cited: answer.includes(s.source) }))
      .sort((a, b) => b.score - a.score),
    messages: keepTurn ? messages : history,
  });

  while (usage.iterations < options.maxIterations) {
    const startedAt = performance.now();
    const response = await llm.createMessage({
      model: options.model,
      max_tokens: options.maxTokens,
      system: SYSTEM_PROMPT,
      tools: toolDefinitions,
      messages,
      output_config: { effort: options.effort },
      // Cache the growing prefix: each loop iteration re-sends everything before it.
      cache_control: { type: "ephemeral" },
      ...(options.refusalFallback ? { betas: [FALLBACK_BETA], fallbacks: "default" as const } : {}),
    });
    const latencyMs = Math.round(performance.now() - startedAt);
    recordUsage(usage, response, latencyMs);
    deps.onModelCall?.({
      event: "model_call",
      model: response.model,
      stop_reason: response.stop_reason,
      input_tokens: response.usage.input_tokens,
      output_tokens: response.usage.output_tokens,
      cache_read_tokens: response.usage.cache_read_input_tokens ?? 0,
      latency_ms: latencyMs,
    });

    const text = response.content
      .filter((block): block is Anthropic.Beta.BetaTextBlock => block.type === "text")
      .map((block) => block.text)
      .join("\n")
      .trim();

    if (response.stop_reason === "end_turn") {
      messages.push({ role: "assistant", content: response.content });
      return finish("end_turn", text, true);
    }

    // A server-side pause: send the turn back unchanged and the API continues it.
    if (response.stop_reason === "pause_turn") {
      messages.push({ role: "assistant", content: response.content });
      continue;
    }

    // Tool calls are only complete and safe to run when the stop reason is "tool_use".
    // After a refusal, a token limit or a schema failure they may be cut off mid-input.
    if (response.stop_reason !== "tool_use") {
      return finish(response.stop_reason ?? "end_turn", text || stopMessage(response.stop_reason), false);
    }

    const toolCalls = response.content.filter(
      (block): block is Anthropic.Beta.BetaToolUseBlock => block.type === "tool_use",
    );
    messages.push({ role: "assistant", content: response.content });

    // Claude may ask for several tools at once. Run them concurrently and return
    // every result in one user message, each matched to its call by tool_use_id.
    const outcomes = await Promise.all(toolCalls.map((call) => runTool(call.name, call.input)));
    usage.toolCalls += toolCalls.length;

    const results: Anthropic.Beta.BetaToolResultBlockParam[] = toolCalls.map((call, i) => {
      const outcome = outcomes[i]!;
      for (const hit of outcome.hits) {
        const key = `${hit.source}#${hit.heading}`;
        const known = hits.get(key);
        if (!known || hit.score > known.score) {
          hits.set(key, { source: hit.source, heading: hit.heading, score: hit.score, cited: false });
        }
      }
      return {
        type: "tool_result",
        tool_use_id: call.id,
        content: outcome.content,
        ...(outcome.isError ? { is_error: true } : {}),
      };
    });
    messages.push({ role: "user", content: results });
  }

  return finish(
    "max_iterations",
    "I could not finish answering within the allowed number of steps. Please try a more specific question.",
    false,
  );
}

function recordUsage(total: AgentUsage, response: Message, latencyMs: number): void {
  const call: TokenUsage = {
    inputTokens: response.usage.input_tokens,
    outputTokens: response.usage.output_tokens,
    cacheReadTokens: response.usage.cache_read_input_tokens ?? 0,
    cacheWriteTokens: response.usage.cache_creation_input_tokens ?? 0,
  };
  total.iterations += 1;
  total.model = response.model;
  total.inputTokens += call.inputTokens;
  total.outputTokens += call.outputTokens;
  total.cacheReadTokens += call.cacheReadTokens;
  total.cacheWriteTokens += call.cacheWriteTokens;
  total.latencyMs += latencyMs;

  // Price each call by the model that actually served it; once one call cannot
  // be priced, the total is unknown rather than an under-estimate.
  const cost = estimateCostUsd(response.model, call);
  total.costUsd = total.costUsd === null || cost === null ? null : total.costUsd + cost;
}

function stopMessage(stopReason: Message["stop_reason"]): string {
  switch (stopReason) {
    case "refusal":
      return "The model declined to answer this request.";
    case "max_tokens":
      return "The answer was cut off because it reached the output token limit.";
    default:
      return `The model stopped before finishing (${stopReason ?? "unknown reason"}).`;
  }
}
