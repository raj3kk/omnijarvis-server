-- OmniJarvis D1 migration 0024 — 1.32.0 release (download + releases registry, hub v30).
-- INSERTs the 1.32.0 row as current (is_current = 1) and flips the 1.31.0 row
-- to history (is_current = 0). /download + the home-page chip read the
-- CURRENT row, so the page flips to 1.32.0 as soon as this lands; the
-- src/site.ts fallback constants are updated in the same PR.
-- Release facts (parent-verified from the main-CI artifact + Drive upload):
-- 1.32.0-PRO, vc 75, 17,123,420 B = 16.33 MiB,
-- SHA-256 f2d3c66bb5b5cbcead69c9d9275c85b5142654b5d3ec3baa20ecc82773f3dc9e,
-- Drive 1yCcAK5o2ucFmozqi6oFNYM_I2mp5VJuI, delivered 2026-12-06 ~21:33 IST
-- (created_at = 2026-12-06 16:03 UTC epoch ms).
-- Changelog bullets are the 8 fixes from work/1.32.0/APP_NOTES.md
-- (delayed speak, no system talk, warm tone, echo, address name,
-- pairing KEY_ERROR fix, busy-loop, own browser by default). No
-- "everything else unchanged" bullet: the APP_NOTES lists no such item.
-- Non-destructive: INSERT + UPDATE only (no DROP/TRUNCATE/DELETE).
-- No ';' inside any string literal in this file, so the generic splitter
-- is safe here — the string-aware splitter remains the rule for any
-- migration whose literals contain ';' (0023 lesson).
UPDATE releases SET is_current = 0 WHERE version = '1.31.0';
INSERT INTO releases (id, version, version_name, version_code, size_bytes, size_label, sha256, drive_file_id, changelog, is_current, created_at, published_by) VALUES ('rel-1.32.0', '1.32.0', '1.32.0-PRO', 75, 17123420, '16.33 MiB', 'f2d3c66bb5b5cbcead69c9d9275c85b5142654b5d3ec3baa20ecc82773f3dc9e', '1yCcAK5o2ucFmozqi6oFNYM_I2mp5VJuI', '["Delayed speak — ''10 sec baad bolna'' now waits the full 10 seconds in silence, then speaks exactly the line you asked for (no more replying at once, no more stop or turn-off wording)","No more system talk — diagnostics, error codes, URLs and file lists show in chat only and are never spoken out loud (a finished task just says ''Ho gaya bhai!'')","Warm tone — ''warm tone me bolo'' makes Jarvis''s OWN reply warm and soft, it never tells you how to speak","Echo — ''X bolo'', ''ye bolo'' or ''repeat karo'' makes Jarvis speak exactly X, nothing added, nothing changed","Address name — ''mujhe X bulao'' and Jarvis calls you X, it never invents a name you didn''t give","Pairing fixed — ''Confirm pairing'' no longer fails with ''Device key load nahi hui'' when the key exists, a broken keystore key is repaired or the software fallback is used, and the card names the real problem","Busy line fixed — it is said once, never repeated, and your parked question IS answered when the job ends (or Jarvis says plainly if it expired)","Own browser by default — Jarvis drives its own browser without Accessibility, your browser (Chrome etc.) only when you name it"]', 1, 1796572980000, 'admin');
INSERT OR IGNORE INTO d1_migrations (name, applied_at) VALUES ('0024_releases_1320.sql', CAST(strftime('%s','now') AS INTEGER)*1000);
