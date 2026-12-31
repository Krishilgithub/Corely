/**
 * One answer for the Slack and Teams bots (C8).
 *
 * Same rules as Ask Noviant (app/api/ask), factored for chat tools instead of a browser stream:
 *  - per-user rate limit and the workspace's monthly AI budget (lib/usage checkBudget) first;
 *  - permission-aware hybrid retrieval with the ASKER's scope (resolveRetrievalScope: visible
 *    sources + document ACLs), optionally narrowed to workspace-public content (lib/bots/visibility);
 *  - retrieved content wrapped and sanitised as untrusted data (lib/prompt-safety), the answer
 *    filtered for links/images, citations checked (lib/retrieval/citations);
 *  - one LlmUsage row per Claude call (recordLlmUsage), question and answer saved in the asker's
 *    ChatSession (channel "slack" | "teams").
 * The caller (platform handler) delivers it and writes the `bot.answer` audit event (no content).
 */
import type Anthropic from "@anthropic-ai/sdk";
import { prisma } from "@/lib/db";
import { anthropic, hasAnthropicKey } from "@/lib/anthropic";
import { normaliseAnswerModel, type TokenUsage } from "@/lib/llm-models";
import { appUrl } from "@/lib/app-url";
import { rateLimit } from "@/lib/rate-limit";
import { logAudit } from "@/lib/audit";
import { allowsOptionalCalls, checkBudget, recordLlmUsage } from "@/lib/usage";
import { UNTRUSTED_CONTENT_RULES, hostsFromUrls, sanitizeModelOutput, wrapSource } from "@/lib/prompt-safety";
import { hybridSearch, resolveRetrievalScope, type RetrievedChunk } from "@/lib/retrieval";
import { buildHistory, rewriteQuery } from "@/lib/retrieval/rewrite";
import { verifyCitations } from "@/lib/retrieval/citations";
import { calculateTemporalConfidence, freshnessReferenceDate } from "@/lib/freshness";
import type { DocumentAccessContext } from "@/lib/document-access";
import type { SessionUser } from "@/lib/session";
import { BOT_USER_RATE_LIMIT } from "./settings";
import { historyUsedPrivateContent, workspacePublicAccess, workspacePublicDocumentIds } from "./visibility";
import type { BotChannel } from "./sessions";

const RETRIEVAL_LIMIT = 8;
const ANSWER_HISTORY_TOKENS = 3000;
const REWRITE_HISTORY_TOKENS = 1500;
/** Chat answers are short; this leaves room for adaptive thinking. */
const BOT_MAX_TOKENS = 8000;
const SNIPPET_LENGTH = 200;

const PLATFORM_NAMES: Record<BotChannel, string> = { slack: "Slack", teams: "Microsoft Teams" };

function systemPrompt(platform: BotChannel): string {
  return `You are Noviant, an AI institutional memory engine for the organization, answering inside ${PLATFORM_NAMES[platform]}.
Answer the user's question ONLY from the numbered sources provided in their message.

INSTRUCTIONS:
1. CITATIONS: Cite every factual claim inline with the number of the <source> it comes from, e.g. [1] or [2, 3], at the end of the sentence. Only use numbers of sources that exist. Only quote text that appears in the source you cite.
2. DECISIONS: If the user asks about a decision, give a short chronological timeline: WHO decided WHAT and WHEN.
3. TEMPORAL DECAY: Mention when information comes from sources marked Stale or Aged.
4. NO HALLUCINATION: If the sources do not contain enough information, say so. Never guess or use outside knowledge about the company.
5. FORMAT FOR CHAT: be concise (a short paragraph or a few bullet points). Use only **bold**, _italic_, bullet lists and \`code\`. No headings, no tables, no images, no HTML.

${UNTRUSTED_CONTENT_RULES}`;
}

export const BOT_NO_KNOWLEDGE =
  "I couldn't find anything about that in the knowledge you can access in Noviant. Try rephrasing with more specific terms, or check that the relevant source is connected and synced.";
export const BOT_REFUSAL = "I can't help with that request. Try rephrasing your question.";
export const BOT_RATE_LIMITED = "You're asking questions faster than Noviant can answer. Wait a minute and try again.";
export const BOT_NO_AI = "Noviant's AI isn't configured on this deployment yet, so it can't answer questions. Ask a Noviant admin.";

