/**
 * webhook.ts — hub v60 (vc150, B5): auth-gated webhook triggers.
 * Phone registers a webhook (id + secret HASH only — the secret
 * itself never reaches the hub), an external service fires it
 * with header x-webhook-secret, the event queues in D1, and the
 * phone polls + acks. Wrong secret / disabled / unknown id all
 * return the same generic 404 so nothing leaks to a scanner.
 * Commands still run through the phone approval chain — a
 * webhook can ask, never directly execute a sensitive action.
 */
import type { D1Like } from "./db";

export interface WebhookRow {
  id: string;
  tenant_id: string;
  secret_hash: string;
  automation_name: string;
  enabled: number;
  created_at: number;
}

export interface WebhookEventRow {
  id: string;
  webhook_id: string;
  tenant_id: string;
  command: string;
  source: string;
  created_at: number;
  acked_at: number | null;
}

export async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export function constantTimeEqualHex(a: string, b: string): boolean {
  if (a.length !== b.length || a.length === 0) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

const OTP_RE = /\botp\b|\bverification code\b/i;

export function validateWebhookCommand(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const command = raw.trim();
  if (!command || command.length > 500) return null;
  if (OTP_RE.test(command)) return null;
  return command;
}

export async function registerWebhook(
  db: D1Like,
  tenantId: string,
  input: { id: string; secret_hash: string; automation_name: string; enabled: boolean },
  nowMs = Date.now(),
): Promise<{ ok: boolean; error?: string }> {
  if (!/^wh_[A-Za-z0-9_-]{4,40}$/.test(input.id)) return { ok: false, error: "bad_webhook_id" };
  if (!/^[0-9a-f]{64}$/.test(input.secret_hash)) return { ok: false, error: "bad_secret_hash" };
  const existing = await db
    .prepare("SELECT tenant_id FROM webhook_triggers WHERE id = ?")
    .bind(input.id)
    .first<{ tenant_id: string }>();
  if (existing && existing.tenant_id !== tenantId) return { ok: false, error: "webhook_id_taken" };
  await db
    .prepare(
      `INSERT INTO webhook_triggers (id, tenant_id, secret_hash, automation_name, enabled, created_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET secret_hash = excluded.secret_hash,
         automation_name = excluded.automation_name, enabled = excluded.enabled`,
    )
    .bind(input.id, tenantId, input.secret_hash, input.automation_name.slice(0, 120), input.enabled ? 1 : 0, nowMs)
    .run();
  return { ok: true };
}

export async function fireWebhook(
  db: D1Like,
  webhookId: string,
  presentedSecret: string,
  commandRaw: unknown,
  sourceRaw: unknown,
  nowMs = Date.now(),
): Promise<{ ok: boolean; event_id?: string }> {
  const row = await db
    .prepare("SELECT id, tenant_id, secret_hash, automation_name, enabled, created_at FROM webhook_triggers WHERE id = ?")
    .bind(webhookId)
    .first<WebhookRow>();
  if (!row || !row.enabled || !presentedSecret) return { ok: false };
  const presentedHash = await sha256Hex(presentedSecret);
  if (!constantTimeEqualHex(presentedHash, row.secret_hash)) return { ok: false };
  const command = validateWebhookCommand(commandRaw);
  if (!command) return { ok: false };
  const eventId = `whe_${nowMs.toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
  const source = typeof sourceRaw === "string" ? sourceRaw.slice(0, 40) : "webhook";
  await db
    .prepare(
      "INSERT INTO webhook_events (id, webhook_id, tenant_id, command, source, created_at, acked_at) VALUES (?, ?, ?, ?, ?, ?, NULL)",
    )
    .bind(eventId, row.id, row.tenant_id, command, source, nowMs)
    .run();
  return { ok: true, event_id: eventId };
}

export async function listPendingWebhookEvents(
  db: D1Like,
  tenantId: string,
  limit = 20,
): Promise<WebhookEventRow[]> {
  const res = await db
    .prepare(
      `SELECT id, webhook_id, tenant_id, command, source, created_at, acked_at
       FROM webhook_events WHERE tenant_id = ? AND acked_at IS NULL
       ORDER BY created_at ASC LIMIT ?`,
    )
    .bind(tenantId, Math.min(Math.max(limit, 1), 50))
    .all<WebhookEventRow>();
  return res.results ?? [];
}

export async function ackWebhookEvents(
  db: D1Like,
  tenantId: string,
  eventIds: string[],
  nowMs = Date.now(),
): Promise<number> {
  let acked = 0;
  for (const id of eventIds.slice(0, 50)) {
    const res = await db
      .prepare("UPDATE webhook_events SET acked_at = ? WHERE id = ? AND tenant_id = ? AND acked_at IS NULL")
      .bind(nowMs, id, tenantId)
      .run();
    acked += Number((res as { meta?: { changes?: number } }).meta?.changes ?? 0);
  }
  return acked;
}
