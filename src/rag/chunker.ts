export interface Chunk {
  index: number;
  /** Heading path of the section the chunk came from, e.g. "Leave Policy > Sick leave". */
  heading: string;
  content: string;
}

export interface ChunkOptions {
  /** Upper bound on chunk size. ~1200 characters is roughly 300 tokens. */
  maxChars?: number;
  /** A trailing paragraph this short is repeated at the start of the next chunk for context. */
  overlapChars?: number;
}

interface Section {
  heading: string;
  lines: string[];
}

const HEADING = /^(#{1,6})\s+(.+?)\s*#*$/;
const FENCE = /^(```|~~~)/;

/**
 * Split a Markdown (or plain text) document into retrieval chunks.
 *
 * Chunks follow the document's own structure: a chunk never crosses a heading,
 * and paragraphs are kept whole where they fit. Each chunk keeps its heading
 * path so that a passage like "10 days per year" still says what it is about.
 */
export function chunkMarkdown(text: string, options: ChunkOptions = {}): Chunk[] {
  const maxChars = options.maxChars ?? 1200;
  const overlapChars = options.overlapChars ?? 200;

  const chunks: Chunk[] = [];
  for (const section of splitIntoSections(text)) {
    const paragraphs = section.lines
      .join("\n")
      .split(/\n\s*\n/)
      .map((p) => p.trim())
      .filter((p) => p.length > 0)
      .flatMap((p) => splitLongParagraph(p, maxChars));

    let current: string[] = [];
    let size = 0;
    const flush = () => {
      if (current.length === 0) return;
      chunks.push({ index: chunks.length, heading: section.heading, content: current.join("\n\n") });
    };

    for (const paragraph of paragraphs) {
      if (current.length > 0 && size + paragraph.length + 2 > maxChars) {
        flush();
        const last = current[current.length - 1]!;
        const carry = last.length <= overlapChars && last.length + paragraph.length + 2 <= maxChars;
        current = carry ? [last] : [];
        size = carry ? last.length : 0;
      }
      current.push(paragraph);
      size += paragraph.length + 2;
    }
    flush();
  }
  return chunks;
}

/** The first level-1 heading, or the fallback when the document has none. */
export function extractTitle(text: string, fallback: string): string {
  for (const line of text.split(/\r?\n/)) {
    const match = HEADING.exec(line);
    if (match && match[1] === "#") return match[2]!;
  }
  return fallback;
}

function splitIntoSections(text: string): Section[] {
  const sections: Section[] = [];
  const path: string[] = []; // path[level - 1] = heading text at that level
  let current: Section = { heading: "", lines: [] };
  let inFence = false;

  for (const line of text.replace(/\r\n/g, "\n").split("\n")) {
    if (FENCE.test(line.trim())) inFence = !inFence;
    const match = inFence ? null : HEADING.exec(line);
    if (!match) {
      current.lines.push(line);
      continue;
    }
    sections.push(current);
    const level = match[1]!.length;
    path.length = level - 1;
    path[level - 1] = match[2]!;
    current = { heading: path.filter(Boolean).join(" > "), lines: [] };
  }
  sections.push(current);
  return sections.filter((s) => s.lines.some((l) => l.trim().length > 0));
}

/** Break a paragraph that exceeds the limit at sentence ends, then by length as a last resort. */
function splitLongParagraph(paragraph: string, maxChars: number): string[] {
  if (paragraph.length <= maxChars) return [paragraph];

  const pieces: string[] = [];
  let current = "";
  for (const sentence of paragraph.split(/(?<=[.!?])\s+/)) {
    if (current && current.length + sentence.length + 1 > maxChars) {
      pieces.push(current);
      current = "";
    }
    if (sentence.length > maxChars) {
      for (let i = 0; i < sentence.length; i += maxChars) pieces.push(sentence.slice(i, i + maxChars));
      continue;
    }
    current = current ? `${current} ${sentence}` : sentence;
  }
  if (current) pieces.push(current);
  return pieces;
}
