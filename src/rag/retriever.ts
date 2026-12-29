import { toVectorLiteral, type Queryable } from "../db.ts";
import type { Embedder } from "./embedder.ts";

export interface SearchHit {
  chunkId: number;
  source: string;
  title: string;
  heading: string;
  content: string;
  /** Cosine similarity in [-1, 1]; higher is closer. */
  score: number;
}

export interface DocumentSummary {
  source: string;
  title: string;
  chunks: number;
  updatedAt: string;
}

/** Semantic search: embed the query, then nearest neighbours by cosine distance in pgvector. */
export async function searchChunks(
  db: Queryable,
  embedder: Embedder,
  query: string,
  topK: number,
): Promise<SearchHit[]> {
  const vector = toVectorLiteral(await embedder.embedQuery(query));
  const result = await db.query<{
    chunk_id: number;
    source: string;
    title: string;
    heading: string;
    content: string;
    score: number;
  }>(
    `SELECT c.id AS chunk_id, d.source, d.title, c.heading, c.content,
            (1 - (c.embedding <=> $1::vector))::float8 AS score
     FROM chunks c
     JOIN documents d ON d.id = c.document_id
     ORDER BY c.embedding <=> $1::vector
     LIMIT $2`,
    [vector, topK],
  );
  return result.rows.map((r) => ({
    chunkId: r.chunk_id,
    source: r.source,
    title: r.title,
    heading: r.heading,
    content: r.content,
    score: r.score,
  }));
}

export async function listDocuments(db: Queryable): Promise<DocumentSummary[]> {
  const result = await db.query<{ source: string; title: string; chunks: string; updated_at: Date }>(
    `SELECT d.source, d.title, count(c.id) AS chunks, d.updated_at
     FROM documents d
     LEFT JOIN chunks c ON c.document_id = d.id
     GROUP BY d.id
     ORDER BY d.source`,
  );
  return result.rows.map((r) => ({
    source: r.source,
    title: r.title,
    chunks: Number(r.chunks),
    updatedAt: r.updated_at.toISOString(),
  }));
}

/** The full text of one document, rebuilt from its chunks in order. Null when it does not exist. */
export async function readDocument(
  db: Queryable,
  source: string,
): Promise<{ title: string; sections: { heading: string; content: string }[] } | null> {
  const result = await db.query<{ title: string; heading: string; content: string }>(
    `SELECT d.title, c.heading, c.content
     FROM documents d
     JOIN chunks c ON c.document_id = d.id
     WHERE d.source = $1
     ORDER BY c.chunk_index`,
    [source],
  );
  if (result.rows.length === 0) return null;
  return {
    title: result.rows[0]!.title,
    sections: result.rows.map((r) => ({ heading: r.heading, content: r.content })),
  };
}
