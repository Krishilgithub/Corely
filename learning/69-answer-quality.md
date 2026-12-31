# 69 · Answer quality loop

Date: 2026-12-05. From the "Next" phase of the product roadmap: know whether Ask Noviant's answers are fast, well
cited and helpful, and whether bad answers come from search or from the answer itself.

## What we built

- **One row per saved answer** in a new `answer_metrics` table ([schema.prisma](../prisma/schema.prisma),
  [lib/answer-metrics.ts](../lib/answer-metrics.ts)): outcome (answered, no_knowledge, refusal), total and
  first-words time, retrieval time and best fused score, passages and documents found, citations (good, pointing
  nowhere, quotes not found in the source), tokens and prompt cache reads, model, whether the follow-up was rewritten
  and whether search fell back to keywords. Numbers only, never question or answer text. Rows cascade with their
  message and workspace.
- **Recorded in /api/ask** ([route.ts](../app/api/ask/route.ts)) after the answer is saved, for real answers and for
  "nothing found". A failed insert is logged and dropped, so recording can never break an answer.
- **Settings → Answer quality** ([AnswerQualityTab.tsx](../app/dashboard/settings/components/AnswerQualityTab.tsx),
  `GET /api/answer-quality?days=7|30|90`, needs `settings:manage`): a KPI strip (answers, rated helpful, answers with
  citations, p95 time to answer), "Ratings and search strength" (mean top score behind helpful vs unhelpful answers,
  with one sentence on what the gap suggests once three answers are rated each way), and rows for nothing found,
  prompt cache hits and keyword-only searches.
- **Golden questions in CI** ([golden-set.ts](../lib/retrieval/golden-set.ts), [golden.test.ts](../lib/retrieval/golden.test.ts)):
  11 fictional documents and 13 questions with the document each should find. The DB test runs keyword retrieval and
  fails if mean reciprocal rank drops under 0.8 or the right document leaves the top 3. Today: MRR 1.000.

## Decisions

- Until `answer_metrics` exists in a database, recording is skipped and the page says "Not measured yet". The app can
  deploy before the table is created.
- The helpful vs unhelpful comparison uses the thumbs already stored on `chat_messages.feedback`, so no new rating UI.
- The golden set runs keyword-only so CI needs no embedding key; vector search is covered by the same fusion code.

## Still open

- Create the table in production (additive: one `CREATE TABLE`, two indexes, two foreign keys, RLS on).
- A daily trend chart: `summarizeQuality` already returns `daily` points; the page doesn't draw them yet.
