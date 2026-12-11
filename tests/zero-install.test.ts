/**
 * Zero-install skills (hub v53) — server end-to-end.
 *
 * A brand-new email gets a licence (the licence worker's generate step
 * inserts exactly this `licences` row), pairs with pairing/auto, and
 * reaches the catalog with zero manual steps: the tenant is
 * auto-provisioned free, the catalog lists 28, install-all installs
 * all 28 in one request, and a re-run is idempotent. Upgrade to Pro
 * exposes + installs all 65 the same way. Also: device-signed
 * install-all, exclude_ids, auth failures, non-email licence owners
 * fail closed, and the backfill helper is idempotent.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { FakeD1 } from "./fake-d1";
import { genDeviceKey, type DeviceKey } from "./helpers";
import { handleRequest, type Env } from "../src/hub";
import { canonicalString } from "../src/crypto";
import { resetRateLimitFallback } from "../src/ratelimit";
import { seedCatalogSkills } from "../src/skills-catalog";
import { backfillTenantsForLicences, ensureTenantForLicence } from "../src/pairing";

const INTERNAL = { "x-internal-secret": "test-internal" };

beforeEach(() => {
  resetRateLimitFallback();
  vi.unstubAllGlobals();
});

function fakeEnv(db: FakeD1): Env {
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
  } as Env;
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
      body: method === "GET" ? undefined : JSON.stringify(body),
    }),
    fakeEnv(db),
  );
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

async function signedHeaders(key: DeviceKey, deviceId: string, payloadRaw: string) {
  const nonce = "aabbccddeeff00112233445566778899";
  const ts = Date.now();
  const sig = await key.sign(canonicalString(deviceId, nonce, ts, payloadRaw));
  return { "x-device-id": deviceId, "x-nonce": nonce, "x-ts": String(ts), "x-signature": sig };
}

/** The licence worker's generate step: one active licences row. */
async function generateLicence(db: FakeD1, key: string, email: string): Promise<void> {
  await db
    .prepare("INSERT INTO licences (key, user_id, device_id, status, created_at) VALUES (?, ?, ?, ?, ?)")
    .bind(key, email, null, "active", Date.now())
    .run();
}

