-- OmniJarvis D1 migration 0034 — 1.36.16 (current) release (hub v45).
-- INSERTs the 1.36.16 row as current (is_current = 1) and flips ALL other rows to history (is_current = 0).
-- /download + the home-page chip read the CURRENT row, so the page flips to 1.36.16 as soon as this lands. The
-- src/site.ts fallback constants are updated in the same PR.
-- Release facts (final-audit verified from the main-CI artifacts + Drive upload):
-- 1.36.16-PRO, vc 98, 18,009,062 B = 17.17 MiB,
-- SHA-256 a18944539bce2d56e6464a05a2b787e3eb4eb464f2994a8b5d4c84112dc98f7a,
-- Drive 19IMTCSRoTdo92n2trGq7ZHERhgFcu7z0, main CI run 48279876199 SUCCESS
-- (created_at = 2026-12-09 10:29 UTC epoch ms). App main tip f4d51937.
-- Changelog bullets condense the 1.36.16 notes (generic skill-step executor, durable need_info,
-- PARKED/CANCELLED fixes, vision to the active provider, pinch/long-press, files-on-device,
-- live-screen share, 5-min stall speak, export section picker, mic-reconnect pill fix).
-- Non-destructive: INSERT + UPDATE only (no DROP, TRUNCATE or DELETE). No semicolons or double quotes
-- inside any string literal in this file, so the generic splitter is safe here — but use the string-aware
-- splitter anyway (0023 lesson).
UPDATE releases SET is_current = 0 WHERE is_current = 1;
INSERT INTO releases (id, version, version_name, version_code, size_bytes, size_label, sha256, drive_file_id, changelog, is_current, created_at, published_by) VALUES ('rel-1.36.16', '1.36.16', '1.36.16-PRO', 98, 18009062, '17.17 MiB', 'a18944539bce2d56e6464a05a2b787e3eb4eb464f2994a8b5d4c84112dc98f7a', '19IMTCSRoTdo92n2trGq7ZHERhgFcu7z0', '["Skills now really run — a generic skill-step executor means 0 of the 50 skills are left with no execution path (was 32). A skill you install now does its work instead of only being named in a prompt", "A browser question no longer vanishes when the app closes — the agent question is saved on the phone for 30 minutes and comes back when you reopen the app", "Parked and cancelled work stay visible in the Work tab — PARKED stays PARKED instead of being overwritten as DONE, and a cancelled task reads Rok diya gaya instead of FAILED", "Browser vision now goes to whichever provider is active, not only Gemini — where a provider takes no image, Jarvis falls back to text and says so", "Pinch to zoom and long-press are in the browser now, alongside tap and swipe", "Jarvis can work with files on your phone — list, read, write, copy, move, search and install APKs. Writes, deletes and installs always ask first, and a delete goes to trash with a 24-hour undo", "Say screen dikhao and Jarvis reads the screen back to you — it refuses on OTP, banking and password screens without showing anything", "If a job stalls, Jarvis now speaks up by itself after 5 minutes instead of staying silent", "Export finally lets you pick one section — every section gets its own chip with its message count", "The Dobara jud raha hoon pill is fixed at its real cause — it is the mic reconnect state, not the hub connection, and it now clears as soon as the mic is back"]', 1, 1796812140000, 'admin');
INSERT OR IGNORE INTO d1_migrations (name, applied_at) VALUES ('0034_13616_release.sql', CAST(strftime('%s','now') AS INTEGER)*1000);
