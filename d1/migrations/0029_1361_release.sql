-- OmniJarvis D1 migration 0029 — 1.36.1 (current) release (download + releases registry, hub v36).
-- INSERTs the 1.36.1 row as current (is_current = 1) and flips ALL other rows to history (is_current = 0).
-- /download + the home-page chip read the CURRENT row, so the page flips to 1.36.1 as soon as this lands. The
-- src/site.ts fallback constants are updated in the same PR.
-- Release facts (parent-verified from the main-CI artifacts + Drive uploads):
-- 1.36.1-PRO, vc 83, 17,549,564 B = 16.74 MiB,
-- SHA-256 20ee0038735ac87b5c100a6fdddc0acf33ddd096d1c45f84e5c997ee2fbbead4,
-- Drive 1htzbKgNTMxo1QlNV5a04nkM4z1SSeWEo, main CI run 47885604804 SUCCESS
-- (created_at = 2026-12-07 18:10 UTC epoch ms).
-- Changelog bullets condense the combined 1.34.1 + 1.35.0 + 1.36.0 + 1.36.1 notes.
-- Non-destructive: INSERT + UPDATE only (no DROP, TRUNCATE or DELETE).
-- String literals in this file DO contain semicolons (changelog bullets), so the generic semicolon splitter would break them. Apply with
-- the string-aware splitter (0023 lesson). No semicolon in the header comment above.
UPDATE releases SET is_current = 0 WHERE is_current = 1;
INSERT INTO releases (id, version, version_name, version_code, size_bytes, size_label, sha256, drive_file_id, changelog, is_current, created_at, published_by) VALUES ('rel-1.36.1', '1.36.1', '1.36.1-PRO', 83, 17549564, '16.74 MiB', '20ee0038735ac87b5c100a6fdddc0acf33ddd096d1c45f84e5c997ee2fbbead4', '1htzbKgNTMxo1QlNV5a04nkM4z1SSeWEo', '["JSON leak fixed — raw decision JSON is never spoken or shown; prose-wrapped JSON, non-decision JSON, loop replies and API error bodies are all guarded (F1–F6), plus Gemini structured output (F7)","Self-talk loop fixed — the echo gate is hardened (E1–E8) and real on-device echo cancellation (SpeexDSP) cancels Jarvis''s own voice out of what it hears, with a runtime fallback to the direct mic path","Chat sections — conversations are grouped by topic with a chip row; rename, move, merge and split sections by hand","Full-chat export — PDF, Text and JSON, on-device only, all sections or one section","Live-screen sign error fixed — a failed LIVE_SCREEN sign now shows a key error with diagnostics instead of failing silently","Deep-link — jarvis:// links now open the Jarvis app"]', 1, 1796667000000, 'admin');
INSERT OR IGNORE INTO d1_migrations (name, applied_at) VALUES ('0029_1361_release.sql', CAST(strftime('%s','now') AS INTEGER)*1000);
