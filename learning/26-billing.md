# 26 · Billing, plans and metering (ENT-26, AI-08 budget UI)

## What we built

- **Plans** in [`lib/billing/plans.ts`](../lib/billing/plans.ts): Free, Team, Business, Enterprise with limits for seats,
  sources, documents, questions/month, stored text (MB) and AI spend/month. Team and Business are per seat, and their
  document, question, storage and AI limits grow with seats bought. `resolvePlan()` turns a workspace row into effective
  limits (signup "trial" = Team with 5 seats for 14 days, then Free; canceled = Free; Enterprise seats =
  `Workspace.seatLimit`). The file is browser-safe, so the Billing tab and the public [pricing page](../app/pricing/page.tsx)
  render the same numbers the server enforces (`planLimitLines`).
- **Limits** in [`lib/billing/limits.ts`](../lib/billing/limits.ts): `assertWithinLimit(workspaceId, resource, amount)` throws
  `LimitExceededError` (routes answer 402 with its message). Counts: seats (users not deactivated + active/invited
  memberships, each person once), sources, documents, user chat messages this UTC month, `octet_length(raw_content)`.
  The "questions" check also stops at the plan's monthly AI allowance. Past due → 7-day grace → read-only; `unpaid` → read-only.
  `getBillingOverview()` feeds the UI.
- **Stripe** ([`lib/billing/stripe.ts`](../lib/billing/stripe.ts), [`lib/billing/webhook.ts`](../lib/billing/webhook.ts)) and routes in
  [`app/api/billing/`](../app/api/billing): `checkout` (subscription Checkout, seats = quantity, customer created once),
  `portal` (Customer Portal), `webhook` (raw-body signature check, idempotent), `usage` (plan + meters + AI spend),
  `budget` (workspace monthly AI budget).
- **UI**: [Billing tab](../app/dashboard/settings/components/BillingTab.tsx) (plan, status, meters, plan comparison, checkout,
  portal/invoices) and the AI budget card in the [AI tab](../app/dashboard/settings/components/AiTab.tsx).
- Upload route checks documents, storage and (first upload) sources. Job `billing.reconcile`
  ([`lib/jobs/register/billing.ts`](../lib/jobs/register/billing.ts)) re-syncs every subscription from Stripe.

## Decisions

- **Webhook re-fetches the subscription** instead of trusting the event body. Stripe doesn't order deliveries; reading the
  current subscription makes every event converge on the truth, so a late `updated` can't undo a `deleted`.
- **Idempotency table, not the job queue**: `billing_events` ([`prisma/sql/032_billing.sql`](../prisma/sql/032_billing.sql)).
  The claim is one `INSERT … ON CONFLICT DO UPDATE … WHERE status='failed'` so concurrent redeliveries can't both run,
  and failed events are retried when Stripe redelivers (we answer 500). Processing inline keeps the plan current by the
  time the user lands back from Checkout (the queue would add up to a cron tick of delay).
- **Grace period dated from events**, not a new column: the first `invoice.payment_failed` after the last `invoice.paid`.
  Nothing a workspace admin can edit (settings JSON is admin-writable) decides limits.
- **Metadata workspace id is only trusted** when that workspace has no Stripe customer yet or the same one.
- **Trial without touching signup**: `plan = "trial"` + `createdAt` gives a real 14-day end date.
- **AI budget**: the plan's allowance is checked in `assertWithinLimit("questions")`; the workspace's own
  `llmMonthlyBudgetUsd` stays in lib/usage.ts `checkBudget`. The lower one wins. Saved with an atomic `jsonb_set`.
- **`BILLING_ENFORCEMENT`**: `off` for self-hosting; unset means on, except under Vitest (`NODE_ENV=test`), so other areas'
  fixtures (6 sources, 4 users on Free) don't trip limits. Billing tests set it to `on`.

## Gotchas

- stripe v23 (API `2026-11-18`): `current_period_end` lives on subscription **items**, and an invoice's subscription is
  `invoice.parent.subscription_details.subscription`.
- Signature verification needs the exact bytes: `await request.text()`, never `request.json()`.
- New tables need RLS enabled in their own SQL file: 001_hardening.sql runs before later files.

## How to test it

- `TEST_DATABASE_URL=… DATABASE_URL=…corely_test npx vitest run lib/billing app/api/billing app/api/sources/upload`
  (plan resolution, every limit, grace/read-only, webhook signature rejection, idempotency, retry after failure,
  out-of-order events, checkout permission/missing env/seat floor, portal, budget, usage visibility).
- Local Stripe: set the env vars below with test keys, `stripe listen --forward-to localhost:3200/api/billing/webhook`
  (use its `whsec_…`), open Settings → Billing, choose Team, pay with 4242 4242 4242 4242.

## Still open (owner)

- Env: `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `STRIPE_PRICE_TEAM_MONTHLY`, `STRIPE_PRICE_TEAM_ANNUAL`,
  `STRIPE_PRICE_BUSINESS_MONTHLY`, `STRIPE_PRICE_BUSINESS_ANNUAL`; optional `STRIPE_PRICE_ENTERPRISE`,
  `STRIPE_PORTAL_CONFIGURATION_ID`, `BILLING_ENFORCEMENT=off` (self-hosted).
- Stripe dashboard: products Team ($20/seat/mo, $192/seat/yr) and Business ($40/seat/mo, $384/seat/yr) as per-unit
  recurring prices; webhook `https://noviant.krishilagrawal.dev/api/billing/webhook` with the six events in
  `HANDLED_EVENT_TYPES`; Customer Portal with invoice history, payment method update, cancel, and subscription update
  (quantity + switch between the four prices); Smart Retries/dunning ≥ 7 days.
- Prices and limits are a product decision: change them in plans.ts only.
- Enterprise: set `plan='enterprise'` and `seat_limit` on the workspace (or a subscription on `STRIPE_PRICE_ENTERPRISE`).
- Connector syncs don't check the document/storage limits yet (pipeline owner), and `billing.reconcile` needs a daily
  enqueue from the scheduler.
