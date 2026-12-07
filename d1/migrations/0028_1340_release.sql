-- OmniJarvis D1 migration 0028 — 1.34.0 (current) release (download + releases registry, hub v35).
-- INSERTs the 1.34.0 row as current (is_current = 1) and flips the 1.33.2
-- row to history (is_current = 0). /download + the home-page chip read the
-- CURRENT row, so the page flips to 1.34.0 as soon as this lands; the
-- src/site.ts fallback constants are updated in the same PR.
-- Release facts (parent-verified from the main-CI artifacts + Drive uploads):
-- 1.34.0-PRO, vc 79, 17,156,180 B = 16.36 MiB,
-- SHA-256 beb3eb3b031705e63054fdabad4f72a20c6ac122977df00140a5f099da51a4fd,
-- Drive 1bUxeABVq_9jahH41mfXTS3Wa9cgrfnDC, delivered 2026-12-07 ~12:48 IST
-- (created_at = 2026-12-07 07:18 UTC epoch ms).
-- Changelog bullets are the items from work/1.34.0/APP_NOTES.md (7 bullets).
-- No "everything else unchanged" bullet: APP_NOTES lists no such item.
-- Non-destructive: INSERT + UPDATE only (no DROP/TRUNCATE/DELETE).
-- String literals in this file DO contain semicolons (changelog bullets 1, 3
-- and 5), so the generic semicolon splitter would break them — apply with
-- the string-aware splitter (0023 lesson). No semicolon in the header
-- comment above.
UPDATE releases SET is_current = 0 WHERE version = '1.33.2';
INSERT INTO releases (id, version, version_name, version_code, size_bytes, size_label, sha256, drive_file_id, changelog, is_current, created_at, published_by) VALUES ('rel-1.34.0', '1.34.0', '1.34.0-PRO', 79, 17156180, '16.36 MiB', 'beb3eb3b031705e63054fdabad4f72a20c6ac122977df00140a5f099da51a4fd', '1bUxeABVq_9jahH41mfXTS3Wa9cgrfnDC', '["Multi-tab browser — up to 5 live tabs (3 foreground + 2 background); background jobs never touch the visible page","Tabs survive close, background and kill — restored with URL, scroll and title","History in the Browser tab — newest-first, tap to open, long-press to delete, Clear all; on-device only, never synced","Unfinished work card after Force Stop or kill — Resume continues from the step where it stopped, never step 0","Up to 3 browser tasks at once (2 background + 1 foreground); the rest queue and name their turn","Fast model for small work, strong model for big work — inside the same active provider, no provider switch","Backstop fixes — no wasted tick without internet, expedited-worker backup after boot or update, a denied due-job start is retried, not lost"]', 1, 1796627880000, 'admin');
INSERT OR IGNORE INTO d1_migrations (name, applied_at) VALUES ('0028_1340_release.sql', CAST(strftime('%s','now') AS INTEGER)*1000);
