# 63 · Design pass: Projects, Teams, Automations, Approvals, Notifications (Wave 5)

## What we built

- **Shared people avatars** ([AvatarStack.tsx](../app/dashboard/teams/components/AvatarStack.tsx),
  [avatar-utils.ts](../app/dashboard/teams/components/avatar-utils.ts), [avatar-stack.css](../app/dashboard/teams/avatar-stack.css)):
  round initials avatars tinted from the name (brand, brand-alt, success, warning, info, neutral tokens) and an
  overlapping stack with "+N". Used by Teams, Projects, Automations and Approvals.
- **Projects** ([page.tsx](../app/dashboard/projects/page.tsx)): `StatTile` KPIs with factual notes; table with status +
  phase, owner avatar, source logos (+N), a Knowledge column (memories / documents), a Timeline column (due date and the
  share of the *time* between start and target that has passed, from `projectTimeline` in
  [types.ts](../app/dashboard/projects/types.ts)); spotlight grid cards. **Detail** ([id]/page.tsx): one hero card with a
  faint dot grid, breadcrumbs, gradient project tile, status/phase/key/owner/team/due meta, actions, and the section
  tabs along its bottom edge; `StatTile` KPIs.
- **Teams**: brand-tinted team tiles, avatar stacks in the table and cards, `StatTile` row (3 across); detail page uses
  `PageHeader` with breadcrumbs and an avatar stack, members shown with avatars.
- **Automations**: brand notice, `StatTile` KPIs, a **Flow** column (trigger chip → one tile per step via `StepGlyph`
  in [icons.tsx](../app/dashboard/workflows/components/icons.tsx)), status pills with dots, owner avatars. Builder steps
  read as a vertical flow (gradient step number, tool glyph, connector line); run-history steps get a status-coloured rail.
- **Approvals**: decision cards — action type eyebrow, the summary as the headline, who/what/when meta, the payload
  toggle, and a sunken decision bar that says what approving or rejecting does, with Approve as the primary button.
- **Notifications**: grouped by day (`groupByDay` in [notification-groups.ts](../app/dashboard/notifications/notification-groups.ts)),
  tinted icon tiles per type, unread rows get a brand rail + wash + dot, time aligned right.

## Decisions

- The timeline bar is labelled "% of time", never "progress": Noviant doesn't know how much work is done.
- Approval consequence text only restates existing behaviour (reject dialog: "the workflow run stops here" / "nothing
  will be sent"; approve calls `/decide`, which runs the action).
- Inbox-only approval styles are scoped under `.apv-card`, because Ask Noviant's `ActionProposalCard` reuses
  `apv-card__title/summary/actions`.
- Brand colours only via `--brand*`/`--accent-*` tokens; the teams pie greys and the notifications' raw white and
  iOS warm-colour tile were replaced with tokens (`--brand-fg`, `--warning`).

## Gotchas

- `PageHeader`'s description is a `<p>`, so meta rows passed to it must be spans only.
- `.ui-page-header__below` is a flex item: to bleed it to a card's edges use `flex-basis: calc(100% + 48px)` with the
  negative margins, otherwise the divider stops short on the right.
- The phone notification tiles use white glyphs on iOS colours; the desktop per-type colour rules are more specific, so
  the phone block re-sets `color` with `[data-type]`.
- Shots: when `/login` is broken by another area, log in with `ctx.request.post('/api/auth/login')` and go straight to
  the page.

## How to test it

- `npx vitest run app/dashboard/projects app/dashboard/teams app/dashboard/notifications` (timeline, avatar and
  day-grouping helpers).
- `node scripts/qa/shot.js /dashboard/projects out.png 1440 light|dark`, also a project detail, `/dashboard/teams`, a team,
  `/dashboard/workflows` (click Edit for the builder), `/dashboard/approvals`, `/dashboard/notifications`, and each at 390.

## Still open

- `KpiTile` is no longer used in these areas; `StatTile` replaces it.
- Shared: the legacy `.db-notif-icon` base rule in dashboard.css could take the tinted-tile look so the top-bar bell
  dropdown matches the page.
