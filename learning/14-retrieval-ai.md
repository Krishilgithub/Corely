# 14 · Retrieval quality and the AI core

Wave 1, agent A5. Gaps: AI-06, AI-07, AI-08, AI-10, AI-12, AI-13, AI-16, AI-17, and the `/api/ask` part of ENT-05.

## What we built

- **Hybrid retrieval** ([`lib/retrieval/hybrid.ts`](../lib/retrieval/hybrid.ts)): three retrievers run in parallel, all limited to the caller's visible sources ([`scope.ts`](../lib/retrieval/scope.ts) → `getVisibleSourceIds`) plus an optional project or source filter:
  pgvector cosine (top 40), Postgres full-text (`to_tsvector('english', content)`, OR-query ranked by `ts_rank_cd`), and exact identifiers (`PLAT-412`, `ERR_CONN_RESET`, `config.prod.ts`, quoted phrases) via `ILIKE` on a pg_trgm index.
  They are fused with Reciprocal Rank Fusion, filtered by an adaptive threshold, optionally reranked by Claude Haiku, then diversified with MMR and a per-document cap ([`fusion.ts`](../lib/retrieval/fusion.ts)). Used by `/api/ask` and `/api/search`.
- **Indexes**: [`prisma/sql/020_search.sql`](../prisma/sql/020_search.sql) (GIN FTS expression index, GIN trigram index, workspace/source btree, chat analytics indexes). Applied to `corely` and `corely_test`.
- **Conversation-aware retrieval** ([`rewrite.ts`](../lib/retrieval/rewrite.ts)): token-budgeted history, current question excluded by id, old `[n]` markers stripped; follow-ups rewritten into standalone queries by Haiku.
- **Prompt-injection defence** ([`lib/prompt-safety.ts`](../lib/prompt-safety.ts)): every source in `<source id=n …>` blocks whose tags can't be forged, instruction-like phrases replaced with `[removed: instruction-like text]`, images removed and links to non-source hosts defanged, memories labelled `trust="member_recorded" | "extracted_from_source"`, security rules in the system prompt, and a streaming filter on the model's answer.
- **Citations** ([`citations.ts`](../lib/retrieval/citations.ts)): one number per document; after streaming, invalid `[n]` are removed from the saved answer and quotes are checked against the cited source. New SSE event `citations` and a second `sources` event with `cited / verifiedQuotes / unverifiedQuotes`. Old fields are unchanged.
- **Freshness**: `freshnessReferenceDate` in [`lib/freshness.ts`](../lib/freshness.ts): chunk `sourceUpdatedAt` → document `sourceUpdatedAt` → `updatedAt` → chunk `createdAt`.
- **Chunker** ([`modules/ai/chunker.ts`](../modules/ai/chunker.ts), [`tokens.ts`](../modules/ai/tokens.ts)): blocks (headings, paragraphs, code, lists, tables, quotes), ~400 approximate tokens per chunk, sentence overlap, `[Title › H1 › H2]` prefix, `metadata.headings`. Same `chunkText` signature.
- **Usage and budgets** ([`lib/usage.ts`](../lib/usage.ts), prices in [`lib/llm-models.ts`](../lib/llm-models.ts)): every Claude call in ask/rewrite/rerank writes `LlmUsage`; `checkBudget` against `workspace.settings.llmMonthlyBudgetUsd` (calendar month, UTC); `/api/ask` returns **402** when the budget is used up. `/api/usage` and `/api/analytics` count questions (user messages), active users (activity in the period), storage via SQL, helpful rate, and spend (shown only to `billing:manage` / `settings:manage`).
- **ENT-05 in /api/ask**: continuing a session goes through `findWritableChat` (lib/chat-access.ts): owner only (ownerless legacy chats: admins). `newSession: true` creates a `private` session owned by the caller and emits `{type:"session", id}`.
- **No prompt or answer text in logs or spans**: spans now carry ids, counts, scores and models only.

## Decisions

