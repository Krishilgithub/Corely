# 70 · "Ask about this" from Sources, Memory and Insights

Date: 2026-12-05. From the roadmap: one click from something you're looking at to a cited answer about it.

## What we built

- [lib/ask-links.ts](../lib/ask-links.ts): `askHref(question, { sourceId })` plus question writers worded per item:
  a source ("What's new in Linear – Platform this week?"), a memory (decisions ask why and whether anything
  changed, risks ask what is being done, a title that is already a question is asked as it is), and a content
  insight (blockers ask what would unblock them, contradictions ask which version is current, and so on).
- **Sources**: "Ask about this source" in each card's menu and the phone action sheet, shown once the source has
  indexed something. It opens Ask Corely limited to that source.
- **Memory**: "Ask about this" in the memory dialog footer.
- **Insights**: "Ask Corely" on each insight card.
- **Ask page** ([page.tsx](../app/dashboard/ask-corely/page.tsx), [AskMain.tsx](../app/dashboard/ask-corely/components/AskMain.tsx)):
  `?q=…&source=<id>[,<id>]` sends the question limited to those sources and shows them as the composer's filter
  chips, so follow-up questions stay on the same sources. Ids the user can't read are dropped by `/api/sources` and
  ignored by `/api/ask`.

## Decisions

- Projects already have their own Ask tab limited to the project, so no new link there.
- Questions are templates, not an LLM call: instant, free, and they quote the item's own title.
