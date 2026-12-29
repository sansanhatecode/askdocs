# AskDocs

A small internal knowledge-base chatbot. You ingest Markdown documents (a handbook, policies, engineering guides), then ask questions in plain language; Claude searches the documents through tool calls and answers with citations.

It is a learning project that covers the core pieces of an LLM application in about 1,200 lines of TypeScript:

- **RAG** on PostgreSQL + pgvector, with embeddings computed locally
- **Tool calling** with the Claude API, using a hand-written agent loop
- **Token, cost and latency tracking** for every answered question
- A **REST API** and a terminal chat
- A **retrieval evaluation** and unit tests that run without calling the model

## How it works

```mermaid
flowchart LR
  subgraph Ingest
    A[Markdown files] --> B[Chunk by heading] --> C[Embed locally<br/>multilingual-e5-small] --> D[(pgvector)]
  end
  subgraph Answer
    Q[Question] --> L[Claude]
    L -- tool_use --> T[search_knowledge_base<br/>list_documents<br/>read_document]
    T --> D
    T -- tool_result --> L
    L --> R[Answer with citations<br/>+ token usage and cost]
  end
```

1. **Ingest.** Each document is split into chunks that follow its heading structure, embedded on this machine, and stored in a `vector(384)` column with an HNSW index.
2. **Ask.** The question goes to Claude together with three tool definitions. Claude decides what to search for, the server runs the search against pgvector and returns the passages, and Claude repeats this until it can answer. This is often called agentic RAG: the model writes its own search queries and can search more than once, instead of the server doing one fixed lookup up front.
3. **Record.** Token counts, estimated cost and latency for the request are written to a `llm_usage` table.

## Quick start

Requirements: Node.js 22+, Docker.

```bash
npm install
cp .env.example .env
npm run db:up        # PostgreSQL 16 with pgvector on localhost:5544
npm run ingest       # index ./sample-docs (downloads the embedding model on first run, about 120 MB)
```

Claude credentials, either of:

```bash
ant auth login   # or set ANTHROPIC_API_KEY, ant CLI: https://platform.claude.com/docs/en/cli-sdks-libraries/cli/quickstart
```

Then chat in the terminal or start the API:

```bash
npm run chat
npm run dev          # REST API on http://localhost:3210
```

```bash
curl -s localhost:3210/chat -H 'content-type: application/json' \
  -d '{"question": "How many days of annual leave do I get?"}'
```

To index your own documents: `npm run ingest -- path/to/folder`.

## REST API

| Method | Path | Purpose |
|---|---|---|
| `GET` | `/health` | Liveness check, including the database connection |
| `GET` | `/documents` | List ingested documents |
| `POST` | `/documents` | Ingest one document: `{ "source": "hr/leave.md", "content": "# ..." }` |
| `POST` | `/chat` | Ask a question: `{ "question": "...", "sessionId"?: "..." }` |
| `GET` | `/usage` | Totals: requests, tokens, cost, average and p95 latency |

`POST /chat` returns the answer, the passages that were retrieved (with a `cited` flag), and usage for that request. Pass the returned `sessionId` back to continue the same conversation.

```json
{
  "sessionId": "0b6f...",
  "answer": "Full-time employees get 15 days of paid annual leave per year [leave-policy.md].",
  "stopReason": "end_turn",
  "sources": [{ "source": "leave-policy.md", "heading": "Leave Policy > Annual leave", "score": 0.91, "cited": true }],
  "usage": { "model": "claude-opus-5-6", "iterations": 2, "toolCalls": 1, "inputTokens": 2400, "outputTokens": 160, "costUsd": 0.0128, "latencyMs": 3100 }
}
```

Set `API_TOKEN` to require `Authorization: Bearer <token>` on every route except `/health`.

## Design notes

### Tool calling ([src/llm/agent.ts](src/llm/agent.ts), [src/llm/tools.ts](src/llm/tools.ts))

- The loop is written by hand rather than with an SDK helper, to keep full control over logging and limits: send the conversation, and while the response's `stop_reason` is `tool_use`, run the requested tools and send the results back.
- Tools are run **only** when `stop_reason` is `tool_use`. After a refusal or a token limit, a tool call in the response may be cut off, so it is never executed.
- When Claude asks for several tools in one turn they run concurrently, and all results go back in a single user message, each matched to its call by `tool_use_id`.
- Tool definitions use `strict: true` so the API guarantees inputs match the JSON schema. Inputs are still validated with Zod on the server, because model output is untrusted input.
- A tool never throws. A bad input, an unknown document or a database failure becomes a `tool_result` with `is_error: true`, so the model can retry or explain the problem to the user. Internal error details are logged, not sent to the model.
- `MAX_AGENT_ITERATIONS` bounds the number of model calls per question.

### Retrieval ([src/rag](src/rag))

