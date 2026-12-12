-- OmniJarvis D1 migration 0059 — selling launch (hub v70, app 2.0.0-PRO vc165).
-- Support tickets table + rel-2.0.0 current release.
-- Trial/grace koi nayi table nahi maangte: trial subscription row hai
-- (billing_period trial, amount 0), grace subscription status hai.
CREATE TABLE IF NOT EXISTS support_tickets (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL,
  category TEXT NOT NULL,
  message TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open',
  admin_note TEXT,
  created_at INTEGER NOT NULL,
  decided_at INTEGER
);
UPDATE releases SET is_current = 0 WHERE is_current = 1;
INSERT INTO releases (id, version, version_name, version_code, size_bytes, size_label, sha256, drive_file_id, changelog, is_current, created_at, published_by) VALUES ('rel-2.0.0', '2.0.0', '2.0.0-PRO', 165, 98334572, '93.78 MiB', 'a8967ae5b8913853373a19cccd7b00a00ae5b51c8dde55bacd395528957f81fd', '1fv9NSxQt4dQgBvvuFrmNc5efcyS010CJ', '["Selling launch: khud signup karo email code se, licence apne aap banti hai","7-din Pro trial muft, card nahi chahiye, ek email par ek baar","Plan aur trial ki saaf jaankari Licence section me, support ticket ka raasta","UPI payment jald chalu hoga, tab tak paisa kahin mat bhejo"]', 1, CAST(strftime('%s','now') AS INTEGER)*1000, 'selling-launch-2000') ON CONFLICT(id) DO UPDATE SET is_current = 1;
INSERT OR IGNORE INTO d1_migrations (name, applied_at) VALUES ('0059_selling_launch_support_release200.sql', CAST(strftime('%s','now') AS INTEGER)*1000);
