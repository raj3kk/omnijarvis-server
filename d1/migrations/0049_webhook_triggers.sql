-- 0049 hub v60 (vc150, B5): auth-gated webhook triggers.
-- Secret sirf hash me rehta hai, asal secret hub par kabhi nahi aata.
-- No semicolons inside string literals.
CREATE TABLE IF NOT EXISTS webhook_triggers (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  secret_hash TEXT NOT NULL,
  automation_name TEXT NOT NULL DEFAULT '',
  enabled INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_webhook_triggers_tenant ON webhook_triggers (tenant_id);
CREATE TABLE IF NOT EXISTS webhook_events (
  id TEXT PRIMARY KEY,
  webhook_id TEXT NOT NULL,
  tenant_id TEXT NOT NULL,
  command TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT 'webhook',
  created_at INTEGER NOT NULL,
  acked_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_webhook_events_pending ON webhook_events (tenant_id, acked_at, created_at);
