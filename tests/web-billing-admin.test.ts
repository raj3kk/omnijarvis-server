/**
 * Hub v38 tests — admin/licence sign-in loop + web buy flow.
 *
 * R1 (sign-in loop): browsers heuristically cached the /licence/dashboard
 * 302 and the /admin login page because the hub sent NO Cache-Control —
 * after signing in, the user kept seeing the cached login page / cached
 * redirect even though a valid session existed in D1. Every session-gated
 * page and the dashboard 302 now carry `Cache-Control: no-store`, and
 * /licence/login redirects an already-signed-in visitor to the dashboard.
 *
 * R3 (buy flow): the pricing page had no buy action at all ("Get Pro" /
 * "Get Business" linked to /download) and the only subscribe API was
 * device-authenticated. POST /api/billing/web/subscribe + POST
 * /api/billing/web/utr are the session-authenticated web path; the
 * pricing page now has real Buy buttons with a UPI link + UTR form.
 */
import { describe, expect, it, vi, beforeEach } from "vitest";
import { FakeD1 } from "./fake-d1";
import { handleRequest, type Env } from "../src/hub";
import { resetRateLimitFallback } from "../src/ratelimit";
import { newSessionToken } from "../src/licence-web";

const NOW = Date.UTC(2026, 11, 22, 12, 0, 0);
const OWNER = "flipify.com@gmail.com";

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
    RESEND_API_KEY: "test-resend",
    LICENCE_ADMIN_TOKEN: "test-licence-admin",
    LICENCE_WORKER_URL: "https://licence-worker.test",
    ...overrides,
  };
}

type CallResult = { status: number; body: Record<string, unknown>; headers: Headers; text: string };

