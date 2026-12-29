import type Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";
import type { Queryable } from "../db.ts";
import type { Embedder } from "../rag/embedder.ts";
import { listDocuments, readDocument, searchChunks, type SearchHit } from "../rag/retriever.ts";

/**
 * Tool definitions sent to Claude. `strict: true` makes the API guarantee that
 * tool inputs match the schema; the Zod schemas below validate them again on
 * our side, because model output is still untrusted input.
 */
export const toolDefinitions: Anthropic.Beta.BetaTool[] = [
  {
    name: "search_knowledge_base",
    description:
      "Semantic search over the knowledge base. Returns the passages most similar in meaning to the query, " +
      "each with its source file, section heading and a similarity score. Use it before answering any question " +
      "the documents might cover. Queries work best as a short topic description; they can be in any language.",
    strict: true,
    input_schema: {
      type: "object",
      properties: {
        query: { type: "string", description: "What to look for, e.g. 'number of annual leave days'." },
      },
      required: ["query"],
      additionalProperties: false,
    },
  },
  {
    name: "list_documents",
    description:
      "List every document in the knowledge base with its source file name and title. Use it when the user asks " +
      "what the knowledge base covers, or to find the right file name for read_document.",
    strict: true,
    input_schema: { type: "object", properties: {}, required: [], additionalProperties: false },
  },
  {
    name: "read_document",
    description:
      "Return the full text of one document. Use it when a few passages are not enough, for example to summarise " +
      "a whole policy. Long documents are cut off after about 12,000 characters.",
    strict: true,
    input_schema: {
      type: "object",
      properties: {
        source: { type: "string", description: "Source file name exactly as returned by the other tools." },
      },
      required: ["source"],
      additionalProperties: false,
    },
  },
];

const SearchInput = z.object({ query: z.string().trim().min(1).max(500) });
const ReadInput = z.object({ source: z.string().trim().min(1).max(300) });

const READ_DOCUMENT_MAX_CHARS = 12_000;

export interface ToolContext {
  db: Queryable;
  embedder: Embedder;
  topK: number;
}

export interface ToolOutcome {
  /** Text handed back to the model as the tool_result. */
  content: string;
  isError: boolean;
  /** Passages returned by a search, kept so the API can report sources to the caller. */
  hits: SearchHit[];
}

export type ToolRunner = (name: string, input: unknown) => Promise<ToolOutcome>;

const fail = (content: string): ToolOutcome => ({ content, isError: true, hits: [] });
const ok = (content: string, hits: SearchHit[] = []): ToolOutcome => ({ content, isError: false, hits });

/**
 * Build the function that runs a tool call. It never throws: a failure is
 * returned as an error result so the model can read it and recover (retry with
 * other input, or tell the user), instead of the whole request crashing.
 */
export function createToolRunner(ctx: ToolContext): ToolRunner {
  return async (name, input) => {
    try {
      switch (name) {
        case "search_knowledge_base": {
          const parsed = SearchInput.safeParse(input);
          if (!parsed.success) return fail(`Invalid input: ${z.prettifyError(parsed.error)}`);
          const hits = await searchChunks(ctx.db, ctx.embedder, parsed.data.query, ctx.topK);
          if (hits.length === 0) return ok("The knowledge base is empty: no documents have been ingested.");
          return ok(hits.map(formatHit).join("\n\n"), hits);
        }
        case "list_documents": {
          const docs = await listDocuments(ctx.db);
          if (docs.length === 0) return ok("The knowledge base is empty: no documents have been ingested.");
          return ok(docs.map((d) => `- ${d.source}: ${d.title} (${d.chunks} passages)`).join("\n"));
        }
        case "read_document": {
          const parsed = ReadInput.safeParse(input);
          if (!parsed.success) return fail(`Invalid input: ${z.prettifyError(parsed.error)}`);
          const doc = await readDocument(ctx.db, parsed.data.source);
          if (!doc) return fail(`No document with source "${parsed.data.source}". Call list_documents for valid names.`);
          const text = doc.sections.map((s) => (s.heading ? `## ${s.heading}\n${s.content}` : s.content)).join("\n\n");
          const body =
            text.length > READ_DOCUMENT_MAX_CHARS
              ? `${text.slice(0, READ_DOCUMENT_MAX_CHARS)}\n\n[Cut off: the document is longer than ${READ_DOCUMENT_MAX_CHARS} characters.]`
              : text;
          return ok(`<document source="${parsed.data.source}" title="${doc.title}">\n${body}\n</document>`);
        }
        default:
          return fail(`Unknown tool "${name}".`);
      }
    } catch (error) {
      console.error(JSON.stringify({ event: "tool_error", tool: name, message: errorMessage(error) }));
      return fail("The tool failed because of an internal error. Tell the user the knowledge base is unavailable.");
    }
  };
}

function formatHit(hit: SearchHit, rank: number): string {
  return (
    `<passage rank="${rank + 1}" source="${hit.source}" section="${hit.heading}" score="${hit.score.toFixed(3)}">\n` +
    `${hit.content}\n</passage>`
  );
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
