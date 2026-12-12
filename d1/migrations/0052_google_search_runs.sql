-- 0052 hub v63 (vc155): Gmail/Drive search audit log.
-- Sirf kind aur result count rehta hai; query text, mail
-- content, file naam kabhi nahi (personal data hub par nahi).
CREATE TABLE IF NOT EXISTS google_search_runs (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  result_count INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_google_search_runs_tenant ON google_search_runs (tenant_id, created_at);
