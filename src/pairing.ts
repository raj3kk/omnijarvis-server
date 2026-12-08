/**
 * pairing.ts — pairing token issue / 6-digit derivation / register.
 *
 * Flow (Pehle-Jaanch §3.5, refined): init -> QR/6-digit -> confirm ->
 * register. Token D1 `pairing_tokens` me rehta hai (5-min TTL, one-time
 * use — register ke baad delete). 6-digit = first-6-digits of
 * SHA-256(token) as uint32 mod 1,000,000, zero-padded — dono taraf same
 * code dikhta hai; token khud kabhi screen par nahi aata.
 */
import { randomNonceHex } from "./crypto";
import type { D1Like } from "./db";

export const PAIRING_TOKEN_TTL_MS = 300_000; // 5 min

export async function deriveSixDigit(token: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
  const view = new DataView(digest);
  const num = view.getUint32(0, false) % 1_000_000;
  return String(num).padStart(6, "0");
}

export function newPairingToken(): string {
  return randomNonceHex(16); // 128-bit hex
}

/**
 * Resolve a licence's REAL tenant (Phase 4, done 2026-12-08): the licence
 * row's `user_id` is the owner (an email for current licences), and the
 * `tenants` row for that owner is the tenant. Returns the tenant id, or
 * null when no tenant row exists for the licence's owner.
 *
 * This REPLACES the old `deriveTenantId` (2b-1): it derived a stable
 * `lic-<sha256(key)>` label that was never a row in `tenants`, so a device
 * paired with it could never sync skills (`/api/skills/sync` resolves the
 * tenant via the device row and answers 404 `tenant_not_found`). The live
 * case: device 65a7fd891a2fa7da bound to `lic-ca5e476fd0b5be77` while the
 * real tenant is `lic-2926c68ae27a0f50` (owner flipify.com@gmail.com) —
 * skills sync failed with "Tenant nahi mila" until the row was fixed by
 * hand. A derived/non-existent tenant id must never be bound again.
 */
export async function resolveTenantIdForLicence(db: D1Like, licenceKey: string): Promise<string | null> {
  const lic = await db
    .prepare("SELECT user_id FROM licences WHERE key = ?")
    .bind(licenceKey)
    .first<{ user_id: string }>();
  const owner = (lic?.user_id ?? "").trim();
  if (!owner) return null;
  // The owner id is usually the owner's email (tenants.owner_email); try
  // it as a tenant id first in case a licence ever carries one directly.
  const byId = await db.prepare("SELECT id FROM tenants WHERE id = ?").bind(owner).first<{ id: string }>();
  if (byId?.id) return byId.id;
  const byEmail = await db
    .prepare("SELECT id FROM tenants WHERE owner_email = ? LIMIT 1")
    .bind(owner)
    .first<{ id: string }>();
  return byEmail?.id ?? null;
}

export async function issuePairingToken(
  db: D1Like,
  deviceId: string,
  tenantId: string,
): Promise<{ token: string; code: string; expiresAt: number }> {
  const token = newPairingToken();
  const expiresAt = Date.now() + PAIRING_TOKEN_TTL_MS;
  await db
    .prepare("INSERT INTO pairing_tokens (token, device_id, tenant_id, expires_at) VALUES (?, ?, ?, ?)")
    .bind(token, deviceId, tenantId, expiresAt)
    .run();
  return { token, code: await deriveSixDigit(token), expiresAt };
}

export interface PairingTokenRow {
  token: string;
  device_id: string;
  tenant_id: string;
  expires_at: number;
}

/**
 * HUB-7: consume a one-time pairing token. Missing vs expired are
 * DISTINCT (the old code returned null for both, so the route could
 * only answer 403 token_invalid and the app couldn't tell the user
 * "code expire ho gaya — dobara init karo" vs "galat code").
 * The row is deleted first either way (one-time use: a replayed token
 * finds no row on the second attempt).
 */
export type ConsumePairingTokenResult =
  | { ok: true; row: PairingTokenRow }
  | { ok: false; reason: "missing" | "expired" };

