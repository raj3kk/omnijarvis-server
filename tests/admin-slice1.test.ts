// Admin Panel Slice 1 (hub v23) — session-gated back-office:
// payments queue, skills review queue, launch gates, backups,
// billing settings, telemetry + admin_audit rows.
// Patterns: r4.test.ts (seedAdminSession/callHub), billing.test.ts
// (payments happy path), skills.test.ts (seedSkill/stubRenderScan).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeD1 } from "./fake-d1";
import { handleRequest, type Env } from "../src/hub";
import { OWNER_ADMIN_EMAIL, adminDashboardPage } from "../src/admin";
import { newSessionToken } from "../src/licence-web";
import { genHubKey } from "./helpers";
import { manifestHash, verifySkillSignature, type SkillManifest } from "../src/skills";

const RENDER_URL = "https://render-test.example.com";

function fakeEnv(db: FakeD1, overrides: Partial<Env> = {}): Env {
  return {
    DB: db as unknown as Env["DB"],
    JWT_SECRET: "test-jwt-secret",
    INTERNAL_SECRET: "test-internal",
    LLM_ADMIN_TOKEN: "test-admin",
    KEY_ENC_SECRET: "test-key-enc-secret",
    ...overrides,
  } as Env;
}

async function seedTenant(db: FakeD1, id = "t-admin"): Promise<void> {
  await db
    .prepare(
      "INSERT INTO tenants (id, owner_email, plan_tier, billing_mode, gemini_key_enc, pii_consent, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(id, OWNER_ADMIN_EMAIL, "pro", "byok", null, 0, 1700000000000)
    .run();
}

async function seedAdminSession(db: FakeD1, email: string, isAdmin: number): Promise<string> {
  const { token, tokenHash } = await newSessionToken();
  const now = Date.now();
  await db
    .prepare(
      "INSERT INTO licence_web_users (email, is_admin, last_seen_at, created_at) VALUES (?, ?, ?, ?)",
    )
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

async function auditRows(db: FakeD1): Promise<Array<Record<string, unknown>>> {
  const res = await db
    .prepare("SELECT actor, action, target, detail FROM admin_audit ORDER BY created_at ASC")
    .all<Record<string, unknown>>();
  return res.results ?? [];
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

async function seedSkill(
  db: FakeD1,
  opts: { id: string; status: string; createdAt?: number; manifest?: Record<string, unknown> },
): Promise<void> {
  await db
    .prepare("INSERT INTO global_skills (id, manifest, status, submitted_by, created_at) VALUES (?, ?, ?, ?, ?)")
    .bind(opts.id, JSON.stringify(opts.manifest ?? validManifest({ name: opts.id })), opts.status, "t-1", opts.createdAt ?? 1700000000000)
    .run();
}

/** Render /doc/scan mock: findings iff the uploaded code looks dangerous. */
function stubRenderScan(): void {
  vi.stubGlobal(
    "fetch",
    async (url: unknown, init?: { body?: unknown }) => {
      const u = String(url);
      if (u.startsWith(RENDER_URL) && u.endsWith("/doc/scan")) {
        const form = init?.body as FormData | undefined;
        const file = form?.get("file") as File | undefined;
        const text = file ? await file.text() : "";
        const dirty = text.includes("os.system") || text.includes("eval(") || text.includes("subprocess");
        const findings = dirty
          ? [{ line: 1, pattern: "os.system", detail: "os.system shell execution" }]
          : [];
        return new Response(JSON.stringify({ ok: true, findings }), { status: 200 });
      }
      return new Response(JSON.stringify({ error: "unexpected fetch " + u }), { status: 500 });
    },
  );
}

async function seedPayment(db: FakeD1): Promise<void> {
  await db
    .prepare(
      "INSERT INTO subscriptions (id, tenant_id, plan_tier, billing_period, amount_paise, status, starts_at, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
    )
    .bind("sub-1", "t-admin", "pro", "monthly", 99900, "utr_submitted", null, null, "2026-12-05T00:00:00Z")
    .run();
  await db
    .prepare(
      "INSERT INTO payments (id, subscription_id, tenant_id, utr, amount_paise, method, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    )
    .bind("pay-1", "sub-1", "t-admin", "UTR123456", 99900, "upi", "submitted", "2026-12-05T00:00:00Z")
    .run();
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-05T00:00:00Z"));
  vi.unstubAllGlobals();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("Slice 1 session gating — 404 not_found without auth, 404 for non-admin session (hub v43)", () => {
  it("every Slice 1 route rejects an unauthenticated caller", async () => {
    const db = new FakeD1();
    await seedTenant(db);
    const gets = [
      "/api/billing/admin/pending",
      "/api/billing/admin/telemetry",
      "/api/billing/admin/launch-gates",
      "/api/billing/admin/settings",
      "/api/billing/admin/backups",
      "/api/admin/skills/pending",
    ];
    for (const p of gets) {
      const r = await callHub(db, "GET", p); expect(r.status).toBe(404); expect(r.body.error).toBe("not_found");
    }
    const posts = [
      ["/api/billing/admin/approve", { payment_id: "pay-1" }],
      ["/api/billing/admin/reject", { payment_id: "pay-1", reason: "x" }],
      ["/api/billing/admin/settings", { upi_vpa: "a@okhdfc" }],
      ["/api/billing/admin/backup", { tenant_id: "t-admin" }],
      ["/api/billing/admin/backup/restore-test", { backup_id: "b-1" }],
      ["/api/skills/review", { skill_id: "s-1", decision: "rejected", reason: "x" }],
    ] as const;
    for (const [p, b] of posts) {
      const r = await callHub(db, "POST", p, b); expect(r.status).toBe(404); expect(r.body.error).toBe("not_found");
    }
  });

  it("a valid session for a non-admin email is still 404", async () => {
    const db = new FakeD1();
    await seedTenant(db);
    const token = await seedAdminSession(db, "someone@example.com", 0);
    const res = await callHub(db, "GET", "/api/billing/admin/pending", null, {
      cookie: `lic_session=${token}`,
    });
    expect(res.status).toBe(404);
    expect(res.body.error).toBe("not_found");
    const q = await callHub(db, "GET", "/api/admin/skills/pending", null, {
      cookie: `lic_session=${token}`,
    });
    expect(q.status).toBe(404);
    expect(q.body.error).toBe("not_found");
  });
});

describe("Slice 1 reads — owner session sees the queues, token still works", () => {
  it("owner session reads pending/launch-gates/settings/backups/telemetry + skills queue (empty)", async () => {
    const db = new FakeD1();
    await seedTenant(db);
    const token = await seedAdminSession(db, OWNER_ADMIN_EMAIL, 1);
    const opts = { cookie: `lic_session=${token}` };
    for (const p of [
      "/api/billing/admin/pending",
      "/api/billing/admin/telemetry",
      "/api/billing/admin/launch-gates",
      "/api/billing/admin/settings",
      "/api/billing/admin/backups",
      "/api/admin/skills/pending",
    ]) {
      const r = await callHub(db, "GET", p, null, opts);
      expect(r.status).toBe(200);
      expect(r.body.ok).toBe(true);
    }
    expect((await callHub(db, "GET", "/api/billing/admin/pending", null, opts)).body.pending).toEqual([]);
    expect((await callHub(db, "GET", "/api/admin/skills/pending", null, opts)).body.pending).toEqual([]);
  });

  it("x-admin-token still works for the Slice 1 routes (machine callers)", async () => {
    const db = new FakeD1();
    await seedTenant(db);
    const r = await callHub(db, "GET", "/api/billing/admin/pending", null, {
      headers: { "x-admin-token": "test-admin" },
    });
    expect(r.status).toBe(200);
    expect(r.body.ok).toBe(true);
    const g = await callHub(db, "GET", "/api/billing/admin/launch-gates", null, {
      headers: { "x-admin-token": "test-admin" },
    });
    expect(g.status).toBe(200);
    expect(Array.isArray(g.body.gates)).toBe(true);
  });
});

describe("Slice 1 payments — approve/reject via session + audit rows", () => {
  it("approve via owner session: subscription ACTIVE, audit actor = owner email", async () => {
    const db = new FakeD1();
    await seedTenant(db);
    await seedPayment(db);
    const token = await seedAdminSession(db, OWNER_ADMIN_EMAIL, 1);
    const res = await callHub(db, "POST", "/api/billing/admin/approve", { payment_id: "pay-1" }, {
      cookie: `lic_session=${token}`,
    });
    expect(res.status).toBe(200);
    expect(res.body.status).toBe("active");
    expect(JSON.stringify(res.body)).not.toContain("test-admin");
    const sub = await db
      .prepare("SELECT status FROM subscriptions WHERE id = ?")
      .bind("sub-1")
      .first<{ status: string }>();
    expect(sub?.status).toBe("active");
    const rows = await auditRows(db);
    expect(rows).toHaveLength(1);
    expect(rows[0].actor).toBe(OWNER_ADMIN_EMAIL);
    expect(rows[0].action).toBe("billing_approve");
    expect(rows[0].target).toBe("pay-1");
  });

  it("approve via token with body.admin: audit actor = body.admin (token path)", async () => {
    const db = new FakeD1();
    await seedTenant(db);
    await seedPayment(db);
    const res = await callHub(db, "POST", "/api/billing/admin/approve", { payment_id: "pay-1", admin: "ops-raj" }, {
      headers: { "x-admin-token": "test-admin" },
    });
    expect(res.status).toBe(200);
    const rows = await auditRows(db);
    expect(rows).toHaveLength(1);
    expect(rows[0].actor).toBe("ops-raj");
    expect(rows[0].action).toBe("billing_approve");
  });

  it("reject via owner session: reason required; with reason -> rejected + audit row", async () => {
    const db = new FakeD1();
    await seedTenant(db);
    await seedPayment(db);
    const token = await seedAdminSession(db, OWNER_ADMIN_EMAIL, 1);
    const opts = { cookie: `lic_session=${token}` };
    const noReason = await callHub(db, "POST", "/api/billing/admin/reject", { payment_id: "pay-1" }, opts);
    expect(noReason.status).toBe(400);
    expect(noReason.body.error).toBe("reason_required");
    expect(await auditRows(db)).toHaveLength(0);
    const res = await callHub(
      db,
      "POST",
      "/api/billing/admin/reject",
      { payment_id: "pay-1", reason: "UTR galat hai" },
      opts,
    );
    expect(res.status).toBe(200);
    expect(res.body.status).toBe("rejected");
    const rows = await auditRows(db);
    expect(rows).toHaveLength(1);
    expect(rows[0].actor).toBe(OWNER_ADMIN_EMAIL);
    expect(rows[0].action).toBe("billing_reject");
    expect(rows[0].target).toBe("pay-1");
    expect(String(rows[0].detail)).toContain("UTR galat hai");
  });
});

describe("Slice 1 billing settings — round-trip via session + key-only audit", () => {
  it("POST upi_vpa + grievance fields -> GET returns them; audit records key names only", async () => {
    const db = new FakeD1();
    await seedTenant(db);
    const token = await seedAdminSession(db, OWNER_ADMIN_EMAIL, 1);
    const opts = { cookie: `lic_session=${token}` };
    const bad = await callHub(db, "POST", "/api/billing/admin/settings", { upi_vpa: "not-a-vpa" }, opts);
    expect(bad.status).toBe(400);
    expect(bad.body.error).toBe("invalid_vpa");
    const res = await callHub(
      db,
      "POST",
      "/api/billing/admin/settings",
      {
        upi_vpa: "admin@okhdfc",
        grievance_officer_name: "Priyadarshi Raj",
        grievance_officer_designation: "Grievance Officer",
        grievance_officer_email: "grievance@flow99.in",
      },
      opts,
    );
    expect(res.status).toBe(200);
    const got = await callHub(db, "GET", "/api/billing/admin/settings", null, opts);
    expect(got.status).toBe(200);
    expect(got.body.settings).toMatchObject({
      upi_vpa: "admin@okhdfc",
      grievance_officer_name: "Priyadarshi Raj",
      grievance_officer_designation: "Grievance Officer",
      grievance_officer_email: "grievance@flow99.in",
    });
    const rows = await auditRows(db);
    expect(rows).toHaveLength(1);
    expect(rows[0].actor).toBe(OWNER_ADMIN_EMAIL);
    expect(rows[0].action).toBe("billing_settings");
    // Key names only — the VPA value itself never lands in the audit row.
    expect(String(rows[0].detail)).toContain("upi_vpa");
    expect(String(rows[0].detail)).not.toContain("admin@okhdfc");
  });
});

describe("Slice 1 skills review queue — list + reject/approve via session", () => {
  it("GET /api/admin/skills/pending lists quarantined oldest-first, flags user approval, excludes approved", async () => {
    const db = new FakeD1();
    await seedTenant(db);
    await seedSkill(db, { id: "sk-old", status: "quarantined", createdAt: 1700000000000, manifest: validManifest({ name: "old-skill", description: "old" }) });
    await seedSkill(db, { id: "sk-new", status: "quarantined", createdAt: 1700000001000, manifest: validManifest({ name: "new-skill", description: "new" }) });
    await seedSkill(db, { id: "sk-done", status: "approved", createdAt: 1700000002000 });
    await db
      .prepare("INSERT INTO skill_reviews (skill_id, reviewer, decision, reason, created_at) VALUES (?, ?, ?, ?, ?)")
      .bind("sk-old", "user", "user_approved", "", 1700000000500)
      .run();
    const token = await seedAdminSession(db, OWNER_ADMIN_EMAIL, 1);
    const res = await callHub(db, "GET", "/api/admin/skills/pending", null, { cookie: `lic_session=${token}` });
    expect(res.status).toBe(200);
    expect(res.body.count).toBe(2);
    const pending = res.body.pending as Array<Record<string, unknown>>;
    expect(pending[0].skill_id).toBe("sk-old");
    expect(pending[0].user_approved).toBe(true);
    expect(pending[0].name).toBe("old-skill");
    expect(pending[1].skill_id).toBe("sk-new");
    expect(pending[1].user_approved).toBe(false);
  });

  it("reject via owner session: review row + audit row, actor = owner email", async () => {
    const db = new FakeD1();
    await seedTenant(db);
    await seedSkill(db, { id: "sk-1", status: "quarantined" });
    const token = await seedAdminSession(db, OWNER_ADMIN_EMAIL, 1);
    const res = await callHub(
      db,
      "POST",
      "/api/skills/review",
      { skill_id: "sk-1", decision: "rejected", reason: "not safe" },
      { cookie: `lic_session=${token}` },
    );
    expect(res.status).toBe(200);
    expect(res.body.status).toBe("rejected");
    const review = await db
      .prepare("SELECT decision, reviewer FROM skill_reviews WHERE skill_id = ?")
      .bind("sk-1")
      .first<{ decision: string; reviewer: string }>();
    expect(review?.decision).toBe("rejected");
    expect(review?.reviewer).toBe(OWNER_ADMIN_EMAIL);
    const rows = await auditRows(db);
    expect(rows).toHaveLength(1);
    expect(rows[0].actor).toBe(OWNER_ADMIN_EMAIL);
    expect(rows[0].action).toBe("skill_review");
    expect(rows[0].target).toBe("sk-1");
  });

  it("approve via owner session (no-code manifest): approved + signature verifies + audit row", async () => {
    const db = new FakeD1();
    await seedTenant(db);
    const hubKey = await genHubKey();
    const env = fakeEnv(db, {
      SKILL_SIGN_SECRET: hubKey.privateKeyB64,
      SKILL_SIGN_PUBLIC_KEY: hubKey.publicKeyB64,
    });
    const manifest = validManifest({ name: "clean-skill" });
    await seedSkill(db, { id: "sk-clean", status: "quarantined", manifest });
    const token = await seedAdminSession(db, OWNER_ADMIN_EMAIL, 1);
    const res = await callHub(
      db,
      "POST",
      "/api/skills/review",
      { skill_id: "sk-clean", decision: "approved", reason: "reviewed ok" },
      { cookie: `lic_session=${token}`, env },
    );
    expect(res.status).toBe(200);
    expect(res.body.status).toBe("approved");
    expect(typeof res.body.signature).toBe("string");
    const hash = await manifestHash(manifest as unknown as SkillManifest);
    expect(await verifySkillSignature(hubKey.publicKeyB64, "sk-clean", hash, res.body.signature as string)).toBe(true);
    const rows = await auditRows(db);
    expect(rows).toHaveLength(1);
    expect(rows[0].actor).toBe(OWNER_ADMIN_EMAIL);
    expect(rows[0].action).toBe("skill_review");
    expect(rows[0].target).toBe("sk-clean");
    expect(String(rows[0].detail)).toContain("approved");
  });

  it("approve via owner session with dirty code -> 409 scan_findings, still quarantined, no review/audit rows", async () => {
    const db = new FakeD1();
    await seedTenant(db);
    const hubKey = await genHubKey();
    stubRenderScan();
    const env = fakeEnv(db, {
      RENDER_WORKER_URL: RENDER_URL,
      SKILL_SIGN_SECRET: hubKey.privateKeyB64,
      SKILL_SIGN_PUBLIC_KEY: hubKey.publicKeyB64,
    });
    await seedSkill(db, {
      id: "sk-dirty",
      status: "quarantined",
      manifest: validManifest({ name: "dirty-skill", code: "import os\nos.system('id')" }),
    });
    const token = await seedAdminSession(db, OWNER_ADMIN_EMAIL, 1);
    const res = await callHub(
      db,
      "POST",
      "/api/skills/review",
      { skill_id: "sk-dirty", decision: "approved", reason: "looks fine" },
      { cookie: `lic_session=${token}`, env },
    );
    expect(res.status).toBe(409);
    expect(res.body.error).toBe("scan_findings");
    const row = await db
      .prepare("SELECT status FROM global_skills WHERE id = ?")
      .bind("sk-dirty")
      .first<{ status: string }>();
    expect(row?.status).toBe("quarantined");
    const reviews = await db
      .prepare("SELECT COUNT(*) AS n FROM skill_reviews WHERE skill_id = ?")
      .bind("sk-dirty")
      .first<{ n: number }>();
    expect(reviews?.n).toBe(0);
    expect(await auditRows(db)).toHaveLength(0);
  });

  it("approve via owner session with code + Render unset -> 503 scan_unavailable, still quarantined", async () => {
    const db = new FakeD1();
    await seedTenant(db);
    const hubKey = await genHubKey();
    const env = fakeEnv(db, {
      SKILL_SIGN_SECRET: hubKey.privateKeyB64,
      SKILL_SIGN_PUBLIC_KEY: hubKey.publicKeyB64,
    });
    await seedSkill(db, {
      id: "sk-code",
      status: "quarantined",
      manifest: validManifest({ name: "code-skill", code: "x = 1 + 1" }),
    });
    const token = await seedAdminSession(db, OWNER_ADMIN_EMAIL, 1);
    const res = await callHub(
      db,
      "POST",
      "/api/skills/review",
      { skill_id: "sk-code", decision: "approved", reason: "ok" },
      { cookie: `lic_session=${token}`, env },
    );
    expect(res.status).toBe(503);
    expect(res.body.error).toBe("scan_unavailable");
    const row = await db
      .prepare("SELECT status FROM global_skills WHERE id = ?")
      .bind("sk-code")
      .first<{ status: string }>();
    expect(row?.status).toBe("quarantined");
  });
});

describe("Slice 1 backups — session passes the gate (B2 unconfigured -> 503, not 401)", () => {
  it("backup create via owner session -> 503 b2_not_configured, no audit row on failure", async () => {
    const db = new FakeD1();
    await seedTenant(db);
    const token = await seedAdminSession(db, OWNER_ADMIN_EMAIL, 1);
    const res = await callHub(
      db,
      "POST",
      "/api/billing/admin/backup",
      { tenant_id: "t-admin" },
      { cookie: `lic_session=${token}` },
    );
    expect(res.status).toBe(503);
    expect(res.body.error).toBe("b2_not_configured");
    expect(await auditRows(db)).toHaveLength(0);
  });

  it("restore-test via owner session with B2 unconfigured -> 503 b2_not_configured (B2 check precedes the lookup)", async () => {
    const db = new FakeD1();
    await seedTenant(db);
    const token = await seedAdminSession(db, OWNER_ADMIN_EMAIL, 1);
    const res = await callHub(
      db,
      "POST",
      "/api/billing/admin/backup/restore-test",
      { backup_id: "bk-nope" },
      { cookie: `lic_session=${token}` },
    );
    expect(res.status).toBe(503);
    expect(res.body.error).toBe("b2_not_configured");
  });
});

describe("Slice 1 /admin page — new sections + fixed Gemini label", () => {
  it("dashboard HTML has Payments / Skills queue / Launch gates / Backups / Billing settings / Telemetry and the corrected label", () => {
    const html = adminDashboardPage(OWNER_ADMIN_EMAIL);
    for (const heading of [
      "Payments — pending UPI",
      "Skills — review queue",
      "Launch gates",
      "Backups",
      "Billing settings",
      "Telemetry",
    ]) {
      expect(html).toContain(heading);
    }
    expect(html).toContain("Owner tenant Gemini key (BYOK)");
    expect(html).not.toContain("Founder Gemini key (set/replace");
    expect(html).not.toContain("x-admin-token APIs se chalte hain");
    // The Worker-secret row label stays (it is correct — founder keys
    // ARE Worker secrets); only the set/replace label was wrong.
    expect(html).toContain("Founder Gemini key (Worker secret)");
  });
});
