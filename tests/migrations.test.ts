import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const SQL = readFileSync(
  new URL("../d1/migrations/0002_supabase_port.sql", import.meta.url),
  "utf8",
);

describe("D1 migration 0002 (Supabase port: tenants/jobs/skills + licences/patterns)", () => {
  it("creates the five tables (IF NOT EXISTS)", () => {
    for (const table of ["tenants", "scheduled_jobs", "global_skills", "licences", "learned_patterns"]) {
      expect(SQL).toContain(`CREATE TABLE IF NOT EXISTS ${table} (`);
    }
  });

  it("has NO Supabase / RLS / auth references", () => {
    // Executable SQL only: `--` header comments are provenance (which
    // Postgres file this ports), not functional references — same
    // comment-strip as the non-destructive test below.
    const code = SQL.replace(/--[^\n]*/g, "").replace(/\/\*[\s\S]*?\*\//g, "");
    expect(code.toLowerCase()).not.toContain("supabase");
    expect(code).not.toContain("ROW LEVEL SECURITY");
    expect(code).not.toContain("auth.jwt");
    expect(code).not.toContain("gen_random_uuid");
  });

  it("timestamps are INTEGER unix-ms, booleans INTEGER 0/1", () => {
    expect(SQL).toContain("created_at INTEGER NOT NULL");
    expect(SQL).toContain("approved INTEGER NOT NULL DEFAULT 0");
    expect(SQL).toContain("enabled INTEGER NOT NULL DEFAULT 1");
  });

  it("global_skills status is CHECK-constrained to the 3 states", () => {
    expect(SQL).toContain("CHECK (status IN ('quarantined', 'approved', 'rejected'))");
    expect(SQL).toContain("DEFAULT 'quarantined'");
  });

  it("licences: one active per user via partial unique index", () => {
    expect(SQL).toContain("CREATE UNIQUE INDEX IF NOT EXISTS licences_one_active_per_user ON licences(user_id) WHERE status = 'active'");
    expect(SQL).toContain("CHECK (status IN ('active', 'revoked'))");
  });

  it("learned_patterns: template is JSON TEXT, approved defaults 0", () => {
    expect(SQL).toContain("template TEXT NOT NULL");
    expect(SQL).toContain("template_hash TEXT UNIQUE NOT NULL");
  });

  it("has the due-jobs index (enabled, next_run_at)", () => {
    expect(SQL).toContain("idx_scheduled_jobs_due ON scheduled_jobs(enabled, next_run_at)");
  });

  it("is non-destructive: no DROP TABLE / TRUNCATE / DELETE FROM", () => {
    const code = SQL.replace(/--[^\n]*/g, "").replace(/\/\*[\s\S]*?\*\//g, "");
    expect(code).not.toMatch(/DROP\s+TABLE/i);
    expect(code).not.toMatch(/TRUNCATE/i);
    expect(code).not.toMatch(/DELETE\s+FROM/i);
  });
});

const SQL3 = readFileSync(
  new URL("../d1/migrations/0003_router.sql", import.meta.url),
  "utf8",
);

describe("D1 migration 0003 (LLM router metering: llm_usage + tenant key/mode + counters)", () => {
  it("creates llm_usage with the D11 §6 columns", () => {
    expect(SQL3).toContain("CREATE TABLE IF NOT EXISTS llm_usage (");
    for (const col of ["tenant_id TEXT NOT NULL", "turn_id TEXT NOT NULL", "model TEXT NOT NULL", "attempted_models TEXT NOT NULL", "input_tokens INTEGER NOT NULL", "output_tokens INTEGER NOT NULL", "cost_usd_micro INTEGER NOT NULL", "billing_mode TEXT NOT NULL", "status TEXT NOT NULL", "created_at INTEGER NOT NULL"]) {
      expect(SQL3).toContain(col);
    }
    expect(SQL3).toContain("idx_llm_usage_tenant_time ON llm_usage(tenant_id, created_at)");
    expect(SQL3).toContain("idx_llm_usage_turn ON llm_usage(turn_id)");
  });

  it("adds tenant key + billing_mode columns (BYOK, AES-GCM envelope)", () => {
    expect(SQL3).toContain("ALTER TABLE tenants ADD COLUMN gemini_key_enc TEXT");
    expect(SQL3).toContain("ALTER TABLE tenants ADD COLUMN billing_mode TEXT NOT NULL DEFAULT 'byok'");
  });

  it("adds the four LLM rollup columns to usage_counters", () => {
    for (const col of ["llm_calls INTEGER NOT NULL DEFAULT 0", "input_tokens INTEGER NOT NULL DEFAULT 0", "output_tokens INTEGER NOT NULL DEFAULT 0", "cost_usd_micro INTEGER NOT NULL DEFAULT 0"]) {
      expect(SQL3).toContain(`ALTER TABLE usage_counters ADD COLUMN ${col}`);
    }
  });

  it("is non-destructive: no DROP TABLE / TRUNCATE / DELETE FROM, no Supabase refs", () => {
    const code = SQL3.replace(/--[^\n]*/g, "").replace(/\/\*[\s\S]*?\*\//g, "");
    expect(code).not.toMatch(/DROP\s+TABLE/i);
    expect(code).not.toMatch(/TRUNCATE/i);
    expect(code).not.toMatch(/DELETE\s+FROM/i);
    expect(code.toLowerCase()).not.toContain("supabase");
  });
});

const SQL4 = readFileSync(
  new URL("../d1/migrations/0004_docs.sql", import.meta.url),
  "utf8",
);

describe("D1 migration 0004 (doc pipeline: doc_jobs + certificates + pii_consent)", () => {
  it("creates doc_jobs with the 3b §2b columns", () => {
    expect(SQL4).toContain("CREATE TABLE IF NOT EXISTS doc_jobs (");
    for (const col of ["tenant_id TEXT NOT NULL", "device_id TEXT NOT NULL", "kind TEXT NOT NULL", "status TEXT NOT NULL", "source_name TEXT", "result_json TEXT", "confidence REAL", "created_at INTEGER NOT NULL"]) {
      expect(SQL4).toContain(col);
    }
    expect(SQL4).toContain("idx_doc_jobs_tenant_time ON doc_jobs(tenant_id, created_at)");
    expect(SQL4).toContain("idx_doc_jobs_status ON doc_jobs(status)");
  });

  it("creates certificates with UNIQUE payload_hash", () => {
    expect(SQL4).toContain("CREATE TABLE IF NOT EXISTS certificates (");
    for (const col of ["tenant_id TEXT NOT NULL", "doc_job_id INTEGER NOT NULL", "payload_hash TEXT UNIQUE NOT NULL", "pdf_url TEXT NOT NULL", "created_at INTEGER NOT NULL"]) {
      expect(SQL4).toContain(col);
    }
    expect(SQL4).toContain("idx_certificates_hash ON certificates(payload_hash)");
  });

  it("adds tenants.pii_consent (default 0, consent-gated PII storage)", () => {
    expect(SQL4).toContain("ALTER TABLE tenants ADD COLUMN pii_consent INTEGER NOT NULL DEFAULT 0");
  });

  it("is non-destructive: no DROP TABLE / TRUNCATE / DELETE FROM, no Supabase refs", () => {
    const code = SQL4.replace(/--[^\n]*/g, "").replace(/\/\*[\s\S]*?\*\//g, "");
    expect(code).not.toMatch(/DROP\s+TABLE/i);
    expect(code).not.toMatch(/TRUNCATE/i);
    expect(code).not.toMatch(/DELETE\s+FROM/i);
    expect(code.toLowerCase()).not.toContain("supabase");
  });
});

const SQL5 = readFileSync(
  new URL("../d1/migrations/0005_browser.sql", import.meta.url),
  "utf8",
);

describe("D1 migration 0005 (browser agent: browser_tasks + AWAITING_USER)", () => {
  it("creates browser_tasks with the 3c §2b columns", () => {
    expect(SQL5).toContain("CREATE TABLE IF NOT EXISTS browser_tasks (");
    for (const col of ["id TEXT PRIMARY KEY", "tenant_id TEXT NOT NULL", "device_id TEXT NOT NULL", "task_name TEXT NOT NULL", "site TEXT", "url TEXT", "provider TEXT NOT NULL DEFAULT 'phone_webview'", "status TEXT NOT NULL DEFAULT 'running'", "assist_count INTEGER NOT NULL DEFAULT 0", "created_at INTEGER NOT NULL", "updated_at INTEGER NOT NULL"]) {
      expect(SQL5).toContain(col);
    }
    expect(SQL5).toContain("idx_browser_tasks_device ON browser_tasks(device_id, created_at)");
    expect(SQL5).toContain("idx_browser_tasks_status ON browser_tasks(status)");
  });

  it("status is CHECK-constrained to the 5 lifecycle states incl. awaiting_user", () => {
    expect(SQL5).toContain("CHECK (status IN ('running', 'awaiting_user', 'paused', 'aborted', 'done'))");
  });

  it("is non-destructive: no DROP TABLE / TRUNCATE / DELETE FROM, no Supabase refs", () => {
    const code = SQL5.replace(/--[^\n]*/g, "").replace(/\/\*[\s\S]*?\*\//g, "");
    expect(code).not.toMatch(/DROP\s+TABLE/i);
    expect(code).not.toMatch(/TRUNCATE/i);
    expect(code).not.toMatch(/DELETE\s+FROM/i);
    expect(code.toLowerCase()).not.toContain("supabase");
  });
});

const SQL6 = readFileSync(
  new URL("../d1/migrations/0006_skills.sql", import.meta.url),
  "utf8",
);

describe("D1 migration 0006 (skill registry: skill_reviews + skill_signatures + memories)", () => {
  it("creates skill_reviews with the 3d §2a columns + decision CHECK", () => {
    expect(SQL6).toContain("CREATE TABLE IF NOT EXISTS skill_reviews (");
    for (const col of ["id INTEGER PRIMARY KEY AUTOINCREMENT", "skill_id TEXT NOT NULL", "reviewer TEXT NOT NULL", "decision TEXT NOT NULL", "reason TEXT", "created_at INTEGER NOT NULL"]) {
      expect(SQL6).toContain(col);
    }
    expect(SQL6).toContain("CHECK (decision IN ('approved', 'rejected'))");
    expect(SQL6).toContain("idx_skill_reviews_skill ON skill_reviews(skill_id, created_at)");
  });

  it("creates skill_signatures keyed by skill_id", () => {
    expect(SQL6).toContain("CREATE TABLE IF NOT EXISTS skill_signatures (");
    for (const col of ["skill_id TEXT PRIMARY KEY", "signature TEXT NOT NULL", "public_key TEXT NOT NULL", "signed_at INTEGER NOT NULL"]) {
      expect(SQL6).toContain(col);
    }
  });

  it("creates memories with the 3d §2a columns + tenant index", () => {
    expect(SQL6).toContain("CREATE TABLE IF NOT EXISTS memories (");
    for (const col of ["id INTEGER PRIMARY KEY AUTOINCREMENT", "tenant_id TEXT NOT NULL", "content TEXT NOT NULL", "embedding TEXT", "kind TEXT NOT NULL DEFAULT 'fact'", "created_at INTEGER NOT NULL"]) {
      expect(SQL6).toContain(col);
    }
    expect(SQL6).toContain("idx_memories_tenant ON memories(tenant_id, created_at)");
  });

  it("documents the 0005 collision (this file is 0006, not 0005)", () => {
    expect(SQL6).toContain("0006");
    expect(SQL6).toContain("0005 was taken by 3c");
  });

  it("is non-destructive: no DROP TABLE / TRUNCATE / DELETE FROM, no Supabase refs", () => {
    const code = SQL6.replace(/--[^\n]*/g, "").replace(/\/\*[\s\S]*?\*\//g, "");
    expect(code).not.toMatch(/DROP\s+TABLE/i);
    expect(code).not.toMatch(/TRUNCATE/i);
    expect(code).not.toMatch(/DELETE\s+FROM/i);
    expect(code.toLowerCase()).not.toContain("supabase");
  });
});

const SQL7 = readFileSync(
  new URL("../d1/migrations/0007_billing.sql", import.meta.url),
  "utf8",
);

describe("D1 migration 0007 (billing ledger: subscriptions + payments + refunds + ledger_events + e2b_runs + admin_settings)", () => {
  it("creates subscriptions with the UPI spec §4 columns + tenant index", () => {
    expect(SQL7).toContain("CREATE TABLE IF NOT EXISTS subscriptions (");
    for (const col of ["id TEXT PRIMARY KEY", "tenant_id TEXT NOT NULL", "plan_tier TEXT NOT NULL", "billing_period TEXT NOT NULL", "amount_paise INTEGER NOT NULL", "status TEXT NOT NULL", "starts_at TEXT", "expires_at TEXT", "created_at TEXT NOT NULL"]) {
      expect(SQL7).toContain(col);
    }
    expect(SQL7).toContain("idx_subscriptions_tenant ON subscriptions(tenant_id)");
  });

  it("creates payments with UNIQUE UTR + tenant index", () => {
    expect(SQL7).toContain("CREATE TABLE IF NOT EXISTS payments (");
    expect(SQL7).toContain("utr TEXT NOT NULL UNIQUE");
    expect(SQL7).toContain("amount_paise INTEGER NOT NULL");
    expect(SQL7).toContain("method TEXT NOT NULL DEFAULT 'upi'");
    expect(SQL7).toContain("idx_payments_tenant ON payments(tenant_id)");
  });

  it("creates refunds + ledger_events + e2b_runs (held/settled/released/killed CHECK) + admin_settings", () => {
    expect(SQL7).toContain("CREATE TABLE IF NOT EXISTS refunds (");
    expect(SQL7).toContain("refund_utr TEXT NOT NULL");
    expect(SQL7).toContain("CREATE TABLE IF NOT EXISTS ledger_events (");
    expect(SQL7).toContain("detail TEXT NOT NULL");
    expect(SQL7).toContain("CREATE TABLE IF NOT EXISTS e2b_runs (");
    expect(SQL7).toContain("CHECK (status IN ('held', 'settled', 'released', 'killed'))");
    expect(SQL7).toContain("CREATE TABLE IF NOT EXISTS admin_settings (");
    expect(SQL7).toContain("key TEXT PRIMARY KEY");
  });

  it("extends tenants with email verification + pending downgrade (ALTER, duplicate-column-safe)", () => {
    expect(SQL7).toContain("ALTER TABLE tenants ADD COLUMN email_verified INTEGER NOT NULL DEFAULT 0");
    expect(SQL7).toContain("ALTER TABLE tenants ADD COLUMN email_verify_token_hash TEXT");
    expect(SQL7).toContain("ALTER TABLE tenants ADD COLUMN email_verify_expires_at INTEGER");
    expect(SQL7).toContain("ALTER TABLE tenants ADD COLUMN pending_downgrade_tier TEXT");
  });

  it("documents that 0007 follows 0006 (no collision with 3d)", () => {
    expect(SQL7).toContain("0007");
    expect(SQL7).toContain("0006 was taken by 3d");
  });

  it("is non-destructive: no DROP TABLE / TRUNCATE / DELETE FROM, no Supabase refs, no Razorpay", () => {
    const code = SQL7.replace(/--[^\n]*/g, "").replace(/\/\*[\s\S]*?\*\//g, "");
    expect(code).not.toMatch(/DROP\s+TABLE/i);
    expect(code).not.toMatch(/TRUNCATE/i);
    expect(code).not.toMatch(/DELETE\s+FROM/i);
    expect(code.toLowerCase()).not.toContain("supabase");
    expect(code.toLowerCase()).not.toContain("razorpay");
  });
});

const SQL9 = readFileSync(
  new URL("../d1/migrations/0009_captcha_solves.sql", import.meta.url),
  "utf8",
);

describe("D1 migration 0009 (captcha auto-solve audit: captcha_solves)", () => {
  it("creates captcha_solves with the DESIGN §4.1 columns + outcome CHECK", () => {
    expect(SQL9).toContain("CREATE TABLE IF NOT EXISTS captcha_solves (");
    for (const col of ["id TEXT PRIMARY KEY", "tenant_id TEXT NOT NULL", "device_id TEXT NOT NULL", "task_id TEXT NOT NULL", "site TEXT", "challenge_type TEXT NOT NULL", "model TEXT", "confidence REAL", "outcome TEXT NOT NULL", "attempts INTEGER NOT NULL", "latency_ms INTEGER", "flag_asserted INTEGER NOT NULL", "image_sha256 TEXT", "created_at INTEGER NOT NULL"]) {
      expect(SQL9).toContain(col);
    }
    for (const outcome of ["submitted", "submitted_ok", "submitted_wrong", "low_confidence", "parse_failed", "safety_blocked", "cap_reached", "not_allowed", "byok_required"]) {
      expect(SQL9).toContain(`'${outcome}'`);
    }
    expect(SQL9).toContain("idx_captcha_solves_tenant ON captcha_solves(tenant_id, created_at)");
    expect(SQL9).toContain("idx_captcha_solves_task ON captcha_solves(task_id, created_at)");
    expect(SQL9).toContain("idx_captcha_solves_outcome ON captcha_solves(outcome, created_at)");
  });

  it("carries NO answer/solution/token/image column (DESIGN §4.3)", () => {
    // Column names only — a substring search false-positives on the
    // outcome value 'answered' (which contains "answer").
    const tableSql = SQL9.slice(SQL9.indexOf("CREATE TABLE"), SQL9.indexOf(");"));
    const colNames = [...tableSql.matchAll(/^\s{2}(\w+)\s/mg)].map((m) => m[1].toLowerCase());
    expect(colNames.length).toBeGreaterThan(0);
    for (const forbidden of ["answer", "solution", "token", "image_b64", "image_bytes"]) {
      expect(colNames).not.toContain(forbidden);
    }
    // Only the image hash is retained (audit/dedup).
    expect(SQL9).toContain("image_sha256 TEXT");
  });

  it("is non-destructive: no DROP TABLE / TRUNCATE / DELETE FROM, no Supabase refs", () => {
    const code = SQL9.replace(/--[^\\n]*/g, "").replace(/\/\*[\s\S]*?\*\//g, "");
    expect(code).not.toMatch(/DROP\s+TABLE/i);
    expect(code).not.toMatch(/TRUNCATE/i);
    expect(code).not.toMatch(/DELETE\s+FROM/i);
    expect(code.toLowerCase()).not.toContain("supabase");
  });
});

const SQL10 = readFileSync(
  new URL("../d1/migrations/0010_google_oauth.sql", import.meta.url),
  "utf8",
);

describe("D1 migration 0010 (Track E: Google OAuth token vault)", () => {
  it("creates google_tokens + google_oauth_states, encrypted columns, non-destructive", () => {
    expect(SQL10).toContain("CREATE TABLE IF NOT EXISTS google_tokens (");
    expect(SQL10).toContain("CREATE TABLE IF NOT EXISTS google_oauth_states (");
    expect(SQL10).toContain("tenant_id TEXT NOT NULL");
    const code = SQL10.replace(/--[^\n]*/g, "").replace(/\/\*[\s\S]*?\*\//g, "");
    expect(code).not.toMatch(/DROP\s+TABLE/i);
    expect(code).not.toMatch(/TRUNCATE/i);
    expect(code).not.toContain("client_secret");
  });
});

const SQL11 = readFileSync(
  new URL("../d1/migrations/0011_email_b2.sql", import.meta.url),
  "utf8",
);

describe("D1 migration 0011 (Track C: Resend email log + B2 backup records)", () => {
  it("creates email_sends with the four honest statuses + tenant index", () => {
    expect(SQL11).toContain("CREATE TABLE IF NOT EXISTS email_sends (");
    for (const col of ["id TEXT PRIMARY KEY", "tenant_id TEXT NOT NULL", "kind TEXT NOT NULL", "to_email TEXT NOT NULL", "status TEXT NOT NULL", "resend_id TEXT", "error TEXT", "created_at INTEGER NOT NULL"]) {
      expect(SQL11).toContain(col);
    }
    expect(SQL11).toContain("CHECK (status IN ('sent', 'failed', 'capped', 'not_configured'))");
    expect(SQL11).toContain("idx_email_sends_tenant_time ON email_sends(tenant_id, created_at)");
  });

  it("creates backups with ok/failed status + tenant index", () => {
    expect(SQL11).toContain("CREATE TABLE IF NOT EXISTS backups (");
    for (const col of ["id TEXT PRIMARY KEY", "tenant_id TEXT NOT NULL", "kind TEXT NOT NULL", "b2_key TEXT NOT NULL", "size_bytes INTEGER NOT NULL", "sha256 TEXT NOT NULL", "status TEXT NOT NULL", "created_at INTEGER NOT NULL"]) {
      expect(SQL11).toContain(col);
    }
    expect(SQL11).toContain("CHECK (status IN ('ok', 'failed'))");
    expect(SQL11).toContain("idx_backups_tenant_time ON backups(tenant_id, created_at)");
  });

  it("is non-destructive: no DROP TABLE / TRUNCATE / DELETE FROM, no secrets", () => {
    const code = SQL11.replace(/--[^\n]*/g, "").replace(/\/\*[\s\S]*?\*\//g, "");
    expect(code).not.toMatch(/DROP\s+TABLE/i);
    expect(code).not.toMatch(/TRUNCATE/i);
    expect(code).not.toMatch(/DELETE\s+FROM/i);
    expect(code.toLowerCase()).not.toContain("resend_api_key");
    expect(code.toLowerCase()).not.toContain("application_key");
  });
});

const SQL12 = readFileSync(
  new URL("../d1/migrations/0012_fcm.sql", import.meta.url),
  "utf8",
);

describe("D1 migration 0012 (1.12.0 FCM: fcm_tokens + fcm_sends)", () => {
  it("creates fcm_tokens keyed by device_id + tenant index", () => {
    expect(SQL12).toContain("CREATE TABLE IF NOT EXISTS fcm_tokens (");
    for (const col of ["device_id TEXT PRIMARY KEY", "tenant_id TEXT NOT NULL", "token TEXT NOT NULL", "updated_at INTEGER NOT NULL"]) {
      expect(SQL12).toContain(col);
    }
    expect(SQL12).toContain("idx_fcm_tokens_tenant ON fcm_tokens(tenant_id)");
  });

  it("creates fcm_sends with the four honest statuses + tenant index, no title/body columns", () => {
    expect(SQL12).toContain("CREATE TABLE IF NOT EXISTS fcm_sends (");
    for (const col of ["id TEXT PRIMARY KEY", "tenant_id TEXT NOT NULL", "device_id TEXT NOT NULL", "kind TEXT NOT NULL", "status TEXT NOT NULL", "fcm_message_id TEXT", "error TEXT", "created_at INTEGER NOT NULL"]) {
      expect(SQL12).toContain(col);
    }
    expect(SQL12).toContain("CHECK (status IN ('sent', 'failed', 'not_configured', 'no_token'))");
    expect(SQL12).toContain("idx_fcm_sends_tenant_time ON fcm_sends(tenant_id, created_at)");
    const tableSql = SQL12.slice(SQL12.indexOf("CREATE TABLE IF NOT EXISTS fcm_sends"), SQL12.indexOf(");", SQL12.indexOf("CREATE TABLE IF NOT EXISTS fcm_sends")));
    expect(tableSql).not.toContain("title");
    expect(tableSql).not.toContain("body");
  });

  it("is non-destructive: no DROP TABLE / TRUNCATE / DELETE FROM, no secrets", () => {
    const code = SQL12.replace(/--[^\\n]*/g, "").replace(/\/\*[\s\S]*?\*\//g, "");
    expect(code).not.toMatch(/DROP\s+TABLE/i);
    expect(code).not.toMatch(/TRUNCATE/i);
    expect(code).not.toMatch(/DELETE\s+FROM/i);
    expect(code.toLowerCase()).not.toContain("private_key");
    expect(code.toLowerCase()).not.toContain("service_account");
  });
});

const SQL13 = readFileSync(
  new URL("../d1/migrations/0013_licence_web.sql", import.meta.url),
  "utf8",
);

describe("D1 migration 0013 (M-I-28 licence web: users + codes + sessions)", () => {
  it("creates licence_web_users keyed by email, no password column anywhere", () => {
    expect(SQL13).toContain("CREATE TABLE IF NOT EXISTS licence_web_users (");
    for (const col of ["email TEXT PRIMARY KEY", "email_verified INTEGER NOT NULL DEFAULT 0", "created_at INTEGER NOT NULL", "last_login_at INTEGER"]) {
      expect(SQL13).toContain(col);
    }
    expect(SQL13.toLowerCase()).not.toContain("password_hash");
    const usersTable = SQL13.slice(SQL13.indexOf("CREATE TABLE IF NOT EXISTS licence_web_users"), SQL13.indexOf(");", SQL13.indexOf("CREATE TABLE IF NOT EXISTS licence_web_users")));
    expect(usersTable.toLowerCase()).not.toContain("password");
  });

  it("creates licence_email_codes keyed by (email, purpose) with hashed code + expiry + attempts", () => {
    expect(SQL13).toContain("CREATE TABLE IF NOT EXISTS licence_email_codes (");
    for (const col of ["email TEXT NOT NULL", "purpose TEXT NOT NULL", "code_hash TEXT NOT NULL", "expires_at INTEGER NOT NULL", "attempts INTEGER NOT NULL DEFAULT 0", "PRIMARY KEY (email, purpose)"]) {
      expect(SQL13).toContain(col);
    }
    expect(SQL13).not.toContain("code TEXT");
  });

  it("creates licence_web_sessions keyed by token hash + email index", () => {
    expect(SQL13).toContain("CREATE TABLE IF NOT EXISTS licence_web_sessions (");
    for (const col of ["token_hash TEXT PRIMARY KEY", "email TEXT NOT NULL", "expires_at INTEGER NOT NULL", "last_seen_at INTEGER NOT NULL"]) {
      expect(SQL13).toContain(col);
    }
    expect(SQL13).toContain("idx_licence_web_sessions_email");
    expect(SQL13).not.toContain("token TEXT");
  });

  it("is non-destructive: no DROP TABLE / TRUNCATE / DELETE FROM, no secrets", () => {
    const code = SQL13.replace(/--[^\n]*/g, "").replace(/\/\*[\s\S]*?\*\//g, "");
    expect(code).not.toMatch(/DROP\s+TABLE/i);
    expect(code).not.toMatch(/TRUNCATE/i);
    expect(code).not.toMatch(/DELETE\s+FROM/i);
    expect(code.toLowerCase()).not.toContain("licence_admin_token");
    expect(code.toLowerCase()).not.toContain("resend_api_key");
  });
});

const SQL14 = readFileSync(
  new URL("../d1/migrations/0014_main_jobs.sql", import.meta.url),
  "utf8",
);

describe("D1 migration 0014 (R1 Main Executor jobs)", () => {
  it("creates main_jobs with the job state machine columns", () => {
    expect(SQL14).toContain("CREATE TABLE IF NOT EXISTS main_jobs (");
    for (const col of ["id TEXT PRIMARY KEY", "tenant_id TEXT NOT NULL", "ask TEXT NOT NULL", "repo TEXT NOT NULL", "status TEXT NOT NULL DEFAULT 'received'", "mode TEXT NOT NULL DEFAULT 'github'", "plan TEXT", "transcript TEXT NOT NULL DEFAULT '[]'", "pr_url TEXT", "llm_calls INTEGER NOT NULL DEFAULT 0", "steps_used INTEGER NOT NULL DEFAULT 0", "created_at INTEGER NOT NULL"]) {
      expect(SQL14).toContain(col);
    }
    expect(SQL14).toContain("idx_main_jobs_status");
    expect(SQL14).toContain("idx_main_jobs_tenant");
  });

  it("is non-destructive: no DROP TABLE / TRUNCATE / DELETE FROM, no secrets", () => {
    const code = SQL14.replace(/--[^\n]*/g, "").replace(/\/\*[\s\S]*?\*\//g, "");
    expect(code).not.toMatch(/DROP\s+TABLE/i);
    expect(code).not.toMatch(/TRUNCATE/i);
    expect(code).not.toMatch(/DELETE\s+FROM/i);
    expect(code.toLowerCase()).not.toContain("github_admin_token");
  });
});

const SQL15 = readFileSync(
  new URL("../d1/migrations/0015_key_audit.sql", import.meta.url),
  "utf8",
);

describe("D1 migration 0015 (R1 key set/delete audit trace, N-7 fix)", () => {
  it("creates key_audit with tenant + kind + action, and NO value column", () => {
    expect(SQL15).toContain("CREATE TABLE IF NOT EXISTS key_audit (");
    for (const col of ["id TEXT PRIMARY KEY", "tenant_id TEXT NOT NULL", "key_kind TEXT NOT NULL", "action TEXT NOT NULL", "actor TEXT NOT NULL DEFAULT 'admin'", "created_at INTEGER NOT NULL"]) {
      expect(SQL15).toContain(col);
    }
    expect(SQL15).toContain("idx_key_audit_tenant");
    // The key VALUE is never recorded — there must be no column that
    // could hold one.
    const code = SQL15.replace(/--[^\n]*/g, "");
    expect(code.toLowerCase()).not.toContain("key_value");
    expect(code.toLowerCase()).not.toContain("key_enc");
    expect(code.toLowerCase()).not.toContain("secret");
  });

  it("is non-destructive: no DROP TABLE / TRUNCATE / DELETE FROM", () => {
    const code = SQL15.replace(/--[^\n]*/g, "").replace(/\/\*[\s\S]*?\*\//g, "");
    expect(code).not.toMatch(/DROP\s+TABLE/i);
    expect(code).not.toMatch(/TRUNCATE/i);
    expect(code).not.toMatch(/DELETE\s+FROM/i);
  });
});

const SQL16 = readFileSync(
  new URL("../d1/migrations/0016_r2_shared_memory.sql", import.meta.url),
  "utf8",
);

describe("D1 migration 0016 (R2 shared memory + N-3 d1_migrations tracking)", () => {
  it("creates d1_migrations tracking + jarvis_events + learned_patterns.source", () => {
    expect(SQL16).toContain("CREATE TABLE IF NOT EXISTS d1_migrations (");
    expect(SQL16).toContain("name TEXT PRIMARY KEY");
    expect(SQL16).toContain("CREATE TABLE IF NOT EXISTS jarvis_events (");
    for (const col of ["tenant_id TEXT NOT NULL", "device_id TEXT NOT NULL", "turn TEXT NOT NULL", "action TEXT NOT NULL", "result TEXT NOT NULL", "screen_meaning TEXT NOT NULL", "created_at INTEGER NOT NULL"]) {
      expect(SQL16).toContain(col);
    }
    expect(SQL16).toContain("idx_jarvis_events_tenant");
    expect(SQL16).toContain("ALTER TABLE learned_patterns ADD COLUMN source TEXT NOT NULL DEFAULT 'user'");
  });

  it("records every migration 0001-0016 (retroactive rows, INSERT OR IGNORE)", () => {
    for (const name of ["0001_init.sql", "0002_supabase_port.sql", "0003_router.sql", "0004_docs.sql", "0005_browser.sql", "0006_skills.sql", "0007_billing.sql", "0008_groq_key.sql", "0009_captcha_solves.sql", "0010_google_oauth.sql", "0011_email_b2.sql", "0012_fcm.sql", "0013_licence_web.sql", "0014_main_jobs.sql", "0015_key_audit.sql", "0016_r2_shared_memory.sql"]) {
      expect(SQL16).toContain(`INSERT OR IGNORE INTO d1_migrations (name, applied_at) VALUES ('${name}'`);
    }
  });

  it("is non-destructive: no DROP TABLE / TRUNCATE / DELETE FROM, no secrets", () => {
    const code = SQL16.replace(/--[^\\n]*/g, "").replace(/\/\*[\s\S]*?\*\//g, "");
    expect(code).not.toMatch(/DROP\s+TABLE/i);
    expect(code).not.toMatch(/TRUNCATE/i);
    expect(code).not.toMatch(/DELETE\s+FROM/i);
    expect(code.toLowerCase()).not.toContain("github_admin_token");
    expect(code.toLowerCase()).not.toContain("secret");
  });
});

const SQL18 = readFileSync(
  new URL("../d1/migrations/0018_skills_catalog.sql", import.meta.url),
  "utf8",
);

describe("D1 migration 0018 (GAP-FILL skills library: skill_catalog + installs + seeds)", () => {
  it("creates the catalog + installs tables with tier CHECK + indexes", () => {
    expect(SQL18).toContain("CREATE TABLE IF NOT EXISTS skill_catalog (");
    expect(SQL18).toContain("CREATE TABLE IF NOT EXISTS skill_catalog_installs (");
    expect(SQL18).toContain("CHECK (tier IN ('free', 'pro', 'business'))");
    expect(SQL18).toContain("PRIMARY KEY (tenant_id, skill_id)");
    expect(SQL18).toContain("idx_skill_catalog_tier");
    expect(SQL18).toContain("idx_skill_catalog_installs_tenant");
  });

  it("seeds 12 starter skills + records itself in d1_migrations", () => {
    expect(SQL18.match(/INSERT INTO skill_catalog /g)).toHaveLength(12);
    expect(SQL18).toContain(
      "INSERT OR IGNORE INTO d1_migrations (name, applied_at) VALUES ('0018_skills_catalog.sql'",
    );
  });

  it("is non-destructive: no DROP TABLE / TRUNCATE / DELETE FROM, no secrets", () => {
    const code = SQL18.replace(/--[^\n]*/g, "").replace(/\/\*[\s\S]*?\*\//g, "");
    expect(code).not.toMatch(/DROP\s+TABLE/i);
    expect(code).not.toMatch(/TRUNCATE/i);
    expect(code).not.toMatch(/DELETE\s+FROM/i);
    expect(code.toLowerCase()).not.toContain("secret");
  });
});

const SQL19 = readFileSync(
	new URL("../d1/migrations/0019_skills_wave1.sql", import.meta.url),
	"utf8",
);

describe("D1 migration 0019 (Skills Wave 1: 4 catalog seeds, ranks 1/2/3/10)", () => {
	it("adds only rows — no CREATE TABLE (the tables are 0018's job)", () => {
		expect(SQL19).not.toContain("CREATE TABLE");
		expect(SQL19.match(/INSERT INTO skill_catalog /g)).toHaveLength(4);
		expect(SQL19).toContain(
			"INSERT OR IGNORE INTO d1_migrations (name, applied_at) VALUES ('0019_skills_wave1.sql'",
		);
	});

	it("seeds the 4 Wave 1 skills in research-rank order", () => {
		const order = ["whatsapp-messaging", "reminders", "morning-briefing", "device-control"];
		let prev = -1;
		for (const name of order) {
			const idx = SQL19.indexOf(`'cat-${name}'`);
			expect(idx).toBeGreaterThan(prev);
			prev = idx;
		}
	});

	it("is non-destructive: no DROP TABLE / TRUNCATE / DELETE FROM, no secrets", () => {
		const code = SQL19.replace(/--[^\n]*/g, "").replace(/\/\*[\s\S]*?\*\//g, "");
		expect(code).not.toMatch(/DROP\s+TABLE/i);
		expect(code).not.toMatch(/TRUNCATE/i);
		expect(code).not.toMatch(/DELETE\s+FROM/i);
		expect(code.toLowerCase()).not.toContain("secret");
	});
});

const SQL20 = readFileSync(
	new URL("../d1/migrations/0020_skills_full.sql", import.meta.url),
	"utf8",
);

describe("D1 migration 0020 (Skills full inventory: 26 catalog seeds, ranks 4-9/11-15 + gaps)", () => {
	it("adds only rows — no CREATE TABLE (the tables are 0018's job)", () => {
		expect(SQL20).not.toContain("CREATE TABLE");
		expect(SQL20.match(/INSERT INTO skill_catalog /g)).toHaveLength(26);
		expect(SQL20).toContain(
			"INSERT OR IGNORE INTO d1_migrations (name, applied_at) VALUES ('0020_skills_full.sql'",
		);
	});

	it("seeds the 26 skills in order (ranks first, then gaps)", () => {
		const order = [
			"flipify-store",
			"formmitra-tracker",
			"whopclip-helper",
			"health-connect",
			"price-watch",
			"upi-helper",
			"calls",
			"coding-builder",
			"tutor",
			"travel-search",
			"saved-routines",
			"browser-driving",
			"files-on-device",
			"terminal",
			"trained-memory",
			"voice-control",
			"notification-triage",
			"phone-health",
			"cron-jobs",
			"task-control",
			"whiteboard",
			"live-screen",
			"captcha-assist",
			"hub-setup",
			"supabase-tables",
			"learn-skill",
		];
		let prev = -1;
		for (const name of order) {
			const idx = SQL20.indexOf(`'cat-${name}'`);
			expect(idx).toBeGreaterThan(prev);
			prev = idx;
		}
	});

	it("is non-destructive: no DROP TABLE / TRUNCATE / DELETE FROM, no secrets", () => {
		const code = SQL20.replace(/--[^\n]*/g, "").replace(/\/\*[\s\S]*?\*\//g, "");
		expect(code).not.toMatch(/DROP\s+TABLE/i);
		expect(code).not.toMatch(/TRUNCATE/i);
		expect(code).not.toMatch(/DELETE\s+FROM/i);
		expect(code.toLowerCase()).not.toContain("secret");
	});
});

const SQL27 = readFileSync(
	new URL("../d1/migrations/0027_browser_skills.sql", import.meta.url),
	"utf8",
);

describe("D1 migration 0027 (Browser skills: 6 catalog seeds, clipboard/find/downloads/tabs/history/background)", () => {
	it("adds only rows — no CREATE TABLE (the tables are 0018's job)", () => {
		expect(SQL27).not.toContain("CREATE TABLE");
		expect(SQL27.match(/INSERT INTO skill_catalog /g)).toHaveLength(6);
		expect(SQL27).toContain(
			"INSERT OR IGNORE INTO d1_migrations (name, applied_at) VALUES ('0027_browser_skills.sql'",
		);
	});

	it("seeds the 6 skills in order (audit order, then 1.34.0 design order)", () => {
		const order = [
			"browser-clipboard",
			"browser-find",
			"browser-downloads",
			"browser-tabs",
			"browser-history",
			"browser-background",
		];
		let prev = -1;
		for (const name of order) {
			const idx = SQL27.indexOf(`'cat-${name}'`);
			expect(idx).toBeGreaterThan(prev);
			prev = idx;
		}
	});

	it("is non-destructive: no DROP TABLE / TRUNCATE / DELETE FROM, no secrets", () => {
		const code = SQL27.replace(/--[^\n]*/g, "").replace(/\/\*[\s\S]*?\*\//g, "");
		expect(code).not.toMatch(/DROP\s+TABLE/i);
		expect(code).not.toMatch(/TRUNCATE/i);
		expect(code).not.toMatch(/DELETE\s+FROM/i);
		expect(code.toLowerCase()).not.toContain("secret");
	});
});


const SQL21 = readFileSync(
	new URL("../d1/migrations/0021_admin_audit.sql", import.meta.url),
	"utf8",
);

describe("D1 migration 0021 (Admin Panel Slice 1: admin_audit table)", () => {
	it("creates admin_audit (TEXT id, actor/action/target/detail, created_at) + indexes", () => {
		expect(SQL21).toContain("CREATE TABLE IF NOT EXISTS admin_audit (");
		expect(SQL21).toContain("id TEXT PRIMARY KEY");
		expect(SQL21).toContain("actor TEXT NOT NULL");
		expect(SQL21).toContain("action TEXT NOT NULL");
		expect(SQL21).toContain("target TEXT");
		expect(SQL21).toContain("detail TEXT");
		expect(SQL21).toContain("created_at INTEGER NOT NULL");
		expect(SQL21).toContain("idx_admin_audit_created ON admin_audit(created_at DESC)");
		expect(SQL21).toContain("idx_admin_audit_action ON admin_audit(action, created_at DESC)");
		expect(SQL21).toContain(
			"INSERT OR IGNORE INTO d1_migrations (name, applied_at) VALUES ('0021_admin_audit.sql'",
		);
	});

	it("is non-destructive: no DROP TABLE / TRUNCATE / DELETE FROM, no secrets", () => {
		const code = SQL21.replace(/--[^\n]*/g, "").replace(/\/\*[\s\S]*?\*\//g, "");
		expect(code).not.toMatch(/DROP\s+TABLE/i);
		expect(code).not.toMatch(/TRUNCATE/i);
		expect(code).not.toMatch(/DELETE\s+FROM/i);
		expect(code.toLowerCase()).not.toContain("secret");
	});
});

const SQL22 = readFileSync(
	new URL("../d1/migrations/0022_catalog_admin.sql", import.meta.url),
	"utf8",
);

describe("D1 migration 0022 (Admin Panel Slice 2: skill_catalog admin columns)", () => {
	it("adds enabled/source/updated_at to skill_catalog + enabled index", () => {
		expect(SQL22).toContain(
			"ALTER TABLE skill_catalog ADD COLUMN enabled INTEGER NOT NULL DEFAULT 1;",
		);
		expect(SQL22).toContain(
			"ALTER TABLE skill_catalog ADD COLUMN source TEXT NOT NULL DEFAULT 'seed';",
		);
		expect(SQL22).toContain("ALTER TABLE skill_catalog ADD COLUMN updated_at INTEGER;");
		expect(SQL22).toContain(
			"idx_skill_catalog_enabled ON skill_catalog(enabled, created_at)",
		);
		expect(SQL22).toContain(
			"INSERT OR IGNORE INTO d1_migrations (name, applied_at) VALUES ('0022_catalog_admin.sql'",
		);
	});

	it("is non-destructive: no DROP TABLE / TRUNCATE / DELETE FROM, no secrets", () => {
		const code = SQL22.replace(/--[^\n]*/g, "").replace(/\/\*[\s\S]*?\*\//g, "");
		expect(code).not.toMatch(/DROP\s+TABLE/i);
		expect(code).not.toMatch(/TRUNCATE/i);
		expect(code).not.toMatch(/DELETE\s+FROM/i);
		expect(code.toLowerCase()).not.toContain("secret");
	});
});

const SQL23 = readFileSync(
	new URL("../d1/migrations/0023_releases_registry.sql", import.meta.url),
	"utf8",
);

describe("D1 migration 0023 (Admin Panel Slice 3: releases registry)", () => {
	it("creates the releases table with the registry columns + current/version indexes", () => {
		expect(SQL23).toContain("CREATE TABLE IF NOT EXISTS releases (");
		for (const col of ["id TEXT PRIMARY KEY", "version TEXT NOT NULL", "version_name TEXT NOT NULL", "version_code INTEGER NOT NULL", "size_bytes INTEGER NOT NULL", "size_label TEXT NOT NULL", "sha256 TEXT NOT NULL", "drive_file_id TEXT NOT NULL", "changelog TEXT NOT NULL", "is_current INTEGER NOT NULL DEFAULT 0", "created_at INTEGER NOT NULL", "published_by TEXT"]) {
			expect(SQL23).toContain(col);
		}
		expect(SQL23).toContain("idx_releases_current ON releases(is_current, created_at DESC)");
		expect(SQL23).toContain("idx_releases_version ON releases(version)");
		expect(SQL23).toContain(
			"INSERT OR IGNORE INTO d1_migrations (name, applied_at) VALUES ('0023_releases_registry.sql'",
		);
	});

	it("seeds exactly 2 rows: 1.28.3 (history, not current) + 1.31.0 (current)", () => {
		expect(SQL23.match(/INSERT INTO releases /g)).toHaveLength(2);
		expect(SQL23).toContain("'rel-1.28.3', '1.28.3', '1.28.3-PRO', 68, 17008556, '16.22 MiB'");
		expect(SQL23).toContain("'c5fa494b3effacca9904f0ee23237c0c54f812a8257649947a4c050030f5e476'");
		expect(SQL23).toContain("'18JoYIvcM47EYPIhvhH-iATxSTpJHGnKm'");
		expect(SQL23).toContain("'rel-1.31.0', '1.31.0', '1.31.0-PRO', 74, 17090648, '16.30 MiB'");
		expect(SQL23).toContain("'2b941e31a870d80ab76dce1ba40a41b8bb2f6d5637b6ed7eaedfef2f0686e124'");
		expect(SQL23).toContain("'1csNzPDCHrdd1WlIE-KrEAG-k3NalyLvy'");
		// Exactly one current row.
		expect(SQL23.match(/, 1, 17964/g)).toHaveLength(1);
		expect(SQL23.match(/, 0, 17964/g)).toHaveLength(1);
	});

	it("is non-destructive: no DROP TABLE / TRUNCATE / DELETE FROM, no secrets", () => {
		const code = SQL23.replace(/--[^\n]*/g, "").replace(/\/\*[\s\S]*?\*\//g, "");
		expect(code).not.toMatch(/DROP\s+TABLE/i);
		expect(code).not.toMatch(/TRUNCATE/i);
		expect(code).not.toMatch(/DELETE\s+FROM/i);
		expect(code.toLowerCase()).not.toContain("secret");
	});
});

const SQL24 = readFileSync(
	new URL("../d1/migrations/0024_releases_1320.sql", import.meta.url),
	"utf8",
);

describe("D1 migration 0024 (1.32.0 release: registry row + 1.31.0 to history)", () => {
	it("flips 1.31.0 to history and inserts exactly one 1.32.0 row as current", () => {
		expect(SQL24).toContain("UPDATE releases SET is_current = 0 WHERE version = '1.31.0'");
		expect(SQL24.match(/INSERT INTO releases /g)).toHaveLength(1);
		expect(SQL24).toContain("'rel-1.32.0', '1.32.0', '1.32.0-PRO', 75, 17123420, '16.33 MiB'");
		expect(SQL24).toContain("'f2d3c66bb5b5cbcead69c9d9275c85b5142654b5d3ec3baa20ecc82773f3dc9e'");
		expect(SQL24).toContain("'1yCcAK5o2ucFmozqi6oFNYM_I2mp5VJuI'");
		// Exactly one current row (created_at 2026-12-06 ~21:33 IST).
		expect(SQL24.match(/, 1, 17965/g)).toHaveLength(1);
		expect(SQL24).toContain(
			"INSERT OR IGNORE INTO d1_migrations (name, applied_at) VALUES ('0024_releases_1320.sql'",
		);
	});

	it("changelog is 8 bullets from the 1.32.0 APP_NOTES (no 'everything else unchanged' bullet)", () => {
		const match = SQL24.match(/'(\[.*\]', 1, 17965\d+)/);
		expect(match).not.toBeNull();
		const bullets = JSON.parse(match![1].slice(0, match![1].lastIndexOf("]") + 1)) as string[];
		expect(bullets).toHaveLength(8);
		for (const phrase of [
			"Delayed speak",
			"No more system talk",
			"Warm tone",
			"Echo",
			"Address name",
			"Pairing fixed",
			"Busy line fixed",
			"Own browser by default",
		]) {
			expect(bullets.join(" ")).toContain(phrase);
		}
		expect(bullets.join(" ")).not.toContain("Everything else unchanged");
		// No ';' inside any string literal (0023 lesson: the naive
		// ';' splitter breaks on those).
		const changelog = match![1].slice(0, match![1].lastIndexOf("]") + 1);
		expect(changelog).not.toContain(";");
	});

	it("is non-destructive: no DROP TABLE / TRUNCATE / DELETE FROM, no secrets", () => {
		const code = SQL24.replace(/--[^\n]*/g, "").replace(/\/\*[\s\S]*?\*\//g, "");
		expect(code).not.toMatch(/DROP\s+TABLE/i);
		expect(code).not.toMatch(/TRUNCATE/i);
		expect(code).not.toMatch(/DELETE\s+FROM/i);
		expect(code.toLowerCase()).not.toContain("secret");
	});
});

const SQL25 = readFileSync(
	new URL("../d1/migrations/0025_releases_1330.sql", import.meta.url),
	"utf8",
);

describe("D1 migration 0025 (1.33.0 release: registry row + 1.32.0 to history)", () => {
	it("flips 1.32.0 to history and inserts exactly one 1.33.0 row as current", () => {
		expect(SQL25).toContain("UPDATE releases SET is_current = 0 WHERE version = '1.32.0'");
		expect(SQL25.match(/INSERT INTO releases /g)).toHaveLength(1);
		expect(SQL25).toContain("'rel-1.33.0', '1.33.0', '1.33.0-PRO', 76, 17123420, '16.33 MiB'");
		expect(SQL25).toContain("'30565fd1976841bf0970c39b4aa6aaa1c60cc4e9347c03418e53a0422315a3ca'");
		expect(SQL25).toContain("'1PUr1bjiCuvwzbmw430KbyNjXyUmBJcgx'");
		// Exactly one current row (created_at 2026-12-06 ~22:45 IST).
		expect(SQL25.match(/, 1, 17965/g)).toHaveLength(1);
		expect(SQL25).toContain(
			"INSERT OR IGNORE INTO d1_migrations (name, applied_at) VALUES ('0025_releases_1330.sql'",
		);
	});

	it("changelog is 4 bullets from the 1.33.0 APP_NOTES (no 'everything else unchanged' bullet)", () => {
		const match = SQL25.match(/'(\[.*\]', 1, 17965\d+)/);
		expect(match).not.toBeNull();
		const bullets = JSON.parse(match![1].slice(0, match![1].lastIndexOf("]") + 1)) as string[];
		expect(bullets).toHaveLength(4);
		for (const phrase of [
			"Background search answers",
			// The SQL escapes single quotes as '' — the phrase below
			// is quote-free on purpose (the bullet reads "''kro'' is
			// now an approval" in the SQL text).
			"is now an approval",
			"Show page + answer",
			"Search failures are honest",
		]) {
			expect(bullets.join(" ")).toContain(phrase);
		}
		expect(bullets.join(" ")).not.toContain("Everything else unchanged");
		// No ';' inside any string literal (0023 lesson: the naive
		// ';' splitter breaks on those; 0024 lesson: none in the
		// header comment either).
		const changelog = match![1].slice(0, match![1].lastIndexOf("]") + 1);
		expect(changelog).not.toContain(";");
	});

	it("is non-destructive: no DROP TABLE / TRUNCATE / DELETE FROM, no secrets", () => {
		const code = SQL25.replace(/--[^\n]*/g, "").replace(/\/\*[\s\S]*?\*\//g, "");
		expect(code).not.toMatch(/DROP\s+TABLE/i);
		expect(code).not.toMatch(/TRUNCATE/i);
		expect(code).not.toMatch(/DELETE\s+FROM/i);
		expect(code.toLowerCase()).not.toContain("secret");
	});
});

const SQL26 = readFileSync(
	new URL("../d1/migrations/0026_releases_1331_1332.sql", import.meta.url),
	"utf8",
);

describe("D1 migration 0026 (1.33.1 history + 1.33.2 current: registry rows + 1.33.0 to history)", () => {
	it("flips 1.33.0 to history and inserts exactly two rows (1.33.1 history, 1.33.2 current)", () => {
		expect(SQL26).toContain("UPDATE releases SET is_current = 0 WHERE version = '1.33.0'");
		expect(SQL26.match(/INSERT INTO releases /g)).toHaveLength(2);
		expect(SQL26).toContain("'rel-1.33.1', '1.33.1', '1.33.1-PRO', 77, 17123408, '16.33 MiB'");
		expect(SQL26).toContain("'8cc34a427c61937dbcd13d1f93bc5b621d49a7967b788abfdfa9b0da48a71163'");
		expect(SQL26).toContain("'1AmaUYj79wAvAWKxmtJ5143BKiq4hFllj'");
		expect(SQL26).toContain("'rel-1.33.2', '1.33.2', '1.33.2-PRO', 78, 17123412, '16.33 MiB'");
		expect(SQL26).toContain("'39bd743f00f7073ce533ee13f37a887145fa63f85eed729554095493a6ece175'");
		expect(SQL26).toContain("'1SXgQCgcLNJ6LqV7Bw3buqhYoyXWmnpa5'");
		// Exactly one current row (1.33.2, created_at 2026-12-06 ~23:35 IST).
		expect(SQL26.match(/, 1, 17965/g)).toHaveLength(1);
		expect(SQL26).toContain(
			"INSERT OR IGNORE INTO d1_migrations (name, applied_at) VALUES ('0026_releases_1331_1332.sql'",
		);
	});

	it("changelogs are the APP_NOTES bullets (1.33.1: 4, 1.33.2: 6; no 'everything else unchanged' bullet)", () => {
		const m1 = SQL26.match(/'rel-1\.33\.1'[\s\S]*?'(\[.*?\]', 0, 1796578200000)/);
		expect(m1).not.toBeNull();
		const bullets1 = JSON.parse(m1![1].slice(0, m1![1].lastIndexOf("]") + 1)) as string[];
		expect(bullets1).toHaveLength(4);
		for (const phrase of [
			"Google sign-in opens in the system browser",
			"URL bar and links send Google sign-in outside",
			"Engine Google sign-in opens the system browser",
			"Status refreshes itself on return",
		]) {
			expect(bullets1.join(" ")).toContain(phrase);
		}
		expect(bullets1.join(" ")).not.toContain("Everything else unchanged");
		const m2 = SQL26.match(/'rel-1\.33\.2'[\s\S]*?'(\[.*?\]', 1, 1796580300000)/);
		expect(m2).not.toBeNull();
		const bullets2 = JSON.parse(m2![1].slice(0, m2![1].lastIndexOf("]") + 1)) as string[];
		expect(bullets2).toHaveLength(6);
		for (const phrase of [
			"No raw JSON in chat",
			"Greetings are instant",
			"Browser search runs and answers",
			"No mic status line in chat",
			"Questions are answered, not echoed",
			"No permanent busy after a timeout",
		]) {
			expect(bullets2.join(" ")).toContain(phrase);
		}
		expect(bullets2.join(" ")).not.toContain("Everything else unchanged");
		// No ';' inside any string literal (0023 lesson: the naive
		// ';' splitter breaks on those; 0024 lesson: none in the
		// header comment either).
		for (const m of [m1, m2]) {
			const changelog = m![1].slice(0, m![1].lastIndexOf("]") + 1);
			expect(changelog).not.toContain(";");
		}
	});

	it("is non-destructive: no DROP TABLE / TRUNCATE / DELETE FROM, no secrets", () => {
		const code = SQL26.replace(/--[^\n]*/g, "").replace(/\/\*[\s\S]*?\*\//g, "");
		expect(code).not.toMatch(/DROP\s+TABLE/i);
		expect(code).not.toMatch(/TRUNCATE/i);
		expect(code).not.toMatch(/DELETE\s+FROM/i);
		expect(code.toLowerCase()).not.toContain("secret");
	});
});

const SQL28 = readFileSync(
	new URL("../d1/migrations/0028_1340_release.sql", import.meta.url),
	"utf8",
);

describe("D1 migration 0028 (1.34.0 current: registry row + 1.33.2 to history)", () => {
	it("flips 1.33.2 to history and inserts exactly one row (1.34.0 current)", () => {
		expect(SQL28).toContain("UPDATE releases SET is_current = 0 WHERE version = '1.33.2'");
		expect(SQL28.match(/INSERT INTO releases /g)).toHaveLength(1);
		expect(SQL28).toContain("'rel-1.34.0', '1.34.0', '1.34.0-PRO', 79, 17156180, '16.36 MiB'");
		expect(SQL28).toContain("'beb3eb3b031705e63054fdabad4f72a20c6ac122977df00140a5f099da51a4fd'");
		expect(SQL28).toContain("'1bUxeABVq_9jahH41mfXTS3Wa9cgrfnDC'");
		// Exactly one current row (1.34.0, created_at 2026-12-07 ~12:48 IST).
		expect(SQL28.match(/, 1, 17966/g)).toHaveLength(1);
		expect(SQL28).toContain(
			"INSERT OR IGNORE INTO d1_migrations (name, applied_at) VALUES ('0028_1340_release.sql'",
		);
	});

	it("changelog is the APP_NOTES bullets (1.34.0: 7; no 'everything else unchanged' bullet)", () => {
		const m = SQL28.match(/'rel-1\.34\.0'[\s\S]*?'(\[.*?\]', 1, 1796627880000)/);
		expect(m).not.toBeNull();
		const bullets = JSON.parse(m![1].slice(0, m![1].lastIndexOf("]") + 1)) as string[];
		expect(bullets).toHaveLength(7);
		for (const phrase of [
			"Multi-tab browser",
			"Tabs survive close, background and kill",
			"History in the Browser tab",
			"Unfinished work card",
			"Up to 3 browser tasks at once",
			"Fast model for small work, strong model for big work",
			"Backstop fixes",
		]) {
			expect(bullets.join(" ")).toContain(phrase);
		}
		expect(bullets.join(" ")).not.toContain("Everything else unchanged");
		// Changelog bullets 1, 3 and 5 DO contain ';' inside the string
		// literals (0023 lesson) — this migration MUST be applied with the
		// string-aware splitter, never the naive ';' split.
		expect(bullets.join(" ")).toContain(";");
	});

	it("is non-destructive: no DROP TABLE / TRUNCATE / DELETE FROM, no secrets", () => {
		const code = SQL28.replace(/--[^\n]*/g, "").replace(/\/\*[\s\S]*?\*\//g, "");
		expect(code).not.toMatch(/DROP\s+TABLE/i);
		expect(code).not.toMatch(/TRUNCATE/i);
		expect(code).not.toMatch(/DELETE\s+FROM/i);
		expect(code.toLowerCase()).not.toContain("secret");
	});
});

const SQL29 = readFileSync(
	new URL("../d1/migrations/0029_1361_release.sql", import.meta.url),
	"utf8",
);

describe("D1 migration 0029 (1.36.1 current: registry row + every older release to history)", () => {
	it("flips every current row to history and inserts exactly one row (1.36.1 current)", () => {
		// Unlike 0028 (which flipped one named version), 0029 flips ALL
		// current rows — 1.34.0, 1.33.2 and any other history row that
		// was ever marked current — so exactly one row stays current.
		expect(SQL29).toContain("UPDATE releases SET is_current = 0 WHERE is_current = 1");
		expect(SQL29.match(/INSERT INTO releases /g)).toHaveLength(1);
		expect(SQL29).toContain("'rel-1.36.1', '1.36.1', '1.36.1-PRO', 83, 17549564, '16.74 MiB'");
		expect(SQL29).toContain("'20ee0038735ac87b5c100a6fdddc0acf33ddd096d1c45f84e5c997ee2fbbead4'");
		expect(SQL29).toContain("'1htzbKgNTMxo1QlNV5a04nkM4z1SSeWEo'");
		// Exactly one current row (1.36.1, created_at 2026-12-07 ~23:35 IST).
		expect(SQL29.match(/, 1, 17966/g)).toHaveLength(1);
		expect(SQL29).toContain(
			"INSERT OR IGNORE INTO d1_migrations (name, applied_at) VALUES ('0029_1361_release.sql'",
		);
	});

	it("changelog is the combined APP_NOTES bullets (1.34.1+1.35.0+1.36.0+1.36.1: 6)", () => {
		const m = SQL29.match(/'rel-1\.36\.1'[\s\S]*?'(\[.*?\]', 1, 1796667000000)/);
		expect(m).not.toBeNull();
		const bullets = JSON.parse(m![1].slice(0, m![1].lastIndexOf("]") + 1)) as string[];
		expect(bullets).toHaveLength(6);
		for (const phrase of [
			"JSON leak fixed",
			"Self-talk loop fixed",
			"Chat sections",
			"Full-chat export",
			"Live-screen sign error fixed",
			"Deep-link",
		]) {
			expect(bullets.join(" ")).toContain(phrase);
		}
		expect(bullets.join(" ")).not.toContain("Everything else unchanged");
		// Changelog bullet 1 DOES contain ';' inside the string literal
		// and bullet 2 an escaped '' quote (0023 lesson) — this
		// migration MUST be applied with the string-aware splitter,
		// never the naive ';' split.
		expect(bullets.join(" ")).toContain(";");
		expect(SQL29).toContain("Jarvis''s own voice");
	});

	it("is non-destructive: no DROP TABLE / TRUNCATE / DELETE FROM, no secrets", () => {
		const code = SQL29.replace(/--[^\n]*/g, "").replace(/\/\*[\s\S]*?\*\//g, "");
		expect(code).not.toMatch(/DROP\s+TABLE/i);
		expect(code).not.toMatch(/TRUNCATE/i);
		expect(code).not.toMatch(/DELETE\s+FROM/i);
		expect(code.toLowerCase()).not.toContain("secret");
	});
});

const SQL30 = readFileSync(
	new URL("../d1/migrations/0030_1362_release.sql", import.meta.url),
	"utf8",
);

describe("D1 migration 0030 (1.36.2 current: registry row + every older release to history)", () => {
	it("flips every current row to history and inserts exactly one row (1.36.2 current)", () => {
		// Like 0029, 0030 flips ALL current rows — 1.36.1, 1.34.0, 1.33.2
		// and any other history row that was ever marked current — so
		// exactly one row stays current.
		expect(SQL30).toContain("UPDATE releases SET is_current = 0 WHERE is_current = 1");
		expect(SQL30.match(/INSERT INTO releases /g)).toHaveLength(1);
		expect(SQL30).toContain("'rel-1.36.2', '1.36.2', '1.36.2-PRO', 84, 17549564, '16.74 MiB'");
		expect(SQL30).toContain("'db4bca63a38215dbfc8307067e7d81ab2ed444bdbb528773bf5c574827ec843b'");
		expect(SQL30).toContain("'1kGd8e3XHRoBxpX1FHnRSvQCKT9_gqS_2'");
		// Exactly one current row (1.36.2, created_at 2026-12-07 ~20:35 UTC).
		expect(SQL30.match(/, 1, 17966/g)).toHaveLength(1);
		expect(SQL30).toContain(
			"INSERT OR IGNORE INTO d1_migrations (name, applied_at) VALUES ('0030_1362_release.sql'",
		);
	});

	it("changelog is the 1.36.2 APP_NOTES bullets (browser sign-in F1–F8 + permanent cookies: 6)", () => {
		const m = SQL30.match(/'rel-1\.36\.2'[\s\S]*?'(\[.*?\]', 1, 1796675739000)/);
		expect(m).not.toBeNull();
		const bullets = JSON.parse(m![1].slice(0, m![1].lastIndexOf("]") + 1)) as string[];
		expect(bullets).toHaveLength(6);
		for (const phrase of [
			"Browser sign-in fixed",
			"Google sign-in opens",
			"Saved password autofill",
			"Cookies permanent",
			"intent://",
			"Agent login",
		]) {
			expect(bullets.join(" ")).toContain(phrase);
		}
		expect(bullets.join(" ")).not.toContain("Everything else unchanged");
		// Changelog bullet 1 DOES contain ';' inside the string literal
		// and bullet 3 an escaped '' quote (0023 lesson) — this
		// migration MUST be applied with the string-aware splitter,
		// never the naive ';' split.
		expect(bullets.join(" ")).toContain(";");
		expect(SQL30).toContain("user''s full CEO permission");
	});

	it("is non-destructive: no DROP TABLE / TRUNCATE / DELETE FROM, no secrets", () => {
		const code = SQL30.replace(/--[^\n]*/g, "").replace(/\/\*[\s\S]*?\*\//g, "");
		expect(code).not.toMatch(/DROP\s+TABLE/i);
		expect(code).not.toMatch(/TRUNCATE/i);
		expect(code).not.toMatch(/DELETE\s+FROM/i);
		expect(code.toLowerCase()).not.toContain("secret");
	});
});

const SQL32 = readFileSync(
	new URL("../d1/migrations/0032_13615_release.sql", import.meta.url),
	"utf8",
);

describe("D1 migration 0032 (1.36.15 current: registry row + every older release to history)", () => {
	it("flips every current row to history and inserts exactly one row (1.36.15 current)", () => {
		// Like 0029/0030/0031, 0032 flips ALL current rows — 1.36.10 and
		// any other history row that was ever marked current — so
		// exactly one row stays current.
		expect(SQL32).toContain("UPDATE releases SET is_current = 0 WHERE is_current = 1");
		expect(SQL32.match(/INSERT INTO releases /g)).toHaveLength(1);
		expect(SQL32).toContain("'rel-1.36.15', '1.36.15', '1.36.15-PRO', 97, 17976298, '17.14 MiB'");
		expect(SQL32).toContain("'0b0d24f499ae0f673ea6d404298f569bd10a2a0676d96cbfc1a301896be6d9ec'");
		expect(SQL32).toContain("'1g9Wlj11_QhGHYH4xRvRrnvhYYBJzvzsK'");
		// Exactly one current row (1.36.15, created_at 2026-12-08 ~16:46 UTC).
		expect(SQL32.match(/, 1, 17967/g)).toHaveLength(1);
		expect(SQL32).toContain(
			"INSERT OR IGNORE INTO d1_migrations (name, applied_at) VALUES ('0032_13615_release.sql'",
		);
	});

	it("changelog is the 1.36.11-1.36.15 APP_NOTES bullets (7)", () => {
		const m = SQL32.match(/'rel-1\.36\.15'[\s\S]*?'(\[.*?\]', 1, 1796748402000)/);
		expect(m).not.toBeNull();
		const bullets = JSON.parse(m![1].slice(0, m![1].lastIndexOf("]") + 1)) as string[];
		expect(bullets).toHaveLength(7);
		for (const phrase of [
			"Page-Data unified",
			"Jarvis now does website login",
			"No more task lock",
			"SEE its own browser",
			"speaks only the result",
			"Skill use is shown",
			"Usage access and Modify system settings fixed",
		]) {
			expect(bullets.join(" ")).toContain(phrase);
		}
		expect(bullets.join(" ")).not.toContain("Everything else unchanged");
	});

	it("is non-destructive: no DROP TABLE / TRUNCATE / DELETE FROM, no secrets", () => {
		const code = SQL32.replace(/--[^\n]*/g, "").replace(/\/\*[\s\S]*?\*\//g, "");
		expect(code).not.toMatch(/DROP\s+TABLE/i);
		expect(code).not.toMatch(/TRUNCATE/i);
		expect(code).not.toMatch(/DELETE\s+FROM/i);
		expect(code.toLowerCase()).not.toContain("secret");
	});
});

const SQL33 = readFileSync(
	new URL("../d1/migrations/0033_hub_deploys.sql", import.meta.url),
	"utf8",
);

describe("D1 migration 0033 (hub v44: hub_deploys table + v43 seed row)", () => {
	it("creates the hub_deploys table with the history columns + indexes", () => {
		expect(SQL33).toContain("CREATE TABLE IF NOT EXISTS hub_deploys (");
		for (const col of ["id TEXT PRIMARY KEY", "hub_version TEXT NOT NULL", "git_sha TEXT NOT NULL", "deployed_at INTEGER NOT NULL", "bundle_bytes INTEGER NOT NULL DEFAULT 0", "status TEXT NOT NULL DEFAULT 'live'", "note TEXT", "created_at INTEGER NOT NULL"]) {
			expect(SQL33).toContain(col);
		}
		expect(SQL33).toContain("idx_hub_deploys_deployed ON hub_deploys(deployed_at DESC)");
		expect(SQL33).toContain("idx_hub_deploys_version_sha ON hub_deploys(hub_version, git_sha)");
		expect(SQL33).toContain(
			"INSERT OR IGNORE INTO d1_migrations (name, applied_at) VALUES ('0033_hub_deploys.sql'",
		);
	});

	it("seeds exactly one row: the verified v43 deploy (merge 7205f487, 645,813 B)", () => {
		expect(SQL33.match(/INSERT OR IGNORE INTO hub_deploys /g)).toHaveLength(1);
		expect(SQL33).toContain("'dep-43-1796751300000', '43', '7205f4874f1890048a945a970b628fcedbc4f812', 1796751300000, 645813, 'live'");
	});

	it("is non-destructive: no DROP TABLE / TRUNCATE / DELETE FROM, no secrets", () => {
		const code = SQL33.replace(/--[^\n]*/g, "").replace(/\/\*[\s\S]*?\*\//g, "");
		expect(code).not.toMatch(/DROP\s+TABLE/i);
		expect(code).not.toMatch(/TRUNCATE/i);
		expect(code).not.toMatch(/DELETE\s+FROM/i);
		expect(code.toLowerCase()).not.toContain("secret");
	});
});

const SQL34 = readFileSync(
	new URL("../d1/migrations/0034_13616_release.sql", import.meta.url),
	"utf8",
);

describe("D1 migration 0034 (1.36.16 current: registry row + every older release to history)", () => {
	it("flips every current row to history and inserts exactly one row (1.36.16 current)", () => {
		// Like 0029/0030/0031/0032, 0034 flips ALL current rows — 1.36.15 and
		// any other history row that was ever marked current — so
		// exactly one row stays current.
		expect(SQL34).toContain("UPDATE releases SET is_current = 0 WHERE is_current = 1");
		expect(SQL34.match(/INSERT INTO releases /g)).toHaveLength(1);
		expect(SQL34).toContain("'rel-1.36.16', '1.36.16', '1.36.16-PRO', 98, 18009062, '17.17 MiB'");
		expect(SQL34).toContain("'a18944539bce2d56e6464a05a2b787e3eb4eb464f2994a8b5d4c84112dc98f7a'");
		expect(SQL34).toContain("'19IMTCSRoTdo92n2trGq7ZHERhgFcu7z0'");
		// Exactly one current row (1.36.16, created_at 2026-12-09 ~10:29 UTC).
		expect(SQL34.match(/, 1, 17968/g)).toHaveLength(1);
		expect(SQL34).toContain(
			"INSERT OR IGNORE INTO d1_migrations (name, applied_at) VALUES ('0034_13616_release.sql'",
		);
	});

	it("changelog is the 1.36.16 APP_NOTES bullets (10)", () => {
		const m = SQL34.match(/'rel-1\.36\.16'[\s\S]*?'(\[.*?\]', 1, 1796812140000)/);
		expect(m).not.toBeNull();
		const bullets = JSON.parse(m![1].slice(0, m![1].lastIndexOf("]") + 1)) as string[];
		expect(bullets).toHaveLength(10);
		for (const phrase of [
			"Skills now really run",
			"A browser question no longer vanishes",
			"Parked and cancelled work stay visible",
			"Browser vision now goes to whichever provider is active",
			"Pinch to zoom and long-press",
			"Jarvis can work with files on your phone",
			"Say screen dikhao",
			"If a job stalls",
			"Export finally lets you pick one section",
			"The Dobara jud raha hoon pill is fixed",
		]) {
			expect(bullets.join(" ")).toContain(phrase);
		}
		expect(bullets.join(" ")).not.toContain("Everything else unchanged");
	});

	it("is non-destructive: no DROP TABLE / TRUNCATE / DELETE FROM, no secrets", () => {
		const code = SQL34.replace(/--[^\n]*/g, "").replace(/\/\*[\s\S]*?\*\//g, "");
		expect(code).not.toMatch(/DROP\s+TABLE/i);
		expect(code).not.toMatch(/TRUNCATE/i);
		expect(code).not.toMatch(/DELETE\s+FROM/i);
		expect(code.toLowerCase()).not.toContain("secret");
	});
});

const SQL35 = readFileSync(
	new URL("../d1/migrations/0035_13617_release.sql", import.meta.url),
	"utf8",
);

describe("D1 migration 0035 (1.36.17 current: registry row + every older release to history)", () => {
	it("flips every current row to history and inserts exactly one row (1.36.17 current)", () => {
		// Like 0029/0030/0031/0032/0034, 0035 flips ALL current rows — 1.36.16 and
		// any other history row that was ever marked current — so
		// exactly one row stays current.
		expect(SQL35).toContain("UPDATE releases SET is_current = 0 WHERE is_current = 1");
		expect(SQL35.match(/INSERT INTO releases /g)).toHaveLength(1);
		expect(SQL35).toContain("'rel-1.36.17', '1.36.17', '1.36.17-PRO', 99, 18009066, '17.17 MiB'");
		expect(SQL35).toContain("'88838c370b40db310eb3b285311deb1941f811bbbb0de8343c7655fb8d789365'");
		expect(SQL35).toContain("'1hNhxw7Rt-SPdH4dzijvLg5Q1KQ69a0Xa'");
		// Exactly one current row (1.36.17, created_at 2026-12-09 ~13:03 UTC).
		expect(SQL35.match(/, 1, 17968/g)).toHaveLength(1);
		expect(SQL35).toContain(
			"INSERT OR IGNORE INTO d1_migrations (name, applied_at) VALUES ('0035_13617_release.sql'",
		);
	});

	it("changelog is the 1.36.17 APP_NOTES bullets (4)", () => {
		const m = SQL35.match(/'rel-1\.36\.17'[\s\S]*?'(\[.*?\]', 1, 1796821430000)/);
		expect(m).not.toBeNull();
		const bullets = JSON.parse(m![1].slice(0, m![1].lastIndexOf("]") + 1)) as string[];
		expect(bullets).toHaveLength(4);
		for (const phrase of [
			"Google sign-in now stays inside",
			"The sign-in page opens in",
			"When the sign-in finishes",
			"Works from the URL bar",
		]) {
			expect(bullets.join(" ")).toContain(phrase);
		}
		expect(bullets.join(" ")).not.toContain("Everything else unchanged");
	});

	it("is non-destructive: no DROP TABLE / TRUNCATE / DELETE FROM, no secrets", () => {
		const code = SQL35.replace(/--[^\n]*/g, "").replace(/\/\*[\s\S]*?\*\//g, "");
		expect(code).not.toMatch(/DROP\s+TABLE/i);
		expect(code).not.toMatch(/TRUNCATE/i);
		expect(code).not.toMatch(/DELETE\s+FROM/i);
		expect(code.toLowerCase()).not.toContain("secret");
	});
});

const SQL38 = readFileSync(
	new URL("../d1/migrations/0038_hub_frames.sql", import.meta.url),
	"utf8",
);

describe("D1 migration 0038 (hub v49: hub_frames table, no seed rows)", () => {
	it("creates the hub_frames table with the frame columns + indexes", () => {
		expect(SQL38).toContain("CREATE TABLE IF NOT EXISTS hub_frames (");
		for (const col of ["id TEXT PRIMARY KEY", "tenant_id TEXT NOT NULL", "device_id TEXT NOT NULL DEFAULT ''", "task_id TEXT", "job_id TEXT", "url TEXT", "label TEXT", "content_type TEXT NOT NULL DEFAULT 'image/jpeg'", "image_b64 TEXT NOT NULL", "byte_size INTEGER NOT NULL", "created_at INTEGER NOT NULL"]) {
			expect(SQL38).toContain(col);
		}
		expect(SQL38).toContain("idx_hub_frames_tenant_created ON hub_frames(tenant_id, created_at DESC)");
		expect(SQL38).toContain("idx_hub_frames_task ON hub_frames(tenant_id, task_id)");
		expect(SQL38).toContain(
			"INSERT OR IGNORE INTO d1_migrations (name, applied_at) VALUES ('0038_hub_frames.sql'",
		);
	});

	it("seeds no rows: frames are user uploads, never seeded history", () => {
		expect(SQL38).not.toMatch(/INSERT INTO hub_frames/i);
	});

	it("is non-destructive: no DROP TABLE / TRUNCATE / DELETE FROM, no secrets", () => {
		const code = SQL38.replace(/--[^\n]*/g, "").replace(/\/\*[\s\S]*?\*\//g, "");
		expect(code).not.toMatch(/DROP\s+TABLE/i);
		expect(code).not.toMatch(/TRUNCATE/i);
		expect(code).not.toMatch(/DELETE\s+FROM/i);
		expect(code.toLowerCase()).not.toContain("secret");
	});
});