export async function consumePairingToken(
  db: D1Like,
  token: string,
): Promise<ConsumePairingTokenResult> {
  const row = await db
    .prepare("SELECT token, device_id, tenant_id, expires_at FROM pairing_tokens WHERE token = ?")
    .bind(token)
    .first<PairingTokenRow>();
  if (!row) return { ok: false, reason: "missing" };
  // One-time use: delete first (race-safe enough for pairing; a replayed
  // token finds no row on the second attempt).
  await db.prepare("DELETE FROM pairing_tokens WHERE token = ?").bind(token).run();
  if (row.expires_at < Date.now()) return { ok: false, reason: "expired" };
  return { ok: true, row };
}

export type RegisterDeviceResult = { ok: true } | { ok: false; reason: "tenant_not_found" };

export async function registerDevice(
  db: D1Like,
  deviceId: string,
  tenantId: string,
  publicKeyB64: string,
): Promise<RegisterDeviceResult> {
  // Guard: never bind a device to a tenant that does not exist. A missing
  // tenant row used to be silently accepted (the derived `lic-` label),
  // leaving a "paired" device whose every tenant-scoped call (skills sync,
  // library, LLM router) fails with tenant_not_found. Fail loudly here so
  // the caller can answer 404 instead of pairing a broken device.
  const tenant = await db.prepare("SELECT id FROM tenants WHERE id = ?").bind(tenantId).first<{ id: string }>();
  if (!tenant) return { ok: false, reason: "tenant_not_found" };
  const now = Date.now();
  // HUB-2: the ON CONFLICT update re-enables the device
  // (enabled = excluded.enabled = 1). A disabled device that re-pairs —
  // proving current possession of the licence key — used to stay
  // enabled = 0 while register answered ok:true, so the app showed
  // "paired" while every signed call failed 403 device_not_paired.
  // Re-enable is traced by the caller (register/auto route).
  // The upsert ALSO updates tenant_id: a re-pair heals a stale tenant
  // binding (e.g. a device bound before the real-tenant resolver existed).
  await db
    .prepare(
      "INSERT INTO devices (device_id, tenant_id, public_key, paired_at, last_seen, enabled) " +
        "VALUES (?, ?, ?, ?, ?, ?) " +
        "ON CONFLICT(device_id) DO UPDATE SET tenant_id = excluded.tenant_id, public_key = excluded.public_key, last_seen = excluded.last_seen, enabled = excluded.enabled",
    )
    .bind(deviceId, tenantId, publicKeyB64, now, now, 1)
    .run();
  return { ok: true };
}

/**
 * HUB-1: unpair a device server-side — disable its devices row AND
 * clear the licence binding for it (shared D1, so the licence Worker
 * sees the unbind too). The licence can then pair a new phone. Called
 * by POST /api/pairing/unpair (device-signed) and by the licence-web
 * Release route (after the Worker release succeeds). Returns what
 * actually changed, so callers can say so honestly.
 */
export async function unpairDevice(
  db: D1Like,
  deviceId: string,
): Promise<{ deviceDisabled: boolean; licenceUnbound: boolean }> {
  // D1/SQLite meta.changes counts MATCHED rows, not rows whose value
  // actually changed — so read first and update only when there is
  // something to free. A second unpair then honestly reports false.
  const dev = await db
    .prepare("SELECT enabled FROM devices WHERE device_id = ?")
    .bind(deviceId)
    .first<{ enabled: number }>();
  let deviceDisabled = false;
  if (dev?.enabled === 1) {
    await db.prepare("UPDATE devices SET enabled = ? WHERE device_id = ?").bind(0, deviceId).run();
    deviceDisabled = true;
  }
  const lic = await db
    .prepare("SELECT device_id FROM licences WHERE device_id = ?")
    .bind(deviceId)
    .first<{ device_id: string }>();
  let licenceUnbound = false;
  if (lic) {
    await db.prepare("UPDATE licences SET device_id = NULL WHERE device_id = ?").bind(deviceId).run();
    licenceUnbound = true;
  }
  return { deviceDisabled, licenceUnbound };
}
