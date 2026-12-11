/**
 * Hub v36 (1.36.1) — HUB-4 / HUB-5 / HUB-10 / HUB-13 / HUB-14 + G14
 * regression tests.
 *
 * HUB-4 Free skill cap leak in /api/skills/sync · HUB-5 catalog
 * uninstall route · HUB-10 licence-web login auto-verifies a
 * never-verified email · HUB-13 admin 401s carry a detail naming the
 * required auth · HUB-14 rate-limit 429s carry a human-readable detail
 * + the limiter name · G14 GET /api/jobs/:id/status (lightweight,
 * tenant-scoped job status for the phone's parked-plan resume offer).
 * HUB-12 is NOT here: the hub side was already complete (stale_timestamp
 * in authorizeDocsRequest); the missing piece is app-side.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { FakeD1 } from "./fake-d1";
import { genDeviceKey, type DeviceKey } from "./helpers";
import { handleRequest, type Env } from "../src/hub";
import { canonicalString } from "../src/crypto";
import { resetRateLimitFallback } from "../src/ratelimit";
import {
  STARTER_SKILLS,
  countInstalledCatalogSkills,
  insertCatalogSkill,
  installAllCatalogSkills,
  installCatalogSkill,
  seedCatalogSkills,
  uninstallCatalogSkill,
} from "../src/skills-catalog";

const FIXED_NOW = Date.UTC(2026, 11, 22, 1, 0, 0);
const INTERNAL = { "x-internal-secret": "test-internal" };
const ADMIN = { "x-admin-token": "test-admin" };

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
    LLM_ADMIN_TOKEN: "test-admin",
    RESEND_API_KEY: "re_test",
    LICENCE_WORKER_URL: "https://licence-worker.test",
    LICENCE_ADMIN_TOKEN: "lic-admin-test",
    ...overrides,
  };
}

async function seedTenant(db: FakeD1, opts: { id: string; plan?: string }): Promise<void> {
  await db
    .prepare(
      "INSERT INTO tenants (id, owner_email, plan_tier, billing_mode, gemini_key_enc, pii_consent, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(opts.id, `${opts.id}@example.com`, opts.plan ?? "pro", "byok", null, 0, FIXED_NOW)
    .run();
}

async function seedDevice(db: FakeD1, deviceId: string, tenantId: string, publicKeyB64: string): Promise<void> {
  await db
    .prepare("INSERT INTO devices (device_id, tenant_id, public_key, paired_at, last_seen, enabled) VALUES (?, ?, ?, ?, ?, ?)")
    .bind(deviceId, tenantId, publicKeyB64, FIXED_NOW, FIXED_NOW, 1)
    .run();
}

async function signedHeaders(key: DeviceKey, deviceId: string, payloadRaw: string) {
  const nonce = "aabbccddeeff00112233445566778899";
  const ts = Date.now();
  const sig = await key.sign(canonicalString(deviceId, nonce, ts, payloadRaw));
  return { "x-device-id": deviceId, "x-nonce": nonce, "x-ts": String(ts), "x-signature": sig };
}

function validManifest(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    name: "test-skill",
    version: "1.0.0",
    trigger: "on test",
    steps: [{ action: "reply", text: "hi" }],
    ...overrides,
  };
}

async function seedApprovedSkill(db: FakeD1, id: string, createdAt: number): Promise<void> {
  await db
    .prepare("INSERT INTO global_skills (id, manifest, status, submitted_by, created_at) VALUES (?, ?, ?, ?, ?)")
    .bind(id, JSON.stringify(validManifest({ name: id })), "approved", "t-1", createdAt)
    .run();
}

async function callHub(
  db: FakeD1,
  method: string,
  path: string,
  body: unknown = null,
  headers: Record<string, string> = {},
): Promise<{ status: number; body: Record<string, unknown>; headers: Headers; text: string }> {
  const res = await handleRequest(
    new Request(`https://hub${path}`, {
      method,
      headers: { "Content-Type": "application/json", ...headers },
      body: body === null ? undefined : JSON.stringify(body),
    }),
    fakeEnv(db),
  );
  const text = await res.text();
  let parsed: Record<string, unknown> = {};
  try {
    parsed = JSON.parse(text) as Record<string, unknown>;
  } catch {
    parsed = {};
  }
  return { status: res.status, body: parsed, headers: res.headers, text };
}

describe("HUB-4: /api/skills/sync Free cap follows the library, not the watermark", () => {
  it("Free since=0 -> only the first skill; Free since past skill #1 -> NOTHING (not skill #2); Pro -> all", async () => {
    const db = new FakeD1();
    await seedTenant(db, { id: "t-free", plan: "free" });
    await seedTenant(db, { id: "t-pro", plan: "pro" });
    await seedApprovedSkill(db, "skl-a", 1000);
    await seedApprovedSkill(db, "skl-b", 3000);

    const freeAll = await callHub(db, "GET", "/api/skills/sync?tenant_id=t-free&since=0", null, INTERNAL);
    expect(freeAll.status).toBe(200);
    expect(freeAll.body.count).toBe(1);
    expect((freeAll.body.skills as Array<Record<string, unknown>>)[0].id).toBe("skl-a");

    // The leak: a bare slice(0, 1) on the since-filtered list would
    // hand this Free device skl-b. The fix filters to the library's
    // first skill id, so the watermark-past-#1 sync is empty.
    const freeAfter = await callHub(db, "GET", "/api/skills/sync?tenant_id=t-free&since=2000", null, INTERNAL);
    expect(freeAfter.status).toBe(200);
    expect(freeAfter.body.count).toBe(0);
    expect(freeAfter.body.skills).toEqual([]);

    const proAfter = await callHub(db, "GET", "/api/skills/sync?tenant_id=t-pro&since=2000", null, INTERNAL);
    expect(proAfter.status).toBe(200);
    expect(proAfter.body.count).toBe(1);
    expect((proAfter.body.skills as Array<Record<string, unknown>>)[0].id).toBe("skl-b");
  });

  it("the cap applies to the device-signed path too", async () => {
    const db = new FakeD1();
    await seedTenant(db, { id: "t-free", plan: "free" });
    await seedApprovedSkill(db, "skl-a", 1000);
    await seedApprovedSkill(db, "skl-b", 3000);
    const key = await genDeviceKey();
    await seedDevice(db, "dev-1", "t-free", key.publicKeyB64);
    const headers = await signedHeaders(key, "dev-1", "sync:t-free:2000");
    const res = await callHub(db, "GET", "/api/skills/sync?tenant_id=t-free&since=2000", null, headers);
    expect(res.status).toBe(200);
    expect(res.body.count).toBe(0);
  });
});

describe("HUB-5: catalog uninstall (S5)", () => {
  it("uninstall frees a slot at the Free cap of 32: 33rd refused, then allowed after uninstall", async () => {
    const db = new FakeD1();
    await seedCatalogSkills(db);
    // A 33rd free skill (admin-created shape) is what hits the cap now
    // that all 32 seeded free skills auto-install.
    const extra = STARTER_SKILLS[0];
    await insertCatalogSkill(db, {
      id: "cat-extra-free",
      name: "extra-free",
      description: "extra free skill",
      manifest: JSON.stringify({ ...(extra.manifest as Record<string, unknown>), name: "extra-free" }),
      category: extra.category,
      tier: "free",
      created_at: FIXED_NOW,
      source: "admin",
    });
    const bulk = await installAllCatalogSkills(db, { tenantId: "t-free", planTier: "free", nowMs: FIXED_NOW });
    expect(bulk.count).toBe(32);
    expect(bulk.skipped_ids).toEqual(["cat-extra-free"]);
    const capped = await installCatalogSkill(db, {
      tenantId: "t-free",
      planTier: "free",
      skillId: "cat-extra-free",
      nowMs: FIXED_NOW,
    });
    expect(capped).toEqual({
      ok: false,
      error: "skills_install_cap",
      plan_tier: "free",
      installed: 32,
      cap: 32,
    });
    const undone = await uninstallCatalogSkill(db, { tenantId: "t-free", skillId: "cat-email-management" });
    expect(undone).toEqual({ ok: true, removed: true, deduped: false });
    expect(await countInstalledCatalogSkills(db, "t-free")).toBe(31);
    const retry = await installCatalogSkill(db, {
      tenantId: "t-free",
      planTier: "free",
      skillId: "cat-extra-free",
      nowMs: FIXED_NOW,
    });
    expect(retry.ok).toBe(true);
    expect(await countInstalledCatalogSkills(db, "t-free")).toBe(32);
  });

  it("uninstall is idempotent when not installed; unknown skill -> skill_not_found", async () => {
    const db = new FakeD1();
    await seedCatalogSkills(db);
    expect(await uninstallCatalogSkill(db, { tenantId: "t-free", skillId: "cat-email-management" })).toEqual({
      ok: true,
      removed: false,
      deduped: true,
    });
    expect(await uninstallCatalogSkill(db, { tenantId: "t-free", skillId: "cat-nope" })).toEqual({
      ok: false,
      error: "skill_not_found",
    });
  });

  it("POST /api/skills/catalog/uninstall — internal-secret + device-signed; auth + 404 + 400", async () => {
    const db = new FakeD1();
    await seedTenant(db, { id: "t-pro", plan: "pro" });
    await seedCatalogSkills(db);
    const installed = await callHub(
      db,
      "POST",
      "/api/skills/catalog/install",
      { tenant_id: "t-pro", skill_id: "cat-email-management" },
      INTERNAL,
    );
    expect(installed.status).toBe(200);

    const noAuth = await callHub(db, "POST", "/api/skills/catalog/uninstall", {
      tenant_id: "t-pro",
      skill_id: "cat-email-management",
    });
    expect(noAuth.status).toBe(401);

    const key = await genDeviceKey();
    await seedDevice(db, "dev-1", "t-pro", key.publicKeyB64);
    const headers = await signedHeaders(key, "dev-1", "catalog-uninstall:t-pro:cat-email-management");
    const signed = await callHub(
      db,
      "POST",
      "/api/skills/catalog/uninstall",
      { tenant_id: "t-pro", skill_id: "cat-email-management" },
      headers,
    );
    expect(signed.status).toBe(200);
    expect(signed.body).toMatchObject({ ok: true, skill_id: "cat-email-management", removed: true, deduped: false });

    const again = await callHub(
      db,
      "POST",
      "/api/skills/catalog/uninstall",
      { tenant_id: "t-pro", skill_id: "cat-email-management" },
      INTERNAL,
    );
    expect(again.status).toBe(200);
    expect(again.body).toMatchObject({ ok: true, removed: false, deduped: true });

    const unknown = await callHub(
      db,
      "POST",
      "/api/skills/catalog/uninstall",
      { tenant_id: "t-pro", skill_id: "cat-nope" },
      INTERNAL,
    );
    expect(unknown.status).toBe(404);
    expect(unknown.body.error).toBe("skill_not_found");

    const missing = await callHub(db, "POST", "/api/skills/catalog/uninstall", { tenant_id: "t-pro" }, INTERNAL);
    expect(missing.status).toBe(400);
  });
});

describe("HUB-10: licence-web login auto-verifies a never-verified email", () => {
  function stubResend(): { lastHtml: () => string | null } {
    let lastHtml: string | null = null;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        if (String(url).includes("api.resend.com")) {
          const body = JSON.parse(String(init?.body ?? "{}")) as { html?: string };
          lastHtml = body.html ?? null;
          return new Response(JSON.stringify({ id: "re_test123" }), { status: 200 });
        }
        return new Response(JSON.stringify({ error: "unexpected_fetch", url }), { status: 500 });
      }),
    );
    return { lastHtml: () => lastHtml };
  }

  it("signup (unverified) -> login code -> verify purpose=login returns 200 + session, user verified", async () => {
    const db = new FakeD1();
    const resend = stubResend();
    const email = "hub10@example.com";
    const signup = await callHub(db, "POST", "/api/licence-web/signup", { email });
    expect(signup.status).toBe(200);
    const login = await callHub(db, "POST", "/api/licence-web/login", { email });
    expect(login.status).toBe(200);
    const html = resend.lastHtml();
    expect(html).toBeTruthy();
    const m = html!.match(/\b(\d{6})\b/);
    expect(m).toBeTruthy();
    const verify = await callHub(db, "POST", "/api/licence-web/verify", {
      email,
      code: m![1],
      purpose: "login",
    });
    // Before the fix this was 403 email_not_verified even though the
    // correct login code had just proved ownership of the inbox.
    expect(verify.status).toBe(200);
    expect(verify.body).toMatchObject({ ok: true, email });
    expect(verify.headers.get("set-cookie") ?? "").toContain("lic_session=");
    const row = await db
      .prepare("SELECT email_verified FROM licence_web_users WHERE email = ?")
      .bind(email)
      .first<{ email_verified: number }>();
    expect(row?.email_verified).toBe(1);
    const cookie = `lic_session=${(verify.headers.get("set-cookie") ?? "").split(";")[0].split("=")[1]}`;
    const me = await callHub(db, "GET", "/api/licence-web/me", null, { cookie });
    expect(me.status).toBe(200);
    expect(me.body.email).toBe(email);
  });
});

describe("HUB-13: admin 401s carry a detail naming the required auth", () => {
  it("x-admin-token routes name the token; session routes name the session; internal routes name the secret", async () => {
    const db = new FakeD1();
    await seedTenant(db, { id: "t-1" });

    const probe = await callHub(db, "POST", "/api/admin/ratelimit-probe", { route: "skills", identifier: "t-1" });
    expect(probe.status).toBe(401);
    expect(probe.body.error).toBe("unauthorized");
    expect(probe.body.detail).toBe("Requires x-admin-token (admin token)");

    // Hub v43: panel APIs no longer 401 with a detail naming the admin
    // session — a caller without the owner session gets a bare 404
    // {"error":"not_found"}, the same shape as an unknown route, so
    // nothing about the admin console leaks.
    const overview = await callHub(db, "GET", "/api/admin/overview");
    expect(overview.status).toBe(404);
    expect(overview.body.error).toBe("not_found");
    expect(overview.body.detail).toBeUndefined();

    const keys = await callHub(db, "GET", "/api/admin/keys");
    expect(keys.status).toBe(404);
    expect(keys.body.error).toBe("not_found");

    const keysGemini = await callHub(db, "POST", "/api/admin/keys/gemini", { gemini_key: "x" });
    expect(keysGemini.status).toBe(404);
    expect(keysGemini.body.error).toBe("not_found");

    const fcm = await callHub(db, "POST", "/api/fcm/send", { tenant_id: "t-1", title: "x", body: "y" });
    expect(fcm.status).toBe(401);
    expect(fcm.body.error).toBe("unauthorized");
    expect(fcm.body.detail).toBe("Requires x-internal-secret");

    const tick = await callHub(db, "POST", "/api/cron/tick", {}, { "x-cron-secret": "wrong" });
    expect(tick.status).toBe(401);
    expect(tick.body.detail).toBe("Requires x-cron-secret");

    const me = await callHub(db, "GET", "/api/licence-web/me");
    expect(me.status).toBe(401);
    expect(me.body.detail).toBe("Requires a licence-web session — sign in on /licence/login");
  });

  it("a correct admin token still passes (detail does not change the happy path)", async () => {
    const db = new FakeD1();
    await seedTenant(db, { id: "t-1" });
    const probe = await callHub(
      db,
      "POST",
      "/api/admin/ratelimit-probe",
      { route: "skills", identifier: "t-1" },
      ADMIN,
    );
    expect(probe.status).toBe(200);
  });
});

describe("HUB-14: rate-limit 429s carry a human-readable detail + the limiter name", () => {
  it("31st /api/skills/library call in a minute -> 429 rate_limited with detail + limit=skills + Retry-After", async () => {
    const db = new FakeD1();
    await seedTenant(db, { id: "t-rl", plan: "pro" });
    let last: { status: number; body: Record<string, unknown>; headers: Headers } | null = null;
    for (let i = 0; i < 31; i++) {
      last = await callHub(db, "GET", "/api/skills/library?tenant_id=t-rl", null, INTERNAL);
      if (i < 30) expect(last.status).toBe(200);
    }
    expect(last!.status).toBe(429);
    expect(last!.body.error).toBe("rate_limited");
    expect(last!.body.detail).toBe("Too many requests — please wait 60 seconds and try again.");
    expect(last!.body.limit).toBe("skills");
    expect(last!.headers.get("Retry-After")).toBe("60");
  });
});

describe("G14: GET /api/jobs/:id/status — lightweight, tenant-scoped job status", () => {
  async function createJob(db: FakeD1): Promise<string> {
    const created = await callHub(
      db,
      "POST",
      "/api/escalate",
      { tenant_id: "t-1", goal: "Fix the crash", repo: "raj3kk/omnijarvis-server" },
      INTERNAL,
    );
    expect(created.status).toBe(200);
    return String(created.body.job_id);
  }

  it("admin token reads status fields only (no ask/plan/transcript); unknown -> 404; no auth -> 401", async () => {
    const db = new FakeD1();
    await seedTenant(db, { id: "t-1" });
    const jobId = await createJob(db);
    const ok = await callHub(db, "GET", `/api/jobs/${jobId}/status`, null, ADMIN);
    expect(ok.status).toBe(200);
    expect(ok.body.id).toBe(jobId);
    expect(ok.body.status).toBe("received");
    for (const field of ["error", "error_code", "pr_url", "pr_number", "ci_status", "updated_at"]) {
      expect(ok.body).toHaveProperty(field);
    }
    for (const field of ["ask", "plan", "transcript", "tenant_id", "repo"]) {
      expect(ok.body).not.toHaveProperty(field);
    }
    const missing = await callHub(db, "GET", "/api/jobs/nope/status", null, ADMIN);
    expect(missing.status).toBe(404);
    expect(missing.body.error).toBe("job_not_found");
    const noAuth = await callHub(db, "GET", `/api/jobs/${jobId}/status`);
    expect(noAuth.status).toBe(401);
  });

  it("device-signed with job-status:<tenant>:<job> works; another tenant's job -> 404; mismatched payload tenant -> 403", async () => {
    const db = new FakeD1();
    await seedTenant(db, { id: "t-1" });
    await seedTenant(db, { id: "t-2" });
    const jobId = await createJob(db);
    const key1 = await genDeviceKey();
    await seedDevice(db, "dev-1", "t-1", key1.publicKeyB64);
    const key2 = await genDeviceKey();
    await seedDevice(db, "dev-2", "t-2", key2.publicKeyB64);

    const own = await callHub(
      db,
      "GET",
      `/api/jobs/${jobId}/status?tenant_id=t-1`,
      null,
      await signedHeaders(key1, "dev-1", `job-status:t-1:${jobId}`),
    );
    expect(own.status).toBe(200);
    expect(own.body.id).toBe(jobId);

    const other = await callHub(
      db,
      "GET",
      `/api/jobs/${jobId}/status?tenant_id=t-2`,
      null,
      await signedHeaders(key2, "dev-2", `job-status:t-2:${jobId}`),
    );
    expect(other.status).toBe(404);
    expect(other.body.error).toBe("job_not_found");

    const mismatch = await callHub(
      db,
      "GET",
      `/api/jobs/${jobId}/status?tenant_id=t-2`,
      null,
      await signedHeaders(key1, "dev-1", `job-status:t-2:${jobId}`),
    );
    expect(mismatch.status).toBe(403);
    expect(mismatch.body.error).toBe("forbidden");

    const internal = await callHub(db, "GET", `/api/jobs/${jobId}/status`, null, INTERNAL);
    expect(internal.status).toBe(200);
  });
});
