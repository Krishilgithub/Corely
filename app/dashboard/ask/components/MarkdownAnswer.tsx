"use client";

import { createContext, memo, useContext, type ReactNode } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
// GitHub-style Markdown: tables, strikethrough, task lists and plain URLs.
import remarkGfm from "remark-gfm";
import { Citation, safeHttpUrl, type SourceInfo } from "./citations";
import { answerUrlTransform, CITE_PREFIX } from "./markdown-safety";

/**
 * Turns the model's [1], [2] and [1, 3] markers into internal links that the
 * renderer below swaps for citation chips. Markdown links like [1](...) are left alone.
 * Chips are joined to the preceding word with no-break spaces, and punctuation that
 * follows a run of markers moves in front of it ("hours [1]." becomes "hours. [1]"), so a
 * chip never starts a line and a full stop never wraps onto a line of its own.
 */
export function linkCitations(text: string): string {
  const MARKERS = /([ \t]*)((?:\[\d+(?:\s*,\s*\d+)*\](?![(:])[ \t]*)+)([.,;!?](?!\w))?/g;
  return text.replace(MARKERS, (_m, lead: string, run: string, punct: string | undefined, offset: number) => {
    const nums = Array.from(run.matchAll(/\[(\d+(?:\s*,\s*\d+)*)\]/g)).flatMap((m) => m[1].split(/\s*,\s*/));
    const chips = nums.map((n) => `[${n}](${CITE_PREFIX}${n})`).join("\u00a0");
    // At the start of a line or right after a list marker there is no word to attach to,
    // and the original whitespace has to stay so the list still parses.
    const lineSoFar = text.slice(text.lastIndexOf("\n", offset - 1) + 1, offset);
    if (/^\s*(?:[-*+]|\d+[.)])?$/.test(lineSoFar)) return `${lead}${chips}${punct ?? ""}${/[ \t]$/.test(run) ? " " : ""}`;
    return `${punct ?? ""}\u00a0${chips}${!punct && /[ \t]$/.test(run) ? " " : ""}`;
  });
}

type HastNode = { type: string; tagName?: string; value?: string; properties?: Record<string, unknown>; children?: HastNode[] };

const isCiteLink = (n: HastNode) =>
  n.type === "element" && n.tagName === "a" && String(n.properties?.href ?? "").startsWith(CITE_PREFIX);

/**
 * Chips are buttons, and browsers will break a line before a button even after a
 * no-break space. This step wraps the last word, its punctuation and the chips that
 * follow in one `.ac-cite-run` span (white-space: nowrap), so they always wrap together.
 */
function groupCitationRuns(node: HastNode) {
  const kids = node.children;
  if (!kids) return;
  kids.forEach(groupCitationRuns);
  const out: HastNode[] = [];
  for (let i = 0; i < kids.length; i++) {
    if (!isCiteLink(kids[i])) {
      out.push(kids[i]);
      continue;
    }
    const run: HastNode[] = [kids[i]];
    let j = i + 1;
    while (j < kids.length) {
      const n = kids[j];
      const glue = n.type === "text" && /^\u00a0*$/.test(n.value ?? "") && j + 1 < kids.length && isCiteLink(kids[j + 1]);
      if (!isCiteLink(n) && !glue) break;
      run.push(n);
      j++;
    }
    const prev = out[out.length - 1];
    if (prev?.type === "text" && prev.value) {
      const tail = /[^ \t\n]*$/.exec(prev.value)?.[0] ?? "";
      if (tail) {
        prev.value = prev.value.slice(0, -tail.length);
        if (!prev.value) out.pop();
        run.unshift({ type: "text", value: tail });
      }
    }
    out.push({ type: "element", tagName: "span", properties: { className: ["ac-cite-run"] }, children: run });
    i = j - 1;
  }
  node.children = out;
}

const rehypeGroupCitations = () => (tree: HastNode) => groupCitationRuns(tree);

// The answer's sources, read by the link renderer below. A context (rather than
// a closure) keeps the renderers stable, so an open citation preview survives re-renders.
const SourcesContext = createContext<SourceInfo[]>([]);

function AnswerLink({ href, children }: { href?: string; children?: ReactNode }) {
  const sources = useContext(SourcesContext);
  if (href?.startsWith(CITE_PREFIX)) {
    const n = Number.parseInt(href.slice(CITE_PREFIX.length), 10);
    const source = sources[n - 1];
    // A number with no matching source stays plain text rather than a dead chip.
    if (!source) return <span className="ac-cite-missing">[{n}]</span>;
    return <Citation index={n} source={source} variant="inline" />;
  }
  const safe = safeHttpUrl(href);
  if (!safe) return <span>{children}</span>;
  return (
    <a href={safe} target="_blank" rel="noopener noreferrer">
      {children}
    </a>
  );
}

/**
 * Model output is untrusted, so:
 * - images are never loaded (an image URL can carry data out of the page);
 * - only http(s) links become links, and they open in a new tab without a referrer
 *   (answerUrlTransform filters URLs first, AnswerLink checks again);
 * - raw HTML is dropped (skipHtml).
 */
const COMPONENTS: Components = {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  table: ({ node: _node, ...props }) => (
    <div className="ac-table-wrap"><table {...props} /></div>
  ),
  img: ({ alt }) => (
    <span className="ac-md-img-note">[Image not shown{alt ? `: ${alt}` : ""}]</span>
  ),
  a: ({ href, children }) => <AnswerLink href={href}>{children}</AnswerLink>,
};

const REMARK_PLUGINS = [remarkGfm];
const REHYPE_PLUGINS = [rehypeGroupCitations];

/** Renders a Noviant answer as Markdown with citation chips. */
function MarkdownAnswerInner({ text, sources }: { text: string; sources: SourceInfo[] }) {
  return (
    <SourcesContext.Provider value={sources}>
      <div className="ac-md">
        <ReactMarkdown remarkPlugins={REMARK_PLUGINS} rehypePlugins={REHYPE_PLUGINS} components={COMPONENTS} urlTransform={answerUrlTransform} skipHtml>
          {linkCitations(text)}
        </ReactMarkdown>
      </div>
    </SourcesContext.Provider>
  );
}

export const MarkdownAnswer = memo(MarkdownAnswerInner);
