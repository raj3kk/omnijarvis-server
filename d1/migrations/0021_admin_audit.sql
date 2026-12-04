-- OmniJarvis D1 migration 0021 — admin audit log (Admin Panel Slice 1, hub v23).
-- Every mutating admin action writes one row here (actor, action,
-- target, detail) — the panel's Diagnostics section reads it. Only the
-- fact is recorded: no secret value is ever written here (same rule as
-- key_audit, migration 0015). Actor is the session email for
-- session-authed calls, "admin" for the x-admin-token path.
-- D1: omnijarvis-db (37a7ff24-9fd2-40f9-b122-82cdaea7e79d).
-- Non-destructive: CREATE TABLE IF NOT EXISTS + index only.
CREATE TABLE IF NOT EXISTS admin_audit (
  id TEXT PRIMARY KEY,
  actor TEXT NOT NULL,
  action TEXT NOT NULL,
  target TEXT,
  detail TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_admin_audit_created ON admin_audit(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_admin_audit_action ON admin_audit(action, created_at DESC);
INSERT OR IGNORE INTO d1_migrations (name, applied_at) VALUES ('0021_admin_audit.sql', CAST(strftime('%s','now') AS INTEGER)*1000);
