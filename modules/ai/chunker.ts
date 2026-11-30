/**
 * Structure-aware text chunker for document ingestion (AI-17).
 *
 * The text is parsed into blocks (headings, paragraphs, fenced code, list
 * items, tables, quotes), then packed into chunks of about TARGET_TOKENS
 * approximate tokens:
 *  - a new heading section starts a new chunk (unless the current one is tiny),
 *  - blocks are never cut in the middle unless one block alone is too big; then
 *    code splits by lines and prose by lines, then sentences, then words,
 *  - consecutive chunks of the same section share OVERLAP_TOKENS of prose,
 *  - each chunk starts with "[Title › Heading › Subheading]" so the embedding
 *    knows where the passage sits, and carries the heading path in metadata.
 *
 * `chunkText(text, title)` keeps its original signature and return shape
 * (content, chunkIndex, tokenCount); `metadata` is an addition.
 */
import { estimateTokens } from "./tokens";

export type BlockType = "heading" | "paragraph" | "code" | "list" | "table" | "quote";

export interface ChunkMetadata {
  /** Heading path the chunk sits under, outermost first. */
  headings: string[];
  /** Kinds of blocks in the chunk, in order of first appearance. */
  blockTypes: BlockType[];
}

export interface TextChunk {
  content: string;
  chunkIndex: number;
  /** Approximate tokens of `content` (see modules/ai/tokens.ts). */
  tokenCount: number;
  metadata?: ChunkMetadata;
}

export const TARGET_TOKENS = 400;
export const MAX_TOKENS = 512;
export const OVERLAP_TOKENS = 60;
/** A section smaller than this is merged with the next one instead of becoming its own chunk. */
const MIN_SECTION_TOKENS = 80;
/** Chunks with less real text than this are dropped (unless they are the only one). */
const MIN_CHUNK_CHARS = 30;

interface Block {
  type: BlockType;
  text: string;
  level?: number;
}

