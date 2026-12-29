import { createInterface } from "node:readline/promises";
import { config } from "../config.ts";
import { createPool } from "../db.ts";
import { runAgent } from "../llm/agent.ts";
import { createLlmClient } from "../llm/client.ts";
import { createToolRunner } from "../llm/tools.ts";
import { LocalE5Embedder } from "../rag/embedder.ts";
import { agentOptionsFromConfig } from "../runtime.ts";
import { recordUsage } from "../usage.ts";

// Interactive chat in the terminal: npm run chat
const pool = createPool(config.DATABASE_URL);
const deps = {
  llm: createLlmClient(),
  runTool: createToolRunner({
    db: pool,
    embedder: new LocalE5Embedder(config.EMBEDDING_MODEL),
    topK: config.RETRIEVAL_TOP_K,
  }),
  options: agentOptionsFromConfig(config),
};

const rl = createInterface({ input: process.stdin, output: process.stdout });
let history: Parameters<typeof runAgent>[1] = [];
console.log(`AskDocs (${config.CLAUDE_MODEL}). Ask about the ingested documents; an empty line exits.\n`);

try {
  while (true) {
    const question = (await rl.question("you> ")).trim();
    if (!question) break;

    const result = await runAgent(deps, history, question);
    history = result.messages;
    await recordUsage(pool, result);

    console.log(`\n${result.answer}\n`);
    const cited = result.sources.filter((s) => s.cited);
    if (cited.length > 0) {
      console.log("sources:");
      for (const s of cited) console.log(`  ${s.source} > ${s.heading} (${s.score.toFixed(2)})`);
    }
    const u = result.usage;
    const cost = u.costUsd === null ? "n/a" : `$${u.costUsd.toFixed(4)}`;
    console.log(
      `[${u.iterations} model calls, ${u.toolCalls} tool calls, ${u.inputTokens} in / ${u.outputTokens} out tokens, ${cost}, ${u.latencyMs} ms]\n`,
    );
  }
} finally {
  rl.close();
  await pool.end();
}
