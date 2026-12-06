-- OmniJarvis D1 migration 0025 — 1.33.0 release (download + releases registry, hub v31).
-- INSERTs the 1.33.0 row as current (is_current = 1) and flips the 1.32.0 row
-- to history (is_current = 0). /download + the home-page chip read the
-- CURRENT row, so the page flips to 1.33.0 as soon as this lands; the
-- src/site.ts fallback constants are updated in the same PR.
-- Release facts (parent-verified from the main-CI artifact + Drive upload):
-- 1.33.0-PRO, vc 76, 17,123,420 B = 16.33 MiB,
-- SHA-256 30565fd1976841bf0970c39b4aa6aaa1c60cc4e9347c03418e53a0422315a3ca,
-- Drive 1PUr1bjiCuvwzbmw430KbyNjXyUmBJcgx, delivered 2026-12-06 ~22:45 IST
-- (created_at = 2026-12-06 17:15 UTC epoch ms).
-- Changelog bullets are the 4 items from work/1.33.0/APP_NOTES.md
-- (background search answers, kro is an approval, show page plus answer,
-- honest search failures). No "everything else unchanged" bullet: the
-- APP_NOTES lists no such item.
-- Non-destructive: INSERT + UPDATE only (no DROP/TRUNCATE/DELETE).
-- No semicolon inside any string literal in this file and none in the
-- header comment above, so the generic splitter is safe here — the
-- string-aware splitter remains the rule for any migration whose
-- literals contain a semicolon (0023 lesson, 0024 comment lesson).
UPDATE releases SET is_current = 0 WHERE version = '1.32.0';
INSERT INTO releases (id, version, version_name, version_code, size_bytes, size_label, sha256, drive_file_id, changelog, is_current, created_at, published_by) VALUES ('rel-1.33.0', '1.33.0', '1.33.0-PRO', 76, 17123420, '16.33 MiB', '30565fd1976841bf0970c39b4aa6aaa1c60cc4e9347c03418e53a0422315a3ca', '1PUr1bjiCuvwzbmw430KbyNjXyUmBJcgx', '["Background search answers — ''koi chij k bare m batao'' now searches Jarvis''s own browser in the background, filters the right results, and posts a grounded answer in chat + speaks a short summary (no page open needed)","''kro'' is now an approval — when Jarvis offers a search and you say ''kro'', it runs straight away instead of asking ''Ye page kholun?'' a second time","Show page + answer, both — if you ask to see the page (''dikhao''), the page opens AND the answer still lands in chat (before, only the page opened)","Search failures are honest — if the page won''t load, times out, or nothing relevant is found, chat gets a plain ''Search nahi ho paya — …'' line, never silence and never a fabricated summary"]', 1, 1796577300000, 'admin');
INSERT OR IGNORE INTO d1_migrations (name, applied_at) VALUES ('0025_releases_1330.sql', CAST(strftime('%s','now') AS INTEGER)*1000);
