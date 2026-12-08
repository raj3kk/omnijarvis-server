/**
 * db.ts — D1 helpers (thin wrappers; SQL yahin rehta hai, routes me nahi).
 * Env.DB is a D1Database binding (wrangler.toml). Tests pass a fake
 * implementing the same { prepare } surface.
 *
 * D1 is THE store (D12 reframed, 2026-11-21 — Supabase removed):
 * licences, tenants, scheduled_jobs, global_skills live here too
 * (migration 0002), not in any external DB.
 */

export interface D1Like {
  prepare(query: string): D1PreparedLike;
  /**
   * Phase 4 (GAP-10 fix): D1 batch — one batch = one transaction
   * (BEGIN/COMMIT). Ledger writes MUST go through d1Batch() below;
   * sequential prepares without a batch are NOT atomic. Optional so
   * old fakes still typecheck — d1Batch falls back to sequential
   * runs only when batch is absent (never on live D1).
   */
  batch?(statements: D1PreparedLike[]): Promise<unknown[]>;
}

/**
 * Run prepared statements as ONE D1 batch (atomic). Live D1Database
 * has batch(); the cast is inside this helper only — callers pass
 * plain D1PreparedLike statements and never cast. Throws on any
 * statement failure (the batch rolls back); callers must not catch
 * and continue as if the writes landed.
 */
export async function d1Batch(db: D1Like, statements: D1PreparedLike[]): Promise<void> {
  const maybeBatch = (db as unknown as { batch?: (s: unknown[]) => Promise<unknown> }).batch;
  if (typeof maybeBatch === "function") {
    await maybeBatch.call(db, statements as unknown[]);
    return;
  }
  for (const s of statements) await s.run();
}

export interface D1PreparedLike {
  bind(...args: unknown[]): D1PreparedLike;
  run(): Promise<{ success: boolean; meta?: unknown }>;
  all<T = Record<string, unknown>>(): Promise<{ results: T[] }>;
  first<T = Record<string, unknown>>(): Promise<T | null>;
}

export async function getDevice(
  db: D1Like,
  deviceId: string,
): Promise<{ device_id: string; tenant_id: string; public_key: string; enabled: number } | null> {
  const row = await db
    .prepare("SELECT device_id, tenant_id, public_key, enabled FROM devices WHERE device_id = ?")
    .bind(deviceId)
    .first<{ device_id: string; tenant_id: string; public_key: string; enabled: number }>();
  return row;
}

export async function insertTrace(
  db: D1Like,
  tenantId: string,
  deviceId: string,
  kind: string,
  detail: Record<string, unknown>,
): Promise<void> {
  await db
    .prepare("INSERT INTO traces (tenant_id, device_id, kind, detail, created_at) VALUES (?, ?, ?, ?, ?)")
    .bind(tenantId, deviceId, kind, JSON.stringify(detail), Date.now())
    .run();
}

/**
 * R1 (N-7 fix): audit trace for every Gemini/Groq key set and delete.
 * Only the fact is recorded (tenant, key kind, action, actor) — the key
 * VALUE is never written here or anywhere else. Read-only table: nothing
 * in the hub deletes from key_audit.
 */
export async function insertKeyAudit(
  db: D1Like,
  opts: {
    tenantId: string;
    keyKind: "gemini" | "groq";
    action: "set" | "delete";
    actor?: string;
    nowMs?: number;
  },
): Promise<string> {
  const id = `ka-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  await db
    .prepare(
      "INSERT INTO key_audit (id, tenant_id, key_kind, action, actor, created_at) VALUES (?, ?, ?, ?, ?, ?)",
    )
    .bind(id, opts.tenantId, opts.keyKind, opts.action, opts.actor ?? "admin", opts.nowMs ?? Date.now())
    .run();
  return id;
}

/**
 * Slice 1 (hub v23): audit row for every mutating admin action
 * (billing approve/reject, billing settings change, skill review,
 * backup create / restore-test). Only the fact is recorded (actor,
 * action, target, detail) — no secret value is ever written here
 * (same rule as key_audit). Callers wrap it in try/catch: the row is
 * best-effort when the table is missing (the deploy applies migration
 * 0021 right after the code lands); a logging failure must never fail
 * an admin action that already succeeded.
 */
export async function insertAdminAudit(
  db: D1Like,
  opts: {
    actor: string;
    action: string;
    target?: string;
    detail?: Record<string, unknown>;
    nowMs?: number;
  },
): Promise<string> {
  const id = `aa-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  await db
    .prepare(
      "INSERT INTO admin_audit (id, actor, action, target, detail, created_at) VALUES (?, ?, ?, ?, ?, ?)",
    )
    .bind(
      id,
      opts.actor,
      opts.action,
      opts.target ?? null,
      opts.detail ? JSON.stringify(opts.detail) : null,
      opts.nowMs ?? Date.now(),
    )
    .run();
  return id;
}

export async function touchDeviceSeen(db: D1Like, deviceId: string): Promise<void> {
  await db
    .prepare("UPDATE devices SET last_seen = ? WHERE device_id = ?")
    .bind(Date.now(), deviceId)
    .run();
}

/**
 * Licence-key check (pairing init/auto): D1 `licences` table (key,
 * user_id, device_id, status) — status 'active' hona chahiye.
 * HUB-8: revoked vs unknown are DISTINCT (licence Worker parity —
 * worker.js: revoked -> 403 licence_revoked, unknown -> 404
 * invalid_licence). The hub keeps 403 for both (the app maps 403 ->
 * LICENCE_INVALID and anything else -> generic server error), but the
 * error string differs so the app can tell them apart. HUB-9: the
 * licence->device binding (device_id) is returned too — hub pairing
 * never read it before.
 */
