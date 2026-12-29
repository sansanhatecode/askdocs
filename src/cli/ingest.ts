import path from "node:path";
import { config } from "../config.ts";
import { createPool, migrate } from "../db.ts";
import { LocalE5Embedder } from "../rag/embedder.ts";
import { ingestDirectory } from "../rag/ingest.ts";

// Usage: npm run ingest -- [directory]   (defaults to ./sample-docs)
const dir = path.resolve(process.argv[2] ?? "sample-docs");
const pool = createPool(config.DATABASE_URL);

try {
  await migrate(pool);
  const startedAt = performance.now();
  const results = await ingestDirectory(pool, new LocalE5Embedder(config.EMBEDDING_MODEL), dir);
  for (const r of results) {
    console.log(`${r.status.padEnd(9)} ${r.source}${r.chunks ? ` (${r.chunks} chunks)` : ""}`);
  }
  const chunks = results.reduce((sum, r) => sum + r.chunks, 0);
  const seconds = ((performance.now() - startedAt) / 1000).toFixed(1);
  console.log(`\n${results.length} files, ${chunks} chunks embedded in ${seconds}s`);
} finally {
  await pool.end();
}