describe("zero-install: new email -> licence -> pairing/auto -> catalog -> install-all", () => {
  it("free user is auto-provisioned and gets all 28 skills with zero manual steps", async () => {
    const db = new FakeD1();
    await seedCatalogSkills(db);
    await generateLicence(db, "L-NEW", "newuser@example.com");
    const key = await genDeviceKey();

    const paired = await callHub(db, "POST", "/api/pairing/auto", {
      device_id: "dev-new",
      licence_key: "L-NEW",
      public_key: key.publicKeyB64,
    });
    expect(paired.status).toBe(200);
    const tenantId = String(paired.body.tenant_id);
    expect(tenantId).toMatch(/^lic-[0-9a-f]{16}$/);
    const tenant = await db
      .prepare("SELECT owner_email, plan_tier FROM tenants WHERE id = ?")
      .bind(tenantId)
      .first<{ owner_email: string; plan_tier: string }>();
    expect(tenant).toEqual({ owner_email: "newuser@example.com", plan_tier: "free" });

    // Device-signed catalog list: 28 free skills, none installed yet.
    const listHeaders = await signedHeaders(key, "dev-new", `catalog:${tenantId}`);
    const list = await callHub(db, "GET", `/api/skills/catalog?tenant_id=${tenantId}`, {}, listHeaders);
    expect(list.status).toBe(200);
    expect(list.body.plan_tier).toBe("free");
    expect(list.body.count).toBe(28);

    // Device-signed install-all: all 28 in one request.
    const bulkHeaders = await signedHeaders(key, "dev-new", `catalog-install-all:${tenantId}`);
    const bulk = await callHub(
      db,
      "POST",
      "/api/skills/catalog/install-all",
      { tenant_id: tenantId },
      bulkHeaders,
    );
    expect(bulk.status).toBe(200);
    expect(bulk.body.count).toBe(28);
    expect(bulk.body.newly_installed_ids).toHaveLength(28);
    expect(bulk.body.skipped_ids).toEqual([]);

    // Idempotent re-run: same set, nothing newly installed.
    const again = await callHub(
      db,
      "POST",
      "/api/skills/catalog/install-all",
      { tenant_id: tenantId },
      await signedHeaders(key, "dev-new", `catalog-install-all:${tenantId}`),
    );
    expect(again.status).toBe(200);
    expect(again.body.count).toBe(28);
    expect(again.body.newly_installed_ids).toEqual([]);
    expect(again.body.installed_ids).toEqual(bulk.body.installed_ids);

    // Upgrade to Pro: next install-all exposes + installs all 65.
    await db.prepare("UPDATE tenants SET plan_tier = ? WHERE id = ?").bind("pro", tenantId).run();
    const pro = await callHub(
      db,
      "POST",
      "/api/skills/catalog/install-all",
      { tenant_id: tenantId },
      await signedHeaders(key, "dev-new", `catalog-install-all:${tenantId}`),
    );
    expect(pro.status).toBe(200);
    expect(pro.body.plan_tier).toBe("pro");
    expect(pro.body.count).toBe(65);
    expect(pro.body.newly_installed_ids).toHaveLength(37);
  });

  it("install-all honours exclude_ids and rejects bad auth / tenant mismatch", async () => {
    const db = new FakeD1();
    await seedCatalogSkills(db);
    await generateLicence(db, "L-EX", "exclude@example.com");
    const key = await genDeviceKey();
    const paired = await callHub(db, "POST", "/api/pairing/auto", {
      device_id: "dev-ex",
      licence_key: "L-EX",
      public_key: key.publicKeyB64,
    });
    const tenantId = String(paired.body.tenant_id);

    const partial = await callHub(
      db,
      "POST",
      "/api/skills/catalog/install-all",
      { tenant_id: tenantId, exclude_ids: ["cat-scheduling", "cat-tutor"] },
      INTERNAL,
    );
    expect(partial.status).toBe(200);
    expect(partial.body.count).toBe(26);
    expect(partial.body.installed_ids).not.toContain("cat-scheduling");

    const noAuth = await callHub(db, "POST", "/api/skills/catalog/install-all", { tenant_id: tenantId });
    expect(noAuth.status).toBe(401);

    const missing = await callHub(db, "POST", "/api/skills/catalog/install-all", {}, INTERNAL);
    expect(missing.status).toBe(400);

    const unknown = await callHub(
      db,
      "POST",
      "/api/skills/catalog/install-all",
      { tenant_id: "lic-nope" },
      INTERNAL,
    );
    expect(unknown.status).toBe(404);
    expect(unknown.body.error).toBe("tenant_not_found");

    // Device-signed for a different tenant than the device's own -> 403.
    const mismatch = await callHub(
      db,
      "POST",
      "/api/skills/catalog/install-all",
      { tenant_id: "t-other" },
      await signedHeaders(key, "dev-ex", "catalog-install-all:t-other"),
    );
    expect(mismatch.status).toBe(403);
  });

  it("non-email licence owner fails closed (no tenant invented)", async () => {
    const db = new FakeD1();
    await generateLicence(db, "L-BAD", "not-an-email");
    expect(await ensureTenantForLicence(db, "L-BAD")).toBeNull();
    const key = await genDeviceKey();
    const paired = await callHub(db, "POST", "/api/pairing/auto", {
      device_id: "dev-bad",
      licence_key: "L-BAD",
      public_key: key.publicKeyB64,
    });
    expect(paired.status).toBe(404);
    expect(paired.body.error).toBe("tenant_not_found");
  });

  it("backfill creates tenants for licences lacking one, idempotent on re-run", async () => {
    const db = new FakeD1();
    await generateLicence(db, "L-A", "a@example.com");
    await generateLicence(db, "L-B", "b@example.com");
    await generateLicence(db, "L-A2", "a@example.com"); // duplicate owner
    await db
      .prepare("INSERT INTO licences (key, user_id, device_id, status, created_at) VALUES (?, ?, ?, ?, ?)")
      .bind("L-REV", "revoked@example.com", null, "revoked", Date.now())
      .run();

    const first = await backfillTenantsForLicences(db);
    expect(first).toEqual({ scanned: 3, created: 2 });
    const second = await backfillTenantsForLicences(db);
    expect(second).toEqual({ scanned: 3, created: 0 });

    const tenants = await db
      .prepare("SELECT owner_email, plan_tier FROM tenants WHERE plan_tier = ?")
      .bind("free")
      .all<{ owner_email: string; plan_tier: string }>();
    expect((tenants.results ?? []).map((t) => t.owner_email).sort()).toEqual([
      "a@example.com",
      "b@example.com",
    ]);
  });
});
