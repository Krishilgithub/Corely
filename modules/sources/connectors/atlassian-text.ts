/**
 * Atlassian rich text → plain text for indexing (CON-19).
 *
 * - ADF (Atlassian Document Format, JSON): Jira descriptions/comments and Confluence v2 bodies.
 *   https://developer.atlassian.com/cloud/jira/platform/apis/document/structure/
 * - Confluence storage format (XHTML with ac:/ri: macros): page, blog post and comment bodies.
 *   https://confluence.atlassian.com/doc/confluence-storage-format-790796544.html
 *
 * Headings become Markdown-style `#` lines so the chunker (modules/ai/chunker) keeps section titles,
 * lists become `- ` / `1. ` lines, tables become `a | b` rows, code blocks are fenced, and mentions,
 * emoji, dates, status lozenges and smart links keep their visible text. Media and unknown macros are
 * dropped (their text, if any, is kept).
 */

export interface AdfNode {
  type?: string;
  text?: string;
  attrs?: Record<string, unknown>;
  content?: AdfNode[];
  marks?: Array<{ type?: string; attrs?: Record<string, unknown> }>;
}

const str = (v: unknown) => (typeof v === "string" ? v : typeof v === "number" ? String(v) : "");

function inline(nodes: AdfNode[] | undefined): string {
  return (nodes ?? []).map(n => inlineNode(n)).join("");
}

function inlineNode(n: AdfNode): string {
  switch (n.type) {
    case "text": {
      const text = n.text ?? "";
      const link = n.marks?.find(m => m.type === "link")?.attrs?.href;
      const code = n.marks?.some(m => m.type === "code");
      const out = code ? `\`${text}\`` : text;
      return typeof link === "string" && link && link !== text ? `${out} (${link})` : out;
    }
    case "hardBreak":
      return "\n";
    case "mention":
      return str(n.attrs?.text) || (n.attrs?.id ? `@${str(n.attrs.id)}` : "@someone");
    case "emoji":
      return str(n.attrs?.text) || str(n.attrs?.shortName);
    case "date": {
      const ts = Number(n.attrs?.timestamp);
      return Number.isFinite(ts) ? new Date(ts).toISOString().slice(0, 10) : "";
    }
    case "status":
      return str(n.attrs?.text) ? `[${str(n.attrs?.text)}]` : "";
    case "inlineCard":
    case "blockCard":
    case "embedCard":
      return str(n.attrs?.url) || str((n.attrs?.data as { url?: unknown } | undefined)?.url);
    case "placeholder":
    case "media":
    case "mediaInline":
      return "";
    default:
      return n.text ?? inline(n.content);
  }
}

function blocks(nodes: AdfNode[] | undefined, depth: number): string[] {
  const out: string[] = [];
  for (const n of nodes ?? []) out.push(...block(n, depth));
  return out;
}

function prefixLines(lines: string[], first: string, rest: string): string[] {
  return lines.map((l, i) => (i === 0 ? first : rest) + l);
}

function block(n: AdfNode, depth: number): string[] {
  const indent = "  ".repeat(depth);
  switch (n.type) {
    case "doc":
      return blocks(n.content, depth);
    case "paragraph": {
      const t = inline(n.content).trim();
      return t ? [t] : [];
    }
    case "heading": {
      const level = Math.min(6, Math.max(1, Number(n.attrs?.level) || 1));
      const t = inline(n.content).trim();
      return t ? [`${"#".repeat(level)} ${t}`] : [];
    }
    case "bulletList":
    case "orderedList": {
      const ordered = n.type === "orderedList";
      const start = Number(n.attrs?.order) || 1;
      const out: string[] = [];
      (n.content ?? []).forEach((item, i) => {
        const inner = blocks(item.content, depth + 1).filter(Boolean);
        const marker = ordered ? `${start + i}. ` : "- ";
        if (inner.length === 0) return;
        out.push(...prefixLines(inner.map(l => l.replace(/^\s+/, "")), indent + marker, indent + "  "));
      });
      return out;
    }
    case "taskList":
      return (n.content ?? []).flatMap(item => {
        const t = inline(item.content).trim();
        return t ? [`${indent}[${item.attrs?.state === "DONE" ? "x" : " "}] ${t}`] : blocks(item.content, depth);
      });
    case "decisionList":
      return (n.content ?? []).flatMap(item => {
        const t = inline(item.content).trim();
        return t ? [`${indent}Decision: ${t}`] : [];
      });
    case "listItem":
    case "taskItem":
    case "decisionItem":
      return blocks(n.content, depth);
    case "blockquote":
      return blocks(n.content, depth).map(l => `> ${l}`);
    case "codeBlock": {
      const lang = str(n.attrs?.language);
      return ["```" + lang, (n.content ?? []).map(c => c.text ?? "").join(""), "```"];
    }
    case "rule":
      return ["---"];
    case "panel":
    case "layoutSection":
    case "layoutColumn":
    case "bodiedExtension":
      return blocks(n.content, depth);
    case "expand":
    case "nestedExpand": {
      const title = str(n.attrs?.title);
      return [...(title ? [title] : []), ...blocks(n.content, depth)];
    }
    case "table":
      return (n.content ?? []).map(row => (row.content ?? []).map(cell => blocks(cell.content, 0).join(" ").trim()).join(" | ")).filter(r => r.replace(/[|\s]/g, ""));
    case "mediaSingle":
    case "mediaGroup":
    case "media":
    case "extension":
    case "inlineExtension":
      return [];
    case "blockCard":
    case "embedCard": {
      const url = inlineNode(n);
      return url ? [url] : [];
    }
    default: {
      // Inline nodes at block level, or unknown block types: keep their text.
      if (n.content?.some(c => c.type === "paragraph" || c.type === "heading" || c.type?.endsWith("List"))) return blocks(n.content, depth);
      const t = inlineNode(n).trim();
      return t ? [t] : [];
    }
  }
}