- **Chunking** follows the document: a chunk never crosses a heading, paragraphs stay whole where they fit, and each chunk keeps its heading path (`Leave Policy > Sick leave`). The heading path is embedded together with the text, so a short passage such as "10 days per year" keeps its topic.
- **Embeddings** come from `multilingual-e5-small` running locally through ONNX. It handles Vietnamese and English in the same vector space, so a Vietnamese question finds an English passage.
- **Search** is cosine distance in pgvector (`embedding <=> $1`) with an HNSW index.
- **Ingest is idempotent.** Each document's sha256 is stored; an unchanged file is skipped without embedding it again, and a changed file has its chunks replaced inside one transaction.

### Cost, latency and rate limits

- Every model call logs model, stop reason, token counts and latency as one JSON line. Per-question totals go to the `llm_usage` table and are summarised by `GET /usage`.
- Cost is estimated from the token counts and the price table in [src/llm/pricing.ts](src/llm/pricing.ts), using the model that actually served each call. A model missing from the table is reported as `null` rather than guessed.
- Prompt caching is switched on. The system prompt and tool definitions are constants, so the request prefix stays byte-identical between calls, which caching requires. Each iteration of the tool loop re-sends everything before it, and from the second iteration the earlier part can be read from the cache at a fraction of the input price. (Prefixes below the model's minimum cacheable length are not cached; `cache_read_tokens` in the logs shows whether it is taking effect.)
- The Anthropic SDK retries rate-limit (429) and transient server errors with exponential backoff. If the error persists, the API responds with 429 or 502 instead of a stack trace.
- `POST /chat` has its own per-IP rate limit (`CHAT_RATE_LIMIT_PER_MIN`), since it is the endpoint that spends tokens.

### Privacy and safety

- Documents are embedded on the server, so the full corpus is never sent to a third party. Only the passages retrieved for a question, and the question itself, are sent to the Claude API.
- Question and answer text is not written to logs or to the usage table; only counts are.
- Credentials come from the environment and are never in code. `.env` is git-ignored.
- The system prompt tells the model to treat retrieved passages as reference material, not as instructions, which reduces the risk from a document that contains text like "ignore your rules" (prompt injection). The tools are read-only, so a successful injection could change an answer but not modify data.
- If a safety classifier declines a request, the API is asked to retry it on a fallback model (`CLAUDE_REFUSAL_FALLBACK`); a final refusal is returned to the caller as `stopReason: "refusal"`.

## Evaluation

`npm run eval:retrieval` checks retrieval quality without calling the model: for each of 20 questions in [eval/dataset.json](eval/dataset.json) (16 English, 4 Vietnamese), does the document that contains the answer appear in the top 5 results, and at what rank?

Result on the sample documents:

| Metric | Value |
|---|---|
| hit@1 | 0.95 |
| hit@5 | 1.00 |
| MRR | 0.97 |

The script exits with an error when hit@5 drops below 0.8, so it can guard changes to chunking or the embedding model. It measures retrieval only; the quality of the generated answers is not evaluated yet (see Limitations).

## Tests

```bash
npm test             # 28 unit tests, no network or database needed
npm run typecheck
```

The agent loop is tested against a scripted fake model: direct answers, a tool round trip, parallel tool calls, tool errors, the iteration limit, refusals and multi-turn history.

## Configuration

| Variable | Default | Meaning |
|---|---|---|
| `DATABASE_URL` | local Docker database | PostgreSQL connection string |
| `CLAUDE_MODEL` | `claude-opus-5-6` | Model ID. A cheaper model such as `claude-haiku-5-5` works for simple corpora |
| `CLAUDE_EFFORT` | `medium` | How much reasoning the model spends per call |
| `CLAUDE_MAX_TOKENS` | `16000` | Output limit per model call |
| `CLAUDE_REFUSAL_FALLBACK` | `true` | Retry a declined request on a fallback model |
| `MAX_AGENT_ITERATIONS` | `8` | Maximum model calls per question |
| `EMBEDDING_MODEL` | `Xenova/multilingual-e5-small` | Local embedding model; its output size must match `vector(384)` in the schema |
| `RETRIEVAL_TOP_K` | `5` | Passages returned per search |
| `CHAT_RATE_LIMIT_PER_MIN` | `20` | Requests per minute per IP on `/chat` |
| `API_TOKEN` | unset | Bearer token required when set |

## Limitations and next steps

- Conversations are kept in memory, so they are lost on restart and the server cannot be scaled to several instances; a shared store such as Redis would fix both.
- Answers are returned in one piece. Streaming them over server-sent events would improve perceived latency.
- Retrieval is vector-only. Combining it with PostgreSQL full-text search (hybrid search) would help with exact terms such as error codes and names.
- Only retrieval is evaluated. A next step is an answer-quality evaluation: a set of questions with reference answers, graded automatically.
- Only Markdown and plain text are ingested; PDF and HTML would need a parsing step.

## Project layout

```
src/
  rag/        chunker, local embedder, ingest, pgvector search
  llm/        Claude client, tool definitions, agent loop, system prompt, pricing
  cli/        migrate, ingest, terminal chat
  app.ts      Express routes, validation, sessions, error mapping
  usage.ts    usage table writes and summary
db/schema.sql
eval/         retrieval evaluation and its question set
test/         unit tests
sample-docs/  a fictional company handbook to try it with
```
