# Corely UI Build Status

Updated 2026-11-29, after the UI build on branch `claude/lucid-brown-fe5vnq`. It tracks the UI gaps in [UI_GAPS.md](UI_GAPS.md).

## How it was checked

- `tsc --noEmit`, `eslint app components lib` and `next build` all pass.
- The production build ran against a local Postgres database with seeded data: 5 users, 5 sources (one failing, one never synced), 34 documents, projects, memory, chats, teams, notifications and an audit log.
- Each screen below was visited after a real login at 1440px in light mode and at 390px in dark mode. That covers 16 screens per width. No screen had a console error, a failed API call or sideways scrolling.
- These interactions were tested in the browser:
  - wrong-password inline error
  - command palette
  - notifications popover
  - delete confirmation and Escape
  - OAuth error toast with the URL cleaned up
  - source catalog
- Ask and knowledge search could not be tried end to end. They need OpenAI and Anthropic keys, which were not available locally.

## UI gaps

| Gap | Status | What changed |
|---|---|---|
| UI-01 Integrations missing from Sources | Closed | GitHub can be connected. The catalog is grouped by category. Jira, Confluence, HubSpot, Salesforce, Microsoft 365 and WhatsApp Business are listed as "Not available yet", with no connect button. The connectors themselves are still backend work (CON-19). |
| UI-03 Citation previews | Closed | Citations carry a snippet, source, freshness and a link to the real document, shown in a hover/focus preview card. |
| UI-04 Workflows placeholder | Honest, not built | Now "Automations (Preview)": saved definitions with a banner saying they don't run. There is still no execution engine (AI-03). |
| UI-05 No admin console | Closed | Settings > Members can change a person's role and remove them, with guards and audit rows. There is a read-only roles panel. A single "Not available yet" card covers SSO, SCIM and 2FA. |
| UI-06 Permission gating | Closed | Admin and write actions are hidden or explained when the person lacks the permission. |
| UI-07 Source access settings | Closed | "Who can see this source" works for every source type. Drive has a folder picker and GitHub a repo picker. |
| UI-08 Silent OAuth errors | Closed | Callbacks redirect with `?connected=` or `?error=`, and Sources shows a toast. |
| UI-09 Two Cmd+K surfaces | Closed | One palette for knowledge search, Ask, pages and actions. |
| UI-10 Notifications | Closed | New `/dashboard/notifications` page with filters, pagination, mark read and deep links. |
| UI-11 Onboarding | Closed | A getting-started checklist built from real data. |
| UI-12 Ask from Home | Closed | Ask box with suggested questions that opens `/dashboard/ask-corely?q=`. |
| UI-13 "AI-generated" insights | Closed | Renamed "Workspace signals" (rule-based). Each signal links to where it gets fixed. |
| UI-14 Error vs empty states | Closed | `ErrorState` with retry on every screen. |
| UI-15 Destructive actions | Closed | `useConfirm` names the action and its consequence, with a toast on failure. |
| UI-16 Unpaginated lists | Closed | Chats, memory, notifications, audit log and documents are paginated. |
| UI-17 "Coming soon" controls | Closed | Dead controls are removed. Each relevant tab has one "Not available yet" card. |
| UI-18 Login errors and Remember me | Closed | Errors show inline. "Remember me" is removed, and the default `password123` is gone. |
| UI-19 Preferences never applied | Closed | Language, timezone and digest settings are removed. |
| UI-20 Memory mixed with documents | Closed | Memory holds org memory only. Rows show real authors and sources instead of a stock avatar. |
| UI-21 Error page claims | Closed | Honest error page, dashboard 404 and a catch-all route. |
| UI-22 Keyboard and screen readers | Closed | No clickable divs or rows. Switches have `role=switch`, nav links have `aria-current`, and sortable headers have `aria-sort`. |
| UI-23 Modal semantics | Closed | Every modal uses the shared `Dialog` (focus trap, Escape, focus return). Only the topmost dialog handles Escape. |
| UI-24 Design-system drift | Closed | One toast system (sonner). Shared foundation in `components/ui/{dialog,confirm,feedback}.tsx` and `lib/client-api.ts`. |
| UI-25 Duplicate polling | Closed | One poller per resource. It runs only while something is syncing and pauses when the tab is hidden. |
| UI-26 Teams management | Closed | Add members to a team, edit the team, and remove members with confirmation. There is no invite model, so there's no pending-invite list. |
| UI-27 Ask controls | Closed | Stop, regenerate and source scoping. No feedback reason, because storing it needs a schema change. |
| UI-28 / ENT-19 Website claims | Closed | SOC 2, SSO/SAML, VPC, E2E, autonomous agents, fake stats and the fake changelog are removed. Planned items are labelled as roadmap. |
| UI-29 Popovers on small phones | Closed | All popovers fit 375px. |
| UI-30 API envelopes | Closed in the UI | `apiFetch` normalises response shapes. Routes still differ on the server. |

## Still open (backend or product decisions, not UI)

These came up during the build. They need API or schema work, or a decision from you.

1. **Security, fix first:**
   - `GET /api/documents` returns every document's raw content to any member (ENT-03).
   - Login sets a password on accounts that have none (ENT-06).
   - The OAuth `state` doubles as a session token (ENT-01).
   - Connect, upload and `POST /api/documents` don't check `sources:write` (ENT-12).
2. **Per-user privacy:**
   - Chat sessions are shared across the workspace (ENT-05).
   - Read state for broadcast notifications is shared.
   - Both need a `userId` column.
3. **Removing a member deletes their account.** Each user belongs to exactly one workspace (ENT-31). Removal is refused while they still own sources.
4. **Not built:**
   - workflow execution (AI-03)
   - API key authentication (ENT-11)
   - SSO/SCIM/2FA (ENT-07)
   - scheduled sync (CON-04)
   - the new connectors (CON-19)
   - dismissable signals and feedback reasons (schema)
5. **Housekeeping:**
   - There is no `middleware.ts` auth redirect; the client handles it.
   - The `/api/sources/*/connect` routes return JSON errors instead of redirecting with `?error=`.
6. **Confirm:** `support@corely.ai` is now the only contact address on the website. Make sure someone reads that inbox.
