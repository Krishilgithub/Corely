# 61 · Design: Home and Ask Corely (Wave 5)

## What we built

- **Home hero** ([DashboardClient.tsx](../app/dashboard/DashboardClient.tsx), [home.css](../app/dashboard/components/home/home.css)):
  a `HomeHero` section with a soft `AuroraBackground` (radial-masked so it has no visible edge), a `PageHeader`
  whose eyebrow is today's date and whose title is "Good morning, <GradientText>Alex</GradientText>", and the
  date-range menu on the right. The Ask box sits inside it.
- **Ask Corely box** ([AskCorelyBox.tsx](../app/dashboard/components/home/AskCorelyBox.tsx)): wrapped in
  `GlowBorder` (still when no source is connected), a 60px input well with a brand focus ring, suggestion chips
  with the tool's logo (picked by [ask-suggestions.ts](../app/dashboard/components/home/ask-suggestions.ts)) and an
  "↵ to ask" hint. Same `?q=` hand-off, same disabled / not-indexed hints.
- **Panels**: a `hm-grid` (1.4fr / 1fr; signals first, content insights beside it, activity + recent questions,
  sources full width in two columns). One header pattern (icon in a soft well, quiet "View all"), a priority rail
  on each workspace signal (`data-tone` from `priorityTone`), and [PanelEmpty](../app/dashboard/components/home/PanelEmpty.tsx)
  (icon well + title + one line) for every empty/error state.
- **Ask Corely** ([AskMain.tsx](../app/dashboard/ask-corely/components/AskMain.tsx), [ask-corely.css](../app/dashboard/ask-corely/ask-corely.css)
  "WAVE 5 POLISH"): aurora + gradient headline empty state, spotlight prompt cards, brand-tint question bubble,
  answers in a card with a divided footer, brand-tinted citation chips and source cards, a lifted composer with a
  focus glow and visible "Enter to send · Shift Enter new line" hints, history rows whose buttons float over the
  title on hover (titles no longer stop short), active row rail, tinted CTA card.
- **Command palette** (brand-soft selected row, larger input, quieter group headings) and **Help** dialog
  ([help-modal.css](../app/dashboard/components/help-modal.css): row-style support link, Ask Corely Enter shortcut).

## Decisions

- Desktop only: every new Home rule is under `.hm-desk` (hidden ≤1024px), and Ask Corely's refinements are inside
  `@media (min-width: 1025px)`, so MobileHome and the phone chat are untouched.
- No brand hex anywhere: `--accent-*`, `--brand`, `color-mix(var(--brand) …)` only. Masks use the `black` keyword.
- Date and greeting render after mount (viewer's clock) to avoid hydration mismatches.

## Gotchas

- `.db-home-desk` is `display: contents`, so `.hm-desk` works only as a descendant scope, never as a box.
- Bare Notion/Linear logos are black and vanish in dark mode; citations and the palette invert them locally. The
  real fix belongs in `.ui-source-logo--bare` (components/ui / globals.css).
- `fx-aurora ~ *` makes siblings `position: relative; z-index: 1`; the hero's dropdown still layers fine because
  the menu is inside the header.

## How to test it

- `npx vitest run app/dashboard/components/home` (suggestion → logo mapping, date format).
- `node scripts/qa/shot.js /dashboard out.png 1440 light|dark`, `/dashboard/ask-corely` (and `?session=<id>`),
  `/dashboard 390`, `/dashboard/ask-corely 390`.

## Still open

- Shared: dark-mode treatment for bare black logos in `components/ui/source-logo.tsx` / globals.css.
- Legacy `.db-ask*` rules in dashboard.css are now unused on Home and can be deleted by its owner.
