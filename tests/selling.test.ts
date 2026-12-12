/**
 * Hub v70 selling launch tests: signup auto-provision, 7-din trial
 * (ek email ek baar), paid grace 3 din, support tickets, plan state,
 * payment_not_ready saaf state, /support + copy sach.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { FakeD1 } from "./fake-d1";
import { handleRequest, type Env } from "../src/hub";
import { resetRateLimitFallback } from "../src/ratelimit";
import { hashSessionToken } from "../src/licence-web";
import {
  createSupportTicket,
  decideSupportTicket,
  ensureTenantForEmail,
  getPlanState,
  listSupportTickets,
  startProTrial,
} from "../src/selling";
import { runBillingSweeps } from "../src/billing";
import { landingPage, pricingPage, refundPage, supportPage } from "../src/site";

beforeEach(() => {
  resetRateLimitFallback();
  vi.unstubAllGlobals();
});

function fakeEnv(db: FakeD1): Env {
  return {
    JARVIS_HUB: {
      idFromName: (name: string) => ({ name }),
      get: () => ({ fetch: async () => new Response(JSON.stringify({ ok: true }), { status: 200 }) }),
    } as unknown as DurableObjectNamespace,
    DB: db as unknown as D1Database,
    INTERNAL_SECRET: "test-internal",
    CRON_SECRET: "test-cron",
    LLM_ADMIN_TOKEN: "test-admin",
  } as Env;
}

async function seedSession(db: FakeD1, email: string, isAdmin = 0): Promise<string> {
  const token = `tok-${email}`;
  await db
    .prepare("INSERT INTO licence_web_users (email, email_verified, created_at, last_login_at, is_admin) VALUES (?, ?, ?, ?, ?)")
    .bind(email, 1, Date.now(), Date.now(), isAdmin)
    .run();
  await db
    .prepare("INSERT INTO licence_web_sessions (token_hash, email, created_at, expires_at, last_seen_at) VALUES (?, ?, ?, ?, ?)")
    .bind(await hashSessionToken(token), email, Date.now(), Date.now() + 86400000, Date.now())
    .run();
  return `lic_session=${token}`;
}

async function call(
  db: FakeD1,
  method: string,
  path: string,
  cookie?: string,
  body?: unknown,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const res = await handleRequest(
    new Request(`https://hub.test${path}`, {
      method,
      headers: {
        "Content-Type": "application/json",
        ...(cookie ? { cookie } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
    fakeEnv(db),
    { waitUntil: () => {} },
  );
  return { status: res.status, body: (await res.json().catch(() => ({}))) as Record<string, unknown> };
}

describe("ensureTenantForEmail (signup auto-provision)", () => {
  it("naya verified email -> Free tenant, dobara wahi tenant", async () => {
    const db = new FakeD1();
    const a = await ensureTenantForEmail(db, "Naya@Example.com");
    expect(a?.created).toBe(true);
    expect(a?.tenant.plan_tier).toBe("free");
    expect(a?.tenant.email_verified).toBe(1);
    const b = await ensureTenantForEmail(db, "naya@example.com");
    expect(b?.created).toBe(false);
    expect(b?.tenant.id).toBe(a?.tenant.id);
  });

  it("bina email ke null — bare claim par tenant nahi", async () => {
    const db = new FakeD1();
    expect(await ensureTenantForEmail(db, "not-an-email")).toBeNull();
  });
});

describe("7-din Pro trial", () => {
  it("trial shuru, plan pro, dobara mana (ek email ek trial)", async () => {
    const db = new FakeD1();
    const { tenant } = (await ensureTenantForEmail(db, "trial@example.com"))!;
    const now = Date.now();
    const r = await startProTrial(db, tenant, now);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(Date.parse(r.expires_at) - now).toBe(7 * 24 * 60 * 60 * 1000);
    }
    const t = await db.prepare("SELECT plan_tier FROM tenants WHERE id = ?").bind(tenant.id).first<{ plan_tier: string }>();
    expect(t?.plan_tier).toBe("pro");
    const again = await startProTrial(db, tenant, now);
    expect(again).toEqual({ ok: false, error: "trial_already_used" });
    const state = await getPlanState(db, tenant, now);
    expect(state.state).toBe("trial");
    expect(state.trial_eligible).toBe(false);
    expect(state.vpa_configured).toBe(false);
    expect(state.payment_detail).toContain("mat bhejo");
  });

  it("trial expiry par sweep Free kar deta hai, grace nahi", async () => {
    const db = new FakeD1();
    const { tenant } = (await ensureTenantForEmail(db, "trial2@example.com"))!;
    const r = await startProTrial(db, tenant, Date.now() - 8 * 24 * 60 * 60 * 1000);
    expect(r.ok).toBe(true);
    const sweep = await runBillingSweeps(db, Date.now());
    expect(sweep.expired_active).toBe(1);
    const t = await db.prepare("SELECT plan_tier FROM tenants WHERE id = ?").bind(tenant.id).first<{ plan_tier: string }>();
    expect(t?.plan_tier).toBe("free");
  });
});

describe("paid grace 3 din", () => {
  it("expiry ke baad grace, 3 din baad Free", async () => {
    const db = new FakeD1();
    const { tenant } = (await ensureTenantForEmail(db, "paid@example.com"))!;
    const now = Date.now();
    await db
      .prepare(
        "INSERT INTO subscriptions (id, tenant_id, plan_tier, billing_period, amount_paise, status, starts_at, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
      )
      .bind("sub-paid", tenant.id, "pro", "monthly", 99900, "active", new Date(now - 86400000).toISOString(), new Date(now - 1000).toISOString(), new Date(now - 86400000).toISOString())
      .run();
    await db.prepare("UPDATE tenants SET plan_tier = ? WHERE id = ?").bind("pro", tenant.id).run();
    await runBillingSweeps(db, now);
    let sub = await db.prepare("SELECT status FROM subscriptions WHERE id = ?").bind("sub-paid").first<{ status: string }>();
    expect(sub?.status).toBe("grace");
    let t = await db.prepare("SELECT plan_tier FROM tenants WHERE id = ?").bind(tenant.id).first<{ plan_tier: string }>();
    expect(t?.plan_tier).toBe("pro");
    const state = await getPlanState(db, { ...tenant, plan_tier: "pro" }, now);
    expect(state.state).toBe("grace");
    expect(state.grace_until).toBeTruthy();
    await runBillingSweeps(db, now + 4 * 24 * 60 * 60 * 1000);
    sub = await db.prepare("SELECT status FROM subscriptions WHERE id = ?").bind("sub-paid").first<{ status: string }>();
    expect(sub?.status).toBe("expired");
    t = await db.prepare("SELECT plan_tier FROM tenants WHERE id = ?").bind(tenant.id).first<{ plan_tier: string }>();
    expect(t?.plan_tier).toBe("free");
  });
});

describe("support tickets", () => {
  it("banao, list, resolve; galat category/lamba message mana", async () => {
    const db = new FakeD1();
    const ok = await createSupportTicket(db, "u@example.com", "billing", "Trial nahi chala");
    expect(ok.ok).toBe(true);
    expect((await createSupportTicket(db, "u@example.com", "hack", "x")).ok).toBe(false);
    expect((await createSupportTicket(db, "u@example.com", "app", "  ")).ok).toBe(false);
    expect((await createSupportTicket(db, "u@example.com", "app", "x".repeat(2001))).ok).toBe(false);
    const mine = await listSupportTickets(db, { email: "u@example.com" });
    expect(mine.length).toBe(1);
    if (ok.ok) {
      expect((await decideSupportTicket(db, ok.ticket_id, "resolved", "Trial chalu kar diya")).ok).toBe(true);
      const after = await listSupportTickets(db, {});
      expect(after[0].status).toBe("resolved");
      expect(after[0].admin_note).toContain("Trial");
    }
    expect((await decideSupportTicket(db, "sup-nope", "resolved", null)).ok).toBe(false);
  });
});

describe("hub routes v70", () => {
  it("state + trial + support session se; bina session mana", async () => {
    const db = new FakeD1();
    const cookie = await seedSession(db, "route@example.com");
    const state = await call(db, "GET", "/api/billing/web/state", cookie);
    expect(state.status).toBe(200);
    expect((state.body.plan as Record<string, unknown>).state).toBe("free");
    const trial = await call(db, "POST", "/api/billing/web/trial", cookie, {});
    expect(trial.status).toBe(200);
    expect(trial.body.state).toBe("trial");
    const again = await call(db, "POST", "/api/billing/web/trial", cookie, {});
    expect(again.status).toBe(409);
    expect(again.body.error).toBe("trial_already_used");
    const ticket = await call(db, "POST", "/api/support/ticket", cookie, { category: "app", message: "Mic nahi chala" });
    expect(ticket.status).toBe(200);
    const mine = await call(db, "GET", "/api/support/mine", cookie);
    expect((mine.body.tickets as unknown[]).length).toBe(1);
    expect((await call(db, "GET", "/api/billing/web/state")).status).toBe(401);
    expect((await call(db, "POST", "/api/support/ticket", undefined, { category: "app", message: "x" })).status).toBe(401);
  });

  it("admin support/users sirf owner; non-owner 404", async () => {
    const db = new FakeD1();
    const userCookie = await seedSession(db, "aam@example.com");
    await call(db, "POST", "/api/support/ticket", userCookie, { category: "other", message: "Namaste" });
    expect((await call(db, "GET", "/api/admin/support", userCookie)).status).toBe(404);
    expect((await call(db, "GET", "/api/admin/users", userCookie)).status).toBe(404);
    const ownerCookie = await seedSession(db, "flipify.com@gmail.com", 1);
    const list = await call(db, "GET", "/api/admin/support", ownerCookie);
    expect(list.status).toBe(200);
    expect((list.body.tickets as unknown[]).length).toBe(1);
    const users = await call(db, "GET", "/api/admin/users", ownerCookie);
    expect(users.status).toBe(200);
    expect((users.body.users as Array<Record<string, unknown>>).some((u) => u.email === "aam@example.com")).toBe(true);
  });

  it("VPA na ho to subscribe payment_not_ready, fake success nahi", async () => {
    const db = new FakeD1();
    const cookie = await seedSession(db, "buy@example.com");
    const res = await call(db, "POST", "/api/billing/web/subscribe", cookie, { plan_tier: "pro", billing_period: "monthly" });
    expect(res.status).toBe(503);
    expect(res.body.error).toBe("payment_not_ready");
    expect(String(res.body.detail)).toContain("mat bhejo");
  });
});

describe("selling surface copy sach", () => {
  it("landing/pricing/support/refund", () => {
    expect(landingPage(null)).toContain("45 skills");
    expect(landingPage(null)).not.toContain("34 skills");
    expect(landingPage(null)).toContain("7-day free trial");
    expect(pricingPage()).toContain("Start 7-day free Pro trial");
    expect(pricingPage()).toContain("₹999");
    expect(supportPage()).toContain("Kabhi mat bhejo");
    expect(supportPage()).toContain("/api/support/ticket");
    expect(refundPage()).toContain("7-day refund");
  });
});
