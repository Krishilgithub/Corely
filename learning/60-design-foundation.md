# 60 · Design foundation (Wave 5)

## What we built

- **Tokens** ([app/globals.css](../app/globals.css)): an off-white canvas (`#F7F7F8`) so white cards lift, a near-black
  layered dark theme (canvas `#0B0B0D` < sidebar < surface `#131316` < secondary < hover), readable brand text in dark
  mode (`--accent-text` → `--brand-text`; the brand moved from orange to violet afterwards, see
  [brand.config.ts](../brand.config.ts) and DESIGN.md "Changing the brand colours"). New: `--surface-raised`, `--surface-sunken`, `--hairline-soft`, `--topbar-bg`, a radius
  scale (`--radius-xs…2xl`, cards = `--radius-lg` 14px), a shadow scale (`--shadow-xs/sm/md/lg`, theme-aware), effect
  colours (`--spotlight`, `--glow-a/b/c`, `--aurora-1/2/3`, `--grid-dot/line`, `--gradient-brand`, `--skeleton-*`) and
  motion (`--ease-out`, `--dur-fast`, `--dur`). Every older name (`--db-*`, `--accent-*`, `ui-*`) still works.
  Type roles: `.type-title` (26/600), `.type-section` (15/600), `.type-meta` (12.5), `.type-eyebrow`, `.type-display`,
  `.tabular`. Tailwind mirrors: `shadow-elev-*`, `rounded-card|hero`, `bg-surface-raised|sunken`, `text-section|meta`.
- **fx kit** ([components/ui/fx](../components/ui/fx)): `CountUp`, `SpotlightCard` (+ `trackSpotlight`), `GlowBorder`,
  `AuroraBackground`, `ShimmerSkeleton`, `GradientText`; re-exports `AnimatedTabs` and `SegmentedControl`. Every
  `.ui-skeleton` now shimmers. `AnimatedNumber` is a thin wrapper over `CountUp`.
- **[PageHeader](../components/ui/page-header.tsx)** (breadcrumbs / eyebrow / icon / description / actions / a row
  below) and **[StatTile](../components/ui/stat-tile.tsx)** (icon well, label, count-up value, toned note, optional link).
- **Desktop shell**: [Sidebar](../app/dashboard/components/Sidebar.tsx) with grouped sections from
  [nav-model.ts](../app/dashboard/components/nav-model.ts), workspace switcher card at the top, Settings pinned at the
  bottom, plan card and user row (log out is an icon button). [Topbar](../app/dashboard/components/Topbar.tsx): search
  (Ctrl/⌘ K), a "New" menu, help, theme, alerts, profile. Styles in
  [shell.css](../app/dashboard/components/shell.css), imported last from the dashboard layout.
- [StatsCards](../app/dashboard/components/StatsCards.tsx) use `StatTile`.

## Decisions

- **No outer page card on desktop.** Cards inside a bordered page card looked boxed (card-in-card). Pages now sit on the
  canvas, centred at max 1360px. Vertical wrapper padding stays 12 + 18 = 30px because Ask Corely sizes itself to
  `100vh - topbar - 30px`. Phones keep their own rules (`mobile-shell.css`).
- **Shell CSS in a new file, not dashboard.css.** dashboard.css is shared by page agents; `shell.css` is imported last
  so it refines the old rules without a rewrite. Class names (`db-nav-item`, `db-sidebar`…) were kept so the existing
  collapsed-rail rules still apply.
- **Sections instead of collapsible groups.** With every page having its own icon, the collapsed rail no longer needs
  the "group icon jumps to first child" hack, and nothing hides behind a toggle. The active tint is one framer-motion
  `layoutId` span, so it glides between items (duration 0 for reduced motion).
- **Workspace switcher moved from the top bar to the top of the sidebar** (brief + Vyapar lesson). Same component
  (`DesktopWorkspaceSwitcher variant="sidebar"`), same switch/create/leave behaviour.
- **"New" menu = the phone's Create sheet** (same hrefs and permission checks), so it never offers something the
  user can't do; every deep link (`?add=1`, `?upload=1`, `?new=1`, `?invite=1`) is handled on desktop pages too.
- **Effects are CSS-first.** GlowBorder spins a conic gradient through a registered `@property --fx-glow-angle`;
  spotlight uses CSS variables set on pointermove (no React re-render). Only CountUp and the tab/nav indicators use
  framer-motion.

## Gotchas

- **vitest can't compile TSX here**: tsconfig has `"jsx": "preserve"` and no test renders components. Logic was moved
  into JSX-free helpers ([fx-utils.ts](../components/ui/fx/fx-utils.ts), nav-model.ts) and tested there. Adding
  `esbuild: { jsx: "automatic" }` to vitest.config.ts would allow component render tests.
- **GlowBorder in a stretching parent**: a grid/flex parent can stretch the wrapper taller than its child, so the glow
  ran below the card. The wrapper is now `display: grid` so the child always fills it.
- **Spotlight behind content without touching children**: `isolation: isolate` on the card plus `z-index: -1` on the
  `::before` paints the glow above the card background but under its content.
- **CountUp and reduced motion**: setting the final value in a layout effect (before paint) avoids both a hydration
  mismatch and a flash of "0".
- The sidebar shows "User"/"Workspace" until `/api/auth/me` returns; the workspace subtitle is omitted until the plan
  is known, rather than guessing "Free".

## How to test it

- `npx vitest run components app/dashboard/components` (nav model + fx helpers).
- `node scripts/qa/shot.js /dashboard out.png 1440 light|dark`, also `/dashboard/sources`, `/dashboard/settings`,
  `/dashboard/ask-corely`, and `/dashboard 390` for the phone shell. Click the collapse button (rail), "New", the
  workspace card; turn on "reduce motion" in the OS and check that the glow, aurora and shimmer stand still.

## Still open

- Page agents adopt `PageHeader`, `StatTile` and the fx kit on their pages (Home hero: `GlowBorder` +
  `AuroraBackground` + `GradientText`).
- The legacy `.db-stat-*`, `.db-plan-bar-*`, `.db-nav-group*`, `.db-subnav*` and `.db-branch*` rules in dashboard.css
  are now unused by the shell and can be deleted by whoever owns that file.
