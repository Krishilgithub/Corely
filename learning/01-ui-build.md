# Completing the dashboard UI

## What we built
All 28 UI gaps closed (see `docs/gap-analysis/UI_BUILD_STATUS.md`). A shared foundation in `components/ui/{dialog,confirm,feedback}.tsx` and `lib/client-api.ts`, then seven agents each owning one area.

## Decisions
- **Foundation first, then fan out.** Writing Dialog/useConfirm/ErrorState/apiFetch before launching agents meant seven areas converged on one pattern instead of seven.
- **Honest UI over impressive UI.** Anything the backend didn't do was removed or labelled "Not available yet", never faked. The marketing site's SOC 2/SSO/"autonomous agents" claims were removed.
- **File ownership instead of worktrees.** Agents shared one working tree, each owning disjoint paths; the coordinator committed each area after review. Zero merge conflicts.

## Gotchas
- A stale `next start` process kept the port, so a rebuilt app served old asset names and hydration silently failed. Always kill `next-server`, not just `next start`.
- `sr-only` labels inside horizontally scrolling tables widened the page on phones: the scroll container must be `position: relative`.
- Nested dialogs: Escape must only close the top one, and must yield to a menu inside the dialog that handled Escape itself (listen in the bubble phase, check `defaultPrevented`).

## How to test it
Seed a local Postgres (see `learning/02-mobile-from-vyapar.md`), log in, and walk every screen at 1440px and 390px; check console errors, failed API calls and `document.documentElement.scrollWidth`.
