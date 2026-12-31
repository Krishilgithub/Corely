# 71 · Settings → Adoption

Date: 2026-12-05. From the roadmap's "Later" list: show the buyer that people use Noviant, and tell admins which
sources to add.

## What we built

- [lib/adoption.ts](../lib/adoption.ts) and `GET /api/adoption?days=7|30|90` (needs `settings:manage`), shown in
  [AdoptionTab.tsx](../app/dashboard/settings/components/AdoptionTab.tsx):
  - **KPI strip**: people asking (of active members), questions, share answered (not "nothing found"), sources
    that appear in answers.
  - **Use by team**: members asking, questions and last question per team; people in two teams count in both,
    people in none are under "No team".
  - **Questions Noviant couldn't answer**: the question before each "nothing found" answer (Ask and bots), grouped
    by wording, most repeated first.
  - **Knowledge gaps**: words that recur in two or more of those questions, without filler words.
  - **Sources in answers**: how many answers drew on each source (from `chat_messages.sources[].sourceId`), with
    sources that were never used.
- No schema change: everything comes from `chat_messages`, `chat_sessions`, teams and sources.

## Decisions

- **Private chats stay private.** Question text and knowledge-gap words come only from conversations shared with the
  workspace. Unanswered questions in private chats are counted ("Plus 3 in private chats"), never quoted. A DB test
  checks that private wording never appears in the response.
- Sources are limited to the ones the viewing admin can read (`getDocumentAccessContext`), so a colleague's private
  mailbox doesn't show up by name.
- "Nothing found" is detected by the saved answer's opening sentence, so it works before the `answer_metrics` table
  exists. If that wording changes in `app/api/ask/route.ts` or `lib/bots/answer.ts`, update `lib/adoption.ts` too.
