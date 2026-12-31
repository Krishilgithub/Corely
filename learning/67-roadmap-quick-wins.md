# 67 · Roadmap quick wins: sync schedule, GitHub live updates, UI check

Date: 2026-12-04. From the "Now" phase of the product roadmap.

## What we built

- **Sync schedule** in the source settings dialog (Who can see it tab, under Learn from this source): Off, every
  15 or 30 minutes, hourly, every 6 hours, daily, plus "Next sync in …". Saved at once, like learning.
  `POST /api/sources/:id/config` takes `schedule: { enabled, intervalMinutes }`; the choices and the next-sync rule
  live in [lib/source-schedule.ts](../lib/source-schedule.ts), shared by the API and the dialog.
- **Live updates** tab on GitHub sources ([GitHubWebhookPanel.tsx](../app/dashboard/sources/components/GitHubWebhookPanel.tsx)):
  payload URL, content type, secret (hidden until shown), events, which repositories have a webhook Noviant added
  and their errors, and rotate secret with a confirm step. A source without a secret offers "Create a webhook secret".
- **UI check** ([scripts/qa/ui-check.mjs](../scripts/qa/ui-check.mjs)) and the `ui` CI job: 18 pages × light, dark and
  phone. Screenshots and `report.md` are uploaded as the `ui-check` artifact and the report goes in the job summary.
- Settings → Workspace's "Not available yet" card now lists only the workspace logo and links to Billing and
  Data & privacy.

## Decisions

- **Next sync after a change** = last sync + the new interval, or now when that has passed; Off clears `nextSyncAt`.
  The scheduler already skips `scheduleEnabled = false`, and webhooks and Sync now keep working.
- **Only listed intervals**, plus the interval a source already has, because connectors set their own
  (Salesforce 30 minutes, WhatsApp). "Off" sends the current interval so turning it back on restores it.
- **The webhook settings load only when the tab opens**: each `GET /api/sources/github/webhook` writes a
  `source.webhook_secret_view` audit row.
- **What blocks CI:** uncaught page errors, 5xx API responses, sideways scroll, and axe issues with impact
  "critical". "Serious" ones are reported only. The first run found only colour contrast (tertiary text at 4.43:1
  on the canvas) and two scrollable tables without keyboard access; both were fixed.
- **No pixel diffing yet.** Fonts differ between machines, so baselines made here would be flaky on GitHub's runners.
  Screenshots are artifacts to look at; diffing against approved baselines can come once CI has produced a stable set.

## Gotchas

- Playwright is pinned to the version preinstalled in the cloud containers (1.63.0) so local runs find the browser;
  CI installs Chromium with `npx playwright install --with-deps chromium`.
- `/login` redirects when signed in, so the check opens it in a separate signed-out context.

## Still open

- Make axe "serious" blocking once the report is clean on CI.
- Pixel comparison against approved screenshots.
- The scheduler only runs as often as production's cron (once a day until pg_cron is set up, OWNER_CHECKLIST §5),
  so "Next sync in 15 minutes" is only true after that.
