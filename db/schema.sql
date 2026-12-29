-- Idempotent schema: safe to run on every start.
CREATE EXTENSION IF NOT EXISTS vector;

CREATE TABLE IF NOT EXISTS documents (
  id            serial PRIMARY KEY,
  source        text NOT NULL UNIQUE,      -- file path or caller-supplied name
  title         text NOT NULL,
  content_hash  text NOT NULL,             -- sha256 of the raw text, used to skip unchanged files
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS chunks (
  id           serial PRIMARY KEY,
  document_id  integer NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  chunk_index  integer NOT NULL,
  heading      text NOT NULL,              -- heading path, e.g. "Leave Policy > Sick leave"
  content      text NOT NULL,
  embedding    vector(384) NOT NULL,       -- multilingual-e5-small output size
  UNIQUE (document_id, chunk_index)
);

-- Approximate nearest-neighbour index for cosine distance (the <=> operator).
CREATE INDEX IF NOT EXISTS chunks_embedding_hnsw
  ON chunks USING hnsw (embedding vector_cosine_ops);

-- One row per answered question: token counts, cost and latency only.
-- Question and answer text are deliberately not stored.
CREATE TABLE IF NOT EXISTS llm_usage (
  id                  bigserial PRIMARY KEY,
  created_at          timestamptz NOT NULL DEFAULT now(),
  model               text NOT NULL,
  stop_reason         text NOT NULL,
  iterations          integer NOT NULL,
  tool_calls          integer NOT NULL,
  input_tokens        integer NOT NULL,
  output_tokens       integer NOT NULL,
  cache_read_tokens   integer NOT NULL,
  cache_write_tokens  integer NOT NULL,
  cost_usd            numeric(12, 6),      -- null when the model has no entry in the price table
  latency_ms          integer NOT NULL
);
