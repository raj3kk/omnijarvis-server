// Admin Panel Slice 6 (hub v28) — keys fixes + app deep link:
// Groq set endpoint mirroring the Gemini one (session-only auth,
// live validation, AES-GCM encrypt into tenants.groq_key_enc,
// key_audit row, key value never echoed back), the "Founder Gemini
// key" set-form label verified already correct since Slice 1, and
// the /admin app deep link (every section has an id; /admin#<section>
// or /admin?section=<section> scrolls to it). Patterns:
// admin-slice5.test.ts (seedAdminSession/callHub/fakeEnv).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeD1 } from "./fake-d1";
import { handleRequest, type Env } from "../src/hub";
import { OWNER_ADMIN_EMAIL, adminDashboardPage } from "../src/admin";
import { newSessionToken } from "../src/licence-web";
import { resetRateLimitFallback } from "../src/ratelimit";

beforeEach(() => {
  resetRateLimitFallback();
  vi.unstubAllGlobals();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

// Valid 32-byte base64 master key. importMasterKey throws otherwise —
// the "test-key-enc-secret-32-bytes-long!!" placeholder used by slices
// 1–5 is not valid base64 and would 500 on any encrypt path (the key
// set routes are the first admin tests to encrypt).
const MASTER_B64 = Buffer.from("a".repeat(32)).toString("base64");

function fakeEnv(db: FakeD1, overrides: Partial<Env> = {}): Env {
  return {
    DB: db as unknown as Env["DB"],
    JWT_SECRET: "test-jwt-secret-32-bytes-long!!",
    INTERNAL_SECRET: "test-internal-secret",
    LLM_ADMIN_TOKEN: "test-admin-token",
    KEY_ENC_SECRET: MASTER_B64,
    ...overrides,
  } as Env;
}

async function seedTenant(db: FakeD1, id = "t-admin"): Promise<void> {
  await db
    .prepare(
      "INSERT INTO tenants (id, owner_email, plan_tier, billing_mode, gemini_key_enc, groq_key_enc, pii_consent, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(id, OWNER_ADMIN_EMAIL, "pro", "byok", null, null, 0, 1700000000000)
    .run();
}

async function seedAdminSession(db: FakeD1, email: string, isAdmin: number): Promise<string> {
  const { token, tokenHash } = await newSessionToken();
  const now = Date.now();
  await db
    .prepare("INSERT INTO licence_web_users (email, is_admin, last_seen_at, created_at) VALUES (?, ?, ?, ?)")
    .bind(email, isAdmin, now, now)
    .run();
  await db
    .prepare(
      "INSERT INTO licence_web_sessions (token_hash, email, expires_at, created_at, last_seen_at) VALUES (?, ?, ?, ?, ?)",
    )
    .bind(tokenHash, email, now + 3600000, now, now)
    .run();
  return token;
}

async function callHub(
  db: FakeD1,
  method: string,
  path: string,
  body: unknown = null,
  opts: { headers?: Record<string, string>; cookie?: string; env?: Env } = {},
): Promise<{ status: number; body: Record<string, unknown> }> {
  const headers: Record<string, string> = { ...(opts.headers ?? {}) };
  if (body !== null) headers["Content-Type"] = "application/json";
  if (opts.cookie) headers["cookie"] = opts.cookie;
  const res = await handleRequest(
    new Request(`https://hub${path}`, {
      method,
      headers,
      body: body === null ? undefined : JSON.stringify(body),
    }),
    opts.env ?? fakeEnv(db),
  );
  const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  return { status: res.status, body: json };
}

async function ownerCookie(db: FakeD1): Promise<string> {
  const token = await seedAdminSession(db, OWNER_ADMIN_EMAIL, 1);
  return `lic_session=${token}`;
}

async function keyAuditRows(db: FakeD1): Promise<Array<Record<string, unknown>>> {
  const res = await db
    .prepare("SELECT tenant_id, key_kind, action, actor FROM key_audit ORDER BY created_at ASC")
    .all<Record<string, unknown>>();
  return res.results ?? [];
}

async function tenantKeyEncs(db: FakeD1, id = "t-admin"): Promise<{ gemini: unknown; groq: unknown }> {
  const row = await db
    .prepare("SELECT gemini_key_enc, groq_key_enc FROM tenants WHERE id = ?")
    .bind(id)
    .first<{ gemini_key_enc: unknown; groq_key_enc: unknown }>();
  return { gemini: row?.gemini_key_enc ?? null, groq: row?.groq_key_enc ?? null };
}

/** Stub the global fetch the key validators use (Groq models-list /
 * Gemini generate call). The key value never leaves the process. */
function stubValidationFetch(ok: boolean): void {
  vi.stubGlobal("fetch", async () => ({ ok }) as unknown as Response);
}

describe("admin slice 6 — Groq key set endpoint", () => {
  it("404 without auth; 404 for a non-admin session; 404 for x-admin-token alone (session-only) (hub v43)", async () => {
    const db = new FakeD1();
    await seedTenant(db);
    const cookie = await ownerCookie(db);
    const noAuth = await callHub(db, "POST", "/api/admin/keys/groq", { groq_key: "gsk_x" });
    expect(noAuth.status).toBe(404);
    expect(noAuth.body.error).toBe("not_found");
    const otherToken = await seedAdminSession(db, "someone@example.com", 0);
    const nonAdmin = await callHub(db, "POST", "/api/admin/keys/groq", { groq_key: "gsk_x" }, { cookie: `lic_session=${otherToken}` });
    expect(nonAdmin.status).toBe(404);
    expect(nonAdmin.body.error).toBe("not_found");
    const tokenOnly = await callHub(
      db,
      "POST",
      "/api/admin/keys/groq",
      { groq_key: "gsk_x" },
      { headers: { "x-admin-token": "test-admin-token" } },
    );
    expect(tokenOnly.status).toBe(404);
    expect(tokenOnly.body.error).toBe("not_found");
    expect(cookie).toContain("lic_session=");
  });

  it("owner session + valid Groq key -> 200, groq_key_enc set (encrypted, not plaintext), key_audit row, no key value in the response", async () => {
    const db = new FakeD1();
    await seedTenant(db);
    const cookie = await ownerCookie(db);
    stubValidationFetch(true);
    const key = "gsk_test_valid_123";
    const r = await callHub(db, "POST", "/api/admin/keys/groq", { groq_key: key }, { cookie });
    expect(r.status).toBe(200);
    expect(r.body.ok).toBe(true);
    expect(JSON.stringify(r.body)).not.toContain(key);
    const encs = await tenantKeyEncs(db);
    expect(typeof encs.groq).toBe("string");
    expect(encs.groq as string).not.toBe(key);
    expect(encs.groq as string).not.toContain(key);
    expect(encs.gemini).toBeNull();
    const audit = await keyAuditRows(db);
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ tenant_id: "t-admin", key_kind: "groq", action: "set", actor: "admin-website" });
  });

  it("invalid Groq key -> 400 invalid_key, nothing stored, no audit row", async () => {
    const db = new FakeD1();
    await seedTenant(db);
    const cookie = await ownerCookie(db);
    stubValidationFetch(false);
    const r = await callHub(db, "POST", "/api/admin/keys/groq", { groq_key: "gsk_bad" }, { cookie });
    expect(r.status).toBe(400);
    expect(r.body.error).toBe("invalid_key");
    const encs = await tenantKeyEncs(db);
    expect(encs.groq).toBeNull();
    expect(await keyAuditRows(db)).toHaveLength(0);
  });

  it("missing key -> 400 bad_request; no tenant -> 404 tenant_not_found; no KEY_ENC_SECRET -> 500 key_vault_not_configured", async () => {
    const db = new FakeD1();
    await seedTenant(db);
    const cookie = await ownerCookie(db);
    stubValidationFetch(true);
    const missing = await callHub(db, "POST", "/api/admin/keys/groq", {}, { cookie });
    expect(missing.status).toBe(400);
    expect(missing.body.error).toBe("bad_request");
    const dbNoTenant = new FakeD1();
    const cookie2 = await ownerCookie(dbNoTenant);
    const noTenant = await callHub(dbNoTenant, "POST", "/api/admin/keys/groq", { groq_key: "gsk_x" }, { cookie: cookie2 });
    expect(noTenant.status).toBe(404);
    expect(noTenant.body.error).toBe("tenant_not_found");
    const { KEY_ENC_SECRET: _drop, ...envNoKey } = fakeEnv(db);
    void _drop;
    const noVault = await callHub(db, "POST", "/api/admin/keys/groq", { groq_key: "gsk_x" }, { cookie, env: envNoKey as Env });
    expect(noVault.status).toBe(500);
    expect(noVault.body.error).toBe("key_vault_not_configured");
  });

  it("Gemini parity: owner session + valid key -> 200, gemini_key_enc set, key_audit row (gemini/set)", async () => {
    const db = new FakeD1();
    await seedTenant(db);
    const cookie = await ownerCookie(db);
    stubValidationFetch(true);
    const key = "AIza_test_valid_123";
    const r = await callHub(db, "POST", "/api/admin/keys/gemini", { gemini_key: key }, { cookie });
    expect(r.status).toBe(200);
    expect(r.body.ok).toBe(true);
    expect(JSON.stringify(r.body)).not.toContain(key);
    const encs = await tenantKeyEncs(db);
    expect(typeof encs.gemini).toBe("string");
    expect(encs.gemini as string).not.toBe(key);
    expect(encs.groq).toBeNull();
    const audit = await keyAuditRows(db);
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ tenant_id: "t-admin", key_kind: "gemini", action: "set", actor: "admin-website" });
  });

  it("Gemini invalid key -> 400 invalid_key", async () => {
    const db = new FakeD1();
    await seedTenant(db);
    const cookie = await ownerCookie(db);
    stubValidationFetch(false);
    const r = await callHub(db, "POST", "/api/admin/keys/gemini", { gemini_key: "AIza_bad" }, { cookie });
    expect(r.status).toBe(400);
    expect(r.body.error).toBe("invalid_key");
    expect(await keyAuditRows(db)).toHaveLength(0);
  });

  it("GET /api/admin/keys returns booleans only — no key value anywhere; has_groq_key flips after a set", async () => {
    const db = new FakeD1();
    await seedTenant(db);
    const cookie = await ownerCookie(db);
    const before = await callHub(db, "GET", "/api/admin/keys", null, { cookie });
    expect(before.status).toBe(200);
    expect(before.body.has_gemini_key).toBe(false);
    expect(before.body.has_groq_key).toBe(false);
    expect(Object.keys(before.body).sort()).toEqual(
      ["account_email", "founder_gemini_key_set", "founder_groq_key_set", "github_admin_token_set", "has_gemini_key", "has_groq_key", "ok"].sort(),
    );
    stubValidationFetch(true);
    await callHub(db, "POST", "/api/admin/keys/groq", { groq_key: "gsk_test_valid_123" }, { cookie });
    const after = await callHub(db, "GET", "/api/admin/keys", null, { cookie });
    expect(after.body.has_groq_key).toBe(true);
    expect(after.body.has_gemini_key).toBe(false);
    expect(JSON.stringify(after.body)).not.toContain("gsk_");
  });
});

