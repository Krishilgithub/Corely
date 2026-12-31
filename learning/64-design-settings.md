# 64 · Design pass: Settings, Profile, phone Menu (Wave 5)

## What we built

- **Grouped settings mini-nav** ([SettingsSidebar.tsx](../app/dashboard/settings/components/SettingsSidebar.tsx)):
  tabs sit under small uppercase section titles (Workspace · People & access · Security · Billing & usage · Data &
  compliance · Developers). Each tab's `section` lives in [tabs.ts](../app/dashboard/settings/components/tabs.ts)
  (`SETTINGS_SECTIONS`, `settingsTabForPath`). The active tab is a raised pill (surface + hairline + `--shadow-xs`,
  brand icon) that glides between items with a framer-motion `layoutId` (duration 0 with reduced motion).
- **Tab header** (`SettingsSectionHead` in [shared.tsx](../app/dashboard/settings/components/shared.tsx)): brand icon
  tile, the section as an eyebrow, 20px title and description. It reads the tab from the URL, so no caller changed.
  Phones keep the large h1 and no icon.
- **Cards and rows** ([settings-layout.css](../app/dashboard/settings/settings-layout.css), "WAVE 5 POLISH"): 15px card
  titles, softer row hairlines, sunken icon tiles, lighter table headers, dashed "Not available yet" card.
- **Billing**: current plan card with a soft brand wash and an accent well; usage as a 3-up grid of meter tiles
  (value, "of limit", %, bar that turns warning at 80% and error at 100%); plan options with hover lift and a brand
  ring on the current plan.
- **Audit log**: one filter bar (action, actor, a joined date-range field, Clear, Verify integrity, Export CSV),
  actions as quiet pills, IPs in mono.
- **API keys**: masked key chip (`prefix••••••••`), example request in a code block with a Copy button, endpoints as a
  list with GET/POST tags.
- **SSO**: a three-step setup strip (verify domain → identity provider → SCIM) whose states come from the loaded
  settings, protocol cards with icon tiles and a "Recommended" badge on OIDC.
- **Security**: signed-in devices fold to 6 (current device first) with "Show N more"; "Sign out all other
  devices" moved to the card header as a red outline button.
- **Members**: Deactivate/Reactivate and Remove are icon buttons with tooltips and screen-reader names, so the row
  no longer overflows the card.
- **Workspace**: "Noviant in Slack and Teams" uses a subsection head (hairline above, 16px title) instead of a second
  tab header.
- **Data & privacy**: the delete section is a real danger zone (red-tinted header, red outline buttons).
- **Profile**: hero identity with a brand-gradient initials tile, "Your profile" eyebrow and the role badge.

## Decisions

- Desktop sections are a new `section` field; the phone list keeps its two `group`s and order, so the phone
  Settings home did not move.
- The raised-pill active state (not the main sidebar's tint) so the two navs read as two levels.
- Every colour is a token (`--accent-*`, `--brand-*`, `--well-accent`, `--error*`, `--success*`); the old
  `#16a34a`/`#dc2626` fallbacks in SsoTab were removed.

## Gotchas

- Never edit `tabs.ts` with a Python `str.replace` on a computed slice: an empty slice replaced `''` and blew the file
  up to 3 MB, which broke every dashboard page (the mobile shell imports it). Use Edit/Write.
- `.settings-nav-item.active` must still style itself on Profile (no motion span there); Settings clears it with
  `:has(.settings-nav-active)`.

## How to test it

- `node scripts/qa/shot.js /dashboard/settings/<tab> out.png 1440 light|dark` for every tab, and
  `/dashboard/settings`, `/dashboard/profile`, `/dashboard/menu` at 390.
- `npx vitest run app/dashboard/settings app/dashboard/profile`.

## Still open

- The phone Menu page's styles live in `app/dashboard/components/mobile/mobile-shell.css` (shared), so it was only
  checked, not restyled.
