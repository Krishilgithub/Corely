# 31 · Organisational memory, insights, digests and the learning loop (Wave 3, C7)

Closes AI-09 (org memory), AI-05 (content insights), AI-15 (project matching and summaries), plus the
feedback learning loop, weekly/daily digests and stale-knowledge alerts.

## What we built

- **Automatic memory** — [`lib/memory/extract.ts`](../lib/memory/extract.ts). The `source.synced` handler
  ([`lib/jobs/register/memory-insights.ts`](../lib/jobs/register/memory-insights.ts)) queues `memory.process`
  for the documents that run changed (`indexedAt >= startedAt`), 10 per job. Per document: budget check →
  small model triage ("anything worth remembering?") → main model extraction (decision / fact / risk /
  commitment / milestone / question, each with a topic, date, confidence) → clean → reconcile with what
  the document said before → embed → supersede → `memory.created`.
- **Supersede and history** — a decision on the same topic (topic badge match, or embedding similarity
  ≥ 0.86) from another document is compared by date; the older becomes `status=superseded`,
  `supersededBy=<newer>`. `GET /api/memory/:id/history` walks the chain plus same-topic decisions.
- **Retrieval for Ask** — `searchMemories(scope, query, opts)` and `formatMemoriesForPrompt()` in
  [`lib/memory/search.ts`](../lib/memory/search.ts): vector search (HNSW on `org_memories.embedding`) with a
  keyword fallback, ACL-filtered, active-only by default, labelled `member_recorded` / `extracted_from_source`.
- **Memory access** — [`lib/memory/access.ts`](../lib/memory/access.ts): private memories only for their
  author; extracted ones only if the reader can open the source document (source visibility + document
  ACL). Used by every memory route, project memory, digests and search.
- **Snapshots** — `MemorySnapshot.content` now freezes the memory everyone can see; `GET
  /api/memory/snapshots/:id?compare=current|<id>` returns added / removed / changed.