export interface LicenceCheck {
  status: "active" | "revoked" | "unknown";
  device_id: string | null;
}

export async function checkLicenceKey(db: D1Like, key: string): Promise<LicenceCheck> {
  const row = await db
    .prepare("SELECT status, device_id FROM licences WHERE key = ?")
    .bind(key)
    .first<{ status: string; device_id: string | null }>();
  if (!row) return { status: "unknown", device_id: null };
  if (row.status === "revoked") return { status: "revoked", device_id: row.device_id ?? null };
  if (row.status !== "active") return { status: "unknown", device_id: row.device_id ?? null };
  return { status: "active", device_id: row.device_id ?? null };
}

/**
 * HUB-9: first-bind a licence to a device (licence Worker
 * licenceVerify first-bind logic, mirrored). Race-safe: only the row
 * that is still unbound gets claimed; a lost race re-reads to see who
 * won. Returns "bound" when the row now names this device (we bound it
 * or it already did), "mismatch" when it names another device,
 * "failed" when the row vanished or stayed unbound.
 */
export async function bindLicenceDevice(
  db: D1Like,
  key: string,
  deviceId: string,
): Promise<"bound" | "mismatch" | "failed"> {
  await db
    .prepare("UPDATE licences SET device_id = ? WHERE key = ? AND device_id IS NULL")
    .bind(deviceId, key)
    .run();
  const row = await db
    .prepare("SELECT device_id FROM licences WHERE key = ?")
    .bind(key)
    .first<{ device_id: string | null }>();
  if (!row) return "failed";
  if (row.device_id === deviceId) return "bound";
  if (row.device_id) return "mismatch";
  return "failed";
}

export interface TenantRow {
  id: string;
  owner_email: string;
  plan_tier: string;
  billing_mode: string;
  gemini_key_enc: string | null;
  groq_key_enc?: string | null; // 0008 (R3): BYOK Groq key, same AES-GCM envelope
  pii_consent?: number | null; // 0004: DPDP consent for storing PII in doc_jobs (default 0)
  email_verified?: number | null; // 0007: 1 = email verified (Resend token / admin god-mode)
  pending_downgrade_tier?: string | null; // 0007: downgrade effective next cycle
}

/** Tenant lookup for the LLM router (Phase 3, stage 3a). Phase 4: also
 * returns email_verified + pending_downgrade_tier (0007 columns). */
export async function getTenant(db: D1Like, tenantId: string): Promise<TenantRow | null> {
  const row = await db
    .prepare(
      "SELECT id, owner_email, plan_tier, billing_mode, gemini_key_enc, groq_key_enc, pii_consent, email_verified, pending_downgrade_tier FROM tenants WHERE id = ?",
    )
    .bind(tenantId)
    .first<TenantRow>();
  return row;
}

/** Tenant lookup by owner email (hub v38, web buy flow): the licence-web
 * session carries only the email, and tenants.owner_email is UNIQUE, so
 * the web subscribe/UTR routes resolve the tenant through it instead of
 * the device-authenticated path. */
export async function getTenantByEmail(db: D1Like, email: string): Promise<TenantRow | null> {
  const row = await db
    .prepare(
      "SELECT id, owner_email, plan_tier, billing_mode, gemini_key_enc, groq_key_enc, pii_consent, email_verified, pending_downgrade_tier FROM tenants WHERE owner_email = ?",
    )
    .bind(email.trim().toLowerCase())
    .first<TenantRow>();
  return row;
}

export interface DueJob {
  id: string;
  tenant_id: string;
  device_id: string;
  cron_expr: string;
  command: string;
  enabled: number;
  last_run_at: number | null;
  next_run_at: number | null;
}

/** Due jobs: enabled AND next_run_at <= now, earliest first. */
export async function getDueJobs(db: D1Like, nowMs: number): Promise<DueJob[]> {
  const res = await db
    .prepare(
      "SELECT id, tenant_id, device_id, cron_expr, command, enabled, last_run_at, next_run_at " +
        "FROM scheduled_jobs WHERE enabled = ? AND next_run_at <= ? ORDER BY next_run_at ASC",
    )
    .bind(1, nowMs)
    .all<DueJob>();
  return res.results ?? [];
}

/** After a fire: record last run + next run (null = no future run). */
export async function markJobRun(
  db: D1Like,
  jobId: string,
  lastRunAt: number,
  nextRunAt: number | null,
): Promise<void> {
  await db
    .prepare("UPDATE scheduled_jobs SET last_run_at = ?, next_run_at = ? WHERE id = ?")
    .bind(lastRunAt, nextRunAt, jobId)
    .run();
}

/**
 * M-4 F-1: pause a job (owner re-enables manually — no auto-resume).
 * getDueJobs only returns enabled=1, so a paused job stops firing.
 */
export async function pauseJob(db: D1Like, jobId: string): Promise<void> {
  await db.prepare("UPDATE scheduled_jobs SET enabled = ? WHERE id = ?").bind(0, jobId).run();
}

/**
 * M-4 F-1: true when this job has a step_rejected_bad_sig trace in the
 * last 24h (device rejected a hub-signed step). The LIKE pattern anchors
 * on `,"job_id":"<id>",` — job_id is the FIRST detail field of the DO's
 * step_rejected_bad_sig trace, so "job-1" never matches "job-10".
 */
export async function hasRecentSigReject(db: D1Like, jobId: string, nowMs: number): Promise<boolean> {
  const row = await db
    .prepare(
      "SELECT id FROM traces WHERE kind = ? AND detail LIKE ? AND created_at >= ? LIMIT 1",
    )
    .bind("step_rejected_bad_sig", `%"job_id":"${jobId}",%`, nowMs - 24 * 60 * 60_000)
    .first<{ id: number }>();
  return row !== null;
}
