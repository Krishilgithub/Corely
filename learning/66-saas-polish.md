# 66 · SaaS polish: lessons from Stripe, Vercel, Linear, Attio, Notion, Glean and Raycast

Date: 2026-12-02. Code: [polish.css](../app/dashboard/components/polish.css) (loaded last in the dashboard
layout), [stat-tile.tsx](../components/ui/stat-tile.tsx), [HomeCharts.tsx](../app/dashboard/components/home/HomeCharts.tsx).

The previous waves gave Noviant a full-width layout, KPI tiles plus paired cards, filter chips and an Apple-style
material layer. Next to mature SaaS dashboards, Noviant still read as a template: every page opened with a row of
tall, colourful tiles, every table looked like a spreadsheet, and every card shouted its actions. This note records
what those products do, the gap in Noviant, and what changed. Principles only; no product's look is copied.

## What the best products do

| Product | What to learn | Where it shows |
|---|---|---|
| **Stripe Dashboard** | Metrics are one strip: label on top, a big tabular number, one line of context. Colour only means status. Notices are quiet unless something is wrong. | Home "Today" strip, Payments overview |
| **Vercel** | One primary button per view; everything else is secondary or ghost. Small, precise type. Empty states are one line and a next step. | Project overview, Deployments list |
| **Linear** | Lists, not spreadsheets: no header band, dense rows, actions appear on hover or keyboard focus. Monochrome icons; colour is reserved for status, priority and labels. | Issues list, Inbox, Settings |
| **Attio** | Editable cells look like text until you point at them. Tables give the record name the width. | Records tables |
| **Notion** | Chrome recedes so content leads: flat sidebar, sentence-case section labels, no boxed widgets in the nav. | Sidebar, Settings |
| **Glean** | Answers lead with sources; suggestions are short and scoped to connected apps. | Search home, answer view |
| **Raycast** | Keyboard first: every surface shows its shortcut, and a command bar reaches everything. | Root search, action panel |

## Gaps in Noviant and what changed

1. **KPI tiles were a wall of cards** (about 185 px tall each, a 44 px gradient icon square, the label under the number).
   Now each page's tiles share **one panel with hairline dividers** on desktop (Stripe/Vercel), about 115 px tall. The
   label row comes first with a small monochrome icon, then the number, then one note; the arrow shows on hover.
   Pages affected: Home, Sources, Memory, Insights, Projects, Teams, Automations, Approvals, Notifications.
   Phones keep their two-column grids, with labels that wrap.
2. **Colour as decoration.** Gradient and black icon wells on every tile pulled the eye away from the numbers. Icons are
   now quiet; the coloured dot and note carry status (Linear).
3. **Page headers** were 30 px bold with 36-40 px buttons. Now 26 px semibold titles, tertiary descriptions capped at
   720 px, and 34 px header buttons with 8 px gaps (Vercel).
4. **Tables** had a grey header band, uppercase-heavy headers and always-on bordered action buttons. Now headers are
   quiet text on the surface, rows are tighter, and row actions (Automations, Settings → Members) appear on row hover or
   keyboard focus; touch screens keep them visible. Role pickers in Members look like text until hovered (Attio).
5. **Competing primary buttons.** Every source card had a solid violet "Run first sync" or "Retry sync" next to the
   page's own "Add source". Card buttons now use the soft brand tint, so the page has one solid primary (Vercel).
6. **Loud notices.** The Automations safety notice was a violet bordered box. It is now a neutral inset row (Stripe).
7. **Empty states** used a 64 px dark gradient icon. Now a 40 px muted icon, 15 px title and tertiary text; the Recent
   runs empty message sits at the top of its card instead of floating in the middle.
8. **Sidebar and settings nav.** The usage rows at the bottom of the sidebar sit flat (no card), and the Settings nav
   uses sentence-case group labels like the main sidebar (Notion).
9. **Charts.** The Home "Documents indexed" bars were 36 px slabs with a strong gradient. Now 24 px bars with a 4 px
   radius and a softer fill, so the grid and values read first (Stripe).

## Second pass (component by component)

10. **Top bar "New"** is a neutral button with a violet plus, so the page's own primary is the only solid button
    on screen. The workspace switcher reads as a sidebar row, not a card (Notion, Linear).
11. **Panel headers** share one style on every page: 15 px semibold with a plain 16 px icon (the soft icon wells on
    Home and the 17 px titles on Projects were inconsistent).
12. **List rows** (Recent questions, Recent activity) lost the repeated 32 px boxed icon; activity glyphs are tinted
    by type (failed red, synced green, joined blue, memory violet), as in the notification centre.
13. **Home Ask box** is white with a hairline at rest, so it reads as a field you can type in, not a disabled well.
14. **Status colours agree across pages:** synced is green in the Sources ring too, as on Home.
15. **Notifications:** unread is a dot and a soft tint (no gradient and left bar), group labels are sentence case,
    and "Mark read" appears on hover or focus.
16. **Tables:** Projects' edit and Memory's edit/delete buttons are borderless and appear with the row; Memory's
    title column takes the free width so titles stop truncating at about 150 px.
17. **Ask Noviant:** the "Sources & temporal confidence" heading is now "Sources" in sentence case; answer actions
    (Copy, Share, Save to memory, Export, Regenerate) are quieter; inline citation chips are more compact.
18. **Automations templates** are a divided list with the Use button on the right, not cards nested in a card.
19. **Settings sections** drop the eyebrow and icon tile on desktop (the nav already says where you are), with a
    20 px title.
