/**
 * Admin panel hub v43 tests — owner-only gate + tabs + Profile tab +
 * zero JS dialogs.
 *
 * Gate: /admin no-session -> 302 /licence/login; non-owner session ->
 * generic 404 ("Page not found", no admin wording, no owner email);
 * owner session -> dashboard. Panel APIs (/api/admin/*, the session-gated
 * /api/billing/admin/*, /api/skills/review, /api/admin/train,
 * /api/main/run) return 404 {"error":"not_found"} for anyone without the
 * owner session — the same shape as an unknown route. Machine-only
 * routes (x-admin-token / x-internal-secret / x-cron-secret) keep 401.
 * Profile tab: GET /api/admin/profile returns the owner account.
 * UI: the dashboard has 10 lazy tabs, the in-page confirm modal, a toast,
 * and NO confirm()/prompt() anywhere in admin.ts (the Jarvis WebView
 * silently blocks JS dialogs — that is why no admin action ever ran).
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { FakeD1 } from "./fake-d1";
import { handleRequest, type Env } from "../src/hub";
import { OWNER_ADMIN_EMAIL, adminDashboardPage } from "../src/admin";
import { siteShell } from "../src/site";
import { newSessionToken } from "../src/licence-web";

const FIXED_NOW = Date.UTC(2026, 11, 23, 18, 0, 0);

function fakeEnv(db: FakeD1, overrides: Partial<Env> = {}): Env {
  return {
    DB: db as unknown as D1Database,
    INTERNAL_SECRET: "test-internal",
    CRON_SECRET: "test-cron",
    LLM_ADMIN_TOKEN: "test-admin",
    KEY_ENC_SECRET: "dGVzdC1rZXktZW5jLXNlY3JldA==",
    ...overrides,
  } as unknown as Env;
}

async function callHub(
  db: FakeD1,
  method: string,
  path: string,
  body: unknown = null,
  headers: Record<string, string> = {},
): Promise<{ status: number; body: Record<string, any>; text: string; headers: Headers }> {
  const res = await handleRequest(
    new Request(`https://hub${path}`, {
      method,
      headers: { "Content-Type": "application/json", ...headers },
      body: body === null ? null : JSON.stringify(body),
    }),
    fakeEnv(db),
  );
  const text = await res.text();
  let parsed: Record<string, any> = {};
  try {
    parsed = JSON.parse(text) as Record<string, any>;
  } catch {
    parsed = {};
  }
  return { status: res.status, body: parsed, text, headers: res.headers };
}

async function seedAdminSession(db: FakeD1, email: string, isAdmin = 0): Promise<{ token: string }> {
  await db
    .prepare("INSERT INTO licence_web_users (email, email_verified, is_admin, created_at, last_login_at) VALUES (?, ?, ?, ?, ?)")
    .bind(email, 1, isAdmin, FIXED_NOW, FIXED_NOW)
    .run();
  const { token, tokenHash } = await newSessionToken();
  const nowMs = Date.now();
  await db
    .prepare("INSERT INTO licence_web_sessions (token_hash, email, created_at, expires_at, last_seen_at) VALUES (?, ?, ?, ?, ?)")
    .bind(tokenHash, email, nowMs, nowMs + 30 * 24 * 60 * 60_000, nowMs)
    .run();
  return { token };
}

async function seedTenant(db: FakeD1, id: string, plan = "pro", ownerEmail?: string): Promise<void> {
  await db
    .prepare(
      "INSERT INTO tenants (id, owner_email, plan_tier, billing_mode, gemini_key_enc, pii_consent, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(id, ownerEmail ?? `${id}@example.com`, plan, "byok", null, 0, FIXED_NOW)
    .run();
}

const ownerCookie = (token: string) => ({ cookie: `lic_session=${token}` });

describe("v43 owner-only gate: /admin page", () => {
  it("no session -> 302 /licence/login, no-store, no admin page", async () => {
    const db = new FakeD1();
    const res = await callHub(db, "GET", "/admin");
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("/licence/login?next=/admin");
    expect(res.headers.get("cache-control")).toBe("no-store");
  });

  it("non-owner session -> generic 404, no admin wording, no owner email", async () => {
    const db = new FakeD1();
    const { token } = await seedAdminSession(db, "someone-else@example.com", 0);
    const res = await callHub(db, "GET", "/admin", null, ownerCookie(token));
    expect(res.status).toBe(404);
    expect(res.text).toBe("Page not found");
    expect(res.text).not.toContain("Admin");
    expect(res.text).not.toContain(OWNER_ADMIN_EMAIL);
  });

  it("owner session -> 200 dashboard with tabs + Profile tab", async () => {
    const db = new FakeD1();
    const { token } = await seedAdminSession(db, OWNER_ADMIN_EMAIL, 0);
    const res = await callHub(db, "GET", "/admin", null, ownerCookie(token));
    expect(res.status).toBe(200);
    expect(res.text).toContain("Admin console");
    expect(res.text).toContain('id="tab-overview"');
    expect(res.text).toContain('id="tab-profile"');
    expect(res.text).toContain('id="sec-profile"');
  });
});

describe("v43 owner-only gate: /licence/admin page", () => {
  it("no session -> 302 /licence/login", async () => {
    const db = new FakeD1();
    const res = await callHub(db, "GET", "/licence/admin");
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("/licence/login");
  });

  it("non-owner session -> generic 404", async () => {
    const db = new FakeD1();
    const { token } = await seedAdminSession(db, "someone-else@example.com", 0);
    const res = await callHub(db, "GET", "/licence/admin", null, ownerCookie(token));
    expect(res.status).toBe(404);
    expect(res.text).toBe("Page not found");
  });
});

describe("v43 owner-only gate: panel APIs return 404 not_found", () => {
  const panelRoutes: Array<[string, string, unknown]> = [
    ["GET", "/api/admin/overview", null],
    ["GET", "/api/admin/keys", null],
    ["GET", "/api/admin/profile", null],
    ["GET", "/api/admin/skills/pending", null],
    ["GET", "/api/admin/diagnostics", null],
    ["GET", "/api/admin/traces", null],
    ["GET", "/api/admin/audit", null],
    ["GET", "/api/billing/admin/pending", null],
    ["GET", "/api/billing/admin/telemetry", null],
    ["POST", "/api/admin/train", { tenant_id: "t-1", instructions: [] }],
    ["POST", "/api/admin/fcm/test", {}],
    ["POST", "/api/skills/review", { skill_id: "s-1", action: "approve" }],
    ["POST", "/api/main/run", { tenant_id: "t-1", ask: "x", repo: "a/b" }],
  ];

  it("signed-out caller gets 404 not_found on every panel API", async () => {
    const db = new FakeD1();
    for (const [method, path, body] of panelRoutes) {
      const res = await callHub(db, method, path, body);
      expect(res.status, path).toBe(404);
      expect(res.body.error, path).toBe("not_found");
      expect(res.body.detail, path).toBeUndefined();
    }
  });

  it("signed-in non-owner gets 404 not_found on every panel API", async () => {
    const db = new FakeD1();
    const { token } = await seedAdminSession(db, "someone-else@example.com", 0);
    for (const [method, path, body] of panelRoutes) {
      const res = await callHub(db, method, path, body, ownerCookie(token));
      expect(res.status, path).toBe(404);
      expect(res.body.error, path).toBe("not_found");
    }
  });
});

describe("v43 machine-only routes keep their 401s", () => {
  it("ratelimit-probe (token only) and fcm/send (internal secret) still 401", async () => {
    const db = new FakeD1();
    const probe = await callHub(db, "POST", "/api/admin/ratelimit-probe", { route: "skills", identifier: "t-1" });
    expect(probe.status).toBe(401);
    expect(probe.body.error).toBe("unauthorized");
    const fcm = await callHub(db, "POST", "/api/fcm/send", { tenant_id: "t-1", title: "x", body: "y" });
    expect(fcm.status).toBe(401);
    expect(fcm.body.error).toBe("unauthorized");
  });
});

describe("v43 Profile tab: GET /api/admin/profile", () => {
  it("owner gets email + tenant + masked licence + devices + session expiry", async () => {
    const db = new FakeD1();
    await seedTenant(db, "t-admin", "pro", OWNER_ADMIN_EMAIL);
    await db
      .prepare("INSERT INTO licences (key, user_id, device_id, status, created_at) VALUES (?, ?, ?, ?, ?)")
      .bind("JARVIS-AAAA-BBBB-CCCC-DDDD", OWNER_ADMIN_EMAIL, null, "active", FIXED_NOW)
      .run();
    await db
      .prepare("INSERT INTO devices (device_id, tenant_id, public_key, paired_at, last_seen, enabled) VALUES (?, ?, ?, ?, ?, ?)")
      .bind("dev-1", "t-admin", "pub", FIXED_NOW, FIXED_NOW, 1)
      .run();
    const { token } = await seedAdminSession(db, OWNER_ADMIN_EMAIL, 0);
    const res = await callHub(db, "GET", "/api/admin/profile", null, ownerCookie(token));
    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);
    expect(res.body.email).toBe(OWNER_ADMIN_EMAIL);
    expect(res.body.is_admin).toBe(true);
    expect(res.body.tenant.id).toBe("t-admin");
    expect(res.body.tenant.plan_tier).toBe("pro");
    expect(res.body.licence.status).toBe("active");
    expect(res.body.licence.key_masked).toContain("•");
    expect(res.body.licence.key_masked).not.toContain("JARVIS-AAAA-BBBB-CCCC-DDDD");
    expect(res.body.devices.count).toBe(1);
    expect(res.body.devices.recent[0].device_id).toBe("dev-1");
    expect(typeof res.body.session.expires_at).toBe("number");
    expect(res.body.session.expires_at).toBeGreaterThan(Date.now());
  });

  it("non-owner gets 404 not_found (never the profile)", async () => {
    const db = new FakeD1();
    const { token } = await seedAdminSession(db, "someone-else@example.com", 0);
    const res = await callHub(db, "GET", "/api/admin/profile", null, ownerCookie(token));
    expect(res.status).toBe(404);
    expect(res.body.error).toBe("not_found");
  });
});

describe("v43 Admin nav link is owner-only", () => {
  it("siteShell hides the Admin link by default; adminShell shows it", () => {
    const pub = siteShell("Home", "<p>hi</p>");
    expect(pub).not.toContain('href="/admin"');
    const dash = adminDashboardPage(OWNER_ADMIN_EMAIL);
    expect(dash).toContain('href="/admin"');
  });

  it("/licence/dashboard shows the Admin console link only for the owner", async () => {
    const db = new FakeD1();
    const { token: ownerToken } = await seedAdminSession(db, OWNER_ADMIN_EMAIL, 0);
    const owner = await callHub(db, "GET", "/licence/dashboard", null, ownerCookie(ownerToken));
    expect(owner.status).toBe(200);
    expect(owner.text).toContain('href="/admin"');
    const { token: otherToken } = await seedAdminSession(db, "someone-else@example.com", 0);
    const other = await callHub(db, "GET", "/licence/dashboard", null, ownerCookie(otherToken));
    expect(other.status).toBe(200);
    expect(other.text).not.toContain('href="/admin"');
  });
});

describe("v43 dashboard: 10 lazy tabs + modal + toast, zero JS dialogs", () => {
  it("admin.ts has no confirm()/prompt()/alert() calls", () => {
    const src = readFileSync(new URL("../src/admin.ts", import.meta.url), "utf-8");
    expect(src).not.toContain("confirm(");
    expect(src).not.toContain("prompt(");
    expect(src).not.toContain("alert(");
    expect(src).toContain("askConfirm");
    expect(src).toContain('id="confirmModal"');
    expect(src).toContain('id="toast"');
  });

  it("dashboard has 10 tab buttons + 10 panes + lazy loading (no 16-fetch storm)", () => {
    const dash = adminDashboardPage(OWNER_ADMIN_EMAIL);
    for (const tab of ["overview", "profile", "training", "skills", "releases", "billing", "jobs", "keys", "system", "users"]) {
      expect(dash).toContain(`data-tab="${tab}"`);
      expect(dash).toContain(`id="tab-${tab}"`);
    }
    expect(dash).toContain("showTab");
    expect(dash).toContain("TAB_LOADERS");
    expect(dash).toContain("ensureOverview");
    expect(dash).not.toContain(
      "loadPayments();loadSkillsQueue();loadCatalog();loadReleases();loadTrainPatterns();loadTrainDocs();loadTrainRuns();loadGates();loadBackups();loadBillingSettings();loadTelemetry();loadJobs();loadDiagnostics();loadTraces();loadAudit();",
    );
  });

  it("deep links still map sections to tabs (sec ids + scrollToSection + section param)", () => {
    const dash = adminDashboardPage(OWNER_ADMIN_EMAIL);
    for (const sec of [
      "sec-dashboard", "sec-profile", "sec-keys", "sec-training", "sec-patterns", "sec-docs", "sec-runs",
      "sec-payments", "sec-skills-queue", "sec-catalog", "sec-releases", "sec-gates", "sec-backups",
      "sec-billing", "sec-telemetry", "sec-jobs", "sec-diagnostics", "sec-traces", "sec-audit", "sec-licences",
    ]) {
      expect(dash).toContain(`id="${sec}"`);
    }
    expect(dash).toContain("scrollToSection");
    expect(dash).toContain('get("section")');
    expect(dash).toContain('href="#sec-keys"');
    expect(dash).toContain("SEC_TO_TAB");
  });
});
