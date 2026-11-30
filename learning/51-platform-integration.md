# 51 · Platform integration items (Wave 4, W4B)

Eight loose ends from the Wave 3 notes and STATUS "still to do": group-shared documents, permission
labels, bot answers in usage, at-most-once workflow actions, editing an Ask proposal, a real memory topic
column, CAPTCHA, and the learning index.

## What we built

1. **Group-shared documents.** A `document_access` row of type `external_group` now matches a reader when
   one of their principals is a member of that group in `external_group_members` (same workspace, same
   provider): an email row (`member_type = 'email'`) matches any of their emails, an `external_user` row
   matches their account id for that provider (GitHub ids lower-cased). The check is an `EXISTS` inside the
   same `documentAclSql` fragment retrieval uses ([lib/document-access.ts](../lib/document-access.ts)), so a
   group-shared document is filtered before ORDER BY / LIMIT like every other rule. Prisma filters
   (`documentAclWhere`) can't express that EXISTS, so `getDocumentAccessContext` also lists the reader's
   groups (`getUserGroups`, one indexed query) into `ctx.groups`. Indexes:
   [prisma/sql/100_group_members.sql](../prisma/sql/100_group_members.sql).
2. **Permission labels.** Every permission in `ALL_PERMISSIONS` (lib/rbac.ts) has a plain label, grouped
   (Memory and insights, Sources, Projects and workflows, People, Workspace administration) in
   [permission-options.ts](../app/dashboard/settings/components/permission-options.ts); the roles editor
   renders the groups (`PermissionChecklist` in shared.tsx) and role badges are listed in that order.
   `sources:read_all` carries a "not part of any default role" hint.
3. **/api/usage** counts `feature in ("ask", "bot")` for `myAnswersThisMonth`.
4. **At-most-once external actions** ([lib/actions/idempotency.ts](../lib/actions/idempotency.ts),
   [lib/workflows/engine.ts](../lib/workflows/engine.ts)):
   - Before calling the tool the engine writes the attempt on the step (`status = running`,
     `output.attempt = { key: "corely-step-<stepId>", number, startedAt }`). A worker retry that finds the
     step still `running` knows the call may have started.
   - Actions declare `idempotent` (true, or a function of the input). Those get the same key again in
     `ctx.idempotencyKey` and simply re-run. Declared today: `linear.create_issue` / `linear.add_comment`
     (the key becomes the client-generated `id`; a retry first looks the id up and returns the existing
     issue/comment), `outlook.create_event` (Graph `transactionId`), the set-a-value actions
     (`asana.complete_task`, `hubspot.update_deal_stage`, `salesforce.update_opportunity_stage`,
     `zendesk.update_status`) and `http.request` with PUT.
   - Anything else is never called twice blindly: the step becomes `needs_attention` with "… Check in
     <tool> whether this happened, then mark the step as done or retry it.", the run pauses in
     `needs_attention` (an active status: it counts toward the cap and can be canceled), the owner gets a
     notification and the audit log an entry. `POST /api/workflows/runs/:runId/steps/:stepId`
     `{ resolution: "done" | "retry" }` (workflows:run) resolves it; Run history shows the two buttons.
     "Retry" on a step that needs approval asks for approval again.
   - In-process and queue retries follow the same rule: a non-idempotent external action is retried only
     when the error proves the tool did nothing (429, 503, connection refused / DNS). 500/502/504, resets,
     timeouts and aborts → `needs_attention`. Approved actions (lib/workflows/approvals.ts) record the
     attempt on the approval, pass `corely-approval-<id>`, and an ambiguous failure marks the step
     `needs_attention` (Ask proposals show the same "check in <tool>" message).
5. **Edit an Ask proposal.** The proposal card has **Edit**: it loads the action's input schema from
   `GET /api/workflows/actions` (cached per page), renders the builder's `StepConfigForm`, validates with
   `z.fromJSONSchema(schema)` ([proposal-validation.ts](../app/dashboard/ask-corely/components/proposal-validation.ts))
   with plain messages, and sends `payload` to `/api/approvals/:id/decide` only when something changed. The
   server validates again with the real zod schema (unchanged, now covered by a route test).
6. **Memory topic column.** Extraction writes `OrgMemory.topic`; dedupe (`planReconcile`), supersede
   (`m.topic = …`, index `idx_org_memories_topic`), decision history, snapshots and the admin list read
   `memoryTopic(row)` (column, else legacy badge). Manual saves still write the badge in app/api/memory, so
   `afterMemorySaved` copies the badge into the column before supersede. Backfill:
   [prisma/sql/101_memory_topic.sql](../prisma/sql/101_memory_topic.sql).
