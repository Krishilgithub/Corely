# Platform hardening, CI and repo hygiene

Gaps closed: ENT-16, ENT-17 (database part), ENT-20, ENT-21, ENT-22 (framework + route guard), ENT-24, ENT-29, ENT-30.

## What we built
- **Token encryption v2** ([`lib/crypto.ts`](../lib/crypto.ts)): AES-256-GCM, random 12-byte IV, format
  `v2:<keyId>:<iv>:<tag>:<data>` (base64url), the `v2:<keyId>` header bound as AAD. Keys come from
  `ENCRYPTION_KEYS` (`k2:<b64>,k1:<b64>`, first one encrypts). Legacy crypto-js values (`U2FsdGVkX1…`)
  still decrypt with `ENCRYPTION_KEY`; with no `ENCRYPTION_KEYS`, key `k0` is derived from
  `ENCRYPTION_KEY` (HKDF-SHA256), so deploys keep working with no env change.
  [`scripts/rotate-encryption.ts`](../scripts/rotate-encryption.ts) re-encrypts `sources.access_token`,
  `sources.refresh_token` and any ciphertext found inside `workspaces.settings`, `users.preferences`,
  `sources.config`, `oauth_states.data`. Dry run by default, `--apply` writes.
- **Email** ([`lib/email.ts`](../lib/email.ts)): `EMAIL_PROVIDER=resend|smtp|log`. Resend over `fetch`,
  SMTP via nodemailer (legacy `EMAIL_USER`/`EMAIL_PASS` = Gmail still works), `log` for development.
  Escaped templates (`passwordResetTemplate`, `inviteTemplate`), `sendEmail({ to, subject, html, text })`
  plus the old positional `sendEmail(to, subject, html)`, `sendPasswordResetEmail`, new `sendInviteEmail`.
- **Logging** ([`lib/logger.ts`](../lib/logger.ts)): one JSON line per log, request context via
  AsyncLocalStorage, redaction of secrets (by key), user content (prompt/question/answer/messages… by key),
  and emails/tokens/ciphertexts/secret query params inside any string. `withRequestLogging(handler)` adds
  a request id, logs status + duration, echoes `x-request-id`, and turns a throw into a generic 500.
- **Tracing** ([`instrumentation.ts`](../instrumentation.ts)): registers OpenTelemetry (OTLP/HTTP) only
  when `OTEL_EXPORTER_OTLP_ENDPOINT` is set, through a redacting exporter that drops `input.value`,
  `output.value`, `llm.*messages*`, `gen_ai.*` prompt attributes. `onRequestError` logs uncaught errors.
- **Health** ([`app/api/health/route.ts`](../app/api/health/route.ts)): `GET /api/health` → 200 with
  version, commit, DB latency; 503 "Database unreachable" with no details.
- **Route guard test** ([`app/api/route-auth.test.ts`](../app/api/route-auth.test.ts)): parses every
  `app/api/**/route.ts` with the TypeScript compiler and fails if an exported handler never reaches
  `auth()`/`requirePermission()`/OAuth state/cron secret/webhook signature checks (following local and
  imported helpers). `PUBLIC_ROUTES` (with reasons) and `KNOWN_OFFENDERS` (with the gap that fixes them).
- **CI** ([`.github/workflows/ci.yml`](../.github/workflows/ci.yml)): lint, typecheck, vitest against a
  `pgvector/pgvector:pg16` service (schema pushed, `prisma/sql/*.sql` applied), `next build` with dummy
  env, `npm audit` (report-only), gitleaks on the working tree.
- **DB hardening** ([`prisma/sql/001_hardening.sql`](../prisma/sql/001_hardening.sql)): RLS on every
  `public` table (loop, so new tables are covered on re-run), REVOKE of table/sequence/function privileges
  and default privileges from `anon`/`authenticated`, `search_path` pinned on `match_chunks` and EXECUTE
  limited to `service_role`. Idempotent; skips Supabase-only roles on plain Postgres.
- **Hygiene:** `.mcp.json` deleted and ignored; `.gitignore` no longer ignores `.github/` and allows
  `.env.example`; `.env.example` documents every variable; README rewritten; `build_output.txt` and the
  seven `scripts/fix-*.js` codemods deleted (nothing referenced them except `.dockerignore`).

## Decisions
- **GCM via `node:crypto`, not a KMS yet.** A KMS adds an account, IAM and per-request latency; a keyring
  in env with key ids gives rotation now, and the `v2:<keyId>` header leaves room for a `v3` envelope
  scheme (KMS-wrapped data keys, per-tenant keys) without touching stored values.