- **Content insights** — [`lib/insights/`](../lib/insights): deterministic stale-knowledge checks (documents
  answers keep citing that haven't changed in N days; superseded decisions whose documents are still cited)
  + one main-model pass over recent memory and documents (blockers, risks, contradictions, decisions,
  trends). Upsert by fingerprint, `insight.created` for high/critical, dismiss per user, resolve per
  workspace. The old rule-based checks stay as "Workspace health" (`/api/insights`).
- **Digest** — [`lib/digest/`](../lib/digest): per-user preferences in `User.preferences.digest`
  (weekly/daily/off + sections), `digest.dispatch` daily at 07:40 UTC queues `digest.send`, which builds the
  person's digest from what they can see, emails it (HTML + text, signed unsubscribe link) and adds a
  notification. Profile → General → Digest has Preview and "Send me a preview".
- **Projects (AI-15)** — [`lib/project-matching.ts`](../lib/project-matching.ts): incremental matching of
  changed documents (links, rules in memory, embedding similarity; borderline similarity asks the small
  model; AI only ever suggests). Project summaries: [`lib/memory/project-summary.ts`](../lib/memory/project-summary.ts),
  queued per project (debounced) when its documents change; `POST /api/projects/:id/refresh/summary`.
- **Learning loop** — [`lib/memory/feedback.ts`](../lib/memory/feedback.ts): feedback (+ reason) on an answer
  emits `chat.feedback`; the handler recomputes `Document.feedbackScore` of the cited documents.
  `feedbackBoost(documentIds)` gives retrieval a multiplier in [0.85, 1.15].

## Decisions

- **Insight ACLs: workspace-wide insights from everyone-visible content only.** The `Insight` table has no
  user column, and per-user generation multiplies cost by head count. Inputs are limited to sources shared
  with everyone, documents not restricted in their tool, and non-private memories; listing still re-checks
  evidence per viewer and hides an insight whose evidence they can't open. Project summaries and memory
  snapshots use the same rule (everyone sees them).
- **Topic stored as a badge** (`topic:<topic>`), hidden from tags in the API/UI. No `topic` column exists;
  a column would be cleaner (owner decision, see Still open).
- **Feedback score recomputed, not incremented**: exact, idempotent on changed/cleared ratings, decays by
  itself (30-day half-life, 180-day window, saturates at ±1). Written with raw SQL so `documents.updated_at`
  doesn't move (other features read it as "changed").
- **Two models**: `CORELY_MEMORY_CLASSIFIER_MODEL` (default claude-haiku-5-5) for triage, project-match
  confirmation and summaries; `CORELY_MEMORY_MODEL` (default claude-opus-5-5, effort low/medium) for
  extraction and insights. Structured output via `messages.parse` + Zod; all content wrapped by
  `untrustedBlock` (prompt-safety) and `UNTRUSTED_CONTENT_RULES` appended.
- **Cost caps per feature** on top of the workspace LLM budget: `memoryMonthlyCapUsd` / `insightsMonthlyCapUsd`
  in workspace settings, or env `MEMORY_MONTHLY_CAP_USD` (25) / `INSIGHTS_MONTHLY_CAP_USD` (10); 0 turns off.
- **Unsubscribe GET shows a confirm page, POST unsubscribes**, so mail scanners that pre-fetch links don't
  unsubscribe people. Token = HMAC of the user id with `DIGEST_TOKEN_SECRET` (or a key derived from `JWT_SECRET`).
- **Extracted memories die with their document**: trigger `trg_documents_delete_memories`
  ([`prisma/sql/080_memory.sql`](../prisma/sql/080_memory.sql)). The FK is `SET NULL`, which would otherwise
  turn a memory from a private mailbox into an unattributed, everyone-visible one.

## Gotchas

- `documents.updated_at` moves on every sync (the pipeline rewrites descriptive fields), so staleness uses
  `source_updated_at`, then `indexed_at`.
- The shared dev server kept a Prisma client generated before the Wave 3 schema: `prisma.insight` was
  undefined and new OrgMemory fields failed validation (500s). Screenshots were taken with API responses
  produced by the real handlers against the QA DB (fixtures) until the server restarts.
- `lib/jobs/source-sync.ts` still queues `projects.refresh` after every sync. It now calls the incremental
  `refreshWorkspaceProjects` (documents indexed in the last 2 hours) and a backlog-only extraction
  (documents older than 30 minutes), so it doesn't double the model calls of the event path.

## How to test it

```
TEST_DATABASE_URL=postgresql://postgres@localhost:5433/corely_test DATABASE_URL=postgresql://postgres@localhost:5433/corely_test \
  npx vitest run lib/memory lib/insights lib/digest lib/project-matching.test.ts app/api/memory app/api/chats
```
With `ANTHROPIC_API_KEY` + `OPENAI_API_KEY`: sync a source, run the job runner (`/api/cron/run`), then open
Memory (status filter, decision history, snapshots), Insights → "Found in your content" (Find insights now),
Profile → Digest → Preview / Send me a preview, a project's Overview (Summary → Refresh).

## Still open

- **Owner**: `ANTHROPIC_API_KEY`, `OPENAI_API_KEY` (memory embeddings), an email provider (`EMAIL_PROVIDER` +
  `RESEND_API_KEY`/SMTP) for digests, and `DIGEST_TOKEN_SECRET` (recommended; falls back to a key derived from `JWT_SECRET`).
- **Ask must call the memory retriever** (C6 owns `/api/ask`): `formatMemoriesForPrompt(await searchMemories(scope, question, { projectId, embedding }), allowedHosts)`
  in place of the project-only memory block. Retrieval should apply `feedbackBoost()`.
- **Desktop Home** needs `<HomeInsightsCard variant="panel" />` in `app/dashboard/DashboardClient.tsx`; the
  workspace-signals "View all" link should point to `/dashboard/insights?view=health`.
- Schema wishes: `OrgMemory.topic` (instead of the badge), `Insight.userId` if per-user insights are wanted,
  a `List-Unsubscribe` header option in `lib/email`.