async function call(
  db: FakeD1,
  method: string,
  path: string,
  body?: unknown,
  headers: Record<string, string> = {},
): Promise<CallResult> {
  const res = await handleRequest(
    new Request(`https://hub.test${path}`, {
      method,
      headers: { "Content-Type": "application/json", ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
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

/** A valid licence-web session for `email`, returned as a Cookie header value. */
async function seedSession(db: FakeD1, email: string): Promise<string> {
  const { token, tokenHash } = await newSessionToken();
  await db
    .prepare("INSERT INTO licence_web_sessions (token_hash, email, created_at, expires_at, last_seen_at) VALUES (?, ?, ?, ?, ?)")
    .bind(tokenHash, email, NOW, NOW + 30 * 24 * 3600 * 1000, NOW)
    .run();
  await db
    .prepare("INSERT INTO licence_web_users (email, email_verified, is_admin, created_at, last_login_at) VALUES (?, ?, ?, ?, ?)")
    .bind(email, 1, email === OWNER ? 1 : 0, NOW, NOW)
    .run();
  return `lic_session=${token}`;
}

async function seedTenant(db: FakeD1, id: string, email: string, verified = 1): Promise<void> {
  await db
    .prepare("INSERT INTO tenants (id, owner_email, plan_tier, billing_mode, gemini_key_enc, pii_consent, email_verified, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
    .bind(id, email, "pro", "byok", null, 0, verified, NOW)
    .run();
}

async function setVpa(db: FakeD1, vpa = "admin@okhdfc"): Promise<void> {
  await db
    .prepare("INSERT INTO admin_settings (key, value, updated_at) VALUES (?, ?, ?)")
    .bind("upi_vpa", vpa, new Date(NOW).toISOString())
    .run();
}

describe("R1 — session-gated pages are never cached", () => {
  it("GET /admin without a session 302s to /licence/login with Cache-Control: no-store (hub v43: no admin login page)", async () => {
    const db = new FakeD1();
    const r = await call(db, "GET", "/admin");
    expect(r.status).toBe(302);
    expect(r.headers.get("location")).toBe("/licence/login?next=/admin");
    expect(r.headers.get("cache-control")).toBe("no-store");
  });

  it("GET /admin with an admin session returns the dashboard (not the login page) with no-store", async () => {
    const db = new FakeD1();
    const cookie = await seedSession(db, OWNER);
    const r = await call(db, "GET", "/admin", undefined, { cookie });
    expect(r.status).toBe(200);
    expect(r.text).toContain("Admin Dashboard");
    expect(r.text).toContain(OWNER);
    expect(r.text).not.toContain("Admin login");
    expect(r.headers.get("cache-control")).toBe("no-store");
  });

  it("GET /licence/dashboard without a session 302s to /licence/login with no-store (never cached)", async () => {
    const db = new FakeD1();
    const r = await call(db, "GET", "/licence/dashboard");
    expect(r.status).toBe(302);
    expect(r.headers.get("location")).toBe("/licence/login");
    expect(r.headers.get("cache-control")).toBe("no-store");
  });

  it("GET /licence/dashboard with a session returns the dashboard with no-store", async () => {
    const db = new FakeD1();
    const cookie = await seedSession(db, OWNER);
    const r = await call(db, "GET", "/licence/dashboard", undefined, { cookie });
    expect(r.status).toBe(200);
    expect(r.headers.get("cache-control")).toBe("no-store");
  });

  it("GET /licence/login with a valid session redirects to /licence/dashboard (no second sign-in)", async () => {
    const db = new FakeD1();
    const cookie = await seedSession(db, OWNER);
    const r = await call(db, "GET", "/licence/login", undefined, { cookie });
    expect(r.status).toBe(302);
    expect(r.headers.get("location")).toBe("/licence/dashboard");
    expect(r.headers.get("cache-control")).toBe("no-store");
  });

  it("GET /licence/login without a session returns the login page with no-store", async () => {
    const db = new FakeD1();
    const r = await call(db, "GET", "/licence/login");
    expect(r.status).toBe(200);
    expect(r.headers.get("cache-control")).toBe("no-store");
  });

  it("GET /api/licence-web/me with a session returns ok + no-store", async () => {
    const db = new FakeD1();
    const cookie = await seedSession(db, OWNER);
    const r = await call(db, "GET", "/api/licence-web/me", undefined, { cookie });
    expect(r.status).toBe(200);
    expect(r.body.ok).toBe(true);
    expect(r.body.email).toBe(OWNER);
    expect(r.headers.get("cache-control")).toBe("no-store");
  });
});

describe("R3 — web buy flow (session-authenticated)", () => {
  it("subscribe without a session is 401", async () => {
    const db = new FakeD1();
    const r = await call(db, "POST", "/api/billing/web/subscribe", { plan_tier: "pro", billing_period: "monthly" });
    expect(r.status).toBe(401);
  });

  it("subscribe without a configured UPI VPA is 503 payment_not_ready with saaf detail (hub v70)", async () => {
    const db = new FakeD1();
    const cookie = await seedSession(db, OWNER);
    await seedTenant(db, "lic-1", OWNER);
    const r = await call(db, "POST", "/api/billing/web/subscribe", { plan_tier: "pro", billing_period: "monthly" }, { cookie });
    expect(r.status).toBe(503);
    expect(r.body.error).toBe("payment_not_ready");
    expect(String(r.body.detail ?? "")).toContain("mat bhejo");
  });

  it("subscribe with a session + VPA creates a pending subscription with a UPI link", async () => {
    const db = new FakeD1();
    const cookie = await seedSession(db, OWNER);
    await seedTenant(db, "lic-1", OWNER);
    await setVpa(db);
    const r = await call(db, "POST", "/api/billing/web/subscribe", { plan_tier: "pro", billing_period: "monthly" }, { cookie });
    expect(r.status).toBe(200);
    expect(r.body.ok).toBe(true);
    expect(r.body.plan_tier).toBe("pro");
    expect(r.body.billing_period).toBe("monthly");
    expect(r.body.amount_paise).toBe(99900);
    expect(r.body.status).toBe("pending_payment");
    expect(String(r.body.upi_link ?? "")).toBe("upi://pay?pa=admin%40okhdfc&am=999&cu=INR&tn=OmniJarvis%20pro%20monthly");
    expect(typeof r.body.subscription_id).toBe("string");
    expect(typeof r.body.utr_expires_at).toBe("string");
  });

  it("subscribe with an annual plan charges 11x monthly", async () => {
    const db = new FakeD1();
    const cookie = await seedSession(db, OWNER);
    await seedTenant(db, "lic-1", OWNER);
    await setVpa(db);
    const r = await call(db, "POST", "/api/billing/web/subscribe", { plan_tier: "business", billing_period: "annual" }, { cookie });
    expect(r.status).toBe(200);
    expect(r.body.amount_paise).toBe(3298900);
    expect(String(r.body.upi_link ?? "")).toContain("am=32989");
  });

  it("a second subscribe while one is open is 409 subscription_exists", async () => {
    const db = new FakeD1();
    const cookie = await seedSession(db, OWNER);
    await seedTenant(db, "lic-1", OWNER);
    await setVpa(db);
    const first = await call(db, "POST", "/api/billing/web/subscribe", { plan_tier: "pro", billing_period: "monthly" }, { cookie });
    expect(first.status).toBe(200);
    const second = await call(db, "POST", "/api/billing/web/subscribe", { plan_tier: "business", billing_period: "monthly" }, { cookie });
    expect(second.status).toBe(409);
    expect(second.body.error).toBe("subscription_exists");
    expect(second.body.subscription_id).toBe(first.body.subscription_id);
  });

  it("subscribe with a bad plan/period is 400", async () => {
    const db = new FakeD1();
    const cookie = await seedSession(db, OWNER);
    await seedTenant(db, "lic-1", OWNER);
    await setVpa(db);
    const r = await call(db, "POST", "/api/billing/web/subscribe", { plan_tier: "free", billing_period: "monthly" }, { cookie });
    expect(r.status).toBe(400);
    expect(r.body.error).toBe("bad_request");
  });

  it("hub v70: session hi email saboot hai — stale unverified tenant self-heal hokar subscribe chalta hai", async () => {
    const db = new FakeD1();
    const cookie = await seedSession(db, OWNER);
    await seedTenant(db, "lic-1", OWNER, 0);
    await setVpa(db);
    const r = await call(db, "POST", "/api/billing/web/subscribe", { plan_tier: "pro", billing_period: "monthly" }, { cookie });
    expect(r.status).toBe(200);
    const t = await db.prepare("SELECT email_verified FROM tenants WHERE id = ?").bind("lic-1").first<{ email_verified: number }>();
    expect(t?.email_verified).toBe(1);
  });

  it("UTR submit completes the web buy flow end to end", async () => {
    const db = new FakeD1();
    const cookie = await seedSession(db, OWNER);
    await seedTenant(db, "lic-1", OWNER);
    await setVpa(db);
    const sub = await call(db, "POST", "/api/billing/web/subscribe", { plan_tier: "pro", billing_period: "monthly" }, { cookie });
    expect(sub.status).toBe(200);
    const utr = await call(
      db,
      "POST",
      "/api/billing/web/utr",
      { subscription_id: sub.body.subscription_id, utr: "123456789012" },
      { cookie },
    );
    expect(utr.status).toBe(200);
    expect(utr.body.ok).toBe(true);
    expect(utr.body.status).toBe("utr_submitted");
    expect(typeof utr.body.payment_id).toBe("string");
  });

  it("UTR submit with a non-12-digit UTR is 400 invalid_utr", async () => {
    const db = new FakeD1();
    const cookie = await seedSession(db, OWNER);
    await seedTenant(db, "lic-1", OWNER);
    await setVpa(db);
    const sub = await call(db, "POST", "/api/billing/web/subscribe", { plan_tier: "pro", billing_period: "monthly" }, { cookie });
    expect(sub.status).toBe(200);
    const r = await call(db, "POST", "/api/billing/web/utr", { subscription_id: sub.body.subscription_id, utr: "123" }, { cookie });
    expect(r.status).toBe(400);
    expect(r.body.error).toBe("invalid_utr");
  });

  it("UTR submit for another tenant's subscription is 403", async () => {
    const db = new FakeD1();
    const cookieA = await seedSession(db, OWNER);
    await seedTenant(db, "lic-1", OWNER);
    const cookieB = await seedSession(db, "other@example.com");
    await seedTenant(db, "lic-2", "other@example.com");
    await setVpa(db);
    const sub = await call(db, "POST", "/api/billing/web/subscribe", { plan_tier: "pro", billing_period: "monthly" }, { cookie: cookieA });
    expect(sub.status).toBe(200);
    const r = await call(
      db,
      "POST",
      "/api/billing/web/utr",
      { subscription_id: sub.body.subscription_id, utr: "123456789012" },
      { cookie: cookieB },
    );
    expect(r.status).toBe(403);
    expect(r.body.error).toBe("forbidden");
  });

  it("UTR submit without a session is 401", async () => {
    const db = new FakeD1();
    const r = await call(db, "POST", "/api/billing/web/utr", { subscription_id: "sub-x", utr: "123456789012" });
    expect(r.status).toBe(401);
  });
});

describe("R3 — pricing page has a real buy action", () => {
  it("GET /pricing shows Buy Pro / Buy Business buttons + the UPI/UTR flow", async () => {
    const db = new FakeD1();
    const r = await call(db, "GET", "/pricing");
    expect(r.status).toBe(200);
    expect(r.text).toContain("Buy Pro");
    expect(r.text).toContain("Buy Business");
    expect(r.text).toContain("buyPlan('pro')");
    expect(r.text).toContain("buyPlan('business')");
    expect(r.text).toContain("/api/billing/web/subscribe");
    expect(r.text).toContain("/api/billing/web/utr");
    expect(r.text).toContain("buy-utr-input");
    expect(r.text).not.toContain('href="/download">Get Pro');
    expect(r.text).not.toContain('href="/download">Get Business');
  });
});
