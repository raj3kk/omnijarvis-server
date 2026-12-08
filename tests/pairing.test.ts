import { describe, expect, it } from "vitest";
import { FakeD1 } from "./fake-d1";
import {
  consumePairingToken,
  deriveSixDigit,
  issuePairingToken,
  registerDevice,
  resolveTenantIdForLicence,
  unpairDevice,
} from "../src/pairing";
import { getDevice } from "../src/db";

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

describe("pairing", () => {
  it("deriveSixDigit: deterministic, 6 digits", async () => {
    const code = await deriveSixDigit("deadbeef");
    expect(code).toMatch(/^\d{6}$/);
    expect(await deriveSixDigit("deadbeef")).toBe(code);
    expect(await deriveSixDigit("deadbee0")).not.toBe(code);
  });

  it("issue -> consume once (second consume missing)", async () => {
    const db = new FakeD1();
    const issued = await issuePairingToken(db, "dev-1", "tenant-1");
    expect(issued.code).toMatch(/^\d{6}$/);
    expect(issued.code).toBe(await deriveSixDigit(issued.token));
    const row = await consumePairingToken(db, issued.token);
    expect(row.ok).toBe(true);
    if (row.ok) expect(row.row.device_id).toBe("dev-1");
    expect(await consumePairingToken(db, issued.token)).toEqual({ ok: false, reason: "missing" });
  });

  it("expired token -> { ok:false, reason:'expired' } (HUB-7, distinct from missing)", async () => {
    const db = new FakeD1();
    await db
      .prepare("INSERT INTO pairing_tokens (token, device_id, tenant_id, expires_at) VALUES (?, ?, ?, ?)")
      .bind("tok-old", "dev-1", "tenant-1", Date.now() - 1000)
      .run();
    expect(await consumePairingToken(db, "tok-old")).toEqual({ ok: false, reason: "expired" });
  });

  it("unknown token -> { ok:false, reason:'missing' }", async () => {
    const db = new FakeD1();
    expect(await consumePairingToken(db, "nope")).toEqual({ ok: false, reason: "missing" });
  });

  it("resolveTenantIdForLicence: licence owner -> real tenant; no tenant -> null; unknown licence -> null", async () => {
    const db = new FakeD1();
    await seedTenant(db, "tenant-real", "owner@example.com", "pro");
    await seedLicence(db, "L-1", "owner@example.com");
    await seedLicence(db, "L-2", "ghost@example.com");
    expect(await resolveTenantIdForLicence(db, "L-1")).toBe("tenant-real");
    expect(await resolveTenantIdForLicence(db, "L-2")).toBeNull();
    expect(await resolveTenantIdForLicence(db, "L-NOPE")).toBeNull();
  });

  it("registerDevice guard: bogus tenant -> tenant_not_found, no row inserted", async () => {
    const db = new FakeD1();
    expect(await registerDevice(db, "dev-1", "lic-nonexistent", "key-v1")).toEqual({
      ok: false,
      reason: "tenant_not_found",
    });
    expect(await getDevice(db, "dev-1")).toBeNull();
  });

  it("registerDevice: upsert updates public key, single row", async () => {
    const db = new FakeD1();
    await seedTenant(db, "tenant-1", "owner@example.com");
    expect(await registerDevice(db, "dev-1", "tenant-1", "key-v1")).toEqual({ ok: true });
    expect(await registerDevice(db, "dev-1", "tenant-1", "key-v2")).toEqual({ ok: true });
    const device = await getDevice(db, "dev-1");
    expect(device?.public_key).toBe("key-v2");
    expect(device?.tenant_id).toBe("tenant-1");
    const all = await db.prepare("SELECT * FROM devices").bind().all();
    expect(all.results.length).toBe(1);
  });

  it("registerDevice: re-pair updates tenant_id (heals a stale binding)", async () => {
    const db = new FakeD1();
    await seedTenant(db, "tenant-old", "old@example.com");
    await seedTenant(db, "tenant-new", "new@example.com");
    expect(await registerDevice(db, "dev-1", "tenant-old", "key-v1")).toEqual({ ok: true });
    expect((await getDevice(db, "dev-1"))?.tenant_id).toBe("tenant-old");
    expect(await registerDevice(db, "dev-1", "tenant-new", "key-v2")).toEqual({ ok: true });
    expect((await getDevice(db, "dev-1"))?.tenant_id).toBe("tenant-new");
  });

  it("registerDevice: re-pair re-enables a disabled device (HUB-2)", async () => {
    const db = new FakeD1();
    await seedTenant(db, "tenant-1", "owner@example.com");
    expect(await registerDevice(db, "dev-1", "tenant-1", "key-v1")).toEqual({ ok: true });
    await db.prepare("UPDATE devices SET enabled = ? WHERE device_id = ?").bind(0, "dev-1").run();
    expect((await getDevice(db, "dev-1"))?.enabled).toBe(0);
    await registerDevice(db, "dev-1", "tenant-1", "key-v2");
    const device = await getDevice(db, "dev-1");
    expect(device?.public_key).toBe("key-v2");
    expect(device?.enabled).toBe(1);
    const all = await db.prepare("SELECT * FROM devices").bind().all();
    expect(all.results.length).toBe(1);
  });

  it("unpairDevice: disables the device row and clears the licence binding (HUB-1)", async () => {
    const db = new FakeD1();
    await db
      .prepare("INSERT INTO licences (key, user_id, device_id, status, created_at) VALUES (?, ?, ?, ?, ?)")
      .bind("L-1", "owner@example.com", "dev-1", "active", Date.now())
      .run();
    await seedTenant(db, "tenant-1", "owner@example.com");
    expect(await registerDevice(db, "dev-1", "tenant-1", "key-v1")).toEqual({ ok: true });
    const freed = await unpairDevice(db, "dev-1");
    expect(freed).toEqual({ deviceDisabled: true, licenceUnbound: true });
    expect((await getDevice(db, "dev-1"))?.enabled).toBe(0);
    const lic = await db.prepare("SELECT device_id FROM licences WHERE key = ?").bind("L-1").first<{ device_id: string | null }>();
    expect(lic?.device_id).toBeNull();
    // Second unpair: nothing left to free.
    expect(await unpairDevice(db, "dev-1")).toEqual({ deviceDisabled: false, licenceUnbound: false });
  });
});
