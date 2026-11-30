# 25 · Compliance, audit trail and the public API (ENT-10, ENT-18, ENT-11)

## What we built

- **Tamper-evident audit log** — [`lib/audit.ts`](../lib/audit.ts). `logAudit` (same signature) now writes a per-workspace
  hash chain: `hash = sha256(prevHash + canonicalJson(row))`, serialised with `pg_advisory_xact_lock(hashtextextended('audit:<ws>'))`
  and strictly increasing `created_at`. `verifyAuditChain` walks the chain; `anonymiseAuditActor` (erasure) and
  `purgeAuditLogsBefore` (retention) keep it verifiable. Routes: `GET /api/audit-logs` (audit:read; filters action, actor,
  from/to), `GET /api/audit-logs/export` (CSV of the filtered range, with hashes), `POST /api/audit-logs/verify`.
  Audit calls added to sources (delete/config/share/duplicate/upload), chats (create/share/rename/delete/export/last-turn),
  memory, projects, teams (create), workflows.
- **Retention** — [`lib/compliance/retention.ts`](../lib/compliance/retention.ts), stored in `workspace.settings.retention`
  (chat history days, audit days ≥ 90, documents of disconnected sources). Nightly `retention.sweep` job
  ([`lib/jobs/register/compliance.ts`](../lib/jobs/register/compliance.ts)) also expires exports after 7 days.
- **Exports** — [`lib/compliance/export.ts`](../lib/compliance/export.ts) (JSZip), job `export.build`,
  storage in [`lib/compliance/storage.ts`](../lib/compliance/storage.ts) (Supabase bucket `exports` or the DB),
  `GET/POST /api/exports`, download `GET /api/exports/:id`.
- **Erasure / account deletion** — [`lib/compliance/erasure.ts`](../lib/compliance/erasure.ts), `POST /api/compliance/erasure`,
  `GET/DELETE /api/compliance/account`.
- **Workspace deletion** — [`lib/compliance/workspace-deletion.ts`](../lib/compliance/workspace-deletion.ts),
  `GET/POST/DELETE /api/workspace-deletion`, job `workspace.purge` after 30 days.
- **Public API** — [`lib/api-auth.ts`](../lib/api-auth.ts) and [`app/api/v1`](../app/api/v1): `POST /ask`, `POST /search`,
  `GET /documents`, `GET /documents/:id`, `GET /sources`, `GET /openapi.json`. Keys: `ck_live_` + 40 base62 chars, sha256
  stored (unique index), scopes, expiry, revoke, `apikeys:manage` only.
- UI: Settings → Audit log, Data & privacy, API keys.

## Decisions

- **Advisory lock + transaction per audit write** instead of a sequence column: no schema change, and the chain order is
  just `(created_at, id)` because the writer makes `created_at` strictly increasing under the lock.
- **Actor digest in `metadata._actor`**: hashing user id/IP/agent directly would make GDPR erasure break the chain. The
  digest is hashed instead; erasure blanks the fields, verification checks the digest only while `user_id` is set.
  Re-attributing a row to another user is still detected.
- **Retention anchor**: purging the oldest rows records the last deleted hash in an `audit.retention_purge` event; the
  verifier starts the chain there. Rows written before the chain (hash null) are reported as "unchained", not failures.
- **API keys never act as a person**: they read only sources whose visibility is "everyone" and drop every
  `acl_mode = 'restricted'` document (even ones open to "anyone in workspace"), applied in SQL (empty principals) and
  again after retrieval.
- **Workspace export never widens access**: content of sources/documents the requesting admin can't read in the app, and
  other people's private chats, are counted in `manifest.json` instead of exported. Secrets are excluded by explicit
  selects plus a key-name filter on JSON blobs (`stripSecrets`).
- **DB storage fallback** for exports: base64 in `data_exports.storage_path` (`db:` prefix) capped at 8 MB — no schema
  change was available. List endpoints never select `storage_path`.
- **Purge job has `workspace_id = null`**: deleting the workspace would otherwise cascade-delete the running job row.
- **Self-rescheduling sweep** (per-day dedupe key) plus a bootstrap enqueue in `register()`, so the scheduler file stays untouched.

## Gotchas

- `jsonb` reorders keys → canonical JSON sorts keys recursively (`stableStringify`).
- `sources.user_id` is `ON DELETE RESTRICT`: account deletion reassigns workspace tools to an admin and deletes personal
  sources first; the purge deletes sources before users.
- Exporting helpers from a `route.ts` breaks `next build` type checks — shared code lives in `app/api/v1/_lib/`.
- Teams `[id]` routes still write through `writeAuditLog` (members helpers), which bypasses the chain; those rows show as
  "unchained" until that helper delegates to `logAudit`.

## How to test it

```
TEST_DATABASE_URL=postgresql://postgres@localhost:5433/corely_test DATABASE_URL=postgresql://postgres@localhost:5433/corely_test \
  npx vitest run lib/audit.test.ts lib/compliance app/api/v1
```
Manual: Settings → API keys → Create key → `curl -X POST localhost:3200/api/v1/ask -H "Authorization: Bearer ck_live_…" -d '{"question":"…"}'`.
Settings → Audit log → Verify integrity; tamper a row in psql and verify again. Data & privacy → Export my data, then run
`/api/cron/run` (or the worker) and download.

## Still open

- **Owner:** create a **private** Supabase Storage bucket named `exports` (service role writes; no public access). Without
  `NEXT_PUBLIC_SUPABASE_URL` + `SUPABASE_SERVICE_ROLE_KEY` exports are kept in the DB (≤ 8 MB, `EXPORT_DB_MAX_BYTES`).
- Optional env: `API_KEY_RATE_LIMIT_PER_MINUTE` (default 60), `EXPORT_STORAGE=db`, `EXPORT_DB_MAX_BYTES`.
- Tail truncation of the audit log is not detectable without an external copy of the head hash (SIEM streaming is not built).
- `OrgMemory` has no author column; "memories they wrote" is matched on `source_name` = name/email of hand-written memories.
- `writeAuditLog` in `app/api/workspace/members/helpers.ts` should call `logAudit`; `route-auth.test.ts` needs
  `"v1/openapi.json GET"` in PUBLIC_ROUTES (public spec on purpose).
