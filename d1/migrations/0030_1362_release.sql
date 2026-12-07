-- OmniJarvis D1 migration 0030 — 1.36.2 (current) release (download + releases registry, hub v37).
-- INSERTs the 1.36.2 row as current (is_current = 1) and flips ALL other rows to history (is_current = 0).
-- /download + the home-page chip read the CURRENT row, so the page flips to 1.36.2 as soon as this lands. The
-- src/site.ts fallback constants are updated in the same PR.
-- Release facts (parent-verified from the main-CI artifacts + Drive uploads):
-- 1.36.2-PRO, vc 84, 17,549,564 B = 16.74 MiB,
-- SHA-256 db4bca63a38215dbfc8307067e7d81ab2ed444bdbb528773bf5c574827ec843b,
-- Drive 1kGd8e3XHRoBxpX1FHnRSvQCKT9_gqS_2, main CI run 47913192538 SUCCESS
-- (created_at = 2026-12-07 20:35 UTC epoch ms).
-- Changelog bullets condense the 1.36.2 notes (browser sign-in fixes F1–F8 + permanent cookies).
-- Non-destructive: INSERT + UPDATE only (no DROP, TRUNCATE or DELETE).
-- String literals in this file DO contain semicolons (changelog bullets), so the generic semicolon splitter would break them. Apply with
-- the string-aware splitter (0023 lesson). No semicolon in the header comment above.
UPDATE releases SET is_current = 0 WHERE is_current = 1;
INSERT INTO releases (id, version, version_name, version_code, size_bytes, size_label, sha256, drive_file_id, changelog, is_current, created_at, published_by) VALUES ('rel-1.36.2', '1.36.2', '1.36.2-PRO', 84, 17549564, '16.74 MiB', 'db4bca63a38215dbfc8307067e7d81ab2ed444bdbb528773bf5c574827ec843b', '1kGd8e3XHRoBxpX1FHnRSvQCKT9_gqS_2', '["Browser sign-in fixed — third-party cookies are really ON now (a one-line getter/setter typo kept them off); OAuth and SSO logins no longer loop back to the login page","Google sign-in opens in the system browser (Custom Tabs) instead of an error page, and Sign in with Google popups open in a new tab","Saved password autofill now works in the browser WebView (reverses the deliberate 1.15.0 privacy choice, under the user''s full CEO permission)","Cookies permanent — flushed on every navigation, every 30 seconds, on app backgrounding and on login; login survives app kill, Force Stop, reboot and update; new Cookies button shows the count and clears site cookies","intent:// and custom-scheme links work — OAuth callbacks return to the app; tel: and mailto: stay blocked by design","Agent login — background logged-in browsing no longer fails after a login redirect"]', 1, 1796675739000, 'admin');
INSERT OR IGNORE INTO d1_migrations (name, applied_at) VALUES ('0030_1362_release.sql', CAST(strftime('%s','now') AS INTEGER)*1000);
