// Admin Panel Slice 5 (hub v27) — jobs control + diagnostics + FCM test-push:
// Main jobs pause/resume/cancel/retry/step from /admin (session-gated,
// confirm + audit-logged), diagnostics view, traces explorer, audit-log
// viewer, FCM test-push to the owner's paired device, and the
// session-gated /api/main/run. Patterns: admin-slice4.test.ts
// (seedAdminSession/callHub/auditRows) + main.test.ts (createMainJob)
// + fcm.test.ts (makeServiceAccountEnv / fcmFetchMock).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeD1 } from "./fake-d1";
import { genDeviceKey } from "./helpers";
import { handleRequest, type Env } from "../src/hub";
import { OWNER_ADMIN_EMAIL, adminDashboardPage } from "../src/admin";
import { newSessionToken } from "../src/licence-web";
import { insertAdminAudit, insertTrace } from "../src/db";
import { clearFcmTokenCache, type FcmEnv } from "../src/fcm";
import { resetRateLimitFallback } from "../src/ratelimit";
import {
  createMainJob,
  getMainJob,
  listPendingMainJobs,
  runMainStep,
  updateMainJob,
  type MainEnv,
  type MainJobStatus,
} from "../src/main";

const FIXED_NOW = Date.UTC(2026, 11, 5, 12, 0, 0);
const PLAN_JSON = JSON.stringify({
  steps: [{ id: "s1", title: "Do thing", file: "README.md", action: "Append a section to README.md" }],
  done: [],
});

