-- 0051 hub v62 (vc154, C18): sandboxed code transform audit log.
-- Sirf sizes aur op count rehta hai, content kabhi nahi.
-- Personal data wala input run hi nahi hota.
CREATE TABLE IF NOT EXISTS sandbox_runs (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  input_chars INTEGER NOT NULL,
  output_chars INTEGER NOT NULL,
  ops_run INTEGER NOT NULL,
  ok INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sandbox_runs_tenant ON sandbox_runs (tenant_id, created_at);