- **Rotation script instead of lazy re-encrypt on read.** Re-encrypting inside `decrypt()` would make
  every read a write. One explicit, dry-run-first script is easier to reason about and audit.
- **Decrypt now throws on a bad value** (the old code returned `""`). Callers already treat a missing token
  as an error; a silent empty token was worse.
- **Resend over SES/Postmark:** plain HTTPS API (works on Vercel without SDKs), free tier, DKIM on a
  verified domain. SMTP stays as the escape hatch. `log` refuses in production so nothing claims a
  password-reset email went out when it did not.
- **Own logger instead of pino:** no new dependency (package.json is frozen this wave), and the redaction
  policy is shared by logs and spans (`redactAttributes`).
- **Static route guard instead of calling every handler:** calling handlers needs a DB and mocks for each
  route; the AST scan runs in milliseconds, catches new routes on day one, and its allowlists document
  why each public route is public. It is a floor, not proof: a handler that calls `auth()` but forgets
  `where: { workspaceId }` still passes (that needs DB-backed tests per route).
- **RLS with no policies** (as in [03](03-supabase-rls.md)): the app uses the table owner and the service
  role, which bypass RLS; the public API gets nothing.

## Gotchas
- `CREATE OR REPLACE FUNCTION match_chunks` (in `scripts/init-pgvector.ts`) resets its settings, so the
  pinned `search_path` is lost each time it runs. Re-run `001_hardening.sql` after it (CI applies it last),
  or add `SET search_path = public, extensions, pg_temp` to that function definition.
- `011_pg_cron.sql` needs Supabase's pg_cron; CI skips files marked "NOT APPLIED AUTOMATICALLY".
- The OTel SDK packages (`@opentelemetry/sdk-trace-node`, `exporter-trace-otlp-http`, `resources`) are
  installed as dependencies of the AWS ADOT package, not declared directly. They are loaded only when the
  endpoint is set; declare them in package.json before relying on tracing.
- Response headers from `Response.redirect()` are immutable; `withRequestLogging` skips `x-request-id` there.
- Test fixtures that look like real tokens trip secret scanners; keep fake tokens short or obviously fake.

## How to test it
```bash
npx vitest run lib/crypto.test.ts lib/email.test.ts lib/logger.test.ts app/api/health app/api/route-auth.test.ts
DATABASE_URL=postgresql://postgres@localhost:5433/corely_test npx tsx scripts/rotate-encryption.ts   # dry run
psql -h /tmp -p 5433 -U postgres -d corely_test -f prisma/sql/001_hardening.sql                     # idempotent
curl -s localhost:3000/api/health
```
Rotation was checked end to end on `corely_test`: a legacy crypto-js token and one nested in
`sources.config` moved to a new key with `--apply` and decrypted with only the new key set.

## Still open
- **Owner: rotate the leaked `OMNI_MCP_TOKEN`.** `.mcp.json` held it in plain text and is in git history;
  deleting the file does not un-leak it. Revoke it in the Omni/CW dashboard, issue a new one and keep it in a
  local, ignored `.mcp.json`. Optionally purge history (`git filter-repo --path .mcp.json --invert-paths`)
  and force-push. `.claude/launch.json` is also tracked despite `.gitignore`: `git rm --cached` it.
- **Owner: set `ENCRYPTION_KEYS`** in Vercel (keep `ENCRYPTION_KEY`), deploy, run
  `npx tsx scripts/rotate-encryption.ts --apply` against production, then remove `ENCRYPTION_KEY`.
- **Owner: Resend account** with the sending domain verified (DNS records for DKIM/SPF), then
  `EMAIL_PROVIDER=resend`, `RESEND_API_KEY`, `EMAIL_FROM`.
- **Owner: `docs/reports/`** holds personal documents (certificates, weekly reports, a project report):
  decide whether to move them out of the repo (and history).
- Apply `001_hardening.sql` to Supabase production (the coordinator turns it into a migration).
- When the guard test first ran, the only unguarded handlers were `webhooks/drive` and `webhooks/notion`
  (no channel-token / signature check). The connectors work (CON-05) added those checks in the same wave,
  so `KNOWN_OFFENDERS` is empty: any new unguarded handler fails CI.
- Adopt `withRequestLogging` / `logger` across routes and replace the remaining `console.*` calls;
  `/api/ask` still puts the question and answer into span attributes (now dropped by the exporter, but
  better not recorded at all). Error tracking (Sentry or similar) and SLO metrics are not set up.
- `npm audit` is report-only in CI until existing advisories are triaged; secret scanning covers the
  working tree, not history.
