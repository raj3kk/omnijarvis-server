/**
 * selling.ts — hub v70 (2.0.0 selling launch): self-serve signup
 * completion + 7-din Pro trial + plan state + support tickets.
 *
 * User faisla 2026-12-12: "Jarvis bechna hai, baaki CEO perspective
 * se karo." Pehle se maujood: passwordless email-code signup/login
 * (licence-web.ts), licence generate, UPI subscribe/UTR/approve
 * (billing.ts), owner-only admin. Ye module woh kami bharta hai:
 *  - verify par tenant auto-provision (web buy tenant_not_found tha)
 *  - 7-din Pro trial, card nahi, ek email par sirf ek baar
 *  - plan state (free/trial/active/grace) ek sachcha jawab
 *  - support ticket (user banaye, owner dekhe/resolve kare)
 * Paisa/PIN hamesha user (SL-1). VPA na ho to payment band aur
 * saaf message — fake success kabhi nahi.
 */
import { d1Batch, getTenantByEmail, insertTrace, type D1Like, type TenantRow } from "./db";
import {
  getAdminSetting,
  getLatestSubscription,
  isoNow,
  ledgerEventStmt,
  newBillingId,
  type SubscriptionRow,
} from "./billing";
import { randomNonceHex } from "./crypto";

export const TRIAL_DAYS = 7;
export const GRACE_DAYS = 3;
export const TRIAL_PERIOD = "trial";

export const PAYMENT_NOT_READY_DETAIL =
  "UPI payment jald chalu hoga — abhi paisa kahin mat bhejo. Free plan aur 7-din Pro trial poora chalu hai.";
export const PAYMENT_READY_DETAIL =
  "UPI se paisa bhejo, 12-digit UTR submit karo — admin approve kare tab plan chalu hoga. Paisa aur PIN hamesha tum khud doge.";

/**
 * Verified email ke liye tenant pakka karo (idempotent). Caller ne
 * email ownership prove ki ho (licence-web code verify / session) —
 * bare email claim par kabhi mat bulao. Naya tenant Free se shuru,
 * email_verified=1 (code hi saboot hai). Purana tenant mile to
 * email_verified theek kar do, plan kabhi mat chhedo.
 */
export async function ensureTenantForEmail(
  db: D1Like,
  emailRaw: string,
): Promise<{ tenant: TenantRow; created: boolean } | null> {
  const email = (emailRaw ?? "").trim().toLowerCase();
  if (!email.includes("@")) return null;
  const existing = await getTenantByEmail(db, email);
  if (existing) {
    if (existing.email_verified !== 1) {
      await db.prepare("UPDATE tenants SET email_verified = ? WHERE id = ?").bind(1, existing.id).run();
      existing.email_verified = 1;
    }
    return { tenant: existing, created: false };
  }
  const tenantId = `lic-${randomNonceHex(8)}`;
  await db
    .prepare(
      "INSERT INTO tenants (id, owner_email, plan_tier, created_at, email_verified) VALUES (?, ?, ?, ?, ?) ON CONFLICT(owner_email) DO NOTHING",
    )
    .bind(tenantId, email, "free", Date.now(), 1)
    .run();
  const winner = await getTenantByEmail(db, email);
  if (!winner) return null;
  const created = winner.id === tenantId;
  if (created) {
    await insertTrace(db, winner.id, "", "tenant_auto_provisioned", { plan_tier: "free", via: "signup_verify" });
  }
  return { tenant: winner, created };
}

export type TrialResult =
  | { ok: true; subscription_id: string; expires_at: string }
  | { ok: false; error: "trial_already_used" | "already_active" | "subscription_open" };

/**
 * 7-din Pro trial shuru karo. Ek tenant = ek trial, hamesha ke liye
 * (purani trial subscription ho to dobara nahi — naya email bana kar
 * abuse rokna licence/disposable-email gate ka kaam hai, ye doosri
 * deewaar hai). Paid plan chalu ho to trial ka matlab nahi. Amount
 * 0, status active — caps/skills Pro wale, sweep expiry par Free.
 */
export async function startProTrial(
  db: D1Like,
  tenant: TenantRow,
  nowMs = Date.now(),
): Promise<TrialResult> {
  const rows = await db
    .prepare(
      "SELECT id, tenant_id, plan_tier, billing_period, amount_paise, status, starts_at, expires_at, created_at FROM subscriptions WHERE tenant_id = ? ORDER BY created_at DESC",
    )
    .bind(tenant.id)
    .all<SubscriptionRow>();
  const subs = rows.results ?? [];
  if (subs.some((s) => s.billing_period === TRIAL_PERIOD)) {
    return { ok: false, error: "trial_already_used" };
  }
  if (subs.some((s) => s.status === "active" || s.status === "grace")) {
    return { ok: false, error: "already_active" };
  }
  if (subs.some((s) => s.status === "pending_payment" || s.status === "utr_submitted")) {
    return { ok: false, error: "subscription_open" };
  }
  const id = newBillingId("sub");
  const startsAt = isoNow(nowMs);
  const expiresAt = isoNow(nowMs + TRIAL_DAYS * 24 * 60 * 60 * 1000);
  await d1Batch(db, [
    db
      .prepare(
        "INSERT INTO subscriptions (id, tenant_id, plan_tier, billing_period, amount_paise, status, starts_at, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
      )
      .bind(id, tenant.id, "pro", TRIAL_PERIOD, 0, "active", startsAt, expiresAt, startsAt),
    db.prepare("UPDATE tenants SET plan_tier = ? WHERE id = ?").bind("pro", tenant.id),
    ledgerEventStmt(
      db,
      tenant.id,
      "trial_started",
      { subscription_id: id, plan_tier: "pro", trial_days: TRIAL_DAYS, expires_at: expiresAt },
      "customer",
      nowMs,
    ),
  ]);
  return { ok: true, subscription_id: id, expires_at: expiresAt };
}

