# 35 · Memory governance: admins see, correct and delete what Noviant remembers (M1)

Owner request: "If we are ingesting data or taking memory from the different connectors, the admin should
see what is remembered in the workspace, and edit, modify or delete it."

## What we built

- **Permission `memory:manage`** ([`lib/rbac.ts`](../lib/rbac.ts) `FeaturePermissions`): Admin default role;
  [`prisma/sql/090_memory_admin.sql`](../prisma/sql/090_memory_admin.sql) adds it to stored roles holding
  `teams:manage` or `settings:manage` (plus two small indexes). Kept out of `Permissions` so the legacy
  "holds every permission = admin" check (SSO break-glass) doesn't change, same as `workflows:*`.
- **Admin library** [`lib/memory/admin.ts`](../lib/memory/admin.ts): list with provenance, filters and facets;
  edit; delete; bulk archive/restore/delete; "forget everything learned from" a source or document; stop /
  resume extraction.
- **API** (all `requirePermission("memory:manage")`, workspace-scoped, audited):
  `GET /api/admin/memory`, `PATCH|DELETE /api/admin/memory/:id`, `POST /api/admin/memory/bulk`,
  `POST /api/admin/memory/forget`, `PUT /api/admin/memory/extraction` ([`app/api/admin/memory/`](../app/api/admin/memory)).
  Audit actions: `memory.update` (field names + status from/to, never text), `memory.delete`,
  `memory.bulk_delete|bulk_archive|bulk_restore` (requested/affected/skipped), `memory.forget_source`
  (deleted count, stopFuture), `memory.extraction_stop|extraction_resume`.
- **UI**: Memory page → "Manage memory" view (only with `memory:manage`, `?view=manage`):
  [`components/admin/ManageMemory.tsx`](../app/dashboard/memory/components/admin/ManageMemory.tsx). Honest
  header, per-source cards ("Linear – Platform · 3 memories", actions: show, stop/resume learning, forget),
  search + filters (source, category, status, origin, author, added, low confidence, corrected), desktop table
  with checkboxes and bulk bar, phone rows with an action sheet and a select mode, edit dialog with provenance
  ([`AdminMemoryDialog.tsx`](../app/dashboard/memory/components/admin/AdminMemoryDialog.tsx)), forget dialog.
- **Corrections win over extraction** ([`lib/memory/edits.ts`](../lib/memory/edits.ts), [`extract.ts`](../lib/memory/extract.ts)):
  every human edit (admin view AND the normal Memory page PATCH) stamps `editedById/editedAt`. Extraction never
  updates, removes or supersedes such a row; it still "uses up" the item so the uncorrected version isn't added
  back. Sources/documents turned off are skipped before any model call.

## Decisions

- **Privacy over completeness.** Other people's `private` memories are never listed — only counted
  ("1 private memory hidden"); only the author (and erasure flows) can delete them. `memory:manage` is a
  governance right, not a read-everything right: memories from documents the admin can't open (source
  visibility + document ACL, `lib/document-access.ts`) are listed **redacted** (no title, content, topic,
  tags, document title or link) but can be archived, restored or deleted. Trade-off: an admin can delete
  something they can't read. We accept it because the alternative (unremovable memories, or showing the text)
  is worse; deletions are audited.
- **Search never matches redacted text** (only title/content of readable rows, plus source names), otherwise
  repeated searches would leak the content one yes/no at a time. Metadata (type, status, confidence, connector)
  is still filterable.
- **Source names of someone's private source** are shown to admins who administer sources (`sources:manage`,
  as on the Sources page) and replaced by "A private source" for a memory steward without it.
- **Origin key, not original text.** To recognise a corrected item on re-extraction after its title changed, the
  first correction stores a hidden badge `orig:<sha256(type|normalised title)>` (never shown; `visibleBadges`
  hides it). A hash, so a correction that removes something sensitive doesn't keep a copy.
- **Extraction opt-out lives in `Source.config`** (`memoryExtraction: "off"`, `memoryExtractionOffDocuments: [ids]`,
  max 2000), not `Document.metadata`: the pipeline rewrites document metadata on every sync. Written with a
  single jsonb UPDATE so a concurrent config change isn't lost. Skipped documents are marked read for project
  backlogs so a project's "Update memory" batch can't get stuck on them.
- **Admin edits don't run the automatic supersede rule**: the admin sets status explicitly (in force /
  superseded / archived). Archive and restore count as corrections (sticky against extraction).
- **A text edit that can't be re-embedded clears the old vector** (`afterMemorySaved`), so a corrected memory
  isn't found by what it used to say; keyword search still finds it.
- **Forget deletes corrected rows too** (the admin asked to forget the source); memories people wrote that cite
  the document are kept. Deleting the document itself still deletes its extracted memories (080 trigger).

## Gotchas

- Deleting one extracted memory is not a tombstone: if the document changes, extraction can learn it again. The
  UI says so and suggests Archive (sticky) or "stop learning from this document".
- The shared dev server's Prisma client was generated before `editedById/editedAt` existed, so
  `/api/admin/memory` 500s there until it restarts. Screenshots used the real `listMemoriesForAdmin` output
  against the QA DB served as a fixture (scratchpad `m1-shot.js`).
- `withTopic` used to drop every hidden badge; it now keeps the origin badge, and the Memory page PATCH
  carries hidden badges over when tags are replaced.

## How to test it

```
npx vitest run lib/memory/edits.test.ts
TEST_DATABASE_URL=postgresql://postgres@localhost:5433/corely_test DATABASE_URL=postgresql://postgres@localhost:5433/corely_test \
  npx vitest run app/api/admin/memory lib/memory app/api/memory
```
Covers: 403 for non-admins on every endpoint / 401 signed out, private hiding + counts, restricted-document
redaction and search, edit → re-embed + editedBy + audit without content, re-extraction keeps the correction
(no duplicate, no supersede, not removed), member edits stamp too, bulk counts + superseded rows restored,
forget-by-source/document counts, stop/resume extraction, filters. In the app: Memory → "Manage memory".

## Still open

- **Owner / coordinator**: restart the dev server (stale Prisma client). Apply `090_memory_admin.sql` in prod.
- Settings → Roles permission picker (`app/dashboard/settings/components/shared.tsx`, not mine) needs
  `{ value: "memory:manage", label: "Manage everything Noviant remembers" }` (it doesn't list `workflows:*` either).
- Sources pages could show "Learning paused" from `Source.config.memoryExtraction` (not my files).
- Per-document opt-outs are keyed by document id; if a connector deletes and re-creates a document, the
  opt-out is lost (the source-level switch is not).
- No undo for bulk delete; a "recently deleted" bin would need a table.