- **RRF instead of score blending.** Cosine similarity and `ts_rank_cd` are on different scales; RRF needs only ranks and is robust. k = 60. Identifier hits get weight 1.2.
- **Eligibility instead of a fixed 0.55.** A chunk is used when its vector similarity clears an adaptive cutoff (`max(0.25, min(top − 0.15, top × 0.75))`, at most 0.5), or it contains every query term, or it matches an exact identifier. With no match above 0.25 and no keyword evidence we answer "no knowledge". 0.55 dropped good matches from text-embedding-3-small; 0.4 in search let noise in.
- **OR-ranked FTS, AND as evidence.** `websearch_to_tsquery` (AND) is too strict for a ranked list from a natural question, so ranking uses an OR of the question's lexemes and the AND match only decides keyword-only eligibility.
- **MMR on word overlap, not embeddings.** Saves fetching 40 × 1536 floats; a same-document penalty plus a hard cap (3 per document in ask, 2 in search) does most of the work.
- **Rerank only in ask, budget-aware.** Haiku reads the top 24 (≈220 tokens each). Skipped without `ANTHROPIC_API_KEY`, at ≥ 90 % of the monthly budget, or with `CORELY_RERANK=off`. Passages scored < 2 are dropped; final score = 0.6 × rerank + 0.4 × fused. Any failure keeps the fused order.
- **Citations verified after streaming.** We can't un-send streamed text, so the saved answer is the corrected one, and a `citations` event (with the corrected `text`) lets the client swap it in.
- **Streaming link filter holds incomplete constructs.** Text from an unclosed `[`/`![`/`<` is held until it completes (nested brackets tracked; >2000 chars → the `[` is escaped), so two deltas can't combine into a forbidden link.
- **Answer `max_tokens` 16 000** (was 64 000): enough for adaptive thinking plus a long answer.
- **inputTokens = uncached + cache read + cache write**; cost uses the cache prices. Haiku 5.5 cache-read price is an estimate (0.05 ×, like Opus/Sonnet 5.5).

## Gotchas

- The FTS index is an expression index: queries must use exactly `to_tsvector('english', content)` or Postgres ignores it.
- `pg_trgm` LIKE patterns need `%`, `_` and `\` escaped (`likePattern`).
- Embedding failures (missing OpenAI key) no longer fail the request: retrieval falls back to keyword search and logs only the error name.
- Next.js route files can only export route handlers/config; helpers live in lib.
- `RISKY_HTML` must not strip `<source>` tags: the delimiter rule flags them instead, so the count of neutralised phrases stays honest.
- MMR with min-max normalisation pushed the weakest candidate to 0 and let near-duplicates win; we normalise by the best score instead.

## How to test it

```bash
npx vitest run lib/retrieval lib/prompt-safety.test.ts lib/llm-models.test.ts modules/ai
TEST_DATABASE_URL=postgresql://postgres@localhost:5433/corely_test DATABASE_URL=postgresql://postgres@localhost:5433/corely_test \
  npx vitest run lib/usage.test.ts lib/retrieval/hybrid.test.ts app/api/ask/route.test.ts
psql -h /tmp -p 5433 -U postgres -d corely -f prisma/sql/020_search.sql   # idempotent
```

The DB tests cover scoping (hidden sources, other workspaces), the per-document cap, identifier and keyword-only matches, no-knowledge, embedding-failure fallback, project filter, rerank on/off, session ownership, the 402 budget stop, usage rows and the hardened prompt.
By hand: set `{"llmMonthlyBudgetUsd": 0.01}` in a workspace's settings, ask a question → 402 with a clear message.

## Still open

- **Owner**: `ANTHROPIC_API_KEY` (answers, rewrite, rerank) and `OPENAI_API_KEY` (embeddings) in Vercel. Optional env: `CORELY_RETRIEVAL_MODEL` (default `claude-haiku-5-5`), `CORELY_RERANK=off`. A UI to set `llmMonthlyBudgetUsd` (Settings → AI) and decide a default budget per plan.
- **Schema**: `LlmUsage` has no cache-token, latency or request-id columns; p95 latency and cache hit rate need them.
- **Other areas**: memory extraction (lib/project-memory.ts) and insights should call `recordLlmUsage` and `checkBudget`; the ingestion pipeline should store `chunk.metadata.headings` from `chunkText` and per-chunk `sourceUpdatedAt`; AskMain should render no images and only allow source-host links (`components.img`, `urlTransform`) as a second line of defence, use the `citations` event to swap in the corrected text, handle 402, and could pass `newSession: true` instead of creating chats separately.
- Tuning: the threshold constants are a starting point; log retrieval scores against thumbs-up/down to tune them.