7. **CAPTCHA (Cloudflare Turnstile)** on sign-up and forgot-password, and on sign-in after 3 failures for an
   email from one network (or 10 from the network): [lib/captcha.ts](../lib/captcha.ts),
   [app/login/turnstile.tsx](../app/login/turnstile.tsx). The layouts pass the site key only when both
   keys are set; otherwise nothing renders and the routes skip the check. `next.config.ts` adds
   `https://challenges.cloudflare.com` to script-src, frame-src and connect-src when the site key is set
   at build time.
8. learning/README.md rows and STATUS.md brought up to date.

## Decisions

- **EXISTS in SQL, pre-listed groups in Prisma.** One SQL path keeps retrieval index-friendly (primary
  key probe of `external_group_members` per group grant). Prisma relations can't reach an unrelated
  table, so the Prisma path uses `ctx.groups`; both are tested to agree. Contexts built by hand (API keys,
  workspace-public bot answers) hold no principals and no groups, so groups never widen them.
- **Nested groups are the connector's job.** Membership rows are stored flattened; the ACL check is one
  level. A connector that can't expand a group simply writes no members and the group matches nobody.
- **Strict at-most-once over convenience.** A 500 from Slack may or may not have posted; asking a person
  costs a click, a duplicate customer message can't be undone. 503 is treated as "not processed"
  (RFC 9110 semantics, and what Slack/Graph send when shedding load).
- **The run pauses, not fails,** on `needs_attention`: later steps may depend on the output, and "mark as
  done" continues exactly where it stopped.
- **Dual-write the topic badge for now.** app/api/memory, app/api/projects/[id]/memory and
  lib/insights/generate.ts still read `topicOf(badges)`; writing both keeps them correct until they move
  to the column.
- **CAPTCHA fails closed** (503 "try again") when Cloudflare is unreachable or our secret is rejected;
  login only needs it after failures so normal sign-ins are untouched. Tokens are checked for the form's
  `action`, so a token solved on one form can't be replayed on another.

## Gotchas

- Prisma sends a JS number in `$executeRaw` as text in some positions: `substring(b FROM $1)` silently
  became the regex form and returned NULL. Cast: `${n}::int`.
- Importing a `.tsx` client file in vitest fails (tsconfig `jsx: preserve`), so the permission list lives
  in a plain `.ts` file that shared.tsx re-exports.
- `z.fromJSONSchema` (zod 4.4) handles every askable action's schema, but JSON Schema has no custom
  messages, hence `plainMessage`.
- `next.config.ts` headers are fixed at build: set `NEXT_PUBLIC_TURNSTILE_SITE_KEY` before building.

## How to test it

```
TEST_DATABASE_URL=postgresql://postgres@localhost:5433/corely_test DATABASE_URL=$TEST_DATABASE_URL \
  npx vitest run lib/document-access.test.ts lib/actions/idempotency.test.ts lib/workflows/at-most-once.test.ts \
  "app/api/workflows/runs/[runId]/steps/[stepId]/route.test.ts" "app/api/approvals/[id]/decide/edit-proposal.test.ts" \
  app/dashboard/ask-corely/components/proposal-validation.test.ts app/dashboard/settings/components/permission-options.test.ts \
  app/api/usage lib/memory lib/captcha.test.ts app/api/auth
```
SQL: `DATABASE_URL=… npm run db:sync` applies 100/101. Turnstile test keys (always pass):
site `1x00000000000000000000AA`, secret `1x0000000000000000000000000000000AA`.

## Still open

- **Owner:** create a Turnstile widget for corely.krishilagrawal.dev and set `TURNSTILE_SECRET_KEY` and
  `NEXT_PUBLIC_TURNSTILE_SITE_KEY` in Vercel (then redeploy so the CSP includes Cloudflare).
- **Connectors (W4A / later):** write `external_group_members` (Google Groups, Entra groups, Slack user
  groups, Atlassian/Box/Dropbox groups) using the same `provider` and group id as `document_access`.
- **Other areas:** `zendesk.create_ticket` could pass Zendesk's `Idempotency-Key` header, but
  modules/sources/connectors/zendesk-client.ts has no header option; the shared provider clients
  in modules/sources/connectors (Zendesk, Atlassian, HubSpot, Salesforce, Intercom, Asana/Dropbox/Box)
  retry 5xx inside one call for every method, so a POST from a non-idempotent action can still be sent
  twice within one attempt; they should retry only 429/503 for writes (the Microsoft actions already pass
  `retryOn: [429, 503]`, Slack retries only 429).
  app/api/memory, app/api/projects/[id]/memory and lib/insights/generate.ts should read `memory.topic`;
  then the topic badge can be dropped.
- An approval left `approved` by a crash during `executeApproved` stays as is (nothing re-runs it, which
  is at-most-once, but the run waits forever); a sweep could move such runs to `needs_attention`.