export interface PlanState {
  state: "free" | "trial" | "active" | "grace";
  plan_tier: string;
  expires_at: string | null;
  grace_until: string | null;
  trial_eligible: boolean;
  trial_used: boolean;
  vpa_configured: boolean;
  payment_detail: string;
}

/** Ek sachcha plan jawab — dashboard/app/pricing teeno yahi padhein. */
export async function getPlanState(db: D1Like, tenant: TenantRow, nowMs = Date.now()): Promise<PlanState> {
  const vpa = await getAdminSetting(db, "upi_vpa");
  const rows = await db
    .prepare(
      "SELECT id, tenant_id, plan_tier, billing_period, amount_paise, status, starts_at, expires_at, created_at FROM subscriptions WHERE tenant_id = ? ORDER BY created_at DESC",
    )
    .bind(tenant.id)
    .all<SubscriptionRow>();
  const subs = rows.results ?? [];
  const trialUsed = subs.some((s) => s.billing_period === TRIAL_PERIOD);
  const live = subs.find((s) => s.status === "active" || s.status === "grace") ?? null;
  let state: PlanState["state"] = "free";
  let graceUntil: string | null = null;
  if (live?.status === "grace") {
    state = "grace";
    graceUntil = live.expires_at
      ? isoNow(Date.parse(live.expires_at) + GRACE_DAYS * 24 * 60 * 60 * 1000)
      : null;
  } else if (live && live.billing_period === TRIAL_PERIOD) {
    state = "trial";
  } else if (live) {
    state = "active";
  }
  void nowMs;
  return {
    state,
    plan_tier: live ? live.plan_tier : "free",
    expires_at: live?.expires_at ?? null,
    grace_until: graceUntil,
    trial_eligible: !trialUsed && !live,
    trial_used: trialUsed,
    vpa_configured: !!vpa,
    payment_detail: vpa ? PAYMENT_READY_DETAIL : PAYMENT_NOT_READY_DETAIL,
  };
}

// --- Support tickets -------------------------------------------------
// User login karke ticket banata hai, owner admin tab me dekhta aur
// resolve karta hai. Message me secret likhne ko mana kiya jata hai
// (UI copy); server sirf owner ko dikhata hai, kahin log nahi karta.

export const SUPPORT_CATEGORIES = ["account", "billing", "licence", "app", "other"] as const;
export const SUPPORT_MESSAGE_MAX = 2000;

export interface SupportTicket {
  id: string;
  email: string;
  category: string;
  message: string;
  status: string;
  admin_note: string | null;
  created_at: number;
  decided_at: number | null;
}

export type CreateTicketResult =
  | { ok: true; ticket_id: string }
  | { ok: false; error: "bad_category" | "message_empty" | "message_too_long" };

export async function createSupportTicket(
  db: D1Like,
  email: string,
  category: string,
  message: string,
  nowMs = Date.now(),
): Promise<CreateTicketResult> {
  if (!(SUPPORT_CATEGORIES as readonly string[]).includes(category)) {
    return { ok: false, error: "bad_category" };
  }
  const msg = (message ?? "").trim();
  if (!msg) return { ok: false, error: "message_empty" };
  if (msg.length > SUPPORT_MESSAGE_MAX) return { ok: false, error: "message_too_long" };
  const id = newBillingId("sup");
  await db
    .prepare(
      "INSERT INTO support_tickets (id, email, category, message, status, admin_note, created_at, decided_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(id, email.trim().toLowerCase(), category, msg, "open", null, nowMs, null)
    .run();
  return { ok: true, ticket_id: id };
}

export async function listSupportTickets(
  db: D1Like,
  opts: { email?: string; limit?: number } = {},
): Promise<SupportTicket[]> {
  const limit = Math.min(100, Math.max(1, opts.limit ?? 50));
  const rows = opts.email
    ? await db
        .prepare(
          "SELECT id, email, category, message, status, admin_note, created_at, decided_at FROM support_tickets WHERE email = ? ORDER BY created_at DESC",
        )
        .bind(opts.email.trim().toLowerCase())
        .all<SupportTicket>()
    : await db
        .prepare(
          "SELECT id, email, category, message, status, admin_note, created_at, decided_at FROM support_tickets ORDER BY created_at DESC",
        )
        .bind()
        .all<SupportTicket>();
  return (rows.results ?? []).slice(0, limit);
}

export type DecideTicketResult =
  | { ok: true }
  | { ok: false; error: "ticket_not_found" | "bad_status" };

export async function decideSupportTicket(
  db: D1Like,
  ticketId: string,
  status: string,
  adminNote: string | null,
  nowMs = Date.now(),
): Promise<DecideTicketResult> {
  if (status !== "resolved" && status !== "open") return { ok: false, error: "bad_status" };
  const row = await db
    .prepare("SELECT id FROM support_tickets WHERE id = ?")
    .bind(ticketId)
    .first<{ id: string }>();
  if (!row) return { ok: false, error: "ticket_not_found" };
  await db
    .prepare("UPDATE support_tickets SET status = ?, admin_note = ?, decided_at = ? WHERE id = ?")
    .bind(status, adminNote?.trim() ? adminNote.trim().slice(0, 1000) : null, status === "resolved" ? nowMs : null, ticketId)
    .run();
  return { ok: true };
}

export { getLatestSubscription };
