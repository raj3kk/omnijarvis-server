-- OmniJarvis D1 migration 0046 - hub v57 app self-update policy.
-- Current release row carries min supported version_code (force update
-- below it), an update kill-switch, and a rollback note shown in-app.
ALTER TABLE releases ADD COLUMN min_version_code INTEGER NOT NULL DEFAULT 0;
ALTER TABLE releases ADD COLUMN update_blocked INTEGER NOT NULL DEFAULT 0;
ALTER TABLE releases ADD COLUMN rollback_note TEXT NOT NULL DEFAULT '';
INSERT OR IGNORE INTO d1_migrations (name, applied_at) VALUES ('0046_app_update_policy.sql', CAST(strftime('%s','now') AS INTEGER)*1000);
