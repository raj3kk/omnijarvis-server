-- Hub v71: Browser-Test console (owner-only /test). Tables also created
-- lazily by ensureTestTables() so deploy order can never break the route.
CREATE TABLE IF NOT EXISTS test_sections (id TEXT PRIMARY KEY, title TEXT, memory TEXT, pending TEXT, created_at INTEGER, updated_at INTEGER);
CREATE TABLE IF NOT EXISTS test_messages (id TEXT PRIMARY KEY, section_id TEXT, role TEXT, text TEXT, created_at INTEGER);
CREATE TABLE IF NOT EXISTS test_logs (id TEXT PRIMARY KEY, section_id TEXT, actor TEXT, event TEXT, detail TEXT, created_at INTEGER);
CREATE TABLE IF NOT EXISTS test_sites (id TEXT PRIMARY KEY, section_id TEXT, title TEXT, html TEXT, created_at INTEGER);
INSERT OR IGNORE INTO d1_migrations (name, applied_at) VALUES ('0060_browser_test_console.sql', CAST(strftime('%s','now') AS INTEGER)*1000);
