-- Hub v74: Backend Live View in owner-only /test console.
-- Tables also created lazily by ensureTestTables() so deploy order
-- can never break the route.
CREATE TABLE IF NOT EXISTS test_runs (id TEXT PRIMARY KEY, section_id TEXT, task TEXT, intent TEXT, state TEXT, detail TEXT, started_at INTEGER, updated_at INTEGER);
CREATE TABLE IF NOT EXISTS test_agent_status (id TEXT PRIMARY KEY, section_id TEXT, agent TEXT, status TEXT, detail TEXT, updated_at INTEGER);
INSERT OR IGNORE INTO d1_migrations (name, applied_at) VALUES ('0061_backend_live_view.sql', CAST(strftime('%s','now') AS INTEGER)*1000);
