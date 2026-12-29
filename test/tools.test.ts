import { describe, expect, it } from "vitest";
import type { Queryable } from "../src/db.ts";
import { createToolRunner, toolDefinitions } from "../src/llm/tools.ts";
import type { Embedder } from "../src/rag/embedder.ts";

const embedder: Embedder = {
  embedDocuments: async (texts) => texts.map(() => [0, 1]),
  embedQuery: async () => [0, 1],
};

/** A fake database that returns the same rows for every query and records the SQL parameters. */
function fakeDb(rows: unknown[]) {
  const params: unknown[][] = [];
  const db = {
    query: async (_sql: string, values: unknown[] = []) => {
      params.push(values);
      return { rows };
    },
  } as unknown as Queryable;
  return { db, params };
}

describe("tool definitions", () => {
  it("are strict and closed, as the API requires for guaranteed-valid inputs", () => {
    for (const tool of toolDefinitions) {
      expect(tool.strict).toBe(true);
      expect(tool.input_schema.additionalProperties).toBe(false);
    }
    expect(toolDefinitions.map((t) => t.name)).toEqual(["search_knowledge_base", "list_documents", "read_document"]);
  });
});

describe("createToolRunner", () => {
  it("searches with the configured top-k and formats passages with their source", async () => {
    const { db, params } = fakeDb([
      { chunk_id: 7, source: "leave-policy.md", title: "Leave Policy", heading: "Annual leave", content: "15 days", score: 0.91 },
    ]);
    const run = createToolRunner({ db, embedder, topK: 3 });

    const result = await run("search_knowledge_base", { query: "annual leave" });

    expect(params[0]).toEqual(["[0,1]", 3]);
    expect(result.isError).toBe(false);
    expect(result.content).toContain('source="leave-policy.md"');
    expect(result.content).toContain("15 days");
    expect(result.hits).toHaveLength(1);
  });

  it("rejects input that does not match the schema without touching the database", async () => {
    const { db, params } = fakeDb([]);
    const run = createToolRunner({ db, embedder, topK: 3 });

    const result = await run("search_knowledge_base", { query: "" });

    expect(result.isError).toBe(true);
    expect(result.content).toMatch(/Invalid input/);
    expect(params).toHaveLength(0);
  });

  it("returns an error result for a tool that does not exist", async () => {
    const run = createToolRunner({ db: fakeDb([]).db, embedder, topK: 3 });
    const result = await run("delete_everything", {});
    expect(result).toMatchObject({ isError: true, content: 'Unknown tool "delete_everything".' });
  });

  it("tells the model when the requested document is missing", async () => {
    const run = createToolRunner({ db: fakeDb([]).db, embedder, topK: 3 });
    const result = await run("read_document", { source: "nope.md" });
    expect(result.isError).toBe(true);
    expect(result.content).toContain("list_documents");
  });

  it("turns a database failure into an error result that hides internal details", async () => {
    const db = {
      query: async () => {
        throw new Error("connection refused at 10.0.0.5:5432");
      },
    } as unknown as Queryable;
    const run = createToolRunner({ db, embedder, topK: 3 });

    const result = await run("list_documents", {});

    expect(result.isError).toBe(true);
    expect(result.content).not.toContain("10.0.0.5");
  });
});
