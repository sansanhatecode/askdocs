import { describe, expect, it } from "vitest";
import { chunkMarkdown, extractTitle } from "../src/rag/chunker.ts";

describe("chunkMarkdown", () => {
  it("keeps the heading path with each chunk and never crosses a heading", () => {
    const chunks = chunkMarkdown(
      ["# Leave Policy", "Intro text.", "## Annual leave", "15 days.", "## Sick leave", "10 days."].join("\n\n"),
    );
    expect(chunks.map((c) => [c.heading, c.content])).toEqual([
      ["Leave Policy", "Intro text."],
      ["Leave Policy > Annual leave", "15 days."],
      ["Leave Policy > Sick leave", "10 days."],
    ]);
    expect(chunks.map((c) => c.index)).toEqual([0, 1, 2]);
  });

  it("drops a deeper heading from the path when a shallower one follows", () => {
    const chunks = chunkMarkdown("# A\n## B\n### C\ndeep\n## D\nshallow");
    expect(chunks.map((c) => c.heading)).toEqual(["A > B > C", "A > D"]);
  });

  it("splits a long section at paragraph boundaries and stays under the limit", () => {
    const paragraph = "x".repeat(400);
    const chunks = chunkMarkdown(`# T\n\n${[paragraph, paragraph, paragraph, paragraph].join("\n\n")}`, {
      maxChars: 900,
      overlapChars: 0,
    });
    expect(chunks).toHaveLength(2);
    for (const chunk of chunks) expect(chunk.content.length).toBeLessThanOrEqual(900);
  });

  it("repeats a short trailing paragraph at the start of the next chunk", () => {
    const chunks = chunkMarkdown(`${"a".repeat(500)}\n\nshort bridge\n\n${"b".repeat(500)}`, {
      maxChars: 600,
      overlapChars: 50,
    });
    expect(chunks).toHaveLength(2);
    expect(chunks[0]!.content.endsWith("short bridge")).toBe(true);
    expect(chunks[1]!.content.startsWith("short bridge")).toBe(true);
  });

  it("breaks a single oversized paragraph at sentence ends", () => {
    const sentence = "This sentence is exactly forty characters.";
    const chunks = chunkMarkdown(Array(10).fill(sentence).join(" "), { maxChars: 100, overlapChars: 0 });
    expect(chunks.length).toBeGreaterThan(1);
    for (const chunk of chunks) {
      expect(chunk.content.length).toBeLessThanOrEqual(100);
      expect(chunk.content.endsWith(".")).toBe(true);
    }
  });

  it("does not treat '#' inside a code fence as a heading", () => {
    const chunks = chunkMarkdown("# Guide\n\n```bash\n# install\nnpm ci\n```");
    expect(chunks).toHaveLength(1);
    expect(chunks[0]!.heading).toBe("Guide");
    expect(chunks[0]!.content).toContain("# install");
  });

  it("returns nothing for empty or whitespace-only input", () => {
    expect(chunkMarkdown("")).toEqual([]);
    expect(chunkMarkdown("\n\n  \n")).toEqual([]);
  });
});

describe("extractTitle", () => {
  it("uses the first level-1 heading", () => {
    expect(extractTitle("## Not this\n# Real Title\n# Later", "file.md")).toBe("Real Title");
  });

  it("falls back when there is no level-1 heading", () => {
    expect(extractTitle("plain text", "notes.txt")).toBe("notes.txt");
  });
});