beforeEach(() => {
  resetRateLimitFallback();
  clearFcmTokenCache();
  vi.unstubAllGlobals();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

function fakeEnv(db: FakeD1, overrides: Partial<Env> = {}): Env {
  return {
    DB: db as unknown as Env["DB"],
    JWT_SECRET: "test-jwt-secret-32-bytes-long!!",
    INTERNAL_SECRET: "test-internal-secret",
    LLM_ADMIN_TOKEN: "test-admin-token",
    KEY_ENC_SECRET: "test-key-enc-secret-32-bytes-long!!",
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

async function auditRows(db: FakeD1): Promise<Array<Record<string, unknown>>> {
  const res = await db
    .prepare("SELECT actor, action, target, detail FROM admin_audit ORDER BY created_at ASC")
    .all<Record<string, unknown>>();
  return res.results ?? [];
}

async function ownerCookie(db: FakeD1): Promise<string> {
  const token = await seedAdminSession(db, OWNER_ADMIN_EMAIL, 1);
  return `lic_session=${token}`;
}

function mainEnv(db: FakeD1): MainEnv {
  return { DB: db as unknown as MainEnv["DB"], nowMs: () => FIXED_NOW };
}

async function seedJob(
  db: FakeD1,
  ask: string,
  status: MainJobStatus,
  opts: { plan?: string; error?: string; errorCode?: string } = {},
): Promise<string> {
  const created = await createMainJob(mainEnv(db), {
    tenantId: "t-admin",
    ask,
    repo: "raj3kk/jarvis-agent-app",
  });
  if (!created.ok) throw new Error(`seedJob failed: ${created.error}`);
  if (!created.job) throw new Error("seedJob failed: no job");
  await updateMainJob(db as never, created.job.id, {
    status,
    plan: opts.plan ?? null,
    error: opts.error ?? null,
    error_code: opts.errorCode ?? null,
  });
  return created.job.id;
}

async function seedDevice(db: FakeD1, deviceId: string, tenantId: string): Promise<void> {
  const key = await genDeviceKey();
  await db
    .prepare("INSERT INTO devices (device_id, tenant_id, public_key, paired_at, last_seen, enabled) VALUES (?, ?, ?, ?, ?, ?)")
    .bind(deviceId, tenantId, key.publicKeyB64, FIXED_NOW, FIXED_NOW, 1)
    .run();
}

async function seedToken(db: FakeD1, deviceId: string, tenantId: string, token: string): Promise<void> {
  await db
    .prepare("INSERT INTO fcm_tokens (device_id, tenant_id, token, updated_at) VALUES (?, ?, ?, ?)")
    .bind(deviceId, tenantId, token, FIXED_NOW)
    .run();
}

/** Fake service-account JSON (test-only RSA key, generated per test) — fcm.test.ts pattern. */
async function makeServiceAccountEnv(): Promise<FcmEnv> {
  const kp = (await crypto.subtle.generateKey(
    { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
    true,
    ["sign", "verify"],
  )) as CryptoKeyPair;
  const pkcs8 = new Uint8Array((await crypto.subtle.exportKey("pkcs8", kp.privateKey)) as ArrayBuffer);
  let bin = "";
  for (const b of pkcs8) bin += String.fromCharCode(b);
  const b64 = btoa(bin);
  const pemLines = b64.match(/.{1,64}/g)?.join("\n") ?? b64;
  const pem = `-----BEGIN PRIVATE KEY-----\n${pemLines}\n-----END PRIVATE KEY-----\n`;
  return {
    FIREBASE_SERVICE_ACCOUNT_JSON: JSON.stringify({
      type: "service_account",
      project_id: "omnijarvis-2bdd6",
      private_key_id: "test-key-id-1",
      private_key: pem,
      client_email: "firebase-adminsdk-fbsvc@omnijarvis-2bdd6.iam.gserviceaccount.com",
      client_id: "1234567890",
      auth_uri: "https://accounts.google.com/o/oauth2/auth",
      token_uri: "https://oauth2.googleapis.com/token",
    }),
  };
}

function fcmFetchMock(seen: Array<{ url: string; init: RequestInit }>) {
  return async (url: string, init?: RequestInit) => {
    seen.push({ url, init: init ?? {} });
    const u = String(url);
    if (u.includes("oauth2.googleapis.com/token")) {
      return new Response(JSON.stringify({ access_token: "abc123", expires_in: 3600 }), { status: 200 });
    }
    if (u.includes("fcm.googleapis.com")) {
      return new Response(JSON.stringify({ name: "projects/omnijarvis-2bdd6/messages/msg-123" }), { status: 200 });
    }
    throw new Error(`unexpected fetch ${u}`);
  };
}

describe("Slice 5 auth: every new route is 404 without auth, 404 for a non-admin session (hub v43)", () => {
  const routes: Array<[string, string, unknown]> = [
    ["GET", "/api/admin/jobs/list", null],
    ["GET", "/api/admin/jobs/job-1", null],
    ["POST", "/api/admin/jobs/job-1/cancel", {}],
    ["POST", "/api/admin/jobs/job-1/pause", {}],
    ["POST", "/api/admin/jobs/job-1/resume", {}],
    ["POST", "/api/admin/jobs/job-1/retry", {}],
    ["POST", "/api/admin/jobs/job-1/step", {}],
    ["GET", "/api/admin/diagnostics", null],
    ["GET", "/api/admin/traces", null],
    ["GET", "/api/admin/audit", null],
    ["POST", "/api/admin/fcm/test", {}],
  ];
  it.each(routes)("%s %s -> 404 without auth", async (method, path, body) => {
    const db = new FakeD1();
    const res = await callHub(db, method, path, body);
    expect(res.status).toBe(404);
    expect(res.body.error).toBe("not_found");
  });

  it("non-admin session -> 404; x-admin-token still works", async () => {
    const db = new FakeD1();
    await seedTenant(db);
    const other = await seedAdminSession(db, "someone-else@example.com", 0);
    const denied = await callHub(db, "GET", "/api/admin/jobs/list", null, {
      cookie: `lic_session=${other}`,
    });
    expect(denied.status).toBe(404);
    expect(denied.body.error).toBe("not_found");
    const byToken = await callHub(db, "GET", "/api/admin/jobs/list", null, {
      headers: { "x-admin-token": "test-admin-token" },
    });
    expect(byToken.status).toBe(200);
    expect(byToken.body.ok).toBe(true);
  });
});

describe("GET /api/admin/jobs/list + detail", () => {
  it("lists newest first, ask truncated to 80, status filter works, unknown status 400", async () => {
    const db = new FakeD1();
    await seedTenant(db);
    const longAsk = "x".repeat(100);
    const id1 = await seedJob(db, "first job", "done");
    const id2 = await seedJob(db, longAsk, "failed", { error: "e".repeat(250), errorCode: "step_failed" });
    const id3 = await seedJob(db, "third job", "received");
    // Distinct created_at so "newest first" is deterministic: all three
    // would otherwise share FIXED_NOW and the tie order is unspecified.
    for (const [id, at] of [[id1, FIXED_NOW], [id2, FIXED_NOW + 1000], [id3, FIXED_NOW + 2000]] as const) {
      await db.prepare("UPDATE main_jobs SET created_at = ? WHERE id = ?").bind(at, id).run();
    }
    const cookie = await ownerCookie(db);

    const all = await callHub(db, "GET", "/api/admin/jobs/list", null, { cookie });
    expect(all.status).toBe(200);
    const jobs = all.body.jobs as Array<Record<string, unknown>>;
    expect(jobs).toHaveLength(3);
    expect(jobs[0].ask).toBe("third job");
    const failed = jobs.find((j) => j.status === "failed") as Record<string, unknown>;
    expect((failed.ask as string).length).toBe(81);
    expect((failed.ask as string).endsWith("…")).toBe(true);
    expect((failed.error as string).length).toBe(201);

    const onlyFailed = await callHub(db, "GET", "/api/admin/jobs/list?status=failed", null, { cookie });
    expect((onlyFailed.body.jobs as unknown[]).length).toBe(1);

    const bogus = await callHub(db, "GET", "/api/admin/jobs/list?status=nope", null, { cookie });
    expect(bogus.status).toBe(400);
    expect(bogus.body.error).toBe("invalid_status");
  });

  it("detail: full ask + plan + transcript; 404 unknown; slashed id 400", async () => {
    const db = new FakeD1();
    await seedTenant(db);
    const id = await seedJob(db, "detail job ask", "planned", { plan: PLAN_JSON });
    const cookie = await ownerCookie(db);

    const res = await callHub(db, "GET", `/api/admin/jobs/${id}`, null, { cookie });
    expect(res.status).toBe(200);
    const job = res.body.job as Record<string, unknown>;
    expect(job.ask).toBe("detail job ask");
    expect(job.status).toBe("planned");
    expect((job.plan as { steps: unknown[] }).steps).toHaveLength(1);
    expect(Array.isArray(job.transcript)).toBe(true);

    const missing = await callHub(db, "GET", "/api/admin/jobs/job-nope", null, { cookie });
    expect(missing.status).toBe(404);
    expect(missing.body.error).toBe("job_not_found");
    const slashed = await callHub(db, "GET", "/api/admin/jobs/a/b", null, { cookie });
    expect(slashed.status).toBe(400);
  });
});

describe("job transitions: cancel / pause / resume / retry", () => {
  it("cancel: received -> cancelled, audit row (from/to only), transcript entry; done cannot cancel; double cancel 409", async () => {
    const db = new FakeD1();
    await seedTenant(db);
    const id = await seedJob(db, "cancel me", "received");
    const doneId = await seedJob(db, "already done", "done");
    const cookie = await ownerCookie(db);

    const res = await callHub(db, "POST", `/api/admin/jobs/${id}/cancel`, {}, { cookie });
    expect(res.status).toBe(200);
    const job = res.body.job as Record<string, unknown>;
    expect(job.status).toBe("cancelled");
    expect(job.error).toBe("Cancelled by admin.");
    const stored = await getMainJob(db as never, id);
    expect(stored?.status).toBe("cancelled");
    const rows = await auditRows(db);
    expect(rows).toHaveLength(1);
    expect(rows[0].action).toBe("job_cancel");
    expect(rows[0].target).toBe(id);
    const detail = JSON.parse(rows[0].detail as string) as Record<string, unknown>;
    expect(detail).toEqual({ from: "received", to: "cancelled" });

    const again = await callHub(db, "POST", `/api/admin/jobs/${id}/cancel`, {}, { cookie });
    expect(again.status).toBe(409);
    expect(again.body.error).toBe("job_not_cancellable");
    const done = await callHub(db, "POST", `/api/admin/jobs/${doneId}/cancel`, {}, { cookie });
    expect(done.status).toBe(409);
    const missing = await callHub(db, "POST", "/api/admin/jobs/job-nope/cancel", {}, { cookie });
    expect(missing.status).toBe(404);
  });

  it("pause: received -> paused; paused job is skipped by the tick and refused by runMainStep", async () => {
    const db = new FakeD1();
    await seedTenant(db);
    const id = await seedJob(db, "pause me", "received");
    const failedId = await seedJob(db, "failed job", "failed");
    const cookie = await ownerCookie(db);

    const res = await callHub(db, "POST", `/api/admin/jobs/${id}/pause`, {}, { cookie });
    expect(res.status).toBe(200);
    expect((res.body.job as Record<string, unknown>).status).toBe("paused");
    const pending = await listPendingMainJobs(db as never, 10);
    expect(pending.map((j) => j.id)).not.toContain(id);
    const stepped = await runMainStep(mainEnv(db), id);
    expect(stepped.ok).toBe(false);
    if (!stepped.ok) expect(stepped.error).toBe("job_paused");

    const bad = await callHub(db, "POST", `/api/admin/jobs/${failedId}/pause`, {}, { cookie });
    expect(bad.status).toBe(409);
    expect(bad.body.error).toBe("job_not_pausable");
  });

  it("resume: paused with plan -> editing, without plan -> received; resume on a live job 409", async () => {
    const db = new FakeD1();
    await seedTenant(db);
    const withPlan = await seedJob(db, "resume with plan", "paused", { plan: PLAN_JSON });
    const noPlan = await seedJob(db, "resume no plan", "paused");
    const live = await seedJob(db, "live job", "received");
    const cookie = await ownerCookie(db);

    const r1 = await callHub(db, "POST", `/api/admin/jobs/${withPlan}/resume`, {}, { cookie });
    expect(r1.status).toBe(200);
    expect((r1.body.job as Record<string, unknown>).status).toBe("editing");
    const r2 = await callHub(db, "POST", `/api/admin/jobs/${noPlan}/resume`, {}, { cookie });
    expect(r2.status).toBe(200);
    expect((r2.body.job as Record<string, unknown>).status).toBe("received");
    const bad = await callHub(db, "POST", `/api/admin/jobs/${live}/resume`, {}, { cookie });
    expect(bad.status).toBe(409);
    expect(bad.body.error).toBe("job_not_resumable");
  });

  it("retry: failed with plan -> editing, retries_used 1, error cleared; failed without plan -> received; retry on a live job 409", async () => {
    const db = new FakeD1();
    await seedTenant(db);
    const withPlan = await seedJob(db, "retry with plan", "failed", {
      plan: PLAN_JSON,
      error: "step failed",
      errorCode: "step_failed",
    });
    const noPlan = await seedJob(db, "retry no plan", "failed", { error: "localize failed" });
    const live = await seedJob(db, "live job", "received");
    const cookie = await ownerCookie(db);

    const r1 = await callHub(db, "POST", `/api/admin/jobs/${withPlan}/retry`, {}, { cookie });
    expect(r1.status).toBe(200);
    const j1 = r1.body.job as Record<string, unknown>;
    expect(j1.status).toBe("editing");
    expect(j1.retries_used).toBe(1);
    expect(j1.error).toBeNull();
    const r2 = await callHub(db, "POST", `/api/admin/jobs/${noPlan}/retry`, {}, { cookie });
    expect(r2.status).toBe(200);
    expect((r2.body.job as Record<string, unknown>).status).toBe("received");
    const bad = await callHub(db, "POST", `/api/admin/jobs/${live}/retry`, {}, { cookie });
    expect(bad.status).toBe(409);
    expect(bad.body.error).toBe("job_not_retryable");
  });

  it("cancelled job never steps: runMainStep refuses it and the tick skips it", async () => {
    const db = new FakeD1();
    await seedTenant(db);
    const id = await seedJob(db, "cancelled job", "cancelled");
    const stepped = await runMainStep(mainEnv(db), id);
    expect(stepped.ok).toBe(false);
    if (!stepped.ok) expect(stepped.error).toBe("job_not_steppable");
    const pending = await listPendingMainJobs(db as never, 10);
    expect(pending.map((j) => j.id)).not.toContain(id);
  });
});

describe("POST /api/admin/jobs/:id/step", () => {
  it("done job -> 409 job_not_steppable; paused job -> 409 job_paused; unknown -> 404", async () => {
    const db = new FakeD1();
    await seedTenant(db);
    const doneId = await seedJob(db, "done job", "done");
    const pausedId = await seedJob(db, "paused job", "paused");
    const cookie = await ownerCookie(db);

    const done = await callHub(db, "POST", `/api/admin/jobs/${doneId}/step`, {}, { cookie });
    expect(done.status).toBe(409);
    expect(done.body.error).toBe("job_not_steppable");
    const paused = await callHub(db, "POST", `/api/admin/jobs/${pausedId}/step`, {}, { cookie });
    expect(paused.status).toBe(409);
    expect(paused.body.error).toBe("job_paused");
    const missing = await callHub(db, "POST", "/api/admin/jobs/job-nope/step", {}, { cookie });
    expect(missing.status).toBe(404);
  });
});

describe("GET /api/admin/diagnostics", () => {
  it("version 27, cron tick, job counts, scheduled-job queues, FCM tokens, observability flags", async () => {
    const db = new FakeD1();
    await seedTenant(db);
    const now = Date.now();
    // Direct INSERT (not insertTrace — it stamps Date.now()): the two
    // ticks are exactly 300 s apart, so cadence_s is deterministic.
    await db
      .prepare("INSERT INTO traces (tenant_id, device_id, kind, detail, created_at) VALUES (?, ?, ?, ?, ?)")
      .bind("system", "hub", "cron_trigger", JSON.stringify({ source: "cf-cron", cron: "*/5 * * * *", scheduledTime: now - 300_000 }), now - 300_000)
      .run();
    await db
      .prepare("INSERT INTO traces (tenant_id, device_id, kind, detail, created_at) VALUES (?, ?, ?, ?, ?)")
      .bind("system", "hub", "cron_trigger", JSON.stringify({ source: "cf-cron", cron: "*/5 * * * *", scheduledTime: now }), now)
      .run();
    await db
      .prepare(
        "INSERT INTO scheduled_jobs (id, tenant_id, device_id, cron_expr, command, enabled, last_run_at, next_run_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
      )
      .bind("sj-due", "t-admin", "dev-1", "0 9 * * *", "open youtube", 1, now - 3600000, 1, now - 3600000)
      .run();
    await db
      .prepare(
        "INSERT INTO scheduled_jobs (id, tenant_id, device_id, cron_expr, command, enabled, last_run_at, next_run_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
      )
      .bind("sj-future", "t-admin", "dev-1", "0 10 * * *", "check mail", 1, null, now + 3600000, now)
      .run();
    await db
      .prepare(
        "INSERT INTO scheduled_jobs (id, tenant_id, device_id, cron_expr, command, enabled, last_run_at, next_run_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
      )
      .bind("sj-off", "t-admin", "dev-1", "0 11 * * *", "disabled job", 0, null, 1, now)
      .run();
    await seedJob(db, "failed job", "failed", { error: "boom" });
    await seedJob(db, "live job", "received");
    await seedDevice(db, "dev-1", "t-admin");
    await seedToken(db, "dev-1", "t-admin", "fcm-token-aaa");
    await insertTrace(db as never, "t-admin", "dev-1", "main_step_failed", { job_id: "job-x", error: "step crashed" });
    const cookie = await ownerCookie(db);

    const res = await callHub(db, "GET", "/api/admin/diagnostics", null, { cookie });
    expect(res.status).toBe(200);
    const d = res.body.diagnostics as Record<string, Record<string, unknown>>;
    expect(d.version).toBe("63");
    expect(d.cron.last_tick_source).toBe("cf-cron");
    expect(d.cron.cadence_s).toBe(300);
    expect(d.cron.ticks_last_hour).toBe(2);
    expect(d.cron.enabled_jobs).toBe(2);
    expect(d.cron.due_jobs).toBe(1);
    expect(d.cron.total_jobs).toBe(3);
    expect((d.jobs.by_status as Record<string, number>).failed).toBe(1);
    expect((d.jobs.by_status as Record<string, number>).received).toBe(1);
    expect((d.jobs.failed as Array<Record<string, unknown>>)).toHaveLength(1);
    expect(d.scheduled_jobs.total).toBe(3);
    expect(d.scheduled_jobs.enabled).toBe(2);
    expect(d.scheduled_jobs.due).toBe(1);
    expect(d.fcm.tokens).toBe(1);
    expect((d.failures.step_failures as Array<Record<string, unknown>>)).toHaveLength(1);
    expect((d.failures.step_failures as Array<Record<string, unknown>>)[0].job_id).toBe("job-x");
    const obs = d.observability as Record<string, Record<string, unknown>>;
    expect(obs.langfuse.configured).toBe(false);
    expect(obs.sentry.configured).toBe(false);
    expect(obs.upstash.configured).toBe(false);
  });
});

describe("GET /api/admin/traces + /api/admin/audit", () => {
  it("traces: newest first, kind filter, detail truncated to 500", async () => {
    const db = new FakeD1();
    await seedTenant(db);
    await insertTrace(db as never, "t-admin", "dev-1", "main_step_failed", { job_id: "job-1", error: "boom" });
    await insertTrace(db as never, "t-admin", "dev-1", "other_kind", { note: "x".repeat(600) });
    await insertTrace(db as never, "t-admin", "dev-1", "main_step_failed", { job_id: "job-2", error: "bang" });
    const cookie = await ownerCookie(db);

    const all = await callHub(db, "GET", "/api/admin/traces", null, { cookie });
    expect(all.status).toBe(200);
    const rows = all.body.traces as Array<Record<string, unknown>>;
    expect(rows).toHaveLength(3);
    // Newest first: the last inserted row (job-2) is first.
    expect((rows[0].detail as string)).toContain("job-2");
    const long = rows.find((r) => r.kind === "other_kind") as Record<string, unknown>;
    expect((long.detail as string).length).toBeLessThanOrEqual(501);

    const filtered = await callHub(db, "GET", "/api/admin/traces?kind=main_step_failed", null, { cookie });
    expect((filtered.body.traces as unknown[])).toHaveLength(2);
  });

  it("audit: newest first, detail parsed as JSON", async () => {
    const db = new FakeD1();
    await seedTenant(db);
    await insertAdminAudit(db as never, {
      actor: OWNER_ADMIN_EMAIL,
      action: "job_cancel",
      target: "job-1",
      detail: { from: "received", to: "cancelled" },
      nowMs: 1700000001000,
    });
    await insertAdminAudit(db as never, {
      actor: OWNER_ADMIN_EMAIL,
      action: "job_pause",
      target: "job-2",
      detail: { from: "received", to: "paused" },
      nowMs: 1700000002000,
    });
    const cookie = await ownerCookie(db);

    const res = await callHub(db, "GET", "/api/admin/audit", null, { cookie });
    expect(res.status).toBe(200);
    const rows = res.body.audit as Array<Record<string, unknown>>;
    expect(rows).toHaveLength(2);
    expect(rows[0].action).toBe("job_pause");
    expect(rows[0].detail).toEqual({ from: "received", to: "paused" });
    expect(rows[1].action).toBe("job_cancel");
  });
});

describe("POST /api/admin/fcm/test", () => {
  it("no paired device -> 404 no_device", async () => {
    const db = new FakeD1();
    await seedTenant(db);
    const cookie = await ownerCookie(db);
    const res = await callHub(db, "POST", "/api/admin/fcm/test", {}, { cookie });
    expect(res.status).toBe(404);
    expect(res.body.error).toBe("no_device");
  });

  it("device, no FCM config -> ok:false not_configured + fcm_sends row", async () => {
    const db = new FakeD1();
    await seedTenant(db);
    await seedDevice(db, "dev-1", "t-admin");
    const cookie = await ownerCookie(db);
    const res = await callHub(db, "POST", "/api/admin/fcm/test", {}, { cookie });
    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(false);
    expect(res.body.error).toBe("not_configured");
    expect(res.body.device_id).toBe("dev-1");
    const row = await db
      .prepare("SELECT status FROM fcm_sends WHERE device_id = ?")
      .bind("dev-1")
      .first<{ status: string }>();
    expect(row?.status).toBe("not_configured");
  });

  it("device, FCM configured, no token -> ok:false no_token (no fetch needed)", async () => {
    const db = new FakeD1();
    await seedTenant(db);
    await seedDevice(db, "dev-1", "t-admin");
    const cookie = await ownerCookie(db);
    const sa = await makeServiceAccountEnv();
    const res = await callHub(db, "POST", "/api/admin/fcm/test", {}, {
      cookie,
      env: fakeEnv(db, sa as Partial<Env>),
    });
    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(false);
    expect(res.body.error).toBe("no_token");
    const row = await db
      .prepare("SELECT status FROM fcm_sends WHERE device_id = ?")
      .bind("dev-1")
      .first<{ status: string }>();
    expect(row?.status).toBe("no_token");
  });

  it("device + token + mocked FCM -> ok:true message_id, fcm_sends sent, audit row, token never in the response", async () => {
    const db = new FakeD1();
    await seedTenant(db);
    await seedDevice(db, "dev-1", "t-admin");
    await seedToken(db, "dev-1", "t-admin", "fcm-token-aaa");
    const cookie = await ownerCookie(db);
    const sa = await makeServiceAccountEnv();
    const seen: Array<{ url: string; init: RequestInit }> = [];
    vi.stubGlobal("fetch", fcmFetchMock(seen));
    const res = await callHub(
      db,
      "POST",
      "/api/admin/fcm/test",
      {},
      { cookie, env: fakeEnv(db, sa as Partial<Env>) },
    );
    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);
    expect(res.body.message_id).toBe("projects/omnijarvis-2bdd6/messages/msg-123");
    expect(JSON.stringify(res.body)).not.toContain("fcm-token-aaa");
    const row = await db
      .prepare("SELECT status, fcm_message_id FROM fcm_sends WHERE device_id = ?")
      .bind("dev-1")
      .first<{ status: string; fcm_message_id: string }>();
    expect(row?.status).toBe("sent");
    expect(row?.fcm_message_id).toBe("projects/omnijarvis-2bdd6/messages/msg-123");
    const fcmCall = seen.find((s) => String(s.url).includes("fcm.googleapis.com"));
    expect(fcmCall).toBeDefined();
    const sentBody = JSON.parse(String(fcmCall!.init.body)) as Record<string, Record<string, unknown>>;
    expect(sentBody.message.token).toBe("fcm-token-aaa");
    expect((sentBody.message.data as Record<string, string>).kind).toBe("test");
    expect((sentBody.message.data as Record<string, string>).source).toBe("admin_test");
    const rows = await auditRows(db);
    expect(rows.some((r) => r.action === "fcm_test" && r.target === "dev-1")).toBe(true);
  });
});

describe("POST /api/main/run is session-gated (Slice 5)", () => {
  it("owner session -> job created (received) + audit row; no auth -> 404", async () => {
    const db = new FakeD1();
    await seedTenant(db);
    const cookie = await ownerCookie(db);
    vi.stubGlobal("fetch", async () => {
      throw new Error("no network in tests");
    });

    const noAuth = await callHub(db, "POST", "/api/main/run", {
      tenant_id: "t-admin",
      ask: "Fix it",
      repo: "raj3kk/jarvis-agent-app",
    });
    expect(noAuth.status).toBe(404);
    expect(noAuth.body.error).toBe("not_found");

    const res = await callHub(
      db,
      "POST",
      "/api/main/run",
      { tenant_id: "t-admin", ask: "Fix it", repo: "raj3kk/jarvis-agent-app" },
      { cookie },
    );
    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);
    expect(typeof res.body.job_id).toBe("string");
    const job = await getMainJob(db as never, res.body.job_id as string);
    expect(job?.status).toBe("received");
    const rows = await auditRows(db);
    expect(rows.some((r) => r.action === "job_run" && r.target === res.body.job_id)).toBe(true);
  });
});

describe("/admin page carries the Slice 5 sections + API paths", () => {
  it("Jobs, Diagnostics, Traces, audit log, FCM test-push", () => {
    const html = adminDashboardPage(OWNER_ADMIN_EMAIL);
    for (const needle of [
      "Jobs — Main Executor",
      "Diagnostics",
      "Traces",
      "Admin audit log",
      "Send test push to my phone",
      "/api/admin/jobs/list",
      "/api/admin/diagnostics",
      "/api/admin/traces",
      "/api/admin/audit",
      "/api/admin/fcm/test",
      "/api/main/run",
    ]) {
      expect(html).toContain(needle);
    }
  });
});
