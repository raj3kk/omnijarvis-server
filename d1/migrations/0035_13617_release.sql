-- OmniJarvis D1 migration 0035 — 1.36.17 (current) release (hub v46).
-- INSERTs the 1.36.17 row as current (is_current = 1) and flips ALL other rows to history (is_current = 0).
-- /download + the home-page chip read the CURRENT row, so the page flips to 1.36.17 as soon as this lands. The
-- src/site.ts fallback constants are updated in the same PR.
-- Release facts (final-audit verified from the main-CI artifacts + Drive upload):
-- 1.36.17-PRO, vc 99, 18,009,066 B = 17.17 MiB,
-- SHA-256 88838c370b40db310eb3b285311deb1941f811bbbb0de8343c7655fb8d789365,
-- Drive 1hNhxw7Rt-SPdH4dzijvLg5Q1KQ69a0Xa, main CI run 48306672799 SUCCESS
-- (created_at = 2026-12-09 13:03 UTC epoch ms). App main tip 58d6c3fa.
-- Changelog bullets condense the 1.36.17 notes (Google sign-in stays in the WebView
-- via the WhopClip User-Agent mechanism; desktop UA restored after sign-in;
-- works from the URL bar, link taps, popups and agent-opened links).
-- Non-destructive: INSERT + UPDATE only (no DROP, TRUNCATE or DELETE). No semicolons or double quotes
-- inside any string literal in this file, so the generic splitter is safe here — but use the string-aware
-- splitter anyway (0023 lesson).
UPDATE releases SET is_current = 0 WHERE is_current = 1;
INSERT INTO releases (id, version, version_name, version_code, size_bytes, size_label, sha256, drive_file_id, changelog, is_current, created_at, published_by) VALUES ('rel-1.36.17', '1.36.17', '1.36.17-PRO', 99, 18009066, '17.17 MiB', '88838c370b40db310eb3b285311deb1941f811bbbb0de8343c7655fb8d789365', '1hNhxw7Rt-SPdH4dzijvLg5Q1KQ69a0Xa', '["Google sign-in now stays inside Jarvis''s browser — tapping Sign in with Google no longer sends you out to Chrome", "The sign-in page opens in Jarvis''s own browser, using the same mechanism as WhopClip''s browser — the stock mobile Chrome User-Agent with the WebView marker stripped", "When the sign-in finishes and you leave Google, the browser goes back to desktop pages by itself", "Works from the URL bar, from a link tap, from a Sign in with Google popup, and when Jarvis opens a sign-in link for you"]', 1, 1796821430000, 'admin');
INSERT OR IGNORE INTO d1_migrations (name, applied_at) VALUES ('0035_13617_release.sql', CAST(strftime('%s','now') AS INTEGER)*1000);
