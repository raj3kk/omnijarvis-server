-- OmniJarvis D1 migration 0026 — 1.33.1 (history) + 1.33.2 (current) releases (download + releases registry, hub v32).
-- INSERTs the 1.33.1 row as history (is_current = 0) and the 1.33.2 row as
-- current (is_current = 1), and flips the 1.33.0 row to history
-- (is_current = 0). /download + the home-page chip read the CURRENT row,
-- so the page flips to 1.33.2 as soon as this lands; the src/site.ts
-- fallback constants are updated in the same PR.
-- Release facts (parent-verified from the main-CI artifacts + Drive uploads):
-- 1.33.1-PRO, vc 77, 17,123,408 B = 16.33 MiB,
-- SHA-256 8cc34a427c61937dbcd13d1f93bc5b621d49a7967b788abfdfa9b0da48a71163,
-- Drive 1AmaUYj79wAvAWKxmtJ5143BKiq4hFllj, delivered 2026-12-06 ~23:00 IST
-- (created_at = 2026-12-06 17:30 UTC epoch ms).
-- 1.33.2-PRO, vc 78, 17,123,412 B = 16.33 MiB,
-- SHA-256 39bd743f00f7073ce533ee13f37a887145fa63f85eed729554095493a6ece175,
-- Drive 1SXgQCgcLNJ6LqV7Bw3buqhYoyXWmnpa5, delivered 2026-12-06 ~23:35 IST
-- (created_at = 2026-12-06 18:05 UTC epoch ms).
-- Changelog bullets are the items from work/1.33.1/APP_NOTES.md (4 bullets)
-- and work/1.33.2/APP_NOTES.md (6 bullets). No "everything else unchanged"
-- bullet: neither APP_NOTES lists such an item.
-- Non-destructive: INSERT + UPDATE only (no DROP/TRUNCATE/DELETE).
-- No semicolon inside any string literal in this file and none in the
-- header comment above, so the generic splitter is safe here — the
-- string-aware splitter remains the rule for any migration whose
-- literals contain a semicolon (0023 lesson, 0024 comment lesson).
UPDATE releases SET is_current = 0 WHERE version = '1.33.0';
INSERT INTO releases (id, version, version_name, version_code, size_bytes, size_label, sha256, drive_file_id, changelog, is_current, created_at, published_by) VALUES ('rel-1.33.1', '1.33.1', '1.33.1-PRO', 77, 17123408, '16.33 MiB', '8cc34a427c61937dbcd13d1f93bc5b621d49a7967b788abfdfa9b0da48a71163', '1AmaUYj79wAvAWKxmtJ5143BKiq4hFllj', '["Google sign-in opens in the system browser, not inside Jarvis","URL bar and links send Google sign-in outside, normal Google stays in the WebView","Engine Google sign-in opens the system browser with an honest line","Status refreshes itself on return from the browser"]', 0, 1796578200000, 'admin');
INSERT INTO releases (id, version, version_name, version_code, size_bytes, size_label, sha256, drive_file_id, changelog, is_current, created_at, published_by) VALUES ('rel-1.33.2', '1.33.2', '1.33.2-PRO', 78, 17123412, '16.33 MiB', '39bd743f00f7073ce533ee13f37a887145fa63f85eed729554095493a6ece175', '1SXgQCgcLNJ6LqV7Bw3buqhYoyXWmnpa5', '["No raw JSON in chat — plain replies only, spoken as normal sentences","Greetings are instant — no busy line behind a hii","Browser search runs and answers — kro is the approval","No mic status line in chat","Questions are answered, not echoed — time batao tells the time","No permanent busy after a timeout, and no WS_UNKNOWN"]', 1, 1796580300000, 'admin');
INSERT OR IGNORE INTO d1_migrations (name, applied_at) VALUES ('0026_releases_1331_1332.sql', CAST(strftime('%s','now') AS INTEGER)*1000);
