-- Hub v75: Web Jarvis pura app (owner-only /jarvis).
-- Table also created lazily by ensureWebTables() so deploy order
-- can never break the route.
CREATE TABLE IF NOT EXISTS web_items (id TEXT PRIMARY KEY, kind TEXT, title TEXT, body TEXT, status TEXT, meta TEXT, created_at INTEGER, updated_at INTEGER);
INSERT OR IGNORE INTO d1_migrations (name, applied_at) VALUES ('0062_web_jarvis.sql', CAST(strftime('%s','now') AS INTEGER)*1000);
