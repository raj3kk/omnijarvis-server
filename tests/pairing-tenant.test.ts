/**
 * Pairing binds the device to the licence's REAL tenant — the pairing ->
 * skills-sync path must return the tenant's skills, never tenant_not_found.
 *
 * Regression test for the live case (2026-12-08): device 65a7fd891a2fa7da
 * was bound to the derived label `lic-ca5e476fd0b5be77` (no such tenant)
 * while the real tenant is `lic-2926c68ae27a0f50` (owner
 * flipify.com@gmail.com) — /api/skills/sync answered tenant_not_found and
 * the app logged "Tenant nahi mila". The parent fixed the live row by
 * hand; this test proves the pairing flow itself now binds the real tenant
 * and the sync path works end to end.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { handleRequest, type Env } from "../src/hub";
import { FakeD1 } from "./fake-d1";
import { getDevice } from "../src/db";
import { canonicalString } from "../src/crypto";
import { resetRateLimitFallback } from "../src/ratelimit";
import { genDeviceKey, type DeviceKey } from "./helpers";

beforeEach(() => {
  resetRateLimitFallback();
  vi.unstubAllGlobals();
});

function fakeEnv(db: FakeD1, overrides: Partial<Env> = {}): Env {
  return {
    JARVIS_HUB: {
      idFromName: (name: string) => ({ name }),
      get: () => ({
        fetch: async () => new Response(JSON.stringify({ ok: true }), { status: 200 }),
      }),
    } as unknown as DurableObjectNamespace,
    DB: db as unknown as D1Database,
    INTERNAL_SECRET: "test-internal",
    CRON_SECRET: "test-cron",
    ...overrides,
  };
}

async function callHub(
  db: FakeD1,
  method: string,
  path: string,
  body: Record<string, unknown> = {},
  headers: Record<string, string> = {},
): Promise<{ status: number; body: Record<string, unknown> }> {
  const init: RequestInit = {
    method,
    headers: { "Content-Type": "application/json", ...headers },
  };
  if (method !== "GET") init.body = JSON.stringify(body);
  const res = await handleRequest(new Request(`https://hub${path}`, init), fakeEnv(db));
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

async function seedTenant(db: FakeD1, id: string, ownerEmail: string, plan = "pro"): Promise<void> {
  await db
    .prepare(
      "INSERT INTO tenants (id, owner_email, plan_tier, billing_mode, gemini_key_enc, pii_consent, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(id, ownerEmail, plan, "byok", null, 0, Date.now())
    .run();
}

async function seedLicence(db: FakeD1, key: string, userId: string): Promise<void> {
  await db
    .prepare("INSERT INTO licences (key, user_id, device_id, status, created_at) VALUES (?, ?, ?, ?, ?)")
    .bind(key, userId, null, "active", Date.now())
    .run();
}

async function seedApprovedSkill(db: FakeD1, id: string): Promise<void> {
  await db
    .prepare("INSERT INTO global_skills (id, manifest, status, submitted_by, created_at) VALUES (?, ?, ?, ?, ?)")
    .bind(
      id,
      JSON.stringify({ name: id, version: "1.0.0", trigger: "on test", steps: [{ action: "reply", text: "hi" }] }),
      "approved",
      "tenant-real",
      Date.now(),
    )
    .run();
}

async function signedSyncHeaders(key: DeviceKey, deviceId: string, tenantId: string, since = 0) {
  const nonce = "aabbccddeeff00112233445566778899";
  const ts = Date.now();
  const payloadRaw = `sync:${tenantId}:${since}`;
  const sig = await key.sign(canonicalString(deviceId, nonce, ts, payloadRaw));
  return { "x-device-id": deviceId, "x-nonce": nonce, "x-ts": String(ts), "x-signature": sig };
}

describe("pairing -> skills-sync (real tenant)", () => {
  it("auto pair binds the REAL tenant; /api/skills/sync returns the tenant's skills", async () => {
    const db = new FakeD1();
    await seedTenant(db, "tenant-real", "owner@example.com", "pro");
    await seedLicence(db, "L-1", "owner@example.com");
    await seedApprovedSkill(db, "skill-1");
    const key = await genDeviceKey();
    const paired = await callHub(db, "POST", "/api/pairing/auto", {
      device_id: "dev-1",
      licence_key: "L-1",
      public_key: key.publicKeyB64,
    });
    expect(paired.status).toBe(200);
    expect(paired.body.tenant_id).toBe("tenant-real");
    expect((await getDevice(db, "dev-1"))?.tenant_id).toBe("tenant-real");
    const headers = await signedSyncHeaders(key, "dev-1", "tenant-real", 0);
    const sync = await callHub(db, "GET", "/api/skills/sync?tenant_id=tenant-real&since=0", {}, headers);
    expect(sync.status).toBe(200);
    expect(sync.body.ok).toBe(true);
    expect(sync.body.plan_tier).toBe("pro");
    expect(sync.body.count).toBe(1);
    const skills = sync.body.skills as Array<{ id: string }>;
    expect(skills.map((s) => s.id)).toEqual(["skill-1"]);
  });

  it("manual init + register binds the REAL tenant; sync works", async () => {
    const db = new FakeD1();
    await seedTenant(db, "tenant-real", "owner@example.com", "pro");
    await seedLicence(db, "L-1", "owner@example.com");
    await seedApprovedSkill(db, "skill-1");
    const init = await callHub(db, "POST", "/api/pairing/init", { device_id: "dev-1", licence_key: "L-1" });
    expect(init.status).toBe(200);
    const tokenRow = await db
      .prepare("SELECT tenant_id FROM pairing_tokens WHERE token = ?")
      .bind(String(init.body.token))
      .first<{ tenant_id: string }>();
    expect(tokenRow?.tenant_id).toBe("tenant-real");
    const reg = await callHub(db, "POST", "/api/pairing/register", {
      token: String(init.body.token),
      device_id: "dev-1",
      public_key: "key-v1",
    });
    expect(reg.status).toBe(200);
    expect((await getDevice(db, "dev-1"))?.tenant_id).toBe("tenant-real");
  });

  it("licence with no tenant row -> auto-provisioned free tenant; re-pair idempotent", async () => {
    const db = new FakeD1();
    await seedLicence(db, "L-2", "ghost@example.com");
    const key = await genDeviceKey();
    const auto = await callHub(db, "POST", "/api/pairing/auto", {
      device_id: "dev-1",
      licence_key: "L-2",
      public_key: key.publicKeyB64,
    });
    expect(auto.status).toBe(200);
    const tenantId = String(auto.body.tenant_id);
    expect(tenantId).toMatch(/^lic-[0-9a-f]{16}$/);
    expect((await getDevice(db, "dev-1"))?.tenant_id).toBe(tenantId);
    const tenant = await db
      .prepare("SELECT owner_email, plan_tier FROM tenants WHERE id = ?")
      .bind(tenantId)
      .first<{ owner_email: string; plan_tier: string }>();
    expect(tenant).toEqual({ owner_email: "ghost@example.com", plan_tier: "free" });
    // Second pairing resolves the SAME tenant (no duplicate row).
    const init = await callHub(db, "POST", "/api/pairing/init", { device_id: "dev-1", licence_key: "L-2" });
    expect(init.status).toBe(200);
    const tokenRow = await db
      .prepare("SELECT tenant_id FROM pairing_tokens WHERE token = ?")
      .bind(String(init.body.token))
      .first<{ tenant_id: string }>();
    expect(tokenRow?.tenant_id).toBe(tenantId);
  });

  it("broken pre-fix state: device row with a non-existent tenant -> sync 404 tenant_not_found", async () => {
    const db = new FakeD1();
    await seedTenant(db, "tenant-real", "owner@example.com", "pro");
    const key = await genDeviceKey();
    // Seeded directly (bypassing registerDevice, which now refuses this):
    // the exact broken state the user hit on 2026-12-08.
    await db
      .prepare("INSERT INTO devices (device_id, tenant_id, public_key, paired_at, last_seen, enabled) VALUES (?, ?, ?, ?, ?, ?)")
      .bind("dev-1", "lic-ca5e476fd0b5be77", key.publicKeyB64, Date.now(), Date.now(), 1)
      .run();
    const headers = await signedSyncHeaders(key, "dev-1", "lic-ca5e476fd0b5be77", 0);
    const sync = await callHub(db, "GET", "/api/skills/sync?tenant_id=lic-ca5e476fd0b5be77&since=0", {}, headers);
    expect(sync.status).toBe(404);
    expect(sync.body.error).toBe("tenant_not_found");
  });
});
