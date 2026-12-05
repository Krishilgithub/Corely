# 72 · Phone and loading-state pass on dense pages

Date: 2026-12-05. From the UI roadmap ("Empty, loading and error states as one set", "Phone pass on dense pages").

## What we checked at 390px

Members, Audit log, API keys, Memory → Manage memory, Automations and the workflow builder sheet. Members, Audit
log and Manage memory already use stacked rows on phones; the builder opens as a full-height sheet. No page scrolls
sideways.

## What changed

- **Automation templates**: on phones the cards were squeezed two to a row (six-word lines, buttons floating). Now
  one per row with Use on the right, like a list row (`workflows-page.css`).
- **API example**: the curl example broke mid-word ("$COREL / Y_API_KEY"). It keeps its own line breaks now and
  scrolls sideways inside the code box (`.settings-code--wrap`).
- **Loading states**: Insights side cards and the Sources "Largest sources" rail showed the text "Loading...";
  they use the same shimmer skeleton as the rest of the app (`role="status"` with a label). "Trying again..." uses
  a real ellipsis.
