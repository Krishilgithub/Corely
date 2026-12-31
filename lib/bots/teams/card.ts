/**
 * Noviant answers as Adaptive Cards for Microsoft Teams (schema 1.5, which Teams supports).
 * https://adaptivecards.io/explorer/ · https://learn.microsoft.com/microsoftteams/platform/task-modules-and-cards/cards/cards-format
 *
 * TextBlock markdown in Teams supports **bold**, _italic_, bullet and numbered lists and links, but no
 * headings, tables or images, so the answer is reduced to those.
 */
import type { BotAnswer, BotSource } from "../answer";

export const ADAPTIVE_CARD_CONTENT_TYPE = "application/vnd.microsoft.card.adaptive";
/** Teams rejects cards over ~28 KB; keep the answer text well under that. */
const MAX_ANSWER_CHARS = 12_000;

export const TEAMS_FEEDBACK_ACTION = "corely.feedback";

export interface AdaptiveCard {
  type: "AdaptiveCard";
  $schema: string;
  version: "1.5";
  body: Array<Record<string, unknown>>;
  actions?: Array<Record<string, unknown>>;
  msteams?: Record<string, unknown>;
}

/** Text that must not be read as markdown (titles, source names). */
export function escapeCardMarkdown(text: string): string {
  return text.replace(/([\\`*_[\]()#>~|])/g, "\\$1").replace(/\s+/g, " ").trim();
}

/** Markdown from the model → what a Teams TextBlock renders. */
export function toTeamsMarkdown(markdown: string): string {
  let s = markdown.replace(/\r\n/g, "\n");
  s = s.replace(/^#{1,6}\s+(.+?)\s*#*$/gm, (_m, h: string) => `**${h.replace(/\*\*/g, "")}**`);
  s = s.replace(/^\s*[*+]\s+/gm, "- ");
  // Tables and HTML are not supported: tables become their text, separators dropped.
  s = s.replace(/^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?\s*$/gm, "");
  s = s.replace(/<\/?[a-zA-Z][^>]*>/g, "");
  if (s.length > MAX_ANSWER_CHARS) s = `${s.slice(0, MAX_ANSWER_CHARS)}…\n\n_(Answer shortened. Open it in Noviant to read all of it.)_`;
  return s.trim();
}

function sourceText(s: BotSource): string {
  const title = escapeCardMarkdown(s.title || "Untitled");
  const where = s.sourceName || s.sourceType || s.type;
  return `[${s.index}] ${s.url ? `[${title}](${s.url})` : title}${where ? ` · ${escapeCardMarkdown(where)}` : ""}`;
}

/** The answer card: answer text with [n] markers, the cited sources as links, a note, and buttons. */
export function renderTeamsAnswerCard(
  answer: Pick<BotAnswer, "text" | "sources" | "messageId" | "openUrl" | "outcome">,
  options: { note?: string | null } = {}
): AdaptiveCard {
  const body: Array<Record<string, unknown>> = [{ type: "TextBlock", text: toTeamsMarkdown(answer.text), wrap: true }];
  const cited = answer.sources.filter((s) => s.cited).slice(0, 10);
  if (cited.length) {
    body.push({ type: "TextBlock", text: "Sources", weight: "Bolder", size: "Small", spacing: "Medium", separator: true });
    for (const s of cited) body.push({ type: "TextBlock", text: sourceText(s), wrap: true, size: "Small", spacing: "Small" });
  }
  if (options.note) body.push({ type: "TextBlock", text: options.note, wrap: true, size: "Small", isSubtle: true, spacing: "Medium" });

  const actions: Array<Record<string, unknown>> = [{ type: "Action.OpenUrl", title: "Open in Noviant", url: answer.openUrl }];
  if (answer.messageId && (answer.outcome === "answered" || answer.outcome === "no_knowledge")) {
    actions.push(
      { type: "Action.Submit", title: "Helpful", data: { corelyAction: TEAMS_FEEDBACK_ACTION, messageId: answer.messageId, feedback: "positive" } },
      { type: "Action.Submit", title: "Not helpful", data: { corelyAction: TEAMS_FEEDBACK_ACTION, messageId: answer.messageId, feedback: "negative" } }
    );
  }
  return {
    type: "AdaptiveCard",
    $schema: "http://adaptivecards.io/schemas/adaptive-card.json",
    version: "1.5",
    body,
    actions,
    msteams: { width: "Full" },
  };
}

/** A short card with an optional link button (link prompts, errors, notices). */
export function renderTeamsNoticeCard(text: string, button?: { title: string; url: string }): AdaptiveCard {
  return {
    type: "AdaptiveCard",
    $schema: "http://adaptivecards.io/schemas/adaptive-card.json",
    version: "1.5",
    body: [{ type: "TextBlock", text, wrap: true }],
    ...(button ? { actions: [{ type: "Action.OpenUrl", title: button.title, url: button.url }] } : {}),
  };
}

export function cardAttachment(card: AdaptiveCard) {
  return { contentType: ADAPTIVE_CARD_CONTENT_TYPE, content: card };
}

/**
 * Teams message text → the plain question: removes the bot's own <at>Name</at> mention (other
 * mentions become @Name), strips HTML and decodes entities.
 */
export function cleanTeamsText(text: string, mentionTexts: string[] = []): string {
  let s = text;
  for (const m of mentionTexts) if (m) s = s.split(m).join(" ");
  s = s
    .replace(/<at>([^<]*)<\/at>/gi, "@$1")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/?[a-zA-Z][^>]*>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&");
  return s.replace(/\s+/g, " ").trim();
}
