# Phone experience, patterns from Vyapar

## What we built
A separate phone shell at ≤1024px (`app/dashboard/components/mobile/`): a frosted top bar, a floating capsule tab bar with an orange "+" Create sheet, pull to refresh, a Menu page, bottom-sheet dialogs that close on Back, and phone layouts for every screen.

## Decisions (lessons taken from the Vyapar repo)
- **Phones get their own chrome**; desktop keeps the sidebar. Don't squeeze the desktop layout.
- **Back closes pop-ups** (`lib/use-back-to-close.ts`, ported from Vyapar): each open dialog pushes a history entry; a capture-phase popstate listener runs before Next.js's router and closes the dialog instead of navigating.
- **Lists, not tables**, and Settings/Menu as iOS-style grouped lists (`components/ui/list-group.tsx`).
- **Contracts between agents**: deep links (`?new=1`, `?add=1`, `?invite=1`), a top-bar action slot (`TopBarActions` portal), `--tabbar-space` and `.nav-follow` for anything pinned to the bottom.
- **One shared dev server + a screenshot helper** let seven agents see their own screens without seven Next.js builds.

## Gotchas
- `min-height: 100dvh` on the page wrapper below a 56px top bar made every short page scroll 56px. Subtract the bar and the safe-area inset.
- iOS zooms into inputs under 16px: force 16px on phones.
- Auto-focusing the first field in a sheet pops the keyboard: on touch devices focus the sheet itself.

## How to test it
`node shot.js <path> <out.png> 390 dark` against the dev server (logs in as the seed admin). Real-device checks still needed for gestures and the keyboard.
