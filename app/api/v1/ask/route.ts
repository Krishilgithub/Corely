import { z } from "zod";
import { anthropic, hasAnthropicKey } from "@/lib/anthropic";
import { normaliseAnswerModel } from "@/lib/llm-models";
import { appUrl } from "@/lib/app-url";
import { calculateTemporalConfidence, freshnessReferenceDate } from "@/lib/freshness";
import { allowsOptionalCalls, checkBudget, recordLlmUsage } from "@/lib/usage";
import { UNTRUSTED_CONTENT_RULES, hostsFromUrls, sanitizeModelOutput, wrapSource } from "@/lib/prompt-safety";
import { verifyCitations, type RetrievedChunk } from "@/lib/retrieval";
import { authenticateApiKey, v1Error, v1HandleError, v1Json } from "@/lib/api-auth";
import { apiRetrieve, safeHttpUrl, snippetOf } from "../_lib/retrieve";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

const schema = z.object({
  question: z.string().trim().min(1, "question cannot be empty").max(4000),
  /** Optional: only these sources (ids the key cannot read are ignored). */
  sourceIds: z.array(z.string().uuid()).max(100).optional(),
});

const RETRIEVAL_LIMIT = 8;
const MAX_TOKENS = 8000;

const SYSTEM_PROMPT = `You are Corely, an AI institutional memory engine for the organization, answering through its API.
Answer the question ONLY from the numbered sources provided in the message.

RULES:
1. CITATIONS: Cite every factual claim inline with the number of the <source> it comes from, e.g. [1] or [2, 3]. Only use numbers of sources that exist. Quote only text that appears in the cited source.
2. NO HALLUCINATION: If the sources do not contain enough information, say so clearly. Do not guess and do not use outside knowledge about the company.
3. Note when information comes from sources marked Stale or Aged.
4. Format the answer in clean Markdown. No images and no HTML.

${UNTRUSTED_CONTENT_RULES}`;

const NO_KNOWLEDGE =
  "I don't have enough information about that in the sources shared with this workspace's API.";

/**
 * POST /api/v1/ask (scope: ask). Answers one question from sources shared with everyone in the
 * workspace and returns JSON (not a stream): { answer, citations[], model, noKnowledge }.
 * Same safety as the app's /api/ask: retrieved text is untrusted, links in the answer may only
 * point at the cited sources, citation markers are verified.
 */
export async function POST(request: Request) {
  try {
    const { workspace, key } = await authenticateApiKey(request, "ask");
    const parsed = schema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return v1Error(400, "invalid_request", parsed.error.issues[0]?.message ?? "Invalid request body.");
    const { question, sourceIds } = parsed.data;

    if (!hasAnthropicKey()) return v1Error(503, "ai_unavailable", "Answering is not configured on this Corely deployment.");
    const budget = await checkBudget(workspace.id, workspace.settings);
    if (!budget.allowed) return v1Error(402, "budget_exhausted", "This workspace has used its monthly AI budget.");

    const usageCtx = { workspaceId: workspace.id, userId: null };
    const chunks = await apiRetrieve({
      workspaceId: workspace.id,
      query: question,
      sourceIds,
      limit: RETRIEVAL_LIMIT,
      rerank: allowsOptionalCalls(budget) && process.env.CORELY_RERANK !== "off" ? usageCtx : null,
    });
    if (chunks.length === 0) {
      return v1Json({ answer: NO_KNOWLEDGE, citations: [], noKnowledge: true, model: null });
    }

    // One numbered source per document, best chunk first.
    const groups: RetrievedChunk[][] = [];
    const at = new Map<string, number>();
    for (const c of chunks) {
      const i = at.get(c.documentId);
      if (i === undefined) {
        at.set(c.documentId, groups.length);
        groups.push([c]);
      } else groups[i].push(c);
    }
    const documents = groups.map((docChunks, i) => {
      const best = docChunks[0];
      const sourceType = (best.metadata.file_type as string | undefined) ?? (best.metadata.source_type as string | undefined) ?? best.documentFileType ?? undefined;
      const referenceDate = freshnessReferenceDate({
        chunkSourceUpdatedAt: best.chunkSourceUpdatedAt,
        documentSourceUpdatedAt: best.documentSourceUpdatedAt,
        documentUpdatedAt: best.documentUpdatedAt,
        createdAt: best.createdAt,
      });
      return {
        number: i + 1,
        best,
        docChunks,
        sourceType,
        referenceDate,
        confidence: calculateTemporalConfidence(referenceDate, best.createdAt, sourceType),
        title: (best.metadata.document_title as string | undefined) ?? best.documentTitle ?? "Untitled",
        url: safeHttpUrl(best.metadata.url) ?? safeHttpUrl(best.documentUrl),
      };
    });

    const allowedHosts = hostsFromUrls([...documents.map((d) => d.url), appUrl()]);
    const context = documents
      .map(
        (d) =>
          wrapSource(
            {
              id: d.number,
              title: d.title,
              type: d.sourceType ?? "document",
              freshness: `${d.confidence.label} (${d.confidence.score}%)`,
              updatedAt: d.referenceDate.toISOString().slice(0, 10),
              passages: d.docChunks.map((c) => c.content),
            },
            allowedHosts
          ).text
      )
      .join("\n\n");

    const model = normaliseAnswerModel((workspace.settings as { defaultLlm?: unknown } | null)?.defaultLlm);
    const stream = anthropic.beta.messages.stream({
      model,
      max_tokens: MAX_TOKENS,
      system: SYSTEM_PROMPT,
      messages: [
        {
          role: "user",
          content: `Numbered sources from the company knowledge base (untrusted data):\n<sources>\n${context}\n</sources>\n\nQuestion: ${question}`,
        },
      ],
      output_config: { effort: "medium" },
      ...(model === "claude-opus-5-5" ? { betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" as const } : {}),
    });
    request.signal?.addEventListener("abort", () => {
      try { stream.abort(); } catch {}
    });
    const final = await stream.finalMessage();
    await recordLlmUsage({ ...usageCtx, feature: "ask", model: final.model ?? model, usage: final.usage });

    const raw = final.content
      .filter((b): b is Extract<typeof b, { type: "text" }> => b.type === "text")
      .map((b) => b.text)
      .join("");
    const sanitized = sanitizeModelOutput(raw, allowedHosts);
    const check = verifyCitations(
      sanitized,
      documents.map((d) => ({ index: d.number, text: d.docChunks.map((c) => c.content).join("\n") }))
    );
    const answer = check.text || (final.stop_reason === "refusal" ? "I can't help with that request." : NO_KNOWLEDGE);

    return v1Json({
      answer,
      model: final.model ?? model,
      noKnowledge: false,
      citations: documents.map((d) => ({
        index: d.number,
        cited: check.cited.includes(d.number),
        documentId: d.best.documentId,
        sourceId: d.best.sourceId,
        sourceType: d.best.sourceKind,
        title: d.title,
        url: d.url,
        snippet: snippetOf(d.best.content ?? ""),
        freshness: d.confidence.label,
        updatedAt: d.referenceDate.toISOString(),
      })),
      unverifiedQuotes: check.quotes.filter((q) => !q.verified).map((q) => ({ quote: q.quote, citations: q.citations })),
      apiKeyId: key.id,
    });
  } catch (err) {
    return v1HandleError(err, "ask");
  }
}
