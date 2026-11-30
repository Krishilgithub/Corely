-- 032_billing.sql — Stripe webhook idempotency and plan-limit counting (Wave 2, B7, ENT-26).
-- Idempotent: safe to run more than once. Applied by `npm run db:sync`.

-- One row per Stripe event the webhook received (app/api/billing/webhook, lib/billing/webhook.ts).
-- The primary key makes delivery idempotent: a redelivered event that was processed is skipped.
-- invoice.paid / invoice.payment_failed rows also date the past-due grace period (lib/billing/limits.ts).
CREATE TABLE IF NOT EXISTS billing_events (
  id             text PRIMARY KEY,                       -- Stripe event id (evt_…)
  type           text NOT NULL,
  workspace_id   uuid REFERENCES workspaces(id) ON DELETE CASCADE,
  status         text NOT NULL DEFAULT 'processing',     -- processing | processed | failed | ignored
  stripe_created timestamptz NOT NULL,                   -- event.created
  received_at    timestamptz NOT NULL DEFAULT now(),
  processed_at   timestamptz,
  error          text
);
CREATE INDEX IF NOT EXISTS billing_events_workspace_type_idx ON billing_events (workspace_id, type, stripe_created);

-- Same rule as 001_hardening.sql: no direct access through Supabase's anon/authenticated roles.
ALTER TABLE billing_events ENABLE ROW LEVEL SECURITY;

-- Limit checks count per workspace (lib/billing/limits.ts).
CREATE INDEX IF NOT EXISTS documents_workspace_id_idx ON documents (workspace_id);
CREATE INDEX IF NOT EXISTS users_workspace_id_idx ON users (workspace_id);
CREATE INDEX IF NOT EXISTS chat_messages_user_created_idx ON chat_messages (created_at) WHERE sender = 'user';
