# 11 · Data access, permissions and privacy (Wave 1, A2)

Closes CON-01, ENT-03, ENT-05, ENT-12, ENT-13, ENT-28 and the RBAC parts of ENT-27.

## What we built

- **One visibility rule** in [`lib/source-visibility.ts`](../lib/source-visibility.ts) (pure, client-safe) used by
  [`lib/source-access.ts`](../lib/source-access.ts) (`getVisibleSourceIds`, `getSourceForUser`). A source is
  `everyone`, `roles` (`config.sharedRoleIds`) or `private`, stored in `Source.config.permissions`.
  The owner always reads it; the new opt-in permission `sources:read_all` (in `OptInPermissions`, no default role)
  reads everything. The legacy `users.role === "admin"` bypass is gone.
- **Permissions** ([`lib/rbac.ts`](../lib/rbac.ts)): `sources:read` now means "use the Sources pages and read
  sources visible to you". New: `sources:manage` (administer any source without reading it), `settings:manage`,
  `members:manage`, `audit:read`, `apikeys:manage`, `billing:manage` (Admin by default), and `sources:read_all`
  (opt-in). `isKnownPermission()` validates role edits. `createDefaultRolesForWorkspace` is idempotent and
  assigns the Admin role to legacy admins with no `roleId` (replaces the auto-heal A1 removed from `auth()`).
- **Documents** (`app/api/documents/**`): list = metadata only (never `rawContent`), cursor pagination
  (`limit`, `cursor`, `q`), filtered to visible sources. `GET /:id` checks visibility (`?content=true` for text).
  POST/DELETE need `sources:write` plus the right to manage the source; writes go through
  `modules/sources/pipeline.ts` (`upsertDocument`, `deleteDocumentById`). Upload too.
- **Sources** (`GET /api/sources`, delete, config, duplicate, folders, GitHub repos): each row carries
  `visibility`, `sharedRoleIds`, `isOwner`, `canRead`, `canManage`, `canChangeVisibility`. Private sources of
  others are hidden unless you hold `sources:manage` (then metadata only).
- **Chats** ([`lib/chat-access.ts`](../lib/chat-access.ts)): sessions belong to `userId`; `visibility`
  `private|workspace`. Readers of a shared chat can read/export/rate; only the owner renames, deletes, shares,
  or continues it. Ownerless legacy chats: admins (`members:manage` / `teams:manage`) only, never shareable.
  Citations from sources the reader can't open are redacted ([`app/api/chats/redact.ts`](../app/api/chats/redact.ts)).
  The Ask history has a "Share with workspace" toggle (owner only) with a confirm that warns about private-source answers.
- **Notifications**: per-person read state in `NotificationRead`; old `isRead=true` rows stay read; text sanitized
  on read ([`app/api/notifications/sanitize.ts`](../app/api/notifications/sanitize.ts)); only in-app links.
- **Invites**: team ids must belong to the caller's workspace; email built by
  [`invite-email.ts`](../app/api/teams/members/invite-email.ts) with every value escaped.
- **Memory / projects / dashboard / context stats** only count and show items from visible sources;
  dashboard "recent questions" come from chats the user may open.

## Decisions

- **Default visibility by type, not a data migration.** Unset `permissions` = `private` for personal types
  (Gmail, calendars, Outlook) and `everyone` for workspace tools. This keeps today's behaviour for Slack/Notion/
  Drive/GitHub/Linear and closes the mailbox leak without touching rows. Legacy `"admins"` ("Restricted") = private.
- **`sources:read_all` lives outside `Permissions`** so `legacyRoleFor` ("has every permission ⇒ admin") still works.
- **Managing ≠ reading.** `sources:manage` lets an admin delete or re-scope any source but not read it. Only the
  owner can re-share a personal mailbox (an admin flipping it to "everyone" would be a disclosure).
- **Chat mutations are owner-only** even when shared (a reader deleting a shared chat would be destructive).
  Rating answers is allowed for readers.
- **Derived memories are deleted with their document/source**, otherwise `sourceDocumentId` becomes null and the
  memory would look hand-written and become visible to everyone.
- **Read-time sanitizing** of notifications: whoever writes them (sync jobs etc.) can't leak a token to a broadcast.
- `GET /api/teams/roles` no longer seeds roles on read.

## Gotchas

- Route files may only export route handlers; helpers live next to them (`shared.ts`, `redact.ts`, `read-state.ts`,
  `invite-email.ts`).
- Prisma rejects non-UUID ids for `@db.Uuid` columns with a 500; every `:id` is validated first.
- `{ userId: { not: X } }` excludes NULL rows in SQL, which is what the "shared" chat filter wants.
- Raw SQL `IN (...)` needs a non-empty list: projects use a nil UUID placeholder.

## How to test it

```
TEST_DATABASE_URL=postgresql://postgres@localhost:5433/corely_test DATABASE_URL=postgresql://postgres@localhost:5433/corely_test \
  npx vitest run lib/source-visibility.test.ts lib/source-access.test.ts app/api/documents app/api/chats \
  app/api/notifications app/api/teams app/api/memory app/dashboard/dashboard-data.test.ts
```
[`lib/test-access-fixtures.ts`](../lib/test-access-fixtures.ts) builds a workspace with every visibility case and
mocks `auth()`/`requirePermission()` (`actAs(user)`). SQL: `prisma/sql/012_data_access_rbac.sql` (new permissions on
roles with `teams:manage`) and `prisma/sql/015_backfill_admin_roles.sql` (legacy admins → Admin role); both idempotent.

## Still open

- `/api/ask` must use `findWritableChat` before appending to a session and set `userId` on any session it creates;
  `/api/search` still has its own `role === "admin" || sources:read` rule and must call `getVisibleSourceIds`.
- Sources UI should read `visibility`/`canManage` from `GET /api/sources` (it shows unset Slack as "Restricted"),
  offer "Private / Roles / Everyone", and page documents with `nextCursor`. Settings role editor needs labels for the
  new permissions (`sources:manage`, `sources:read_all`, `settings:manage`…).
- `lib/insights-generator.ts` builds insights from all workspace documents; it should take the visible source ids.
- `[sourceId]/sync|status|history` should use `getSourceForUser` (`canManage` to sync, `canRead` for history).
- Per-document ACL mirroring from the source tools is CON-02 (Wave 2, B4). Invite links instead of emailed temporary
  passwords need A1's token helper.
- Owner decision: whether any role should get `sources:read_all` (e.g. a compliance role).
