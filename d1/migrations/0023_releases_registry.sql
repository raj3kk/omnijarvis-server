-- OmniJarvis D1 migration 0023 — releases registry (Admin Panel Slice 3, hub v25).
-- One table, `releases`: every published app release is a row (version,
-- version_code, size, SHA-256, Drive file id, "what changed" bullets,
-- is_current). /download + the home-page chip read the CURRENT row
-- (is_current = 1) instead of the hardcoded APK_* constants in
-- src/site.ts — a new release is published from /admin, not from a
-- code edit. The constants stay only as the pre-migration fallback
-- (getCurrentRelease returns null when the table is missing).
-- Seeds: 1.28.3 (history, is_current = 0 — the version /download has
-- shown since PR #16) and 1.31.0 (current, is_current = 1 — SHA/size/
-- Drive id from the merged 1.31.0 release, PR #18). created_at values
-- are the delivery dates (2026-12-04 ~22:28 IST / 2026-12-05 ~07:13 IST).
-- D1: omnijarvis-db (37a7ff24-9fd2-40f9-b122-82cdaea7e79d).
-- Non-destructive: CREATE TABLE IF NOT EXISTS + INSERT only. The
-- `deploys` table from the design (§3.1-C) is NOT here — deploy
-- history needs the deploy script to write rows, which is a separate
-- piece; this slice is the releases registry only.
CREATE TABLE IF NOT EXISTS releases (
  id TEXT PRIMARY KEY,
  version TEXT NOT NULL,
  version_name TEXT NOT NULL,
  version_code INTEGER NOT NULL,
  size_bytes INTEGER NOT NULL,
  size_label TEXT NOT NULL,
  sha256 TEXT NOT NULL,
  drive_file_id TEXT NOT NULL,
  changelog TEXT NOT NULL,
  is_current INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  published_by TEXT
);
CREATE INDEX IF NOT EXISTS idx_releases_current ON releases(is_current, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_releases_version ON releases(version);
INSERT INTO releases (id, version, version_name, version_code, size_bytes, size_label, sha256, drive_file_id, changelog, is_current, created_at, published_by) VALUES ('rel-1.28.3', '1.28.3', '1.28.3-PRO', 68, 17008556, '16.22 MiB', 'c5fa494b3effacca9904f0ee23237c0c54f812a8257649947a4c050030f5e476', '18JoYIvcM47EYPIhvhH-iATxSTpJHGnKm', '["Busy line now keeps its promise — say something while a job is running and Jarvis parks your question, then answers it by itself when the job ends (no more repeating yourself)","A second question during a long chat answer no longer silently kills the first one — it gets the busy line and is parked instead","Auto-on when the internet returns — if Jarvis was stopped, the backstop restarts it within ~15 minutes of internet coming back, even with no job pending (auto-start must be ON)","Jarvis says so when it can’t see the screen — one chat line when Accessibility is off, instead of failing silently","A parked question expires after ~5 minutes — an old question is dropped instead of answered late","Everything else unchanged — Talker, Executor, browser, overlay, Trained Jarvis, FCM, pairing, Skills tab"]', 0, 1796403480000, 'admin');
INSERT INTO releases (id, version, version_name, version_code, size_bytes, size_label, sha256, drive_file_id, changelog, is_current, created_at, published_by) VALUES ('rel-1.31.0', '1.31.0', '1.31.0-PRO', 74, 17090648, '16.30 MiB', '2b941e31a870d80ab76dce1ba40a41b8bb2f6d5637b6ed7eaedfef2f0686e124', '1csNzPDCHrdd1WlIE-KrEAG-k3NalyLvy', '["Skills update — a skill with a newer version shows ''Update available'' and updates on tap","Skills prune — past 100 skills the oldest, least-used ENABLED skill is removed, and Jarvis says so in chat","Plan recall — a plan that failed before is remembered when planning the same job again, so failed steps are not repeated","Long jobs in phases — jobs over 8 steps run in two phases; phase 2 starts by itself with phase 1''s result","Browser camera — a photo upload in the browser offers Camera; denying permission opens the gallery picker instead, never a crash","Privacy — trained docs are redacted before syncing to the hub (phone, email, UPI, Aadhaar, PAN and account numbers become [redacted])","FCM nudge — a due-job push wakes the service first, so scheduled jobs run on time even with the app closed"]', 1, 1796434980000, 'admin');
INSERT OR IGNORE INTO d1_migrations (name, applied_at) VALUES ('0023_releases_registry.sql', CAST(strftime('%s','now') AS INTEGER)*1000);
