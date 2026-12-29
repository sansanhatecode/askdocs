import { createApp } from "./app.ts";
import { config } from "./config.ts";
import { createPool, migrate } from "./db.ts";
import { agentOptionsFromConfig } from "./runtime.ts";
import { createLlmClient } from "./llm/client.ts";
import { LocalE5Embedder } from "./rag/embedder.ts";

const pool = createPool(config.DATABASE_URL);
await migrate(pool);

const app = createApp({
  pool,
  embedder: new LocalE5Embedder(config.EMBEDDING_MODEL),
  llm: createLlmClient(),
  agentOptions: agentOptionsFromConfig(config),
  topK: config.RETRIEVAL_TOP_K,
  chatRateLimitPerMin: config.CHAT_RATE_LIMIT_PER_MIN,
  apiToken: process.env.API_TOKEN || undefined,
});

const server = app.listen(config.PORT, () => {
  console.log(JSON.stringify({ event: "listening", port: config.PORT, model: config.CLAUDE_MODEL }));
});

// Finish in-flight requests, then release database connections.
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => {
    server.close(() => void pool.end().then(() => process.exit(0)));
  });
}
