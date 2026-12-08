/**
 * "Ask about this": links from Sources, Memory and Insights into Ask Corely with a question already
 * written. The Ask page sends `q` once in a new conversation; `source` limits it (and the composer
 * after it) to that source. Questions quote the item's own title so the answer starts from it.
 */

const quote = (title: string) => {
  const t = title.replace(/\s+/g, " ").trim();
  return `“${t.length > 90 ? `${t.slice(0, 87).trimEnd()}…` : t}”`;
};

export function askHref(question: string, opts: { sourceId?: string } = {}): string {
  const params = new URLSearchParams({ q: question });
  if (opts.sourceId) params.set("source", opts.sourceId);
  return `/dashboard/ask-corely?${params.toString()}`;
}

/** A source: what's new in it lately (the link scopes the question to that source). */
export function sourceQuestion(source: { name: string }): string {
  return `What's new in ${source.name} this week? List the most important updates.`;
}

/** A title that is already a question ("Should Atlas ship behind a flag?") is asked as it is. */
const asked = (title: string) => {
  const t = title.replace(/\s+/g, " ").trim();
  return t.endsWith("?") ? `${t} What do our documents and past decisions say?` : null;
};

/** A memory: decisions ask why and whether anything changed; everything else asks for more context. */
export function memoryQuestion(memory: { title: string; category: string; type?: string | null; status?: string }): string {
  const kind = memory.type ?? memory.category;
  if (kind === "decision" || memory.category === "decision") {
    return memory.status === "superseded"
      ? `What replaced the decision ${quote(memory.title)}, and why?`
      : `Why did we decide ${quote(memory.title)}, and has anything changed since?`;
  }
  if (kind === "risk") return `What do we know about the risk ${quote(memory.title)}, and what is being done about it?`;
  if (kind === "commitment") return `Who committed to ${quote(memory.title)}, and is it on track?`;
  const direct = asked(memory.title);
  if (direct) return direct;
  if (kind === "question") return `Has anyone answered ${quote(memory.title)}?`;
  return `What else do we know about ${quote(memory.title)}?`;
}

/** An insight Corely found in the content: a question that digs into it, worded for its kind. */
export function insightQuestion(insight: { title: string; kind: string }): string {
  const t = quote(insight.title);
  switch (insight.kind) {
    case "blocker":
      return `What is behind the blocker ${t}? Who is involved and what would unblock it?`;
    case "risk":
      return `How serious is the risk ${t}, and what should we do about it?`;
    case "contradiction":
      return `Our documents disagree on ${t}. Which version is current, and where does each come from?`;
    case "stale":
      return `Is ${t} still accurate? What has changed since it was written?`;
    case "decision":
      return `What was decided about ${t}, by whom, and why?`;
    case "trend":
      return `What is driving ${t}, and what does it mean for us?`;
    default:
      return asked(insight.title) ?? `Tell me more about ${t}.`;
  }
}
