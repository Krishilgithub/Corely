# 33 · Integration fixes after Wave 2

Wave 3, agent W2F. Thirteen loose ends that Wave 2 agents reported, where one area's change needed
another area to follow.

## What we built

- **No secrets in API responses.** `publicSourceConfig` ([app/api/sources/public-config.ts](../app/api/sources/public-config.ts))
  drops every config key that names a secret (secret, token, password, credential, api/private/signing key) or ends in
  `Key`, at any depth. GET `/api/sources`, `/api/sources/:id/status`, the config route's response and `duplicate` all use
  it. Before, `GET /api/sources` sent the encrypted GitHub/Linear `webhookSecret` to every reader. A duplicate no longer
  copies secrets, and it now counts against the plan's source limit.
- **Scope pickers.** `/api/sources/:id/folders` lists every page across My Drive, shared-with-me and Shared Drives
  (`corpora=allDrives`, `supportsAllDrives`, `includeItemsFromAllDrives`), adds each Shared Drive itself as an option,
  and uses the connector's `authorizedGoogleClient`. `/api/sources/:id/github/repos` pages through `/user/repos` (up to
  1,000, newest first) with the connector's Octokit client and takes `?q=` to filter on the server.
- **Saving a new scope syncs.** The config route compares the new folders/repos with the stored ones. When they really
  changed it calls `enqueueSourceSync(source, "manual")` and starts the job right after the response, the same way
  POST `/sync` does. That also brings forward the delayed first sync that Drive and GitHub queue on connect.
- **Disconnect clean-up.** `DELETE /api/sources/:id` first calls `stopDriveWatch` ([google-drive.ts](../modules/sources/connectors/google-drive.ts))
  or `removeCreatedRepoHooks` ([github-webhooks.ts](../modules/sources/connectors/github-webhooks.ts)). Each is best
  effort and capped at 8 s. The outcome is logged and written into the `source.delete` audit row, and the delete
  always goes ahead.
- **Freshness** ([lib/freshness.ts](../lib/freshness.ts)): a decay table covering every `fileType` the connectors write,
  plus the chunk-metadata `source_type` names as fallbacks. A date in the future scores 100, and `now` can be injected
  for tests.
- **Sources page:** after OAuth, every connector says the first sync has started. Drive and GitHub open the scope picker
  and explain that saving starts the sync now. The disconnect dialog no longer claims that memories are kept, because
  they are deleted.
- **Chat history:** GET `/api/chats/:id` and the export also check per-document ACLs (`readableDocumentIds`), so a
  restricted file in a readable source, or a document deleted since, shows as "Restricted source"
  ([app/api/chats/redact.ts](../app/api/chats/redact.ts)).
- **Audit:** `writeAuditLog` already went through `logAudit`. It now also takes a target and the request, and the team
  routes pass them.
- **Memberships:** `activeMemberWhere(workspaceId)` ([app/api/workspace/members/helpers.ts](../app/api/workspace/members/helpers.ts))
  matches an active membership, or a legacy home user with no memberships, and never a deactivated user. Team
  membership, analytics `totalUsers`, context-stats `people` and the dashboard user count use it. Analytics
  `activeUsers` counts sessions in this workspace, not `users.last_login_at`. The dashboard's role fallback reads the
  membership's role, and "joined" items come from when the membership was created. lib/compliance already used
  memberships, so it needed no change.
- **Shared parsers:** [slack-notion-files.ts](../modules/sources/connectors/slack-notion-files.ts) now uses
  `modules/sources/parsers` for PDF, Word, Excel and PowerPoint. It keeps its own host allowlist, size-capped download,
  magic-byte and HTML checks, and code-snippet detection. Slack and Notion files gain xlsx and pptx support.
- **Billing:** the scheduler tick keeps one `billing.reconcile` queued for 05:00 UTC with the key
  `billing.reconcile:<YYYY-MM-DD>` ([lib/jobs/scheduler.ts](../lib/jobs/scheduler.ts)).
- **Pricing FAQ:** SSO (OIDC/SAML), SCIM, required two-factor and the audit log are described as they exist: on every
  plan, because nothing in `lib/billing/plans.ts` gates them. Still no SOC 2. Automatic sync is described as scheduled
  plus webhooks.

## Decisions

- **Strip secrets by key name instead of keeping an allowlist of safe keys.** Connectors add settings often, and an
  allowlist would quietly hide new ones from the UI. The rule of a secret-like name or a `…Key` suffix is broad. The
  GitHub webhook settings route still returns the secret on purpose: it is a separate, audited view for admins.
- **Run the clean-up before the delete, not in `after()`.** It needs the tokens, which go with the row. It is
  time-boxed, so a slow provider costs at most 8 s.
- **A deleted cited document is redacted, even for the person who asked.** Access can't be proved for it, and a
  document often disappears because someone lost access to it.
- **Dedupe the reconcile job by day.** Queue dedupe keys only last while a job is active. A key with the date, set to
  the next 05:00 UTC, gives one run per day no matter how often the tick runs.

## Gotchas

- Next route files may only export route fields. Helpers such as `listAllRepos` stay unexported, and the test injects
  `fetch` by mocking `createGitHubClient`.
- When a sync is already running, saving a new scope is deduplicated into that run, and the connector reads the scope
  when it starts. If the old scope was already read, the new one is picked up on the next scheduled run. Drive
  compares its `scopeKey` and does a full listing then.
- A parse error in `extractFileText` now throws to the caller, which logs and skips the file, as Slack and Notion
  already did. Bytes that are clearly wrong (an HTML page instead of a PDF) still return an empty string.

## How to test it

```
TEST_DATABASE_URL=postgresql://postgres@localhost:5433/corely_test DATABASE_URL=postgresql://postgres@localhost:5433/corely_test \
  npx vitest run app/api/sources app/api/chats "app/api/teams/[id]/members" lib/freshness.test.ts lib/jobs \
  modules/sources/connectors/source-cleanup.test.ts modules/sources/connectors/slack-notion-files.test.ts
```

By hand: connect GitHub, open DevTools on /dashboard/sources and search the `/api/sources` response for
`webhookSecret` (it should not appear). Change the folders of a Drive source and check that a sync starts without
pressing Sync. Disconnect GitHub and check that the repository webhook is gone in GitHub.

## Still open

- The scope dialog (`SourceSettingsDialog.tsx`, owned by another area) still says "Only your 100 most recently updated
  repositories are listed" and "Your 30 most recently updated repositories". Both are wrong now: the connector syncs all
  repositories, and the list is complete up to 1,000. It could also use `?q=` for accounts with more than 1,000
  repositories, and it calls `/sync` after saving, which is no longer needed but harmless.
- `lib/billing/plans.ts` Enterprise card: "Talk to us about SSO and data residency" should say SSO is included.
- `/api/projects/:id/memory` measures freshness from `document.updatedAt`. It should use `freshnessReferenceDate`.
- `app/api/settings/password/route.ts` writes `prisma.auditLog.create` directly, outside the hash chain.
- A duplicated Drive source has no tokens, so its folder picker asks the user to reconnect. Duplicating should go
  through a fresh OAuth connect.
