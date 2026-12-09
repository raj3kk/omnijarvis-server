-- OmniJarvis D1 migration 0033 — hub_deploys table (hub deploy history, hub v44, H2-7).
-- The hub never knew its own deploy history (the only record lived in
-- work/server-v*/DEPLOY_NOTES.md on the agent VM). One row per Worker
-- upload, recorded by the deploy script via POST /api/admin/deploys/record
-- (x-internal-secret) right after a successful upload; GET /api/admin/deploys
-- (owner session) lists it in the /admin System tab.
-- Rows carry public identifiers only (hub version, git SHA, bundle size) — no secrets.
-- Seeds ONE row: the verified v43 deploy (merge 7205f4874f1890048a945a970b628fcedbc4f812,
-- bundle 645,813 bytes, deployed 2026-12-08 ~23:05 IST per work/server-v43/DEPLOY_NOTES.md —
-- the timestamp is approximate, from the deploy record). No older rows are seeded:
-- the v42 bundle size is not on record, and seeding a guess would be fake history.
-- History starts clean at v44: every deploy from v44 on is recorded by the script.
-- Non-destructive: CREATE TABLE IF NOT EXISTS + index + one INSERT OR IGNORE.
CREATE TABLE IF NOT EXISTS hub_deploys (
  id TEXT PRIMARY KEY,
  hub_version TEXT NOT NULL,
  git_sha TEXT NOT NULL,
  deployed_at INTEGER NOT NULL,
  bundle_bytes INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'live',
  note TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_hub_deploys_deployed ON hub_deploys(deployed_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS idx_hub_deploys_version_sha ON hub_deploys(hub_version, git_sha);
INSERT OR IGNORE INTO hub_deploys (id, hub_version, git_sha, deployed_at, bundle_bytes, status, note, created_at) VALUES ('dep-43-1796751300000', '43', '7205f4874f1890048a945a970b628fcedbc4f812', 1796751300000, 645813, 'live', 'admin panel (PR #41)', 1796751300000);
INSERT OR IGNORE INTO d1_migrations (name, applied_at) VALUES ('0033_hub_deploys.sql', CAST(strftime('%s','now') AS INTEGER)*1000);
