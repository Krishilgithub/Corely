# 23 · Document-level ACLs (CON-02), connected accounts, Ask/Sources follow-ups

## What we built

- **Who may open a document** ([`lib/document-access.ts`](../lib/document-access.ts)). A document is readable when its
  source is readable ([`lib/source-access.ts`](../lib/source-access.ts)) AND (`documents.acl_mode <> 'restricted'` OR
  the reader connected the source OR a `document_access` row matches one of the reader's principals).
  - `derivePrincipals` / `getUserPrincipals`: login email, emails of the reader's `ExternalIdentity` rows
    (tool accounts + verified alternate emails, provider `"email"`), the domains of those emails, and
    `(provider, externalId)` of each tool account.
  - `documentAclSql(ctx, docIdExpr)` for raw SQL, `documentAclWhere(ctx)` for Prisma,
    `readableDocumentIds` / `canReadDocument`, `summarizeDocumentAccess` (UI counts, never principals).
- **Retrieval** ([`lib/retrieval/hybrid.ts`](../lib/retrieval/hybrid.ts)): `hybridSearch` now requires `access`
  (from `resolveRetrievalScope`); the ACL is in the shared `scopeSql`, i.e. the WHERE of all three retrievers and the
  detail query, before ORDER BY/LIMIT. Vector matches only use chunks with `embedding_model IS NULL OR = EMBEDDING_MODEL`.
- **Applied in** `/api/ask` (chunks and project memory extracted from documents), `/api/search`, `/api/documents`
  (list + single + delete), `/api/projects/:id/documents` (list + link/unlink). Document lists return
  `access: { mode, principals }`.
- **Connected accounts API** ([`app/api/identities`](../app/api/identities)): `GET`, `DELETE /:id` (own only),
  `POST /email` (mails a 6-digit code), `POST /email/verify`. Profile → General → "Connected accounts"
  ([`ConnectedAccounts.tsx`](../app/dashboard/profile/ConnectedAccounts.tsx)).
- **Audit**: `document.create`, `document.delete`, `project.document_link/unlink`, `identity.add_email`, `identity.delete`.
- **Ask UI**: `newSession: true` (+ `title`) instead of `POST /api/chats` first; `session` and `citations` SSE events
  (the checked answer text replaces the streamed one); HTTP 402 shows the budget message; answers render with
  `urlTransform` ([`markdown-safety.ts`](../app/dashboard/ask-corely/components/markdown-safety.ts)) + `skipHtml`.
- **Sources UI**: per-source `visibility/sharedRoleIds/canManage/canChangeVisibility` drive cards, the phone sheet and
  the settings dialog (now Everyone / chosen roles / only owner, with a role picker); the documents dialog pages with
  the API cursor ("Show more"), searches server-side and shows each document's access; `?error=forbidden|plan_limit`
  toasts in [`useOAuthResult.ts`](../app/dashboard/sources/components/useOAuthResult.ts).
- Indexes: [`prisma/sql/030_document_access.sql`](../prisma/sql/030_document_access.sql) (partial index on restricted
  documents, `sources(workspace_id,user_id)`).

## Decisions

- **NOT EXISTS over restricted documents** rather than a positive EXISTS: unrestricted documents (the vast majority)
  cost one probe of a tiny partial index; Postgres plans it as one anti-join over the reader's unreadable restricted
  set. `document_access` is probed by its primary key.
- **Filter in SQL, never after LIMIT.** For pgvector 0.6 (no iterative scan) the vector query runs in a transaction
  with `SET LOCAL hnsw.ef_search = 200`, so filters inside the HNSW scan don't starve the top-k.
- **`anyone_in_workspace` matches any reader of the source** (the Corely workspace is the company).
- **GitHub logins compare case-insensitively**: B3 stores `external_user`/`github` principals and
  `ExternalIdentity(github)` ids as lower-cased logins; principals are lower-cased again and the SQL/Prisma
  match lower-cases the stored principal for `github`. Linear uses its user ids as-is.
- **SSO/SCIM links (`sso:*`, `scim:*`) are not principals** and are hidden from / not deletable in Connected accounts
  (the identity provider owns them).
- **Identity emails count as email principals**: rows are only written by OAuth callbacks (the provider verified
  the account) or by the code flow; there is no user-writable path.
- **Pending codes live in `oauth_states`** (provider `email_verification`, sha256(nonce:code), 10 min, 5 tries,
  single use) – no schema change. Not `users.preferences`: a profile PATCH could forge it.
- Keyword retrievers keep chunks of an older embedding model (their text is still valid); only similarity ignores them.

## Gotchas

- Vitest doesn't transform JSX here: client helpers that need tests go in plain `.ts` files.
- `vi.mock("@/lib/embeddings")` factories must now export `EMBEDDING_MODEL` (hybrid.ts reads it at import).
- The fixture workspace exceeds the free plan; route tests that create documents set `BILLING_ENFORCEMENT=off`.

## How to test it

```
TEST_DATABASE_URL=postgresql://postgres@localhost:5433/corely_test DATABASE_URL=postgresql://postgres@localhost:5433/corely_test \
  npx vitest run lib/document-access.test.ts app/api/identities lib/retrieval app/api/ask app/api/documents \
  app/dashboard/ask-corely app/dashboard/sources
```
`lib/document-access.test.ts` covers principal derivation, the Prisma and SQL filters for four users against
source/public/restricted documents (email, domain, external user, wrong provider, group, anyone, none, private source),
retrieval for each, "filters before LIMIT", the embedding-model filter, and the documents/search routes.

## Still open

- **external_group** principals match nobody: there is no group-membership store. Connectors should expand groups to
  users, or add a `ExternalGroupMember(userId, provider, groupId)` table (schema change for the owner).
- `app/api/chats/[sessionId]` (+ export) still redacts citations by source only: call
  `readableDocumentIds(user, citedDocIds)` there (not this agent's files).
- Provider names must match between connectors' `DocumentAccess.provider` and `ExternalIdentity.provider`
  (e.g. both `"google"` for Drive).
- Email delivery (`EMAIL_PROVIDER` + `RESEND_API_KEY` or SMTP) must be configured in production for the
  verification code; otherwise the API answers 503 with a clear message.
