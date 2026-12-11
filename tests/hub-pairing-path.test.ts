/**
 * Hub pairing-path fixes (hub v29: HUB-1/2/3/7/8/9/15) — route-level
 * tests via handleRequest + FakeD1. HUB-3/HUB-15 DO tests live in
 * tests/do.test.ts (they need the DO harness).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { handleRequest, type Env } from "../src/hub";
import { FakeD1 } from "./fake-d1";
import { bindLicenceDevice, checkLicenceKey, getDevice } from "../src/db";
import { canonicalString } from "../src/crypto";
import { sortedJson } from "../src/docs";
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
  const res = await handleRequest(
    new Request(`https://hub${path}`, {
      method,
      headers: { "Content-Type": "application/json", ...headers },
      body: JSON.stringify(body),
    }),
    fakeEnv(db),
  );
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

async function seedLicence(db: FakeD1, key: string, status = "active", deviceId: string | null = null, userId = "owner@example.com") {
  await db
    .prepare("INSERT INTO licences (key, user_id, device_id, status, created_at) VALUES (?, ?, ?, ?, ?)")
    .bind(key, userId, deviceId, status, Date.now())
    .run();
}

/** Real tenant row for the licence owner (owner@example.com). */
async function seedTenant(db: FakeD1, id = "tenant-owner", plan = "pro"): Promise<string> {
  await db
    .prepare(
      "INSERT INTO tenants (id, owner_email, plan_tier, billing_mode, gemini_key_enc, pii_consent, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(id, "owner@example.com", plan, "byok", null, 0, Date.now())
    .run();
  return id;
}

async function seedDevice(db: FakeD1, deviceId: string, tenantId: string, publicKey: string, enabled = 1) {
  await db
    .prepare("INSERT INTO devices (device_id, tenant_id, public_key, paired_at, last_seen, enabled) VALUES (?, ?, ?, ?, ?, ?)")
    .bind(deviceId, tenantId, publicKey, Date.now(), Date.now(), enabled)
    .run();
}

async function signedUnpairHeaders(key: DeviceKey, deviceId: string, body: Record<string, unknown>) {
  const nonce = "aabbccddeeff00112233445566778899";
  const ts = Date.now();
  const payloadRaw = sortedJson(body);
  const sig = await key.sign(canonicalString(deviceId, nonce, ts, payloadRaw));
  return { "x-device-id": deviceId, "x-nonce": nonce, "x-ts": String(ts), "x-signature": sig };
}

describe("checkLicenceKey + bindLicenceDevice (HUB-8/HUB-9, db-level)", () => {
  it("checkLicenceKey: active / revoked / unknown (+ other statuses -> unknown)", async () => {
    const db = new FakeD1();
    await seedLicence(db, "L-ACTIVE", "active", "dev-1");
    await seedLicence(db, "L-REVOKED", "revoked");
    await seedLicence(db, "L-SUSPENDED", "suspended");
    expect(await checkLicenceKey(db, "L-ACTIVE")).toEqual({ status: "active", device_id: "dev-1" });
    expect(await checkLicenceKey(db, "L-REVOKED")).toEqual({ status: "revoked", device_id: null });
    expect(await checkLicenceKey(db, "L-SUSPENDED")).toEqual({ status: "unknown", device_id: null });
    expect(await checkLicenceKey(db, "L-NOPE")).toEqual({ status: "unknown", device_id: null });
  });

  it("bindLicenceDevice: unbound -> bound; same device -> bound; other device -> mismatch", async () => {
    const db = new FakeD1();
    await seedLicence(db, "L-1", "active", null);
    expect(await bindLicenceDevice(db, "L-1", "dev-1")).toBe("bound");
    expect(await bindLicenceDevice(db, "L-1", "dev-1")).toBe("bound");
    expect(await bindLicenceDevice(db, "L-1", "dev-2")).toBe("mismatch");
    expect(await bindLicenceDevice(db, "L-NOPE", "dev-1")).toBe("failed");
  });
});

describe("pairing init (HUB-8/HUB-9)", () => {
  it("licence bound to another device -> 409 device_mismatch", async () => {
    const db = new FakeD1();
    await seedLicence(db, "L-1", "active", "dev-other");
    const res = await callHub(db, "POST", "/api/pairing/init", { device_id: "dev-1", licence_key: "L-1" });
    expect(res.status).toBe(409);
    expect(res.body.error).toBe("device_mismatch");
  });

  it("first-bind: unbound licence -> 200 and licences.device_id is now this device", async () => {
    const db = new FakeD1();
    await seedLicence(db, "L-1", "active", null);
    await seedTenant(db);
    const res = await callHub(db, "POST", "/api/pairing/init", { device_id: "dev-1", licence_key: "L-1" });
    expect(res.status).toBe(200);
    const lic = await db.prepare("SELECT device_id FROM licences WHERE key = ?").bind("L-1").first<{ device_id: string | null }>();
    expect(lic?.device_id).toBe("dev-1");
  });

  it("cap pre-check: Free cap full -> 403 device_limit at INIT (before the user types the code), licence stays unbound", async () => {
    const db = new FakeD1();
    await seedLicence(db, "L-1", "active", null);
    const tenant = await seedTenant(db, "tenant-owner", "free");
    await seedDevice(db, "dev-other", tenant, "key-other", 1);
    const res = await callHub(db, "POST", "/api/pairing/init", { device_id: "dev-2", licence_key: "L-1" });
    expect(res.status).toBe(403);
    expect(res.body.error).toBe("device_limit");
    const lic = await db.prepare("SELECT device_id FROM licences WHERE key = ?").bind("L-1").first<{ device_id: string | null }>();
    expect(lic?.device_id).toBeNull();
  });

  it("already-paired device skips the cap check even when the cap is full", async () => {
    const db = new FakeD1();
    await seedLicence(db, "L-1", "active", "dev-1");
    const tenant = await seedTenant(db, "tenant-owner", "free");
    await seedDevice(db, "dev-1", tenant, "key-1", 1);
    await seedDevice(db, "dev-other", tenant, "key-other", 1);
    const res = await callHub(db, "POST", "/api/pairing/init", { device_id: "dev-1", licence_key: "L-1" });
    expect(res.status).toBe(200);
  });

  it("licence with no tenant row -> auto-provisioned at INIT (real row, never a derived label)", async () => {
    const db = new FakeD1();
    await seedLicence(db, "L-1", "active", null, "ghost@example.com");
    const res = await callHub(db, "POST", "/api/pairing/init", { device_id: "dev-1", licence_key: "L-1" });
    expect(res.status).toBe(200);
    const tenant = await db
      .prepare("SELECT id, plan_tier FROM tenants WHERE owner_email = ?")
      .bind("ghost@example.com")
      .first<{ id: string; plan_tier: string }>();
    expect(tenant?.id).toMatch(/^lic-[0-9a-f]{16}$/);
    expect(tenant?.plan_tier).toBe("free");
    // Init alone does not register the device.
    expect(await getDevice(db, "dev-1")).toBeNull();
  });

  it("supplied bogus tenant_id -> 404 tenant_not_found at INIT", async () => {
    const db = new FakeD1();
    await seedLicence(db, "L-1", "active", null);
    await seedTenant(db);
    const res = await callHub(db, "POST", "/api/pairing/init", {
      device_id: "dev-1",
      tenant_id: "lic-nonexistent",
      licence_key: "L-1",
    });
    expect(res.status).toBe(404);
    expect(res.body.error).toBe("tenant_not_found");
  });

  it("revoked licence -> 403 licence_revoked (auto route too)", async () => {
    const db = new FakeD1();
    await seedLicence(db, "L-1", "revoked");
    const key = await genDeviceKey();
    const res = await callHub(db, "POST", "/api/pairing/auto", {
      device_id: "dev-1",
      licence_key: "L-1",
      public_key: key.publicKeyB64,
    });
    expect(res.status).toBe(403);
    expect(res.body.error).toBe("licence_revoked");
  });

  it("auto with licence bound to another device -> 409 device_mismatch", async () => {
    const db = new FakeD1();
    await seedLicence(db, "L-1", "active", "dev-other");
    const key = await genDeviceKey();
    const res = await callHub(db, "POST", "/api/pairing/auto", {
      device_id: "dev-1",
      licence_key: "L-1",
      public_key: key.publicKeyB64,
    });
    expect(res.status).toBe(409);
    expect(res.body.error).toBe("device_mismatch");
  });
});

describe("pairing register (HUB-2/HUB-7)", () => {
  it("expired token -> 403 token_expired; unknown token -> 403 token_invalid", async () => {
    const db = new FakeD1();
    await db
      .prepare("INSERT INTO pairing_tokens (token, device_id, tenant_id, expires_at) VALUES (?, ?, ?, ?)")
      .bind("tok-old", "dev-1", "tenant-1", Date.now() - 1000)
      .run();
    const expired = await callHub(db, "POST", "/api/pairing/register", {
      token: "tok-old",
      device_id: "dev-1",
      public_key: "key-v1",
    });
    expect(expired.status).toBe(403);
    expect(expired.body.error).toBe("token_expired");
    const unknown = await callHub(db, "POST", "/api/pairing/register", {
      token: "tok-nope",
      device_id: "dev-1",
      public_key: "key-v1",
    });
    expect(unknown.status).toBe(403);
    expect(unknown.body.error).toBe("token_invalid");
  });

  it("re-pair of a disabled device -> 200 and the device is enabled again (HUB-2) + device_reenabled trace", async () => {
    const db = new FakeD1();
    await seedLicence(db, "L-1", "active", "dev-1");
    const tenant = await seedTenant(db);
    await seedDevice(db, "dev-1", tenant, "key-v1", 0);
    const init = await callHub(db, "POST", "/api/pairing/init", { device_id: "dev-1", licence_key: "L-1" });
    expect(init.status).toBe(200);
    const reg = await callHub(db, "POST", "/api/pairing/register", {
      token: String(init.body.token),
      device_id: "dev-1",
      public_key: "key-v2",
    });
    expect(reg.status).toBe(200);
    const device = await getDevice(db, "dev-1");
    expect(device?.enabled).toBe(1);
    expect(device?.public_key).toBe("key-v2");
    expect(device?.tenant_id).toBe(tenant);
    const trace = await db
      .prepare("SELECT kind FROM traces WHERE device_id = ? AND kind = ?")
      .bind("dev-1", "device_reenabled")
      .first<{ kind: string }>();
    expect(trace?.kind).toBe("device_reenabled");
  });
});

describe("pairing unpair (HUB-1)", () => {
  it("signed unpair -> 200, device disabled + licence unbound", async () => {
    const db = new FakeD1();
    await seedLicence(db, "L-1", "active", "dev-1");
    const key = await genDeviceKey();
    const tenant = await seedTenant(db);
    await seedDevice(db, "dev-1", tenant, key.publicKeyB64, 1);
    const body = { device_id: "dev-1" };
    const headers = await signedUnpairHeaders(key, "dev-1", body);
    const res = await callHub(db, "POST", "/api/pairing/unpair", body, headers);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ ok: true, unpaired: true, device_disabled: true, licence_unbound: true });
    expect((await getDevice(db, "dev-1"))?.enabled).toBe(0);
    const lic = await db.prepare("SELECT device_id FROM licences WHERE key = ?").bind("L-1").first<{ device_id: string | null }>();
    expect(lic?.device_id).toBeNull();
  });

  it("unsigned unpair -> 401; unknown device -> 403 device_not_paired", async () => {
    const db = new FakeD1();
    const unsigned = await callHub(db, "POST", "/api/pairing/unpair", { device_id: "dev-1" });
    expect(unsigned.status).toBe(401);
    const key = await genDeviceKey();
    const body = { device_id: "dev-ghost" };
    const headers = await signedUnpairHeaders(key, "dev-ghost", body);
    const ghost = await callHub(db, "POST", "/api/pairing/unpair", body, headers);
    expect(ghost.status).toBe(403);
    expect(ghost.body.error).toBe("device_not_paired");
  });

  it("after unpair the same licence pairs a NEW phone (slot freed)", async () => {
    const db = new FakeD1();
    await seedLicence(db, "L-1", "active", "dev-1");
    const key1 = await genDeviceKey();
    const tenant = await seedTenant(db);
    await seedDevice(db, "dev-1", tenant, key1.publicKeyB64, 1);
    const body = { device_id: "dev-1" };
    const headers = await signedUnpairHeaders(key1, "dev-1", body);
    const unpair = await callHub(db, "POST", "/api/pairing/unpair", body, headers);
    expect(unpair.status).toBe(200);
    const init = await callHub(db, "POST", "/api/pairing/init", { device_id: "dev-2", licence_key: "L-1" });
    expect(init.status).toBe(200);
    const key2 = await genDeviceKey();
    const reg = await callHub(db, "POST", "/api/pairing/register", {
      token: String(init.body.token),
      device_id: "dev-2",
      public_key: key2.publicKeyB64,
    });
    expect(reg.status).toBe(200);
    expect((await getDevice(db, "dev-2"))?.enabled).toBe(1);
  });
});
