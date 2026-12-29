import type { Config } from "./config.ts";
import type { AgentOptions } from "./llm/agent.ts";

export function agentOptionsFromConfig(config: Config): AgentOptions {
  return {
    model: config.CLAUDE_MODEL,
    effort: config.CLAUDE_EFFORT,
    maxTokens: config.CLAUDE_MAX_TOKENS,
    maxIterations: config.MAX_AGENT_ITERATIONS,
    refusalFallback: config.CLAUDE_REFUSAL_FALLBACK,
  };
}