20. **Disabled primary buttons** are neutral grey instead of faded violet, so they read as unavailable.
21. **Page canvas:** the shell's 32 px gutter plus each page's own 24 px padding left about 56 px empty on both sides and
    a 36 px band under the top bar. Desktop pages now use one 20 px gutter and start 20 px under the top bar (Krishil,
    2026-12-02). Vertical padding still totals 30 px for Ask Noviant's full-height layout.
22. QA seed notifications now carry real icon types (UserPlus, Sparkles, CheckCircle2, AlertTriangle).

## Third pass (Ask Noviant answers and the sidebar)

23. **Answer format.** Answers read at 15 px with a 25 px line height, section headings are 15.5 px semibold with
    clear space above, and list items breathe (Claude, ChatGPT, Perplexity). Inline citations are small numbered
    markers with the source logo; the title lives in the hover preview.
24. **Citations never break a line badly.** The renderer moves a full stop in front of its markers ("hours. [1]")
    and wraps the last word, the punctuation and the chips in one unbreakable run, so a chip never starts a line
    and a full stop never sits alone (MarkdownAnswer.tsx, link-citations.test.ts).
25. **Sources** are white cards with a hairline: number, origin and date on top, the title, two lines of the passage
    that was used, then type and freshness. Dates drop the year inside the current year (Glean, Perplexity).
26. **Sidebar** rows are 32 px with 17 px icons in tertiary grey; hover is a faint neutral tint; the current page is
    a raised white pill with its icon in the brand colour (Linear, Notion, Attio). Section labels are 12 px and
    quiet; the usage rows and the profile row share the same hover.
27. **Sidebar toggle.** The stock panel icon is replaced by a custom glyph: a window with its left pane drawn in and
    a chevron that points the way the sidebar will move. The pane fades when collapsed. Ctrl/⌘ + \ toggles it and
    the tooltip says so (Notion, Linear).

## Pagination

28. **One pagination control everywhere** (`Pagination` in components/ui/feedback.tsx): the range on the left
    ("1–10 of 42 projects"), then rows per page where the list is loaded in full, previous, numbered pages with
    gaps (1 … 4 5 6 … 12) and next. Phones show "Page 2 of 5" between large previous and next buttons (Stripe,
    Linear). `usePagedList` pages a loaded list, goes back to page 1 when filters change and never strands you
    on an empty page after a delete.
29. **Server-paged lists** (Memory, Notifications, Audit log, project documents, source documents, run history) ask
    the API for one page and its total. `/api/documents` takes `offset` (and returns `total`) alongside its cursor;
    `/api/workflows/:id/runs` takes `offset` and returns `total`.

## Apple Human Interface Guidelines pass

Code: [hig.css](../app/dashboard/components/hig.css), loaded after polish.css. Principles from Apple's HIG
(clarity, deference, depth, consistency); no Apple artwork, fonts or trademarks.

30. **Large titles** are 28 px bold with tight tracking, and the uppercase eyebrow above them is gone (the sidebar
    already says where you are). Home keeps its date above the greeting, in sentence case. Small labels are
    sentence case everywhere.
31. **System colours.** Success, error, warning and info use Apple's system palette: the accessible darker variants
    in light mode and the vibrant ones in dark mode.
32. **Gray, not outlined.** Secondary buttons, icon buttons, search fields, the top bar's New button and Home's
    suggested questions use iOS translucent gray fills instead of white boxes with borders. The page's one filled
    accent button stays the only strong control.
33. **Filter pop-ups.** Empty filters read "Status ⌄" in a gray capsule (an Apple pop-up button) instead of a dashed
    "+ Status" chip.
34. **Controls.** Switches use iOS proportions with a soft thumb shadow, badges are capsules, menus highlight the
    hovered item in the accent colour as macOS menus do, and toasts are a material banner.
35. **Depth and motion.** Every control shows the same accent focus halo. Transitions use Apple's ease-out curve,
    Reduce Motion turns them off, and the Home Ask box's animated border only moves while you use it.
36. **Consistency.** Every icon uses one stroke weight (like a single SF Symbols weight), scrollbars are thin, and
    text selection uses the accent tint.
37. **Settings canvas.** Settings dropped its own 24 px padding, so it uses the same 20 px gutter as every page.

## Rules to keep

- A page has one solid primary button. Buttons repeated in cards or rows are secondary, ghost or soft-tinted.
- KPI tiles go in one of the strip containers listed in polish.css; add a new container class there rather than
  styling tiles per page.
- Colour means status (success, warning, error) or brand selection. Don't add coloured icon wells for decoration.
- Row actions in tables use `wf-row-actions` or `settings-table-actions` so they get hover/focus reveal for free.
- Empty states use `EmptyState`; keep the text to one sentence and offer the next step.
- Secondary controls are gray fills (`--hig-fill`), not outlined boxes; use the system colour tokens for status.
- Every list or table that can grow uses `Pagination` (with `usePagedList` when the list is loaded in full).
  Short widget lists that link to a full page (Home panels, the Recent runs card) stay capped instead.

## Follow-ups worth doing

- Teams header has four buttons; Export CSV and Members and roles could move into a "…" menu.
- Keyboard shortcuts in tooltips and menus (Raycast/Linear), for example `N` for New and `/` for search.
- Sparklines inside KPI tiles where a real time series exists (documents indexed, questions per day).

## How to test

`node scripts/qa/shot.js <path> <out.png> 1440 light|dark` against the dev server on :3200 (see
[STATUS.md](coordination/STATUS.md)). `SHOT_WAIT=4000` waits longer before the screenshot, which Home needs while its
charts load. If a shot exits without output, the dev server restarted for memory; run it again.
