# 62 · Design pass: Sources, Memory, Insights (Wave 5)

## What we built

- **Sources** ([SourcesMain.tsx](../app/dashboard/sources/components/SourcesMain.tsx),
  [sources.css](../app/dashboard/sources/sources.css)): `PageHeader` (eyebrow "Knowledge") and a full-width row of
  four `StatTile`s with count-up numbers. The list and the overview rail now sit side by side *below* them (the rail
  moved from `page.tsx` into `SourcesMain`). Source cards were re-laid out with grid areas: logo + name, status pill and
  ⋯ in the header; a three-up facts row (Indexed, Last synced, Who can see it); the sync button pinned to the bottom so
  cards in one row line up. Failed/stalled cards get an error-tinted border (`data-status` on the `<li>`), every card
  a hover spotlight.
- **Add source** ([ConnectDialog.tsx](../app/dashboard/sources/components/ConnectDialog.tsx)): a three-column grid of
  spotlight tiles per category (eyebrow label, count, hairline rule). Tile = logo + "Connected" pill, name, three-line
  description (full text in `title`), full-width Connect button; alternate connects and "Add another folder" sit under
  a divider. Phones keep the row layout from before.
- **Memory**: `StatTile` KPIs ([MemoryStatsGrid.tsx](../app/dashboard/memory/components/MemoryStatsGrid.tsx)),
  "Timeline / Manage memory" as `AnimatedTabs` in the header, and a `CategoryChip` (icon + label, tinted by kind:
  decision = brand, insight = brand-alt, risk = red, commitment/milestone/question = amber, the rest neutral) used in
  the timeline, the phone list, the admin table and the detail dialog ([categories.tsx](../app/dashboard/memory/components/categories.tsx)).
- **Insights**: header tabs (`AnimatedTabs`), `StatTile`s on Workspace health, the second chart series in
  `--brand-alt`, and severity-led content cards ([ContentInsights.tsx](../app/dashboard/insights/components/ContentInsights.tsx)):
  a severity rail on the left edge, a severity-tinted icon well (solid red for critical), kind chip, and an
  "Evidence · N" block with document/memory icons and quoted lines. A small strip counts the listed insights by severity.

## Decisions

- Colours only via tokens (`--accent-*`, `--brand-alt-*`, `--error/-soft`, `--warning/-soft`, text/border tokens); the
  old zinc hex chart greys in insights.css were replaced with text/border tokens so dark mode flips them.
- KPI notes are factual (time window or real status), e.g. "In force, visible to you" for memory items because
  `/api/memory` stats count only active memories in the caller's scope.
- The severity strip says "in this list" (it counts the filtered list, not the workspace).

## Gotchas

- **Tailwind drops `ui-icon-well--warning|muted|success`** unless the literal class name appears in a scanned file:
  `StatTile` builds `ui-icon-well--${well}` with a template string. SourcesMain carries a comment listing the names.
  Better fix (shared file): safelist them in tailwind.config.ts.
- Running `npx prettier` reformats the whole file to 80 columns (no repo config). Don't.

## How to test it

`node scripts/qa/shot.js /dashboard/sources|memory|insights out.png 1440 light|dark`, `/dashboard/sources?add=1` for
the catalog, `/dashboard/insights?view=health`, and 390 for phones.

## Still open

- Safelist the icon-well tone classes (or write them literally in `stat-tile.tsx`).
- Teams/WhatsApp/Confluence show generic glyphs in the catalog (`components/ui/source-logo.tsx`, not this area).