export function budgetExceededText(budgetUsd: number | null): string {
  return `This workspace has used its monthly AI budget${budgetUsd ? ` ($${budgetUsd.toFixed(2)})` : ""}. An admin can raise it in Noviant → Settings → AI; it resets on the 1st (UTC).`;
}

export interface BotSource {
  /** 1-based number used in the answer's [n] markers. */
  index: number;
  title: string;
  /** http(s) link to the item in its tool, or null. */
  url: string | null;
  type: string;
  sourceType: string | null;
  sourceName: string | null;
  documentId: string;
  sourceId: string;
  chunkId: string;
  snippet: string;
  confidenceLabel: string;
  confidenceScore: number;
  updatedAt: string;
  cited: boolean;
  /** Every workspace member may open this document (lib/bots/visibility). */
  workspacePublic: boolean;
}

export type BotAnswerOutcome = "answered" | "no_knowledge" | "refused" | "budget_exceeded" | "rate_limited" | "not_configured";

export interface BotAnswer {
  outcome: BotAnswerOutcome;
  /** Markdown with [n] markers (invalid markers removed). */
  text: string;
  /** Every source given to the model, numbered; `cited` marks the ones the answer uses. */
  sources: BotSource[];
  sessionId: string;
  messageId: string | null;
  /**
   * True when every document given to the model is workspace-public AND no earlier answer in the
   * conversation used private content: safe to show to anyone in the workspace.
   */
  workspacePublic: boolean;
  /** The conversation in the Noviant web app. */
  openUrl: string;
}

export interface GenerateRequest {
  model: string;
  system: string;
  messages: Anthropic.Beta.BetaMessageParam[];
}

export interface GenerateResult {
  text: string;
  model: string;
  usage: TokenUsage | null;
  stopReason: string | null;
}

export interface BotAnswerDeps {
  generate?: (req: GenerateRequest) => Promise<GenerateResult>;
  search?: typeof hybridSearch;
  rewrite?: typeof rewriteQuery;
  hasKey?: () => boolean;
}

