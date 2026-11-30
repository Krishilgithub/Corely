-- Compliance, audit trail and public API (ENT-10, ENT-11, ENT-18). Idempotent.

-- Audit log: the chain is walked per workspace in (created_at, id) order; the viewer filters by
-- workspace + time, action and actor.
CREATE INDEX IF NOT EXISTS audit_logs_workspace_created_idx ON audit_logs (workspace_id, created_at, id);
CREATE INDEX IF NOT EXISTS audit_logs_workspace_action_idx ON audit_logs (workspace_id, action);
CREATE INDEX IF NOT EXISTS audit_logs_user_idx ON audit_logs (user_id);

-- API keys are looked up by the sha256 of the presented key.
CREATE UNIQUE INDEX IF NOT EXISTS api_keys_key_hash_key ON api_keys (key_hash);

-- Exports: list per workspace/user, expire by date.
CREATE INDEX IF NOT EXISTS data_exports_workspace_idx ON data_exports (workspace_id, created_at);
CREATE INDEX IF NOT EXISTS data_exports_expires_idx ON data_exports (expires_at) WHERE status = 'ready';
