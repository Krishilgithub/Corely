import { NextRequest } from "next/server";
import type Anthropic from "@anthropic-ai/sdk";
import { anthropic, hasAnthropicKey } from "@/lib/anthropic";
import { normaliseAnswerModel } from "@/lib/llm-models";
import { prisma } from "@/lib/db";
import { auth } from "@/lib/auth-server";
import { findWritableChat } from "@/lib/chat-access";
import { errorResponse } from "@/lib/api-response";
import { rateLimit } from "@/lib/rate-limit";
import { appUrl } from "@/lib/app-url";
import { z } from "zod";
import { calculateTemporalConfidence, freshnessReferenceDate } from "@/lib/freshness";
import { allowsOptionalCalls, checkBudget, recordLlmUsage } from "@/lib/usage";
import {
  UNTRUSTED_CONTENT_RULES,
  createStreamingSanitizer,
  hostsFromUrls,
  wrapSource,
} from "@/lib/prompt-safety";
import { hybridSearch, resolveRetrievalScope, type RetrievedChunk } from "@/lib/retrieval";
import { recordAnswerMetric } from "@/lib/answer-metrics";
import { generateEmbedding } from "@/lib/embeddings";
import { formatMemoriesForPrompt, searchMemories, type MemoryHit } from "@/lib/memory";
import { buildHistory, rewriteQuery } from "@/lib/retrieval/rewrite";
import { verifyCitations } from "@/lib/retrieval/citations";
import { attachProposalsToMessage, looksLikeToolRequest, prepareAskAgent, runAskTool } from "@/lib/actions/ask-tools";
import { trace, context as otelContext, SpanStatusCode, type Span } from "@opentelemetry/api";

// Agent step spans (turn → retrieve → LLM call) for tracing. They carry ids,
// counts, scores and models only: never the question, prompt or answer text.
const tracer = trace.getTracer("corely-ask");

function failSpan(span: Span, err: unknown) {
  span.recordException(err instanceof Error ? { name: err.name, message: "error" } : new Error("error"));
  span.setStatus({ code: SpanStatusCode.ERROR });
}

export const dynamic = "force-dynamic";

/** Characters of the matched passage sent with each citation for the preview card. */
const SNIPPET_LENGTH = 240;
/** Passages retrieved for an answer. */
const RETRIEVAL_LIMIT = 8;
/** History given to the answer model / the query rewriter. */
const ANSWER_HISTORY_TOKENS = 3000;
const REWRITE_HISTORY_TOKENS = 1500;
/** Enough for a thorough answer plus adaptive thinking (AI-08: sized to the task, not 64k). */
const ANSWER_MAX_TOKENS = 16000;

// Collapses whitespace and cuts at a word boundary near `max` characters.
function makeSnippet(text: string, max = SNIPPET_LENGTH): string {
  // Chunks start with a "[Title › Heading]" label line; the card shows the title already.
  const flat = text.replace(/^\[[^\]\n]*\]\n/, "").replace(/\s+/g, " ").trim();
  if (flat.length <= max) return flat;
  const cut = flat.slice(0, max);
  const lastSpace = cut.lastIndexOf(" ");
  return `${(lastSpace > max * 0.6 ? cut.slice(0, lastSpace) : cut).trimEnd()}…`;
}

// Only real web links are offered as "Open in <tool>"; anything else is dropped.
function safeHttpUrl(value: unknown): string | null {
  if (typeof value !== "string" || !value) return null;
  try {
    const u = new URL(value);
    return u.protocol === "http:" || u.protocol === "https:" ? u.toString() : null;
  } catch {
    return null;
  }
}

const askSchema = z.object({
  question: z.string().trim().min(1, "Question cannot be empty").max(4000),
  workspaceId: z.string().optional(),
  sessionId: z.string().uuid().optional(),
  /** Without a sessionId: create a new private conversation for this question. */
  newSession: z.boolean().optional(),
  /** Title for a conversation created with newSession (defaults to the question's start). */
  title: z.string().trim().min(1).max(200).optional(),
  /** When set, only this project's documents and memory are used. */
  projectId: z.string().uuid().optional(),
  /**
   * Optional: only search these sources. Intersected with the sources the user
   * may already read, so it can narrow the search but never widen it.
   */
  sourceIds: z.array(z.string().uuid()).max(100).optional(),
});

