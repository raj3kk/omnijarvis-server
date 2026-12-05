-- OmniJarvis D1 migration 0022 — catalog admin (Admin Panel Slice 2, hub v24).
-- Adds the columns the /admin catalog CRUD needs to skill_catalog:
-- enabled (a disabled skill stops appearing in the phone catalog and
-- cannot be installed, but existing installs stay put), source
-- ('seed' = migration-seeded starter skill, 'admin' = created from
-- /admin), updated_at (set on every admin edit/enable/disable; NULL
-- for seeds). The STARTER_SKILLS test rule (tests/skills-catalog.test.ts
-- C-T6/C-T7: SQL rows match STARTER_SKILLS exactly) is untouched: it
-- parses the 0018/0019/0020 INSERTs, which keep their 7-column shape;
-- the new columns arrive here with defaults, so every seed row reads
-- enabled=1, source='seed' without any re-seed.
-- D1: omnijarvis-db (37a7ff24-9fd2-40f9-b122-82cdaea7e79d).
-- Non-destructive: ALTER TABLE ADD COLUMN + index only.
ALTER TABLE skill_catalog ADD COLUMN enabled INTEGER NOT NULL DEFAULT 1;
ALTER TABLE skill_catalog ADD COLUMN source TEXT NOT NULL DEFAULT 'seed';
ALTER TABLE skill_catalog ADD COLUMN updated_at INTEGER;
CREATE INDEX IF NOT EXISTS idx_skill_catalog_enabled ON skill_catalog(enabled, created_at);
INSERT OR IGNORE INTO d1_migrations (name, applied_at) VALUES ('0022_catalog_admin.sql', CAST(strftime('%s','now') AS INTEGER)*1000);
