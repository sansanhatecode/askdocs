import { z } from "zod";

// Load .env when present; in production the variables come from the real environment.
try {
  process.loadEnvFile();
} catch {
  // no .env file
}

const schema = z.object({
  DATABASE_URL: z.string().default("postgres://askdocs:askdocs@localhost:5544/askdocs"),
  PORT: z.coerce.number().int().positive().default(3210),

  CLAUDE_MODEL: z.string().default("claude-opus-5-6"),
  CLAUDE_EFFORT: z.enum(["low", "medium", "high", "xhigh", "max"]).default("medium"),
  CLAUDE_MAX_TOKENS: z.coerce.number().int().positive().default(16000),
  CLAUDE_REFUSAL_FALLBACK: z
    .enum(["true", "false"])
    .default("true")
    .transform((v) => v === "true"),
  MAX_AGENT_ITERATIONS: z.coerce.number().int().positive().default(8),

  EMBEDDING_MODEL: z.string().default("Xenova/multilingual-e5-small"),
  RETRIEVAL_TOP_K: z.coerce.number().int().min(1).max(20).default(5),

  CHAT_RATE_LIMIT_PER_MIN: z.coerce.number().int().positive().default(20),
});

export type Config = z.infer<typeof schema>;
export const config: Config = schema.parse(process.env);