// The Claude model the workspace picked in Settings (or the default).
function pickModel(settings: unknown) {
  return normaliseAnswerModel((settings as { defaultLlm?: unknown } | null)?.defaultLlm);
}

const SYSTEM_PROMPT = `You are Corely, an AI institutional memory engine for the organization.
Answer the user's question ONLY from the numbered sources and project memory provided in their message.

CRITICAL INSTRUCTIONS:
1. CITATIONS: Cite every factual claim inline with the number of the <source> it comes from, e.g. [1] or [2, 3], placed at the end of the sentence. Only use numbers of sources that exist. When you quote a source word for word, put the quote in double quotes and cite it; only quote text that appears in that source.
2. DECISION RECONSTRUCTION: If the user asks about a decision (e.g., "why was X delayed", "how did we decide"), build a chronological timeline with stakeholder attribution: WHO decided WHAT and WHEN.
3. TEMPORAL DECAY: Note when information comes from sources marked Stale or Aged.
4. NO HALLUCINATION: If the sources do not contain enough information to answer confidently, say so clearly. Do not fabricate or guess, and do not use outside knowledge about the company.
5. Format the answer in clean Markdown (headings, lists, tables are fine). No images and no HTML.

${UNTRUSTED_CONTENT_RULES}`;

const REFUSAL_RESPONSE = "I can't help with that request. Try rephrasing your question.";

const NO_KNOWLEDGE_RESPONSE = `I don't have enough information about that in the connected knowledge base.

**What you can try:**
- Connect more data sources (GitHub, Slack, Notion, Google Drive) to give me more context
- Rephrase your question with more specific terms
- Check if the relevant source has been synced recently in **Sources → Configure**

I will never fabricate answers from outside your connected knowledge base.`;

const SSE_HEADERS = { "Content-Type": "text/event-stream", "Cache-Control": "no-cache", Connection: "keep-alive" };
const sse = (data: unknown) => `data: ${typeof data === "string" ? data : JSON.stringify(data)}\n\n`;

function titleFrom(question: string) {
  return question.slice(0, 40) + (question.length > 40 ? "..." : "");
}

interface DocGroup {
  number: number;
  chunks: RetrievedChunk[];
}

