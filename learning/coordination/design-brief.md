# Wave 5 design pass: shared brief

Goal (owner's words): "take the inspiration and lessons from the Vyapar repo and implement the UI changes in the
dashboard and make it much more professional and good looking and eye catching"; "you can use uibrik, uiarc, reactbits
and etc libraries for making more professional". Domain: https://noviant.krishilagrawal.dev.

Noviant is an enterprise knowledge product (connects Slack, Drive, Gmail, Notion, GitHub, Linear, Jira, HubSpot,
Salesforce, Microsoft 365, Zendesk...; answers questions with citations; memory, insights, workflows, approvals).
Audience: IT admins and team leads at large companies. The look should say "calm, precise, trustworthy, premium"
(Linear / Vercel / Attio level of polish), with ONE brand colour: deep violet (primary, `--brand`), plus a sparing sky-blue secondary (`--brand-alt`) for gradients and the second chart series. Brand colours live ONLY in `brand.config.ts` → `npm run theme` → `app/theme.css`; never write a brand hex in a component or CSS file, use `var(--brand*)` / `var(--accent-*)`.

## Rules for every agent

1. Read `learning/coordination/agent-brief.md` rules 1-6 (lanes, no git writes, honest UI, phone layout) — they apply.
   Design agents MAY edit `app/globals.css` and `components/ui/*` ONLY if their prompt says so.
2. No new npm packages. React Bits / UIBrik / UIArc are copy-paste component collections: re-implement the
   pattern in our code (`components/ui/fx/*`, built by the foundation agent) with framer-motion (installed) or CSS,
   using Noviant tokens. Never copy brand assets or another product's look wholesale.
3. Light AND dark mode must both look right (`.dark` class tokens in app/globals.css). Use tokens
   (`var(--surface)`, `var(--hairline)`, `var(--text-secondary)`, `var(--accent-fill)`...), never raw hex in components
   except inside the token file.
4. Motion: subtle (150-250 ms, ease-out), and everything animated must respect `prefers-reduced-motion`
   (framer-motion `useReducedMotion`, or a CSS media query). No motion on data that is still loading.
5. Desktop first for this pass (≥1025 px), but never break the phone layout (≤1024 px uses the mobile shell in
   `app/dashboard/components/mobile/*`). Check 1440×900 and 390×844, light and dark.
6. Keep behaviour identical: same data, same API calls, same permissions, same honest empty/error states. This is a
   visual pass. Don't delete features; don't show fake numbers.
7. Accessibility: contrast ≥ 4.5:1 for text (brand text on white = `--accent-text`), visible focus rings
   (`--focus-ring`), hit targets ≥ 32 px desktop / 44 px phone, aria labels on icon buttons.
8. Screenshots: `node scripts/qa/shot.js <path> <out.png> [width] [light|dark]` from /home/user/Noviant (dev server
   on :3200 with seeded data, login admin@acme-qa.test). Save shots under your scratch dir, not the repo. Look at
   them (Read the PNG) and iterate until it looks genuinely good.
9. Finish: `npx tsc --noEmit -p .`, `npx eslint <your paths>`, and the vitest files next to anything you touched.
   Report (≤250 words): what changed per area, screenshots you checked, anything left.

## Design language (the foundation agent builds this; page agents use it)

- Canvas `--canvas` slightly off-white; cards `--surface` with 1 px `--hairline`, radius 14-16 px, no heavy shadows
  (shadow only on hover/overlays). Dark: near-black canvas (#0B0B0C-ish), cards one step lighter.
- Type: Geist. Page title 26-28 px/600, tight tracking (-0.02em); section titles 15-16 px/600; body 14 px; meta 12-13
  px `--text-tertiary`; numbers tabular.
- Page header pattern (`PageHeader`): optional eyebrow/breadcrumb, title, one-line description, actions on the right
  (secondary buttons then one primary).
- Sidebar (Vyapar desktop lesson): grouped sections with small uppercase labels, 36 px items, active item = soft orange
  tint (`--accent-soft`) + brand icon + 2-3 px left indicator, not a solid orange block. Workspace switcher at the
  top; plan/usage card and user at the bottom.
- Top bar: 60 px, translucent with backdrop blur, search field (Ctrl K) left, then a "New" primary menu, help, theme,
  alerts (dot badge), profile on the right.
- KPI tiles: icon well (gradient, existing `--well-*` tokens), animated count-up number, label, small trend/note line.
- Eye-catching moments, used sparingly: the Home "Ask Noviant" hero (spotlight/glow border card, gradient
  headline), animated count-up on KPIs, a soft aurora/grid background on auth pages and the Home hero, shimmer
  skeletons, smooth tab indicator (framer-motion layoutId).

## Foundation APIs (built by the foundation agent, see learning/60-design-foundation.md)

- `PageHeader {title, description?|subtitle?, eyebrow?, breadcrumbs?: {label, href?}[], icon?, actions?, children?}` from
  `@/components/ui/page-header` (`children` = full-width row below, e.g. tabs).
- `StatTile {icon?, well?: "accent"|"neutral"|"success"|"warning"|"muted", label, value: number|ReactNode, format?, unit?,
  note?, noteTone?: "neutral"|"success"|"warning"|"error"|"accent", href?, loading?}` from `@/components/ui/stat-tile`.
- From `@/components/ui/fx`: `CountUp {value, format?, locale?, duration?, delay?, prefix?, suffix?}`,
  `SpotlightCard {as?, size?, border?, card?}` (+ `trackSpotlight` for a link/button with class `fx-spotlight`),
  `GlowBorder {radius?, width?, speed?, halo?, still?}` (one child, once per page), `AuroraBackground {variant?:
  "aurora"|"grid"|"both", pattern?, intensity?, focus?}` (first child of a relative, overflow-hidden container),
  `ShimmerSkeleton {width?, height?, radius?, lines?}`, `GradientText {as?, animate?}`, `AnimatedTabs`, `SegmentedControl`.
- Classes: `.type-title`, `.type-section`, `.type-meta`, `.type-eyebrow`, `.type-display`, `.tabular`; Tailwind
  `shadow-elev-*`, `rounded-card`, `rounded-hero`. Shell styles: app/dashboard/components/shell.css.
- Shared files nobody edits in the page pass: app/globals.css, components/ui/**, app/dashboard/layout.tsx,
  app/dashboard/components/{Sidebar,Topbar,WorkspaceSwitcher,StatsCards,Skeleton}.tsx, shell.css,
  app/dashboard/dashboard.css, dashboard-responsive.css. Put new styles in your area's own CSS file. If you need a
  change to a shared file, describe it in your report.