describe("hub v77 — BYOK remove (APK jaisa set/replace/remove)", () => {
  it("remove Gemini+Groq: column NULL, audit delete, account_email saaf, bina auth 404", async () => {
    const db = new FakeD1();
    await seedTenant(db);
    const cookie = await ownerCookie(db);
    stubValidationFetch(true);
    await callHub(db, "POST", "/api/admin/keys/gemini", { gemini_key: "AIza_test_valid_123" }, { cookie });
    await callHub(db, "POST", "/api/admin/keys/groq", { groq_key: "gsk_test_valid_123" }, { cookie });
    const noAuth = await callHub(db, "POST", "/api/admin/keys/gemini/remove", {});
    expect(noAuth.status).toBe(404);
    const r1 = await callHub(db, "POST", "/api/admin/keys/gemini/remove", {}, { cookie });
    expect(r1.status).toBe(200);
    expect(r1.body.account_email).toBe(OWNER_ADMIN_EMAIL);
    const r2 = await callHub(db, "POST", "/api/admin/keys/groq/remove", {}, { cookie });
    expect(r2.status).toBe(200);
    const encs = await tenantKeyEncs(db);
    expect(encs.gemini).toBeNull();
    expect(encs.groq).toBeNull();
    const audit = await keyAuditRows(db);
    expect(audit.filter((a) => a.action === "delete")).toHaveLength(2);
    expect(JSON.stringify([r1.body, r2.body])).not.toContain("test_valid");
  });
});

