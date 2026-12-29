import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { config } from "../src/config.ts";
import { createPool } from "../src/db.ts";
import { LocalE5Embedder } from "../src/rag/embedder.ts";
import { searchChunks } from "../src/rag/retriever.ts";

/**
 * Retrieval evaluation: for each question, is the document that contains the
 * answer among the top-k search results, and how high does it rank?
 *
 * It needs no LLM call, so it is free and fast enough to run after every
 * change to chunking or the embedding model. Run `npm run ingest` first.
 */
interface Case {
  question: string;
  expectedSource: string;
}

const MIN_HIT_RATE = 0.8;
const k = config.RETRIEVAL_TOP_K;

const cases: Case[] = JSON.parse(
  await readFile(fileURLToPath(new URL("./dataset.json", import.meta.url)), "utf8"),
);
const pool = createPool(config.DATABASE_URL);
const embedder = new LocalE5Embedder(config.EMBEDDING_MODEL);

let hitsAt1 = 0;
let hitsAtK = 0;
let reciprocalRankSum = 0;

try {
  for (const c of cases) {
    const hits = await searchChunks(pool, embedder, c.question, k);
    const rank = hits.findIndex((h) => h.source === c.expectedSource) + 1; // 0 = not found
    if (rank === 1) hitsAt1 += 1;
    if (rank > 0) {
      hitsAtK += 1;
      reciprocalRankSum += 1 / rank;
    }
    const mark = rank === 0 ? "MISS" : `#${rank}`;
    console.log(`${mark.padEnd(5)} ${c.question}${rank === 1 ? "" : `  (expected ${c.expectedSource}, top was ${hits[0]?.source ?? "nothing"})`}`);
  }
} finally {
  await pool.end();
}

const n = cases.length;
const hitRate = hitsAtK / n;
console.log(`\n${n} questions, top-k = ${k}`);
console.log(`hit@1  ${(hitsAt1 / n).toFixed(2)}`);
console.log(`hit@${k}  ${hitRate.toFixed(2)}`);
console.log(`MRR    ${(reciprocalRankSum / n).toFixed(2)}`);

if (hitRate < MIN_HIT_RATE) {
  console.error(`\nFAIL: hit@${k} is below ${MIN_HIT_RATE}`);
  process.exitCode = 1;
}
