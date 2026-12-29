import Anthropic from "@anthropic-ai/sdk";
import type { LlmClient } from "./agent.ts";

/**
 * The real Claude client. Credentials are resolved by the SDK from the
 * environment (ANTHROPIC_API_KEY, or a profile created by `ant auth login`),
 * so no key ever appears in code. The SDK also retries rate-limit (429) and
 * transient server errors with backoff; `maxRetries` raises its default of 2.
 *
 * The client is created on first use so that commands which never call the
 * model (ingest, retrieval eval) work without credentials.
 */
export function createLlmClient(): LlmClient {
  let client: Anthropic | undefined;
  return {
    createMessage: (params) => {
      client ??= new Anthropic({ maxRetries: 3 });
      return client.beta.messages.create(params);
    },
  };
}