describe("admin slice 6 — Keys label + app deep link (page HTML)", () => {
  const page = adminDashboardPage(OWNER_ADMIN_EMAIL);

  it("set-form labels say Owner tenant (BYOK) for both keys; Founder labels appear only as Worker-secret status rows", () => {
    expect(page).toContain("Owner tenant Gemini key (BYOK) (set/replace");
    expect(page).toContain("Owner tenant Groq key (BYOK) (set/replace");
    expect(page).toContain("Founder Gemini key (Worker secret)");
    expect(page).toContain("Founder Groq key (Worker secret)");
    expect(page).not.toContain("Founder Gemini key (BYOK)");
    expect(page).not.toContain("Founder Groq key (BYOK)");
    expect(page).toContain("id='groqKey'");
    expect(page).toContain("id='groqBtn'");
    expect(page).toContain("/api/admin/keys/groq");
  });

  it("every section h2 has a unique id; the deep-link box + scroll handler exist", () => {
    const h2s = page.match(/<h2[^>]*>/g) ?? [];
    expect(h2s.length).toBeGreaterThan(10);
    for (const h2 of h2s) expect(h2).toMatch(/<h2 id="sec-[a-z-]+">/);
    const secIds = [...page.matchAll(/id="(sec-[a-z-]+)"/g)].map((m) => m[1]);
    expect(new Set(secIds).size).toBe(secIds.length);
    for (const id of ["sec-dashboard", "sec-keys", "sec-training", "sec-patterns", "sec-docs", "sec-runs", "sec-payments", "sec-skills-queue", "sec-catalog", "sec-releases", "sec-gates", "sec-backups", "sec-billing", "sec-telemetry", "sec-jobs", "sec-diagnostics", "sec-traces", "sec-audit", "sec-licences", "sec-applink"]) {
      expect(secIds).toContain(id);
    }
    expect(page).toContain('id="deepLinkUrl"');
    expect(page).toContain('id="copyLinkBtn"');
    expect(page).toContain("scrollToSection");
    expect(page).toContain('get("section")');
    expect(page).toContain('href="#sec-keys"');
    expect(page).toContain("/admin");
  });
});

describe("admin slice 6 — version 29 (bumped by hub pairing-path fixes)", () => {
  it("GET /health and /api/admin/overview report version 45", async () => {
    const db = new FakeD1();
    await seedTenant(db);
    const health = await callHub(db, "GET", "/health");
    expect(health.status).toBe(200);
    expect(health.body.version).toBe("80");
    const cookie = await ownerCookie(db);
    const ov = await callHub(db, "GET", "/api/admin/overview", null, { cookie });
    expect(ov.status).toBe(200);
    expect(ov.body.version).toBe("80");
  });
});
