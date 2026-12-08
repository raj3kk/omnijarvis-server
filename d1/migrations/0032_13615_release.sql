-- OmniJarvis D1 migration 0032 — 1.36.15 (current) release (hub v42).
-- INSERTs the 1.36.15 row as current (is_current = 1) and flips ALL other rows to history (is_current = 0).
-- /download + the home-page chip read the CURRENT row, so the page flips to 1.36.15 as soon as this lands. The
-- src/site.ts fallback constants are updated in the same PR.
-- Release facts (final-audit verified from the main-CI artifacts + Drive upload):
-- 1.36.15-PRO, vc 97, 17,976,298 B = 17.14 MiB,
-- SHA-256 0b0d24f499ae0f673ea6d404298f569bd10a2a0676d96cbfc1a301896be6d9ec,
-- Drive 1g9Wlj11_QhGHYH4xRvRrnvhYYBJzvzsK, main CI run 48100441332 SUCCESS
-- (created_at = 2026-12-08 16:46 UTC epoch ms). App main tip 48fc2bc0.
-- Changelog bullets condense the 1.36.11-1.36.15 notes (PageData unification + Markdown export gate,
-- stuck/HUD-stop/Accessibility/Gemini fixes, background browser vision, speak-only-result + proactive
-- completion report + skill-use indicator + browser-task auto-resume, Shizuku Extra-grants fix).
-- Non-destructive: INSERT + UPDATE only (no DROP, TRUNCATE or DELETE). No semicolons or double quotes
-- inside any string literal in this file, so the generic splitter is safe here — but use the string-aware
-- splitter anyway (0023 lesson).
UPDATE releases SET is_current = 0 WHERE is_current = 1;
INSERT INTO releases (id, version, version_name, version_code, size_bytes, size_label, sha256, drive_file_id, changelog, is_current, created_at, published_by) VALUES ('rel-1.36.15', '1.36.15', '1.36.15-PRO', 97, 17976298, '17.14 MiB', '0b0d24f499ae0f673ea6d404298f569bd10a2a0676d96cbfc1a301896be6d9ec', '1g9Wlj11_QhGHYH4xRvRrnvhYYBJzvzsK', '["Browser Page-Data unified — the Data dialog and the browser agent now read the same page shape, and the inspector Search results section works again. Chat export to Markdown lands as a real .md file", "Jarvis now does website login, setup and forms itself in its own browser — it asks only for a password, OTP or a choice, once, then continues in the same tab. kro works like karo now", "No more task lock — a new message gets an answer even while work runs in the background, and the restart previous work loop is capped. HUD stop really stops everything and says rok diya", "Jarvis can now SEE its own browser without Accessibility — a screenshot on every step, with tap, swipe, copy and paste from the background. Vision is Gemini-only", "Jarvis speaks only the result — no more soch raha hoon on every turn, the thinking shows on the card instead. A promised check speaks its result when it finishes, by itself", "Skill use is shown — every progress line names its skill (Skill: <name>), and unfinished browser tasks resume by themselves after a Force Stop", "Usage access and Modify system settings fixed — the app now declares both permissions, so the Shizuku grant lands. Permissions are 28 now, with no new runtime prompt"]', 1, 1796748402000, 'admin');
INSERT OR IGNORE INTO d1_migrations (name, applied_at) VALUES ('0032_13615_release.sql', CAST(strftime('%s','now') AS INTEGER)*1000);
