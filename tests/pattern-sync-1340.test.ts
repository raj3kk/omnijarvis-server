// Jarvis 1.34.0 (hub v34) — phone <-> hub learned-pattern sync (design §5.2
// + §6 part 8): POST /api/skills/patterns/sync, approved-pattern pull,
// admin source filter + approve toggle, counts-only audit, pattern-sync
// run kind. Mirrors the admin-slice4 test helpers (seedAdminSession /
// callHub / auditRows) + the r2 device-signing helpers.
import { beforeEach, describe, expect, it } from "vitest";
import { FakeD1 } from "./fake-d1";
import { handleRequest, type Env } from "../src/hub";
import { OWNER_ADMIN_EMAIL, adminDashboardPage } from "../src/admin";
import { LICENCE_SESSION_COOKIE, newSessionToken } from "../src/licence-web";
import { sha256Hex } from "../src/docs";
import { canonicalString } from "../src/crypto";
import { genDeviceKey, type DeviceKey } from "./helpers";
import { registerDevice } from "../src/pairing";
import { resetRateLimitFallback } from "../src/ratelimit";
import { cleanPhonePattern, syncPhonePatterns } from "../src/pattern-sync";

const NOW = Date.UTC(2026, 11, 7, 12, 0, 0);
const INTERNAL = { "x-internal-secret": "test-internal-secret" };

beforeEach(() => {
  resetRateLimitFallback();
});

function fakeEnv(db: FakeD1, overrides: Partial<Env> = {}): Env {
  return {
    DB: db as unknown as Env["DB"],
    JWT_SECRET: "test-jwt",
    INTERNAL_SECRET: "test-internal-secret",
    LLM_ADMIN_TOKEN: "test-admin",
    KEY_ENC_SECRET: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=",
    ...overrides,
  } as Env;
}

