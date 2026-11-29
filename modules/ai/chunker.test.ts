import { describe, expect, it } from "vitest";
import { chunkText, parseBlocks, MAX_TOKENS, TARGET_TOKENS } from "./chunker";
import { estimateTokens, truncateToTokens } from "./tokens";

const para = (topic: string, sentences: number) =>
  Array.from({ length: sentences }, (_, i) => `The ${topic} team reviewed item ${i + 1} and agreed on the next step for the quarter.`).join(" ");

describe("estimateTokens", () => {
  it("approximates BPE counts", () => {
    expect(estimateTokens("")).toBe(0);
    expect(estimateTokens("hello world")).toBe(4); // "hello" 2 + "world" 2
    expect(estimateTokens("a, b.")).toBe(4);
    const prose = "The quick brown fox jumps over the lazy dog. ".repeat(20);
    // ~10 real tokens per sentence; the estimate stays in the same range.
    expect(estimateTokens(prose)).toBeGreaterThan(150);
    expect(estimateTokens(prose)).toBeLessThan(320);
  });

  it("truncates at a word boundary", () => {
    const t = truncateToTokens("one two three four five six seven", 4);
    expect(t.endsWith("…")).toBe(true);
    expect(estimateTokens(t.replace("…", ""))).toBeLessThanOrEqual(4);
  });
});

describe("parseBlocks", () => {
  it("recognises headings, paragraphs, lists, code, tables and quotes", () => {
    const blocks = parseBlocks(
      ["# Title", "", "Intro line one", "line two", "", "- item a", "  continued", "- item b", "", "```ts", "const x = 1;", "", "const y = 2;", "```", "| a | b |", "| 1 | 2 |", "> quoted"].join("\n")
    );
    expect(blocks.map((b) => b.type)).toEqual(["heading", "paragraph", "list", "list", "code", "table", "quote"]);
    expect(blocks[2].text).toBe("- item a\n  continued");
    expect(blocks[4].text).toContain("const x = 1;\n\nconst y = 2;"); // blank line inside code kept
  });
});

describe("chunkText", () => {
  it("keeps the original contract: content, chunkIndex, tokenCount", () => {
    const chunks = chunkText(para("platform", 5), "Doc");
    expect(chunks).toHaveLength(1);
    expect(chunks[0]).toMatchObject({ chunkIndex: 0 });
    expect(chunks[0].content.startsWith("[Doc]\n")).toBe(true);
    expect(chunks[0].tokenCount).toBe(estimateTokens(chunks[0].content));
  });

  it("returns nothing for empty text and one chunk for a short note", () => {
    expect(chunkText("   \n\n ")).toEqual([]);
    expect(chunkText("Meeting moved to 3pm.")).toHaveLength(1);
  });

  it("starts a new chunk at each sizeable heading section and records the heading path", () => {
    const text = `# Handbook\n\n## Security\n\n${para("security", 8)}\n\n## Billing\n\n${para("billing", 8)}\n\n### Refunds\n\n${para("refund", 8)}`;
    const chunks = chunkText(text, "Company");
    expect(chunks.map((c) => c.metadata?.headings)).toEqual([
      ["Handbook", "Security"],
      ["Handbook", "Billing"],
      ["Handbook", "Billing", "Refunds"],
    ]);
    expect(chunks[1].content.startsWith("[Company › Handbook › Billing]\n## Billing\n")).toBe(true);
    expect(chunks[2].content).toContain("refund");
    expect(chunks[2].content).not.toContain("billing team");
  });

  it("merges tiny sections instead of making tiny chunks", () => {
    const text = "## A\n\nShort note about A.\n\n## B\n\nShort note about B.\n\n## C\n\nShort note about C.";
    const chunks = chunkText(text);
    expect(chunks).toHaveLength(1);
    expect(chunks[0].content).toContain("## B");
  });

  it("splits long sections near the target size with overlapping prose", () => {
    const paragraphs = Array.from({ length: 12 }, (_, i) => `Paragraph ${i}: ${para(`p${i}`, 4)}`).join("\n\n");
    const chunks = chunkText(`## Notes\n\n${paragraphs}`, "Doc");
    expect(chunks.length).toBeGreaterThan(1);
    for (const c of chunks) expect(c.tokenCount).toBeLessThanOrEqual(MAX_TOKENS + 30);
    // The last sentence of one chunk opens the next (overlap).
    const lastSentence = chunks[0].content.split(/(?<=\.)\s+/).pop()!;
    expect(chunks[1].content.split("\n")[1]).toContain(lastSentence);
    expect(chunks.every((c) => c.metadata?.headings[0] === "Notes")).toBe(true);
  });

  it("never splits inside a small code block and splits a huge one by lines", () => {
    const small = "Intro paragraph that explains the snippet below in enough words to matter.\n\n```js\nfunction a() {\n  return 1;\n}\n```";
    const chunks = chunkText(small);
    expect(chunks).toHaveLength(1);
    expect(chunks[0].content).toContain("function a() {\n  return 1;\n}");
    expect(chunks[0].metadata?.blockTypes).toEqual(["paragraph", "code"]);

    const huge = "```\n" + Array.from({ length: 400 }, (_, i) => `const value${i} = compute(${i});`).join("\n") + "\n```";
    const parts = chunkText(huge);
    expect(parts.length).toBeGreaterThan(1);
    for (const p of parts) {
      expect(p.tokenCount).toBeLessThanOrEqual(MAX_TOKENS);
      // Lines are never cut in half.
      for (const line of p.content.split("\n")) {
        if (line.startsWith("const")) expect(line).toMatch(/;$/);
      }
    }
  });

  it("keeps list items whole", () => {
    const items = Array.from({ length: 60 }, (_, i) => `- Action item ${i}: follow up with the vendor about contract ${i}.`).join("\n");
    const chunks = chunkText(`## Actions\n\n${items}`);
    expect(chunks.length).toBeGreaterThan(1);
    for (const c of chunks) {
      for (const line of c.content.split("\n").filter((l) => l.startsWith("- "))) expect(line).toMatch(/\.$/);
    }
  });

  it("splits one giant paragraph by sentences, and unbroken text by words", () => {
    const giant = para("ops", 80);
    const chunks = chunkText(giant);
    expect(chunks.length).toBeGreaterThan(1);
    for (const c of chunks) expect(c.tokenCount).toBeLessThanOrEqual(TARGET_TOKENS + 80);

    const words = Array.from({ length: 3000 }, (_, i) => `w${i}`).join(" ");
    for (const c of chunkText(words)) expect(c.tokenCount).toBeLessThanOrEqual(MAX_TOKENS);
  });

  it("handles Windows line endings", () => {
    const chunks = chunkText("# T\r\n\r\nBody text that is long enough to keep.\r\n");
    expect(chunks[0].content).not.toContain("\r");
    expect(chunks[0].metadata?.headings).toEqual(["T"]);
  });
});
