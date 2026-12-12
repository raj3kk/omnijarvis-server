-- 0050 hub v61 (vc151, C19): file hosting expiring links plus revoke.
-- Token sirf hash me rehta hai, asal token owner ko ek baar dikhta hai.
-- Default expiry 7 din, zyada se zyada 30 din, revoke kabhi bhi.
-- No semicolons inside string literals.
CREATE TABLE IF NOT EXISTS file_links (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  token_hash TEXT NOT NULL,
  file_name TEXT NOT NULL,
  content_text TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  revoked_at INTEGER,
  download_count INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_file_links_tenant ON file_links (tenant_id, created_at);
