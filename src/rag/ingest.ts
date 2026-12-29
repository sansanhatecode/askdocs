import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import type pg from "pg";
import { toVectorLiteral } from "../db.ts";
import { chunkMarkdown, extractTitle } from "./chunker.ts";
import type { Embedder } from "./embedder.ts";

export type IngestStatus = "created" | "updated" | "unchanged" | "empty";

export interface IngestResult {
  source: string;
  status: IngestStatus;
  chunks: number;
}

/**
 * Index one document. Re-ingesting is idempotent: an unchanged file (same
 * sha256) is skipped without calling the embedding model, and a changed file
 * has its chunks replaced inside a transaction so readers never see a mix of
 * old and new chunks.
 */
export async function ingestDocument(
  pool: pg.Pool,
  embedder: Embedder,
  doc: { source: string; text: string },
): Promise<IngestResult> {
  const hash = createHash("sha256").update(doc.text).digest("hex");
  const existing = await pool.query<{ id: number; content_hash: string }>(
    "SELECT id, content_hash FROM documents WHERE source = $1",
    [doc.source],
  );
  const previous = existing.rows[0];
  if (previous?.content_hash === hash) {
    return { source: doc.source, status: "unchanged", chunks: 0 };
  }

  const chunks = chunkMarkdown(doc.text);
  if (chunks.length === 0) return { source: doc.source, status: "empty", chunks: 0 };

  const title = extractTitle(doc.text, path.basename(doc.source));
  // The heading path is embedded together with the text so that short passages keep their topic.
  const embeddings = await embedder.embedDocuments(
    chunks.map((c) => [title, c.heading, c.content].filter(Boolean).join("\n")),
  );

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const upserted = await client.query<{ id: number }>(
      `INSERT INTO documents (source, title, content_hash)
       VALUES ($1, $2, $3)
       ON CONFLICT (source) DO UPDATE
         SET title = EXCLUDED.title, content_hash = EXCLUDED.content_hash, updated_at = now()
       RETURNING id`,
      [doc.source, title, hash],
    );
    const documentId = upserted.rows[0]!.id;
    await client.query("DELETE FROM chunks WHERE document_id = $1", [documentId]);
    for (const chunk of chunks) {
      await client.query(
        `INSERT INTO chunks (document_id, chunk_index, heading, content, embedding)
         VALUES ($1, $2, $3, $4, $5::vector)`,
        [documentId, chunk.index, chunk.heading, chunk.content, toVectorLiteral(embeddings[chunk.index]!)],
      );
    }
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }

  return { source: doc.source, status: previous ? "updated" : "created", chunks: chunks.length };
}

const TEXT_EXTENSIONS = new Set([".md", ".markdown", ".txt"]);

/** Ingest every Markdown / text file under a directory; `source` is the path relative to it. */
export async function ingestDirectory(pool: pg.Pool, embedder: Embedder, dir: string): Promise<IngestResult[]> {
  const entries = await readdir(dir, { recursive: true, withFileTypes: true });
  const files = entries
    .filter((e) => e.isFile() && TEXT_EXTENSIONS.has(path.extname(e.name).toLowerCase()))
    .map((e) => path.join(e.parentPath, e.name))
    .sort();

  const results: IngestResult[] = [];
  for (const file of files) {
    const text = await readFile(file, "utf8");
    const source = path.relative(dir, file).split(path.sep).join("/");
    results.push(await ingestDocument(pool, embedder, { source, text }));
  }
  return results;
}
