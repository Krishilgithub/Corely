# 68 · Guided first run on Home

Date: 2026-12-05. From the "Next" phase of the product roadmap: get a new team to a cited answer in under 10 minutes.

## What we built

- **Home leads with the guide until the first sync finishes.** Before, Home switched to the full dashboard (all zero
  tiles) as soon as one source was connected. Now the welcome hero and Getting started stay on top until a source has
  finished a sync or a document is indexed ([DashboardClient.tsx](../app/dashboard/DashboardClient.tsx), and the phone
  layout in [MobileHome.tsx](../app/dashboard/components/home/MobileHome.tsx)).
- **Live indexing progress** ([FirstRunNext.tsx](../app/dashboard/components/home/FirstRunNext.tsx)): while "Finish a
  first sync" is the current step, a panel under the checklist lists each source ("Indexing, 38 items so far",
  "Waiting to start", "Indexed 42 items", or the error). It reads `GET /api/sources` every 4 seconds for up to
  20 minutes and refreshes Home when the first source finishes.
- **Questions from your own documents** ([lib/first-run.ts](../lib/first-run.ts)): the Ask box suggestions start with
  questions written from the 40 most recently updated documents the user may open (`documentAclWhere`, indexed only),
  worded for the tool (tracker issue, chat channel, email, meeting, ticket, CRM record) or the title ("Decision log" →
  "What was decided in …?"). One per source in turn, no repeated titles, then the old tool and general questions.
  The chips are labelled "From your documents". On phones the guide panel repeats them, because the phone chip row
  scrolls sideways and shows one at a time.
- Step order is now connect, sync, ask, invite, project, and the sync step no longer says syncs only run when you press
  Sync now (OAuth callbacks queue the first sync themselves).

## Decisions

- No LLM call for the questions: titles plus a few templates are instant, free, and can't invent a document.
- Polling instead of server-sent events: one cheap request every 4 seconds for a few minutes, only on Home, only during
  the first run.

## Still open

- Time to first answer isn't recorded yet; the answer quality work can add it next to latency.
- The invite and project steps are still plain links.