/** Plain text of an ADF document (or a plain string, which Jira API v2 bodies can be). */
export function adfToText(doc: unknown): string {
  if (doc == null) return "";
  if (typeof doc === "string") return doc.trim();
  if (typeof doc !== "object") return "";
  const root = doc as AdfNode;
  // Top-level blocks are separated by a blank line; lines inside a block (lists, tables) are not.
  const parts = root.type === "doc" ? (root.content ?? []).map(n => block(n, 0).join("\n")) : [block(root, 0).join("\n")];
  return parts.filter(p => p.trim()).join("\n\n").replace(/\n{3,}/g, "\n\n").trim();
}

// ── Confluence storage format ────────────────────────────────────────────────

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", ndash: "–", mdash: "—", hellip: "…",
  lsquo: "‘", rsquo: "’", ldquo: "“", rdquo: "”", bull: "•", middot: "·", copy: "©", reg: "®", trade: "™",
  rarr: "→", larr: "←", times: "×", deg: "°", euro: "€", pound: "£", laquo: "«", raquo: "»",
  eacute: "é", egrave: "è", ecirc: "ê", aacute: "á", agrave: "à", acirc: "â", iacute: "í", oacute: "ó", uacute: "ú",
  auml: "ä", ouml: "ö", uuml: "ü", Auml: "Ä", Ouml: "Ö", Uuml: "Ü", szlig: "ß", ccedil: "ç", ntilde: "ñ",
};

export function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, code: string) => {
    if (code[0] === "#") {
      const n = code[1] === "x" || code[1] === "X" ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
      return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : m;
    }
    return NAMED_ENTITIES[code.toLowerCase()] ?? m;
  });
}

const attr = (tag: string, name: string) => {
  const m = new RegExp(`${name}\\s*=\\s*"([^"]*)"`, "i").exec(tag) ?? new RegExp(`${name}\\s*=\\s*'([^']*)'`, "i").exec(tag);
  return m ? decodeEntities(m[1]) : "";
};

