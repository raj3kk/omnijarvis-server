-- 0048 hub v59 (vc147): unified erasure audit log. Counts only,
-- never content or personal details. No semicolons inside strings.
CREATE TABLE IF NOT EXISTS erasure_log (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  counts_json TEXT NOT NULL,
  total INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_erasure_log_tenant ON erasure_log (tenant_id, created_at);