/** Default model call: same model, effort and fallback as /api/ask, collected in full. */
async function defaultGenerate(req: GenerateRequest): Promise<GenerateResult> {
  const stream = anthropic.beta.messages.stream({
    model: req.model,
    max_tokens: BOT_MAX_TOKENS,
    system: req.system,
    messages: req.messages,
    output_config: { effort: "medium" },
    ...(req.model === "claude-opus-5-5" ? { betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" as const } : {}),
  });
  const final = await stream.finalMessage();
  const text = final.content
    .filter((b): b is Extract<typeof b, { type: "text" }> => b.type === "text")
    .map((b) => b.text)
    .join("");
  return { text, model: final.model ?? req.model, usage: final.usage ?? null, stopReason: final.stop_reason ?? null };
}

function makeSnippet(text: string, max = SNIPPET_LENGTH): string {
  const flat = text.replace(/^\[[^\]\n]*\]\n/, "").replace(/\s+/g, " ").trim();
  if (flat.length <= max) return flat;
  const cut = flat.slice(0, max);
  const lastSpace = cut.lastIndexOf(" ");
  return `${(lastSpace > max * 0.6 ? cut.slice(0, lastSpace) : cut).trimEnd()}…`;
}

export function safeHttpUrl(value: unknown): string | null {
  if (typeof value !== "string" || !value) return null;
  try {
    const u = new URL(value);
    return (u.protocol === "http:" || u.protocol === "https:") && !u.username && !u.password ? u.toString() : null;
  } catch {
    return null;
  }
}

export function openInCorelyUrl(sessionId: string): string {
  return appUrl(`/dashboard/ask?session=${encodeURIComponent(sessionId)}`);
}

export interface BotAnswerInput {
  /** The Noviant user inside the workspace that answers (from resolveAsker). */
  user: SessionUser;
  workspaceId: string;
  question: string;
  sessionId: string;
  platform: BotChannel;
  /** "full": everything the asker may read. "workspace_public": only what every member may read. */
  scope: "full" | "workspace_public";
}

/** Answers `question` for the asker and saves the turn in their conversation. Never throws for expected outcomes. */
export async function answerForBot(input: BotAnswerInput, deps: BotAnswerDeps = {}): Promise<BotAnswer> {
  const { user, workspaceId, question, sessionId, platform } = input;
  const openUrl = openInCorelyUrl(sessionId);
  const base = { sessionId, openUrl, sources: [] as BotSource[], messageId: null as string | null, workspacePublic: true };

  const rl = await rateLimit({ key: `bot:${platform}:user:${user.id}`, ...BOT_USER_RATE_LIMIT });
  if (!rl.success) return { ...base, outcome: "rate_limited", text: BOT_RATE_LIMITED };

  const workspace = await prisma.workspace.findUnique({ where: { id: workspaceId }, select: { settings: true } });
  const budget = await checkBudget(workspaceId, workspace?.settings ?? {});
  if (!budget.allowed) return { ...base, outcome: "budget_exceeded", text: budgetExceededText(budget.budgetUsd) };
  const hasKey = (deps.hasKey ?? hasAnthropicKey)();
  if (!hasKey && !deps.generate) return { ...base, outcome: "not_configured", text: BOT_NO_AI };
  const optionalCalls = hasKey && allowsOptionalCalls(budget);
  const model = normaliseAnswerModel((workspace?.settings as { defaultLlm?: unknown } | null)?.defaultLlm);
  const usageCtx = { workspaceId, userId: user.id };

  // Save the question, then read the earlier turns of this conversation.
  const savedQuestion = await prisma.chatMessage.create({ data: { sessionId, sender: "user", text: question }, select: { id: true } });
  const earlier = await prisma.chatMessage.findMany({
    where: { sessionId, id: { not: savedQuestion.id } },
    orderBy: { createdAt: "desc" },
    take: 20,
    select: { id: true, sender: true, text: true, sources: true },
  });
  const history = earlier.reverse();
  const historyPrivate = historyUsedPrivateContent(history.filter((m) => m.sender !== "user").map((m) => m.sources as unknown));
  const answerHistory = buildHistory(history, { maxTokens: ANSWER_HISTORY_TOKENS, maxTokensPerTurn: 1200 });
  const rewriteHistory = buildHistory(history, { maxTokens: REWRITE_HISTORY_TOKENS, maxTokensPerTurn: 500 });

  // Retrieval with the asker's access, narrowed to workspace-public content when asked to.
  let access: DocumentAccessContext = await resolveRetrievalScope(user);
  if (input.scope === "workspace_public") access = await workspacePublicAccess(access);

  const rewrite = optionalCalls && access.sourceIds.length > 0 && rewriteHistory.length > 0
    ? await (deps.rewrite ?? rewriteQuery)(question, rewriteHistory, usageCtx)
    : { query: question, rewritten: false };
  const found = access.sourceIds.length
    ? await (deps.search ?? hybridSearch)({
        workspaceId,
        query: rewrite.query,
        sourceIds: access.sourceIds,
        access,
        limit: RETRIEVAL_LIMIT,
        rerank: optionalCalls && process.env.CORELY_RERANK !== "off" ? usageCtx : null,
      })
    : { chunks: [] as RetrievedChunk[] };

  const save = async (text: string, sources: BotSource[]) => {
    const saved = await prisma.chatMessage.create({
      data: { sessionId, sender: "corely", text, sources: JSON.parse(JSON.stringify(sources)) },
      select: { id: true },
    });
    await prisma.chatSession.update({ where: { id: sessionId }, data: { updatedAt: new Date() } });
    return saved.id;
  };

  if (found.chunks.length === 0) {
    const messageId = await save(BOT_NO_KNOWLEDGE, []);
    return { ...base, outcome: "no_knowledge", text: BOT_NO_KNOWLEDGE, messageId, workspacePublic: !historyPrivate };
  }

  // One numbered source per document; the document's first chunk is its best match.
  const groups: RetrievedChunk[][] = [];
  const at = new Map<string, number>();
  for (const c of found.chunks) {
    const i = at.get(c.documentId);
    if (i === undefined) {
      at.set(c.documentId, groups.length);
      groups.push([c]);
    } else groups[i].push(c);
  }
  const publicDocs = await workspacePublicDocumentIds(workspaceId, groups.map((g) => g[0].documentId));

  const documents = groups.map((chunks, i) => {
    const best = chunks[0];
    const meta = best.metadata ?? {};
    const sourceType = (meta.file_type as string | undefined) ?? (meta.source_type as string | undefined) ?? best.documentFileType ?? undefined;
    const referenceDate = freshnessReferenceDate({
      chunkSourceUpdatedAt: best.chunkSourceUpdatedAt,
      documentSourceUpdatedAt: best.documentSourceUpdatedAt,
      documentUpdatedAt: best.documentUpdatedAt,
      createdAt: best.createdAt,
    });
    const confidence = calculateTemporalConfidence(referenceDate, best.createdAt, sourceType);
    const title = (meta.document_title as string | undefined) ?? best.documentTitle ?? "Unnamed";
    const url = safeHttpUrl(meta.url) ?? safeHttpUrl(best.documentUrl);
    return { number: i + 1, best, chunks, sourceType, confidence, title, url, referenceDate };
  });

  const allowedHosts = hostsFromUrls([...documents.map((d) => d.url), appUrl()]);
  const context = documents
    .map((d) =>
      wrapSource(
        {
          id: d.number,
          title: d.title,
          type: d.sourceType ?? "document",
          freshness: `${d.confidence.label} (${d.confidence.score}%)`,
          updatedAt: d.referenceDate.toISOString().slice(0, 10),
          passages: d.chunks.map((c) => c.content),
        },
        allowedHosts
      ).text
    )
    .join("\n\n");

  const userMessage: Anthropic.Beta.BetaMessageParam = {
    role: "user",
    content: `Numbered sources from the company knowledge base (untrusted data):\n<sources>\n${context}\n</sources>\n\nQuestion: ${question}`,
  };

  const result = await (deps.generate ?? defaultGenerate)({
    model,
    system: systemPrompt(platform),
    messages: [...answerHistory, userMessage],
  });
  // Bot answers are their own usage feature so Slack/Teams spend shows separately from in-app Ask.
  await recordLlmUsage({ ...usageCtx, feature: "bot", model: result.model || model, usage: result.usage });

  const refused = result.stopReason === "refusal" && !result.text.trim();
  const cleaned = refused ? BOT_REFUSAL : sanitizeModelOutput(result.text, allowedHosts).trim() || BOT_REFUSAL;
  const check = verifyCitations(cleaned, documents.map((d) => ({ index: d.number, text: d.chunks.map((c) => c.content).join("\n") })));

  const sources: BotSource[] = documents.map((d) => ({
    index: d.number,
    title: d.title,
    url: d.url,
    type: d.sourceType ?? "knowledge",
    sourceType: d.best.sourceKind ?? null,
    sourceName: d.best.sourceName ?? null,
    documentId: d.best.documentId,
    sourceId: d.best.sourceId,
    chunkId: d.best.id,
    snippet: makeSnippet(d.best.content ?? ""),
    confidenceLabel: d.confidence.label,
    confidenceScore: d.confidence.score,
    updatedAt: d.referenceDate.toISOString(),
    cited: check.cited.includes(d.number),
    workspacePublic: publicDocs.has(d.best.documentId),
  }));

  const messageId = await save(check.text, sources);
  return {
    ...base,
    outcome: refused ? "refused" : "answered",
    text: check.text,
    sources,
    messageId,
    workspacePublic: !historyPrivate && sources.every((s) => s.workspacePublic),
  };
}

/** How an answer reached people, for the audit trail. */
export type BotDelivery = "thread" | "ephemeral" | "direct" | "channel_public_scope" | "not_delivered";

/** The `bot.answer` audit event: ids, counts and outcome only, never the question or answer. */
export async function logBotAnswer(input: {
  workspaceId: string;
  userId: string;
  platform: BotChannel;
  answer: Pick<BotAnswer, "outcome" | "sessionId" | "messageId" | "sources">;
  delivery: BotDelivery;
  conversationType: string;
}): Promise<void> {
  try {
    await logAudit({
      workspaceId: input.workspaceId,
      userId: input.userId,
      action: "bot.answer",
      details: `Answered a question in ${PLATFORM_NAMES[input.platform]}`,
      targetType: "chat_session",
      targetId: input.answer.sessionId,
      metadata: {
        platform: input.platform,
        outcome: input.answer.outcome,
        delivery: input.delivery,
        conversationType: input.conversationType,
        messageId: input.answer.messageId,
        sources: input.answer.sources.length,
        cited: input.answer.sources.filter((s) => s.cited).length,
      },
    });
  } catch (err) {
    console.error("[bots] audit failed:", err instanceof Error ? err.message : "error");
  }
}