/** Plain text of a Confluence storage-format (XHTML) body, with headings, lists and tables kept. */
export function storageToText(xhtml: string | null | undefined): string {
  if (!xhtml) return "";
  let s = xhtml;
  const keep: string[] = [];
  const stash = (text: string) => `\u0000${keep.push(text) - 1}\u0000`;

  // Code and other plain-text macro bodies: keep verbatim (fenced when it is a code macro).
  s = s.replace(/<ac:structured-macro\b([^>]*)>([\s\S]*?)<\/ac:structured-macro>/gi, (whole, attrs: string, inner: string) => {
    const name = attr(attrs, "ac:name").toLowerCase();
    const body = /<ac:plain-text-body>\s*<!\[CDATA\[([\s\S]*?)\]\]>\s*<\/ac:plain-text-body>/i.exec(inner)?.[1];
    if (body !== undefined) {
      const lang = /<ac:parameter\s+ac:name="language">([^<]*)<\/ac:parameter>/i.exec(inner)?.[1] ?? "";
      return name === "code" || name === "noformat" ? `\n${stash("```" + lang + "\n" + body + "\n```")}\n` : `\n${stash(body)}\n`;
    }
    // Macros with rich bodies (info, note, panel, expand…): keep the body, drop parameters.
    const rich = /<ac:rich-text-body>([\s\S]*?)<\/ac:rich-text-body>/i.exec(inner)?.[1];
    if (rich !== undefined) {
      const title = /<ac:parameter\s+ac:name="title">([^<]*)<\/ac:parameter>/i.exec(inner)?.[1];
      return `\n${title ? `${title}\n` : ""}${rich}\n`;
    }
    if (name === "status") {
      const title = /<ac:parameter\s+ac:name="title">([^<]*)<\/ac:parameter>/i.exec(inner)?.[1];
      return title ? `[${title}]` : "";
    }
    return "";
  });
  s = s.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, (_, text: string) => stash(text));

  // Links to pages/users/attachments: their visible text, else the target's title.
  s = s.replace(/<ac:link\b[^>]*>([\s\S]*?)<\/ac:link>/gi, (_, inner: string) => {
    const body = /<ac:(?:plain-text-)?link-body>([\s\S]*?)<\/ac:(?:plain-text-)?link-body>/i.exec(inner)?.[1];
    if (body) return body;
    const page = /<ri:(?:page|blog-post)\b([^>]*)\/?>/i.exec(inner)?.[1];
    if (page) return attr(page, "ri:content-title");
    const file = /<ri:attachment\b([^>]*)\/?>/i.exec(inner)?.[1];
    if (file) return attr(file, "ri:filename");
    return /<ri:user\b/i.test(inner) ? "@user" : "";
  });
  s = s.replace(/<ac:emoticon\b([^>]*)\/?>/gi, (_, a: string) => attr(a, "ac:emoji-fallback") || "");
  s = s.replace(/<time\b([^>]*)\/?>(?:<\/time>)?/gi, (_, a: string) => attr(a, "datetime"));
  s = s.replace(/<ac:(image|placeholder|parameter)\b[\s\S]*?<\/ac:\1>/gi, "");
  s = s.replace(/<ac:image\b[^>]*\/>/gi, "");
  s = s.replace(/<ac:task-status>\s*complete\s*<\/ac:task-status>/gi, "[x] ").replace(/<ac:task-status>[^<]*<\/ac:task-status>/gi, "[ ] ");
  s = s.replace(/<ac:task-id>[^<]*<\/ac:task-id>/gi, "");
  s = s.replace(/<ac:task\b[^>]*>/gi, "\n").replace(/<\/ac:task>/gi, "\n");

  // Block structure.
  s = s.replace(/<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1>/gi, (_, level: string, inner: string) => `\n\n${"#".repeat(Number(level))} ${inner.replace(/<[^>]+>/g, "").trim()}\n\n`);
  s = s.replace(/<pre\b[^>]*>([\s\S]*?)<\/pre>/gi, (_, inner: string) => `\n${stash("```\n" + decodeEntities(inner.replace(/<[^>]+>/g, "")) + "\n```")}\n`);
  s = s.replace(/<(ul|ol)\b[^>]*>/gi, "\n").replace(/<\/(ul|ol)>/gi, "\n");
  s = s.replace(/<li\b[^>]*>\s*(?:<p\b[^>]*>)?/gi, "\n- ").replace(/(?:<\/p>\s*)?<\/li>/gi, "\n");
  // Cells first (a row's cells join with " | "), then rows (one line each).
  s = s.replace(/<\/t[dh]>\s*<t[dh]\b[^>]*>(?:\s*<p\b[^>]*>)?/gi, " | ").replace(/<t[dh]\b[^>]*>/gi, "").replace(/<\/t[dh]>/gi, "");
  s = s.replace(/<tr\b[^>]*>/gi, "\n").replace(/<\/tr>/gi, "\n");
  s = s.replace(/<br\s*\/?>/gi, "\n").replace(/<hr\s*\/?>/gi, "\n---\n");
  s = s.replace(/<\/?(p|div|table|tbody|thead|blockquote|section|ac:layout|ac:layout-section|ac:layout-cell|ac:task-list|ac:rich-text-body)\b[^>]*>/gi, "\n");
  s = s.replace(/<[^>]+>/g, "");
  s = decodeEntities(s);

  return s
    .split("\n")
    .map(l => l.replace(/[ \t ]+/g, " ").trim())
    // An <li> that only wraps a nested list leaves an empty bullet behind.
    .map(l => (l === "-" ? "" : l))
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    // Consecutive list items and table rows on consecutive lines.
    .replace(/^(- .*|.* \| .*)\n\n(?=- |.* \| )/gm, "$1\n")
    .replace(/^(- .*|.* \| .*)\n\n(?=- |.* \| )/gm, "$1\n")
    // Verbatim blocks (code, CDATA) go back in last so their indentation survives.
    .replace(/\u0000(\d+)\u0000/g, (_, i: string) => keep[Number(i)] ?? "")
    .trim();
}

/** Escape plain text for a storage-format body (actions). Blank lines separate paragraphs. */
export function textToStorage(text: string): string {
  const esc = (t: string) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  return text
    .replace(/\r\n?/g, "\n")
    .split(/\n{2,}/)
    .map(p => p.trim())
    .filter(Boolean)
    .map(p => `<p>${esc(p).replace(/\n/g, "<br />")}</p>`)
    .join("");
}

/** Plain text → a minimal ADF document (actions: Jira descriptions and comments). */
export function textToAdf(text: string): AdfNode & { version: 1 } {
  const paragraphs = text
    .replace(/\r\n?/g, "\n")
    .split(/\n{2,}/)
    .map(p => p.trim())
    .filter(Boolean);
  return {
    type: "doc",
    version: 1,
    content: paragraphs.map(p => ({
      type: "paragraph",
      content: p.split("\n").flatMap((line, i) => (i === 0 ? [{ type: "text", text: line }] : [{ type: "hardBreak" }, { type: "text", text: line }])).filter(n => n.type !== "text" || n.text),
    })),
  };
}