async function seedTenant(db: FakeD1, id = "t-1", ownerEmail = `${id}@example.com`): Promise<void> {
  await db
    .prepare(
      "INSERT INTO tenants (id, owner_email, plan_tier, billing_mode, gemini_key_enc, pii_consent, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(id, ownerEmail, "pro", "byok", null, 0, NOW)
    .run();
}

async function seedAdminSession(db: FakeD1, email: string, isAdmin: number): Promise<string> {
  const { token, tokenHash } = await newSessionToken();
  // Time-bomb fix (2026-12-07): the session expiry used the file's
  // fixed NOW (2026-12-07 12:00 UTC) + 1h, so isAdminSession started
  // rejecting it after 13:00 UTC and the 3 tests in this describe
  // 401'd. admin-slice4's helper uses Date.now() — mirror it.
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

async function seedPattern(
  db: FakeD1,
  id: string,
  template: string,
  source: string,
  approved: boolean,
  useCount = 1,
): Promise<void> {
  const hash = await sha256Hex(template);
  await db
    .prepare(
      "INSERT INTO learned_patterns (id, template_hash, template, use_count, first_seen, last_seen, approved, source) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(id, hash, template, useCount, NOW, NOW, approved ? 1 : 0, source)
    .run();
}

async function getPatternRow(
  db: FakeD1,
  id: string,
): Promise<Record<string, unknown> | null> {
  return db
    .prepare("SELECT id, template, source, use_count, approved FROM learned_patterns WHERE id = ?")
    .bind(id)
    .first<Record<string, unknown>>();
}

async function traceRows(db: FakeD1): Promise<Array<Record<string, unknown>>> {
  const res = await db
    .prepare("SELECT tenant_id, kind, detail FROM traces ORDER BY created_at ASC")
    .all<Record<string, unknown>>();
  return res.results ?? [];
}

async function auditRows(db: FakeD1): Promise<Array<Record<string, unknown>>> {
  const res = await db
    .prepare("SELECT actor, action, target, detail FROM admin_audit ORDER BY created_at ASC")
    .all<Record<string, unknown>>();
  return res.results ?? [];
}

async function signedSyncCall(
  db: FakeD1,
  key: DeviceKey,
  deviceId: string,
  tenantId: string,
  since: number,
  patterns: unknown,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const nonce = "n-" + Math.random().toString(36).slice(2);
  const ts = Date.now();
  const sig = await key.sign(
    canonicalString(deviceId, nonce, ts, `patterns-sync:${tenantId}:${since}`),
  );
  return callHub(db, "POST", "/api/skills/patterns/sync", { tenant_id: tenantId, since, patterns }, {
    headers: {
      "x-device-id": deviceId,
      "x-nonce": nonce,
      "x-ts": String(ts),
      "x-signature": sig,
    },
  });
}

// ---------------------------------------------------------------- cleanPhonePattern

describe("cleanPhonePattern (unit)", () => {
  it("trims + keeps a valid template with use_count", () => {
    expect(cleanPhonePattern({ template: "  goto X, extract Y  ", use_count: 3 })).toEqual({
      template: "goto X, extract Y",
      useCount: 3,
    });
  });
  it("defaults use_count to 1", () => {
    expect(cleanPhonePattern({ template: "t" })).toEqual({ template: "t", useCount: 1 });
  });
  it("rejects empty / over-long / non-string templates", () => {
    expect(cleanPhonePattern({ template: "   " })).toBeNull();
    expect(cleanPhonePattern({ template: "x".repeat(2001) })).toBeNull();
    expect(cleanPhonePattern({ template: 42 })).toBeNull();
    expect(cleanPhonePattern(null)).toBeNull();
  });
  it("accepts exactly 2000 chars; rejects bad use_count", () => {
    expect(cleanPhonePattern({ template: "x".repeat(2000) })?.useCount).toBe(1);
    expect(cleanPhonePattern({ template: "t", use_count: 0 })).toBeNull();
    expect(cleanPhonePattern({ template: "t", use_count: 1.5 })).toBeNull();
    expect(cleanPhonePattern({ template: "t", use_count: "3" })).toBeNull();
  });
});

// ---------------------------------------------------------------- route auth

describe("POST /api/skills/patterns/sync — auth", () => {
  it("no auth -> 401; unknown tenant -> 404", async () => {
    const db = new FakeD1();
    await seedTenant(db, "t-1");
    const noAuth = await callHub(db, "POST", "/api/skills/patterns/sync", {
      tenant_id: "t-1",
      since: 0,
      patterns: [{ template: "x" }],
    });
    expect(noAuth.status).toBe(401);
    const ghost = await callHub(
      db,
      "POST",
      "/api/skills/patterns/sync",
      { tenant_id: "t-ghost", since: 0, patterns: [] },
      { headers: INTERNAL },
    );
    expect(ghost.status).toBe(404);
    expect(ghost.body.error).toBe("tenant_not_found");
  });

  it("unpaired device -> 403 device_not_paired; wrong frozen payload -> 401", async () => {
    const db = new FakeD1();
    await seedTenant(db, "t-1");
    const key = await genDeviceKey();
    // Ghost device: never registered.
    const ghost = await signedSyncCall(db, key, "dev-ghost", "t-1", 0, [{ template: "x" }]);
    expect(ghost.status).toBe(403);
    expect(ghost.body.error).toBe("device_not_paired");
    // Registered device, but the signature covers a different `since`
    // than the body sends (frozen payload is patterns-sync:<tenant>:<since>).
    await registerDevice(db, "dev-1", "t-1", key.publicKeyB64);
    const nonce = "n-mismatch";
    const ts = Date.now();
    const sig = await key.sign(canonicalString("dev-1", nonce, ts, "patterns-sync:t-1:999"));
    const bad = await callHub(
      db,
      "POST",
      "/api/skills/patterns/sync",
      { tenant_id: "t-1", since: 0, patterns: [{ template: "x" }] },
      {
        headers: {
          "x-device-id": "dev-1",
          "x-nonce": nonce,
          "x-ts": String(ts),
          "x-signature": sig,
        },
      },
    );
    expect(bad.status).toBe(401);
    expect(bad.body.error).toBe("bad_signature");
  });

  it("device-signed with the frozen payload -> 200", async () => {
    const db = new FakeD1();
    await seedTenant(db, "t-1");
    const key = await genDeviceKey();
    await registerDevice(db, "dev-1", "t-1", key.publicKeyB64);
    const res = await signedSyncCall(db, key, "dev-1", "t-1", 1234, [{ template: "device pattern" }]);
    expect(res.status).toBe(200);
    expect(res.body.added).toBe(1);
    expect(res.body.since).toBe(1234);
  });
});

// ---------------------------------------------------------------- upload behaviour

describe("POST /api/skills/patterns/sync — upload", () => {
  it("new patterns land source=phone, approved=false, use_count kept; watermark echoes", async () => {
    const db = new FakeD1();
    await seedTenant(db, "t-1");
    const res = await callHub(
      db,
      "POST",
      "/api/skills/patterns/sync",
      {
        tenant_id: "t-1",
        since: 1000,
        patterns: [
          { template: "goto example.com, search shoes", use_count: 4 },
          { template: "open news, extract headlines" },
        ],
      },
      { headers: INTERNAL },
    );
    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);
    expect(res.body.tenant_id).toBe("t-1");
    expect(res.body.since).toBe(1000);
    expect(typeof res.body.server_time).toBe("number");
    expect((res.body.server_time as number) >= 1000).toBe(true);
    expect(res.body.received).toBe(2);
    expect(res.body.added).toBe(2);
    expect(res.body.updated).toBe(0);
    expect(res.body.skipped).toBe(0);
    expect((res.body.pattern_ids as unknown[]).length).toBe(2);
    const rows = await db
      .prepare("SELECT template, source, use_count, approved FROM learned_patterns ORDER BY use_count DESC")
      .all<Record<string, unknown>>();
    expect(rows.results?.length).toBe(2);
    expect(rows.results?.[0]).toMatchObject({ source: "phone", approved: 0, use_count: 4 });
    expect(rows.results?.[1]).toMatchObject({ source: "phone", approved: 0, use_count: 1 });
  });

  it("over-long / empty templates are skipped + counted, never stored; rest lands", async () => {
    const db = new FakeD1();
    await seedTenant(db, "t-1");
    const res = await callHub(
      db,
      "POST",
      "/api/skills/patterns/sync",
      {
        tenant_id: "t-1",
        since: 0,
        patterns: [
          { template: "good pattern" },
          { template: "x".repeat(2001) },
          { template: "   " },
          { template: 42 },
        ],
      },
      { headers: INTERNAL },
    );
    expect(res.status).toBe(200);
    expect(res.body.received).toBe(4);
    expect(res.body.added).toBe(1);
    expect(res.body.skipped).toBe(3);
    const rows = await db.prepare("SELECT COUNT(*) AS n FROM learned_patterns").first<{ n: number }>();
    expect(rows?.n).toBe(1);
  });

  it("duplicate template inside one batch -> first added, second updated (one row)", async () => {
    const db = new FakeD1();
    await seedTenant(db, "t-1");
    const res = await callHub(
      db,
      "POST",
      "/api/skills/patterns/sync",
      { tenant_id: "t-1", since: 0, patterns: [{ template: "same", use_count: 2 }, { template: "same", use_count: 5 }] },
      { headers: INTERNAL },
    );
    expect(res.body.added).toBe(1);
    expect(res.body.updated).toBe(1);
    const rows = await db.prepare("SELECT use_count FROM learned_patterns").all<{ use_count: number }>();
    expect(rows.results?.length).toBe(1);
    expect(rows.results?.[0].use_count).toBe(5);
  });

  it("re-upload bumps use_count to the max and keeps approved=false; retry is safe", async () => {
    const db = new FakeD1();
    await seedTenant(db, "t-1");
    const body = { tenant_id: "t-1", since: 0, patterns: [{ template: "replay me", use_count: 3 }] };
    const first = await callHub(db, "POST", "/api/skills/patterns/sync", body, { headers: INTERNAL });
    expect(first.body.added).toBe(1);
    const again = await callHub(
      db,
      "POST",
      "/api/skills/patterns/sync",
      { tenant_id: "t-1", since: 0, patterns: [{ template: "replay me", use_count: 7 }] },
      { headers: INTERNAL },
    );
    expect(again.body.added).toBe(0);
    expect(again.body.updated).toBe(1);
    // Same batch retried verbatim: still one row, use_count unchanged.
    const retry = await callHub(db, "POST", "/api/skills/patterns/sync", body, { headers: INTERNAL });
    expect(retry.body.updated).toBe(1);
    const row = await db.prepare("SELECT use_count, approved, source FROM learned_patterns").first<Record<string, unknown>>();
    expect(row).toMatchObject({ use_count: 7, approved: 0, source: "phone" });
  });

  it("collision with an admin pattern never overwrites approved/source", async () => {
    const db = new FakeD1();
    await seedTenant(db, "t-1");
    await seedPattern(db, "pat-admin-1", "admin template", "admin", true, 2);
    const res = await callHub(
      db,
      "POST",
      "/api/skills/patterns/sync",
      { tenant_id: "t-1", since: 0, patterns: [{ template: "admin template", use_count: 9 }] },
      { headers: INTERNAL },
    );
    expect(res.body.added).toBe(0);
    expect(res.body.updated).toBe(1);
    const row = await getPatternRow(db, "pat-admin-1");
    expect(row).toMatchObject({ source: "admin", approved: 1, use_count: 9 });
  });

  it("re-upload of an already-approved phone pattern keeps it approved", async () => {
    const db = new FakeD1();
    await seedTenant(db, "t-1");
    await seedPattern(db, "pat-phone-1", "phone template", "phone", true, 1);
    const res = await callHub(
      db,
      "POST",
      "/api/skills/patterns/sync",
      { tenant_id: "t-1", since: 0, patterns: [{ template: "phone template", use_count: 2 }] },
      { headers: INTERNAL },
    );
    expect(res.body.updated).toBe(1);
    const row = await getPatternRow(db, "pat-phone-1");
    expect(row).toMatchObject({ source: "phone", approved: 1, use_count: 2 });
  });

  it("validation: non-array -> 400; >50 -> 400 too_many_patterns; empty batch -> 200 zeros", async () => {
    const db = new FakeD1();
    await seedTenant(db, "t-1");
    const notArray = await callHub(db, "POST", "/api/skills/patterns/sync", { tenant_id: "t-1", patterns: "nope" }, { headers: INTERNAL });
    expect(notArray.status).toBe(400);
    expect(notArray.body.error).toBe("bad_request");
    const tooMany = await callHub(
      db,
      "POST",
      "/api/skills/patterns/sync",
      { tenant_id: "t-1", patterns: Array.from({ length: 51 }, (_, i) => ({ template: `p${i}` })) },
      { headers: INTERNAL },
    );
    expect(tooMany.status).toBe(400);
    expect(tooMany.body.error).toBe("too_many_patterns");
    const empty = await callHub(db, "POST", "/api/skills/patterns/sync", { tenant_id: "t-1", since: 5, patterns: [] }, { headers: INTERNAL });
    expect(empty.status).toBe(200);
    expect(empty.body).toMatchObject({ received: 0, added: 0, updated: 0, skipped: 0, since: 5 });
    // Even the empty batch is audited (one pattern-sync trace row).
    const traces = await traceRows(db);
    expect(traces.filter((t) => t.kind === "pattern-sync").length).toBe(1);
  });

  it("syncPhonePatterns rejects a non-array directly (module level)", async () => {
    const db = new FakeD1();
    const res = await syncPhonePatterns(db, { tenantId: "t-1", deviceId: "", patterns: "nope" });
    expect(res).toEqual({ ok: false, error: "bad_request" });
  });
});

// ---------------------------------------------------------------- audit (counts only)

describe("pattern sync — counts-only audit", () => {
  it("traces + admin_audit carry counts only; template text appears nowhere", async () => {
    const db = new FakeD1();
    await seedTenant(db, "t-1");
    const secret = "SECRET-TEMPLATE-7f3a9-do-not-leak";
    const res = await callHub(
      db,
      "POST",
      "/api/skills/patterns/sync",
      { tenant_id: "t-1", since: 0, patterns: [{ template: secret, use_count: 2 }] },
      { headers: INTERNAL },
    );
    expect(res.status).toBe(200);
    const traces = await traceRows(db);
    expect(traces.length).toBe(1);
    expect(traces[0].kind).toBe("pattern-sync");
    expect(traces[0].tenant_id).toBe("t-1");
    const detail = JSON.parse(String(traces[0].detail)) as Record<string, unknown>;
    expect(detail).toEqual({ patterns_received: 1, patterns_added: 1, patterns_updated: 0, patterns_skipped: 0 });
    expect(JSON.stringify(traces)).not.toContain(secret);
    const audits = await auditRows(db);
    expect(audits.length).toBe(1);
    expect(audits[0].action).toBe("training_pattern_sync");
    expect(audits[0].actor).toBe("phone:t-1");
    expect(JSON.parse(String(audits[0].detail))).toEqual({
      patterns_received: 1,
      patterns_added: 1,
      patterns_updated: 0,
      patterns_skipped: 0,
    });
    expect(JSON.stringify(audits)).not.toContain(secret);
  });
});

// ---------------------------------------------------------------- approved-pattern pull

describe("approved-pattern pull (existing /api/memory/list)", () => {
  it("approved phone pattern rides the pull; unapproved does not", async () => {
    const db = new FakeD1();
    await seedTenant(db, "t-1");
    await seedPattern(db, "pat-ok", "approved phone pattern", "phone", true, 5);
    await seedPattern(db, "pat-wait", "waiting phone pattern", "phone", false, 9);
    await seedPattern(db, "pat-adm", "admin pattern", "admin", true, 1);
    const res = await callHub(db, "GET", "/api/memory/list?tenant_id=t-1&since=0&limit=50", null, { headers: INTERNAL });
    expect(res.status).toBe(200);
    const patterns = res.body.patterns as Array<Record<string, unknown>>;
    const ids = patterns.map((p) => p.id);
    expect(ids).toContain("pat-ok");
    expect(ids).toContain("pat-adm");
    expect(ids).not.toContain("pat-wait");
    // Admin first, then the approved phone row.
    expect(patterns[0].source).toBe("admin");
  });
});

// ---------------------------------------------------------------- admin filter + approve

describe("admin source filter + approve toggle", () => {
  async function adminCookie(db: FakeD1): Promise<string> {
    const token = await seedAdminSession(db, OWNER_ADMIN_EMAIL, 1);
    return `${LICENCE_SESSION_COOKIE}=${token}`;
  }

  it("?source= filters; unknown source -> 400; no auth -> 401", async () => {
    const db = new FakeD1();
    await seedTenant(db, "t-admin", OWNER_ADMIN_EMAIL);
    await seedPattern(db, "pat-p1", "phone one", "phone", false, 1);
    await seedPattern(db, "pat-a1", "admin one", "admin", true, 1);
    await seedPattern(db, "pat-u1", "user one", "user", true, 1);
    const cookie = await adminCookie(db);
    const all = await callHub(db, "GET", "/api/admin/training/patterns", null, { cookie });
    expect(all.status).toBe(200);
    expect(all.body.count).toBe(3);
    const phone = await callHub(db, "GET", "/api/admin/training/patterns?source=phone", null, { cookie });
    expect(phone.status).toBe(200);
    expect(phone.body.count).toBe(1);
    expect((phone.body.patterns as Array<Record<string, unknown>>)[0].id).toBe("pat-p1");
    const admin = await callHub(db, "GET", "/api/admin/training/patterns?source=admin", null, { cookie });
    expect(admin.body.count).toBe(1);
    const bogus = await callHub(db, "GET", "/api/admin/training/patterns?source=bogus", null, { cookie });
    expect(bogus.status).toBe(400);
    expect(bogus.body.error).toBe("invalid_source");
    const noAuth = await callHub(db, "GET", "/api/admin/training/patterns?source=phone");
    expect(noAuth.status).toBe(401);
  });

  it("approving a phone row makes it flow back on the pull", async () => {
    const db = new FakeD1();
    await seedTenant(db, "t-admin", OWNER_ADMIN_EMAIL);
    await seedTenant(db, "t-1");
    await seedPattern(db, "pat-p1", "phone one", "phone", false, 1);
    const cookie = await adminCookie(db);
    const before = await callHub(db, "GET", "/api/memory/list?tenant_id=t-1&since=0&limit=50", null, { headers: INTERNAL });
    expect((before.body.patterns as unknown[]).length).toBe(0);
    const approve = await callHub(db, "POST", "/api/admin/training/patterns/pat-p1", { approved: true }, { cookie });
    expect(approve.status).toBe(200);
    expect((approve.body.pattern as Record<string, unknown>).approved).toBe(true);
    const after = await callHub(db, "GET", "/api/memory/list?tenant_id=t-1&since=0&limit=50", null, { headers: INTERNAL });
    const ids = (after.body.patterns as Array<Record<string, unknown>>).map((p) => p.id);
    expect(ids).toContain("pat-p1");
  });

  it("runs table lists the pattern-sync batch with its kind", async () => {
    const db = new FakeD1();
    await seedTenant(db, "t-admin", OWNER_ADMIN_EMAIL);
    const cookie = await adminCookie(db);
    await callHub(
      db,
      "POST",
      "/api/skills/patterns/sync",
      { tenant_id: "t-admin", since: 0, patterns: [{ template: "run pattern" }] },
      { headers: INTERNAL },
    );
    const res = await callHub(db, "GET", "/api/admin/training/runs", null, { cookie });
    expect(res.status).toBe(200);
    const runs = res.body.runs as Array<Record<string, unknown>>;
    expect(runs.length).toBe(1);
    expect(runs[0].kind).toBe("pattern-sync");
    expect(runs[0].patterns_added).toBe(1);
    expect(runs[0].memories_added).toBe(0);
  });
});

// ---------------------------------------------------------------- admin page HTML

describe("/admin Training UI (1.34.0)", () => {
  it("patterns section has the source filter + phone-approval note; runs table has Kind", () => {
    const html = adminDashboardPage("owner@example.com");
    expect(html).toContain("patSourceFilter");
    expect(html).toContain("Source filter");
    expect(html).toContain("bina approve ke kuch bhi wapas nahi jata");
    expect(html).toContain("Approve");
    expect(html).toContain("<th>Kind</th>");
  });
});