const FENCE = /^\s{0,3}(`{3,}|~{3,})/;
const HEADING = /^\s{0,3}(#{1,6})\s+(.+?)\s*#*\s*$/;
const LIST_ITEM = /^\s*(?:[-*+•]|\d{1,3}[.)])\s+/;
const TABLE_ROW = /^\s*\|/;
const QUOTE_LINE = /^\s{0,3}>/;

/** Splits text into structural blocks. */
export function parseBlocks(text: string): Block[] {
  const lines = text.split("\n");
  const blocks: Block[] = [];
  let para: string[] = [];
  const flushPara = () => {
    if (para.length) blocks.push({ type: "paragraph", text: para.join("\n").trim() });
    para = [];
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const fence = line.match(FENCE);
    if (fence) {
      flushPara();
      const marker = fence[1];
      const code = [line];
      i++;
      while (i < lines.length) {
        code.push(lines[i]);
        if (lines[i].trim().startsWith(marker)) break;
        i++;
      }
      blocks.push({ type: "code", text: code.join("\n") });
      continue;
    }
    if (!line.trim()) {
      flushPara();
      continue;
    }
    const heading = line.match(HEADING);
    if (heading) {
      flushPara();
      blocks.push({ type: "heading", text: heading[2].trim(), level: heading[1].length });
      continue;
    }
    if (LIST_ITEM.test(line)) {
      flushPara();
      const item = [line];
      // Indented continuation lines belong to the item.
      while (i + 1 < lines.length && /^\s{2,}\S/.test(lines[i + 1]) && !LIST_ITEM.test(lines[i + 1])) item.push(lines[++i]);
      blocks.push({ type: "list", text: item.join("\n").trimEnd() });
      continue;
    }
    if (TABLE_ROW.test(line) || QUOTE_LINE.test(line)) {
      flushPara();
      const re = TABLE_ROW.test(line) ? TABLE_ROW : QUOTE_LINE;
      const group = [line];
      while (i + 1 < lines.length && re.test(lines[i + 1])) group.push(lines[++i]);
      blocks.push({ type: re === TABLE_ROW ? "table" : "quote", text: group.join("\n") });
      continue;
    }
    para.push(line);
  }
  flushPara();
  return blocks.filter((b) => b.text.trim());
}

interface Unit {
  text: string;
  tokens: number;
  type: BlockType;
  blockId: number;
  /** How units of the same block are joined. */
  joiner: string;
  sectionId: number;
  headings: string[];
}

const SENTENCE_BREAK = /(?<=[.!?…])\s+(?=["'“(\[]?[\p{Lu}\p{N}])/u;

/** Greedily packs pieces into strings of at most `max` tokens, joined by `joiner`. */
function pack(pieces: string[], max: number, joiner: string): string[] {
  const out: string[] = [];
  let cur: string[] = [];
  let used = 0;
  for (const p of pieces) {
    const t = estimateTokens(p);
    if (cur.length && used + t > max) {
      out.push(cur.join(joiner));
      cur = [];
      used = 0;
    }
    cur.push(p);
    used += t;
  }
  if (cur.length) out.push(cur.join(joiner));
  return out;
}

/** Splits one oversized block into pieces of at most TARGET_TOKENS. */
function splitBlock(block: Block): { pieces: string[]; joiner: string } {
  if (block.type === "code" || block.type === "table") {
    const lines = block.text.split("\n").flatMap((l) => (estimateTokens(l) > TARGET_TOKENS ? splitWords(l) : [l]));
    return { pieces: pack(lines, TARGET_TOKENS, "\n"), joiner: "\n" };
  }
  const lines = block.text.split("\n").filter((l) => l.trim());
  const units = lines.flatMap((line) => {
    if (estimateTokens(line) <= TARGET_TOKENS) return [line];
    return line.split(SENTENCE_BREAK).flatMap((s) => (estimateTokens(s) > TARGET_TOKENS ? splitWords(s) : [s]));
  });
  // Each piece is a line or sentence; keep them as separate units so overlap can reuse the last ones.
  const joiner = lines.length > 1 ? "\n" : " ";
  return { pieces: units, joiner };
}

function splitWords(text: string): string[] {
  return pack(text.split(/\s+/).filter(Boolean), TARGET_TOKENS, " ");
}

function toUnits(blocks: Block[]): Unit[] {
  const units: Unit[] = [];
  const stack: { level: number; text: string }[] = [];
  let sectionId = 0;
  blocks.forEach((block, blockId) => {
    if (block.type === "heading") {
      const level = block.level ?? 1;
      while (stack.length && stack[stack.length - 1].level >= level) stack.pop();
      stack.push({ level, text: block.text.slice(0, 120) });
      sectionId++;
      units.push({
        text: `${"#".repeat(level)} ${block.text}`,
        tokens: estimateTokens(block.text) + 1,
        type: "heading",
        blockId,
        joiner: "\n",
        sectionId,
        headings: stack.map((h) => h.text),
      });
      return;
    }
    const headings = stack.map((h) => h.text);
    const tokens = estimateTokens(block.text);
    if (tokens <= TARGET_TOKENS) {
      units.push({ text: block.text, tokens, type: block.type, blockId, joiner: "\n", sectionId, headings });
      return;
    }
    const { pieces, joiner } = splitBlock(block);
    for (const piece of pieces) {
      units.push({ text: piece, tokens: estimateTokens(piece), type: block.type, blockId, joiner, sectionId, headings });
    }
  });
  return units;
}

function joinUnits(units: Unit[]): string {
  let out = "";
  units.forEach((u, i) => {
    if (i > 0) out += units[i - 1].blockId === u.blockId ? u.joiner : "\n\n";
    out += u.text;
  });
  return out.trim();
}

/** The last whole sentences of `text` that fit in `maxTokens` ("" if even one is too long). */
function tailSentences(text: string, maxTokens: number): string {
  const sentences = text.split(SENTENCE_BREAK);
  const picked: string[] = [];
  let used = 0;
  for (let i = sentences.length - 1; i >= 0; i--) {
    const t = estimateTokens(sentences[i]);
    if (used + t > maxTokens) break;
    picked.unshift(sentences[i]);
    used += t;
  }
  return picked.join(" ").trim();
}

const PROSE: ReadonlySet<BlockType> = new Set(["paragraph", "list", "quote"]);

/** Groups units into chunks (arrays of units). */
function packUnits(units: Unit[]): Unit[][] {
  const chunks: Unit[][] = [];
  let cur: Unit[] = [];
  let used = 0;
  const flush = () => {
    if (cur.some((u) => u.type !== "heading")) chunks.push(cur);
    else if (cur.length && chunks.length === 0 && units.every((u) => u.type === "heading")) chunks.push(cur);
    cur = [];
    used = 0;
  };

  for (const unit of units) {
    const newSection = cur.length > 0 && unit.sectionId !== cur[cur.length - 1].sectionId;
    if (newSection && used >= MIN_SECTION_TOKENS) {
      flush();
    } else if (cur.length && used + unit.tokens > TARGET_TOKENS) {
      // Carry the last bit of prose into the next chunk when it continues the same section.
      const carry: Unit[] = [];
      let carried = 0;
      for (let i = cur.length - 1; i >= 0; i--) {
        const u = cur[i];
        if (!PROSE.has(u.type) || u.sectionId !== unit.sectionId || carried + u.tokens > OVERLAP_TOKENS) break;
        carry.unshift(u);
        carried += u.tokens;
      }
      // A carry that is the whole chunk would repeat it; skip it then.
      let useCarry = carry.length < cur.length ? carry : [];
      // The last paragraph is bigger than the overlap: carry its last sentences instead.
      const last = cur[cur.length - 1];
      if (useCarry.length === 0 && cur.length > 0 && PROSE.has(last.type) && last.sectionId === unit.sectionId) {
        const tail = tailSentences(last.text, OVERLAP_TOKENS);
        if (tail && tail !== last.text) useCarry = [{ ...last, text: tail, tokens: estimateTokens(tail) }];
      }
      flush();
      cur = [...useCarry];
      used = useCarry.reduce((s, u) => s + u.tokens, 0);
    }
    cur.push(unit);
    used += unit.tokens;
  }
  flush();
  return chunks;
}

/**
 * Split a document into chunks suitable for embedding. `docTitle`, when
 * given, is prefixed to every chunk together with its heading path.
 */
export function chunkText(text: string, docTitle?: string): TextChunk[] {
  const normalised = text.replace(/\r\n?/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
  if (!normalised) return [];

  const units = toUnits(parseBlocks(normalised));
  const groups = packUnits(units);
  const built = groups.map((group) => {
    const body = joinUnits(group);
    const first = group.find((u) => u.type !== "heading") ?? group[0];
    const headings = first.headings;
    const label = [docTitle?.trim(), ...headings].filter(Boolean).join(" › ");
    const content = label ? `[${label}]\n${body}` : body;
    const blockTypes = [...new Set(group.map((u) => u.type))];
    return { body, content, headings, blockTypes };
  });

  const kept = built.length > 1 ? built.filter((c) => c.body.replace(/\s+/g, "").length >= MIN_CHUNK_CHARS || c.blockTypes.includes("code")) : built;
  return kept.map((c, chunkIndex) => ({
    content: c.content,
    chunkIndex,
    tokenCount: estimateTokens(c.content),
    metadata: { headings: c.headings, blockTypes: c.blockTypes },
  }));
}
