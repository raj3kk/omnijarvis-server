-- OmniJarvis D1 migration 0038 — hub_frames table (hub v49, H2-1 / Browser G8).
-- The hub never had a frames endpoint: the phone's browser job failed
-- honestly on `screenshot upload:true` ("no hub frames endpoint yet")
-- and the hub-side vision chain (POST /api/captcha/solve) could only
-- take a fresh base64 image per call. This table is the store behind
-- POST /api/frames (upload), GET /api/frames (list, metadata only),
-- GET /api/frames/:id (one frame + image bytes) and
-- DELETE /api/frames/:id — all tenant-scoped in src/frames.ts.
-- Storage note: there is NO R2 binding on this Worker (wrangler.toml
-- has D1 + the JARVIS_HUB Durable Object only; B2 in backup.ts is
-- backup-only), so frames live as base64 TEXT in D1. That is safe
-- only because the route caps a frame at 200 KiB decoded
-- (MAX_CAPTCHA_IMAGE_BYTES, the captcha image gate) and 273,000
-- base64 chars (MAX_SCREENSHOT_B64_LENGTH, the WS screenshot cap):
-- at most ~200 KB per row, 100 rows per tenant (FIFO eviction in
-- code, same pattern as storeMemory's cap — a const, not schema).
-- No TTL column: frames are evidence, pruned by the per-tenant cap.
-- Non-destructive: CREATE TABLE IF NOT EXISTS + indexes +
-- d1_migrations row only. No seed rows (frames are user uploads).
-- Apply with the string-aware splitter (0023 lesson); the
-- d1_migrations column is `name`, values are full filenames.
CREATE TABLE IF NOT EXISTS hub_frames (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  device_id TEXT NOT NULL DEFAULT '',
  task_id TEXT,
  job_id TEXT,
  url TEXT,
  label TEXT,
  content_type TEXT NOT NULL DEFAULT 'image/jpeg',
  image_b64 TEXT NOT NULL,
  byte_size INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_hub_frames_tenant_created ON hub_frames(tenant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_hub_frames_task ON hub_frames(tenant_id, task_id);
INSERT OR IGNORE INTO d1_migrations (name, applied_at) VALUES ('0038_hub_frames.sql', CAST(strftime('%s','now') AS INTEGER)*1000);
