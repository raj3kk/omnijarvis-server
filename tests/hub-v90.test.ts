/**
 * Hub v90 — dukaan + stale-copy fix (user order 2026-12-13).
 * Support UPI sach, /licence 45/82, /install guide, receipt (approved
 * payment read-only, tenant-scoped), support SLA, landing Hindi demo.
 * Payment logic achhoota — receipt sirf padhta hai.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { FakeD1 } from "./fake-d1";
import { handleRequest, type Env } from "../src/hub";
import { resetRateLimitFallback } from "../src/ratelimit";
import { hashSessionToken, licenceLandingPage } from "../src/licence-web";
import { installPage, landingPage, pricingPage, supportPage } from "../src/site";
import { getReceipt, listReceipts } from "../src/billing";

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

async function seedSession(db: FakeD1, email: string): Promise<string> {
  const token = `tok-${email}`;
  await db
    .prepare("INSERT INTO licence_web_users (email, email_verified, created_at, last_login_at, is_admin) VALUES (?, ?, ?, ?, ?)")
    .bind(email, 1, Date.now(), Date.now(), 0)
    .run();
  await db
    .prepare("INSERT INTO licence_web_sessions (token_hash, email, created_at, expires_at, last_seen_at) VALUES (?, ?, ?, ?, ?)")
    .bind(await hashSessionToken(token), email, Date.now(), Date.now() + 86400000, Date.now())
    .run();
  return `lic_session=${token}`;
}

async function seedTenantWithPayments(db: FakeD1, email: string, tenantId: string): Promise<void> {
  await db
    .prepare("INSERT INTO tenants (id, owner_email, plan_tier, created_at, email_verified) VALUES (?, ?, ?, ?, ?)")
    .bind(tenantId, email, "pro", Date.now(), 1)
    .run();
  await db
    .prepare("INSERT INTO subscriptions (id, tenant_id, plan_tier, billing_period, amount_paise, status, starts_at, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
    .bind(`sub-${tenantId}`, tenantId, "pro", "monthly", 99900, "active", "2026-12-13T00:00:00.000Z", "2027-01-12T00:00:00.000Z", "2026-12-13T00:00:00.000Z")
    .run();
  // approved -> receipt banti hai
  await db
    .prepare("INSERT INTO payments (id, subscription_id, tenant_id, utr, amount_paise, method, status, decided_by, decided_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
    .bind(`pay-ok-${tenantId}`, `sub-${tenantId}`, tenantId, "123456789012", 99900, "upi", "approved", "admin", "2026-12-13T01:00:00.000Z", "2026-12-13T00:30:00.000Z")
    .run();
  // submitted -> receipt NAHI banti
  await db
    .prepare("INSERT INTO payments (id, subscription_id, tenant_id, utr, amount_paise, method, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
    .bind(`pay-pending-${tenantId}`, `sub-${tenantId}`, tenantId, "210987654321", 99900, "upi", "submitted", "2026-12-13T02:00:00.000Z")
    .run();
}

async function get(db: FakeD1, path: string, cookie?: string): Promise<{ status: number; text: string }> {
  const res = await handleRequest(
    new Request(`https://hub.test${path}`, { method: "GET", headers: cookie ? { cookie } : {} }),
    fakeEnv(db),
    { waitUntil: () => {} },
  );
  return { status: res.status, text: await res.text() };
}

describe("hub v90 stale copy gayab, sach copy aaya", () => {
  it("support: UPI chalu hai + SLA, 'jald chalu hoga' nahi", () => {
    const page = supportPage();
    expect(page).not.toContain("jald chalu hoga");
    expect(page).toContain("UPI payment chalu hai");
    expect(page).toContain("Pro ₹999");
    expect(page).toContain("support SLA");
    expect(page).toContain("1 working day");
  });

  it("licence page: 45/82 skills, 34/71 nahi", () => {
    const page = licenceLandingPage();
    expect(page).toContain("45 skills installed automatically (Pro: all 82)");
    expect(page).not.toContain("34 skills");
    expect(page).not.toContain("all 71");
  });

  it("landing: Hindi demo + imaandaar seema; pricing ek jagah ₹0/₹999/₹2,999", () => {
    const home = landingPage(null);
    expect(home).toContain("Hindi me dekho");
    expect(home).toContain("Imaandaar seema");
    expect(home).toContain("/install");
    for (const page of [home, pricingPage()]) {
      expect(page).toContain("₹0");
      expect(page).toContain("₹999");
      expect(page).toContain("₹2,999");
    }
    expect(pricingPage()).not.toContain("jald chalu hoga");
  });

  it("install guide: over-install, licence, Gemini key — route 200", async () => {
    const page = installPage();
    expect(page).toContain("uninstall KABHI mat karo");
    expect(page).toContain("45 skills");
    expect(page).toContain("Gemini");
    const db = new FakeD1();
    const res = await get(db, "/install");
    expect(res.status).toBe(200);
    expect(res.text).toContain("Install guide");
    const health = await get(db, "/health");
    expect(JSON.parse(health.text).version).toBe("90");
  });
});

describe("hub v90 receipt (approved payment, tenant-scoped)", () => {
  it("listReceipts/getReceipt: sirf approved, dusre tenant ka null", async () => {
    const db = new FakeD1();
    await seedTenantWithPayments(db, "a@example.com", "t-a");
    await seedTenantWithPayments(db, "b@example.com", "t-b");
    const mine = await listReceipts(db, "t-a");
    expect(mine).toHaveLength(1);
    expect(mine[0].amount_rupees).toBe("999.00");
    expect(mine[0].utr).toBe("123456789012");
    expect(mine[0].plan_tier).toBe("pro");
    expect(await getReceipt(db, "t-a", "pay-ok-t-b")).toBeNull();
    expect(await getReceipt(db, "t-a", "pay-pending-t-a")).toBeNull();
    expect(await getReceipt(db, "t-a", "pay-ok-t-a")).not.toBeNull();
  });

  it("API + page: bina login band, apni receipt khule, dusre ki 404", async () => {
    const db = new FakeD1();
    await seedTenantWithPayments(db, "a@example.com", "t-a");
    await seedTenantWithPayments(db, "b@example.com", "t-b");
    const cookie = await seedSession(db, "a@example.com");

    expect((await get(db, "/api/billing/web/receipts")).status).toBe(401);
    const list = await get(db, "/api/billing/web/receipts", cookie);
    expect(list.status).toBe(200);
    const body = JSON.parse(list.text) as { receipts: Array<{ payment_id: string }> };
    expect(body.receipts.map((r) => r.payment_id)).toEqual(["pay-ok-t-a"]);

    expect((await get(db, "/licence/receipt?id=pay-ok-t-a")).status).toBe(302);
    const page = await get(db, "/licence/receipt?id=pay-ok-t-a", cookie);
    expect(page.status).toBe(200);
    expect(page.text).toContain("Payment receipt");
    expect(page.text).toContain("₹999.00");
    expect(page.text).toContain("123456789012");
    expect((await get(db, "/licence/receipt?id=pay-ok-t-b", cookie)).status).toBe(404);
    expect((await get(db, "/licence/receipt?id=pay-pending-t-a", cookie)).status).toBe(404);
  });
});
