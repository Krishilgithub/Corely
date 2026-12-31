/**
 * Rendering Noviant answers as Slack messages (Block Kit + mrkdwn).
 * https://api.slack.com/reference/surfaces/formatting · https://api.slack.com/reference/block-kit/blocks
 */
import type { BotAnswer, BotSource } from "../answer";

/** Slack requires &, < and > escaped in mrkdwn text. */
export function escapeSlack(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/** A URL safe inside <url|label>: Slack splits on "|" and ends at ">". */
function slackUrl(url: string): string {
  return url.replace(/\|/g, "%7C").replace(/>/g, "%3E").replace(/</g, "%3C").replace(/ /g, "%20");
}

function slackLink(url: string, label: string): string {
  return `<${slackUrl(url)}|${escapeSlack(label).replace(/\|/g, "¦")}>`;
}

/**
 * Markdown (as the model writes it) → Slack mrkdwn. Numbered citation markers become links to the
 * cited item ("[1]" → <url|[1]>); markdown links become Slack links; **bold** → *bold*,
 * *italic* → _italic_, headings → bold lines, "- " bullets → "• ".
 */
export function toSlackMrkdwn(markdown: string, sources: Pick<BotSource, "index" | "url">[] = []): string {
  const urls = new Map(sources.map((s) => [s.index, s.url]));
  const held: string[] = [];
  const hold = (s: string) => `\u0000${held.push(s) - 1}\u0000`;
  let s = markdown.replace(/\r\n/g, "\n");
  s = s.replace(/```[\s\S]*?```/g, (m) => hold(escapeSlack(m)));
  s = s.replace(/`[^`\n]+`/g, (m) => hold(escapeSlack(m)));
  s = s.replace(/\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/g, (_m, label: string, url: string) => hold(slackLink(url, label)));
  s = s.replace(/\[(\d{1,3}(?:\s*,\s*\d{1,3})*)\](?!\()/g, (_m, body: string) =>
    hold(
      body
        .split(",")
        .map((n) => Number(n.trim()))
        .map((n) => {
          const url = urls.get(n);
          return url ? `<${slackUrl(url)}|[${n}]>` : `[${n}]`;
        })
        .join("")
    )
  );
  s = escapeSlack(s);
  s = s.replace(/^#{1,6}\s+(.+?)\s*#*$/gm, (_m, h: string) => `**${h.replace(/\*\*/g, "")}**`);
  s = s.replace(/^(\s*)[-*+]\s+/gm, (_m, indent: string) => `${indent}• `);
  s = s.replace(/(^|[^*\w])\*(?!\*)([^*\n]+?)\*(?!\*)/g, (_m, pre: string, body: string) => `${pre}_${body}_`);
  s = s.replace(/\*\*([^*\n]+?)\*\*/g, "*$1*").replace(/__([^_\n]+?)__/g, "*$1*");
  s = s.replace(/~~([^~\n]+?)~~/g, "~$1~");
  return s.replace(/\u0000(\d+)\u0000/g, (_m, i: string) => held[Number(i)] ?? "");
}

/** Splits text into pieces of at most `max` characters, preferring paragraph and line breaks. */
export function splitText(text: string, max = 2900): string[] {
  const out: string[] = [];
  let rest = text.trim();
  while (rest.length > max) {
    let cut = rest.lastIndexOf("\n\n", max);
    if (cut < max * 0.5) cut = rest.lastIndexOf("\n", max);
    if (cut < max * 0.5) cut = rest.lastIndexOf(" ", max);
    if (cut < max * 0.5) cut = max;
    out.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  if (rest) out.push(rest);
  return out;
}

export const FEEDBACK_POSITIVE_ACTION = "corely_feedback_positive";
export const FEEDBACK_NEGATIVE_ACTION = "corely_feedback_negative";
export const OPEN_IN_CORELY_ACTION = "corely_open";

export type SlackBlock = Record<string, unknown>;

export interface SlackMessage {
  text: string;
  blocks: SlackBlock[];
}

function plain(text: string, max = 300): string {
  const flat = text.replace(/\[(\d{1,3}(?:\s*,\s*\d{1,3})*)\]/g, "").replace(/[*_`#>]/g, "").replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

function sourceLine(s: BotSource): string {
  const where = s.sourceName || s.sourceType || s.type;
  const title = s.url ? slackLink(s.url, s.title) : escapeSlack(s.title);
  return `*[${s.index}]* ${title}${where ? ` · ${escapeSlack(where)}` : ""}`;
}

/**
 * The answer message: the answer (with linked [n] markers), the cited sources, a note when it is
 * private, and buttons (Open in Noviant, Helpful, Not helpful).
 */
export function renderSlackAnswer(
  answer: Pick<BotAnswer, "text" | "sources" | "messageId" | "openUrl" | "outcome">,
  options: { askedBy?: { slackUserId: string; question: string }; privateNote?: string | null } = {}
): SlackMessage {
  const blocks: SlackBlock[] = [];
  if (options.askedBy) {
    blocks.push({
      type: "context",
      elements: [{ type: "mrkdwn", text: `<@${options.askedBy.slackUserId}> asked: ${escapeSlack(plain(options.askedBy.question, 280))}` }],
    });
  }
  for (const piece of splitText(toSlackMrkdwn(answer.text, answer.sources))) {
    blocks.push({ type: "section", text: { type: "mrkdwn", text: piece } });
  }
  const cited = answer.sources.filter((s) => s.cited);
  if (cited.length) {
    const lines = cited.slice(0, 10).map(sourceLine);
    blocks.push({ type: "context", elements: [{ type: "mrkdwn", text: `*Sources*\n${lines.join("\n")}`.slice(0, 2990) }] });
  }
  if (options.privateNote) {
    blocks.push({ type: "context", elements: [{ type: "mrkdwn", text: `:lock: ${escapeSlack(options.privateNote)}` }] });
  }
  const elements: SlackBlock[] = [
    { type: "button", text: { type: "plain_text", text: "Open in Noviant" }, url: answer.openUrl, action_id: OPEN_IN_CORELY_ACTION },
  ];
  if (answer.messageId && (answer.outcome === "answered" || answer.outcome === "no_knowledge")) {
    elements.push(
      { type: "button", text: { type: "plain_text", text: "Helpful" }, action_id: FEEDBACK_POSITIVE_ACTION, value: answer.messageId },
      { type: "button", text: { type: "plain_text", text: "Not helpful" }, action_id: FEEDBACK_NEGATIVE_ACTION, value: answer.messageId }
    );
  }
  blocks.push({ type: "actions", elements });
  return { text: plain(answer.text) || "Noviant answered your question.", blocks: blocks.slice(0, 50) };
}

/** A short notice (errors, budget, link prompts) as a message. */
export function renderSlackNotice(text: string, button?: { label: string; url: string; style?: "primary" }): SlackMessage {
  const blocks: SlackBlock[] = [{ type: "section", text: { type: "mrkdwn", text: escapeSlack(text) } }];
  if (button) {
    blocks.push({
      type: "actions",
      elements: [{ type: "button", text: { type: "plain_text", text: button.label }, url: button.url, action_id: OPEN_IN_CORELY_ACTION, ...(button.style ? { style: button.style } : {}) }],
    });
  }
  return { text, blocks };
}

/**
 * Slack message text → the plain question: drops the bot's own mention and turns Slack's
 * entities back into words (<@U1> → @user, <#C1|general> → #general, <https://x|label> → label (https://x)).
 */
export function cleanSlackText(text: string, botUserId?: string | null): string {
  let s = text;
  if (botUserId) s = s.split(`<@${botUserId}>`).join(" ");
  s = s
    .replace(/<@([A-Z0-9]+)(?:\|([^>]+))?>/g, (_m, id: string, name?: string) => `@${name ?? id}`)
    .replace(/<#([A-Z0-9]+)(?:\|([^>]*))?>/g, (_m, id: string, name?: string) => `#${name || id}`)
    .replace(/<!(here|channel|everyone)[^>]*>/g, "@$1")
    .replace(/<!subteam\^[A-Z0-9]+(?:\|([^>]+))?>/g, (_m, name?: string) => name ?? "@group")
    .replace(/<(https?:\/\/[^|>]+)\|([^>]+)>/g, "$2 ($1)")
    .replace(/<(https?:\/\/[^>]+)>/g, "$1")
    .replace(/<mailto:([^|>]+)(?:\|[^>]+)?>/g, "$1")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
  return s.replace(/\s+/g, " ").trim();
}