export async function POST(request: NextRequest) {
  let turnSpan: Span | undefined;
  // Answer quality loop: timings for answer_metrics (lib/answer-metrics.ts).
  const startedAt = Date.now();
  try {
    const { user, workspace } = await auth();

    const rl = await rateLimit(user.id, 20, 60);
    if (!rl.success) {
      const encoder = new TextEncoder();
      const readable = new ReadableStream({
        start(controller) {
          controller.enqueue(encoder.encode(sse({ type: "error", message: "Rate limit exceeded. Please wait a moment before asking again." })));
          controller.enqueue(encoder.encode(sse("[DONE]")));
          controller.close();
        },
      });
      return new Response(readable, { status: 429, headers: { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" } });
    }

    const body = await request.json().catch(() => null);
    const result = askSchema.safeParse(body);
    if (!result.success) return errorResponse("Invalid payload", 400);

    const { question, projectId, sourceIds, newSession, title } = result.data;
    let sessionId = result.data.sessionId;
    const workspaceId = workspace.id;
    const model = pickModel(workspace.settings);

    // ENT-05: only the owner keeps asking in a conversation (lib/chat-access.ts holds the rule;
    // shared conversations are read-only for others, ownerless legacy ones are admin-only).
    if (sessionId && !(await findWritableChat(user, sessionId))) return errorResponse("Conversation not found", 404);

    // AI-08: stop before spending once the workspace's monthly budget is used up.
    const budget = await checkBudget(workspaceId, workspace.settings);
    if (!budget.allowed) {
      return errorResponse(
        `This workspace has used its monthly AI budget ($${budget.budgetUsd?.toFixed(2)}). An admin can raise the limit in Settings → AI; it resets on the 1st (UTC).`,
        402
      );
    }
    const optionalCalls = hasAnthropicKey() && allowsOptionalCalls(budget);

    // Project scope: the project must belong to this workspace.
    const project = projectId
      ? await prisma.project.findFirst({ where: { id: projectId, workspaceId }, select: { id: true, name: true } })
      : null;
    if (projectId && !project) return errorResponse("Project not found", 404);

    let createdSession = false;
    if (!sessionId && newSession) {
      const created = await prisma.chatSession.create({
        data: { workspaceId, userId: user.id, visibility: "private", title: titleFrom(title ?? question) },
        select: { id: true },
      });
      sessionId = created.id;
      createdSession = true;
    }

    turnSpan = tracer.startSpan("agent.turn", {
      attributes: {
        "openinference.span.kind": "AGENT",
        "corely.question.chars": question.length,
        ...(sessionId ? { "session.id": sessionId } : {}),
        ...(project ? { "corely.project.id": project.id } : {}),
      },
    });
    const turnCtx = trace.setSpan(otelContext.active(), turnSpan);

    // Save the question, then load earlier turns (excluding it by id, AI-10).
    let history: { id: string; sender: string; text: string }[] = [];
    if (sessionId) {
      const saved = await prisma.chatMessage.create({ data: { sessionId, sender: "user", text: question }, select: { id: true } });
      const rows = await prisma.chatMessage.findMany({
        where: { sessionId, id: { not: saved.id } },
        orderBy: { createdAt: "desc" },
        take: 20,
        select: { id: true, sender: true, text: true },
      });
      history = rows.reverse();
    }
    const answerHistory = buildHistory(history, { maxTokens: ANSWER_HISTORY_TOKENS, maxTokensPerTurn: 1200 });
    const rewriteHistory = buildHistory(history, { maxTokens: REWRITE_HISTORY_TOKENS, maxTokensPerTurn: 500 });

    // 1. PERMISSION-AWARE HYBRID RETRIEVAL: readable sources, then document ACLs mirrored
    //    from each tool (CON-02), both applied inside the retrieval SQL.
    const scope = await resolveRetrievalScope(user, sourceIds);
    const scopedSourceIds = scope.sourceIds;
    const usageCtx = { workspaceId, userId: user.id };
    // AI-18: tools for this user (read-only lookups always; action proposals with workflows:run).
    const agent = await prepareAskAgent(user);

    const retrievalStartedAt = Date.now();
    const retrieval = await tracer.startActiveSpan(
      "agent.retrieve",
      { attributes: { "openinference.span.kind": "RETRIEVER", "corely.sources.in_scope": scopedSourceIds.length } },
      turnCtx,
      async (span) => {
        try {
          // Follow-ups are rewritten into standalone queries before retrieval.
          const rewrite = optionalCalls && scopedSourceIds.length > 0
            ? await rewriteQuery(question, rewriteHistory, usageCtx)
            : { query: question, rewritten: false };
          // One query embedding for both document and memory retrieval. Without it (no key,
          // provider outage) both fall back to keyword search.
          let embedding: number[] | null = null;
          try {
            embedding = await generateEmbedding(rewrite.query);
          } catch {
            embedding = null;
          }
          const found = await hybridSearch({
            workspaceId,
            query: rewrite.query,
            ...(embedding ? { embedding } : {}),
            sourceIds: scopedSourceIds,
            access: scope,
            projectId: project?.id ?? null,
            limit: RETRIEVAL_LIMIT,
            rerank: optionalCalls && process.env.CORELY_RERANK !== "off" ? usageCtx : null,
          });
          const d = found.diagnostics;
          span.setAttributes({
            "corely.query.rewritten": rewrite.rewritten,
            "retrieval.documents": found.chunks.length,
            "retrieval.vector_candidates": d.vectorCandidates,
            "retrieval.keyword_candidates": d.keywordCandidates,
            "retrieval.identifier_candidates": d.identifierCandidates,
            "retrieval.eligible": d.eligible,
            "retrieval.reranked": d.reranked,
            "retrieval.embedding_failed": d.embeddingFailed,
            ...(d.cutoff !== null ? { "retrieval.cutoff": d.cutoff } : {}),
            "retrieval.scores": JSON.stringify(found.chunks.map((c) => ({ id: c.id, s: Math.round(c.score * 1000) / 1000, sim: c.similarity, r: c.rerankScore }))),
          });
          return { ...found, query: rewrite.query, embedding };
        } catch (err) {
          failSpan(span, err);
          throw err;
        } finally {
          span.end();
        }
      }
    );
    const chunks = retrieval.chunks;
    const retrievalMs = Date.now() - retrievalStartedAt;
    const topScore = chunks.length ? Math.max(...chunks.map((c) => c.score)) : null;
    const metricBase = {
      workspaceId,
      userId: user.id,
      retrievalMs,
      chunks: chunks.length,
      topScore,
      rewritten: retrieval.query !== question,
      embeddingFailed: retrieval.diagnostics.embeddingFailed,
    };

    // Organisational memory relevant to the question (AI-09): memory visibility and the document
    // ACLs of memories extracted from documents are applied by searchMemories; project-scoped when
    // the question is about a project. Same query embedding as the document search.
    let memories: MemoryHit[] = [];
    try {
      memories = await searchMemories(scope, retrieval.query, { projectId: project?.id ?? null, embedding: retrieval.embedding, limit: 8 });
    } catch (err) {
      console.error("[Ask API] memory search failed:", err instanceof Error ? err.name : "error");
    }

    // 2. HALLUCINATION PREVENTION: nothing relevant found → safe response.
    if (chunks.length === 0 && memories.length === 0 && !(agent.tools.length > 0 && hasAnthropicKey() && looksLikeToolRequest(question))) {
      const encoder = new TextEncoder();
      const noKnowledgeText = sourceIds && sourceIds.length > 0
        ? `${NO_KNOWLEDGE_RESPONSE}\n\n_This question only searched the sources you picked. Clear the source filter to search everything you can access._`
        : NO_KNOWLEDGE_RESPONSE;
      const readable = new ReadableStream({
        async start(controller) {
          const send = (data: unknown) => {
            try { controller.enqueue(encoder.encode(sse(data))); } catch {}
          };
          try {
            if (createdSession) send({ type: "session", id: sessionId });
            send({ type: "sources", sources: [] });
            send({ type: "no_knowledge", text: noKnowledgeText });
            if (sessionId) {
              const saved = await prisma.chatMessage.create({
                data: { sessionId, sender: "corely", text: noKnowledgeText, sources: [] },
              });
              send({ type: "message_id", id: saved.id });
              await recordAnswerMetric({ ...metricBase, messageId: saved.id, outcome: "no_knowledge", totalMs: Date.now() - startedAt });
              const session = await prisma.chatSession.findUnique({ where: { id: sessionId }, select: { title: true } });
              await prisma.chatSession.update({
                where: { id: sessionId },
                data: session?.title === "New Conversation" ? { title: titleFrom(question) } : { updatedAt: new Date() },
              });
            }
          } catch (err) {
            console.error("[Ask API] saving no-knowledge answer failed:", err instanceof Error ? err.message : "error");
          }
          send("[DONE]");
          try { controller.close(); } catch {}
          turnSpan?.setAttribute("corely.outcome", "no_knowledge");
          turnSpan?.end();
        },
      });
      return new Response(readable, { headers: SSE_HEADERS });
    }

    // 3. ONE NUMBERED SOURCE PER DOCUMENT (AI-12) + FRESHNESS FROM THE CHUNK (AI-13)
    // Chunks arrive best-first (after MMR), so each document's first chunk is its best match.
    const groups: DocGroup[] = [];
    const groupIndex = new Map<string, number>();
    for (const c of chunks) {
      const at = groupIndex.get(c.documentId);
      if (at === undefined) {
        groupIndex.set(c.documentId, groups.length);
        groups.push({ number: groups.length + 1, chunks: [c] });
      } else {
        groups[at].chunks.push(c);
      }
    }

    const documents = groups.map(({ number, chunks: docChunks }) => {
      const best = docChunks[0];
      const meta = best.metadata;
      const sourceType =
        (meta.file_type as string | undefined) ??
        (meta.source_type as string | undefined) ??
        best.documentFileType ??
        undefined;
      const referenceDate = freshnessReferenceDate({
        chunkSourceUpdatedAt: best.chunkSourceUpdatedAt,
        documentSourceUpdatedAt: best.documentSourceUpdatedAt,
        documentUpdatedAt: best.documentUpdatedAt,
        createdAt: best.createdAt,
      });
      const confidence = calculateTemporalConfidence(referenceDate, best.createdAt, sourceType);
      const title = (meta.document_title as string | undefined) ?? best.documentTitle ?? "Unnamed";
      const url = safeHttpUrl(meta.url) ?? safeHttpUrl(best.documentUrl);
      return { number, best, docChunks, sourceType, confidence, title, url, referenceDate };
    });

    // Links in the answer may only point at the cited sources (or Corely itself).
    const allowedHosts = hostsFromUrls([...documents.map((d) => d.url), appUrl()]);

    let flaggedPhrases = 0;
    const context = documents
      .map((d) => {
        const block = wrapSource(
          {
            id: d.number,
            title: d.title,
            type: d.sourceType ?? "document",
            freshness: `${d.confidence.label} (${d.confidence.score}%)`,
            updatedAt: d.referenceDate.toISOString().slice(0, 10),
            passages: d.docChunks.map((c) => c.content),
          },
          allowedHosts
        );
        flaggedPhrases += block.flagged;
        return block.text;
      })
      .join("\n\n");

    const baseSources = documents.map((d) => ({
      title: d.title,
      url: d.url,
      type: d.sourceType ?? "knowledge",
      confidenceScore: d.confidence.score,
      confidenceLabel: d.confidence.label,
      documentId: d.best.documentId,
      sourceId: d.best.sourceId,
      sourceType: d.best.sourceKind ?? null,
      sourceName: d.best.sourceName ?? null,
      snippet: makeSnippet(d.best.content ?? ""),
      similarity: d.best.similarity === null ? null : Math.round(d.best.similarity * 100) / 100,
      updatedAt: d.referenceDate.toISOString(),
      // Added in AI-12 (older clients ignore them):
      index: d.number,
      chunkId: d.best.id,
      chunkIds: d.docChunks.map((c) => c.id),
      matchedBy: [...new Set(d.docChunks.flatMap((c) => c.matchedBy))],
      score: Math.round(d.best.score * 1000) / 1000,
      rerankScore: d.best.rerankScore,
    }));

    // 4. MEMORY, labelled by how it was produced (member-recorded vs extracted from a source).
    const memoryPrompt = formatMemoriesForPrompt(memories, allowedHosts);
    flaggedPhrases += memoryPrompt.flagged;
    const memoryBlock = memoryPrompt.text;

    const projectLine = project
      ? `The user is asking about the project "${project.name.replace(/["\n]/g, " ")}". Answer about this project only.\n\n`
      : "";
    const userMessage: Anthropic.Beta.BetaMessageParam = {
      role: "user",
      content: `${projectLine}${memoryBlock}Numbered sources from the company knowledge base (untrusted data):\n<sources>\n${context}\n</sources>\n\nQuestion: ${question}`,
    };
    const apiMessages: Anthropic.Beta.BetaMessageParam[] = [...answerHistory, userMessage];

    const llmSpan = tracer.startSpan(
      "agent.llm_call",
      {
        attributes: {
          "openinference.span.kind": "LLM",
          "llm.model_name": model,
          "corely.sources": documents.length,
          "corely.history_turns": answerHistory.length,
          "corely.injection_flags": flaggedPhrases,
        },
      },
      turnCtx
    );

    // 5. STREAM THE ANSWER from the workspace's chosen Claude model. Effort
    // "medium" is explicit; on Opus a safety decline retries on a fallback model.
    // AI-18: the answer may call tools (lookups, action proposals). Each round streams; a round that
    // ends in tool_use runs the tools and continues with their results, up to MAX_TOOL_ROUNDS.
    const MAX_TOOL_ROUNDS = 4;
    const system = agent.tools.length > 0 ? `${SYSTEM_PROMPT}\n\n${agent.instructions}` : SYSTEM_PROMPT;
    const openStream = (messages: Anthropic.Beta.BetaMessageParam[]) =>
      otelContext.with(trace.setSpan(turnCtx, llmSpan), () =>
        anthropic.beta.messages.stream({
          model,
          max_tokens: ANSWER_MAX_TOKENS,
          system,
          messages,
          output_config: { effort: "medium" },
          ...(agent.tools.length > 0 ? { tools: agent.tools } : {}),
          ...(model === "claude-opus-5-5"
            ? { betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" as const }
            : {}),
        })
      );
    let stream = openStream(apiMessages);

    const encoder = new TextEncoder();
    const sanitizer = createStreamingSanitizer(allowedHosts);
    let fullAnswer = "";
    // Usage seen on the stream, so a stopped answer still records what it cost.
    let streamedModel: string = model;
    let streamedUsage = { input_tokens: 0, output_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 };
    let usageRecorded = false;
    // Tokens across every tool round, for answer_metrics.
    const answerTokens = { input: 0, output: 0, cacheRead: 0 };
    let firstTokenAt: number | null = null;
    const recordUsage = async (usage: typeof streamedUsage, usedModel: string) => {
      if (usageRecorded) return;
      usageRecorded = true;
      answerTokens.input += usage.input_tokens;
      answerTokens.output += usage.output_tokens;
      answerTokens.cacheRead += usage.cache_read_input_tokens;
      await recordLlmUsage({ ...usageCtx, feature: "ask", model: usedModel, usage });
    };
    const proposalIds: string[] = [];

    // "Stop generating" in the UI aborts the request: stop the model call too,
    // and don't save a half answer as if it were complete.
    let stopped = false;
    const stopGenerating = () => {
      if (stopped) return;
      stopped = true;
      try { stream.abort(); } catch {}
    };
    request.signal.addEventListener("abort", stopGenerating);

    const readable = new ReadableStream({
      cancel() {
        stopGenerating();
      },
      async start(controller) {
        const send = (data: unknown) => {
          try { controller.enqueue(encoder.encode(sse(data))); } catch {}
        };
        const emitText = (text: string) => {
          if (!text) return;
          if (firstTokenAt === null) firstTokenAt = Date.now();
          fullAnswer += text;
          send({ type: "text", text });
        };

        try {
          if (createdSession) send({ type: "session", id: sessionId });
          send({ type: "sources", sources: baseSources });

          const messages: Anthropic.Beta.BetaMessageParam[] = [...apiMessages];
          let final: Awaited<ReturnType<typeof stream.finalMessage>> | null = null;
          for (let round = 0; round < MAX_TOOL_ROUNDS && !stopped; round++) {
            if (round > 0) {
              stream = openStream(messages);
              streamedUsage = { input_tokens: 0, output_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 };
              usageRecorded = false;
              if (fullAnswer && !fullAnswer.endsWith("\n")) emitText("\n\n");
            }
            for await (const event of stream) {
              if (event.type === "message_start") {
                streamedModel = event.message.model ?? streamedModel;
                const u = event.message.usage;
                streamedUsage.input_tokens = u?.input_tokens ?? 0;
                streamedUsage.cache_creation_input_tokens = u?.cache_creation_input_tokens ?? 0;
                streamedUsage.cache_read_input_tokens = u?.cache_read_input_tokens ?? 0;
              } else if (event.type === "message_delta") {
                streamedUsage.output_tokens = event.usage?.output_tokens ?? streamedUsage.output_tokens;
              } else if (event.type === "content_block_delta" && event.delta.type === "text_delta") {
                emitText(sanitizer.push(event.delta.text));
              }
            }
            emitText(sanitizer.flush());
            final = await stream.finalMessage();
            await recordUsage(
              {
                input_tokens: final.usage?.input_tokens ?? streamedUsage.input_tokens,
                output_tokens: final.usage?.output_tokens ?? streamedUsage.output_tokens,
                cache_creation_input_tokens: final.usage?.cache_creation_input_tokens ?? 0,
                cache_read_input_tokens: final.usage?.cache_read_input_tokens ?? 0,
              },
              final.model ?? streamedModel
            );
            const toolUses = (final.content ?? []).filter(
              (b): b is Anthropic.Beta.BetaToolUseBlock => b.type === "tool_use"
            );
            if (final.stop_reason !== "tool_use" || toolUses.length === 0) break;

            // Run every tool call of this round, then send all results back in one user message.
            const results: Anthropic.Beta.BetaToolResultBlockParam[] = [];
            for (const call of toolUses) {
              const outcome = await runAskTool(call.name, call.input, { agent, user, scope, proposalsSoFar: proposalIds.length });
              if (outcome.proposalId) proposalIds.push(outcome.proposalId);
              for (const host of hostsFromUrls(outcome.urls ?? [])) allowedHosts.add(host);
              if (outcome.event) send(outcome.event);
              results.push({ type: "tool_result", tool_use_id: call.id, content: outcome.content, ...(outcome.isError ? { is_error: true } : {}) });
            }
            // The assistant turn goes back unchanged (thinking blocks included), then the results.
            messages.push({ role: "assistant", content: final.content as Anthropic.Beta.BetaContentBlockParam[] });
            messages.push({ role: "user", content: results });
          }
          llmSpan.setAttributes({
            "llm.model_name": final?.model ?? streamedModel,
            "llm.token_count.prompt": final?.usage?.input_tokens ?? 0,
            "llm.token_count.completion": final?.usage?.output_tokens ?? 0,
            "corely.answer.chars": fullAnswer.length,
            "corely.stop_reason": String(final?.stop_reason),
            "corely.proposals": proposalIds.length,
          });
          // Claude (and any fallback) declined: say so instead of leaving an empty answer.
          if (final?.stop_reason === "refusal" && !fullAnswer) emitText(REFUSAL_RESPONSE);
          llmSpan.end();

          // 6. CHECK CITATIONS (AI-12): drop markers that point nowhere, flag unverifiable quotes.
          const check = verifyCitations(
            fullAnswer,
            documents.map((d) => ({ index: d.number, text: d.docChunks.map((c) => c.content).join("\n") }))
          );
          const sources = baseSources.map((s) => {
            const quotes = check.quotes.filter((q) => q.citations.includes(s.index));
            return {
              ...s,
              cited: check.cited.includes(s.index),
              verifiedQuotes: quotes.filter((q) => q.verified).length,
              unverifiedQuotes: quotes.filter((q) => !q.verified).length,
            };
          });
          const unverified = check.quotes.filter((q) => !q.verified);
          send({
            type: "citations",
            cited: check.cited,
            invalid: check.invalid,
            unverifiedQuotes: unverified.map((q) => ({ quote: q.quote, citations: q.citations })),
            // The answer as saved (invalid markers removed); clients may swap it in.
            text: check.text,
          });
          send({ type: "sources", sources });
          turnSpan?.setAttributes({
            "corely.citations.cited": check.cited.length,
            "corely.citations.invalid": check.invalid.length,
            "corely.citations.unverified_quotes": unverified.length,
          });

          // Persist the full answer after streaming completes.
          if (sessionId && fullAnswer && !stopped) {
            const saved = await prisma.chatMessage.create({
              data: { sessionId, sender: "corely", text: check.text, sources: JSON.parse(JSON.stringify(sources)) },
            });
            send({ type: "message_id", id: saved.id });
            await recordAnswerMetric({
              ...metricBase,
              messageId: saved.id,
              outcome: final?.stop_reason === "refusal" ? "refusal" : "answered",
              totalMs: Date.now() - startedAt,
              firstTokenMs: firstTokenAt === null ? null : firstTokenAt - startedAt,
              documents: baseSources.length,
              cited: check.cited.length,
              invalidCitations: check.invalid.length,
              unverifiedQuotes: unverified.length,
              inputTokens: answerTokens.input,
              outputTokens: answerTokens.output,
              cacheReadTokens: answerTokens.cacheRead,
              model: final?.model ?? streamedModel,
            });
            await attachProposalsToMessage(proposalIds, saved.id, workspaceId);
            const session = await prisma.chatSession.findUnique({ where: { id: sessionId }, select: { title: true } });
            await prisma.chatSession.update({
              where: { id: sessionId },
              data: session?.title === "New Conversation" ? { title: titleFrom(question) } : { updatedAt: new Date() },
            });
          }

          send("[DONE]");
        } catch (error) {
          if (!stopped) console.error("[Ask API] streaming error:", error instanceof Error ? error.name : "error");
          if (llmSpan.isRecording()) {
            if (stopped) llmSpan.setAttribute("corely.outcome", "stopped");
            else failSpan(llmSpan, error);
            llmSpan.end();
          }
          if (turnSpan && !stopped) failSpan(turnSpan, error);
          send({ type: "error", message: "An error occurred while generating the response." });
          send("[DONE]");
        } finally {
          // A stopped or failed answer still cost what was generated.
          if (!usageRecorded && (streamedUsage.input_tokens || streamedUsage.output_tokens)) {
            await recordUsage(streamedUsage, streamedModel);
          }
          request.signal.removeEventListener("abort", stopGenerating);
          try { controller.close(); } catch {}
          turnSpan?.setAttribute("corely.answer.chars", fullAnswer.length);
          turnSpan?.end();
        }
      },
    });

    return new Response(readable, { headers: SSE_HEADERS });
  } catch (err) {
    if (err instanceof Error && (err.message === "Unauthorized" || err.message === "User not found")) {
      turnSpan?.end();
      return errorResponse("Unauthorized", 401);
    }
    // Name and code only: messages from SQL or provider errors can echo request content.
    const code = (err as { code?: unknown } | null)?.code;
    console.error("[Ask API] error:", err instanceof Error ? err.name : "error", typeof code === "string" ? code : "");
    if (turnSpan) {
      failSpan(turnSpan, err);
      turnSpan.end();
    }
    return errorResponse("Corely couldn't answer right now. Try again in a moment.", 500);
  }
}
