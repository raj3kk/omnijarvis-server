/**
 * erasure.ts — hub v59 (vc147): unified erasure, hub half.
 * One preview (counts) + one erase action for ALL tenant user-content
 * in D1, plus Qdrant points (caller runs qdrantDeleteByTenant).
 * Retained on purpose (named in every response, never silent):
 * tenant row, devices/pairing, licence, billing/payments/subscriptions
 * (account + legal/financial records) — account deletion stays the
 * separate billing wipe. Erasure itself is audit-logged in
 * erasure_log with counts only (no content, no personal details).
 */
import type { D1Like } from "./db";

export const ERASURE_TABLES = [
  "memories", "doc_jobs", "certificates", "scheduled_jobs",
  "hub_frames", "browser_tasks", "main_jobs", "jarvis_events",
  "crash_reports", "skill_telemetry", "captcha_solves", "backups", "webhook_events", "file_links",
  "traces",
] as const;

export const ERASURE_RETAINED = [
  "tenant", "devices", "licence", "billing_records",
] as const;

export type ErasureCounts = Record<string, number>;

async function countRows(db: D1Like, table: string, tenantId: string): Promise<number> {
  const row = await db
    .prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE tenant_id = ?`)
    .bind(tenantId)
    .first<{ n: number }>();
  return Number(row?.n ?? 0);
}

export async function previewErasure(
  db: D1Like, tenantId: string,
): Promise<{ counts: ErasureCounts; total: number; retained: string[] }> {
  const counts: ErasureCounts = {};
  let total = 0;
  for (const t of ERASURE_TABLES) {
    counts[t] = await countRows(db, t, tenantId);
    total += counts[t];
  }
  return { counts, total, retained: [...ERASURE_RETAINED] };
}

export async function eraseTenantContent(
  db: D1Like, tenantId: string, nowMs = Date.now(),
): Promise<{ counts: ErasureCounts; total: number; retained: string[]; log_id: string }> {
  const before = await previewErasure(db, tenantId);
  for (const t of ERASURE_TABLES) {
    await db.prepare(`DELETE FROM ${t} WHERE tenant_id = ?`).bind(tenantId).run();
  }
  const logId = `era_${nowMs.toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
  await db
    .prepare(
      "INSERT INTO erasure_log (id, tenant_id, counts_json, total, created_at) VALUES (?, ?, ?, ?, ?)",
    )
    .bind(logId, tenantId, JSON.stringify(before.counts), before.total, nowMs)
    .run();
  return { counts: before.counts, total: before.total, retained: before.retained, log_id: logId };
}
