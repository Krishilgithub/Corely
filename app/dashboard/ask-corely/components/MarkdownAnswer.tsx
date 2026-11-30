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
 */
function linkCitations(text: string): string {
  return text.replace(/\[(\d+(?:\s*,\s*\d+)*)\](?![(:])/g, (_m, list: string) =>
    list
      .split(/\s*,\s*/)
      .map((n) => ` [${n}](${CITE_PREFIX}${n})`)
      .join("")
  );
}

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

/** Renders a Corely answer as Markdown with citation chips. */
function MarkdownAnswerInner({ text, sources }: { text: string; sources: SourceInfo[] }) {
  return (
    <SourcesContext.Provider value={sources}>
      <div className="ac-md">
        <ReactMarkdown remarkPlugins={REMARK_PLUGINS} components={COMPONENTS} urlTransform={answerUrlTransform} skipHtml>
          {linkCitations(text)}
        </ReactMarkdown>
      </div>
    </SourcesContext.Provider>
  );
}

export const MarkdownAnswer = memo(MarkdownAnswerInner);
