// src/do/JarvisHub.ts
import { DurableObject } from "cloudflare:workers";

// src/crypto.ts
function bytesToBase64(bytes) {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}
function base64ToBytes(b64) {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
function canonicalString(deviceId, nonce, ts, payloadRaw) {
  return `${deviceId}
${nonce}
${ts}
${payloadRaw}`;
}
async function importPublicKey(publicKeyB64) {
  const raw = base64ToBytes(publicKeyB64);
  return await crypto.subtle.importKey("raw", raw.buffer, { name: "Ed25519" }, false, [
    "verify"
  ]);
}
async function verifySignature(publicKeyB64, signatureB64, deviceId, nonce, ts, payloadRaw) {
  try {
    const key = await importPublicKey(publicKeyB64);
    const sig = base64ToBytes(signatureB64);
    const data = new TextEncoder().encode(canonicalString(deviceId, nonce, ts, payloadRaw));
    return await crypto.subtle.verify({ name: "Ed25519" }, key, sig.buffer, data);
  } catch {
    return false;
  }
}
function isTimestampFresh(ts, nowMs, windowMs = 3e5) {
  return Math.abs(nowMs - ts) <= windowMs;
}
function randomNonceHex(bytes = 16) {
  const arr = new Uint8Array(bytes);
  crypto.getRandomValues(arr);
  return Array.from(arr, (b) => b.toString(16).padStart(2, "0")).join("");
}
var HUB_KEY_ID = "hub-1";
async function importPrivateKey(secretB64) {
  const raw = base64ToBytes(secretB64);
  return await crypto.subtle.importKey(
    "pkcs8",
    raw.buffer,
    { name: "Ed25519" },
    true,
    ["sign"]
  );
}
async function deriveHubPublicKeyB64(privateKey) {
  const jwk = await crypto.subtle.exportKey("jwk", privateKey);
  if (!jwk.x) throw new Error("private key has no public coordinate");
  return jwk.x.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - jwk.x.length % 4) % 4);
}
async function signHubMessage(privateKey, deviceId, nonce, ts, payloadRaw) {
  const data = new TextEncoder().encode(canonicalString(deviceId, nonce, ts, payloadRaw));
  const sig = await crypto.subtle.sign({ name: "Ed25519" }, privateKey, data);
  return bytesToBase64(new Uint8Array(sig));
}
async function getHubPublicKey(env) {
  if (!env.HUB_SIGN_SECRET) return null;
  try {
    const priv = await importPrivateKey(env.HUB_SIGN_SECRET);
    return { publicKeyB64: await deriveHubPublicKeyB64(priv), keyId: HUB_KEY_ID };
  } catch {
    return null;
  }
}

// src/db.ts
async function d1Batch(db, statements) {
  const maybeBatch = db.batch;
  if (typeof maybeBatch === "function") {
    await maybeBatch.call(db, statements);
    return;
  }
  for (const s of statements) await s.run();
}
async function getDevice(db, deviceId) {
  const row = await db.prepare("SELECT device_id, tenant_id, public_key, enabled FROM devices WHERE device_id = ?").bind(deviceId).first();
  return row;
}
async function insertTrace(db, tenantId, deviceId, kind, detail) {
  await db.prepare("INSERT INTO traces (tenant_id, device_id, kind, detail, created_at) VALUES (?, ?, ?, ?, ?)").bind(tenantId, deviceId, kind, JSON.stringify(detail), Date.now()).run();
}
async function insertKeyAudit(db, opts) {
  const id = `ka-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  await db.prepare(
    "INSERT INTO key_audit (id, tenant_id, key_kind, action, actor, created_at) VALUES (?, ?, ?, ?, ?, ?)"
  ).bind(id, opts.tenantId, opts.keyKind, opts.action, opts.actor ?? "admin", opts.nowMs ?? Date.now()).run();
  return id;
}
async function insertAdminAudit(db, opts) {
  const id = `aa-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  await db.prepare(
    "INSERT INTO admin_audit (id, actor, action, target, detail, created_at) VALUES (?, ?, ?, ?, ?, ?)"
  ).bind(
    id,
    opts.actor,
    opts.action,
    opts.target ?? null,
    opts.detail ? JSON.stringify(opts.detail) : null,
    opts.nowMs ?? Date.now()
  ).run();
  return id;
}
async function touchDeviceSeen(db, deviceId) {
  await db.prepare("UPDATE devices SET last_seen = ? WHERE device_id = ?").bind(Date.now(), deviceId).run();
}
async function checkLicenceKey(db, key) {
  const row = await db.prepare("SELECT status, device_id FROM licences WHERE key = ?").bind(key).first();
  if (!row) return { status: "unknown", device_id: null };
  if (row.status === "revoked") return { status: "revoked", device_id: row.device_id ?? null };
  if (row.status !== "active") return { status: "unknown", device_id: row.device_id ?? null };
  return { status: "active", device_id: row.device_id ?? null };
}
async function bindLicenceDevice(db, key, deviceId) {
  await db.prepare("UPDATE licences SET device_id = ? WHERE key = ? AND device_id IS NULL").bind(deviceId, key).run();
  const row = await db.prepare("SELECT device_id FROM licences WHERE key = ?").bind(key).first();
  if (!row) return "failed";
  if (row.device_id === deviceId) return "bound";
  if (row.device_id) return "mismatch";
  return "failed";
}
async function getTenant(db, tenantId) {
  const row = await db.prepare(
    "SELECT id, owner_email, plan_tier, billing_mode, gemini_key_enc, groq_key_enc, pii_consent, email_verified, pending_downgrade_tier FROM tenants WHERE id = ?"
  ).bind(tenantId).first();
  return row;
}
async function getTenantByEmail(db, email) {
  const row = await db.prepare(
    "SELECT id, owner_email, plan_tier, billing_mode, gemini_key_enc, groq_key_enc, pii_consent, email_verified, pending_downgrade_tier FROM tenants WHERE owner_email = ?"
  ).bind(email.trim().toLowerCase()).first();
  return row;
}
async function getDueJobs(db, nowMs) {
  const res = await db.prepare(
    "SELECT id, tenant_id, device_id, cron_expr, command, enabled, last_run_at, next_run_at FROM scheduled_jobs WHERE enabled = ? AND next_run_at <= ? ORDER BY next_run_at ASC"
  ).bind(1, nowMs).all();
  return res.results ?? [];
}
async function markJobRun(db, jobId, lastRunAt, nextRunAt) {
  await db.prepare("UPDATE scheduled_jobs SET last_run_at = ?, next_run_at = ? WHERE id = ?").bind(lastRunAt, nextRunAt, jobId).run();
}
async function pauseJob(db, jobId) {
  await db.prepare("UPDATE scheduled_jobs SET enabled = ? WHERE id = ?").bind(0, jobId).run();
}
async function hasRecentSigReject(db, jobId, nowMs) {
  const row = await db.prepare(
    "SELECT id FROM traces WHERE kind = ? AND detail LIKE ? AND created_at >= ? LIMIT 1"
  ).bind("step_rejected_bad_sig", `%"job_id":"${jobId}",%`, nowMs - 24 * 60 * 6e4).first();
  return row !== null;
}

// src/browser.ts
var DEFAULT_BROWSER_PROVIDER = "phone_webview";
var RENDER_BROWSER_UNAVAILABLE_REASON = "render_browser_unavailable: Chromium single-page peak RSS 409.4 MB exceeds the 350 MB Render-free budget (probe 2026-11-21)";
var E2B_NOT_CONFIGURED_REASON = "e2b_not_configured: no E2B account yet (U-4) \u2014 server browser execution is gated";
var MAX_CAPTCHA_ASSISTS_PER_TASK = 3;
var MAX_SCREENSHOT_B64_LENGTH = 273e3;
function newBrowserTaskId() {
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  return "bt-" + Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}
function resolveBrowserProvider(requested) {
  const want = (requested ?? DEFAULT_BROWSER_PROVIDER).toLowerCase();
  if (want === "phone_webview" || want === "phonewebview" || want === "") {
    return { ok: true, provider: "phone_webview" };
  }
  if (want === "render") {
    return { ok: false, error: "render_browser_unavailable", reason: RENDER_BROWSER_UNAVAILABLE_REASON };
  }
  if (want === "e2b") {
    return { ok: false, error: "e2b_not_configured", reason: E2B_NOT_CONFIGURED_REASON };
  }
  return { ok: false, error: "unknown_provider", reason: `unknown browser provider: ${requested}` };
}
function isScreenshotSizeOk(screenshotB64) {
  if (!screenshotB64) return true;
  return screenshotB64.length <= MAX_SCREENSHOT_B64_LENGTH;
}
async function createBrowserTask(db, task, nowMs = Date.now()) {
  const id = task.id ?? newBrowserTaskId();
  const provider = task.provider ?? DEFAULT_BROWSER_PROVIDER;
  await db.prepare(
    "INSERT INTO browser_tasks (id, tenant_id, device_id, task_name, site, url, provider, status, assist_count, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
  ).bind(
    id,
    task.tenant_id,
    task.device_id,
    task.task_name,
    task.site ?? null,
    task.url ?? null,
    provider,
    "running",
    0,
    nowMs,
    nowMs
  ).run();
  const row = await getBrowserTask(db, id);
  if (!row) throw new Error("browser task insert failed");
  return row;
}
async function ensureBrowserTask(db, task, nowMs = Date.now()) {
  const existing = await getBrowserTask(db, task.id);
  if (existing) return existing;
  return await createBrowserTask(db, task, nowMs);
}
async function getBrowserTask(db, taskId) {
  return await db.prepare(
    "SELECT id, tenant_id, device_id, task_name, site, url, provider, status, assist_count, created_at, updated_at FROM browser_tasks WHERE id = ?"
  ).bind(taskId).first();
}
async function setBrowserTaskStatus(db, taskId, status, assistCount, nowMs) {
  if (assistCount === null) {
    await db.prepare("UPDATE browser_tasks SET status = ?, updated_at = ? WHERE id = ?").bind(status, nowMs, taskId).run();
  } else {
    await db.prepare("UPDATE browser_tasks SET status = ?, assist_count = ?, updated_at = ? WHERE id = ?").bind(status, assistCount, nowMs, taskId).run();
  }
}
async function requestCaptchaAssist(db, taskId, nowMs = Date.now()) {
  const task = await getBrowserTask(db, taskId);
  if (!task) return { ok: false, error: "task_not_found" };
  if (task.status === "aborted" || task.status === "done") {
    return { ok: false, error: "task_closed", status: task.status };
  }
  if (task.assist_count >= MAX_CAPTCHA_ASSISTS_PER_TASK) {
    await setBrowserTaskStatus(db, taskId, "paused", task.assist_count, nowMs);
    return { ok: false, error: "assist_cap_reached", assist_count: task.assist_count, status: "paused" };
  }
  const next = task.assist_count + 1;
  await setBrowserTaskStatus(db, taskId, "awaiting_user", next, nowMs);
  return { ok: true, assist_count: next, status: "awaiting_user" };
}
async function resolveCaptchaAssist(db, taskId, outcome, nowMs = Date.now()) {
  const task = await getBrowserTask(db, taskId);
  if (!task) return { ok: false, error: "task_not_found" };
  const status = outcome === "solved" ? "running" : outcome === "aborted" ? "aborted" : "paused";
  await setBrowserTaskStatus(db, taskId, status, null, nowMs);
  return { ok: true, status };
}
function captchaAssistTrace(taskId, site, opts) {
  const detail = { task_id: taskId, site: site ?? null };
  if (opts.outcome !== void 0) detail.outcome = opts.outcome;
  if (opts.solved !== void 0) detail.solved = opts.solved;
  if (opts.duration_s !== void 0) detail.duration_s = opts.duration_s;
  if (opts.assist_count !== void 0) detail.assist_count = opts.assist_count;
  return detail;
}
function buildCaptchaAssistEvent(task, screenshotB64) {
  const event = {
    type: "CAPTCHA_ASSIST",
    task_id: task.id,
    site: task.site ?? "",
    task_name: task.task_name
  };
  if (screenshotB64 && isScreenshotSizeOk(screenshotB64)) {
    event.screenshot_b64 = screenshotB64;
    return { event, screenshotDropped: false };
  }
  return { event, screenshotDropped: Boolean(screenshotB64) };
}
async function executeBrowserTask(db, input, nowMs = Date.now()) {
  const resolved = resolveBrowserProvider(input.provider);
  if (!resolved.ok) return resolved;
  const task = await createBrowserTask(
    db,
    {
      tenant_id: input.tenant_id,
      device_id: input.device_id,
      task_name: input.task_name,
      site: input.site ?? null,
      url: input.url ?? null,
      provider: resolved.provider
    },
    nowMs
  );
  return { ok: true, task_id: task.id, provider: resolved.provider, status: task.status, execution: "device" };
}

// src/do/JarvisHub.ts
var NONCE_TTL_MS = 3e5;
var HELLO_TIMEOUT_MS = 3e4;
var MAX_PENDING_PER_DEVICE = 50;
var LIVE_SCREEN_SENSITIVE_KINDS = /* @__PURE__ */ new Set(["otp", "banking", "password", "payment"]);
var JarvisHub = class extends DurableObject {
  // `state` is our own field (the base keeps it as `ctx`); sql() uses
  // state.storage. `env` comes from the base class (protected).
  state;
  expectedDeviceId = null;
  authenticatedDeviceId = null;
  publicKey = null;
  sockets = /* @__PURE__ */ new Set();
  // Hub v63 (vc155) WS reconnect root-cause: per-socket auth.
  // Pehle ek hi authenticatedDeviceId tha — purane socket ka
  // close naye authenticated socket ki session delete kar deta
  // tha, aur alarm authenticated flag dekh kar naye unauth
  // socket ko kabhi band nahi karta tha.
  authenticatedSockets = /* @__PURE__ */ new Set();
  // M-4 hub signing key, instance-level cache (never re-import per step).
  // null after a failed load attempt (missing/invalid secret) — signing
  // then fails closed (step not sent) until the DO is recreated.
  hubKey = null;
  hubKeyTried = false;
  /**
   * Load (once) the hub Ed25519 signing key from HUB_SIGN_SECRET.
   * Returns null when the secret is missing or malformed — the caller
   * must then NOT send the step (M-4 §6.4). The secret value is never
   * logged, traced, or returned.
   */
  async ensureHubKey() {
    if (this.hubKeyTried) return this.hubKey;
    this.hubKeyTried = true;
    const secret = this.env.HUB_SIGN_SECRET;
    if (!secret) return null;
    try {
      const priv = await importPrivateKey(secret);
      const pubB64 = await deriveHubPublicKeyB64(priv);
      this.hubKey = { priv, pubB64 };
      return this.hubKey;
    } catch {
      return null;
    }
  }
  /**
   * Build the signed EXECUTE_STEP envelope (§3.1) for one delivery.
   * payload_raw is stringified ONCE from the step and never re-serialized.
   * stepTs = first-dispatch time (live send: null -> ts itself;
   * flush: row created_at). One Date.now() call feeds both ts and
   * step_ts on live send, so they are exactly equal.
   * Returns null on sign failure — caller must not send anything.
   */
  async signStepEnvelope(deviceId, step, stepTs) {
    const key = await this.ensureHubKey();
    if (!key) return null;
    const payloadRaw = JSON.stringify(step);
    const nonce = randomNonceHex();
    const ts = Date.now();
    try {
      const sig = await signHubMessage(key.priv, deviceId, nonce, ts, payloadRaw);
      return {
        type: "EXECUTE_STEP",
        step,
        device_id: deviceId,
        nonce,
        ts,
        step_ts: stepTs ?? ts,
        key_id: HUB_KEY_ID,
        sig,
        payload_raw: payloadRaw
      };
    } catch {
      return null;
    }
  }
  /** Best-effort trace for a sign failure (§6.4). Never carries the secret. */
  async traceSignFailed(deviceId, step) {
    try {
      const device = await getDevice(this.env.DB, deviceId);
      if (!device) return;
      await insertTrace(this.env.DB, device.tenant_id, deviceId, "step_sign_failed", {
        job_id: typeof step.job_id === "string" ? step.job_id : null
      });
    } catch {
    }
  }
  /** 3c: CAPTCHA_DETECTED from the device (PhoneWebView executor). */
  async handleCaptchaDetected(deviceId, payload) {
    const taskId = typeof payload.task_id === "string" ? payload.task_id : "";
    if (!taskId) return;
    const site = typeof payload.site === "string" ? payload.site : "";
    const taskName = typeof payload.task_name === "string" ? payload.task_name : "Browser task";
    try {
      const device = await getDevice(this.env.DB, deviceId);
      if (!device) return;
      await ensureBrowserTask(this.env.DB, {
        id: taskId,
        tenant_id: device.tenant_id,
        device_id: deviceId,
        task_name: taskName,
        site: site || null,
        provider: "phone_webview"
      });
      const res = await requestCaptchaAssist(this.env.DB, taskId);
      if (res.ok) {
        await insertTrace(
          this.env.DB,
          device.tenant_id,
          deviceId,
          "captcha_assist",
          captchaAssistTrace(taskId, site || null, { outcome: "requested", assist_count: res.assist_count })
        );
      } else if (res.error === "assist_cap_reached") {
        await insertTrace(
          this.env.DB,
          device.tenant_id,
          deviceId,
          "captcha_assist",
          captchaAssistTrace(taskId, site || null, { outcome: "cap_reached", assist_count: res.assist_count })
        );
      }
    } catch {
    }
  }
  /** 3c: CAPTCHA_RESOLVED from the device (solved / timeout / aborted). */
  async handleCaptchaResolved(deviceId, payload) {
    const taskId = typeof payload.task_id === "string" ? payload.task_id : "";
    if (!taskId) return;
    const site = typeof payload.site === "string" ? payload.site : "";
    const solved = payload.solved === true;
    const aborted = payload.aborted === true;
    const durationS = typeof payload.duration_s === "number" ? payload.duration_s : void 0;
    const outcome = aborted ? "aborted" : solved ? "solved" : "timeout";
    try {
      const device = await getDevice(this.env.DB, deviceId);
      if (!device) return;
      const res = await resolveCaptchaAssist(this.env.DB, taskId, outcome);
      if (!res.ok) return;
      await insertTrace(
        this.env.DB,
        device.tenant_id,
        deviceId,
        "captcha_assist",
        captchaAssistTrace(taskId, site || null, { solved, duration_s: durationS, outcome })
      );
    } catch {
    }
  }
  constructor(state, env) {
    super(state, env);
    this.state = state;
  }
  sql() {
    return this.state.storage.sql;
  }
  ensureTables() {
    this.sql().exec(
      "CREATE TABLE IF NOT EXISTS sessions (device_id TEXT PRIMARY KEY, connected_at INTEGER, last_seen INTEGER)"
    );
    this.sql().exec(
      "CREATE TABLE IF NOT EXISTS nonces (nonce TEXT PRIMARY KEY, expires_at INTEGER)"
    );
    this.sql().exec(
      "CREATE TABLE IF NOT EXISTS pending_steps (id INTEGER PRIMARY KEY AUTOINCREMENT, payload TEXT, created_at INTEGER)"
    );
  }
  async useNonce(nonce, nowMs) {
    this.sql().exec("DELETE FROM nonces WHERE expires_at < ?", nowMs);
    try {
      this.sql().exec("INSERT INTO nonces (nonce, expires_at) VALUES (?, ?)", nonce, nowMs + NONCE_TTL_MS);
      return true;
    } catch {
      return false;
    }
  }
  /**
   * HUB-15: verify returns a distinct reason, not a bare boolean — the
   * caller closes the socket with that reason, so the app can tell the
   * user WHY the WS won't connect (stale clock vs bad signature vs
   * disabled device vs unknown device) instead of one opaque 4401
   * "unauthorized" for all of them.
   */
  async verifyDeviceMessage(msg) {
    if (!isTimestampFresh(msg.ts, Date.now())) return "stale_timestamp";
    if (this.expectedDeviceId && msg.device_id !== this.expectedDeviceId) return "device_mismatch";
    if (!await this.useNonce(msg.nonce, Date.now())) return "nonce_replay";
    if (!this.publicKey) {
      const device = await getDevice(this.env.DB, msg.device_id);
      if (!device) return "device_not_found";
      if (device.enabled === 0) return "device_disabled";
      this.publicKey = device.public_key;
    }
    if (await verifySignature(
      this.publicKey,
      msg.sig,
      msg.device_id,
      msg.nonce,
      msg.ts,
      msg.payload_raw
    )) {
      return "ok";
    }
    const fresh = await getDevice(this.env.DB, msg.device_id);
    if (!fresh) return "device_not_found";
    if (fresh.enabled === 0) return "device_disabled";
    if (fresh.public_key === this.publicKey) return "bad_signature";
    this.publicKey = fresh.public_key;
    const retryOk = await verifySignature(
      this.publicKey,
      msg.sig,
      msg.device_id,
      msg.nonce,
      msg.ts,
      msg.payload_raw
    );
    return retryOk ? "ok" : "bad_signature";
  }
  async flushPending(ws) {
    const deviceId = this.authenticatedDeviceId ?? this.expectedDeviceId;
    if (!deviceId) return;
    const rows = [
      ...this.sql().exec("SELECT id, payload, created_at FROM pending_steps ORDER BY id ASC").toArray()
    ];
    for (const row of rows) {
      let step;
      try {
        step = JSON.parse(row.payload);
      } catch {
        return;
      }
      if (step && typeof step === "object" && ("__captcha_assist__" in step || "__memory_push__" in step || "__live_screen__" in step)) {
        const event = step["__captcha_assist__"] ?? step["__memory_push__"] ?? step["__live_screen__"];
        try {
          ws.send(JSON.stringify(event));
        } catch {
          return;
        }
        this.sql().exec("DELETE FROM pending_steps WHERE id = ?", row.id);
        continue;
      }
      const envelope = await this.signStepEnvelope(deviceId, step, row.created_at);
      if (!envelope) {
        await this.traceSignFailed(deviceId, step);
        return;
      }
      try {
        ws.send(JSON.stringify(envelope));
      } catch {
        return;
      }
      this.sql().exec("DELETE FROM pending_steps WHERE id = ?", row.id);
    }
  }
  async queueOrSend(step, deviceId) {
    if (this.sockets.size > 0) {
      const envelope = await this.signStepEnvelope(deviceId, step, null);
      if (!envelope) {
        await this.traceSignFailed(deviceId, step);
      } else {
        for (const ws of this.sockets) {
          try {
            ws.send(JSON.stringify(envelope));
            return true;
          } catch {
          }
        }
      }
    }
    const count = [...this.sql().exec("SELECT COUNT(*) AS n FROM pending_steps").toArray()][0];
    if (count.n >= MAX_PENDING_PER_DEVICE) {
      this.sql().exec("DELETE FROM pending_steps WHERE id = (SELECT MIN(id) FROM pending_steps)");
    }
    this.sql().exec("INSERT INTO pending_steps (payload, created_at) VALUES (?, ?)", JSON.stringify(step), Date.now());
    return false;
  }
  /**
   * 3c: send a CAPTCHA_ASSIST event to the paired device. Live send
   * only on an authenticated socket (HELLO done) — an unauthenticated
   * socket never sees site/task names. Offline -> queued as a marked
   * row in pending_steps (max 50/device, shared with steps, C-T9);
   * flushPending sends marked rows back out as raw events.
   * R2.4: MEMORY_PUSH uses the same shape with marker
   * "__memory_push__" — the event carries ids/counts only, never
   * memory content; the phone pulls the rows from /api/memory/list.
   * R3.1: LIVE_SCREEN uses the same shape with marker
   * "__live_screen__" — the event carries OCR text/events only,
   * never pixels; a connected admin viewer (R4) reads the screen
   * through it, the phone never re-reads its own frames.
   */
  async queueOrSendEvent(deviceId, event, marker = "__captcha_assist__") {
    if (this.authenticatedDeviceId === deviceId && this.sockets.size > 0) {
      for (const ws of this.sockets) {
        try {
          ws.send(JSON.stringify(event));
          return true;
        } catch {
        }
      }
    }
    const count = [...this.sql().exec("SELECT COUNT(*) AS n FROM pending_steps").toArray()][0];
    if (count.n >= MAX_PENDING_PER_DEVICE) {
      this.sql().exec("DELETE FROM pending_steps WHERE id = (SELECT MIN(id) FROM pending_steps)");
    }
    this.sql().exec(
      "INSERT INTO pending_steps (payload, created_at) VALUES (?, ?)",
      JSON.stringify({ [marker]: event }),
      Date.now()
    );
    return false;
  }
  async fetch(request) {
    this.ensureTables();
    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, "") || "/";
    if (path === "/dispatch" && request.method === "POST") {
      const secret = this.env.INTERNAL_SECRET;
      if (!secret || request.headers.get("x-internal-secret") !== secret) {
        return Response.json({ error: "unauthorized" }, { status: 401 });
      }
      const body = await request.json();
      if (!body.device_id || !body.step) {
        return Response.json({ error: "bad_request" }, { status: 400 });
      }
      if (this.expectedDeviceId && body.device_id !== this.expectedDeviceId) {
        return Response.json({ error: "device_mismatch" }, { status: 400 });
      }
      const sent = await this.queueOrSend(body.step, body.device_id);
      return Response.json({ ok: true, sent });
    }
    if (path === "/captcha-assist" && request.method === "POST") {
      const secret = this.env.INTERNAL_SECRET;
      if (!secret || request.headers.get("x-internal-secret") !== secret) {
        return Response.json({ error: "unauthorized" }, { status: 401 });
      }
      const body = await request.json();
      if (!body.device_id || !body.event || body.event.type !== "CAPTCHA_ASSIST") {
        return Response.json({ error: "bad_request" }, { status: 400 });
      }
      if (this.expectedDeviceId && body.device_id !== this.expectedDeviceId) {
        return Response.json({ error: "device_mismatch" }, { status: 400 });
      }
      const sent = await this.queueOrSendEvent(body.device_id, body.event);
      return Response.json({ ok: true, sent });
    }
    if (path === "/memory-push" && request.method === "POST") {
      const secret = this.env.INTERNAL_SECRET;
      if (!secret || request.headers.get("x-internal-secret") !== secret) {
        return Response.json({ error: "unauthorized" }, { status: 401 });
      }
      const body = await request.json();
      if (!body.device_id || !body.event || body.event.type !== "MEMORY_PUSH") {
        return Response.json({ error: "bad_request" }, { status: 400 });
      }
      if (this.expectedDeviceId && body.device_id !== this.expectedDeviceId) {
        return Response.json({ error: "device_mismatch" }, { status: 400 });
      }
      const sent = await this.queueOrSendEvent(body.device_id, body.event, "__memory_push__");
      return Response.json({ ok: true, sent });
    }
    if (path === "/live-screen" && request.method === "POST") {
      const secret = this.env.INTERNAL_SECRET;
      if (!secret || request.headers.get("x-internal-secret") !== secret) {
        return Response.json({ error: "unauthorized" }, { status: 401 });
      }
      const body = await request.json();
      if (!body.device_id || !body.event || body.event.type !== "LIVE_SCREEN") {
        return Response.json({ error: "bad_request" }, { status: 400 });
      }
      if (this.expectedDeviceId && body.device_id !== this.expectedDeviceId) {
        return Response.json({ error: "device_mismatch" }, { status: 400 });
      }
      const sent = await this.queueOrSendEvent(body.device_id, body.event, "__live_screen__");
      return Response.json({ ok: true, sent });
    }
    if (request.headers.get("Upgrade") !== "websocket") {
      return new Response("expected websocket", { status: 426 });
    }
    const expected = request.headers.get("x-expected-device");
    if (!expected) {
      return Response.json({ error: "missing_device" }, { status: 400 });
    }
    this.expectedDeviceId = expected;
    const pair = new WebSocketPair();
    this.state.acceptWebSocket(pair[1]);
    this.sockets.add(pair[1]);
    await this.state.storage.setAlarm(Date.now() + HELLO_TIMEOUT_MS);
    return new Response(null, { status: 101, webSocket: pair[0] });
  }
  async webSocketMessage(ws, message) {
    let msg;
    try {
      msg = JSON.parse(typeof message === "string" ? message : new TextDecoder().decode(message));
    } catch {
      ws.close(4400, "bad_json");
      return;
    }
    if (msg.type === "PING") {
      ws.send(JSON.stringify({ type: "PONG" }));
      return;
    }
    if (msg.type !== "HELLO" && msg.type !== "STEP_RESULT" && msg.type !== "CAPTCHA_DETECTED" && msg.type !== "CAPTCHA_RESOLVED" && msg.type !== "LIVE_SCREEN") {
      ws.close(4400, "unknown_type");
      return;
    }
    const verified = await this.verifyDeviceMessage(msg);
    if (verified !== "ok") {
      ws.close(4401, verified);
      return;
    }
    let payload;
    try {
      payload = JSON.parse(msg.payload_raw);
    } catch {
      ws.close(4400, "bad_payload");
      return;
    }
    if (msg.type === "HELLO") {
      this.authenticatedDeviceId = msg.device_id;
      this.authenticatedSockets.add(ws);
      const now3 = Date.now();
      this.sql().exec(
        "INSERT INTO sessions (device_id, connected_at, last_seen) VALUES (?, ?, ?) ON CONFLICT(device_id) DO UPDATE SET last_seen = excluded.last_seen",
        msg.device_id,
        now3,
        now3
      );
      await touchDeviceSeen(this.env.DB, msg.device_id);
      const hubKey = await this.ensureHubKey();
      ws.send(
        JSON.stringify({
          type: "HELLO_ACK",
          device_id: msg.device_id,
          ...hubKey ? { hub_public_key: hubKey.pubB64, key_id: HUB_KEY_ID } : {}
        })
      );
      await this.flushPending(ws);
      return;
    }
    if (msg.type === "CAPTCHA_DETECTED") {
      await this.handleCaptchaDetected(msg.device_id, payload);
      ws.send(JSON.stringify({ type: "ACK", id: typeof payload.task_id === "string" ? payload.task_id : null }));
      return;
    }
    if (msg.type === "CAPTCHA_RESOLVED") {
      await this.handleCaptchaResolved(msg.device_id, payload);
      ws.send(JSON.stringify({ type: "ACK", id: typeof payload.task_id === "string" ? payload.task_id : null }));
      return;
    }
    if (msg.type === "LIVE_SCREEN") {
      const kind = typeof payload.screen_kind === "string" ? payload.screen_kind : "unknown";
      if (LIVE_SCREEN_SENSITIVE_KINDS.has(kind)) return;
      const text = typeof payload.text === "string" ? payload.text : "";
      if (!text) return;
      const boxes = Array.isArray(payload.boxes) ? payload.boxes : [];
      const event = {
        type: "LIVE_SCREEN",
        device_id: msg.device_id,
        text: text.slice(0, 4e3),
        boxes,
        screen_kind: kind,
        at: Date.now()
      };
      for (const other of this.sockets) {
        if (other === ws) continue;
        try {
          other.send(JSON.stringify(event));
        } catch {
        }
      }
      return;
    }
    const device = await getDevice(this.env.DB, msg.device_id);
    if (device) {
      const summary = typeof payload.summary === "string" ? payload.summary.slice(0, 200) : null;
      await insertTrace(this.env.DB, device.tenant_id, msg.device_id, "step_result", {
        ok: payload.ok ?? null,
        summary
      });
      if (summary !== null && (summary.startsWith("Hub signature verify fail") || summary.startsWith("Hub key nahi mili"))) {
        await insertTrace(this.env.DB, device.tenant_id, msg.device_id, "step_rejected_bad_sig", {
          job_id: typeof payload.step_id === "string" ? payload.step_id : null,
          ok: false,
          summary
        });
      }
    }
    ws.send(JSON.stringify({ type: "ACK", id: payload.step_id ?? null }));
  }
  async webSocketClose(ws, _code, _reason, _wasClean) {
    this.sockets.delete(ws);
    this.authenticatedSockets.delete(ws);
    if (this.authenticatedDeviceId && this.authenticatedSockets.size === 0) {
      try {
        await touchDeviceSeen(this.env.DB, this.authenticatedDeviceId);
      } catch {
      }
      this.sql().exec("DELETE FROM sessions WHERE device_id = ?", this.authenticatedDeviceId);
      this.authenticatedDeviceId = null;
    }
  }
  async webSocketError(ws, _error) {
    this.sockets.delete(ws);
    this.authenticatedSockets.delete(ws);
    try {
      ws.close(1011, "error");
    } catch {
    }
  }
  async alarm() {
    for (const ws of [...this.sockets]) {
      if (this.authenticatedSockets.has(ws)) continue;
      try {
        ws.close(4401, "hello_timeout");
      } catch {
      }
      this.sockets.delete(ws);
    }
  }
};

// src/pairing.ts
var PAIRING_TOKEN_TTL_MS = 3e5;
async function deriveSixDigit(token) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
  const view = new DataView(digest);
  const num = view.getUint32(0, false) % 1e6;
  return String(num).padStart(6, "0");
}
function newPairingToken() {
  return randomNonceHex(16);
}
async function resolveTenantIdForLicence(db, licenceKey) {
  const lic = await db.prepare("SELECT user_id FROM licences WHERE key = ?").bind(licenceKey).first();
  const owner = (lic?.user_id ?? "").trim();
  if (!owner) return null;
  const byId = await db.prepare("SELECT id FROM tenants WHERE id = ?").bind(owner).first();
  if (byId?.id) return byId.id;
  const byEmail = await db.prepare("SELECT id FROM tenants WHERE owner_email = ? LIMIT 1").bind(owner).first();
  return byEmail?.id ?? null;
}
async function ensureTenantForLicence(db, licenceKey) {
  const existing = await resolveTenantIdForLicence(db, licenceKey);
  if (existing) return { tenantId: existing, created: false };
  const lic = await db.prepare("SELECT user_id FROM licences WHERE key = ?").bind(licenceKey).first();
  const owner = (lic?.user_id ?? "").trim().toLowerCase();
  if (!owner.includes("@")) return null;
  const byLowerEmail = await db.prepare("SELECT id FROM tenants WHERE owner_email = ? LIMIT 1").bind(owner).first();
  if (byLowerEmail?.id) return { tenantId: byLowerEmail.id, created: false };
  const tenantId = `lic-${randomNonceHex(8)}`;
  await db.prepare(
    "INSERT INTO tenants (id, owner_email, plan_tier, created_at) VALUES (?, ?, ?, ?) ON CONFLICT(owner_email) DO NOTHING"
  ).bind(tenantId, owner, "free", Date.now()).run();
  const winner = await db.prepare("SELECT id FROM tenants WHERE owner_email = ? LIMIT 1").bind(owner).first();
  if (!winner?.id) return null;
  const created = winner.id === tenantId;
  if (created) {
    await insertTrace(db, winner.id, "", "tenant_auto_provisioned", { plan_tier: "free" });
  }
  return { tenantId: winner.id, created };
}
async function issuePairingToken(db, deviceId, tenantId) {
  const token = newPairingToken();
  const expiresAt = Date.now() + PAIRING_TOKEN_TTL_MS;
  await db.prepare("INSERT INTO pairing_tokens (token, device_id, tenant_id, expires_at) VALUES (?, ?, ?, ?)").bind(token, deviceId, tenantId, expiresAt).run();
  return { token, code: await deriveSixDigit(token), expiresAt };
}
async function consumePairingToken(db, token) {
  const row = await db.prepare("SELECT token, device_id, tenant_id, expires_at FROM pairing_tokens WHERE token = ?").bind(token).first();
  if (!row) return { ok: false, reason: "missing" };
  await db.prepare("DELETE FROM pairing_tokens WHERE token = ?").bind(token).run();
  if (row.expires_at < Date.now()) return { ok: false, reason: "expired" };
  return { ok: true, row };
}
async function registerDevice(db, deviceId, tenantId, publicKeyB64) {
  const tenant = await db.prepare("SELECT id FROM tenants WHERE id = ?").bind(tenantId).first();
  if (!tenant) return { ok: false, reason: "tenant_not_found" };
  const now3 = Date.now();
  await db.prepare(
    "INSERT INTO devices (device_id, tenant_id, public_key, paired_at, last_seen, enabled) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(device_id) DO UPDATE SET tenant_id = excluded.tenant_id, public_key = excluded.public_key, last_seen = excluded.last_seen, enabled = excluded.enabled"
  ).bind(deviceId, tenantId, publicKeyB64, now3, now3, 1).run();
  return { ok: true };
}
async function unpairDevice(db, deviceId) {
  const dev = await db.prepare("SELECT enabled FROM devices WHERE device_id = ?").bind(deviceId).first();
  let deviceDisabled = false;
  if (dev?.enabled === 1) {
    await db.prepare("UPDATE devices SET enabled = ? WHERE device_id = ?").bind(0, deviceId).run();
    deviceDisabled = true;
  }
  const lic = await db.prepare("SELECT device_id FROM licences WHERE device_id = ?").bind(deviceId).first();
  let licenceUnbound = false;
  if (lic) {
    await db.prepare("UPDATE licences SET device_id = NULL WHERE device_id = ?").bind(deviceId).run();
    licenceUnbound = true;
  }
  return { deviceDisabled, licenceUnbound };
}

// src/metering.ts
function currentPeriod(nowMs) {
  const d = new Date(nowMs);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}
var EMPTY_USAGE = {
  replies: 0,
  e2b_runs: 0,
  llm_calls: 0,
  input_tokens: 0,
  output_tokens: 0,
  cost_usd_micro: 0
};
async function getMonthUsage(db, tenantId, period) {
  const row = await db.prepare(
    "SELECT replies, e2b_runs, llm_calls, input_tokens, output_tokens, cost_usd_micro FROM usage_counters WHERE tenant_id = ? AND period = ?"
  ).bind(tenantId, period).first();
  return row ?? { ...EMPTY_USAGE };
}
async function countTurnCalls(db, turnId) {
  const res = await db.prepare("SELECT status FROM llm_usage WHERE turn_id = ?").bind(turnId).all();
  return (res.results ?? []).filter((r) => r.status === "ok" || r.status === "fallback_used" || r.status === "failed").length;
}
async function upsertCounters(db, tenantId, period, delta) {
  await db.prepare(
    "INSERT INTO usage_counters (tenant_id, period, replies, e2b_runs, llm_calls, input_tokens, output_tokens, cost_usd_micro) VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(tenant_id, period) DO UPDATE SET replies = usage_counters.replies + excluded.replies, e2b_runs = usage_counters.e2b_runs + excluded.e2b_runs, llm_calls = usage_counters.llm_calls + excluded.llm_calls, input_tokens = usage_counters.input_tokens + excluded.input_tokens, output_tokens = usage_counters.output_tokens + excluded.output_tokens, cost_usd_micro = usage_counters.cost_usd_micro + excluded.cost_usd_micro"
  ).bind(
    tenantId,
    period,
    delta.replies,
    delta.e2b_runs,
    delta.llm_calls,
    delta.input_tokens,
    delta.output_tokens,
    delta.cost_usd_micro
  ).run();
}
async function recordUsage(db, rec, nowMs = Date.now(), countCall = true) {
  await db.prepare(
    "INSERT INTO llm_usage (tenant_id, turn_id, model, attempted_models, input_tokens, output_tokens, cost_usd_micro, billing_mode, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
  ).bind(
    rec.tenant_id,
    rec.turn_id,
    rec.model,
    JSON.stringify(rec.attempted_models),
    rec.input_tokens,
    rec.output_tokens,
    rec.cost_usd_micro,
    rec.billing_mode,
    rec.status,
    nowMs
  ).run();
  try {
    await upsertCounters(db, rec.tenant_id, currentPeriod(nowMs), {
      replies: 0,
      e2b_runs: 0,
      llm_calls: countCall ? 1 : 0,
      input_tokens: countCall ? rec.input_tokens : 0,
      output_tokens: countCall ? rec.output_tokens : 0,
      cost_usd_micro: countCall ? rec.cost_usd_micro : 0
    });
  } catch (e) {
    await insertTrace(db, rec.tenant_id, "", "metering_rollup_failed", {
      turn_id: rec.turn_id,
      error: String(e?.message ?? e).slice(0, 200)
    });
    throw e;
  }
}
async function recordReply(db, tenantId, nowMs = Date.now()) {
  await upsertCounters(db, tenantId, currentPeriod(nowMs), {
    replies: 1,
    e2b_runs: 0,
    llm_calls: 0,
    input_tokens: 0,
    output_tokens: 0,
    cost_usd_micro: 0
  });
}

// src/keyvault.ts
async function importMasterKey(secretB64) {
  const raw = base64ToBytes(secretB64);
  if (raw.length !== 32) throw new Error("master key must be 32 bytes");
  return await crypto.subtle.importKey("raw", raw.buffer, { name: "AES-GCM" }, false, [
    "encrypt",
    "decrypt"
  ]);
}
async function encryptTenantKey(master, plaintext) {
  const iv = new Uint8Array(12);
  crypto.getRandomValues(iv);
  const ct = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: "AES-GCM", iv: iv.buffer },
      master,
      new TextEncoder().encode(plaintext)
    )
  );
  const out = new Uint8Array(12 + ct.length);
  out.set(iv, 0);
  out.set(ct, 12);
  return bytesToBase64(out);
}
async function decryptTenantKey(master, stored) {
  const raw = base64ToBytes(stored);
  if (raw.length < 13) throw new Error("bad envelope");
  const iv = raw.slice(0, 12);
  const ct = raw.slice(12);
  const pt = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: iv.buffer },
    master,
    ct.buffer
  );
  return new TextDecoder().decode(pt);
}

// src/router.ts
var MODEL_31 = "gemini-3.1-flash-lite";
var MODEL_35 = "gemini-3.5-flash-lite";
var MODEL_EMBED = "gemini-embedding-001";
var MODEL_LIVE = "gemini-2.5-flash-native-audio-dialog";
var MODEL_GROQ = "openai/gpt-oss-120b";
var MODEL_GROQ_VISION = "qwen/qwen3.8-27b";
var GROQ_MODELS = [MODEL_GROQ, "openai/gpt-oss-20b", "qwen/qwen3.8-27b"];
var GROQ_API_URL = "https://api.groq.com/openai/v1/chat/completions";
var GROQ_MODELS_URL = "https://api.groq.com/openai/v1/models";
function isGroqModel(model) {
  return GROQ_MODELS.includes(model);
}
var LIVE_TEXT_MODELS = [MODEL_35, MODEL_31];
var RETIRED_MODELS = ["gemini-2.5-flash-lite", "text-embedding-004"];
var DEFAULT_PRICES = {
  [MODEL_31]: { in: 0.25, out: 1.5 },
  [MODEL_35]: { in: 0.3, out: 2.5 },
  [MODEL_EMBED]: { in: 0.15, out: 0 },
  // Groq free tier: $0 per token (no card, no billing) — cost always 0.
  [MODEL_GROQ]: { in: 0, out: 0 },
  "openai/gpt-oss-20b": { in: 0, out: 0 },
  "qwen/qwen3.8-27b": { in: 0, out: 0 }
};
var DEFAULT_CHAINS = {
  byok: {
    agent_plan: [MODEL_35, MODEL_31, MODEL_GROQ],
    quick_command: [MODEL_35, MODEL_31, MODEL_GROQ],
    casual_chat: [MODEL_35, MODEL_31, MODEL_GROQ],
    search_grounding: [MODEL_31, MODEL_35, MODEL_GROQ],
    live: [MODEL_LIVE],
    doc_extraction: [MODEL_35, MODEL_31],
    embeddings: [MODEL_EMBED],
    // D3 locked (captcha-solver DESIGN §2.2): vision chain, BYOK
    // quality-first. Groq leg is qwen3.8-27b (vision) — NEVER gpt-oss-120b.
    captcha_solve: [MODEL_35, MODEL_31, MODEL_GROQ_VISION],
    // R1 Main Executor: quality-first (architect/editor need the best
    // free model), Groq as the $0 backstop.
    main_executor: [MODEL_35, MODEL_31, MODEL_GROQ]
  },
  founder_pays: {
    agent_plan: [MODEL_31, MODEL_35, MODEL_GROQ],
    quick_command: [MODEL_31, MODEL_35, MODEL_GROQ],
    casual_chat: [MODEL_31, MODEL_35, MODEL_GROQ],
    search_grounding: [MODEL_31, MODEL_35, MODEL_GROQ],
    live: [MODEL_LIVE],
    doc_extraction: [MODEL_31, MODEL_35],
    embeddings: [MODEL_EMBED],
    captcha_solve: [MODEL_31, MODEL_35, MODEL_GROQ_VISION],
    main_executor: [MODEL_31, MODEL_35, MODEL_GROQ]
  }
};
var PLAN_LIMITS = {
  free: { replies: 100, e2b_runs: 0, cron_jobs: 0, devices: 1, skills: 45, docs: false },
  pro: { replies: 2500, e2b_runs: 30, cron_jobs: 5, devices: 3, skills: Number.MAX_SAFE_INTEGER, docs: true },
  business: { replies: 7500, e2b_runs: 100, cron_jobs: 20, devices: 10, skills: Number.MAX_SAFE_INTEGER, docs: true }
};
function planLimits(planTier) {
  return PLAN_LIMITS[planTier] ?? PLAN_LIMITS.free;
}
var MAX_INPUT_TOKENS = 5e3;
var MAX_CALLS_PER_TURN = 5;
var CALL_TIMEOUT_MS = 3e4;
var CIRCUIT_BREAKER_FAILURES = 5;
var CIRCUIT_BREAKER_MS = 5 * 6e4;
function loadRouterConfig(env) {
  const config = {
    prices: { ...DEFAULT_PRICES },
    chains: JSON.parse(JSON.stringify(DEFAULT_CHAINS))
  };
  const raw = env.ROUTER_CONFIG;
  if (raw) {
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch {
      throw new Error("ROUTER_CONFIG is not valid JSON");
    }
    const p = parsed;
    if (p.prices) for (const [k, v] of Object.entries(p.prices)) config.prices[k] = v;
    if (p.chains && typeof p.chains === "object") {
      for (const [mode, kinds] of Object.entries(p.chains)) {
        if (!config.chains[mode]) config.chains[mode] = {};
        for (const [kind, chain] of Object.entries(kinds)) {
          if (Array.isArray(chain)) config.chains[mode][kind] = chain;
        }
      }
    }
  }
  const flat = JSON.stringify(config);
  if (flat.includes("gemini-3.8")) throw new Error("router config: gemini-3.8 is block-listed in paid routes");
  for (const mode of Object.values(config.chains)) {
    for (const chain of Object.values(mode)) {
      for (const model of chain) {
        if (RETIRED_MODELS.includes(model)) {
          throw new Error(`router config: ${model} is retired and must never appear in a chain`);
        }
      }
    }
  }
  return config;
}
function costMicro(prices, model, inTok, outTok) {
  const p = prices[model];
  if (!p) return 0;
  return Math.round(inTok * p.in + outTok * p.out);
}
var sleepDefault = (ms) => new Promise((r) => setTimeout(r, ms));
var breaker = /* @__PURE__ */ new Map();
function breakerSkip(model, now3) {
  const b = breaker.get(model);
  return !!b && b.skipUntil > now3;
}
function breakerRecord(model, failed, now3) {
  const b = breaker.get(model) ?? { failures: 0, skipUntil: 0 };
  if (failed) {
    b.failures += 1;
    if (b.failures >= CIRCUIT_BREAKER_FAILURES) b.skipUntil = now3 + CIRCUIT_BREAKER_MS;
  } else {
    b.failures = 0;
    b.skipUntil = 0;
  }
  breaker.set(model, b);
}
function estimateTokens(messages, system) {
  let chars = system ? system.length : 0;
  for (const m of messages) chars += m.text.length;
  return Math.ceil(chars / 4);
}
function truncateMessages(messages, system) {
  let kept = [...messages];
  let truncated = false;
  for (let iter = 0; iter < 100 && estimateTokens(kept, system) > MAX_INPUT_TOKENS; iter++) {
    if (kept.length > 4) {
      kept = kept.slice(1);
      truncated = true;
      continue;
    }
    let longest = 0;
    for (let i = 1; i < kept.length; i++) {
      if (kept[i].text.length > kept[longest].text.length) longest = i;
    }
    const overChars = (estimateTokens(kept, system) - MAX_INPUT_TOKENS) * 4 + 100;
    const msg = kept[longest];
    if (msg.text.length <= overChars) {
      if (kept.length === 1) {
        kept[longest] = { ...msg, text: "" };
        truncated = true;
        break;
      }
      kept = kept.filter((_, i) => i !== longest);
    } else {
      kept[longest] = { ...msg, text: msg.text.slice(overChars) };
    }
    truncated = true;
  }
  return { messages: kept, truncated };
}
function toGeminiContents(messages, imageB64) {
  const contents = messages.map((m) => ({ role: m.role, parts: [{ text: m.text }] }));
  if (imageB64 && contents.length > 0) {
    contents[contents.length - 1].parts.push({
      inlineData: { mimeType: "image/png", data: imageB64 }
    });
  }
  return contents;
}
async function callGemini(deps, model, apiKey, req, messages) {
  const timeoutMs = deps.timeoutMs ?? CALL_TIMEOUT_MS;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    if (model === MODEL_EMBED) {
      const text2 = messages.map((m) => m.text).join("\n");
      const res2 = await (deps.fetchFn ?? fetch)(
        `https://generativelanguage.googleapis.com/v1beta/models/${model}:embedContent`,
        {
          method: "POST",
          headers: { "x-goog-api-key": apiKey, "Content-Type": "application/json" },
          body: JSON.stringify({ content: { parts: [{ text: text2 }] } }),
          signal: ctrl.signal
        }
      );
      if (!res2.ok) return classifyError(res2.status, await safeText(res2));
      const data2 = await res2.json();
      const values = data2.embedding?.values;
      if (!values) return { retryable: true, status: res2.status, inputTokens: 0, outputTokens: 0, error: "empty_embedding", errorCode: "empty_response" };
      return {
        retryable: false,
        status: res2.status,
        embedding: values,
        inputTokens: data2.usageMetadata?.promptTokenCount ?? 0,
        outputTokens: 0
      };
    }
    const body = { contents: toGeminiContents(messages, req.image_b64) };
    if (req.system) body.systemInstruction = { parts: [{ text: req.system }] };
    if (req.response_schema) {
      body.generationConfig = { responseMimeType: "application/json", responseSchema: req.response_schema };
    }
    const res = await (deps.fetchFn ?? fetch)(
      `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
      {
        method: "POST",
        headers: { "x-goog-api-key": apiKey, "Content-Type": "application/json" },
        body: JSON.stringify(body),
        signal: ctrl.signal
      }
    );
    if (!res.ok) return classifyError(res.status, await safeText(res));
    const data = await res.json();
    if (data.promptFeedback?.blockReason || data.candidates?.[0]?.finishReason === "SAFETY") {
      return { retryable: false, status: res.status, inputTokens: 0, outputTokens: 0, error: "safety_blocked", errorCode: "safety_blocked" };
    }
    const parts = data.candidates?.[0]?.content?.parts ?? [];
    const text = parts.map((p) => p.text ?? "").join("");
    if (!text) {
      return { retryable: true, status: res.status, inputTokens: 0, outputTokens: 0, error: "empty_response", errorCode: "empty_response" };
    }
    const meta = data.usageMetadata;
    if (!meta || typeof meta.promptTokenCount !== "number" || typeof meta.candidatesTokenCount !== "number") {
      return { retryable: false, status: res.status, inputTokens: 0, outputTokens: 0, error: "usage_metadata_missing", errorCode: "usage_metadata_missing" };
    }
    return {
      retryable: false,
      status: res.status,
      text,
      inputTokens: meta.promptTokenCount,
      outputTokens: meta.candidatesTokenCount
    };
  } catch (e) {
    if (e?.name === "AbortError") {
      return { retryable: true, status: 0, inputTokens: 0, outputTokens: 0, error: "timeout", errorCode: "timeout" };
    }
    return { retryable: true, status: 0, inputTokens: 0, outputTokens: 0, error: String(e?.message ?? e).slice(0, 200), errorCode: "network_error" };
  } finally {
    clearTimeout(timer);
  }
}
async function safeText(res) {
  try {
    return await res.text();
  } catch {
    return "";
  }
}
function classifyError(status, bodyText) {
  const lower = bodyText.toLowerCase();
  if (status === 429) return { retryable: true, status, inputTokens: 0, outputTokens: 0, error: "rate_limited", errorCode: "rate_limited" };
  if (status >= 500) return { retryable: true, status, inputTokens: 0, outputTokens: 0, error: `upstream_${status}`, errorCode: "upstream_error" };
  if (status === 404 && (lower.includes("not found") || lower.includes("not_found"))) {
    return { retryable: true, status, inputTokens: 0, outputTokens: 0, error: "model_not_found", errorCode: "model_not_found" };
  }
  if (status === 401) {
    return { retryable: false, status, inputTokens: 0, outputTokens: 0, error: "invalid_key", errorCode: "invalid_key" };
  }
  if (status === 400 && (lower.includes("api_key_invalid") || lower.includes("api key not valid") || lower.includes("invalid_api_key") || lower.includes("incorrect api key"))) {
    return { retryable: false, status, inputTokens: 0, outputTokens: 0, error: "invalid_key", errorCode: "invalid_key" };
  }
  return { retryable: false, status, inputTokens: 0, outputTokens: 0, error: `upstream_${status}`, errorCode: "upstream_error" };
}
function toGroqMessages(messages, system, imageB64) {
  const out = [];
  if (system) out.push({ role: "system", content: system });
  for (const m of messages) out.push({ role: m.role === "model" ? "assistant" : "user", content: m.text });
  if (imageB64 && out.length > 0) {
    for (let i = out.length - 1; i >= 0; i--) {
      if (out[i].role === "user" && typeof out[i].content === "string") {
        out[i] = {
          role: "user",
          content: [
            { type: "text", text: out[i].content },
            { type: "image_url", image_url: { url: `data:image/png;base64,${imageB64}` } }
          ]
        };
        break;
      }
    }
  }
  return out;
}
async function callGroq(deps, model, apiKey, req, messages) {
  const timeoutMs = deps.timeoutMs ?? CALL_TIMEOUT_MS;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await (deps.fetchFn ?? fetch)(GROQ_API_URL, {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({ model, messages: toGroqMessages(messages, req.system, req.image_b64) }),
      signal: ctrl.signal
    });
    if (!res.ok) return classifyError(res.status, await safeText(res));
    const data = await res.json();
    const text = data.choices?.[0]?.message?.content ?? "";
    if (!text) {
      return { retryable: true, status: res.status, inputTokens: 0, outputTokens: 0, error: "empty_response", errorCode: "empty_response" };
    }
    const usage = data.usage;
    if (!usage || typeof usage.prompt_tokens !== "number" || typeof usage.completion_tokens !== "number") {
      return { retryable: false, status: res.status, inputTokens: 0, outputTokens: 0, error: "usage_metadata_missing", errorCode: "usage_metadata_missing" };
    }
    return {
      retryable: false,
      status: res.status,
      text,
      inputTokens: usage.prompt_tokens,
      outputTokens: usage.completion_tokens
    };
  } catch (e) {
    if (e?.name === "AbortError") {
      return { retryable: true, status: 0, inputTokens: 0, outputTokens: 0, error: "timeout", errorCode: "timeout" };
    }
    return { retryable: true, status: 0, inputTokens: 0, outputTokens: 0, error: String(e?.message ?? e).slice(0, 200), errorCode: "network_error" };
  } finally {
    clearTimeout(timer);
  }
}
async function resolveGroqKey(deps, tenant, billingMode) {
  if (billingMode === "founder_pays") {
    return deps.founderGroqKey ? { key: deps.founderGroqKey, reason: "" } : { key: null, reason: "no_key" };
  }
  if (!tenant.groq_key_enc) return { key: null, reason: "no_key" };
  if (!deps.masterKeyB64) return { key: null, reason: "decrypt_failed" };
  try {
    const master = await importMasterKey(deps.masterKeyB64);
    return { key: await decryptTenantKey(master, tenant.groq_key_enc), reason: "" };
  } catch {
    return { key: null, reason: "decrypt_failed" };
  }
}
function failResult(attempted, errorCode, error, ms) {
  return {
    ok: false,
    input_tokens: 0,
    output_tokens: 0,
    cost_usd_micro: 0,
    attempted_models: attempted,
    truncated: false,
    status: "failed",
    error,
    error_code: errorCode,
    ms
  };
}
async function routeLlm(deps, req) {
  const now3 = deps.nowMs ? deps.nowMs() : Date.now();
  const started = now3;
  const ms = () => (deps.nowMs ? deps.nowMs() : Date.now()) - started;
  const config = deps.config ?? loadRouterConfig({});
  const tenantId = req.tenant_id;
  const deviceId = req.device_id ?? "";
  if (req.kind === "live") {
    return failResult([], "live_not_routed", "Live mode server router se nahi chalta \u2014 phone ka Live path use karo", ms());
  }
  if (!tenantId || !req.turn_id || !req.messages || req.messages.length === 0) {
    return failResult([], "bad_request", "tenant_id, turn_id aur messages chahiye", ms());
  }
  if (!req.messages.every((m) => m != null && typeof m.text === "string")) {
    return failResult([], "bad_request", "har message me string text chahiye", ms());
  }
  if (req.kind === "captcha_solve" && !req.image_b64) {
    return failResult([], "bad_request", "captcha_solve needs an image_b64 challenge image", ms());
  }
  const tenant = await getTenant(deps.db, tenantId);
  if (!tenant) return failResult([], "tenant_not_found", "tenant nahi mila", ms());
  const plan = PLAN_LIMITS[tenant.plan_tier] ?? PLAN_LIMITS.free;
  const billingMode = tenant.billing_mode === "founder_pays" ? "founder_pays" : "byok";
  if (req.kind === "doc_extraction" && !plan.docs) {
    await recordUsage(deps.db, {
      tenant_id: tenantId,
      turn_id: req.turn_id,
      model: "",
      attempted_models: [],
      input_tokens: 0,
      output_tokens: 0,
      cost_usd_micro: 0,
      billing_mode: billingMode,
      status: "refused_cap"
    }, now3, false);
    return { ...failResult([], "plan_docs_not_allowed", "Doc extraction Pro plan me hai", ms()), status: "refused_cap" };
  }
  const chain = config.chains[billingMode]?.[req.kind] ?? config.chains.byok[req.kind] ?? [];
  if (chain.length === 0) return failResult([], "no_route", "Is request kind ke liye koi route nahi", ms());
  let apiKey = null;
  let groqKeyPre = null;
  let groqPreResolved = false;
  if (billingMode === "byok") {
    if (tenant.gemini_key_enc) {
      if (!deps.masterKeyB64) {
        return failResult([], "key_vault_not_configured", "Server key vault setup nahi hai", ms());
      }
      try {
        const master = await importMasterKey(deps.masterKeyB64);
        apiKey = await decryptTenantKey(master, tenant.gemini_key_enc);
      } catch {
        return failResult([], "key_decrypt_failed", "Saved key khul nahi rahi \u2014 key dobara dalo", ms());
      }
    } else {
      if (tenant.groq_key_enc) {
        if (!deps.masterKeyB64) {
          return failResult([], "key_vault_not_configured", "Server key vault setup nahi hai", ms());
        }
        try {
          const master = await importMasterKey(deps.masterKeyB64);
          groqKeyPre = await decryptTenantKey(master, tenant.groq_key_enc);
          groqPreResolved = true;
        } catch {
          return failResult([], "key_decrypt_failed", "Saved key khul nahi rahi \u2014 key dobara dalo", ms());
        }
      } else if (deps.founderGroqKey) {
        groqKeyPre = deps.founderGroqKey;
        groqPreResolved = true;
      }
      if (!groqPreResolved) {
        await recordUsage(deps.db, {
          tenant_id: tenantId,
          turn_id: req.turn_id,
          model: "",
          attempted_models: [],
          input_tokens: 0,
          output_tokens: 0,
          cost_usd_micro: 0,
          billing_mode: billingMode,
          status: "refused_cap"
        }, now3, false);
        return { ...failResult([], "byok_required", "Server AI ke liye apni Gemini key jodo \u2014 AI Brain \u2192 Keys", ms()), status: "refused_cap" };
      }
      if (!chain.some((m) => isGroqModel(m))) {
        await recordUsage(deps.db, {
          tenant_id: tenantId,
          turn_id: req.turn_id,
          model: "",
          attempted_models: [],
          input_tokens: 0,
          output_tokens: 0,
          cost_usd_micro: 0,
          billing_mode: billingMode,
          status: "refused_cap"
        }, now3, false);
        return { ...failResult([], "byok_required", "Is kaam ke liye Gemini key chahiye \u2014 Groq se nahi hota", ms()), status: "refused_cap" };
      }
    }
  } else {
    if (!deps.founderKey) {
      return failResult([], "founder_key_missing", "Founder-pays mode abhi band hai \u2014 card approval ke baad khulega", ms());
    }
    apiKey = deps.founderKey;
  }
  if (req.kind !== "main_executor") {
    const usage = await getMonthUsage(deps.db, tenantId, currentPeriod(now3));
    if (usage.replies >= plan.replies) {
      await recordUsage(deps.db, {
        tenant_id: tenantId,
        turn_id: req.turn_id,
        model: "",
        attempted_models: [],
        input_tokens: 0,
        output_tokens: 0,
        cost_usd_micro: 0,
        billing_mode: billingMode,
        status: "refused_cap"
      }, now3, false);
      return { ...failResult([], "replies_cap", "Is mahine ke replies khatam \u2014 upgrade karo ya agle mahine ka intezaar karo", ms()), status: "refused_cap" };
    }
    const turnCalls = await countTurnCalls(deps.db, req.turn_id);
    if (turnCalls >= MAX_CALLS_PER_TURN) {
      return { ...failResult([], "turn_calls_cap", "Is turn me 5 calls ho chuke \u2014 aage badhaun ya rukun?", ms()), status: "refused_cap" };
    }
  }
  const { messages, truncated } = truncateMessages(req.messages, req.system);
  const attempted = [];
  const sleep = deps.sleepFn ?? sleepDefault;
  let lastError = null;
  let groqKey = groqKeyPre;
  let groqResolved = groqPreResolved;
  let groqSkipReason = "no_key";
  for (let i = 0; i < chain.length; i++) {
    const model = chain[i];
    if (breakerSkip(model, now3)) {
      await insertTrace(deps.db, tenantId, deviceId, "router_circuit_break", {
        turn_id: req.turn_id,
        model,
        skipped: true
      });
      continue;
    }
    if (!isGroqModel(model) && !apiKey) {
      await insertTrace(deps.db, tenantId, deviceId, "router_gemini_skipped", {
        turn_id: req.turn_id,
        model,
        reason: "no_gemini_key"
      });
      continue;
    }
    if (req.kind === "captcha_solve" && isGroqModel(model) && model !== MODEL_GROQ_VISION) {
      await insertTrace(deps.db, tenantId, deviceId, "router_groq_skipped", {
        turn_id: req.turn_id,
        model,
        reason: "text_only_model"
      });
      continue;
    }
    let groqApiKey = null;
    if (isGroqModel(model)) {
      if (!groqResolved) {
        groqResolved = true;
        const resolved = await resolveGroqKey(deps, tenant, billingMode);
        groqKey = resolved.key;
        groqSkipReason = resolved.reason;
      }
      if (!groqKey) {
        await insertTrace(deps.db, tenantId, deviceId, "router_groq_skipped", {
          turn_id: req.turn_id,
          model,
          reason: groqSkipReason
        });
        continue;
      }
      groqApiKey = groqKey;
    }
    attempted.push(model);
    const outcome = groqApiKey ? await callGroq(deps, model, groqApiKey, req, messages) : await callGemini(deps, model, apiKey, req, messages);
    if (outcome.retryable) {
      breakerRecord(model, true, now3);
      lastError = outcome;
      if (i < chain.length - 1) await sleep(1e3 * 2 ** i);
      continue;
    }
    if (outcome.error) {
      breakerRecord(model, true, now3);
      await recordUsage(deps.db, {
        tenant_id: tenantId,
        turn_id: req.turn_id,
        model,
        attempted_models: attempted,
        input_tokens: 0,
        output_tokens: 0,
        cost_usd_micro: 0,
        billing_mode: billingMode,
        status: "failed"
      });
      await insertTrace(deps.db, tenantId, deviceId, "router_call", {
        turn_id: req.turn_id,
        kind: req.kind,
        model,
        attempted_models: attempted,
        status: "failed",
        error: outcome.errorCode,
        ms: ms(),
        truncated
      });
      return { ...failResult(attempted, outcome.errorCode ?? "upstream_error", outcome.error, ms()), status: "failed" };
    }
    breakerRecord(model, false, now3);
    const cost = costMicro(config.prices, model, outcome.inputTokens, outcome.outputTokens);
    const status = i === 0 ? "ok" : "fallback_used";
    await recordUsage(deps.db, {
      tenant_id: tenantId,
      turn_id: req.turn_id,
      model,
      attempted_models: attempted,
      input_tokens: outcome.inputTokens,
      output_tokens: outcome.outputTokens,
      cost_usd_micro: cost,
      billing_mode: billingMode,
      status
    });
    await insertTrace(deps.db, tenantId, deviceId, "router_call", {
      turn_id: req.turn_id,
      kind: req.kind,
      model,
      attempted_models: attempted,
      input_tokens: outcome.inputTokens,
      output_tokens: outcome.outputTokens,
      cost_usd_micro: cost,
      status,
      ms: ms(),
      truncated
    });
    return {
      ok: true,
      model,
      text: outcome.text,
      embedding: outcome.embedding,
      input_tokens: outcome.inputTokens,
      output_tokens: outcome.outputTokens,
      cost_usd_micro: cost,
      attempted_models: attempted,
      truncated,
      status,
      ms: ms()
    };
  }
  const errCode = lastError?.errorCode ?? "all_models_skipped";
  const errText = lastError?.error ?? "AI abhi jawab nahi de pa raha, thodi der me try karo";
  await recordUsage(deps.db, {
    tenant_id: tenantId,
    turn_id: req.turn_id,
    model: attempted[attempted.length - 1] ?? "",
    attempted_models: attempted,
    input_tokens: 0,
    output_tokens: 0,
    cost_usd_micro: 0,
    billing_mode: billingMode,
    status: "failed"
  });
  await insertTrace(deps.db, tenantId, deviceId, "router_call", {
    turn_id: req.turn_id,
    kind: req.kind,
    attempted_models: attempted,
    status: "failed",
    error: errCode,
    ms: ms(),
    truncated
  });
  return { ...failResult(attempted, errCode, errText, ms()), status: "failed" };
}
async function completeTurn(db, tenantId, turnId, success, nowMs = Date.now()) {
  if (success) await recordReply(db, tenantId, nowMs);
  await insertTrace(db, tenantId, "", "turn_complete", { turn_id: turnId, success });
}
async function validateGeminiKey(apiKey, fetchFn = fetch) {
  for (const model of LIVE_TEXT_MODELS) {
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 15e3);
      try {
        const res = await fetchFn(
          `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
          {
            method: "POST",
            headers: { "x-goog-api-key": apiKey, "Content-Type": "application/json" },
            body: JSON.stringify({ contents: [{ role: "user", parts: [{ text: "hi" }] }] }),
            signal: ctrl.signal
          }
        );
        if (res.ok) return true;
        if (res.status === 404) continue;
        return false;
      } finally {
        clearTimeout(timer);
      }
    } catch {
      return false;
    }
  }
  return false;
}
async function validateGroqKey(apiKey, fetchFn = fetch) {
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 15e3);
    try {
      const res = await fetchFn(GROQ_MODELS_URL, {
        method: "GET",
        headers: { Authorization: `Bearer ${apiKey}` },
        signal: ctrl.signal
      });
      return res.ok;
    } finally {
      clearTimeout(timer);
    }
  } catch {
    return false;
  }
}

// src/memory.ts
var MEMORY_CAP_PER_TENANT = 2e3;
var MAX_MEMORY_CONTENT_CHARS = 4e3;
function cosineSimilarity(a, b) {
  if (a.length === 0 || b.length === 0) return 0;
  const n = Math.min(a.length, b.length);
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < n; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  if (na === 0 || nb === 0) return 0;
  return dot / (Math.sqrt(na) * Math.sqrt(nb));
}
async function embedText(deps, tenantId, text, turnId) {
  const result = await routeLlm(
    {
      db: deps.db,
      fetchFn: deps.fetchFn,
      masterKeyB64: deps.masterKeyB64,
      founderKey: deps.founderKey,
      config: deps.config ?? loadRouterConfig({})
    },
    { tenant_id: tenantId, turn_id: turnId, kind: "embeddings", messages: [{ role: "user", text }] }
  );
  if (!result.ok || !result.embedding) {
    return { ok: false, error: result.error ?? "embedding_failed", error_code: result.error_code ?? "embedding_failed" };
  }
  return { ok: true, embedding: result.embedding };
}
function parseDocExtractionFacts(raw) {
  let cleaned = (raw ?? "").trim();
  if (cleaned.startsWith("```")) {
    cleaned = cleaned.replace(/^`+/, "").replace(/`+$/, "").trim();
    if (cleaned.toLowerCase().startsWith("json")) {
      cleaned = cleaned.slice(4).trim();
    }
  }
  let parsed;
  try {
    parsed = JSON.parse(cleaned);
  } catch (e) {
    throw new Error(`router reply is not JSON: ${e instanceof Error ? e.message : String(e)}`);
  }
  if (typeof parsed !== "object" || parsed === null || !Array.isArray(parsed.facts)) {
    throw new Error("router reply has no facts array");
  }
  return parsed.facts.filter((f) => typeof f === "string" && f.trim().length > 0).map((f) => f.trim());
}
async function storeMemory(db, tenantId, content, kind, embedding, nowMs = Date.now()) {
  const countRow = await db.prepare("SELECT COUNT(*) AS n FROM memories WHERE tenant_id = ?").bind(tenantId).first();
  if ((countRow?.n ?? 0) >= MEMORY_CAP_PER_TENANT) {
    const oldest = await db.prepare("SELECT id FROM memories WHERE tenant_id = ? ORDER BY created_at ASC LIMIT 1").bind(tenantId).first();
    if (oldest) {
      await db.prepare("DELETE FROM memories WHERE id = ?").bind(oldest.id).run();
    }
  }
  await db.prepare("INSERT INTO memories (tenant_id, content, embedding, kind, created_at) VALUES (?, ?, ?, ?, ?)").bind(tenantId, content, JSON.stringify(embedding), kind, nowMs).run();
  const row = await db.prepare("SELECT id FROM memories WHERE tenant_id = ? AND created_at = ? ORDER BY id DESC LIMIT 1").bind(tenantId, nowMs).first();
  if (!row) throw new Error("memory insert failed");
  return row.id;
}
async function searchMemories(db, tenantId, queryEmbedding, topK) {
  const res = await db.prepare("SELECT id, tenant_id, content, embedding, kind, created_at FROM memories WHERE tenant_id = ?").bind(tenantId).all();
  const rows = res.results ?? [];
  const scored = rows.map((r) => {
    let emb = null;
    try {
      const parsed = JSON.parse(r.embedding ?? "null");
      if (Array.isArray(parsed) && parsed.every((v) => typeof v === "number")) emb = parsed;
    } catch {
      emb = null;
    }
    return {
      id: r.id,
      content: r.content,
      kind: r.kind,
      score: emb ? cosineSimilarity(queryEmbedding, emb) : 0,
      created_at: r.created_at
    };
  });
  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, Math.max(1, topK));
}
async function wipeMemories(db, tenantId) {
  const countRow = await db.prepare("SELECT COUNT(*) AS n FROM memories WHERE tenant_id = ?").bind(tenantId).first();
  const n = countRow?.n ?? 0;
  await db.prepare("DELETE FROM memories WHERE tenant_id = ?").bind(tenantId).run();
  return n;
}
async function deleteMemory(db, tenantId, memoryId) {
  const row = await db.prepare("SELECT id FROM memories WHERE id = ? AND tenant_id = ?").bind(memoryId, tenantId).first();
  if (!row) return { deleted: false };
  await db.prepare("DELETE FROM memories WHERE id = ? AND tenant_id = ?").bind(memoryId, tenantId).run();
  return { deleted: true };
}
async function listMemoriesByKind(db, tenantId, kind, limit) {
  const res = await db.prepare(
    "SELECT id, content, kind, created_at FROM memories WHERE tenant_id = ? AND kind = ? ORDER BY created_at DESC LIMIT ?"
  ).bind(tenantId, kind, Math.max(1, Math.floor(limit))).all();
  return (res.results ?? []).map((r) => ({ id: r.id, content: r.content, kind: r.kind, score: 0, created_at: r.created_at }));
}
async function loadApprovedPatterns(db, limit) {
  const out = [];
  const cap = Math.max(1, Math.floor(limit));
  const admin = await db.prepare(
    "SELECT id, template, source, use_count FROM learned_patterns WHERE approved = 1 AND source = ? ORDER BY use_count DESC LIMIT ?"
  ).bind("admin", cap).all();
  out.push(...admin.results ?? []);
  if (out.length < cap) {
    const user = await db.prepare(
      "SELECT id, template, source, use_count FROM learned_patterns WHERE approved = 1 AND source IN (?, ?) ORDER BY use_count DESC LIMIT ?"
    ).bind("user", "phone", cap - out.length).all();
    out.push(...user.results ?? []);
  }
  return out;
}
var QDRANT_COLLECTION = "omnijarvis_memories";
function qdrantStatus(env) {
  return { configured: Boolean(env.QDRANT_URL && env.QDRANT_API_KEY) };
}
function qdrantBase(env) {
  return (env.QDRANT_URL ?? "").replace(/\/+$/, "");
}
function qdrantHeaders(env) {
  return { "api-key": env.QDRANT_API_KEY ?? "", "Content-Type": "application/json" };
}
async function qdrantEnsureCollection(env, vectorSize, opts = {}) {
  const fetchFn = opts.fetchFn ?? fetch;
  const base = qdrantBase(env);
  try {
    const get = await fetchFn(`${base}/collections/${QDRANT_COLLECTION}`, {
      headers: qdrantHeaders(env)
    });
    if (get.ok) {
      let schema = null;
      try {
        const data = await get.json();
        schema = data?.result?.payload_schema ?? null;
      } catch {
        schema = null;
      }
      return qdrantEnsureTenantIndex(env, base, fetchFn, schema);
    }
    if (get.status !== 404) return false;
    const put = await fetchFn(`${base}/collections/${QDRANT_COLLECTION}`, {
      method: "PUT",
      headers: qdrantHeaders(env),
      body: JSON.stringify({ vectors: { size: vectorSize, distance: "Cosine" } })
    });
    if (!put.ok) return false;
    return qdrantEnsureTenantIndex(env, base, fetchFn, {});
  } catch {
    return false;
  }
}
async function qdrantEnsureTenantIndex(env, base, fetchFn, payloadSchema) {
  if (payloadSchema && "tenant_id" in payloadSchema) return true;
  try {
    const res = await fetchFn(`${base}/collections/${QDRANT_COLLECTION}/index`, {
      method: "PUT",
      headers: qdrantHeaders(env),
      body: JSON.stringify({ field_name: "tenant_id", field_schema: "keyword" })
    });
    return res.ok;
  } catch {
    return false;
  }
}
function qdrantPointId(memoryId) {
  return memoryId;
}
async function qdrantUpsert(env, tenantId, memoryId, embedding, meta = {}, opts = {}) {
  if (!qdrantStatus(env).configured) return { ok: false, error: "qdrant_not_configured" };
  if (!Number.isFinite(memoryId) || embedding.length === 0) {
    return { ok: false, error: "qdrant_error" };
  }
  const fetchFn = opts.fetchFn ?? fetch;
  const base = qdrantBase(env);
  try {
    const ensured = await qdrantEnsureCollection(env, embedding.length, opts);
    if (!ensured) return { ok: false, error: "qdrant_error" };
    const res = await fetchFn(`${base}/collections/${QDRANT_COLLECTION}/points`, {
      method: "PUT",
      headers: qdrantHeaders(env),
      body: JSON.stringify({
        points: [
          {
            id: qdrantPointId(memoryId),
            vector: embedding,
            payload: {
              tenant_id: tenantId,
              memory_id: memoryId,
              kind: meta.kind ?? "fact",
              content: meta.content ?? "",
              created_at: meta.created_at ?? 0
            }
          }
        ]
      })
    });
    if (!res.ok) return { ok: false, error: "qdrant_error" };
    return { ok: true };
  } catch {
    return { ok: false, error: "qdrant_error" };
  }
}
async function qdrantQuery(env, tenantId, queryEmbedding, topK, opts = {}) {
  if (!qdrantStatus(env).configured) return { ok: false, error: "qdrant_not_configured" };
  if (queryEmbedding.length === 0) return { ok: false, error: "qdrant_error" };
  const fetchFn = opts.fetchFn ?? fetch;
  const base = qdrantBase(env);
  try {
    const res = await fetchFn(`${base}/collections/${QDRANT_COLLECTION}/points/search`, {
      method: "POST",
      headers: qdrantHeaders(env),
      body: JSON.stringify({
        vector: queryEmbedding,
        filter: { must: [{ key: "tenant_id", match: { value: tenantId } }] },
        limit: Math.max(1, topK),
        with_payload: true
      })
    });
    if (!res.ok) return { ok: false, error: "qdrant_error" };
    const data = await res.json();
    const hits = (data.result ?? []).map((r) => {
      const p = r.payload ?? {};
      return {
        id: typeof p.memory_id === "number" ? p.memory_id : 0,
        content: typeof p.content === "string" ? p.content : "",
        kind: typeof p.kind === "string" ? p.kind : "fact",
        score: typeof r.score === "number" ? r.score : 0,
        created_at: typeof p.created_at === "number" ? p.created_at : 0
      };
    });
    return { ok: true, hits };
  } catch {
    return { ok: false, error: "qdrant_error" };
  }
}
async function mirrorMemoryToQdrant(env, tenantId, memoryId, embedding, meta = {}, opts = {}) {
  if (!qdrantStatus(env).configured) return { mirrored: false };
  try {
    const res = await qdrantUpsert(env, tenantId, memoryId, embedding, {
      content: meta.content ?? "",
      kind: meta.kind ?? "fact",
      created_at: meta.created_at ?? Date.now()
    }, opts);
    if (res.ok) return { mirrored: true };
    return { mirrored: false, error: res.error ?? "qdrant_error" };
  } catch {
    return { mirrored: false, error: "qdrant_error" };
  }
}
async function qdrantDeleteByTenant(env, tenantId, opts = {}) {
  if (!qdrantStatus(env).configured) return { ok: false, error: "qdrant_not_configured" };
  const fetchFn = opts.fetchFn ?? fetch;
  const base = qdrantBase(env);
  try {
    const res = await fetchFn(`${base}/collections/${QDRANT_COLLECTION}/points/delete`, {
      method: "POST",
      headers: qdrantHeaders(env),
      body: JSON.stringify({
        filter: { must: [{ key: "tenant_id", match: { value: tenantId } }] },
        wait: true
      })
    });
    if (!res.ok) return { ok: false, error: "qdrant_error" };
    return { ok: true, deleted: true };
  } catch {
    return { ok: false, error: "qdrant_error" };
  }
}
async function qdrantDeletePoint(env, memoryId, opts = {}) {
  if (!qdrantStatus(env).configured) return { ok: false, error: "qdrant_not_configured" };
  if (!Number.isFinite(memoryId) || memoryId <= 0) return { ok: false, error: "qdrant_error" };
  const fetchFn = opts.fetchFn ?? fetch;
  const base = qdrantBase(env);
  try {
    const res = await fetchFn(`${base}/collections/${QDRANT_COLLECTION}/points/delete`, {
      method: "POST",
      headers: qdrantHeaders(env),
      body: JSON.stringify({ points: [qdrantPointId(memoryId)], wait: true })
    });
    if (!res.ok) return { ok: false, error: "qdrant_error" };
    return { ok: true, deleted: true };
  } catch {
    return { ok: false, error: "qdrant_error" };
  }
}
async function searchMemoriesSemantic(db, tenantId, queryEmbedding, topK, deps) {
  if (qdrantStatus(deps.qdrantEnv).configured) {
    const res = await qdrantQuery(deps.qdrantEnv, tenantId, queryEmbedding, topK, { fetchFn: deps.fetchFn });
    if (res.ok && res.hits) return { hits: res.hits, source: "qdrant" };
  }
  const hits = await searchMemories(db, tenantId, queryEmbedding, topK);
  return { hits, source: "d1" };
}
async function listMemoriesForBackfill(db, tenantId, afterId, limit) {
  const res = await db.prepare(
    "SELECT id, content, embedding, kind, created_at FROM memories WHERE tenant_id = ? AND id > ? AND embedding IS NOT NULL ORDER BY id ASC LIMIT ?"
  ).bind(tenantId, Math.max(0, Math.floor(afterId)), Math.max(1, Math.floor(limit))).all();
  const rows = [];
  for (const r of res.results ?? []) {
    let emb = null;
    try {
      const parsed = JSON.parse(r.embedding ?? "null");
      if (Array.isArray(parsed) && parsed.every((v) => typeof v === "number")) emb = parsed;
    } catch {
      emb = null;
    }
    if (!emb || emb.length === 0) continue;
    rows.push({ id: r.id, content: r.content, embedding: emb, kind: r.kind, created_at: r.created_at });
  }
  return rows;
}

// src/sync.ts
var SYNC_MEMORY_MAX_ROWS = 100;
async function handleSync(db, req, rawRowsJson, embedDeps, qdrantEnv) {
  const device = await getDevice(db, req.device_id);
  if (!device || device.enabled === 0) {
    return { ok: false, server_seq: 0, accepted: 0, error: "device_not_paired" };
  }
  if (!isTimestampFresh(req.ts, Date.now())) {
    return { ok: false, server_seq: 0, accepted: 0, error: "stale_timestamp" };
  }
  const valid = await verifySignature(
    device.public_key,
    req.sig,
    req.device_id,
    req.nonce,
    req.ts,
    rawRowsJson
  );
  if (!valid) {
    return { ok: false, server_seq: 0, accepted: 0, error: "bad_signature" };
  }
  let accepted = 0;
  if (req.table === "traces") {
    for (const row of req.rows) {
      const kind = typeof row.kind === "string" ? row.kind : "unknown";
      const detail = row.detail ?? {};
      await insertTrace(db, device.tenant_id, req.device_id, kind, detail);
      accepted++;
    }
  } else if (req.table === "memories") {
    if (req.rows.length > SYNC_MEMORY_MAX_ROWS) {
      return { ok: false, server_seq: 0, accepted: 0, error: "too_many_rows" };
    }
    if (!embedDeps) {
      return { ok: false, server_seq: 0, accepted: 0, error: "embed_unavailable" };
    }
    const clean2 = [];
    for (const row of req.rows) {
      const content = typeof row.content === "string" ? row.content.trim() : "";
      if (!content) return { ok: false, server_seq: 0, accepted: 0, error: "content_required" };
      if (content.length > 4e3) return { ok: false, server_seq: 0, accepted: 0, error: "content_too_long" };
      const kind = typeof row.kind === "string" && row.kind.trim() ? row.kind : "fact";
      clean2.push({ content, kind });
    }
    const embeddings = [];
    for (let i = 0; i < clean2.length; i++) {
      const emb = await embedText(embedDeps, device.tenant_id, clean2[i].content, `sync-mem-${Date.now()}-${i}`);
      if (!emb.ok) {
        return { ok: false, server_seq: 0, accepted: 0, error: emb.error_code };
      }
      embeddings.push(emb.embedding);
    }
    for (let i = 0; i < clean2.length; i++) {
      const storedId = await storeMemory(db, device.tenant_id, clean2[i].content, clean2[i].kind, embeddings[i]);
      const mirrored = await mirrorMemoryToQdrant(qdrantEnv ?? {}, device.tenant_id, storedId, embeddings[i], {
        content: clean2[i].content,
        kind: clean2[i].kind
      });
      if (!mirrored.mirrored && mirrored.error) {
        await insertTrace(db, device.tenant_id, req.device_id, "memory_qdrant_mirror_failed", {
          memory_id: storedId,
          kind: clean2[i].kind,
          reason: mirrored.error
        });
      }
      accepted++;
    }
  } else if (req.table === "events") {
    for (const row of req.rows) {
      const turn = typeof row.turn === "string" ? row.turn.slice(0, 4e3) : "";
      const action = typeof row.action === "string" ? row.action.slice(0, 4e3) : "";
      if (!action.trim()) continue;
      const result = typeof row.result === "string" ? row.result.slice(0, 4e3) : "";
      const screenMeaning = typeof row.screen_meaning === "string" ? row.screen_meaning.slice(0, 2e3) : "";
      await db.prepare(
        "INSERT INTO jarvis_events (tenant_id, device_id, turn, action, result, screen_meaning, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)"
      ).bind(device.tenant_id, req.device_id, turn, action, result, screenMeaning, Date.now()).run();
      accepted++;
    }
  } else {
    const period = (/* @__PURE__ */ new Date()).toISOString().slice(0, 7);
    let replies = 0;
    let e2bRuns = 0;
    for (const row of req.rows) {
      replies += typeof row.replies === "number" ? row.replies : 0;
      e2bRuns += typeof row.e2b_runs === "number" ? row.e2b_runs : 0;
    }
    if (replies !== 0 || e2bRuns !== 0) {
      await db.prepare(
        "INSERT INTO usage_counters (tenant_id, period, replies, e2b_runs) VALUES (?, ?, ?, ?) ON CONFLICT(tenant_id, period) DO UPDATE SET replies = usage_counters.replies + excluded.replies, e2b_runs = usage_counters.e2b_runs + excluded.e2b_runs"
      ).bind(device.tenant_id, period, replies, e2bRuns).run();
      accepted = req.rows.length;
    }
  }
  const seqRow = await db.prepare("SELECT last_seq FROM sync_state WHERE device_id = ? AND table_name = ?").bind(req.device_id, req.table).first();
  const serverSeq = seqRow ? seqRow.last_seq : 0;
  await db.prepare(
    "INSERT INTO sync_state (device_id, table_name, last_seq) VALUES (?, ?, ?) ON CONFLICT(device_id, table_name) DO UPDATE SET last_seq = excluded.last_seq"
  ).bind(req.device_id, req.table, Math.max(serverSeq, req.last_seq)).run();
  return { ok: true, server_seq: Math.max(serverSeq, req.last_seq), accepted };
}

// src/cron.ts
function constantTimeEqual(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}
function cronMinuteKey(jobId, nowMs) {
  const minute = Math.floor(nowMs / 6e4);
  return `${jobId}:${minute}`;
}
async function handleTick(db, env, secret, dispatch, nowMs = Date.now(), onFired) {
  if (!env.CRON_SECRET || !secret || !constantTimeEqual(secret, env.CRON_SECRET)) {
    return { ok: false, fired: 0, skipped: 0, error: "unauthorized" };
  }
  const jobs = await getDueJobs(db, nowMs);
  let fired = 0;
  let skipped = 0;
  for (const job of jobs) {
    const jobId = String(job.id);
    if (await hasRecentSigReject(db, jobId, nowMs)) {
      await pauseJob(db, jobId);
      await insertTrace(db, String(job.tenant_id), String(job.device_id), "job_paused_sig_fail", {
        job_id: jobId
      });
      skipped++;
      continue;
    }
    const minuteKey = cronMinuteKey(jobId, nowMs);
    const existing = await db.prepare("SELECT id FROM traces WHERE kind = ? AND detail LIKE ? LIMIT 1").bind("cron_fire", `%"minute":"${minuteKey}"%`).first();
    if (existing) {
      skipped++;
      continue;
    }
    const dispatched = await dispatch(String(job.device_id), {
      kind: "CRON_COMMAND",
      command: String(job.command),
      job_id: jobId
    });
    await insertTrace(db, String(job.tenant_id), String(job.device_id), "cron_fire", {
      job_id: jobId,
      minute: minuteKey,
      dispatched
    });
    const next = nextCronRun(String(job.cron_expr), nowMs);
    await markJobRun(db, jobId, nowMs, next);
    fired++;
    if (onFired) {
      try {
        await onFired({ id: jobId, tenant_id: String(job.tenant_id), device_id: String(job.device_id), command: String(job.command) });
      } catch {
      }
    }
  }
  return { ok: true, fired, skipped };
}
function nextCronRun(cronExpr, fromMs) {
  const fields = cronExpr.trim().split(/\s+/);
  if (fields.length !== 5) return null;
  const parse = (field, min, max) => {
    const out = /* @__PURE__ */ new Set();
    for (const part of field.split(",")) {
      const stepSplit = part.split("/");
      const range = stepSplit[0];
      const step = stepSplit.length > 1 ? Number(stepSplit[1]) : 1;
      if (!Number.isInteger(step) || step < 1) return null;
      let lo = min;
      let hi = max;
      if (range !== "*") {
        const dash = range.split("-");
        if (dash.length === 1) {
          lo = hi = Number(dash[0]);
        } else if (dash.length === 2) {
          lo = Number(dash[0]);
          hi = Number(dash[1]);
        } else {
          return null;
        }
        if (!Number.isInteger(lo) || !Number.isInteger(hi) || lo < min || hi > max || lo > hi) {
          return null;
        }
      }
      for (let v = lo; v <= hi; v += step) out.add(v);
    }
    return out;
  };
  const minutes = parse(fields[0], 0, 59);
  const hours = parse(fields[1], 0, 23);
  const doms = parse(fields[2], 1, 31);
  const months = parse(fields[3], 1, 12);
  const dowsRaw = parse(fields[4], 0, 7);
  if (!minutes || !hours || !doms || !months || !dowsRaw) return null;
  const dows = /* @__PURE__ */ new Set();
  for (const d of dowsRaw) dows.add(d === 7 ? 0 : d);
  const domStar = fields[2] === "*";
  const dowStar = fields[4] === "*";
  let t = Math.floor(fromMs / 6e4) * 6e4 + 6e4;
  const limit = fromMs + 366 * 24 * 60 * 6e4;
  while (t <= limit) {
    const d = new Date(t);
    const domMatch = doms.has(d.getUTCDate());
    const dowMatch = dows.has(d.getUTCDay());
    const dayMatch = domStar && dowStar ? true : domStar ? dowMatch : dowStar ? domMatch : domMatch || dowMatch;
    if (minutes.has(d.getUTCMinutes()) && hours.has(d.getUTCHours()) && months.has(d.getUTCMonth() + 1) && dayMatch) {
      return t;
    }
    t += 6e4;
  }
  return null;
}

// src/nl-cron.ts
var WEEKDAYS = {
  sunday: 0,
  ravivar: 0,
  sun: 0,
  monday: 1,
  somvar: 1,
  mon: 1,
  tuesday: 2,
  mangalvar: 2,
  tue: 2,
  wednesday: 3,
  budhvar: 3,
  wed: 3,
  thursday: 4,
  guruvar: 4,
  guruwar: 4,
  thu: 4,
  friday: 5,
  shukravar: 5,
  fri: 5,
  saturday: 6,
  shanivar: 6,
  sat: 6
};
function normalize(text) {
  return text.toLowerCase().replace(/[।.,;!?]+/g, " ").replace(/\s+/g, " ").trim();
}
function findWeekday(text) {
  let found = null;
  let foundLen = 0;
  for (const [name, dow] of Object.entries(WEEKDAYS)) {
    const m = text.match(new RegExp(`\\b${name}\\b`));
    if (m && name.length > foundLen) {
      found = dow;
      foundLen = name.length;
    }
  }
  return found;
}
function findTime(text, requireMarker = false) {
  const daypartPm = /\b(dopahar|afternoon|shaam|evening|raat|night)\b/.test(text);
  const night = /\b(raat|night)\b/.test(text);
  const daypartAm = /\b(subah|morning)\b/.test(text);
  const marked = text.match(/\b(\d{1,2})(?::(\d{2}))?\s*(am|pm|baje)\b/);
  const m = marked ?? (requireMarker ? null : text.match(/\b(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\b/));
  if (!m) return null;
  let hour = Number(m[1]);
  const minute = m[2] ? Number(m[2]) : 0;
  const ampm = m[3] === "am" || m[3] === "pm" ? m[3] : void 0;
  if (minute > 59) return null;
  if (ampm === "pm" && hour < 12) hour += 12;
  else if (ampm === "am" && hour === 12) hour = 0;
  else if (!ampm && daypartPm && hour === 12 && night) hour = 0;
  else if (!ampm && daypartPm && hour < 12) hour += 12;
  else if (!ampm && daypartAm && hour === 12) hour = 0;
  if (hour < 0 || hour > 23) return null;
  return { hour, minute };
}
function nextLocalOccurrence(nowMs, offsetMs, hour, minute, kind) {
  const local = new Date(nowMs + offsetMs);
  const at = (y2, mo2, d2) => {
    return Date.UTC(y2, mo2, d2, hour, minute) - offsetMs;
  };
  const y = local.getUTCFullYear();
  const mo = local.getUTCMonth();
  const d = local.getUTCDate();
  if (kind.type === "daily") {
    let c2 = at(y, mo, d);
    if (c2 <= nowMs) c2 = at(y, mo, d + 1);
    return c2;
  }
  if (kind.type === "weekly") {
    const todayDow = local.getUTCDay();
    let delta = (kind.dow - todayDow + 7) % 7;
    let c2 = at(y, mo, d + delta);
    if (c2 <= nowMs) c2 = at(y, mo, d + delta + 7);
    return c2;
  }
  let c = at(y, mo, kind.dom);
  if (c <= nowMs) c = at(y, mo + 1, kind.dom);
  return c;
}
function exprFromUtcInstant(instantMs, dom, dow, nowMs, source) {
  const u = new Date(instantMs);
  const expr = `${u.getUTCMinutes()} ${u.getUTCHours()} ${dom} * ${dow}`;
  const next = nextCronRun(expr, nowMs);
  if (next === null) return null;
  return { cron_expr: expr, source, next_run_at: next };
}
function validInterval(n, max) {
  return Number.isInteger(n) && n >= 1 && n <= max;
}
function parseNaturalCron(text, opts = {}) {
  const nowMs = opts.nowMs ?? Date.now();
  const offsetMs = (opts.utcOffsetMinutes ?? 0) * 6e4;
  const t = normalize(text);
  if (!t) return null;
  const minMatch = t.match(/\b(?:har|every)\s+(\d+)\s*(?:minute|minutes|min|mint)\b/);
  if (minMatch) {
    const n = Number(minMatch[1]);
    if (!validInterval(n, 59)) return null;
    const expr = `*/${n} * * * *`;
    const next = nextCronRun(expr, nowMs);
    return next === null ? null : { cron_expr: expr, source: "deterministic", next_run_at: next };
  }
  const hourMatch = t.match(/\b(?:har|every)\s+(\d+)\s*(?:ghante|ghanta|hour|hours)\b/);
  if (hourMatch) {
    const n = Number(hourMatch[1]);
    if (!validInterval(n, 23)) return null;
    const expr = `0 */${n} * * *`;
    const next = nextCronRun(expr, nowMs);
    return next === null ? null : { cron_expr: expr, source: "deterministic", next_run_at: next };
  }
  if (/\b(?:har ghante|every hour)\b/.test(t)) {
    const time2 = findTime(t);
    const minute = time2 ? time2.minute : 0;
    const expr = `${minute} * * * *`;
    const next = nextCronRun(expr, nowMs);
    return next === null ? null : { cron_expr: expr, source: "deterministic", next_run_at: next };
  }
  const time = findTime(t);
  const weekday = findWeekday(t);
  const isWeekdays = /\b(?:weekdays|somvar se shukravar|monday to friday)\b/.test(t);
  const isWeekend = /\bweekend\b/.test(t);
  const domMatch = t.match(/\b(?:har mahine|every month)(?:\s+(?:ki|on|of)?\s*(\d{1,2})(?:st|nd|rd|th)?\s*(?:tarikh|date|day)?)?/);
  if (domMatch) {
    const dom = domMatch[1] ? Number(domMatch[1]) : 1;
    if (dom < 1 || dom > 31) return null;
    const tm = findTime(t, true) ?? { hour: 9, minute: 0 };
    const next = nextLocalOccurrence(nowMs, offsetMs, tm.hour, tm.minute, { type: "monthly", dom });
    return exprFromUtcInstant(next, String(new Date(next).getUTCDate()), "*", nowMs, "deterministic");
  }
  if (weekday !== null) {
    const tm = time ?? { hour: 9, minute: 0 };
    const next = nextLocalOccurrence(nowMs, offsetMs, tm.hour, tm.minute, { type: "weekly", dow: weekday });
    return exprFromUtcInstant(next, "*", String(new Date(next).getUTCDay()), nowMs, "deterministic");
  }
  if (isWeekdays || isWeekend) {
    const tm = time ?? { hour: 9, minute: 0 };
    const next = nextLocalOccurrence(nowMs, offsetMs, tm.hour, tm.minute, { type: "daily" });
    return exprFromUtcInstant(next, "*", isWeekdays ? "1-5" : "0,6", nowMs, "deterministic");
  }
  if (/\b(?:har din|roz|daily|every day|har subah|har raat|har dopahar|har shaam|har roz|every morning|every night)\b/.test(t) || time !== null) {
    if (!time) return null;
    const next = nextLocalOccurrence(nowMs, offsetMs, time.hour, time.minute, { type: "daily" });
    return exprFromUtcInstant(next, "*", "*", nowMs, "deterministic");
  }
  return null;
}
function llmParseCronText(replyText, nowMs, source = "llm") {
  const text = (replyText ?? "").trim();
  if (!text || /^no_time$/i.test(text)) return null;
  const m = text.match(/((?:\*|[0-9,\-\/]+)\s+){4}(?:\*|[0-9,\-\/]+)/);
  if (!m) return null;
  const expr = m[0].trim().replace(/\s+/g, " ");
  if (expr.split(" ").length !== 5) return null;
  const next = nextCronRun(expr, nowMs);
  if (next === null) return null;
  return { cron_expr: expr, source, next_run_at: next };
}
function cronLlmSystemPrompt(utcOffsetMinutes) {
  const sign = utcOffsetMinutes >= 0 ? "+" : "-";
  const abs = Math.abs(utcOffsetMinutes);
  const hh = Math.floor(abs / 60);
  const mm = abs % 60;
  const off = `UTC${sign}${hh}:${String(mm).padStart(2, "0")}`;
  return `You convert a scheduling request into a 5-field cron expression (minute hour day-of-month month day-of-week, in UTC). The user's local time is ${off}; convert local times to UTC. Reply with ONLY the cron expression, nothing else. If the request has no clear time or frequency, reply with exactly: NO_TIME`;
}

// src/docs.ts
var RENDER_TIMEOUT_MS = 3e4;
var RENDER_RETRY_DELAY_MS = 5e3;
var MAX_INGEST_BYTES = 4 * 1024 * 1024;
var REDACTED = "[REDACTED]";
var PII_TOKENS = /* @__PURE__ */ new Set(["aadhaar", "pan", "account", "ifsc", "passport", "voter"]);
var PII_KEYS = /* @__PURE__ */ new Set(["aadhaar_number", "pan_number", "pan_card", "account_number"]);
function isPiiField(key) {
  const lower = key.toLowerCase();
  if (PII_KEYS.has(lower)) return true;
  if (lower.includes("aadhaar")) return true;
  const tokens = lower.split(/[^a-z0-9]+/).filter(Boolean);
  return tokens.some((t) => PII_TOKENS.has(t));
}
function redactFields(fields, piiConsent) {
  if (piiConsent) return fields;
  const out = {};
  for (const [k, v] of Object.entries(fields)) {
    out[k] = isPiiField(k) ? REDACTED : v;
  }
  return out;
}
function redactPiiText(text, piiConsent) {
  if (piiConsent) return text;
  return text.replace(/\b\d{4}[\s-]?\d{4}[\s-]?\d{4}\b/g, REDACTED).replace(/\b[A-Z]{5}[0-9]{4}[A-Z]\b/g, REDACTED);
}
function canonicalPayload(payload) {
  const sorted = (v) => {
    if (Array.isArray(v)) return v.map(sorted);
    if (v && typeof v === "object") {
      const out = {};
      for (const k of Object.keys(v).sort()) {
        out[k] = sorted(v[k]);
      }
      return out;
    }
    return v;
  };
  return JSON.stringify(sorted(payload));
}
async function sha256Hex(text) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, "0")).join("");
}
async function sha256HexBytes(bytes) {
  const buf = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, "0")).join("");
}
async function createDocJob(db, job, nowMs = Date.now()) {
  await db.prepare(
    "INSERT INTO doc_jobs (tenant_id, device_id, kind, status, source_name, result_json, confidence, created_at) VALUES (?, ?, ?, ?, ?, NULL, NULL, ?)"
  ).bind(job.tenant_id, job.device_id, job.kind, "ingested", job.source_name ?? null, nowMs).run();
  const row = await db.prepare("SELECT id FROM doc_jobs WHERE tenant_id = ? AND device_id = ? AND created_at = ?").bind(job.tenant_id, job.device_id, nowMs).first();
  if (!row) throw new Error("doc job insert failed");
  return row.id;
}
async function getDocJob(db, id) {
  return await db.prepare(
    "SELECT id, tenant_id, device_id, kind, status, source_name, result_json, confidence, created_at FROM doc_jobs WHERE id = ?"
  ).bind(id).first();
}
async function updateDocJob(db, id, patch) {
  const sets = [];
  const args = [];
  if (patch.status !== void 0) {
    sets.push("status = ?");
    args.push(patch.status);
  }
  if (patch.result_json !== void 0) {
    sets.push("result_json = ?");
    args.push(patch.result_json);
  }
  if (patch.confidence !== void 0) {
    sets.push("confidence = ?");
    args.push(patch.confidence);
  }
  if (sets.length === 0) return;
  args.push(id);
  await db.prepare(`UPDATE doc_jobs SET ${sets.join(", ")} WHERE id = ?`).bind(...args).run();
}
async function insertCertificate(db, cert, nowMs = Date.now()) {
  await db.prepare(
    "INSERT INTO certificates (tenant_id, doc_job_id, payload_hash, pdf_url, created_at) VALUES (?, ?, ?, ?, ?)"
  ).bind(cert.tenant_id, cert.doc_job_id, cert.payload_hash, cert.pdf_url, nowMs).run();
}
async function getCertificateByHash(db, hash) {
  return await db.prepare("SELECT payload_hash, created_at FROM certificates WHERE payload_hash = ?").bind(hash).first();
}
var WORKER_URL_DEFAULT = "__WORKER_URL__";
function resolveWorkerBase(env) {
  const configured = (env.WORKER_URL ?? env.RENDER_WORKER_URL ?? "").replace(/\/+$/, "");
  if (configured) return configured;
  return WORKER_URL_DEFAULT.startsWith("http") ? WORKER_URL_DEFAULT.replace(/\/+$/, "") : "";
}
async function forwardToRender(env, path, init, opts = {}) {
  const base = resolveWorkerBase(env);
  if (!base) return { ok: false, status: 503, json: null, error: "render_not_configured" };
  const doFetch = opts.fetchFn ?? fetch;
  const sleep = opts.sleepFn ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  let lastError = "render_unreachable";
  for (let attempt = 0; attempt < 2; attempt++) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), RENDER_TIMEOUT_MS);
    try {
      const res = await doFetch(`${base}${path}`, { ...init, signal: ctrl.signal });
      const text = await res.text();
      let parsed = null;
      try {
        parsed = JSON.parse(text);
      } catch {
        parsed = null;
      }
      return { ok: res.ok, status: res.status, json: parsed };
    } catch (e) {
      lastError = e?.name === "AbortError" ? "render_timeout" : "render_unreachable";
      if (attempt === 0) await sleep(RENDER_RETRY_DELAY_MS);
    } finally {
      clearTimeout(timer);
    }
  }
  return { ok: false, status: 502, json: null, error: lastError, warmingUp: true };
}
async function authorizeDocsRequest(db, opts) {
  if (opts.internalSecret && opts.internalHeader === opts.internalSecret) {
    return { ok: true, device_id: opts.deviceId || void 0 };
  }
  const deviceId = opts.deviceId;
  if (!deviceId || !opts.nonce || !opts.ts || !opts.sig) {
    return { ok: false, error: "unauthorized" };
  }
  const device = await getDevice(db, deviceId);
  if (!device || device.enabled === 0) {
    return { ok: false, error: "device_not_paired" };
  }
  const now3 = opts.nowMs ?? Date.now();
  if (!isTimestampFresh(opts.ts, now3)) {
    return { ok: false, error: "stale_timestamp" };
  }
  const valid = await verifySignature(
    device.public_key,
    opts.sig,
    deviceId,
    opts.nonce,
    opts.ts,
    opts.payloadRaw
  );
  if (!valid) return { ok: false, error: "bad_signature" };
  return { ok: true, tenant_id: device.tenant_id, device_id: deviceId };
}
function sortedJson(value) {
  return canonicalPayload(value);
}
async function extractStructured(input) {
  const schema = input.schema;
  const fieldNames = Object.keys(schema.properties ?? {});
  const fieldProps = {};
  const schemaProps = schema.properties ?? {};
  for (const f of fieldNames) {
    const def = schemaProps[f];
    const t = def?.type;
    fieldProps[f] = { type: typeof t === "string" ? t : "string" };
  }
  const result = await routeLlm(
    {
      db: input.db,
      fetchFn: input.fetchFn,
      sleepFn: async () => {
      },
      masterKeyB64: input.masterKeyB64,
      founderKey: input.founderKey,
      config: input.config ?? loadRouterConfig({})
    },
    {
      tenant_id: input.tenant_id,
      device_id: input.device_id,
      turn_id: input.turn_id,
      kind: "doc_extraction",
      messages: [
        {
          role: "user",
          text: `Extract the fields from this document text as JSON. Reply with ONLY a JSON object with keys: fields (object), confidence (0-1). Missing fields must be absent from fields.

Schema fields: ${fieldNames.join(", ")}

Document text:
${input.text}`
        }
      ],
      response_schema: {
        type: "object",
        properties: {
          fields: { type: "object", properties: fieldProps },
          confidence: { type: "number" }
        },
        required: ["fields"]
      }
    }
  );
  if (!result.ok || !result.text) {
    return { ok: false, error: result.error ?? "extraction_failed", error_code: result.error_code };
  }
  let parsed;
  try {
    parsed = JSON.parse(result.text);
  } catch {
    return { ok: false, error: "bad_router_json", error_code: "bad_router_json" };
  }
  const fields = parsed.fields ?? {};
  const missing = fieldNames.filter((f) => fields[f] === void 0 || fields[f] === null || fields[f] === "");
  const confidence = typeof parsed.confidence === "number" ? parsed.confidence : fieldNames.length > 0 ? (fieldNames.length - missing.length) / fieldNames.length : 0;
  return { ok: true, fields, missing, confidence };
}
async function docsAllowedForTenant(db, tenantId) {
  const tenant = await getTenant(db, tenantId);
  if (!tenant) return { allowed: false, error: "tenant_not_found" };
  if (tenant.plan_tier === "free") return { allowed: false, tenant, error: "plan_docs_not_allowed" };
  return { allowed: true, tenant };
}

// src/e2b.ts
var E2B_MAX_RUN_MS = 15 * 60 * 1e3;
var E2B_HOBBY_RUNWAY_RUNS = 3600;
var E2B_THRESHOLD_PAISE = 1395e3;
var USD_INR = 93;
function microUsdToPaise(costUsdMicro) {
  return Math.round(costUsdMicro * USD_INR / 1e4);
}
function newE2BRunId() {
  return `e2b-${randomNonceHex(8)}`;
}
async function aggregateMarginPaise(db) {
  const rev = await db.prepare("SELECT SUM(amount_paise) AS total FROM subscriptions WHERE status = ?").bind("active").first();
  const revenue = rev?.total ?? 0;
  const costRows = await db.prepare("SELECT cost_usd_micro FROM llm_usage WHERE billing_mode = ?").bind("founder_pays").all();
  let founderCostPaise = 0;
  for (const r of costRows.results ?? []) founderCostPaise += microUsdToPaise(r.cost_usd_micro ?? 0);
  return revenue - founderCostPaise;
}
async function totalE2BRunsUsed(db) {
  const row = await db.prepare("SELECT SUM(e2b_runs) AS total FROM usage_counters").bind().first();
  return row?.total ?? 0;
}
function e2bThresholdStatus(input) {
  const hobbyRunsRemaining = Math.max(0, E2B_HOBBY_RUNWAY_RUNS - input.hobbyRunsUsed);
  if (input.hobbyExhausted || hobbyRunsRemaining <= 0) {
    return { proFloorOpen: false, reason: "hobby_exhausted", thresholdPaise: E2B_THRESHOLD_PAISE, hobbyRunsRemaining };
  }
  if (input.aggregateMarginPaise < E2B_THRESHOLD_PAISE) {
    return { proFloorOpen: false, reason: "threshold_not_met", thresholdPaise: E2B_THRESHOLD_PAISE, hobbyRunsRemaining };
  }
  if (!input.cardOnFile) {
    return { proFloorOpen: false, reason: "card_required", thresholdPaise: E2B_THRESHOLD_PAISE, hobbyRunsRemaining };
  }
  return { proFloorOpen: true, reason: "pro_floor_open", thresholdPaise: E2B_THRESHOLD_PAISE, hobbyRunsRemaining };
}
async function requestE2BRun(db, opts) {
  const nowMs = opts.nowMs ?? Date.now();
  const period = currentPeriod(nowMs);
  const tenant = await getTenant(db, opts.tenant_id);
  if (!tenant) {
    return { ok: false, error: "tenant_not_found", device_fallback: false };
  }
  const usage = await getMonthUsage(db, opts.tenant_id, period);
  const limits = planLimits(opts.plan_tier);
  if (usage.e2b_runs >= limits.e2b_runs) {
    return {
      ok: false,
      error: "e2b_runs_cap",
      detail: "E2B runs khatam \u2014 device-as-sandbox par chalao ya upgrade karo",
      device_fallback: true
    };
  }
  if (opts.hobbyExhausted) {
    return {
      ok: false,
      error: "e2b_paused",
      detail: "E2B Hobby credit khatam \u2014 device fallback chala raha hai; customers ko bataya gaya",
      device_fallback: true
    };
  }
  if (!opts.e2bConfigured) {
    return {
      ok: false,
      error: "e2b_not_configured",
      detail: "e2b_not_configured: no E2B account yet (U-4) \u2014 server sandbox execution is gated",
      device_fallback: true
    };
  }
  const runId = newE2BRunId();
  const startedAt = new Date(nowMs).toISOString();
  await d1Batch(db, [
    db.prepare("INSERT INTO e2b_runs (id, tenant_id, status, started_at, ended_at, detail) VALUES (?, ?, ?, ?, ?, ?)").bind(runId, opts.tenant_id, "held", startedAt, null, opts.task ? JSON.stringify({ task: opts.task }) : null),
    db.prepare(
      "INSERT INTO usage_counters (tenant_id, period, replies, e2b_runs, llm_calls, input_tokens, output_tokens, cost_usd_micro) VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(tenant_id, period) DO UPDATE SET e2b_runs = usage_counters.e2b_runs + excluded.e2b_runs"
    ).bind(opts.tenant_id, period, 0, 1, 0, 0, 0, 0)
  ]);
  return { ok: true, run_id: runId, status: "held", max_run_ms: E2B_MAX_RUN_MS };
}
async function getE2BRun(db, runId) {
  const row = await db.prepare("SELECT id, tenant_id, status, started_at, ended_at, detail FROM e2b_runs WHERE id = ?").bind(runId).first();
  return row;
}
async function completeE2BRun(db, run, success, nowMs = Date.now()) {
  const endedAt = new Date(nowMs).toISOString();
  if (success) {
    await db.prepare("UPDATE e2b_runs SET status = ?, ended_at = ? WHERE id = ?").bind("settled", endedAt, run.id).run();
    return { status: "settled" };
  }
  const holdPeriod = currentPeriod(Date.parse(run.started_at));
  await d1Batch(db, [
    db.prepare("UPDATE e2b_runs SET status = ?, ended_at = ? WHERE id = ?").bind("released", endedAt, run.id),
    db.prepare(
      "INSERT INTO usage_counters (tenant_id, period, replies, e2b_runs, llm_calls, input_tokens, output_tokens, cost_usd_micro) VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(tenant_id, period) DO UPDATE SET e2b_runs = usage_counters.e2b_runs + excluded.e2b_runs"
    ).bind(run.tenant_id, holdPeriod, 0, -1, 0, 0, 0, 0)
  ]);
  return { status: "released" };
}
async function killE2BRun(db, run, nowMs = Date.now()) {
  await db.prepare("UPDATE e2b_runs SET status = ?, ended_at = ? WHERE id = ?").bind("killed", new Date(nowMs).toISOString(), run.id).run();
  return {
    status: "killed",
    message: "15-min cap par ruka \u2014 task chhota karke dobara try karo"
  };
}
async function listStaleHeldRuns(db, nowMs) {
  const rows = await db.prepare("SELECT id, tenant_id, status, started_at, ended_at, detail FROM e2b_runs WHERE status = ?").bind("held").all();
  const cutoff = nowMs - E2B_MAX_RUN_MS;
  return (rows.results ?? []).filter((r) => Date.parse(r.started_at) < cutoff);
}

// src/billing.ts
var PRICES_PAISE = {
  pro: { monthly: 99900, annual: 1098900 },
  business: { monthly: 299900, annual: 3298900 }
};
function subscriptionAmountPaise(tier, period) {
  if (tier === "free") return 0;
  return PRICES_PAISE[tier][period];
}
function isoNow(ms = Date.now()) {
  return new Date(ms).toISOString();
}
function expiryFor(startMs, period) {
  const d = new Date(startMs);
  if (period === "annual") d.setMonth(d.getMonth() + 12);
  else d.setDate(d.getDate() + 30);
  return d.toISOString();
}
var UTR_SUBMIT_WINDOW_MS = 24 * 60 * 60 * 1e3;
function newBillingId(prefix) {
  return `${prefix}-${randomNonceHex(8)}`;
}
function upiLink(vpa, amountPaise, tier, period) {
  const rupees = amountPaise / 100;
  const tn = encodeURIComponent(`OmniJarvis ${tier} ${period}`);
  return `upi://pay?pa=${encodeURIComponent(vpa)}&am=${rupees}&cu=INR&tn=${tn}`;
}
function isValidUtr(utr) {
  return /^\d{12}$/.test(utr);
}
function proratedUpgradeCharge(oldAmountPaise, oldStartsAtIso, oldExpiresAtIso, newPricePaise, nowMs = Date.now()) {
  const totalMs = Date.parse(oldExpiresAtIso) - Date.parse(oldStartsAtIso);
  const remainingMs = Math.max(0, Date.parse(oldExpiresAtIso) - nowMs);
  const remaining = totalMs > 0 ? Math.floor(oldAmountPaise * remainingMs / totalMs) : 0;
  return { remaining_paise: remaining, charge_paise: Math.max(0, newPricePaise - remaining) };
}
async function getSubscription(db, id) {
  const row = await db.prepare(
    "SELECT id, tenant_id, plan_tier, billing_period, amount_paise, status, starts_at, expires_at, created_at FROM subscriptions WHERE id = ?"
  ).bind(id).first();
  return row;
}
async function getPayment(db, id) {
  const row = await db.prepare(
    "SELECT id, subscription_id, tenant_id, utr, amount_paise, method, status, admin_note, decided_by, decided_at, created_at FROM payments WHERE id = ?"
  ).bind(id).first();
  return row;
}
async function getOpenSubscription(db, tenantId) {
  const rows = await db.prepare(
    "SELECT id, tenant_id, plan_tier, billing_period, amount_paise, status, starts_at, expires_at, created_at FROM subscriptions WHERE tenant_id = ? ORDER BY created_at DESC"
  ).bind(tenantId).all();
  return (rows.results ?? []).find((r) => r.status === "pending_payment" || r.status === "utr_submitted") ?? null;
}
async function getActiveSubscription(db, tenantId) {
  const rows = await db.prepare(
    "SELECT id, tenant_id, plan_tier, billing_period, amount_paise, status, starts_at, expires_at, created_at FROM subscriptions WHERE tenant_id = ? ORDER BY created_at DESC"
  ).bind(tenantId).all();
  return (rows.results ?? []).find((r) => r.status === "active") ?? null;
}
async function getLatestSubscription(db, tenantId) {
  const rows = await db.prepare(
    "SELECT id, tenant_id, plan_tier, billing_period, amount_paise, status, starts_at, expires_at, created_at FROM subscriptions WHERE tenant_id = ? ORDER BY created_at DESC LIMIT 1"
  ).bind(tenantId).all();
  return (rows.results ?? [])[0] ?? null;
}
async function getAdminSetting(db, key) {
  const row = await db.prepare("SELECT value FROM admin_settings WHERE key = ?").bind(key).first();
  return row?.value ?? null;
}
async function setAdminSetting(db, key, value, nowMs = Date.now()) {
  await db.prepare(
    "INSERT INTO admin_settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value"
  ).bind(key, value, isoNow(nowMs)).run();
}
function ledgerEventStmt(db, tenantId, kind, detail, actor, nowMs = Date.now()) {
  return db.prepare("INSERT INTO ledger_events (id, tenant_id, kind, detail, actor, created_at) VALUES (?, ?, ?, ?, ?, ?)").bind(newBillingId("lev"), tenantId, kind, JSON.stringify(detail), actor, isoNow(nowMs));
}
async function createSubscription(db, opts) {
  const nowMs = opts.nowMs ?? Date.now();
  const id = newBillingId("sub");
  const createdAt = isoNow(nowMs);
  const sub = {
    id,
    tenant_id: opts.tenant_id,
    plan_tier: opts.plan_tier,
    billing_period: opts.billing_period,
    amount_paise: opts.amount_paise,
    status: "pending_payment",
    starts_at: null,
    expires_at: null,
    created_at: createdAt
  };
  await d1Batch(db, [
    db.prepare(
      "INSERT INTO subscriptions (id, tenant_id, plan_tier, billing_period, amount_paise, status, starts_at, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)"
    ).bind(id, sub.tenant_id, sub.plan_tier, sub.billing_period, sub.amount_paise, sub.status, null, null, createdAt),
    ledgerEventStmt(db, opts.tenant_id, "subscription_created", { subscription_id: id, plan_tier: opts.plan_tier, billing_period: opts.billing_period, amount_paise: opts.amount_paise }, "system", nowMs)
  ]);
  return sub;
}
async function submitUtr(db, opts) {
  const nowMs = opts.nowMs ?? Date.now();
  if (!isValidUtr(opts.utr)) return { ok: false, error: "invalid_utr" };
  if (opts.subscription.status !== "pending_payment") return { ok: false, error: "subscription_not_pending" };
  const dup = await db.prepare("SELECT id FROM payments WHERE utr = ?").bind(opts.utr).first();
  if (dup) return { ok: false, error: "utr_duplicate" };
  const paymentId = newBillingId("pay");
  await d1Batch(db, [
    db.prepare(
      "INSERT INTO payments (id, subscription_id, tenant_id, utr, amount_paise, method, status, admin_note, decided_by, decided_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
    ).bind(paymentId, opts.subscription.id, opts.subscription.tenant_id, opts.utr, opts.subscription.amount_paise, "upi", "submitted", opts.note ?? null, null, null, isoNow(nowMs)),
    db.prepare("UPDATE subscriptions SET status = ? WHERE id = ?").bind("utr_submitted", opts.subscription.id),
    ledgerEventStmt(db, opts.subscription.tenant_id, "utr_submitted", { subscription_id: opts.subscription.id, payment_id: paymentId, utr: opts.utr, amount_paise: opts.subscription.amount_paise, note: opts.note ?? void 0, payment_date: opts.payment_date ?? void 0 }, "customer", nowMs)
  ]);
  return { ok: true, payment_id: paymentId, status: "utr_submitted" };
}
async function approvePayment(db, opts) {
  const nowMs = opts.nowMs ?? Date.now();
  if (opts.payment.status === "approved") {
    return { ok: true, already: true, subscription: opts.subscription, expires_at: opts.subscription.expires_at };
  }
  if (opts.payment.status !== "submitted" || opts.subscription.status !== "utr_submitted") {
    return { ok: false, error: opts.payment.status !== "submitted" ? "payment_decided" : "subscription_not_submitted" };
  }
  const expiresAt = expiryFor(nowMs, opts.subscription.billing_period);
  const startsAt = isoNow(nowMs);
  const stmts = [
    db.prepare("UPDATE payments SET status = ?, decided_by = ?, decided_at = ? WHERE id = ?").bind("approved", opts.admin, isoNow(nowMs), opts.payment.id),
    db.prepare("UPDATE subscriptions SET status = ?, starts_at = ?, expires_at = ? WHERE id = ?").bind("active", startsAt, expiresAt, opts.subscription.id),
    db.prepare("UPDATE tenants SET plan_tier = ?, pending_downgrade_tier = NULL WHERE id = ?").bind(opts.subscription.plan_tier, opts.subscription.tenant_id),
    ledgerEventStmt(db, opts.subscription.tenant_id, "approved", { subscription_id: opts.subscription.id, payment_id: opts.payment.id, utr: opts.payment.utr, amount_paise: opts.payment.amount_paise, plan_tier: opts.subscription.plan_tier, billing_period: opts.subscription.billing_period, expires_at: expiresAt }, opts.admin, nowMs)
  ];
  const oldActive = await getActiveSubscription(db, opts.subscription.tenant_id);
  if (oldActive && oldActive.id !== opts.subscription.id) {
    stmts.push(
      db.prepare("UPDATE subscriptions SET status = ? WHERE id = ?").bind("expired", oldActive.id),
      ledgerEventStmt(db, opts.subscription.tenant_id, "expired", { subscription_id: oldActive.id, reason: "upgrade_superseded", superseded_by: opts.subscription.id }, "system", nowMs)
    );
  }
  await d1Batch(db, stmts);
  return {
    ok: true,
    subscription: { ...opts.subscription, status: "active", starts_at: startsAt, expires_at: expiresAt },
    expires_at: expiresAt
  };
}
async function rejectPayment(db, opts) {
  const nowMs = opts.nowMs ?? Date.now();
  if (opts.payment.status !== "submitted" || opts.subscription.status !== "utr_submitted") {
    return { ok: false, error: opts.payment.status !== "submitted" ? "payment_decided" : "subscription_not_submitted" };
  }
  await d1Batch(db, [
    db.prepare("UPDATE payments SET status = ?, decided_by = ?, decided_at = ?, admin_note = ? WHERE id = ?").bind("rejected", opts.admin, isoNow(nowMs), opts.reason, opts.payment.id),
    db.prepare("UPDATE subscriptions SET status = ? WHERE id = ?").bind("rejected", opts.subscription.id),
    ledgerEventStmt(db, opts.subscription.tenant_id, "rejected", { subscription_id: opts.subscription.id, payment_id: opts.payment.id, utr: opts.payment.utr, amount_paise: opts.payment.amount_paise, reason: opts.reason }, opts.admin, nowMs)
  ]);
  return { ok: true };
}
async function recordRefund(db, opts) {
  const nowMs = opts.nowMs ?? Date.now();
  if (opts.payment.status !== "approved") return { ok: false, error: "payment_not_approved" };
  if (opts.amount_paise <= 0 || opts.amount_paise > opts.payment.amount_paise) {
    return { ok: false, error: "amount_too_large" };
  }
  const full = opts.amount_paise === opts.payment.amount_paise;
  const refundId = newBillingId("ref");
  const stmts = [
    db.prepare("INSERT INTO refunds (id, payment_id, tenant_id, amount_paise, refund_utr, reason, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)").bind(refundId, opts.payment.id, opts.payment.tenant_id, opts.amount_paise, opts.refund_utr, opts.reason, isoNow(nowMs)),
    db.prepare("UPDATE payments SET status = ? WHERE id = ?").bind("refunded", opts.payment.id),
    ledgerEventStmt(db, opts.payment.tenant_id, "refunded", { subscription_id: opts.subscription.id, payment_id: opts.payment.id, refund_id: refundId, refund_utr: opts.refund_utr, amount_paise: opts.amount_paise, reason: opts.reason, full }, opts.admin, nowMs)
  ];
  if (full && opts.subscription.status === "active") {
    stmts.push(
      db.prepare("UPDATE subscriptions SET status = ? WHERE id = ?").bind("expired", opts.subscription.id),
      ledgerEventStmt(db, opts.payment.tenant_id, "expired", { subscription_id: opts.subscription.id, reason: "refunded_full" }, "system", nowMs)
    );
  }
  await d1Batch(db, stmts);
  return { ok: true, refund_id: refundId };
}
async function reconcileBilling(db) {
  const approved = await db.prepare("SELECT SUM(amount_paise) AS total FROM payments WHERE status = ?").bind("approved").first();
  const expected = await db.prepare("SELECT SUM(amount_paise) AS total FROM subscriptions WHERE status = ?").bind("active").first();
  const cost = await db.prepare("SELECT SUM(cost_usd_micro) AS total FROM llm_usage WHERE billing_mode = ?").bind("founder_pays").first();
  const approvedPaise = approved?.total ?? 0;
  const expectedPaise = expected?.total ?? 0;
  return {
    approved_payments_paise: approvedPaise,
    expected_revenue_paise: expectedPaise,
    founder_llm_cost_paise: microUsdToPaise(cost?.total ?? 0),
    diff_payments_vs_expected: approvedPaise - expectedPaise
  };
}
async function purgeOldUsage(db, nowMs = Date.now()) {
  const cutoff = nowMs - 13 * 30 * 24 * 60 * 60 * 1e3;
  const rows = await db.prepare("SELECT id FROM llm_usage WHERE created_at < ?").bind(cutoff).all();
  const ids = rows.results ?? [];
  for (const r of ids) {
    await db.prepare("DELETE FROM llm_usage WHERE id = ?").bind(r.id).run();
  }
  return ids.length;
}
function capWarnings(usage, planTier) {
  const limits = planLimits(planTier);
  const out = [];
  const checks = [
    ["replies", usage.replies, limits.replies],
    ["e2b_runs", usage.e2b_runs, limits.e2b_runs],
    ["cron_jobs", usage.cron_jobs, limits.cron_jobs],
    ["devices", usage.devices, limits.devices]
  ];
  for (const [name, used, limit] of checks) {
    if (limit > 0 && used / limit >= 0.8) out.push(name);
  }
  return out;
}
async function countEnabledDevices(db, tenantId) {
  const row = await db.prepare("SELECT COUNT(*) AS n FROM devices WHERE tenant_id = ? AND enabled = ?").bind(tenantId, 1).first();
  return row?.n ?? 0;
}
async function countEnabledJobs(db, tenantId) {
  const row = await db.prepare("SELECT COUNT(*) AS n FROM scheduled_jobs WHERE tenant_id = ? AND enabled = ?").bind(tenantId, 1).first();
  return row?.n ?? 0;
}
async function createCronJob(db, opts) {
  const nowMs = opts.nowMs ?? Date.now();
  const limits = planLimits(opts.tenant.plan_tier);
  const used = await countEnabledJobs(db, opts.tenant.id);
  if (used >= limits.cron_jobs) {
    return { ok: false, error: "cron_cap" };
  }
  const next = nextCronRun(opts.cron_expr, nowMs);
  if (next === null) return { ok: false, error: "bad_cron" };
  const jobId = newBillingId("job");
  await db.prepare(
    "INSERT INTO scheduled_jobs (id, tenant_id, device_id, cron_expr, command, enabled, last_run_at, next_run_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)"
  ).bind(jobId, opts.tenant.id, opts.device_id, opts.cron_expr, opts.command, 1, null, next, nowMs).run();
  return { ok: true, job_id: jobId, next_run_at: next };
}
var DISPOSABLE_EMAIL_DOMAINS = [
  "mailinator.com",
  "tempmail.com",
  "guerrillamail.com",
  "10minutemail.com",
  "throwawaymail.com",
  "yopmail.com",
  "temp-mail.org",
  "fakeinbox.com",
  "maildrop.cc",
  "getnada.com",
  "sharklasers.com",
  "dispostable.com",
  "trashmail.com",
  "mintemail.com",
  "mytemp.email",
  "tempail.com",
  "emailondeck.com",
  "mohmal.com",
  "spamgourmet.com",
  "jetable.org"
];
function isDisposableEmail(email) {
  const domain = email.split("@")[1]?.toLowerCase() ?? "";
  return DISPOSABLE_EMAIL_DOMAINS.includes(domain);
}
async function hashEmailVerifyToken(token) {
  return sha256Hex(token);
}
var EMAIL_VERIFY_TTL_MS = 24 * 60 * 60 * 1e3;
async function requestEmailVerification(db, opts) {
  if (opts.tenant.email_verified === 1) return { ok: false, error: "already_verified" };
  if (isDisposableEmail(opts.email)) return { ok: false, error: "disposable_email" };
  const nowMs = opts.nowMs ?? Date.now();
  const token = opts.tokenForTest ?? randomNonceHex(16);
  const hash = await hashEmailVerifyToken(token);
  await db.prepare("UPDATE tenants SET email_verify_token_hash = ?, email_verify_expires_at = ? WHERE id = ?").bind(hash, nowMs + EMAIL_VERIFY_TTL_MS, opts.tenant.id).run();
  return { ok: true, verification_pending: true, token };
}
async function confirmEmailVerification(db, opts) {
  const nowMs = opts.nowMs ?? Date.now();
  const stored = await db.prepare("SELECT email_verify_token_hash, email_verify_expires_at FROM tenants WHERE id = ?").bind(opts.tenant.id).first();
  if (!stored?.email_verify_token_hash || !stored.email_verify_expires_at) {
    return { ok: false, error: "verification_failed" };
  }
  if (stored.email_verify_expires_at < nowMs) return { ok: false, error: "verification_failed" };
  const hash = await hashEmailVerifyToken(opts.token);
  if (hash !== stored.email_verify_token_hash) return { ok: false, error: "verification_failed" };
  await db.prepare("UPDATE tenants SET email_verified = ?, email_verify_token_hash = NULL, email_verify_expires_at = NULL WHERE id = ?").bind(1, opts.tenant.id).run();
  return { ok: true };
}
async function runBillingSweeps(db, nowMs = Date.now(), opts) {
  const result = { expired_pending: 0, expired_active: 0, downgrades_applied: 0, reminders: 0, killed_runs: 0 };
  const pending = await db.prepare("SELECT id, tenant_id, plan_tier, billing_period, amount_paise, status, starts_at, expires_at, created_at FROM subscriptions WHERE status = ?").bind("pending_payment").all();
  for (const sub of pending.results ?? []) {
    if (Date.parse(sub.created_at) + UTR_SUBMIT_WINDOW_MS > nowMs) continue;
    await d1Batch(db, [
      db.prepare("UPDATE subscriptions SET status = ? WHERE id = ?").bind("expired", sub.id),
      ledgerEventStmt(db, sub.tenant_id, "expired", { subscription_id: sub.id, reason: "utr_timeout" }, "system", nowMs)
    ]);
    result.expired_pending++;
  }
  const active = await db.prepare("SELECT id, tenant_id, plan_tier, billing_period, amount_paise, status, starts_at, expires_at, created_at FROM subscriptions WHERE status = ?").bind("active").all();
  const grace = await db.prepare("SELECT id, tenant_id, plan_tier, billing_period, amount_paise, status, starts_at, expires_at, created_at FROM subscriptions WHERE status = ?").bind("grace").all();
  for (const sub of [...active.results ?? [], ...grace.results ?? []]) {
    if (!sub.expires_at || Date.parse(sub.expires_at) >= nowMs) continue;
    const graceUntilMs = Date.parse(sub.expires_at) + 3 * 24 * 60 * 60 * 1e3;
    if (sub.status === "active" && sub.amount_paise > 0 && nowMs < graceUntilMs) {
      await d1Batch(db, [
        db.prepare("UPDATE subscriptions SET status = ? WHERE id = ?").bind("grace", sub.id),
        ledgerEventStmt(db, sub.tenant_id, "grace_started", { subscription_id: sub.id, grace_until: isoNow(graceUntilMs) }, "system", nowMs)
      ]);
      continue;
    }
    if (sub.status === "grace" && nowMs < graceUntilMs) continue;
    const tenant = await getTenant(db, sub.tenant_id);
    const stmts = [
      db.prepare("UPDATE subscriptions SET status = ? WHERE id = ?").bind("expired", sub.id),
      db.prepare("UPDATE tenants SET plan_tier = ?, pending_downgrade_tier = NULL WHERE id = ?").bind("free", sub.tenant_id),
      ledgerEventStmt(db, sub.tenant_id, "expired", { subscription_id: sub.id, reason: "expiry" }, "system", nowMs)
    ];
    const downgradeTo = tenant?.pending_downgrade_tier ?? null;
    if (downgradeTo && downgradeTo !== "free") {
      const amount = subscriptionAmountPaise(downgradeTo, sub.billing_period ?? "monthly");
      const newId = newBillingId("sub");
      stmts.push(
        db.prepare(
          "INSERT INTO subscriptions (id, tenant_id, plan_tier, billing_period, amount_paise, status, starts_at, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)"
        ).bind(newId, sub.tenant_id, downgradeTo, sub.billing_period, amount, "pending_payment", null, null, isoNow(nowMs)),
        ledgerEventStmt(db, sub.tenant_id, "downgraded", { subscription_id: newId, from_tier: sub.plan_tier, to_tier: downgradeTo, effective: "next_cycle" }, "system", nowMs)
      );
      result.downgrades_applied++;
    } else if (downgradeTo === "free") {
      stmts.push(
        ledgerEventStmt(db, sub.tenant_id, "downgraded", { subscription_id: sub.id, from_tier: sub.plan_tier, to_tier: "free", effective: "next_cycle" }, "system", nowMs)
      );
      result.downgrades_applied++;
    }
    await d1Batch(db, stmts);
    result.expired_active++;
  }
  const activeNow = await db.prepare("SELECT id, tenant_id, plan_tier, billing_period, amount_paise, status, starts_at, expires_at, created_at FROM subscriptions WHERE status = ?").bind("active").all();
  for (const sub of activeNow.results ?? []) {
    if (!sub.expires_at) continue;
    const msLeft = Date.parse(sub.expires_at) - nowMs;
    if (msLeft <= 0 || msLeft > 7 * 24 * 60 * 60 * 1e3) continue;
    const window = msLeft <= 24 * 60 * 60 * 1e3 ? "1d" : "7d";
    const existing = await db.prepare("SELECT id FROM traces WHERE kind = ? AND detail LIKE ? AND detail LIKE ? LIMIT 1").bind("renewal_reminder", `%"subscription_id":"${sub.id}"%`, `%"window":"${window}"%`).first();
    if (existing) continue;
    await insertTrace(db, sub.tenant_id, "", "renewal_reminder", { subscription_id: sub.id, window });
    result.reminders++;
    if (opts?.onReminder) {
      try {
        const tenant = await getTenant(db, sub.tenant_id);
        if (tenant) await opts.onReminder({ tenant, subscription: sub, window });
      } catch {
      }
    }
  }
  const stale = await listStaleHeldRuns(db, nowMs);
  for (const run of stale) {
    await killE2BRun(db, run, nowMs);
    await insertTrace(db, run.tenant_id, "", "e2b_auto_kill", { run_id: run.id, max_run_ms: 15 * 60 * 1e3 });
    result.killed_runs++;
  }
  return result;
}
async function wipeTenant(db, tenantId, nowMs = Date.now()) {
  const counts = {
    subscriptions: 0,
    payments: 0,
    refunds: 0,
    ledger_events: 0,
    llm_usage: 0,
    usage_counters: 0,
    traces: 0,
    memories: 0,
    doc_jobs: 0,
    certificates: 0,
    scheduled_jobs: 0,
    devices: 0,
    global_skills: 0,
    pairing_tokens: 0
  };
  const del = async (table, key, where) => {
    const rows = await db.prepare(`SELECT id FROM ${table} WHERE ${where}`).bind(tenantId).all();
    const hits = rows.results ?? [];
    for (const r of hits) {
      await db.prepare(`DELETE FROM ${table} WHERE id = ?`).bind(r.id).run();
    }
    counts[key] = hits.length;
  };
  await del("payments", "payments", "tenant_id = ?");
  await del("refunds", "refunds", "tenant_id = ?");
  await del("subscriptions", "subscriptions", "tenant_id = ?");
  await del("ledger_events", "ledger_events", "tenant_id = ?");
  {
    const rows = await db.prepare("SELECT id FROM llm_usage WHERE tenant_id = ?").bind(tenantId).all();
    for (const r of rows.results ?? []) await db.prepare("DELETE FROM llm_usage WHERE id = ?").bind(r.id).run();
    counts.llm_usage = (rows.results ?? []).length;
    const crows = await db.prepare("SELECT tenant_id, period FROM usage_counters WHERE tenant_id = ?").bind(tenantId).all();
    for (const r of crows.results ?? []) {
      await db.prepare("DELETE FROM usage_counters WHERE tenant_id = ? AND period = ?").bind(r.tenant_id, r.period).run();
    }
    counts.usage_counters = (crows.results ?? []).length;
  }
  await del("traces", "traces", "tenant_id = ?");
  await del("memories", "memories", "tenant_id = ?");
  await del("doc_jobs", "doc_jobs", "tenant_id = ?");
  await del("certificates", "certificates", "tenant_id = ?");
  await del("scheduled_jobs", "scheduled_jobs", "tenant_id = ?");
  {
    const rows = await db.prepare("SELECT device_id FROM devices WHERE tenant_id = ?").bind(tenantId).all();
    for (const r of rows.results ?? []) {
      await db.prepare("DELETE FROM devices WHERE device_id = ?").bind(r.device_id).run();
      await db.prepare("DELETE FROM sync_state WHERE device_id = ?").bind(r.device_id).run();
    }
    counts.devices = (rows.results ?? []).length;
    const prows = await db.prepare("SELECT token FROM pairing_tokens WHERE tenant_id = ?").bind(tenantId).all();
    for (const r of prows.results ?? []) await db.prepare("DELETE FROM pairing_tokens WHERE token = ?").bind(r.token).run();
    counts.pairing_tokens = (prows.results ?? []).length;
  }
  {
    const rows = await db.prepare("SELECT id FROM global_skills WHERE submitted_by = ?").bind(tenantId).all();
    for (const r of rows.results ?? []) await db.prepare("DELETE FROM global_skills WHERE id = ?").bind(r.id).run();
    counts.global_skills = (rows.results ?? []).length;
  }
  await db.prepare("DELETE FROM tenants WHERE id = ?").bind(tenantId).run();
  await insertTrace(db, tenantId, "", "tenant_wipe", {
    tenant_id: tenantId,
    stores: { d1: true, qdrant: "not_configured", b2: "not_configured" },
    deleted: counts
  });
  return { counts, qdrant: "not_configured", b2: "not_configured" };
}
var S79_RISK_NOTE = "Grievance Officer abhi appointed nahi hai (user deferred \u2014 D5 SKIP). IT Rules 2021 ke bina Grievance Officer ke Section 79 safe harbour nahi milega \u2014 ye legal risk hai. Launch se pehle ek real person ka naam, designation aur email chahiye.";
async function getGrievance(db) {
  const name = await getAdminSetting(db, "grievance_officer_name") ?? "";
  const designation = await getAdminSetting(db, "grievance_officer_designation") ?? "";
  const email = await getAdminSetting(db, "grievance_officer_email") ?? "";
  return { name, designation, email, s79_risk_note: S79_RISK_NOTE, status: "pending \u2014 user deferred" };
}
async function getLaunchGates(db) {
  const vpa = await getAdminSetting(db, "upi_vpa");
  return [
    { gate: "gst_ca_verification", status: "OPEN", note: "D6 \u2014 CA se verify karwana hai ki exemption valid hai ya invoicing chahiye (user-side)." },
    { gate: "grievance_officer", status: "pending \u2014 user deferred", note: "D5 SKIP \u2014 placeholder slot only; naam/designation/email user dega tabhi live hoga." },
    { gate: "founder_pays_margin", status: "BLOCKED", note: "Worst-case margin NEGATIVE (Pro \u2212\u20B91,441.51 / Business \u2212\u20B94,361.02) \u2014 pricing revisit ke bina founder-pays enable nahi hoga." },
    { gate: "caps_enforcement_tests", status: "implemented", note: "T-C1\u2013T-C13 vitest + live \u2014 audit report dekho (exit item 2)." },
    { gate: "e2b_account", status: "gated \u2014 no account (U-4)", note: "E2B account nahi hai; threshold code + gating implemented; device-as-sandbox fallback live hai." },
    { gate: "upi_vpa", status: vpa ? "configured" : "not_configured", note: "Admin VPA admin panel se set karega \u2014 bina VPA ke UPI link nahi banega." },
    { gate: "launch", status: "GATED", note: "Implementation complete \u2260 launch \u2014 user go/no-go (numbered) chahiye." }
  ];
}
async function getBillingReadyState(db) {
  const vpa = await getAdminSetting(db, "upi_vpa");
  const gates = await getLaunchGates(db);
  return {
    vpa_configured: !!vpa,
    activation: "gated",
    launch: "GATED",
    plans: [
      { tier: "free", monthly_paise: 0, annual_paise: 0 },
      { tier: "pro", monthly_paise: PRICES_PAISE.pro.monthly, annual_paise: PRICES_PAISE.pro.annual },
      { tier: "business", monthly_paise: PRICES_PAISE.business.monthly, annual_paise: PRICES_PAISE.business.annual }
    ],
    gates: gates.map((g) => ({ gate: g.gate, status: g.status })),
    note: vpa ? "VPA set hai, par activation abhi gated hai \u2014 launch gate khulne par hi payment chalu hoga." : "VPA abhi set nahi hai \u2014 admin panel se set hone tak UPI payment chalu nahi hoga. Activation gated hai."
  };
}
var LEGAL_UPDATED = "2026-11-22";
var TERMS_BODY = [
  "OmniJarvis Terms of Service (Last updated: 2026-11-22).",
  "1. Plans: Free (\u20B90, 100 AI replies/month, device-only), Pro (\u20B9999/month), Business (\u20B92,999/month). Annual = 11x monthly.",
  "2. Payment is UPI-only. You pay via UPI, submit the 12-digit UTR, and the admin approves after matching the bank statement. No card is stored. No payment gateway is used.",
  "3. Caps: when a monthly cap is reached the feature is blocked with a clear message. There is no auto top-up and no overage billing \u2014 you are never charged beyond your plan price.",
  "4. Refunds: manual UPI refunds recorded in the ledger (see Refund Policy). Failed E2B runs are released automatically and never count against your quota.",
  "5. Your data: you may request a full wipe (DPDP) \u2014 D1, Qdrant and B2 copies are purged on request. Bank account numbers and full UPI IDs are never stored in the ledger.",
  "6. Grievance Officer: not yet appointed (pending \u2014 user deferred). See the admin panel for the current status."
].join("\n");
var PRIVACY_BODY = [
  "OmniJarvis Privacy Policy (Last updated: 2026-11-22).",
  "1. What we store: your email, plan, usage counters (reply counts, token counts, cost) and ledger rows (UTR + amount + plan).",
  "2. What we NEVER store: prompt or response text in metering or traces, bank account numbers, full UPI IDs, or your Gemini API key in plaintext (it is AES-GCM encrypted).",
  "3. Your Gemini key (BYOK) is yours \u2014 it is validated once, encrypted, and never sent anywhere except Google's Gemini API.",
  "4. DPDP: you can ask for a full wipe of your data at any time; the wipe itself is recorded in the audit log.",
  "5. Tenant isolation: your data is scoped to your tenant in the Worker \u2014 no other tenant can read it."
].join("\n");
var REFUND_BODY = [
  "OmniJarvis Refund Policy (Last updated: 2026-11-22).",
  "1. UPI refunds are manual: the admin sends the refund via their UPI app and records it in the ledger (amount + refund UTR + reason). There is no auto-refund.",
  "2. Full refund: the subscription is expired on refund. Partial refund: the subscription stays active.",
  "3. Failed E2B runs are released automatically \u2014 a failed run never counts against your monthly E2B quota.",
  "4. Refund requests: contact the admin with your UTR and reason. Each case is decided individually.",
  "5. Duplicate or fake UTR submissions are rejected by the admin after bank-statement matching."
].join("\n");
function legalPage(page) {
  const body = page === "terms" ? TERMS_BODY : page === "privacy" ? PRIVACY_BODY : REFUND_BODY;
  return { ok: true, page, updated: LEGAL_UPDATED, body };
}

// src/site.ts
var APK_VERSION = "2.0.0";
var APK_SIZE = "93.78 MiB";
var APK_DOWNLOAD_URL = "https://drive.google.com/uc?export=download&id=1fv9NSxQt4dQgBvvuFrmNc5efcyS010CJ";
function esc(s) {
  return String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}
var SITE_CSS = `
:root{--bg:#fbf7ef;--surface:#fffdf7;--card:#ffffff;--ink:#221c14;--muted:#6f6455;--line:#e9dfcd;--line2:#efe7d6;--accent:#92400e;--accent-soft:#fdf0dd;--ok:#1e7b34;--err:#b3261e;--radius:14px}
*{box-sizing:border-box}
html{-webkit-text-size-adjust:100%}
body{margin:0;background:var(--bg);color:var(--ink);font-family:system-ui,-apple-system,"Segoe UI",Roboto,Helvetica,Arial,sans-serif;line-height:1.6;font-size:16px}
a{color:var(--accent);text-decoration:none}
a:hover{text-decoration:underline}
h1,h2,h3{line-height:1.25;margin:0 0 12px}
h1{font-size:clamp(30px,7vw,46px);letter-spacing:-.02em}
h2{font-size:clamp(22px,5vw,28px);letter-spacing:-.01em;margin-top:36px}
h3{font-size:18px}
p{margin:0 0 14px}
small,.muted{color:var(--muted)}
code{background:#f3ecdc;padding:2px 6px;border-radius:6px;word-break:break-all;font-size:.9em}
header.site{position:sticky;top:0;z-index:10;background:rgba(251,247,239,.96);backdrop-filter:blur(6px);border-bottom:1px solid var(--line)}
.navwrap{max-width:1060px;margin:0 auto;padding:12px 16px;display:flex;align-items:center;gap:18px}
.brand{font-weight:800;font-size:19px;letter-spacing:-.02em;color:var(--ink);white-space:nowrap}
.brand span{color:var(--accent)}
nav.main{display:flex;gap:4px;overflow-x:auto;scrollbar-width:none;flex:1}
nav.main::-webkit-scrollbar{display:none}
nav.main a{color:var(--ink);font-size:15px;padding:8px 10px;border-radius:8px;white-space:nowrap}
nav.main a:hover{background:var(--accent-soft);text-decoration:none}
nav.main a.active{background:var(--ink);color:var(--bg)}
.navcta{white-space:nowrap}
.wrap{max-width:1060px;margin:0 auto;padding:28px 16px 64px}
.narrow{max-width:720px;margin:0 auto;padding:28px 16px 64px}
footer.site{border-top:1px solid var(--line);background:var(--surface)}
.footwrap{max-width:1060px;margin:0 auto;padding:32px 16px;display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:24px}
.footwrap h4{margin:0 0 10px;font-size:14px;text-transform:uppercase;letter-spacing:.06em;color:var(--muted)}
.footwrap a{display:block;color:var(--ink);font-size:15px;padding:3px 0}
.footbottom{border-top:1px solid var(--line2);padding:16px;text-align:center;color:var(--muted);font-size:14px}
.hero{padding:44px 0 8px;text-align:left}
.eyebrow{display:inline-block;background:var(--accent-soft);color:var(--accent);font-weight:700;font-size:13px;letter-spacing:.05em;text-transform:uppercase;padding:6px 12px;border-radius:999px;margin-bottom:16px}
.lead{font-size:clamp(17px,4vw,20px);color:var(--muted);max-width:640px}
.cta{display:flex;gap:12px;flex-wrap:wrap;margin:22px 0 10px}
.btn{display:inline-block;background:var(--ink);color:var(--bg);font-weight:700;padding:12px 20px;border-radius:10px;border:1px solid var(--ink);cursor:pointer;font-size:16px}
.btn:hover{text-decoration:none;opacity:.92}
.btn.ghost{background:transparent;color:var(--ink)}
.btn.amber{background:var(--accent);border-color:var(--accent);color:#fff}
.btn.small{padding:9px 14px;font-size:15px}
.chips{display:flex;gap:8px;flex-wrap:wrap;margin-top:14px}
.chip{background:var(--surface);border:1px solid var(--line);border-radius:999px;padding:5px 12px;font-size:13px;color:var(--muted)}
.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:16px;margin-top:18px}
.card{background:var(--card);border:1px solid var(--line);border-radius:var(--radius);padding:20px}
.card h3{margin-bottom:6px}
.card p{color:var(--muted);font-size:15px;margin-bottom:0}
.card .price{font-size:34px;font-weight:800;letter-spacing:-.02em}
.card .per{color:var(--muted);font-size:14px}
.card.popular{border:2px solid var(--accent);position:relative}
.tag{position:absolute;top:-12px;right:16px;background:var(--accent);color:#fff;font-size:12px;font-weight:700;padding:4px 10px;border-radius:999px}
ul.check{list-style:none;padding:0;margin:14px 0}
ul.check li{padding:5px 0 5px 26px;position:relative;font-size:15px}
ul.check li::before{content:"";position:absolute;left:2px;top:11px;width:14px;height:8px;border-left:2px solid var(--ok);border-bottom:2px solid var(--ok);transform:rotate(-45deg)}
ul.check li.no{color:var(--muted)}
ul.check li.no::before{border-color:#c9bda6}
.steps{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:16px;margin-top:18px;counter-reset:step}
.step{background:var(--card);border:1px solid var(--line);border-radius:var(--radius);padding:20px}
.step .n{width:34px;height:34px;border-radius:50%;background:var(--ink);color:var(--bg);font-weight:800;display:flex;align-items:center;justify-content:center;margin-bottom:12px}
details{border:1px solid var(--line);border-radius:12px;background:var(--card);padding:14px 18px;margin:10px 0}
summary{font-weight:700;cursor:pointer}
details p{margin:10px 0 0;color:var(--muted);font-size:15px}
table{border-collapse:collapse;width:100%;background:var(--card)}
td,th{border:1px solid var(--line);padding:8px 10px;text-align:left;font-size:14px;vertical-align:top}
th{background:var(--surface)}
label{display:block;font-weight:600;margin:14px 0 4px}
input,textarea,select{font:inherit;padding:11px 12px;border-radius:10px;border:1px solid #cfc4ae;width:100%;box-sizing:border-box;margin:6px 0;background:#fff}
input:focus,textarea:focus,select:focus{outline:2px solid var(--accent);outline-offset:1px;border-color:var(--accent)}
button{font:inherit;padding:11px 18px;border-radius:10px;border:0;background:var(--ink);color:var(--bg);font-weight:700;cursor:pointer;margin:8px 8px 8px 0}
button.secondary{background:#efe7d6;color:var(--ink)}
button:disabled{opacity:.55;cursor:wait}
.msg{margin:14px 0;padding:12px 14px;border-radius:10px;background:#f3ecdc;display:none}
.msg.err{background:#fde8e8;color:#7a1a14;display:block}
.msg.ok{background:#e6f4ea;color:#14532d;display:block}
.skel{border-radius:10px;background:linear-gradient(90deg,#f0e8d8 25%,#faf4e6 50%,#f0e8d8 75%);background-size:200% 100%;animation:shimmer 1.4s infinite linear;min-height:20px;margin:8px 0}
.skel.tall{min-height:120px}
@keyframes shimmer{to{background-position:-200% 0}}
.callout{background:var(--accent-soft);border:1px solid #f0d9b5;border-radius:var(--radius);padding:16px 20px;margin:18px 0}
.callout.warn{background:#fdf3e3;border-color:#ecd9ae}
.note{font-size:14px;color:var(--muted)}
.key{font-size:18px;letter-spacing:1px;word-break:break-all}
.section{margin-top:44px}
@media (max-width:640px){.navwrap{gap:10px}.brand{font-size:17px}.wrap,.narrow{padding:20px 14px 48px}button{width:100%;margin:8px 0}.cta .btn{flex:1;text-align:center}}
`;
function siteShell(title, body, opts = {}) {
  const active = opts.active ?? "";
  const link = (href, label, key) => `<a href="${href}"${active === key ? ' class="active"' : ""}>${label}</a>`;
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)} \u2014 OmniJarvis</title>${opts.description ? `<meta name="description" content="${esc(opts.description)}">` : ""}
<style>${SITE_CSS}</style>
</head><body>
<header class="site"><div class="navwrap">
<a class="brand" href="/">Omni<span>Jarvis</span></a>
<nav class="main">${link("/", "Home", "home")}${link("/pricing", "Pricing", "pricing")}${link("/download", "Download", "download")}${link("/docs", "Docs", "docs")}${link("/licence", "Licence", "licence")}${opts.showAdmin ? link("/admin", "Admin", "admin") : ""}</nav>
<a class="btn small navcta" href="/licence">Get free licence</a>
</div></header>
<main class="${opts.narrow ? "narrow" : "wrap"}">${body}</main>
<footer class="site"><div class="footwrap">
<div><h4>Product</h4><a href="/pricing">Pricing</a><a href="/support">Support</a><a href="/download">Download the app</a><a href="/docs">Docs &amp; help</a></div>
<div><h4>Account</h4><a href="/licence">Get a free licence</a><a href="/licence/login">Log in</a><a href="/licence/dashboard">Licence dashboard</a></div>
<div><h4>Legal</h4><a href="/privacy">Privacy Policy</a><a href="/terms">Terms of Service</a><a href="/refund">Refund Policy</a></div>
<div><h4>OmniJarvis</h4><p class="note">Your phone, your AI assistant. Free to start, no card. Talker talks, Executor works.</p></div>
</div><div class="footbottom">\xA9 2026 OmniJarvis \xB7 P.R. Digital Enterprises, India \xB7 Hub v75</div></footer>
</body></html>`;
}
function landingPage(release = null) {
  const appVersion = release?.version ?? APK_VERSION;
  const appSize = release?.size_label ?? APK_SIZE;
  return siteShell(
    "Your phone, your AI assistant",
    `<section class="hero">
<span class="eyebrow">Free to start \xB7 No card \xB7 Android</span>
<h1>Your phone, your AI assistant.</h1>
<p class="lead">OmniJarvis is the assistant that lives on your phone and does the work \u2014 it talks with you, plans the job, opens the browser, taps, types and finishes it. No steps to confirm, no dashboard to babysit.</p>
<div class="cta"><a class="btn amber" href="/download">Download the app</a><a class="btn ghost" href="/licence">Get your free licence</a></div>
<div class="chips"><span class="chip">App v${appVersion} \xB7 ${appSize}</span><span class="chip">Free plan \xB7 100 AI replies/month</span><span class="chip">Pro 7-day free trial \xB7 no card</span><span class="chip">Talker + Executor</span><span class="chip">Your Gemini key (BYOK)</span></div>
</section>

<section class="section"><h2>Talker talks. Executor works.</h2>
<div class="grid">
<div class="card"><h3>Talker</h3><p>Talk or type in Hinglish or English. Swara voice replies, live status, no filler. The Talker only talks \u2014 it never pretends to work.</p></div>
<div class="card"><h3>Phone Executor</h3><p>Your phone is the computer: it plans, checks its own work, fixes mistakes and finishes the job \u2014 browser, taps, files, memory, scheduling, all on-device.</p></div>
<div class="card"><h3>In-app browser</h3><p>A real browser inside Jarvis \u2014 up to 5 live tabs, log in once and stay logged in (cookies are permanent: login survives app kill, Force Stop, reboot and update), with screenshot evidence of every step it takes for you.</p></div>
<div class="card"><h3>Trained Jarvis</h3><p>Show it once, it remembers. Your documents, patterns and routines live in one shared memory for the Talker and the Executor.</p></div>
<div class="card"><h3>Main Executor (server)</h3><p>When the phone needs help, the server-side Main Executor researches, writes the fix and opens a pull request \u2014 you still merge it yourself.</p></div>
<div class="card"><h3>Schedule &amp; self-check</h3><p>Cron jobs, reminders and a self-check loop that re-verifies its own work. Nothing is called done without evidence.</p></div>
<div class="card"><h3>Skills library</h3><p>82 skills \u2014 shopping, research, email, scheduling, browser tools and more. Free includes 45 skills, installed automatically; Pro and Business include all 82, also automatic \u2014 no skill ever needs a manual install. Browse them in the Skills tab in the app.</p></div>
<div class="card"><h3>Chat sections &amp; export</h3><p>Your chats are organised into sections by topic, with rename, move, merge and split. Export any chat as PDF, Text, Markdown or JSON \u2014 on your phone, nothing leaves it.</p></div>
</div></section>

<section class="section"><h2>How it works</h2>
<div class="steps">
<div class="step"><div class="n">1</div><h3>Download &amp; install</h3><p>Get the APK, install it over any previous version. Never uninstall \u2014 uninstalling wipes your on-device documents and memory.</p></div>
<div class="step"><div class="n">2</div><h3>Get your free licence</h3><p>Sign up with your email, verify the 6-digit code, and your licence key is issued. One licence per user, bound to one device.</p></div>
<div class="step"><div class="n">3</div><h3>Pair &amp; talk</h3><p>Paste the licence in the app, pair your device, add your Gemini key \u2014 then just talk. Jarvis does the rest.</p></div>
</div></section>

<section class="section"><h2>Pricing</h2>
<p class="muted">Start free. Upgrade only when you need more. Payment is UPI-only \u2014 pay, submit the UTR, the admin approves, your plan activates. No card, no auto-charge.</p>
<div class="grid">
<div class="card"><h3>Free</h3><p class="price">\u20B90</p><p class="per">forever</p><ul class="check"><li>100 AI replies / month</li><li>1 device \xB7 45 skills, automatic</li><li>Device-only, no server runs</li><li class="no">No cron jobs</li><li class="no">No document extraction</li></ul><a class="btn ghost" href="/licence">Start free</a></div>
<div class="card popular"><span class="tag">Most popular</span><h3>Pro</h3><p class="price">\u20B9999</p><p class="per">per month \xB7 \u20B910,989 / year</p><ul class="check"><li>2,500 AI replies / month</li><li>3 devices \xB7 full skill library (82 skills, automatic)</li><li>5 cron jobs \xB7 30 server runs / mo</li><li>Document extraction + certificates</li><li>7-day free trial, no card</li></ul><a class="btn amber" href="/pricing">See Pro</a></div>
<div class="card"><h3>Business</h3><p class="price">\u20B92,999</p><p class="per">per month \xB7 \u20B932,989 / year</p><ul class="check"><li>7,500 AI replies / month</li><li>10 devices \xB7 3 team seats</li><li>20 cron jobs \xB7 100 server runs / mo</li><li>Priority support</li></ul><a class="btn ghost" href="/pricing">See Business</a></div>
</div></section>

<section class="section"><h2>Questions, answered</h2>
<details><summary>Does Jarvis work offline?</summary><p>No. All chat runs through the cloud (Gemini, with your own key). With no internet the app shows a clear message \u2014 it never crashes and never fakes an answer.</p></details>
<details><summary>Whose Gemini key does it use?</summary><p>Yours. Jarvis is BYOK (bring your own key): you add your Gemini API key once in the app, and chat runs on it. The founder never pays for your usage.</p></details>
<details><summary>Is my data private?</summary><p>Your documents and memories stay on your phone. The server stores only what it must: your licence, usage counters and learned patterns (templates only \u2014 never names, numbers or content). You can ask for a full wipe. See the <a href="/privacy">Privacy Policy</a>.</p></details>
<details><summary>What if Jarvis gets stuck?</summary><p>It checks its own work, retries, and escalates to the server-side Main Executor when needed. You always see the evidence \u2014 screenshots, not claims.</p></details>
<details><summary>How do I pay for Pro or Business?</summary><p>UPI only. Choose a plan, pay by UPI, submit the 12-digit UTR, and the admin approves it \u2014 then your plan activates. No card details are ever collected. See <a href="/pricing">Pricing</a>.</p></details>
</section>`,
    { active: "home", description: "OmniJarvis \u2014 the AI assistant that lives on your phone. Talker talks, Executor works. Free to start, no card." }
  );
}
function pricingPage() {
  return siteShell(
    "Pricing",
    `<h1>Pricing</h1>
<p class="lead">Start free. Upgrade only when you need more. Annual = 11\xD7 monthly \u2014 you pay for 11 months, the 12th is on us.</p>
<div class="grid">
<div class="card"><h3>Free</h3><p class="price">\u20B90</p><p class="per">forever</p><ul class="check"><li>100 AI replies / month</li><li>1 device \xB7 45 skills, automatic</li><li>Device-only \u2014 no server runs</li><li>On-device memory</li><li class="no">No cron jobs</li><li class="no">No document extraction</li></ul><a class="btn ghost" href="/licence">Start free</a></div>
<div class="card popular"><span class="tag">Most popular</span><h3>Pro</h3><p class="price">\u20B9999</p><p class="per">per month \xB7 \u20B910,989 / year</p><ul class="check"><li>2,500 AI replies / month</li><li>3 devices \xB7 full skill library (82 skills, automatic)</li><li>5 cron jobs</li><li>30 server runs / month (E2B)</li><li>Document extraction + certificates</li></ul><label for="pro-period">Billing period</label><select id="pro-period"><option value="monthly">Monthly \u2014 \u20B9999</option><option value="annual">Annual \u2014 \u20B910,989 (12th month free)</option></select><button class="btn amber" onclick="buyPlan('pro')">Buy Pro</button><button class="btn ghost" onclick="startTrial()">Start 7-day free Pro trial</button><p class="note">Trial: no card, no payment. One trial per email. When it ends you return to Free \u2014 nothing is charged automatically.</p></div>
<div class="card"><h3>Business</h3><p class="price">\u20B92,999</p><p class="per">per month \xB7 \u20B932,989 / year</p><ul class="check"><li>7,500 AI replies / month</li><li>10 devices \xB7 3 team seats</li><li>20 cron jobs</li><li>100 server runs / month (E2B)</li><li>Priority support</li></ul><label for="business-period">Billing period</label><select id="business-period"><option value="monthly">Monthly \u2014 \u20B92,999</option><option value="annual">Annual \u2014 \u20B932,989 (12th month free)</option></select><button class="btn ghost" onclick="buyPlan('business')">Buy Business</button></div>
</div>

<section class="section" id="buy-box" style="display:none"><h2 id="buy-title">Buy</h2><div id="buy-body"></div><div id="buy-utr" style="display:none"><label for="buy-utr-input">12-digit UTR from your UPI app</label><input id="buy-utr-input" inputmode="numeric" maxlength="12" placeholder="e.g. 123456789012" autocomplete="off"><button id="buy-utr-btn" onclick="submitBuyUtr()">Submit UTR</button></div><div id="buy-msg" class="msg"></div></section>

<section class="section"><h2>How payment works (UPI-only)</h2>
<div class="steps">
<div class="step"><div class="n">1</div><h3>Choose a plan</h3><p>Pick Pro or Business above, choose monthly or annual, and tap Buy. You need to be signed in \u2014 if not, the page asks you to sign in first.</p></div>
<div class="step"><div class="n">2</div><h3>Pay by UPI</h3><p>Tap the UPI button to open your UPI app and pay the exact plan amount. Keep the 12-digit UTR from your UPI app.</p></div>
<div class="step"><div class="n">3</div><h3>Submit the UTR</h3><p>Submit the UTR in the form above (or in the app). The admin verifies it and approves \u2014 your plan activates. No card details are ever collected, and there is no auto-charge or auto-renewal.</p></div>
</div>
<div class="callout"><strong>Refunds:</strong> if a payment is approved by mistake or a plan is cancelled, refunds are sent manually by UPI and recorded in the ledger. Full refund ends the subscription; a partial refund keeps it active. See the <a href="/refund">Refund Policy</a>.</div>
<p class="note">Caps are hard-enforced: when your monthly replies run out, Jarvis tells you plainly and stops \u2014 it never silently charges or overspends. Unused replies do not carry over.</p></section>
<script>
var buySubId = null;
function buyMsg(txt, kind) {
  var m = document.getElementById('buy-msg');
  m.textContent = txt;
  m.className = 'msg' + (kind ? ' ' + kind : '');
  m.style.display = txt ? 'block' : 'none';
}
function showBuyBox(title, html) {
  document.getElementById('buy-box').style.display = 'block';
  document.getElementById('buy-title').textContent = title;
  document.getElementById('buy-body').innerHTML = html;
  document.getElementById('buy-box').scrollIntoView({ behavior: 'smooth', block: 'start' });
}
async function buyPlan(tier) {
  var period = document.getElementById(tier + '-period').value;
  var label = tier === 'pro' ? 'Pro' : 'Business';
  showBuyBox('Buy ' + label, '<p class="muted">Checking sign-in\u2026</p>');
  document.getElementById('buy-utr').style.display = 'none';
  buyMsg('', '');
  var me = await fetch('/api/licence-web/me');
  if (me.status === 401) {
    showBuyBox('Buy ' + label, '<p>Sign in first, then come back here to buy.</p><p><a class="btn amber" href="/licence/login">Sign in</a></p>');
    return;
  }
  var res = await fetch('/api/billing/web/subscribe', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ plan_tier: tier, billing_period: period }) });
  var data = await res.json().catch(function () { return {}; });
  if (res.status === 200 && data.ok) {
    buySubId = data.subscription_id;
    showBuyBox('Buy ' + label, '<p><strong>' + label + ' \xB7 ' + period + '</strong> \u2014 \u20B9' + (data.amount_paise / 100) + '</p><p><a class="btn amber" href="' + String(data.upi_link).replace(/&/g, '&amp;') + '">Pay \u20B9' + (data.amount_paise / 100) + ' by UPI</a></p><p class="muted">Tap the button to open your UPI app and pay the exact amount. Keep the 12-digit UTR \u2014 submit it below within 24 hours.</p>');
    document.getElementById('buy-utr').style.display = 'block';
    return;
  }
  if (res.status === 409 && data.error === 'subscription_exists') {
    buySubId = data.subscription_id;
    showBuyBox('Buy ' + label, '<p>You already have a pending ' + data.plan_tier + ' (' + data.billing_period + ') subscription \u2014 \u20B9' + (data.amount_paise / 100) + '. Submit the UTR below to complete it.</p>');
    document.getElementById('buy-utr').style.display = 'block';
    return;
  }
  if (res.status === 503 && (data.error === 'payment_not_ready' || data.error === 'upi_vpa_not_configured')) {
    showBuyBox('Buy ' + label, '<p>' + (data.detail || 'UPI payment jald chalu hoga \u2014 abhi paisa kahin mat bhejo.') + '</p>');
    return;
  }
  showBuyBox('Buy ' + label, '<p>Could not start the purchase (' + (data.error || ('HTTP ' + res.status)) + '). Try again.</p>');
}
async function startTrial() {
  showBuyBox('7-day Pro trial', '<p class="muted">Checking sign-in\u2026</p>');
  document.getElementById('buy-utr').style.display = 'none';
  buyMsg('', '');
  var me = await fetch('/api/licence-web/me');
  if (me.status === 401) {
    showBuyBox('7-day Pro trial', '<p>Sign in first (email code), then start the trial.</p><p><a class="btn amber" href="/licence/login">Sign in</a></p>');
    return;
  }
  var res = await fetch('/api/billing/web/trial', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
  var data = await res.json().catch(function () { return {}; });
  if (res.status === 200 && data.ok) {
    showBuyBox('7-day Pro trial', '<p><strong>Trial chalu ho gaya.</strong> Pro sab kuch 7 din ke liye khula hai, bina card ke. Khatam hone par plan Free par aa jayega \u2014 paisa apne aap nahi katega.</p>');
    return;
  }
  if (data.error === 'trial_already_used') { showBuyBox('7-day Pro trial', '<p>Is email par trial pehle ho chuka hai \u2014 ek email par trial sirf ek baar milta hai. Free plan chalu hai.</p>'); return; }
  if (data.error === 'already_active') { showBuyBox('7-day Pro trial', '<p>Tumhara paid plan pehle se chalu hai \u2014 trial ki zaroorat nahi.</p>'); return; }
  showBuyBox('7-day Pro trial', '<p>Trial shuru nahi ho paya (' + (data.error || ('HTTP ' + res.status)) + '). Dobara try karo ya <a href="/support">support</a> par batao.</p>');
}
async function submitBuyUtr() {
  var utr = document.getElementById('buy-utr-input').value.trim();
  if (!/^\\d{12}$/.test(utr)) { buyMsg('UTR must be exactly 12 digits.', 'err'); return; }
  if (!buySubId) { buyMsg('No pending subscription \u2014 buy a plan first.', 'err'); return; }
  buyMsg('Submitting\u2026', '');
  var res = await fetch('/api/billing/web/utr', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ subscription_id: buySubId, utr: utr }) });
  var data = await res.json().catch(function () { return {}; });
  if (res.status === 200 && data.ok) {
    buyMsg('UTR submitted. The admin will verify it and approve \u2014 your plan activates on approval.', 'ok');
    document.getElementById('buy-utr').style.display = 'none';
  } else if (data.error === 'utr_duplicate') {
    buyMsg('This UTR was already submitted. Check your UPI app for the correct 12-digit UTR.', 'err');
  } else if (data.error === 'invalid_utr') {
    buyMsg('UTR must be exactly 12 digits.', 'err');
  } else {
    buyMsg('Could not submit the UTR (' + (data.error || ('HTTP ' + res.status)) + ').', 'err');
  }
}
<\/script>`,
    { active: "pricing", description: "OmniJarvis pricing \u2014 Free \u20B90, Pro \u20B9999/month, Business \u20B92,999/month. UPI-only, no card." }
  );
}
function downloadPage(release = null, hubVersion = "75") {
  const appVersion = release?.version ?? APK_VERSION;
  const appSize = release?.size_label ?? APK_SIZE;
  const appUrl = release?.download_url ?? APK_DOWNLOAD_URL;
  const fallbackBullets = [
    "Google sign-in now stays inside Jarvis's browser \u2014 tapping Sign in with Google no longer sends you out to Chrome",
    "The sign-in page opens in Jarvis's own browser, using the same mechanism as WhopClip's browser \u2014 the stock mobile Chrome User-Agent with the WebView marker stripped",
    "When the sign-in finishes and you leave Google, the browser goes back to desktop pages by itself",
    "Works from the URL bar, from a link tap, from a Sign in with Google popup, and when Jarvis opens a sign-in link for you"
  ];
  const bullets = release && release.changelog.length > 0 ? release.changelog : fallbackBullets;
  return siteShell(
    "Download",
    `<h1>Download OmniJarvis</h1>
<p class="lead">The Android app. Free to start \u2014 your free licence covers the Free plan.</p>
<div class="card"><h3>OmniJarvis for Android \u2014 v${appVersion}</h3>
<p class="muted">APK size: ${appSize} \xB7 Android 8+ \xB7 Your Gemini key is needed for chat (BYOK).</p>
<div class="cta"><a class="btn amber" href="${appUrl}">Download APK (v${appVersion}, ${appSize})</a></div>
<p class="note">The file downloads from Google Drive. If your browser warns about the file, choose \u201CDownload anyway\u201D \u2014 the APK is signed with the official OmniJarvis release key.</p></div>

<section class="section"><h2>Install \u2014 read this first</h2>
<div class="steps">
<div class="step"><div class="n">1</div><h3>Install over the old version</h3><p>Open the APK and tap Install. <strong>Never uninstall first</strong> \u2014 uninstalling wipes your on-device documents, memories and Trained Jarvis data.</p></div>
<div class="step"><div class="n">2</div><h3>Allow install from this source</h3><p>Android may ask you to allow installs from your browser or file manager. Allow it once for this install.</p></div>
<div class="step"><div class="n">3</div><h3>Get your free licence</h3><p>Open the app, sign up at <a href="/licence">/licence</a> with your email, verify the code, paste the key in the app and pair your device.</p></div>
</div>
<div class="callout warn"><strong>What you need:</strong> an Android phone, internet (chat is cloud-only \u2014 with no internet the app shows a clear message instead of answering), and your own Gemini API key, added once in the app (AI Brain \u2192 Gemini). No key, no chat \u2014 the app will tell you exactly that.</div></section>

<section class="section"><h2>What changed in v${appVersion}</h2>
<ul class="check">${bullets.map((b) => `<li>${esc(b)}</li>`).join("")}</ul>
<p class="note">Full history: every release since v1.4.23 is listed in the app\u2019s release notes. The current hub version is v${hubVersion}.</p></section>`,
    { active: "download", description: `Download OmniJarvis for Android \u2014 v${appVersion}, ${appSize}. Install over the previous version, never uninstall.` }
  );
}
function docsPage() {
  return siteShell(
    "Docs & help",
    `<h1>Docs &amp; help</h1>
<p class="lead">How Jarvis works, how to set it up, and what to do when something goes wrong.</p>

<section class="section"><h2>Pair your device</h2>
<ol><li>Install the app (<a href="/download">Download</a>) over any previous version.</li><li>Get your free licence at <a href="/licence">/licence</a> \u2014 email, 6-digit code, done.</li><li>Open the app, paste the licence key when asked, and pair. The key binds to the first device that verifies it.</li><li>Add your Gemini API key in the app (AI Brain \u2192 Gemini). Chat runs on your key (BYOK).</li><li>To move to another device, release the old one from <a href="/licence/dashboard">your licence dashboard</a> first.</li></ol></section>

<section class="section"><h2>How Talker &amp; Executor work</h2>
<p><strong>Talker</strong> is the voice you talk to \u2014 it listens, replies (Swara voice), and shows live status. It never does the work itself. <strong>Executor</strong> is the worker on your phone: it plans the task, does it, checks its own work, fixes mistakes and only then reports DONE \u2014 with evidence (screenshots, not claims). There are no steps to confirm and no mid-task stops; the Executor runs until the job is done or it hits one of the 5 hard gates (OTP, login, payment, biometric, destructive confirm), where it asks you.</p>
<p><strong>Main Executor</strong> lives on the server. When the phone Executor is stuck, it escalates: Main researches, writes a fix and opens a pull request. Only you merge it \u2014 Main never merges anything.</p></section>

<section class="section"><h2>The in-app browser</h2>
<p>Jarvis has a real browser built in, with up to 5 live tabs. Log in to a site once and it stays logged in \u2014 cookies are permanent, so the login survives app kill, Force Stop, reboot and update. Sign-in works with third-party cookies, popups and saved-password autofill, and the Cookies button shows how many cookies a site has saved. When Jarvis works in the browser it takes screenshots, so you can see exactly what it did. Human-assist only for captchas \u2014 Jarvis detects them and asks you; it never auto-solves a captcha.</p></section>

<section class="section"><h2>Skills</h2>
<p>Jarvis has 82 skills \u2014 shopping, research, email, scheduling, browser tools and more. Free includes 45 skills and Pro/Business include all 82; every skill in your plan is installed and updated automatically, with no manual install or update tap. Open the Skills tab in the app to see them all, with what each skill does.</p></section>

<section class="section"><h2>Chat sections &amp; export</h2>
<p>Your chats are organised into sections by topic. Rename, move, merge or split a section from the chat view. To keep a chat, export it as PDF, Text, Markdown or JSON \u2014 export happens on your phone, nothing is uploaded.</p></section>

<section class="section"><h2>Trained Jarvis</h2>
<p>Show Jarvis a document or a routine once and it remembers it \u2014 in one shared memory used by both the Talker and the Executor. Your documents stay on your phone. To teach it something new, use the Trained tab in the app; to correct it, say so in chat and it updates the memory.</p></section>

<section class="section"><h2>Scheduling</h2>
<p>Ask Jarvis to remind you or to run something on a schedule (Pro: 5 cron jobs, Business: 20). Jobs are dispatched by the server tick every 5 minutes and executed on your phone. If your phone is off at the due time, the job runs when it comes back online.</p></section>

<section class="section"><h2>Troubleshooting</h2>
<details><summary>\u201CInternet nahi hai\u201D \u2014 chat won\u2019t reply</summary><p>Chat is cloud-only and needs internet + your Gemini key. Check your connection, then check AI Brain \u2192 Gemini has a key saved. Without either, the app shows a clear message \u2014 that is by design.</p></details>
<details><summary>Jarvis forgot my chat history</summary><p>History is stored on your phone in the Jarvis Store file. If the app was uninstalled, the history is gone by design (uninstall wipes it). Always install over the previous version, never uninstall.</p></details>
<details><summary>Licence says \u201Calready bound\u201D on a new phone</summary><p>Release the old device from <a href="/licence/dashboard">your licence dashboard</a> (\u201CRelease device\u201D), then pair the new one.</p></details>
<details><summary>Mic doesn\u2019t start</summary><p>The mic never auto-starts. Tap it once to turn it on \u2014 it stays on until you turn it off. Check the microphone permission in Android Settings \u2192 Apps \u2192 OmniJarvis.</p></details>
<details><summary>Skills don\u2019t show in the app</summary><p>Skills come from the hub after pairing. Make sure the device is paired (licence \u2192 pair in the app), then restart the app \u2014 the Skills tab pulls the latest list on launch.</p></details>
<details><summary>Jarvis replies to its own voice</summary><p>This is a known issue: Jarvis can hear its own spoken reply through the microphone and answer it. A fix that keeps the microphone off while Jarvis is speaking is in the next update. Until then, tap the mic off while Jarvis is speaking, or speak after it finishes.</p></details>
<details><summary>Something is slow</summary><p>First replies can take a few seconds (model warm-up). If a turn is very slow, the app writes a diagnostics entry \u2014 tell the admin the time it happened and it can be traced.</p></details>
</section>

<section class="section"><h2>Quick self-check (after every update)</h2>
<ul class="check"><li>Install succeeds over the previous version; app size is about 17.1 MB</li><li>Casual chat works on the cloud (needs internet + saved Gemini key)</li><li>AI Brain shows only Gemini, OpenAI, Groq, OpenRouter \u2014 no Local chip</li><li>Airplane mode: clear \u201CInternet nahi hai\u2026\u201D message, no crash, no faked answer</li><li>No \u201CFree Local Model\u201D card, download button or HF token field anywhere</li></ul></section>`,
    { active: "docs", description: "OmniJarvis docs \u2014 pairing, Talker and Executor, the in-app browser, Trained Jarvis, scheduling, troubleshooting." }
  );
}
function supportPage() {
  return siteShell(
    "Support",
    `<h1>Support</h1>
<p class="lead">Madad chahiye? Login karke ticket banao \u2014 jawab tumhare login email par milega aur ticket yahi dikhega.</p>
<div class="callout warn"><strong>Kabhi mat bhejo:</strong> licence key, OTP, UPI PIN ya password. Jarvis team ye kabhi nahi maangti \u2014 jo maange, woh dhokha hai.</div>
<section class="section"><h2>Naya ticket</h2>
<label for="sup-category">Kis baare me hai?</label>
<select id="sup-category"><option value="account">Account / login</option><option value="licence">Licence</option><option value="billing">Plan / payment / trial</option><option value="app">App</option><option value="other">Kuch aur</option></select>
<label for="sup-message">Apni baat likho</label>
<textarea id="sup-message" rows="5" maxlength="2000" placeholder="Kya hua, kab hua, app version kya hai \u2014 itna kaafi hai."></textarea>
<button id="sup-send" onclick="sendTicket()">Ticket bhejo</button>
<div id="sup-msg" class="msg"></div></section>
<section class="section"><h2>Mere ticket</h2><div id="sup-list"><p class="muted">Login ho to tumhare ticket yahan dikhenge.</p></div></section>
<section class="section"><h2>Jaldi jawab</h2>
<details><summary>Trial kaise shuru karu?</summary><p><a href="/pricing">Pricing</a> par "Start 7-day free Pro trial" dabao, ya <a href="/licence/dashboard">dashboard</a> se. Card nahi chahiye, ek email par ek baar.</p></details>
<details><summary>Payment kab chalu hoga?</summary><p>UPI payment jald chalu hoga. Tab tak paisa kahin mat bhejo \u2014 Free plan aur Pro trial poora chalu hai. Payment chalu hote hi Pricing page par UPI button kaam karega.</p></details>
<details><summary>Licence dusre phone par?</summary><p><a href="/licence/dashboard">Dashboard</a> se purana device release karo, phir naye phone par wahi key activate karo.</p></details>
<details><summary>Refund kaise milega?</summary><p>Payment ke 7 din ke andar ticket banao (plan + UTR likho). Admin approve karke UPI refund bhejta hai. <a href="/refund">Refund Policy</a> dekho.</p></details>
</section>
<script>
function supMsg(t,ok){var m=document.getElementById('sup-msg');m.textContent=t;m.className='msg '+(ok?'ok':'err');m.style.display='block';}
async function loadMine(){
  var r=await fetch('/api/support/mine');
  var box=document.getElementById('sup-list');
  if(r.status===401){box.innerHTML='<p>Pehle <a href="/licence/login">login</a> karo, phir ticket banao aur yahan dekho.</p>';return;}
  var d=await r.json().catch(function(){return {};});
  if(!d.tickets||!d.tickets.length){box.innerHTML='<p class="muted">Abhi koi ticket nahi hai.</p>';return;}
  box.innerHTML=d.tickets.map(function(t){return '<div class="card"><p><strong>'+t.category+'</strong> \xB7 '+t.status+'</p><p>'+String(t.message).replace(/</g,'&lt;')+'</p>'+(t.admin_note?'<p class="muted">Jawab: '+String(t.admin_note).replace(/</g,'&lt;')+'</p>':'')+'</div>';}).join('');
}
async function sendTicket(){
  var category=document.getElementById('sup-category').value;
  var message=document.getElementById('sup-message').value.trim();
  if(!message){supMsg('Pehle apni baat likho.',false);return;}
  var r=await fetch('/api/support/ticket',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({category:category,message:message})});
  var d=await r.json().catch(function(){return {};});
  if(r.status===200&&d.ok){supMsg('Ticket mil gaya \u2014 jawab yahi aur email par milega.',true);document.getElementById('sup-message').value='';loadMine();return;}
  if(r.status===401){supMsg('Pehle login karo, phir ticket bhejo.',false);return;}
  supMsg('Ticket nahi gaya ('+(d.error||r.status)+'). Dobara try karo.',false);
}
loadMine();
<\/script>`,
    { active: "", description: "OmniJarvis support \u2014 ticket banao, trial/payment/licence ke jawab." }
  );
}
function legalShell(title, body) {
  return siteShell(title, body, { active: "" });
}
function privacyPage() {
  return legalShell(
    "Privacy Policy",
    `<h1>Privacy Policy</h1>
<p class="muted">Last updated: 24 November 2026 \xB7 P.R. Digital Enterprises, India</p>

<h2>What we collect</h2>
<p><strong>Licence account:</strong> your email address (for the passwordless login code and your licence) and your licence key status. <strong>Device:</strong> a device id and a public key for pairing \u2014 never your contacts, photos, or other apps\u2019 data. <strong>Usage:</strong> counters only \u2014 AI replies used this month, server runs, cron jobs. <strong>Learned patterns:</strong> templates of what you taught Jarvis (for example \u201Calways reply in Hinglish\u201D) \u2014 never names, phone numbers, or message content. <strong>Documents:</strong> your documents stay on your phone. If you use document extraction, the text is processed to extract the fields you asked for; personal fields (Aadhaar, PAN, account numbers) are stored only if you gave explicit consent, otherwise they are replaced with <code>[REDACTED]</code>.</p>

<h2>What we never collect</h2>
<p>Your Gemini/Groq API keys are encrypted and never shown to anyone (not even the admin \u2014 only \u201Cset / not set\u201D). Your chat content is not stored on the server. We never sell data, never show ads, and never share data with advertisers.</p>

<h2>Your keys (BYOK)</h2>
<p>Chat runs on <em>your</em> Gemini key, stored encrypted in the database. You can replace or remove it at any time in the app (AI Brain). The founder\u2019s keys are used only for server-side Main Executor work and are never a fallback for your chat.</p>

<h2>Cookies</h2>
<p>One session cookie (<code>lic_session</code>, HttpOnly, Secure, 30 days) keeps you logged in to the licence dashboard and admin console. No tracking cookies, no analytics cookies.</p>

<h2>Data wipe (DPDP)</h2>
<p>You can ask for a complete wipe of your data at any time \u2014 email the admin from your registered email. The wipe deletes your tenant, usage, patterns, memories, documents index and licences from the server database and is recorded as a single audit row (so the wipe itself is provable). Data on your phone is deleted by uninstalling the app.</p>

<h2>Grievance Officer</h2>
<p><strong>Not yet appointed.</strong> A Grievance Officer (name, designation, email) will be listed here when appointed; until then, grievances go to the admin by email from your registered address. Note: without a Grievance Officer, the safe-harbour protection of Section 79 of the IT Act 2000 may not apply \u2014 this is a known, deferred item, recorded in the launch checklist.</p>

<h2>Changes</h2>
<p>If this policy changes materially, the new version is published here with a new \u201Clast updated\u201D date. Continued use after a change means you accept it.</p>`
  );
}
function termsPage() {
  return legalShell(
    "Terms of Service",
    `<h1>Terms of Service</h1>
<p class="muted">Last updated: 24 November 2026 \xB7 P.R. Digital Enterprises, India</p>

<h2>The service</h2>
<p>OmniJarvis is an AI assistant app for Android, with a server control plane (licences, sync, Main Executor, push notifications). The Free plan is free forever. Paid plans (Pro, Business) are billed monthly or annually and paid by UPI only \u2014 see <a href="/pricing">Pricing</a>.</p>

<h2>Licence</h2>
<p>One licence per user, bound to one device at a time. You may release the device and bind another. A licence can be revoked for abuse (spam, reselling, attempts to break the service) \u2014 a revoked licence can never generate again. Your licence key is shown once; keep it safe.</p>

<h2>Your keys &amp; your responsibility</h2>
<p>Chat runs on your own Gemini key (BYOK). You are responsible for your key and for what you ask Jarvis to do. Jarvis refuses nothing, but it will not complete actions that need your OTP, login, payment confirmation or biometric \u2014 those are hard gates where you must act yourself.</p>

<h2>Fair use &amp; caps</h2>
<p>Monthly caps are hard-enforced (Free 100 replies, Pro 2,500, Business 7,500). When the cap is reached, Jarvis stops and tells you. Unused replies do not carry over. Server runs, cron jobs, devices and skills are capped per plan as shown on <a href="/pricing">Pricing</a>.</p>

<h2>No warranty</h2>
<p>The service is provided \u201Cas is\u201D, without warranty of any kind. Jarvis may make mistakes \u2014 check important results yourself before acting on them (payments, messages sent on your behalf, documents). We are not liable for actions Jarvis takes on your instructions.</p>

<h2>Payments</h2>
<p>Paid plans are UPI-only: you pay, submit the 12-digit UTR, the admin verifies and approves, and the plan activates. No card details are collected. There is no auto-renewal \u2014 when a plan expires it downgrades to Free unless you pay again.</p>

<h2>Grievance Officer</h2>
<p>Not yet appointed \u2014 see the <a href="/privacy">Privacy Policy</a> for the placeholder and the Section 79 note.</p>

<h2>Changes</h2>
<p>These terms may change; the current version is always published here. Continued use after a change means you accept it.</p>`
  );
}
function refundPage() {
  return legalShell(
    "Refund Policy",
    `<h1>Refund Policy</h1>
<p class="muted">Last updated: 24 November 2026 \xB7 P.R. Digital Enterprises, India</p>

<h2>How refunds work</h2>
<p>Payments are UPI-only, and refunds are manual: the admin sends the refund from the admin UPI app and records it in the ledger (refund UTR, amount, reason). There is no automatic refund and no card chargeback path, because no card is ever charged.</p>

<h2>Full refund</h2>
<p>If a payment was approved by mistake, was duplicated, or the plan was never activated, you get a full refund to the same UPI ID you paid from. A full refund ends the subscription (it is marked expired).</p>

<h2>7-day refund</h2>
<p>Ask within 7 days of an approved payment and the refund is sent manually by UPI after admin approval. After 7 days, refunds are for duplicate, mistaken or never-activated payments (below).</p>

<h2>Partial refund</h2>
<p>If you used part of a plan period and then cancel, a partial refund may be given for the unused part, at the admin\u2019s discretion. A partial refund keeps the subscription active until its current expiry.</p>

<h2>How to ask for a refund</h2>
<p>Email the admin from your registered email with: the plan, the amount, the 12-digit UTR of the original payment, and the reason. Refunds are processed within 7 working days of approval.</p>

<h2>What is not refunded</h2>
<p>Free plan: nothing was paid, nothing to refund. Usage already consumed (AI replies, server runs) is not refunded. A licence revoked for abuse (spam, reselling, breaking the service) is not refunded.</p>

<h2>Duplicate payments</h2>
<p>If you paid twice for the same plan, the second payment is refunded in full automatically once spotted (duplicate UTRs are rejected at submission, so this is rare).</p>`
  );
}

// src/licence-web.ts
var LICENCE_CODE_TTL_MS = 10 * 6e4;
var LICENCE_CODE_MAX_ATTEMPTS = 5;
var LICENCE_SESSION_TTL_MS = 30 * 24 * 60 * 6e4;
var LICENCE_WORKER_URL_DEFAULT = "https://jarvis-licence.rajraj3kk.workers.dev";
var LICENCE_SESSION_COOKIE = "lic_session";
function normalizeEmail(email) {
  return (email ?? "").trim().toLowerCase();
}
function isValidEmail(email) {
  const e = normalizeEmail(email);
  if (!e || e.length > 254) return { ok: false, error: "invalid_email" };
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(e)) return { ok: false, error: "invalid_email" };
  const domain = e.split("@")[1];
  if (DISPOSABLE_EMAIL_DOMAINS.includes(domain)) return { ok: false, error: "disposable_email" };
  return { ok: true };
}
async function newEmailCode() {
  const bytes = new Uint8Array(4);
  crypto.getRandomValues(bytes);
  const n = 1e5 + new DataView(bytes.buffer).getUint32(0) % 9e5;
  const code = String(n);
  return { code, codeHash: await sha256Hex(code) };
}
async function hashEmailCode(code) {
  return sha256Hex(code.trim());
}
async function verifyEmailCode(code, codeHash) {
  if (!/^\d{6}$/.test((code ?? "").trim())) return false;
  return await hashEmailCode(code) === codeHash;
}
async function newSessionToken() {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  const token = btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  return { token, tokenHash: await sha256Hex(token) };
}
async function hashSessionToken(token) {
  return sha256Hex(token);
}
function maskLicenceKey(key) {
  const parts = (key ?? "").split("-");
  if (parts.length !== 5) return "\u2022\u2022\u2022\u2022";
  return `${parts[0]}-${parts[1]}-\u2022\u2022\u2022\u2022-\u2022\u2022\u2022\u2022-${parts[4]}`;
}
function sessionCookie(token, maxAgeSec) {
  return `${LICENCE_SESSION_COOKIE}=${token}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=${maxAgeSec}`;
}
function licenceCodeEmailContent(code, purpose) {
  const subject = `Your OmniJarvis ${purpose === "signup" ? "signup" : "login"} code: ${code}`;
  const text = `Your OmniJarvis verification code is ${code}. It expires in 10 minutes. If you did not ask for this, ignore this email.`;
  const html = `<p>Your OmniJarvis verification code is:</p><p style="font-size:28px;letter-spacing:4px"><strong>${code}</strong></p><p>It expires in 10 minutes. If you did not ask for this, ignore this email.</p>`;
  return { subject, html, text };
}
function clearSessionCookie() {
  return `${LICENCE_SESSION_COOKIE}=; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=0`;
}
function pageShell(title, body) {
  return siteShell(title, body, { active: "licence", narrow: true });
}
function confirmModalHtml() {
  return `<div id="confirmModal" style="display:none;position:fixed;inset:0;background:rgba(0,0,0,.55);z-index:100;align-items:center;justify-content:center;padding:16px">
<div style="background:#fff;color:#111;border-radius:12px;max-width:480px;width:100%;padding:20px;box-shadow:0 8px 32px rgba(0,0,0,.3)">
<h3 id="confirmTitle" style="margin:0 0 8px"></h3>
<p id="confirmBody" style="margin:0 0 12px"></p>
<div style="display:flex;gap:8px;justify-content:flex-end;margin-top:16px">
<button id="confirmCancel" class="secondary" type="button">Cancel</button>
<button id="confirmOk" type="button">Confirm</button>
</div></div></div>`;
}
function askConfirmScript() {
  return `let __confirmResolve=null;
function askConfirm(title,body){return new Promise((resolve)=>{$("confirmTitle").textContent=title;$("confirmBody").textContent=body;$("confirmModal").style.display="flex";__confirmResolve=(ok)=>{$("confirmModal").style.display="none";resolve(!!ok);};});}
$("confirmOk").onclick=()=>{if(__confirmResolve)__confirmResolve(true);};
$("confirmCancel").onclick=()=>{if(__confirmResolve)__confirmResolve(false);};`;
}
function codeFormScript(purpose) {
  return `<script>
const $=id=>document.getElementById(id);
async function post(path,body){const r=await fetch(path,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});return {status:r.status,body:await r.json().catch(()=>({}))};}
function show(msg,ok){const m=$("msg");m.style.display="block";m.className="msg "+(ok?"ok":"err");m.textContent=msg;}
$("send").onclick=async()=>{const email=$("email").value.trim();if(!email)return show("Email likho.",false);
const r=await post("/api/licence-web/${purpose}",{email});
if(r.status===200){show("Code bhej diya \u2014 apna inbox check karo (10 minute me expire hoga).",true);$("codeBox").style.display="block";}
else show("Error: "+(r.body.error||r.status),false);};
$("verify").onclick=async()=>{const email=$("email").value.trim();const code=$("code").value.trim();
const r=await post("/api/licence-web/verify",{email,code,purpose:"${purpose}"});
if(r.status===200){show("Verified! Dashboard khul raha hai\u2026",true);location.href="/licence/dashboard";}
else show("Error: "+(r.body.error||r.status)+" \u2014 "+(r.body.detail||"dobara try karo"),false);};
<\/script>`;
}
function licenceLandingPage() {
  return pageShell(
    "Get your free licence",
    `<h1>Get your free licence</h1>
<p>One licence per user, bound to one device. No payment anywhere. Sign up with your email \u2014 we send a 6-digit code, you verify, and your licence key is issued.</p>
<p class="note">Free plan included: 100 AI replies a month, 1 device, 34 skills installed automatically (Pro: all 71). Need more? See <a href="/pricing">Pricing</a>.</p>
<label>Email<input id="email" type="email" placeholder="you@example.com" autocomplete="email"></label>
<button id="send">Send verification code</button>
<div id="codeBox" style="display:none"><label>6-digit code<input id="code" inputmode="numeric" maxlength="6" placeholder="123456"></label>
<button id="verify">Verify &amp; continue</button></div>
<div id="msg" class="msg"></div>
<p><a href="/licence/login">Already signed up? Log in</a></p>
${codeFormScript("signup")}`
  );
}
function licenceLoginPage() {
  return pageShell(
    "Log in",
    `<h1>Log in</h1>
<p>We send a 6-digit code to your email \u2014 no password to remember.</p>
<label>Email<input id="email" type="email" placeholder="you@example.com" autocomplete="email"></label>
<button id="send">Send login code</button>
<div id="codeBox" style="display:none"><label>6-digit code<input id="code" inputmode="numeric" maxlength="6" placeholder="123456"></label>
<button id="verify">Verify &amp; log in</button></div>
<div id="msg" class="msg"></div>
<p><a href="/licence">New here? Sign up</a></p>
${codeFormScript("login")}`
  );
}
function licenceDashboardPage(email, licence, justIssuedKeyOrIsAdmin) {
  const justIssuedKey = typeof justIssuedKeyOrIsAdmin === "string" ? justIssuedKeyOrIsAdmin : void 0;
  const isAdmin = typeof justIssuedKeyOrIsAdmin === "boolean" ? justIssuedKeyOrIsAdmin : false;
  const licBlock = justIssuedKey ? `<p>Your licence key (shown ONCE \u2014 copy it now, it will be masked afterwards):</p><p class="key"><code>${justIssuedKey}</code></p>` : licence ? `<p>Licence: <code>${licence.key_masked}</code> \u2014 ${licence.status}${licence.device_id ? ` \u2014 bound to device <code>${licence.device_id}</code>` : " \u2014 not bound to a device yet"}</p>` : `<p>No licence yet \u2014 generate one below (one per verified email).</p>`;
  return pageShell(
    "Dashboard",
    `<h1>Your licence</h1>
<p>Signed in as <strong>${esc(email)}</strong></p>
${isAdmin ? `<p><a href="/admin">Admin console</a></p>` : ""}
${licBlock}
<button id="gen">Generate my licence</button>
<button id="rel" class="secondary">Release device</button>
<button id="out" class="secondary">Log out</button>
<div id="keyBox"></div>
<div id="msg" class="msg"></div>
<h2>Plan aur trial</h2>
<div id="planBox"><p class="muted">Plan ki jaankari aa rahi hai\u2026</p></div>
<button id="trial" style="display:none">7-din Pro trial shuru karo \u2014 card nahi chahiye</button>
<p><a href="/pricing">Plans dekho</a> \xB7 <a href="/support">Support ticket</a> \xB7 <a href="/download">App download</a></p>
${confirmModalHtml()}
<h2>How to use it</h2>
<p>Paste the key in the OmniJarvis app when it asks for a licence, then pair your device. The key binds to the first device that verifies it \u2014 releasing frees it for another device.</p>
<script>
const $=id=>document.getElementById(id);
async function post(path,body){const r=await fetch(path,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body||{})});return {status:r.status,body:await r.json().catch(()=>({}))};}
function show(msg,ok){const m=$("msg");m.style.display="block";m.className="msg "+(ok?"ok":"err");m.textContent=msg;}
${askConfirmScript()}
$("gen").onclick=async()=>{const r=await post("/api/licence-web/generate");
if(r.status===200){if(r.body.licence&&r.body.licence.key){$("keyBox").innerHTML="<p>Your licence key (shown ONCE \u2014 copy it now):</p><p class='key'><code>"+r.body.licence.key+"</code></p>";show("Licence issued \u2014 copy the key above now. It will be masked on your next visit.",true);}
else show("You already have a licence \u2014 it is shown above (masked).",true);}
else show("Error: "+(r.body.error||r.status),false);};
$("rel").onclick=async()=>{if(!(await askConfirm("Release device?","Release the bound device? The licence stays yours and can bind again.")))return;const r=await post("/api/licence-web/release");show(r.status===200?"Device released.":("Error: "+(r.body.error||r.status)),r.status===200);if(r.status===200)setTimeout(()=>location.reload(),800);};
$("out").onclick=async()=>{await post("/api/licence-web/logout");location.href="/licence/login";};
async function loadPlan(){const r=await fetch("/api/billing/web/state");const d=await r.json().catch(()=>({}));
if(r.status!==200||!d.ok){$("planBox").innerHTML="<p>Plan ki jaankari abhi nahi mili \u2014 page dobara kholo.</p>";return;}
const st=d.plan;let line="";
if(st.state==="trial")line="7-din Pro trial chalu hai \u2014 "+(st.expires_at||"")+" tak. Khatam hone par Free plan apne aap lagega, paisa nahi katega.";
else if(st.state==="active")line="Paid "+st.plan_tier+" plan chalu hai \u2014 "+(st.expires_at||"")+" tak.";
else if(st.state==="grace")line="Plan khatam ho gaya hai, grace me ho \u2014 "+(st.grace_until||"")+" tak renew kar lo warna Free plan lagega.";
else line="Abhi Free plan par ho (100 AI replies/mahina, 45 skills).";
$("planBox").innerHTML="<p>"+line+"</p><p class='muted'>"+st.payment_detail+"</p>";
if(st.trial_eligible)$("trial").style.display="inline-block";}
$("trial").onclick=async()=>{const r=await post("/api/billing/web/trial");
if(r.status===200&&r.body.ok){show("Trial chalu ho gaya \u2014 7 din Pro muft, card nahi laga.",true);$("trial").style.display="none";loadPlan();}
else if(r.body.error==="trial_already_used")show("Is email par trial pehle ho chuka hai \u2014 ek email, ek trial.",false);
else show("Trial shuru nahi hua: "+(r.body.error||r.status),false);};
loadPlan();
${licence ? "" : `$("gen").click();`}
<\/script>`
  );
}
function licenceAdminPage() {
  return pageShell(
    "Owner \u2014 licences",
    `<h1>Owner \u2014 licences</h1>
<p>Admin token (owner only) \u2014 it is sent as a header, never stored in a cookie.</p>
<label>Admin token<input id="token" type="password" placeholder="LLM admin token"></label>
<button id="load">Load licences</button>
<div id="list"></div>
<div id="msg" class="msg"></div>
${confirmModalHtml()}
<script>
const $=id=>document.getElementById(id);
function show(msg,ok){const m=$("msg");m.style.display="block";m.className="msg "+(ok?"ok":"err");m.textContent=msg;}
${askConfirmScript()}
$("load").onclick=async()=>{const t=$("token").value.trim();if(!t)return show("Token chahiye.",false);
const r=await fetch("/api/licence-web/admin/licences",{headers:{"x-admin-token":t}});
const b=await r.json().catch(()=>({}));if(r.status!==200)return show("Error: "+(b.error||r.status),false);
$("list").innerHTML=b.licences.map(l=>"<p><code>"+l.key+"</code> \u2014 "+l.user_id+" \u2014 "+l.status+" \u2014 device "+(l.device_id||"\u2014")+" <button data-k='"+l.key+"' class='rev'>Revoke</button></p>").join("")||"<p>No licences.</p>";
document.querySelectorAll(".rev").forEach(btn=>btn.onclick=async()=>{if(!(await askConfirm("Revoke licence?","Revoke "+btn.dataset.k+"? The user can never generate again.")))return;
const rr=await fetch("/api/licence-web/admin/revoke",{method:"POST",headers:{"Content-Type":"application/json","x-admin-token":t},body:JSON.stringify({key:btn.dataset.k})});
show(rr.status===200?"Revoked.":"Error: "+rr.status,rr.status===200);if(rr.status===200)$("load").click();});};
<\/script>`
  );
}

// src/admin.ts
var OWNER_ADMIN_EMAIL = "flipify.com@gmail.com";
function isAdminEmail(email) {
  return (email ?? "").trim().toLowerCase() === OWNER_ADMIN_EMAIL;
}
async function ensureOwnerAdmin(db, email) {
  if (!isAdminEmail(email)) return;
  await db.prepare("UPDATE licence_web_users SET is_admin = ? WHERE email = ?").bind(1, email.trim().toLowerCase()).run();
}
async function isAdminUser(db, email) {
  const row = await db.prepare("SELECT is_admin FROM licence_web_users WHERE email = ?").bind(email.trim().toLowerCase()).first();
  if (row?.is_admin === 1) return true;
  return isAdminEmail(email);
}
async function adminOverview(db, version) {
  const [deviceCount, deviceRows, jobCount, jobRows, tenantRow, licenceCount, licenceRows, fcmCount, tickRow] = await Promise.all([
    db.prepare("SELECT COUNT(*) AS n FROM devices").bind().first(),
    db.prepare("SELECT device_id, tenant_id, last_seen, enabled FROM devices ORDER BY last_seen DESC LIMIT 10").all(),
    db.prepare("SELECT COUNT(*) AS n FROM main_jobs").bind().first(),
    db.prepare("SELECT id, status, ask, created_at FROM main_jobs ORDER BY created_at DESC LIMIT 10").all(),
    db.prepare("SELECT id, plan_tier FROM tenants WHERE owner_email = ? LIMIT 1").bind(OWNER_ADMIN_EMAIL).first(),
    db.prepare("SELECT COUNT(*) AS n FROM licences").bind().first(),
    db.prepare("SELECT key, user_id, device_id, status FROM licences ORDER BY created_at DESC LIMIT 10").all(),
    db.prepare("SELECT COUNT(*) AS n FROM fcm_tokens").bind().first(),
    db.prepare("SELECT created_at FROM traces WHERE kind = ? ORDER BY created_at DESC LIMIT 1").bind("cron_trigger").first()
  ]);
  const period = currentPeriod(Date.now());
  const usage = tenantRow ? await getMonthUsage(db, tenantRow.id, period) : { replies: 0, e2b_runs: 0, llm_calls: 0, input_tokens: 0, output_tokens: 0, cost_usd_micro: 0 };
  const repliesCap = tenantRow ? (PLAN_LIMITS[tenantRow.plan_tier] ?? PLAN_LIMITS.free).replies : 0;
  const warnings = tenantRow ? capWarnings({ replies: usage.replies, e2b_runs: usage.e2b_runs, cron_jobs: 0, devices: deviceCount?.n ?? 0 }, tenantRow.plan_tier) : [];
  return {
    version,
    devices: { count: deviceCount?.n ?? 0, recent: deviceRows.results ?? [] },
    jobs: { count: jobCount?.n ?? 0, recent: jobRows.results ?? [] },
    usage: { tenant_id: tenantRow?.id ?? null, period, replies: usage.replies, replies_cap: repliesCap, warnings },
    licences: {
      count: licenceCount?.n ?? 0,
      recent: (licenceRows.results ?? []).map((l) => ({
        key_masked: maskLicenceKey(l.key),
        user_id: l.user_id,
        status: l.status,
        device_id: l.device_id
      }))
    },
    fcm: { tokens: fcmCount?.n ?? 0 },
    health: { last_cron_tick_at: tickRow?.created_at ?? null }
  };
}
function adminShell(title, body, narrow = false) {
  return siteShell(title, body, { active: "admin", narrow, showAdmin: true });
}
function adminDashboardPage(email) {
  return adminShell(
    "Admin console",
    `<h1>OmniJarvis Admin</h1>
<p>Signed in as <strong>${esc(email)}</strong> (owner) \u2014 <a href="/licence/dashboard">licence dashboard</a></p>
<div id="msg" class="msg"></div>
<style>
.tabbar{display:flex;gap:6px;overflow-x:auto;padding:6px 0}
.tabbar .tabbtn{flex:0 0 auto;margin:0 2px;padding:8px 12px;border-radius:999px}
.tabbar .tabbtn.active{background:#111;color:#fff}
.tabpane{display:none}
.tabpane.active{display:block}
</style>
<div class="tabbar" role="tablist">
<button class="tabbtn active" data-tab="overview" role="tab" style="width:auto">Overview</button>
<button class="tabbtn" data-tab="profile" role="tab" style="width:auto">Profile</button>
<button class="tabbtn" data-tab="training" role="tab" style="width:auto">Training</button>
<button class="tabbtn" data-tab="skills" role="tab" style="width:auto">Skills</button>
<button class="tabbtn" data-tab="releases" role="tab" style="width:auto">Releases</button>
<button class="tabbtn" data-tab="billing" role="tab" style="width:auto">Billing</button>
<button class="tabbtn" data-tab="jobs" role="tab" style="width:auto">Jobs</button>
<button class="tabbtn" data-tab="keys" role="tab" style="width:auto">Keys</button>
<button class="tabbtn" data-tab="system" role="tab" style="width:auto">System</button>
<button class="tabbtn" data-tab="users" role="tab" style="width:auto">Users</button>
<button class="tabbtn" data-tab="support" role="tab" style="width:auto">Support</button>
</div>
<div id="toast" style="display:none;position:fixed;left:50%;bottom:18px;transform:translateX(-50%);z-index:110;max-width:92vw;padding:10px 16px;border-radius:8px;font-size:14px;box-shadow:0 4px 16px rgba(0,0,0,.3)"></div>
<div id="confirmModal" style="display:none;position:fixed;inset:0;background:rgba(0,0,0,.55);z-index:100;align-items:center;justify-content:center;padding:16px">
<div style="background:#fff;color:#111;border-radius:12px;max-width:480px;width:100%;padding:20px;box-shadow:0 8px 32px rgba(0,0,0,.3)">
<h3 id="confirmTitle" style="margin:0 0 8px"></h3>
<p id="confirmBody" style="margin:0 0 12px"></p>
<input id="confirmReason" style="display:none;width:100%;box-sizing:border-box" placeholder="Reason (required)">
<div style="display:flex;gap:8px;justify-content:flex-end;margin-top:16px">
<button id="confirmCancel" class="secondary" type="button">Cancel</button>
<button id="confirmOk" type="button">Confirm</button>
</div></div></div>
<section class="tabpane active" id="tab-overview">
<h2 id="sec-applink">App deep link</h2>
<p style="font-size:14px">Jarvis app ke Browser tab se ye console khulta hai \u2014 is page ka link: <code id="deepLinkUrl"></code> <button id="copyLinkBtn">Copy link</button>. Kisi section ka direct link: <a href="#sec-keys">Keys</a> \xB7 <a href="#sec-jobs">Jobs</a> \xB7 <a href="#sec-releases">Releases</a> \xB7 <a href="#sec-catalog">Skills catalog</a> \xB7 <a href="#sec-payments">Payments</a> \xB7 <a href="#sec-diagnostics">Diagnostics</a>. App me one-tap \u201CAdmin console\u201D entry aur wapas-app link agle app release (free slot milne par) me aayenge \u2014 app me abhi koi deep-link scheme nahi hai.</p>
<h2 id="sec-dashboard">Dashboard</h2><div id="overview"><div class="skel tall"></div><div class="skel"></div><div class="skel"></div></div>
</section>
<section class="tabpane" id="tab-profile">
<h2 id="sec-profile">Profile</h2>
<p style="font-size:14px">Owner account \u2014 email, licence, tenant, paired devices aur session.</p>
<div id="profile"><div class="skel tall"></div></div>
<p><button id="signOutBtn" class="secondary" style="width:auto">Sign out</button></p>
</section>
<section class="tabpane" id="tab-keys">
<h2 id="sec-keys">Keys</h2><div id="keys"><div class="skel tall"></div></div>
<p style="font-size:14px">Owner tenant Gemini + Groq keys (BYOK) yahin se set hoti hain (live-validated, encrypted). Admin GitHub token yahan se set NAHI ho sakta \u2014 Worker secrets Cloudflare API se bahar se set hote hain; neeche status + step dekho.</p>
</section>
<section class="tabpane" id="tab-training">
<h2 id="sec-training">Training console</h2>
<p style="font-size:14px">Jarvis ko train karo \u2014 ek instruction per line (max 50). Admin instructions jeet-ti hain (source=admin).</p>
<textarea id="trainText" rows="4" placeholder="Hamesha Hinglish me jawab do&#10;Har subah 8 baje Purnea ka mausam batao"></textarea>
<button id="trainBtn">Train Jarvis</button><span id="trainOut"></span>
<h2 id="sec-patterns">Training \u2014 learned patterns</h2>
<p style="font-size:14px">Phone se sync hue patterns (source=phone) tabhi phone par wapas jayenge jab yahan approve ho jayein \u2014 bina approve ke kuch bhi wapas nahi jata. Admin patterns pehle se approved hote hain.</p>
<label>Source filter <select id="patSourceFilter"><option value="">All sources</option><option value="phone">phone</option><option value="admin">admin</option><option value="user">user</option></select></label>
<div id="trainPatterns"><div class="skel"></div></div>
<h3>Edit pattern</h3>
<p style="font-size:14px">Pattern edit karne ke liye list me Edit dabao \u2014 poora template yahin dikhega. Save karte hi naya template hash ban jata hai; jo pattern pehle se hai usi text par save karoge to 409 aayega.</p>
<input type="hidden" id="patEditId">
<label>Template<textarea id="patTemplate" rows="3" placeholder="Pattern text"></textarea></label>
<label><input id="patApproved" type="checkbox"> Approved (recall me use hoga)</label>
<button id="patSaveBtn">Save pattern</button><button id="patCancelBtn" style="display:none">Cancel edit</button><span id="patOut"></span>
<h2 id="sec-docs">Training \u2014 trained docs</h2>
<p style="font-size:14px">Phone ke Trained tab se sync hue docs aur /admin train console se bane docs \u2014 sirf title/metadata dikhta hai, content kabhi nahi. Delete sirf HUB wali copy hatata hai \u2014 phone par saved copy rehti hai. Re-sync doc ko phir se embed karta hai (searchable banane ke liye).</p>
<div id="trainDocs"><div class="skel"></div></div>
<h2 id="sec-runs">Training \u2014 runs</h2><div id="trainRuns"><div class="skel"></div></div>
</section>
<section class="tabpane" id="tab-skills">
<h2 id="sec-skills-queue">Skills \u2014 review queue</h2><div id="skillsQueue"><div class="skel"></div></div>
<h2 id="sec-catalog">Skills \u2014 catalog</h2><div id="skillsCatalog"><div class="skel"></div></div>
<h3>Add / edit catalog skill</h3>
<p style="font-size:14px">Catalog skill yahin se banta hai \u2014 code PR nahi chahiye. Name slug hona chahiye (lowercase, hyphen); id <code>cat-&lt;name&gt;</code> banega aur kabhi nahi badlega. Manifest v1 JSON ya Anthropic SKILL.md ho sakta hai (gate + args zaroori hain). Disable karne se skill phone catalog se gayab ho jata hai \u2014 purane installs rehte hain.</p>
<input type="hidden" id="catEditId">
<label>Name (slug)<input id="catName" placeholder="my-skill"></label>
<label>Description<input id="catDesc" placeholder="What this skill does"></label>
<label>Category<input id="catCategory" placeholder="productivity"></label>
<label>Tier<select id="catTier"><option value="free">free</option><option value="pro" selected>pro</option><option value="business">business</option></select></label>
<label>Manifest (JSON ya SKILL.md)<textarea id="catManifest" rows="6" placeholder='{"name":"my-skill","description":"\u2026","version":"1.0.0","trigger":"\u2026","steps":[{"action":"follow-skill-instructions"}],"gate":"confirm","args":{"type":"object","properties":{}}}'></textarea></label>
<button id="catSaveBtn">Add skill</button><button id="catCancelBtn" style="display:none">Cancel edit</button><span id="catOut"></span>
</section>
<section class="tabpane" id="tab-releases">
<h2 id="sec-releases">Releases</h2><div id="releases"><div class="skel"></div></div>
<h3>Publish a release</h3>
<p style="font-size:14px">Naya app version yahin se publish hota hai \u2014 /download aur home-page chip isi registry se padhte hain, code edit nahi chahiye. Add karne ke baad \u201CSet current\u201D dabao \u2014 tabhi /download par naya version dikhega. Current release ek hi hoti hai; purani rows history me rehti hain.</p>
<label>Version<input id="relVersion" placeholder="1.32.0"></label>
<label>Version name<input id="relVersionName" placeholder="1.32.0-PRO"></label>
<label>Version code<input id="relVersionCode" type="number" placeholder="75"></label>
<label>Size (bytes)<input id="relSizeBytes" type="number" placeholder="17090648"></label>
<label>Size label<input id="relSizeLabel" placeholder="16.30 MiB"></label>
<label>SHA-256<input id="relSha" placeholder="2b94\u2026 (64 lowercase hex chars)"></label>
<label>Drive file ID<input id="relDriveId" placeholder="1csNzPDCHrdd1WlIE-KrEAG-k3NalyLvy"></label>
<label>What changed (ek bullet per line)<textarea id="relChangelog" rows="5" placeholder="Skills update \u2014 \u2026&#10;Browser camera \u2014 \u2026"></textarea></label>
<button id="relSaveBtn">Add release</button><span id="relOut"></span>
</section>
<section class="tabpane" id="tab-billing">
<h2 id="sec-payments">Payments \u2014 pending UPI</h2><div id="payments"><div class="skel"></div></div>
<h2 id="sec-gates">Launch gates</h2><div id="gates"><div class="skel"></div></div>
<h2 id="sec-billing">Billing settings</h2><div id="billingSettings"><div class="skel tall"></div></div>
<h2 id="sec-telemetry">Telemetry</h2><div id="telemetry"><div class="skel"></div><div class="skel"></div></div>
</section>
<section class="tabpane" id="tab-jobs">
<h2 id="sec-jobs">Jobs \u2014 Main Executor</h2>
<p style="font-size:14px">Main Executor jobs \u2014 pause, resume, retry, cancel ya ek step chalao. Cancelled job kabhi merge nahi hota; paused job ko cron tick skip karta hai. Detail dekhne ke liye job id par click karo.</p>
<div id="jobs"><div class="skel"></div><div class="skel"></div></div>
<div id="jobDetail"></div>
<h3>Run a job</h3>
<p style="font-size:14px">Naya Main job chalao \u2014 owner tenant par. Pehle 3 steps abhi chalenge, baaki cron tick aage badhayega.</p>
<label>Ask<input id="jobAsk" placeholder="Fix the login crash on Android 15"></label>
<label>Repo (owner/name)<input id="jobRepo" placeholder="raj3kk/jarvis-agent-app"></label>
<button id="jobRunBtn">Run job</button><span id="jobRunOut"></span>
<h3>Send test push</h3>
<p style="font-size:14px">Owner ke paired phone par real test push bhejta hai \u2014 phone par notification dikhni chahiye, tabhi FCM live proof poora hoga.</p>
<button id="fcmTestBtn">Send test push to my phone</button><span id="fcmTestOut"></span>
</section>
<section class="tabpane" id="tab-system">
<h2 id="sec-diagnostics">Diagnostics</h2><div id="diagnostics"><div class="skel tall"></div></div>
<h2 id="sec-traces">Traces</h2>
<p style="font-size:14px">Hub traces \u2014 newest first. Kind filter khali chhodo to sab dikhenge.</p>
<label>Kind filter (optional)<input id="traceKind" placeholder="main_step_failed"></label>
<button id="traceLoadBtn">Load traces</button>
<div id="traces"><div class="skel"></div></div>
<h2 id="sec-audit">Admin audit log</h2><div id="auditLog"><div class="skel"></div></div>
<h2 id="sec-backups">Backups</h2><div id="backups"><div class="skel"></div></div>
<button id="backupNowBtn">Run backup now (owner tenant)</button><span id="backupOut"></span>
<h2 id="sec-deploys">Hub deploys</h2><div id="deploys"><div class="skel"></div></div>
</section>
<section class="tabpane" id="tab-users">
<h2 id="sec-licences">Users / licences</h2><div id="licences"><div class="skel"></div><div class="skel"></div></div>
<h2 id="sec-accounts">Accounts (signup / plan)</h2><div id="accounts"><div class="skel"></div></div>
</section>
<section class="tabpane" id="tab-support">
<h2 id="sec-support">Support tickets</h2><p style="font-size:14px">User ke ticket \u2014 jawab likh kar Resolve karo. Ticket me secret aaya ho to jawab me use kabhi dohrao mat.</p><div id="supportList"><div class="skel"></div></div>
</section>
<script>
const $=id=>document.getElementById(id);
function show(msg,ok){const m=$("msg");m.style.display="block";m.className="msg "+(ok?"ok":"err");m.textContent=msg;toast(msg,ok);}
function toast(msg,ok){const t=$("toast");t.style.display="block";t.style.background=ok?"#137333":"#b3261e";t.style.color="#fff";t.textContent=msg;clearTimeout(window.__toastTimer);window.__toastTimer=setTimeout(()=>{t.style.display="none";},4000);}
// Hub v43: in-page confirm modal \u2014 the Jarvis WebView silently denies
// JS dialogs, so every guarded admin action uses this instead.
// Resolves true (confirmed) / false (cancelled); with {reason:true} it
// resolves the reason string (may be "") or false when cancelled.
let __confirmResolve=null;
function askConfirm(title,body,opts={}){
return new Promise((resolve)=>{
$("confirmTitle").textContent=title;
$("confirmBody").textContent=body;
const ri=$("confirmReason");
ri.style.display=opts.reason?"block":"none";
ri.value="";
$("confirmOk").textContent=opts.confirmLabel||"Confirm";
$("confirmModal").style.display="flex";
__confirmResolve=(ok)=>{
$("confirmModal").style.display="none";
if(!ok){resolve(false);return;}
if(opts.reason){resolve(ri.value.trim());return;}
resolve(true);
};
});
}
$("confirmOk").onclick=()=>{if(__confirmResolve)__confirmResolve(true);};
$("confirmCancel").onclick=()=>{if(__confirmResolve)__confirmResolve(false);};
async function get(path){const r=await fetch(path);return {status:r.status,body:await r.json().catch(()=>({}))};}
async function post(path,body){const r=await fetch(path,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});return {status:r.status,body:await r.json().catch(()=>({}))};}
function esc(s){return String(s??"").replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;");}
// Hub v43: overview is cached \u2014 Train / Run-job / Backup-now wait on
// ensureOverview() instead of failing with "Tenant id load nahi hua"
// when the Overview tab has not loaded yet.
let __overviewPromise=null;
function ensureOverview(){
if(!__overviewPromise){__overviewPromise=loadOverview();}
return __overviewPromise;
}
async function loadOverview(){
const o=await get("/api/admin/overview");
if(o.status!==200){$("overview").textContent="Overview load nahi hua: "+(o.body.error||o.status);return null;}
const d=o.body;
window.__tenantId=d.usage.tenant_id;
$("overview").innerHTML="<table><tr><th>Hub version</th><td>"+esc(d.version)+"</td></tr><tr><th>Devices paired</th><td>"+d.devices.count+"</td></tr><tr><th>Main jobs</th><td>"+d.jobs.count+"</td></tr><tr><th>AI replies ("+esc(d.usage.period)+")</th><td>"+d.usage.replies+" / "+d.usage.replies_cap+(d.usage.warnings.length?" \u2014 WARNING: "+esc(d.usage.warnings.join(", ")):"")+"</td></tr><tr><th>Licences</th><td>"+d.licences.count+"</td></tr><tr><th>FCM tokens</th><td>"+d.fcm.tokens+"</td></tr><tr><th>Last cron tick</th><td>"+(d.health.last_cron_tick_at?new Date(d.health.last_cron_tick_at).toISOString():"never")+"</td></tr></table>";
$("licences").innerHTML=d.licences.recent.length?("<table><tr><th>Licence</th><th>User</th><th>Status</th><th>Device</th></tr>"+d.licences.recent.map(l=>"<tr><td><code>"+esc(l.key_masked)+"</code></td><td>"+esc(l.user_id)+"</td><td>"+esc(l.status)+"</td><td>"+esc(l.device_id||"\u2014")+"</td></tr>").join("")+"</table>"):"<p>No licences yet.</p>";
return d;
}
async function loadProfile(){
const p=await get("/api/admin/profile");
if(p.status!==200){$("profile").textContent="Profile load nahi hua: "+(p.body.error||p.status);return;}
const d=p.body;
$("profile").innerHTML="<table><tr><th>Email</th><td>"+esc(d.email)+"</td></tr><tr><th>Admin</th><td>"+(d.is_admin?"yes \u2014 owner":"no")+"</td></tr><tr><th>Tenant</th><td>"+(d.tenant?esc(d.tenant.id)+" ("+esc(d.tenant.plan_tier)+")":"\u2014")+"</td></tr><tr><th>Licence</th><td>"+(d.licence?esc(d.licence.key_masked)+" \u2014 "+esc(d.licence.status):"\u2014")+"</td></tr><tr><th>Devices paired</th><td>"+d.devices.count+"</td></tr><tr><th>Session expires</th><td>"+esc(fmtDate(d.session.expires_at))+"</td></tr></table>"
+(d.devices.recent&&d.devices.recent.length?("<h3>Recent devices</h3><table><tr><th>Device</th><th>Last seen</th><th>Enabled</th></tr>"+d.devices.recent.map(x=>"<tr><td><code>"+esc(x.device_id)+"</code></td><td>"+esc(fmtDate(x.last_seen))+"</td><td>"+(x.enabled?"yes":"no")+"</td></tr>").join("")+"</table>"):"");
}
$("signOutBtn").onclick=async()=>{await post("/api/licence-web/logout",{});location.href="/licence/login";};
async function loadKeys(){
const k=await get("/api/admin/keys");
if(k.status!==200){$("keys").textContent="Keys status load nahi hua: "+(k.body.error||k.status);return;}
const d=k.body;
$("keys").innerHTML="<table><tr><th>Tenant Gemini key (BYOK)</th><td>"+(d.has_gemini_key?"set":"not set")+"</td></tr><tr><th>Tenant Groq key (BYOK)</th><td>"+(d.has_groq_key?"set":"not set")+"</td></tr><tr><th>Founder Gemini key (Worker secret)</th><td>"+(d.founder_gemini_key_set?"set":"not set")+"</td></tr><tr><th>Founder Groq key (Worker secret)</th><td>"+(d.founder_groq_key_set?"set":"not set")+"</td></tr><tr><th>Admin GitHub token (Worker secret)</th><td>"+(d.github_admin_token_set?"set":"not set \u2014 set it with the Cloudflare API (wrangler secret put GITHUB_ADMIN_TOKEN) \u2014 Main Executor ka live PR flow iske bina propose-only rehta hai")+"</td></tr></table>"
+"<label>Owner tenant Gemini key (BYOK) (set/replace \u2014 live-validated)<input id='gemKey' type='password' placeholder='AIza\u2026' autocomplete='off'></label><button id='gemBtn'>Set Gemini key</button><span id='gemOut'></span>"
+"<label>Owner tenant Groq key (BYOK) (set/replace \u2014 live-validated)<input id='groqKey' type='password' placeholder='gsk\u2026' autocomplete='off'></label><button id='groqBtn'>Set Groq key</button><span id='groqOut'></span>";
$("gemBtn").onclick=async()=>{const v=$("gemKey").value.trim();if(!v)return show("Key likho.",false);
const r=await post("/api/admin/keys/gemini",{gemini_key:v});
if(r.status===200){show("Gemini key set \u2014 live-validated + encrypted.",true);$("gemKey").value="";}
else show("Error: "+(r.body.error||r.status),false);};
$("groqBtn").onclick=async()=>{const v=$("groqKey").value.trim();if(!v)return show("Key likho.",false);
const r=await post("/api/admin/keys/groq",{groq_key:v});
if(r.status===200){show("Groq key set \u2014 live-validated + encrypted.",true);$("groqKey").value="";}
else show("Error: "+(r.body.error||r.status),false);};
}
function fmtDate(v){if(v===null||v===undefined)return "\u2014";const d=new Date(v);return isNaN(d.getTime())?String(v):d.toLocaleString();}
function escAttr(s){return esc(s).replace(/"/g,"&quot;");}
async function loadPayments(){
const p=await get("/api/billing/admin/pending");
if(p.status!==200){$("payments").textContent="Payments load nahi hua: "+(p.body.error||p.status);return;}
const rows=p.body.pending||[];
$("payments").innerHTML=rows.length?("<table><tr><th>UTR</th><th>Amount</th><th>Owner</th><th>Created</th><th></th></tr>"+rows.map(r=>"<tr><td><code>"+esc(r.utr||"\u2014")+"</code></td><td>\u20B9"+((r.amount_paise||0)/100).toFixed(2)+"</td><td>"+esc(r.owner_email||r.tenant_id||"\u2014")+"</td><td>"+esc(fmtDate(r.created_at))+"</td><td><button data-act='approve' data-id='"+escAttr(r.payment_id)+"'>Approve</button> <button data-act='reject' data-id='"+escAttr(r.payment_id)+"'>Reject</button></td></tr>").join("")+"</table>"):"<p>No pending payments.</p>";
$("payments").querySelectorAll("button[data-act]").forEach(b=>{b.onclick=async()=>{
const id=b.getAttribute("data-id");const act=b.getAttribute("data-act");
if(act==="approve"){
if(!(await askConfirm("Approve payment?","Approve payment "+id+"? Subscription ACTIVE ho jayegi.")))return;
const r=await post("/api/billing/admin/approve",{payment_id:id});
if(r.status===200){show("Payment approved \u2014 subscription ACTIVE.",true);loadPayments();}
else show("Error: "+(r.body.error||r.status),false);
}else{
const reason=await askConfirm("Reject payment?","Reject payment "+id+"? Reason zaroori hai.",{reason:true});
if(reason===false)return;
if(!reason)return show("Reason likho \u2014 bina reason reject nahi hoga.",false);
const r=await post("/api/billing/admin/reject",{payment_id:id,reason:reason.trim()});
if(r.status===200){show("Payment rejected.",true);loadPayments();}
else show("Error: "+(r.body.error||r.status),false);
}
};});
}
async function loadSkillsQueue(){
const q=await get("/api/admin/skills/pending");
if(q.status!==200){$("skillsQueue").textContent="Skills queue load nahi hua: "+(q.body.error||q.status);return;}
const rows=q.body.pending||[];
$("skillsQueue").innerHTML=rows.length?("<table><tr><th>Skill</th><th>Submitted by</th><th>User approved</th><th>Created</th><th></th></tr>"+rows.map(r=>"<tr><td><strong>"+esc(r.name||r.skill_id)+"</strong><br><span style='font-size:13px'>"+esc((r.description||"").slice(0,120))+"</span></td><td>"+esc(r.submitted_by||"\u2014")+"</td><td>"+(r.user_approved?"yes":"no")+"</td><td>"+esc(fmtDate(r.created_at))+"</td><td><button data-act='approve' data-id='"+escAttr(r.skill_id)+"'>Approve</button> <button data-act='reject' data-id='"+escAttr(r.skill_id)+"'>Reject</button></td></tr>").join("")+"</table>"):"<p>No skills waiting for review.</p>";
$("skillsQueue").querySelectorAll("button[data-act]").forEach(b=>{b.onclick=async()=>{
const id=b.getAttribute("data-id");const act=b.getAttribute("data-act");
if(act==="approve"){
if(!(await askConfirm("Approve skill?","Approve skill "+id+"? Clean Render scan zaroori hai \u2014 scan me findings hui to approve block hoga.")))return;
const r=await post("/api/skills/review",{skill_id:id,decision:"approved"});
if(r.status===200){show("Skill approved.",true);loadSkillsQueue();}
else if(r.status===409&&r.body.error==="scan_findings")show("Scan findings: "+((r.body.findings||[]).length)+" \u2014 approve blocked, skill quarantined hi rahegi.",false);
else if(r.status===503)show("Scan unavailable \u2014 Render scan nahi chala, baad me try karo.",false);
else show("Error: "+(r.body.error||r.status),false);
}else{
const reason=await askConfirm("Reject skill?","Reject skill "+id+"? Reason zaroori hai.",{reason:true});
if(reason===false)return;
if(!reason)return show("Reason likho \u2014 bina reason reject nahi hoga.",false);
const r=await post("/api/skills/review",{skill_id:id,decision:"rejected",reason:reason.trim()});
if(r.status===200){show("Skill rejected.",true);loadSkillsQueue();}
else show("Error: "+(r.body.error||r.status),false);
}
};});
}
async function loadCatalog(){
const l=await get("/api/admin/skills/list");
if(l.status!==200){$("skillsCatalog").textContent="Catalog load nahi hua: "+(l.body.error||l.status);return;}
const rows=l.body.skills||[];
$("skillsCatalog").innerHTML=rows.length?("<table><tr><th>Skill</th><th>Category</th><th>Tier</th><th>Source</th><th>Enabled</th><th>Installs</th><th></th></tr>"+rows.map(r=>"<tr><td><strong>"+esc(r.name)+"</strong><br><span style='font-size:13px'>"+esc((r.description||"").slice(0,120))+"</span></td><td>"+esc(r.category)+"</td><td>"+esc(r.tier)+"</td><td>"+esc(r.source)+"</td><td>"+(r.enabled?"yes":"no")+"</td><td>"+(r.installs||0)+"</td><td><button data-act='edit' data-id='"+escAttr(r.id)+"'>Edit</button> <button data-act='"+(r.enabled?"disable":"enable")+"' data-id='"+escAttr(r.id)+"'>"+(r.enabled?"Disable":"Enable")+"</button></td></tr>").join("")+"</table>"):"<p>No catalog skills yet.</p>";
$("skillsCatalog").querySelectorAll("button[data-act]").forEach(b=>{b.onclick=async()=>{
const id=b.getAttribute("data-id");const act=b.getAttribute("data-act");
if(act==="edit"){
const g=await get("/api/admin/skills/catalog/"+encodeURIComponent(id));
if(g.status!==200)return show("Skill load nahi hua: "+(g.body.error||g.status),false);
const s=g.body.skill;
$("catEditId").value=s.id;$("catName").value=s.name;$("catDesc").value=s.description;$("catCategory").value=s.category;$("catTier").value=s.tier;
$("catManifest").value=JSON.stringify(g.body.manifest,null,2);
$("catSaveBtn").textContent="Save changes";$("catCancelBtn").style.display="";$("catOut").textContent="";
return;
}
const on=act==="enable";
if(!(await askConfirm((on?"Enable skill?":"Disable skill?"),(on?"Enable":"Disable")+" skill "+id+(on?"? Phone catalog me phir dikhega.":"? Phone catalog se gayab ho jayega aur naye installs ruk jayenge."))))return;
const r=await post("/api/admin/skills/catalog/"+encodeURIComponent(id)+"/"+act,{});
if(r.status===200){show("Skill "+(on?"enabled.":"disabled."),true);loadCatalog();}
else show("Error: "+(r.body.error||r.status),false);
};});
}
function resetCatForm(){$("catEditId").value="";$("catName").value="";$("catDesc").value="";$("catCategory").value="";$("catManifest").value="";$("catSaveBtn").textContent="Add skill";$("catCancelBtn").style.display="none";}
async function loadReleases(){
const l=await get("/api/admin/releases/list");
if(l.status!==200){$("releases").textContent="Releases load nahi hua: "+(l.body.error||l.status);return;}
const rows=l.body.releases||[];
$("releases").innerHTML=rows.length?("<table><tr><th>Version</th><th>Code</th><th>Size</th><th>SHA-256</th><th>Current</th><th>Created</th><th></th></tr>"+rows.map(r=>"<tr><td><strong>"+esc(r.version)+"</strong><br><span style='font-size:13px'>"+esc(r.version_name||"")+"</span></td><td>"+r.version_code+"</td><td>"+esc(r.size_label||"")+"</td><td><code>"+esc((r.sha256||"").slice(0,12))+"\u2026</code></td><td>"+(r.is_current?"yes":"no")+"</td><td>"+esc(fmtDate(r.created_at))+"</td><td>"+(r.is_current?"":"<button data-act='set-current' data-id='"+escAttr(r.id)+"'>Set current</button>")+"</td></tr>").join("")+"</table>"):"<p>No releases yet.</p>";
$("releases").querySelectorAll("button[data-act='set-current']").forEach(b=>{b.onclick=async()=>{
const id=b.getAttribute("data-id");
if(!(await askConfirm("Set current release?","Set "+id+" as the current release? /download par yahi version dikhega.")))return;
const r=await post("/api/admin/releases/"+encodeURIComponent(id)+"/set-current",{});
if(r.status===200){show("Current release: "+r.body.release.version+".",true);loadReleases();}
else show("Error: "+(r.body.error||r.status),false);
};});
}
async function loadTrainPatterns(){
const srcEl=$("patSourceFilter");const src=srcEl?srcEl.value:"";
const p=await get("/api/admin/training/patterns"+(src?"?source="+encodeURIComponent(src):""));
if(p.status!==200){$("trainPatterns").textContent="Patterns load nahi hua: "+(p.body.error||p.status);return;}
const rows=p.body.patterns||[];
$("trainPatterns").innerHTML=rows.length?("<table><tr><th>Pattern</th><th>Source</th><th>Uses</th><th>Last seen</th><th>Approved</th><th></th></tr>"+rows.map(r=>"<tr><td>"+esc(r.template_preview)+"</td><td>"+esc(r.source)+"</td><td>"+r.use_count+"</td><td>"+esc(fmtDate(r.last_seen))+"</td><td>"+(r.approved?"yes":"no")+"</td><td>"+(r.source==="phone"?"<button data-act='"+(r.approved?"unapprove":"approve")+"' data-id='"+escAttr(r.id)+"'>"+(r.approved?"Unapprove":"Approve")+"</button> ":"")+"<button data-act='edit' data-id='"+escAttr(r.id)+"'>Edit</button> <button data-act='delete' data-id='"+escAttr(r.id)+"'>Delete</button></td></tr>").join("")+"</table>"):"<p>No learned patterns yet.</p>";
$("trainPatterns").querySelectorAll("button[data-act]").forEach(b=>{b.onclick=async()=>{
const id=b.getAttribute("data-id");const act=b.getAttribute("data-act");
if(act==="approve"||act==="unapprove"){
const on=act==="approve";
if(!(await askConfirm((on?"Approve pattern?":"Unapprove pattern?"),(on?"Approve":"Unapprove")+" pattern "+id+(on?"? Ye phone par wapas jayega (approved patterns pull me).":"? Ye phone ke approved pull se hat jayega."))))return;
const r=await post("/api/admin/training/patterns/"+encodeURIComponent(id),{approved:on});
if(r.status===200){show("Pattern "+(on?"approved \u2014 ab phone par wapas jayega.":"unapproved."),true);loadTrainPatterns();}
else show("Error: "+(r.body.error||r.status),false);
return;
}
if(act==="edit"){
const g=await get("/api/admin/training/patterns/"+encodeURIComponent(id));
if(g.status!==200)return show("Pattern load nahi hua: "+(g.body.error||g.status),false);
const s=g.body.pattern;
$("patEditId").value=s.id;$("patTemplate").value=s.template;$("patApproved").checked=!!s.approved;
$("patSaveBtn").textContent="Save pattern";$("patCancelBtn").style.display="";$("patOut").textContent="";
return;
}
if(!(await askConfirm("Delete pattern?","Delete pattern "+id+"? Ye wapas nahi aayega.")))return;
const r=await post("/api/admin/training/patterns/"+encodeURIComponent(id)+"/delete",{});
if(r.status===200){show("Pattern deleted.",true);loadTrainPatterns();}
else show("Error: "+(r.body.error||r.status),false);
};});
}
async function loadTrainDocs(){
const d=await get("/api/admin/training/memories");
if(d.status!==200){$("trainDocs").textContent="Trained docs load nahi hua: "+(d.body.error||d.status);return;}
const rows=d.body.memories||[];
$("trainDocs").innerHTML=rows.length?("<table><tr><th>Title</th><th>Source</th><th>Kind</th><th>Chars</th><th>Date</th><th>Searchable</th><th></th></tr>"+rows.map(r=>"<tr><td><strong>"+esc(r.title)+"</strong></td><td>"+esc(r.source)+"</td><td>"+esc(r.kind)+"</td><td>"+r.chars+"</td><td>"+esc(fmtDate(r.created_at))+"</td><td>"+(r.searchable?"yes":"no")+"</td><td><button data-act='resync' data-id='"+r.id+"'>Re-sync</button> <button data-act='delete' data-id='"+r.id+"'>Delete</button></td></tr>").join("")+"</table>"):"<p>No trained docs on the hub yet.</p>";
$("trainDocs").querySelectorAll("button[data-act]").forEach(b=>{b.onclick=async()=>{
const id=b.getAttribute("data-id");const act=b.getAttribute("data-act");
if(act==="resync"){
if(!(await askConfirm("Re-sync doc?","Re-sync doc "+id+"? Iska content phir se embed hoga (searchable banane ke liye).")))return;
const r=await post("/api/admin/training/memories/"+id+"/resync",{});
if(r.status===200){show("Doc re-synced \u2014 searchable again.",true);loadTrainDocs();}
else if(r.status===402)show("Re-sync nahi hua \u2014 AI key chahiye (BYOK). Owner tenant key /admin Keys section me set karo.",false);
else show("Error: "+(r.body.error||r.status),false);
return;
}
if(!(await askConfirm("Delete doc?","Delete doc "+id+" from the hub? Phone par saved copy rehti hai \u2014 sirf hub wali copy jayegi.")))return;
const r=await post("/api/admin/training/memories/"+id+"/delete",{});
if(r.status===200){show("Doc deleted from the hub.",true);loadTrainDocs();}
else show("Error: "+(r.body.error||r.status),false);
};});
}
async function loadTrainRuns(){
const r=await get("/api/admin/training/runs");
if(r.status!==200){$("trainRuns").textContent="Training runs load nahi hua: "+(r.body.error||r.status);return;}
const rows=r.body.runs||[];
$("trainRuns").innerHTML=rows.length?("<table><tr><th>Date</th><th>Kind</th><th>Memories added</th><th>Patterns added</th></tr>"+rows.map(x=>"<tr><td>"+esc(fmtDate(x.created_at))+"</td><td>"+esc(x.kind||"admin_train")+"</td><td>"+x.memories_added+"</td><td>"+x.patterns_added+"</td></tr>").join("")+"</table>"):"<p>No training runs yet.</p>";
}
async function loadGates(){
const g=await get("/api/billing/admin/launch-gates");
if(g.status!==200){$("gates").textContent="Launch gates load nahi hua: "+(g.body.error||g.status);return;}
const rows=g.body.gates||[];
$("gates").innerHTML=rows.length?("<table><tr><th>Gate</th><th>Status</th><th>Note</th></tr>"+rows.map(r=>"<tr><td><code>"+esc(r.gate)+"</code></td><td>"+esc(r.status)+"</td><td>"+esc(r.note||"")+"</td></tr>").join("")+"</table>"):"<p>No gates.</p>";
}
async function loadBackups(){
const b=await get("/api/billing/admin/backups");
if(b.status!==200){$("backups").textContent="Backups load nahi hua: "+(b.body.error||b.status);return;}
const rows=b.body.backups||[];
$("backups").innerHTML=rows.length?("<table><tr><th>Backup</th><th>Tenant</th><th>Kind</th><th>Size</th><th>Created</th><th></th></tr>"+rows.map(r=>"<tr><td><code>"+esc(r.id)+"</code></td><td>"+esc(r.tenant_id||"\u2014")+"</td><td>"+esc(r.kind||"\u2014")+"</td><td>"+(r.size_bytes||0)+" B</td><td>"+esc(fmtDate(r.created_at))+"</td><td><button data-act='restore-test' data-id='"+escAttr(r.id)+"'>Restore test</button></td></tr>").join("")+"</table>"):"<p>No backups yet.</p>";
$("backups").querySelectorAll("button[data-act='restore-test']").forEach(btn=>{btn.onclick=async()=>{
const id=btn.getAttribute("data-id");
if(!(await askConfirm("Restore test?","Restore test (dry-run) for backup "+id+"?")))return;
const r=await post("/api/billing/admin/backup/restore-test",{backup_id:id});
$("backupOut").textContent=r.status===200?(" Restore test OK: "+r.body.tables+" tables, "+r.body.size_bytes+" B."):(" Error: "+(r.body.error||r.status));
};});
}
async function loadBillingSettings(){
const s=await get("/api/billing/admin/settings");
if(s.status!==200){$("billingSettings").textContent="Billing settings load nahi hua: "+(s.body.error||s.status);return;}
const d=s.body.settings||{};
$("billingSettings").innerHTML="<label>UPI VPA<input id='bsVpa' value='"+escAttr(d.upi_vpa||"")+"' placeholder='admin@okhdfc'></label>"
+"<label>Grievance officer name<input id='bsGName' value='"+escAttr(d.grievance_officer_name||"")+"'></label>"
+"<label>Grievance officer designation<input id='bsGDesig' value='"+escAttr(d.grievance_officer_designation||"")+"'></label>"
+"<label>Grievance officer email<input id='bsGEmail' type='email' value='"+escAttr(d.grievance_officer_email||"")+"'></label>"
+"<label><input id='bsCard' type='checkbox' "+(d.e2b_card_on_file==="1"?"checked":"")+"> E2B card on file</label>"
+"<label><input id='bsHobby' type='checkbox' "+(d.e2b_hobby_exhausted==="1"?"checked":"")+"> E2B hobby exhausted</label>"
+"<button id='bsSave'>Save billing settings</button><span id='bsOut'></span>";
$("bsSave").onclick=async()=>{
const body={};
const vpa=$("bsVpa").value.trim();if(vpa)body.upi_vpa=vpa;
const gn=$("bsGName").value.trim();if(gn)body.grievance_officer_name=gn;
const gd=$("bsGDesig").value.trim();if(gd)body.grievance_officer_designation=gd;
const ge=$("bsGEmail").value.trim();if(ge)body.grievance_officer_email=ge;
body.e2b_card_on_file=$("bsCard").checked?"1":"0";
body.e2b_hobby_exhausted=$("bsHobby").checked?"1":"0";
if(!(await askConfirm("Save billing settings?","Billing settings save karein?")))return;
const r=await post("/api/billing/admin/settings",body);
$("bsOut").textContent=r.status===200?" Saved.":" Error: "+(r.body.error||r.status);
};
}
async function loadTelemetry(){
const t=await get("/api/billing/admin/telemetry");
if(t.status!==200){$("telemetry").textContent="Telemetry load nahi hua: "+(t.body.error||t.status);return;}
const rows=t.body.tenants||[];
$("telemetry").innerHTML=rows.length?("<table><tr><th>Tenant</th><th>Owner</th><th>Plan</th><th>Replies</th><th>LLM calls</th><th>Cost</th></tr>"+rows.map(r=>"<tr><td><code>"+esc(r.tenant_id)+"</code></td><td>"+esc(r.owner_email||"\u2014")+"</td><td>"+esc(r.plan_tier||"\u2014")+"</td><td>"+(r.usage?r.usage.replies:0)+"</td><td>"+(r.usage?r.usage.llm_calls:0)+"</td><td>$"+(((r.usage?r.usage.cost_usd_micro:0)||0)/1000000).toFixed(4)+"</td></tr>").join("")+"</table>"):"<p>No tenants.</p>";
}
const JOB_STEPPABLE=["received","planned","editing","validating","blocked_token"];
const JOB_CANCELLABLE=["received","planned","editing","validating","blocked_token","parked","partial","paused"];
const JOB_PAUSABLE=["received","planned","editing","validating","blocked_token"];
async function loadJobs(){
const l=await get("/api/admin/jobs/list");
if(l.status!==200){$("jobs").textContent="Jobs load nahi hua: "+(l.body.error||l.status);return;}
const rows=l.body.jobs||[];
$("jobs").innerHTML=rows.length?("<table><tr><th>Job</th><th>Status</th><th>Ask</th><th>Repo</th><th>Updated</th><th></th></tr>"+rows.map(j=>{
let acts="<button data-act='detail' data-id='"+escAttr(j.id)+"'>Detail</button>";
if(JOB_CANCELLABLE.includes(j.status))acts+=" <button data-act='cancel' data-id='"+escAttr(j.id)+"'>Cancel</button>";
if(JOB_PAUSABLE.includes(j.status))acts+=" <button data-act='pause' data-id='"+escAttr(j.id)+"'>Pause</button>";
if(j.status==="paused")acts+=" <button data-act='resume' data-id='"+escAttr(j.id)+"'>Resume</button>";
if(j.status==="failed")acts+=" <button data-act='retry' data-id='"+escAttr(j.id)+"'>Retry</button>";
if(JOB_STEPPABLE.includes(j.status)||j.status==="partial")acts+=" <button data-act='step' data-id='"+escAttr(j.id)+"' data-partial='"+(j.status==="partial"?"1":"")+"'>Step</button>";
return "<tr><td><code>"+esc(j.id)+"</code></td><td>"+esc(j.status)+"</td><td>"+esc(j.ask||"")+"</td><td>"+esc(j.repo||"")+"</td><td>"+esc(fmtDate(j.updated_at))+"</td><td>"+acts+"</td></tr>";}).join("")+"</table>"):"<p>No Main jobs yet.</p>";
$("jobs").querySelectorAll("button[data-act]").forEach(b=>{b.onclick=async()=>{
const id=b.getAttribute("data-id");const act=b.getAttribute("data-act");
if(act==="detail"){loadJobDetail(id);return;}
if(act==="step"){
const resume=b.getAttribute("data-partial")==="1";
if(!(await askConfirm("Run one step?","Job "+id+" ka ek step chalana hai?"+(resume?" (partial job \u2014 resume:true ke saath chalega.)":""))))return;
const r=await post("/api/admin/jobs/"+encodeURIComponent(id)+"/step",{resume});
if(r.status===200){show("Step chala \u2014 status: "+r.body.status+".",true);loadJobs();loadJobDetail(id);}
else show("Error: "+(r.body.error||r.status)+(r.body.detail?" \u2014 "+r.body.detail:""),false);
return;
}
const verb={cancel:"Cancel",pause:"Pause",resume:"Resume",retry:"Retry"}[act];
if(!(await askConfirm(verb+" job?",verb+" job "+id+"?"+(act==="cancel"?" Cancelled job kabhi merge nahi hota.":""))))return;
const r=await post("/api/admin/jobs/"+encodeURIComponent(id)+"/"+act,{});
if(r.status===200){show("Job "+act+" ho gaya \u2014 status: "+r.body.job.status+".",true);loadJobs();loadJobDetail(id);}
else show("Error: "+(r.body.error||r.status)+(r.body.detail?" \u2014 "+r.body.detail:""),false);
};});
}
async function loadJobDetail(id){
const g=await get("/api/admin/jobs/"+encodeURIComponent(id));
if(g.status!==200){$("jobDetail").innerHTML="<p>Job load nahi hua: "+esc(g.body.error||g.status)+"</p>";return;}
const j=g.body.job;
const plan=j.plan&&j.plan.steps?("<p><strong>Plan steps:</strong> "+j.plan.steps.map(s=>esc(s.id+" \u2014 "+s.title)).join(" | ")+"</p>"):"";
const tr=(j.transcript||[]).slice(-10).map(e=>"<tr><td>"+esc(fmtDate(e.at))+"</td><td>"+esc(e.phase)+"</td><td>"+esc((e.note||"").slice(0,200))+"</td></tr>").join("");
$("jobDetail").innerHTML="<h3>Job "+esc(j.id)+"</h3><table><tr><th>Status</th><td>"+esc(j.status)+"</td></tr><tr><th>Ask</th><td>"+esc(j.ask||"")+"</td></tr><tr><th>Repo</th><td>"+esc(j.repo||"")+"</td></tr><tr><th>Branch</th><td>"+esc(j.branch||"\u2014")+"</td></tr><tr><th>PR</th><td>"+(j.pr_url?"<a href='"+escAttr(j.pr_url)+"'>"+esc(j.pr_url)+"</a>":"\u2014")+"</td></tr><tr><th>Error</th><td>"+esc(j.error||"\u2014")+"</td></tr><tr><th>Steps / retries</th><td>"+j.steps_used+" / "+j.retries_used+"</td></tr></table>"+plan+(tr?"<table><tr><th>Time</th><th>Phase</th><th>Note</th></tr>"+tr+"</table>":"<p>No transcript yet.</p>");
}
async function loadDiagnostics(){
const d=await get("/api/admin/diagnostics");
if(d.status!==200){$("diagnostics").textContent="Diagnostics load nahi hua: "+(d.body.error||d.status);return;}
const g=d.body.diagnostics;
const byStatus=Object.entries(g.jobs.by_status).map(([s,n])=>esc(s)+": "+n).join(", ")||"\u2014";
const failed=g.jobs.failed.map(j=>"<tr><td><code>"+esc(j.id)+"</code></td><td>"+esc(j.ask||"")+"</td><td>"+esc(j.error||"\u2014")+"</td></tr>").join("");
const sends=g.fcm.recent_sends.map(s=>"<tr><td>"+esc(s.kind)+"</td><td>"+esc(s.status)+"</td><td>"+esc(fmtDate(s.created_at))+"</td></tr>").join("");
const fails=g.failures.step_failures.map(f=>"<tr><td>"+esc(fmtDate(f.created_at))+"</td><td><code>"+esc(f.job_id||"\u2014")+"</code></td><td>"+esc(f.error||"\u2014")+"</td></tr>").join("");
$("diagnostics").innerHTML="<table>"
+"<tr><th>Hub version</th><td>"+esc(g.version)+"</td></tr>"
+"<tr><th>Last cron tick</th><td>"+(g.cron.last_tick_at?fmtDate(g.cron.last_tick_at)+" ("+esc(g.cron.last_tick_source||"")+", cadence "+(g.cron.cadence_s??"\u2014")+"s, "+g.cron.ticks_last_hour+" ticks last hour)":"never")+"</td></tr>"
+"<tr><th>Main jobs</th><td>"+g.jobs.total+" ("+byStatus+")</td></tr>"
+"<tr><th>Scheduled jobs</th><td>"+g.scheduled_jobs.total+" total, "+g.scheduled_jobs.enabled+" enabled, "+g.scheduled_jobs.due+" due</td></tr>"
+"<tr><th>FCM tokens</th><td>"+g.fcm.tokens+"</td></tr>"
+"<tr><th>Observability</th><td>Langfuse: "+(g.observability.langfuse.configured?"configured":"not configured")+", Sentry: "+(g.observability.sentry.configured?"configured":"not configured")+", Upstash: "+(g.observability.upstash.configured?"configured":"not configured")+"</td></tr>"
+"</table>"
+(failed?"<h3>Recent failed jobs</h3><table><tr><th>Job</th><th>Ask</th><th>Error</th></tr>"+failed+"</table>":"")
+(sends?"<h3>Recent FCM sends</h3><table><tr><th>Kind</th><th>Status</th><th>When</th></tr>"+sends+"</table>":"")
+(fails?"<h3>Recent step failures</h3><table><tr><th>When</th><th>Job</th><th>Error</th></tr>"+fails+"</table>":"");
}
async function loadTraces(){
const kind=$("traceKind").value.trim();
const t=await get("/api/admin/traces?limit=50"+(kind?"&kind="+encodeURIComponent(kind):""));
if(t.status!==200){$("traces").textContent="Traces load nahi hua: "+(t.body.error||t.status);return;}
const rows=t.body.traces||[];
$("traces").innerHTML=rows.length?("<table><tr><th>When</th><th>Tenant</th><th>Kind</th><th>Detail</th></tr>"+rows.map(r=>"<tr><td>"+esc(fmtDate(r.created_at))+"</td><td>"+esc(r.tenant_id)+"</td><td>"+esc(r.kind)+"</td><td>"+esc(r.detail)+"</td></tr>").join("")+"</table>"):"<p>No traces yet.</p>";
}
async function loadAudit(){
const a=await get("/api/admin/audit");
if(a.status!==200){$("auditLog").textContent="Audit log load nahi hua: "+(a.body.error||a.status);return;}
const rows=a.body.audit||[];
$("auditLog").innerHTML=rows.length?("<table><tr><th>When</th><th>Actor</th><th>Action</th><th>Target</th><th>Detail</th></tr>"+rows.map(r=>"<tr><td>"+esc(fmtDate(r.created_at))+"</td><td>"+esc(r.actor)+"</td><td><code>"+esc(r.action)+"</code></td><td>"+esc(r.target||"\u2014")+"</td><td>"+esc(r.detail?JSON.stringify(r.detail):"\u2014")+"</td></tr>").join("")+"</table>"):"<p>No admin actions yet.</p>";
}
$("patSourceFilter").onchange=()=>{loadTrainPatterns();};
$("catSaveBtn").onclick=async()=>{
const editId=$("catEditId").value.trim();
const name=$("catName").value.trim();const desc=$("catDesc").value.trim();const cat=$("catCategory").value.trim();const tier=$("catTier").value;
const raw=$("catManifest").value.trim();
if(!name||!desc||!cat||!raw)return show("Name, description, category aur manifest \u2014 sab likho.",false);
let manifest;try{manifest=JSON.parse(raw);}catch(e){manifest=raw;}
if(!(await askConfirm("Save catalog skill?",editId?("Save changes to "+editId+"?"):("Add catalog skill cat-"+name+"?"))))return;
const r=editId
?await post("/api/admin/skills/catalog/"+encodeURIComponent(editId),{name,description:desc,category:cat,tier,manifest})
:await post("/api/admin/skills/catalog",{name,description:desc,category:cat,tier,manifest});
if(r.status===200){show(editId?("Skill updated \u2014 version "+(r.body.version||"?")+(r.body.version_bumped?" (auto-bumped \u2014 installed users will see Update available).":".")):"Skill added.",true);resetCatForm();loadCatalog();}
else show("Error: "+(r.body.error||r.status)+(r.body.detail?" \u2014 "+r.body.detail:""),false);
};
$("catCancelBtn").onclick=()=>{resetCatForm();};
$("relSaveBtn").onclick=async()=>{
const version=$("relVersion").value.trim();const versionName=$("relVersionName").value.trim();
const versionCode=Number($("relVersionCode").value);const sizeBytes=Number($("relSizeBytes").value);
const sizeLabel=$("relSizeLabel").value.trim();const sha=$("relSha").value.trim();const driveId=$("relDriveId").value.trim();
const changelog=$("relChangelog").value.split("
").map(s=>s.trim()).filter(Boolean);
if(!version||!versionName||!versionCode||!sizeBytes||!sizeLabel||!sha||!driveId||!changelog.length)return show("Version, version name, code, size, SHA-256, Drive file ID aur changelog \u2014 sab likho.",false);
if(!(await askConfirm("Add release?","Add release "+version+"? Ye current NAHI banega \u2014 add ke baad 'Set current' dabana hoga.")))return;
const r=await post("/api/admin/releases",{version,version_name:versionName,version_code:versionCode,size_bytes:sizeBytes,size_label:sizeLabel,sha256:sha,drive_file_id:driveId,changelog});
if(r.status===200){show("Release "+version+" added \u2014 ab 'Set current' dabao to publish hoga.",true);
$("relVersion").value="";$("relVersionName").value="";$("relVersionCode").value="";$("relSizeBytes").value="";$("relSizeLabel").value="";$("relSha").value="";$("relDriveId").value="";$("relChangelog").value="";loadReleases();}
else show("Error: "+(r.body.error||r.status)+(r.body.detail?" \u2014 "+r.body.detail:""),false);
};
$("backupNowBtn").onclick=async()=>{
const ov=await ensureOverview();
if(!ov||!ov.usage.tenant_id)return show("Tenant id load nahi hua \u2014 page reload karo.",false);
if(!(await askConfirm("Run backup now?","Owner tenant ka backup abhi chalana hai?")))return;
const r=await post("/api/billing/admin/backup",{tenant_id:ov.usage.tenant_id});
$("backupOut").textContent=r.status===200?(" Backup OK: "+r.body.backup_id+" ("+r.body.size_bytes+" B)."):(" Error: "+(r.body.error||r.status));
if(r.status===200)loadBackups();
};
$("trainBtn").onclick=async()=>{const lines=$("trainText").value.split("\\n").map(s=>s.trim()).filter(Boolean);
if(!lines.length)return show("Ek instruction likho.",false);
const ov=await ensureOverview();
if(!ov||!ov.usage.tenant_id)return show("Tenant id load nahi hua \u2014 page reload karo.",false);
const r=await post("/api/admin/train",{tenant_id:ov.usage.tenant_id,instructions:lines.map(t=>({text:t}))});
$("trainOut").textContent=r.status===200?(" Trained: "+r.body.patterns_added+" patterns, "+r.body.memories_added+" memories."):(" Error: "+(r.body.error||r.status));
if(r.status===200){loadTrainPatterns();loadTrainDocs();loadTrainRuns();}
};
$("patSaveBtn").onclick=async()=>{
const id=$("patEditId").value.trim();
if(!id)return show("Pehle list me Edit dabao.",false);
const template=$("patTemplate").value.trim();
if(!template)return show("Template likho.",false);
if(!(await askConfirm("Save pattern?","Save pattern "+id+"?")))return;
const r=await post("/api/admin/training/patterns/"+encodeURIComponent(id),{template,approved:$("patApproved").checked});
if(r.status===200){show("Pattern saved.",true);$("patEditId").value="";$("patTemplate").value="";$("patApproved").checked=false;$("patCancelBtn").style.display="none";loadTrainPatterns();}
else if(r.status===409)show("Ye pattern pehle se hai \u2014 duplicate template save nahi hoga.",false);
else show("Error: "+(r.body.error||r.status),false);
};
$("patCancelBtn").onclick=()=>{$("patEditId").value="";$("patTemplate").value="";$("patApproved").checked=false;$("patCancelBtn").style.display="none";};
$("jobRunBtn").onclick=async()=>{
const ov=await ensureOverview();
if(!ov||!ov.usage.tenant_id)return show("Tenant id load nahi hua \u2014 page reload karo.",false);
const ask=$("jobAsk").value.trim();const repo=$("jobRepo").value.trim();
if(!ask||!repo)return show("Ask aur repo dono likho.",false);
if(!(await askConfirm("Run Main job?","Run Main job on "+repo+"? Pehle 3 steps abhi chalenge.")))return;
const r=await post("/api/main/run",{tenant_id:ov.usage.tenant_id,ask,repo});
if(r.status===200){show("Job "+r.body.job_id+" \u2014 status: "+r.body.status+".",true);$("jobAsk").value="";$("jobRepo").value="";loadJobs();}
else show("Error: "+(r.body.error||r.status)+(r.body.detail?" \u2014 "+r.body.detail:""),false);
};
$("fcmTestBtn").onclick=async()=>{
if(!(await askConfirm("Send test push?","Owner ke phone par test push bhejna hai?")))return;
const r=await post("/api/admin/fcm/test",{});
if(r.status===200&&r.body.ok){show("Push bhej diya ("+r.body.message_id+") \u2014 phone par notification check karo.",true);}
else if(r.body.error==="not_configured")show("FCM configure nahi hai (service account secret) \u2014 deploy script se set karna hoga.",false);
else if(r.body.error==="no_token")show("Phone ne abhi tak FCM token register nahi kiya \u2014 Jarvis kholo aur dobara try karo.",false);
else if(r.body.error==="no_device")show("Owner tenant ka koi paired device nahi \u2014 phone pair karo pehle.",false);
else show("Error: "+(r.body.error||r.status),false);
};
async function loadDeploys(){
const d=await get("/api/admin/deploys?limit=50");
if(d.status!==200){$("deploys").textContent="Deploys load nahi hua: "+(d.body.error||d.status);return;}
const rows=d.body.deploys||[];
$("deploys").innerHTML=rows.length?("<table><tr><th>Hub version</th><th>Git SHA</th><th>Deployed</th><th>Bundle</th><th>Status</th></tr>"+rows.map(r=>"<tr><td>"+esc(r.hub_version)+"</td><td><code>"+esc(String(r.git_sha||"").slice(0,8))+"</code></td><td>"+esc(fmtDate(r.deployed_at))+"</td><td>"+esc(r.bundle_bytes?((r.bundle_bytes/1024).toFixed(0)+" KB"):"\u2014")+"</td><td>"+esc(r.status)+"</td></tr>").join("")+"</table>"):"<p>No deploys recorded yet \u2014 the deploy script records each deploy from v44 on.</p>";
}
$("traceLoadBtn").onclick=()=>{loadTraces();};
// Hub v43: tabs \u2014 lazy per-tab loading. Only the active tab loads on
async function loadAccounts(){
const r=await get("/api/admin/users");
if(r.status!==200){$("accounts").textContent="Accounts load nahi hua: "+(r.body.error||r.status);return;}
const rows=r.body.users||[];
$("accounts").innerHTML=rows.length?("<table><tr><th>Email</th><th>Verified</th><th>Plan</th><th>Licence</th><th>Signup</th></tr>"+rows.map(u=>"<tr><td>"+esc(u.email)+"</td><td>"+(u.email_verified?"haan":"nahi")+"</td><td>"+esc(u.plan_tier||"\u2014")+"</td><td><code>"+esc(u.licence_masked||"\u2014")+"</code></td><td>"+esc(u.created_at||"")+"</td></tr>").join("")+"</table>"):"<p>No accounts yet.</p>";
}
async function loadSupport(){
const r=await get("/api/admin/support");
if(r.status!==200){$("supportList").textContent="Support load nahi hua: "+(r.body.error||r.status);return;}
const rows=r.body.tickets||[];
if(!rows.length){$("supportList").innerHTML="<p>Koi ticket nahi hai.</p>";return;}
$("supportList").innerHTML=rows.map(t=>"<div class='card' style='margin:10px 0'><p><strong>"+esc(t.category)+"</strong> \xB7 "+esc(t.status)+" \xB7 "+esc(t.email)+"</p><p>"+esc(t.message)+"</p>"+(t.admin_note?"<p class='muted'>Jawab: "+esc(t.admin_note)+"</p>":"")+"<input id='note-"+esc(t.id)+"' placeholder='Jawab likho' style='width:100%'><button data-sup='"+esc(t.id)+"' data-st='resolved'>Resolve + jawab</button> <button data-sup='"+esc(t.id)+"' data-st='open' class='secondary'>Dobara kholo</button></div>").join("");
document.querySelectorAll("[data-sup]").forEach(b=>{b.onclick=async()=>{const note=($("note-"+b.dataset.sup)||{}).value||"";const rr=await post("/api/admin/support/decide",{ticket_id:b.dataset.sup,status:b.dataset.st,admin_note:note});if(rr.status===200){show("Ticket update ho gaya.",true);loadSupport();}else show("Ticket update fail: "+(rr.body.error||rr.status),false);};});
}
// page load (Overview first); every other tab loads on first activation.
// The old page fired 16 fetches at once; now it fires 1-2.
const TABS=["overview","profile","training","skills","releases","billing","jobs","keys","system","users","support"];
const TAB_LOADERS={
overview:()=>{ensureOverview();},
profile:loadProfile,
training:()=>{loadTrainPatterns();loadTrainDocs();loadTrainRuns();},
skills:()=>{loadSkillsQueue();loadCatalog();},
releases:loadReleases,
billing:()=>{loadPayments();loadGates();loadBillingSettings();loadTelemetry();},
jobs:loadJobs,
keys:loadKeys,
system:()=>{loadDiagnostics();loadTraces();loadAudit();loadBackups();loadDeploys();},
users:()=>{ensureOverview();loadAccounts();},
support:loadSupport,
};
const loadedTabs=new Set();
function showTab(name){
for(const t of TABS){
const btn=document.querySelector('.tabbtn[data-tab="'+t+'"]');
const pane=$("tab-"+t);
if(btn)btn.classList.toggle("active",t===name);
if(pane)pane.classList.toggle("active",t===name);
}
if(!loadedTabs.has(name)){loadedTabs.add(name);const fn=TAB_LOADERS[name];if(fn)fn();}
try{history.replaceState(null,"","#tab-"+name);}catch(e){}
}
document.querySelectorAll(".tabbtn").forEach(b=>{b.onclick=()=>{showTab(b.getAttribute("data-tab"));};});
// Slice 6 (hub v28): app deep link \u2014 every section has an id; open
// /admin#<section> or /admin?section=<section> to land on it. The app
// opens this URL in its Browser tab (DWebView); there is no custom app
// scheme yet, so no "back to app" link exists.
// Hub v43: the deep link first activates the tab that holds the section,
// then scrolls to it. A #tab-<name> hash selects the tab directly.
const SEC_TO_TAB={"sec-applink":"overview","sec-dashboard":"overview","sec-profile":"profile","sec-training":"training","sec-patterns":"training","sec-docs":"training","sec-runs":"training","sec-skills-queue":"skills","sec-catalog":"skills","sec-releases":"releases","sec-payments":"billing","sec-gates":"billing","sec-billing":"billing","sec-telemetry":"billing","sec-jobs":"jobs","sec-keys":"keys","sec-diagnostics":"system","sec-traces":"system","sec-audit":"system","sec-backups":"system","sec-deploys":"system","sec-licences":"users","sec-accounts":"users","sec-support":"support"};
function scrollToSection(){
const fromHash=(location.hash||"").replace(/^#/,"");
const fromQuery=new URLSearchParams(location.search).get("section")||"";
const id=fromHash||fromQuery;
if(!id)return;
if(id.startsWith("tab-")&&TABS.includes(id.slice(4))){showTab(id.slice(4));return;}
const tab=SEC_TO_TAB[id];
if(tab)showTab(tab);
const el=document.getElementById(id);
if(el)el.scrollIntoView();
}
scrollToSection();
window.addEventListener("hashchange",scrollToSection);
$("deepLinkUrl").textContent=location.origin+"/admin";
$("copyLinkBtn").onclick=async()=>{try{await navigator.clipboard.writeText(location.origin+"/admin");show("Link copied.",true);}catch(e){show("Copy nahi hua \u2014 link upar se copy karo.",false);}};
// Default tab: if no deep link selected one, load Overview.
if(!loadedTabs.size){showTab("overview");}
<\/script>`
  );
}

// src/idempotency.ts
var IDEMPOTENCY_TTL_MS = 24 * 60 * 6e4;
async function getIdempotencyRecord(db, tenantId, key, nowMs = Date.now()) {
  const row = await db.prepare("SELECT key, gmail_message_id, created_at FROM idempotency_keys WHERE tenant_id = ? AND key = ?").bind(tenantId, key).first();
  if (!row) return null;
  if (row.created_at + IDEMPOTENCY_TTL_MS <= nowMs) return null;
  return row;
}
async function storeIdempotencyRecord(db, tenantId, key, gmailMessageId, nowMs = Date.now()) {
  await db.prepare("INSERT INTO idempotency_keys (tenant_id, key, gmail_message_id, created_at) VALUES (?, ?, ?, ?)").bind(tenantId, key, gmailMessageId, nowMs).run();
}

// src/email.ts
var RESEND_API_URL = "https://api.resend.com/emails";
var DEFAULT_FROM = "OmniJarvis <noreply@example.com>";
var DEFAULT_VERIFY_URL_BASE = "https://omnijarvis-hub.rajraj3kk.workers.dev";
var DEFAULT_DAILY_CAP = 100;
function isEmailConfigured(env) {
  return Boolean(env.RESEND_API_KEY);
}
function dailyCap(env) {
  const n = Number(env.RESEND_DAILY_CAP ?? "");
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : DEFAULT_DAILY_CAP;
}
async function sendEmail(env, opts) {
  if (!env.RESEND_API_KEY) return { ok: false, error: "not_configured" };
  let res;
  try {
    res = await fetch(RESEND_API_URL, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${env.RESEND_API_KEY}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        from: env.RESEND_FROM ?? DEFAULT_FROM,
        to: opts.to,
        subject: opts.subject,
        html: opts.html,
        text: opts.text
      })
    });
  } catch {
    return { ok: false, error: "fetch_failed" };
  }
  if (res.status === 429) return { ok: false, error: "rate_limited", status: 429 };
  if (!res.ok) {
    let detail = "";
    try {
      detail = (await res.text()).slice(0, 200);
    } catch {
      detail = "";
    }
    return { ok: false, error: "resend_error", status: res.status, detail };
  }
  let id = "";
  try {
    id = (await res.json()).id ?? "";
  } catch {
    id = "";
  }
  return { ok: true, id };
}
async function recordEmailSend(db, opts) {
  const id = newBillingId("eml");
  await db.prepare(
    "INSERT INTO email_sends (id, tenant_id, kind, to_email, status, resend_id, error, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)"
  ).bind(id, opts.tenantId, opts.kind, opts.to, opts.status, opts.resendId ?? null, opts.error ?? null, opts.nowMs ?? Date.now()).run();
  return id;
}
async function countSentToday(db, tenantId, nowMs = Date.now()) {
  const dayStart = nowMs - nowMs % 864e5;
  const row = await db.prepare("SELECT COUNT(*) AS n FROM email_sends WHERE tenant_id = ? AND status = ? AND created_at >= ?").bind(tenantId, "sent", dayStart).first();
  return row?.n ?? 0;
}
async function sendEmailWithRecord(env, db, opts) {
  if (!isEmailConfigured(env)) {
    let id2 = null;
    try {
      id2 = await recordEmailSend(db, { tenantId: opts.tenantId, kind: opts.kind, to: opts.to, status: "not_configured", error: "resend_not_configured" });
    } catch {
      id2 = null;
    }
    return { ok: false, error: "not_configured", email_send_id: id2 };
  }
  let sentToday = 0;
  try {
    sentToday = await countSentToday(db, opts.tenantId);
  } catch {
    sentToday = 0;
  }
  if (sentToday >= dailyCap(env)) {
    let id2 = null;
    try {
      id2 = await recordEmailSend(db, { tenantId: opts.tenantId, kind: opts.kind, to: opts.to, status: "capped", error: "local_daily_cap" });
    } catch {
      id2 = null;
    }
    return { ok: false, error: "rate_limited", detail: "local_daily_cap", email_send_id: id2 };
  }
  const res = await sendEmail(env, opts);
  let id = null;
  try {
    id = await recordEmailSend(db, {
      tenantId: opts.tenantId,
      kind: opts.kind,
      to: opts.to,
      status: res.ok ? "sent" : "failed",
      resendId: res.ok ? res.id : null,
      error: res.ok ? null : `${res.error}${res.status ? `:${res.status}` : ""}${res.detail ? ` ${res.detail}` : ""}`.slice(0, 200)
    });
  } catch {
    id = null;
  }
  return { ...res, email_send_id: id };
}
function verificationEmailContent(verifyUrl) {
  return {
    subject: "Verify your OmniJarvis email",
    html: `<p>Welcome to OmniJarvis. Please verify your email to activate your account:</p><p><a href="${verifyUrl}">Verify my email</a></p><p>This link expires in 24 hours. If you did not sign up, ignore this email.</p>`,
    text: `Welcome to OmniJarvis. Verify your email to activate your account:
${verifyUrl}
This link expires in 24 hours. If you did not sign up, ignore this email.`
  };
}
async function sendVerificationEmail(env, db, opts) {
  const base = (env.RESEND_VERIFY_URL_BASE ?? DEFAULT_VERIFY_URL_BASE).replace(/\/+$/, "");
  const verifyUrl = `${base}/api/billing/verify-email/confirm?tenant_id=${encodeURIComponent(opts.tenant.id)}&token=${encodeURIComponent(opts.token)}`;
  const content = verificationEmailContent(verifyUrl);
  return sendEmailWithRecord(env, db, {
    tenantId: opts.tenant.id,
    kind: "email_verification",
    to: opts.email,
    ...content
  });
}
function renewalReminderContent(sub, window) {
  const amountInr = (sub.amount_paise / 100).toFixed(2);
  const subject = window === "1d" ? `Your OmniJarvis ${sub.plan_tier} plan renews tomorrow` : `Your OmniJarvis ${sub.plan_tier} plan renews in 7 days`;
  const bodyText = `Your OmniJarvis ${sub.plan_tier} plan (${sub.billing_period}) expires on ${sub.expires_at ?? "unknown"}. Amount: \u20B9${amountInr}. To renew, pay via UPI and submit your 12-digit UTR in the app. If it lapses, your plan drops to Free.`;
  return {
    subject,
    html: `<p>${bodyText}</p>`,
    text: bodyText
  };
}
async function sendRenewalReminderEmail(env, db, opts) {
  try {
    const content = renewalReminderContent(opts.subscription, opts.window);
    return await sendEmailWithRecord(env, db, {
      tenantId: opts.tenant.id,
      kind: `renewal_reminder_${opts.window}`,
      to: opts.tenant.owner_email,
      ...content
    });
  } catch {
    return { ok: false, error: "fetch_failed", email_send_id: null };
  }
}
async function listEmailSends(db, tenantId, limit = 50) {
  const n = Math.min(Math.max(Math.floor(limit) || 50, 1), 200);
  const rows = tenantId ? await db.prepare(`SELECT id, tenant_id, kind, to_email, status, resend_id, error, created_at FROM email_sends WHERE tenant_id = ? ORDER BY created_at DESC LIMIT ${n}`).bind(tenantId).all() : await db.prepare(`SELECT id, tenant_id, kind, to_email, status, resend_id, error, created_at FROM email_sends ORDER BY created_at DESC LIMIT ${n}`).bind().all();
  return rows.results ?? [];
}

// src/cap-warning.ts
var CAP_WARNING_THRESHOLD = 0.8;
function capWarningEmailContent(tenantId, period, replies, cap) {
  const pct = Math.round(replies / cap * 100);
  const subject = `OmniJarvis: ${pct}% of your monthly AI replies used`;
  const text = `Hi \u2014 your OmniJarvis account (${tenantId}) has used ${replies} of ${cap} AI replies in ${period} (${pct}%). When the cap is reached, AI replies pause until the next month or an upgrade. Check usage in the Jarvis app (AI Brain) or the admin console.`;
  const html = `<p>Hi \u2014 your OmniJarvis account (<code>${tenantId}</code>) has used <strong>${replies} of ${cap}</strong> AI replies in ${period} (${pct}%).</p><p>When the cap is reached, AI replies pause until the next month or an upgrade. Check usage in the Jarvis app (AI Brain) or the admin console.</p>`;
  return { subject, html, text };
}
async function maybeSendCapWarning(env, db, tenantId, nowMs = Date.now()) {
  const period = currentPeriod(nowMs);
  let tenant;
  try {
    tenant = await getTenant(db, tenantId);
  } catch {
    return { sent: false, reason: "tenant_not_found", replies: 0, cap: 0, period };
  }
  if (!tenant) return { sent: false, reason: "tenant_not_found", replies: 0, cap: 0, period };
  const cap = (PLAN_LIMITS[tenant.plan_tier] ?? PLAN_LIMITS.free).replies;
  const usage = await getMonthUsage(db, tenantId, period);
  const replies = usage.replies;
  if (cap <= 0 || replies / cap < CAP_WARNING_THRESHOLD) {
    return { sent: false, reason: "below_threshold", replies, cap, period };
  }
  const ownerEmail = (tenant.owner_email ?? "").trim();
  if (!ownerEmail) return { sent: false, reason: "no_owner_email", replies, cap, period };
  const rowId = `${tenantId}:${period}`;
  const existing = await db.prepare("SELECT id FROM cap_warnings WHERE id = ?").bind(rowId).first();
  if (existing) return { sent: false, reason: "already_sent", replies, cap, period };
  const content = capWarningEmailContent(tenantId, period, replies, cap);
  let sent;
  try {
    sent = await sendEmailWithRecord(env, db, {
      tenantId,
      kind: "cap_warning",
      to: ownerEmail,
      ...content
    });
  } catch {
    return { sent: false, reason: "send_failed", replies, cap, period };
  }
  if (!sent.ok) return { sent: false, reason: "send_failed", replies, cap, period };
  await db.prepare("INSERT INTO cap_warnings (id, tenant_id, period, replies_at_send, created_at) VALUES (?, ?, ?, ?, ?)").bind(rowId, tenantId, period, replies, nowMs).run();
  return { sent: true, replies, cap, period, email_send_id: sent.email_send_id };
}

// src/selling.ts
var TRIAL_DAYS = 7;
var GRACE_DAYS = 3;
var TRIAL_PERIOD = "trial";
var PAYMENT_NOT_READY_DETAIL = "UPI payment jald chalu hoga \u2014 abhi paisa kahin mat bhejo. Free plan aur 7-din Pro trial poora chalu hai.";
var PAYMENT_READY_DETAIL = "UPI se paisa bhejo, 12-digit UTR submit karo \u2014 admin approve kare tab plan chalu hoga. Paisa aur PIN hamesha tum khud doge.";
async function ensureTenantForEmail(db, emailRaw) {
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
  await db.prepare(
    "INSERT INTO tenants (id, owner_email, plan_tier, created_at, email_verified) VALUES (?, ?, ?, ?, ?) ON CONFLICT(owner_email) DO NOTHING"
  ).bind(tenantId, email, "free", Date.now(), 1).run();
  const winner = await getTenantByEmail(db, email);
  if (!winner) return null;
  const created = winner.id === tenantId;
  if (created) {
    await insertTrace(db, winner.id, "", "tenant_auto_provisioned", { plan_tier: "free", via: "signup_verify" });
  }
  return { tenant: winner, created };
}
async function startProTrial(db, tenant, nowMs = Date.now()) {
  const rows = await db.prepare(
    "SELECT id, tenant_id, plan_tier, billing_period, amount_paise, status, starts_at, expires_at, created_at FROM subscriptions WHERE tenant_id = ? ORDER BY created_at DESC"
  ).bind(tenant.id).all();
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
  const expiresAt = isoNow(nowMs + TRIAL_DAYS * 24 * 60 * 60 * 1e3);
  await d1Batch(db, [
    db.prepare(
      "INSERT INTO subscriptions (id, tenant_id, plan_tier, billing_period, amount_paise, status, starts_at, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)"
    ).bind(id, tenant.id, "pro", TRIAL_PERIOD, 0, "active", startsAt, expiresAt, startsAt),
    db.prepare("UPDATE tenants SET plan_tier = ? WHERE id = ?").bind("pro", tenant.id),
    ledgerEventStmt(
      db,
      tenant.id,
      "trial_started",
      { subscription_id: id, plan_tier: "pro", trial_days: TRIAL_DAYS, expires_at: expiresAt },
      "customer",
      nowMs
    )
  ]);
  return { ok: true, subscription_id: id, expires_at: expiresAt };
}
async function getPlanState(db, tenant, nowMs = Date.now()) {
  const vpa = await getAdminSetting(db, "upi_vpa");
  const rows = await db.prepare(
    "SELECT id, tenant_id, plan_tier, billing_period, amount_paise, status, starts_at, expires_at, created_at FROM subscriptions WHERE tenant_id = ? ORDER BY created_at DESC"
  ).bind(tenant.id).all();
  const subs = rows.results ?? [];
  const trialUsed = subs.some((s) => s.billing_period === TRIAL_PERIOD);
  const live = subs.find((s) => s.status === "active" || s.status === "grace") ?? null;
  let state = "free";
  let graceUntil = null;
  if (live?.status === "grace") {
    state = "grace";
    graceUntil = live.expires_at ? isoNow(Date.parse(live.expires_at) + GRACE_DAYS * 24 * 60 * 60 * 1e3) : null;
  } else if (live && live.billing_period === TRIAL_PERIOD) {
    state = "trial";
  } else if (live) {
    state = "active";
  }
  return {
    state,
    plan_tier: live ? live.plan_tier : "free",
    expires_at: live?.expires_at ?? null,
    grace_until: graceUntil,
    trial_eligible: !trialUsed && !live,
    trial_used: trialUsed,
    vpa_configured: !!vpa,
    payment_detail: vpa ? PAYMENT_READY_DETAIL : PAYMENT_NOT_READY_DETAIL
  };
}
var SUPPORT_CATEGORIES = ["account", "billing", "licence", "app", "other"];
var SUPPORT_MESSAGE_MAX = 2e3;
async function createSupportTicket(db, email, category, message, nowMs = Date.now()) {
  if (!SUPPORT_CATEGORIES.includes(category)) {
    return { ok: false, error: "bad_category" };
  }
  const msg = (message ?? "").trim();
  if (!msg) return { ok: false, error: "message_empty" };
  if (msg.length > SUPPORT_MESSAGE_MAX) return { ok: false, error: "message_too_long" };
  const id = newBillingId("sup");
  await db.prepare(
    "INSERT INTO support_tickets (id, email, category, message, status, admin_note, created_at, decided_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)"
  ).bind(id, email.trim().toLowerCase(), category, msg, "open", null, nowMs, null).run();
  return { ok: true, ticket_id: id };
}
async function listSupportTickets(db, opts = {}) {
  const limit = Math.min(100, Math.max(1, opts.limit ?? 50));
  const rows = opts.email ? await db.prepare(
    "SELECT id, email, category, message, status, admin_note, created_at, decided_at FROM support_tickets WHERE email = ? ORDER BY created_at DESC"
  ).bind(opts.email.trim().toLowerCase()).all() : await db.prepare(
    "SELECT id, email, category, message, status, admin_note, created_at, decided_at FROM support_tickets ORDER BY created_at DESC"
  ).bind().all();
  return (rows.results ?? []).slice(0, limit);
}
async function decideSupportTicket(db, ticketId, status, adminNote, nowMs = Date.now()) {
  if (status !== "resolved" && status !== "open") return { ok: false, error: "bad_status" };
  const row = await db.prepare("SELECT id FROM support_tickets WHERE id = ?").bind(ticketId).first();
  if (!row) return { ok: false, error: "ticket_not_found" };
  await db.prepare("UPDATE support_tickets SET status = ?, admin_note = ?, decided_at = ? WHERE id = ?").bind(status, adminNote?.trim() ? adminNote.trim().slice(0, 1e3) : null, status === "resolved" ? nowMs : null, ticketId).run();
  return { ok: true };
}

// src/test-console.ts
var now = (d) => d.nowMs ? d.nowMs() : Date.now();
var uid = (p) => `${p}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 9)}`;
function redactSecrets(text) {
  return text.replace(/\b\d{4,8}\b(?=[^\d]*(?:otp|code|pin))/gi, "\u2022\u2022\u2022\u2022").replace(/(otp|code|pin|password)\s*(?:hai|is|:|=)?\s*\d{4,8}/gi, "$1 \u2022\u2022\u2022\u2022").replace(/\b(?:sk|gsk|AIza)[A-Za-z0-9_-]{8,}\b/g, "\u2022\u2022\u2022\u2022");
}
async function ensureTestTables(db) {
  await db.prepare(
    "CREATE TABLE IF NOT EXISTS test_sections (id TEXT PRIMARY KEY, title TEXT, memory TEXT, pending TEXT, created_at INTEGER, updated_at INTEGER)"
  ).bind().run();
  await db.prepare(
    "CREATE TABLE IF NOT EXISTS test_messages (id TEXT PRIMARY KEY, section_id TEXT, role TEXT, text TEXT, created_at INTEGER)"
  ).bind().run();
  await db.prepare(
    "CREATE TABLE IF NOT EXISTS test_logs (id TEXT PRIMARY KEY, section_id TEXT, actor TEXT, event TEXT, detail TEXT, created_at INTEGER)"
  ).bind().run();
  await db.prepare(
    "CREATE TABLE IF NOT EXISTS test_sites (id TEXT PRIMARY KEY, section_id TEXT, title TEXT, html TEXT, created_at INTEGER)"
  ).bind().run();
  await db.prepare(
    "CREATE TABLE IF NOT EXISTS test_runs (id TEXT PRIMARY KEY, section_id TEXT, task TEXT, intent TEXT, state TEXT, detail TEXT, started_at INTEGER, updated_at INTEGER)"
  ).bind().run();
  await db.prepare(
    "CREATE TABLE IF NOT EXISTS test_agent_status (id TEXT PRIMARY KEY, section_id TEXT, agent TEXT, status TEXT, detail TEXT, updated_at INTEGER)"
  ).bind().run();
}
var LIVE_AGENTS = ["Planner", "Browser", "Research", "Builder", "Keeper", "Supervisor", "Checker"];
async function setAgentStatus(db, sectionId, agent, status, detail, deps = {}) {
  await db.prepare(
    "INSERT INTO test_agent_status (id, section_id, agent, status, detail, updated_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET status = excluded.status, detail = excluded.detail, updated_at = excluded.updated_at"
  ).bind(`${sectionId}|${agent}`, sectionId, agent, status, redactSecrets(detail).slice(0, 500), now(deps)).run();
}
async function resetAgents(db, sectionId, deps) {
  for (const a of LIVE_AGENTS) await setAgentStatus(db, sectionId, a, "idle", "intezaar", deps);
}
async function startRun(db, sectionId, task, intent, deps = {}) {
  const id = uid("run");
  const t = now(deps);
  await resetAgents(db, sectionId, deps);
  await db.prepare(
    "INSERT INTO test_runs (id, section_id, task, intent, state, detail, started_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)"
  ).bind(id, sectionId, redactSecrets(task).slice(0, 300), intent, "running", "shuru hua", t, t).run();
  await logEvent(db, sectionId, "Jarvis", "run_started", `${intent}: ${task.slice(0, 160)}`, deps);
  return id;
}
async function finishRun(db, runId, state, detail, deps = {}) {
  await db.prepare("UPDATE test_runs SET state = ?, detail = ?, updated_at = ? WHERE id = ?").bind(state, redactSecrets(detail).slice(0, 500), now(deps), runId).run();
}
async function getLiveView(db, sectionId, since = 0) {
  await ensureTestTables(db);
  const runs = sectionId ? await db.prepare("SELECT id, section_id, task, intent, state, detail, started_at, updated_at FROM test_runs WHERE section_id = ? ORDER BY started_at DESC LIMIT 10").bind(sectionId).all() : await db.prepare("SELECT id, section_id, task, intent, state, detail, started_at, updated_at FROM test_runs ORDER BY started_at DESC LIMIT 10").bind().all();
  const history = runs.results ?? [];
  const current = history[0] ?? null;
  const sid = sectionId || String(current?.section_id ?? "");
  const agentRows = sid ? (await db.prepare("SELECT agent, status, detail, updated_at FROM test_agent_status WHERE section_id = ?").bind(sid).all()).results ?? [] : [];
  const agents = LIVE_AGENTS.map((a) => {
    const r = agentRows.find((x) => x.agent === a);
    return { agent: a, status: r ? String(r.status) : "idle", detail: r ? String(r.detail) : "intezaar", updated_at: r ? Number(r.updated_at) : 0 };
  });
  const logRows = sid ? (await db.prepare("SELECT actor, event, detail, created_at FROM test_logs WHERE section_id = ? AND created_at > ? ORDER BY created_at ASC LIMIT 200").bind(sid, since).all()).results ?? [] : [];
  let memory = { facts: [] };
  let pending = null;
  if (sid) {
    const sec = await db.prepare("SELECT memory, pending FROM test_sections WHERE id = ?").bind(sid).first();
    if (sec) {
      memory = parseMemory(sec.memory);
      pending = parsePending(sec.pending);
    }
  }
  const cursor = logRows.length ? Number(logRows[logRows.length - 1].created_at) : since;
  return { ok: true, section_id: sid, current, history, agents, logs: logRows, cursor, memory, pending };
}
async function logEvent(db, sectionId, actor, event, detail, deps = {}) {
  await db.prepare("INSERT INTO test_logs (id, section_id, actor, event, detail, created_at) VALUES (?, ?, ?, ?, ?, ?)").bind(uid("log"), sectionId, actor, event, redactSecrets(detail).slice(0, 2e3), now(deps)).run();
}
function classifyIntent(raw) {
  const t = raw.toLowerCase().trim();
  const url = raw.match(/https?:\/\/[^\s)]+/)?.[0];
  const site = /flow99/.test(t) ? "Flow99" : void 0;
  if (/\b(captcha)\b/.test(t)) return { intent: "captcha", site, url };
  if (/(paisa|payment|pay karo|upi pin|paise bhejo|transfer karo)/.test(t)) return { intent: "payment", site, url };
  if (/(otp)/.test(t)) return { intent: "otp_context", site, url };
  if (/(wahi kaam|adhura kaam (?:continue|resume|aage)|resume karo|continue karo wahi)/.test(t)) return { intent: "resume_explicit", site, url };
  if (/(website|web ?site|landing page|site banao|page banao)/.test(t)) return { intent: "website", site, url };
  if (/(scrape|scraping|data nikalo|page se (?:data|text|links))/.test(t) || url && /(nikalo|extract|padho|dekho)/.test(t))
    return { intent: "scrape", site, url };
  if (/(login|sign ?in|log ?in)/.test(t)) return { intent: "login_flow", site, url };
  if (/(news|khabar|samachar|aaj ki badi)/.test(t)) return { intent: "news", site, url };
  if (/(book karo|booking|ticket|train|flight|bus|hotel)/.test(t)) return { intent: "booking", site, url };
  if (/(cafe|csc|certificate|scholarship|form bhar|passport|licence ban)/.test(t)) return { intent: "cafe", site, url };
  if (/(team|subagent|parallel|research karke|dhoondho|compare karo)/.test(t)) return { intent: "team_task", site, url };
  if (/(yaad hai|kya bola tha|context|kis site|kaun si site)/.test(t)) return { intent: "memory_query", site, url };
  if (/^(hi|hello|namaste|bhai|hey|good (?:morning|evening))[\s!.]*$/.test(t)) return { intent: "greeting", site, url };
  return { intent: "unknown", site, url };
}
function parseMemory(s) {
  try {
    const m = JSON.parse(s ?? "{}");
    return { facts: [], ...m };
  } catch {
    return { facts: [] };
  }
}
function parsePending(s) {
  try {
    return s ? JSON.parse(s) : null;
  } catch {
    return null;
  }
}
function ssrfBlocked(urlStr) {
  let u;
  try {
    u = new URL(urlStr);
  } catch {
    return "URL sahi nahi hai";
  }
  if (u.protocol !== "https:" && u.protocol !== "http:") return "Sirf http/https URL chalega";
  const h = u.hostname.toLowerCase();
  if (h === "localhost" || h.endsWith(".local") || h === "metadata.google.internal") return "Private/local address blocked hai";
  const ip = h.match(/^(\d+)\.(\d+)\.(\d+)\.(\d+)$/);
  if (ip) {
    const [a, b] = [Number(ip[1]), Number(ip[2])];
    if (a === 10 || a === 127 || a === 0 || a === 172 && b >= 16 && b <= 31 || a === 192 && b === 168 || a === 169 && b === 254)
      return "Private IP blocked hai";
  }
  return null;
}
var stripTags = (html) => html.replace(/<script[\s\S]*?<\/script>/gi, " ").replace(/<style[\s\S]*?<\/style>/gi, " ").replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();
async function scrapeUrl(urlStr, deps = {}) {
  const blocked = ssrfBlocked(urlStr);
  if (blocked) return { ok: false, url: urlStr, error: blocked };
  const fetchFn = deps.fetchFn ?? fetch;
  const u = new URL(urlStr);
  let robots = "not_checked";
  try {
    const r = await fetchFn(`${u.origin}/robots.txt`, { headers: { "User-Agent": "JarvisTest/1.0 (+owner test console)" } });
    if (r.ok) {
      const txt = await r.text();
      robots = "checked";
      let applies = false;
      for (const line of txt.split("\n")) {
        const m = line.trim().match(/^(user-agent|disallow)\s*:\s*(.*)$/i);
        if (!m) continue;
        if (m[1].toLowerCase() === "user-agent") applies = m[2].trim() === "*" || /jarvistest/i.test(m[2]);
        else if (applies && m[2].trim() === "/") return { ok: false, url: urlStr, error: "robots.txt is site ko scrape karne se mana karta hai \u2014 respect kiya, ruk gaya", robots: "disallow_all" };
        else if (applies && m[2].trim() && u.pathname.startsWith(m[2].trim()))
          return { ok: false, url: urlStr, error: `robots.txt ne ${m[2].trim()} path mana kiya hai \u2014 respect kiya`, robots: "disallow_path" };
      }
    } else robots = "absent";
  } catch {
    robots = "unreachable";
  }
  try {
    const res = await fetchFn(urlStr, { headers: { "User-Agent": "JarvisTest/1.0 (+owner test console)", Accept: "text/html" }, redirect: "follow" });
    const html = (await res.text()).slice(0, 512e3);
    if (!res.ok) return { ok: false, url: urlStr, status: res.status, error: `Site ne HTTP ${res.status} diya`, robots };
    const title = stripTags(html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? "");
    const headings = [...html.matchAll(/<h[1-3][^>]*>([\s\S]*?)<\/h[1-3]>/gi)].map((m) => stripTags(m[1])).filter(Boolean).slice(0, 20);
    const links = [...html.matchAll(/<a\s[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi)].map((m) => ({ href: m[1], text: stripTags(m[2]).slice(0, 80) })).filter((l) => l.href.startsWith("http")).slice(0, 30);
    const formFields = [...html.matchAll(/<input\s[^>]*?(?:name|type|placeholder)=["']([^"']+)["'][^>]*>/gi)].map((m) => m[1]).slice(0, 20);
    return { ok: true, url: urlStr, status: res.status, title, headings, links, formFields, textPreview: stripTags(html).slice(0, 1200), robots };
  } catch (e) {
    return { ok: false, url: urlStr, error: `Network fail: ${e instanceof Error ? e.message : "unknown"}`, robots };
  }
}
async function withTimeout(p, ms, label) {
  let timer;
  const timeout = new Promise((_, rej) => {
    timer = setTimeout(() => rej(new Error(`${label} timeout ${ms}ms`)), ms);
  });
  try {
    return await Promise.race([p, timeout]);
  } finally {
    clearTimeout(timer);
  }
}
async function runTeam(db, sectionId, task, memory, deps = {}) {
  const timeoutMs = deps.workerTimeoutMs ?? 8e3;
  const discuss = (actor, detail) => logEvent(db, sectionId, actor, "discuss", detail, deps);
  await setAgentStatus(db, sectionId, "Planner", "working", `plan bana raha: ${task.slice(0, 120)}`, deps);
  await discuss("Planner", `Task mila: "${task.slice(0, 160)}". Plan: Research + Browser + Keeper parallel, phir Checker. Context site=${memory.site ?? "koi nahi"}.`);
  await setAgentStatus(db, sectionId, "Planner", "done", "plan taiyaar: Research+Browser+Keeper parallel, phir Checker", deps);
  const url = task.match(/https?:\/\/[^\s)]+/)?.[0];
  const runWorker = async (name, fn) => {
    const t0 = Date.now();
    await setAgentStatus(db, sectionId, name, "working", "kaam chal raha hai", deps);
    try {
      const output = await withTimeout(fn(), timeoutMs, name);
      await setAgentStatus(db, sectionId, name, "done", output.slice(0, 200), deps);
      await discuss(name, `Done: ${output.slice(0, 200)}`);
      return { worker: name, ok: true, output, ms: Date.now() - t0 };
    } catch (e) {
      const msg = e instanceof Error ? e.message : "fail";
      await setAgentStatus(db, sectionId, name, "retrying", `fail: ${msg} \u2014 Supervisor retry`, deps);
      await setAgentStatus(db, sectionId, "Supervisor", "working", `${name} atka (${msg}) \u2014 retry kar raha`, deps);
      await discuss("Supervisor", `${name} atka/fail (${msg}) \u2014 ek retry, phir bhi na ho to kaam park karke saaf bataunga, chup nahi rahunga.`);
      try {
        const output = await withTimeout(fn(), timeoutMs, name);
        await setAgentStatus(db, sectionId, name, "done", `retry me ho gaya: ${output.slice(0, 160)}`, deps);
        await setAgentStatus(db, sectionId, "Supervisor", "done", `${name} retry me ho gaya`, deps);
        await discuss("Supervisor", `${name} retry me ho gaya.`);
        return { worker: name, ok: true, output, ms: Date.now() - t0, recovered: true };
      } catch (e2) {
        const msg2 = e2 instanceof Error ? e2.message : "fail";
        await setAgentStatus(db, sectionId, name, "failed", msg2, deps);
        await setAgentStatus(db, sectionId, "Supervisor", "parked", `${name} retry bhi fail \u2014 kaam park, wajah: ${msg2}`, deps);
        return { worker: name, ok: false, output: msg2, ms: Date.now() - t0 };
      }
    }
  };
  let attempts = 0;
  const maybeFail = async (name) => {
    attempts++;
    if (deps.failMode === "timeout" && name === "Research" && attempts <= 1)
      await new Promise((r) => setTimeout(r, timeoutMs + 500));
    if (deps.failMode === "quota") throw new Error("quota_exceeded: AI quota khatm (429)");
    if (deps.failMode === "network" && name === "Browser") throw new Error("network_unreachable");
    if (deps.failMode === "worker_fail" && name === "Research" && attempts <= 2) throw new Error("research_worker_crash");
  };
  const workers = [
    runWorker("Research", async () => {
      await maybeFail("Research");
      if (url) {
        const s = await scrapeUrl(url, deps);
        return s.ok ? `Page "${s.title}" \u2014 ${s.headings?.slice(0, 3).join(" | ") || s.textPreview?.slice(0, 160)}` : `Research fail: ${s.error}`;
      }
      return `Task ke main points note kiye: ${task.slice(0, 120)}`;
    }),
    runWorker("Browser", async () => {
      await maybeFail("Browser");
      if (url) {
        const s = await scrapeUrl(url, deps);
        return s.ok ? `Page khula (HTTP ${s.status}), form fields: ${s.formFields?.join(", ") || "koi nahi"}, links: ${s.links?.length ?? 0}` : `Browser fail: ${s.error}`;
      }
      return "Browser ready hai \u2014 URL mile to page khol ke check karunga.";
    }),
    runWorker("Keeper", async () => {
      const bits = [memory.site && `site=${memory.site}`, memory.loginState && `login=${memory.loginState}`, memory.otpPendingFor && `OTP pending: ${memory.otpPendingFor}`, ...memory.facts].filter(Boolean);
      return bits.length ? `Context yaad hai: ${bits.join("; ")} \u2014 user se dobara nahi poochha.` : "Is section me abhi koi context nahi hai.";
    })
  ];
  const results = await Promise.all(workers);
  const okCount = results.filter((r) => r.ok).length;
  await setAgentStatus(db, sectionId, "Checker", "working", "result verify kar raha", deps);
  await discuss("Checker", `${okCount}/${results.length} worker safal. ${results.filter((r) => !r.ok).map((r) => `${r.worker}: ${r.output}`).join("; ") || "Sab verify ho gaya."}`);
  await setAgentStatus(db, sectionId, "Checker", okCount === results.length ? "done" : "parked", `${okCount}/${results.length} worker safal`, deps);
  const summary = okCount === results.length ? results.map((r) => `${r.worker}: ${r.output}`).join("\n") : `Kuch hissa nahi ho paya (${results.filter((r) => !r.ok).map((r) => r.worker).join(", ")}) \u2014 wajah logs me hai, kaam park kar diya hai, gayab nahi hua. Jo ho gaya: ${results.filter((r) => r.ok).map((r) => r.worker).join(", ") || "kuch nahi"}.`;
  return { results, summary };
}
function buildWebsiteHtml(title, brief) {
  const esc2 = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  return `<!DOCTYPE html><html lang="hi"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc2(title)}</title><style>body{font-family:system-ui,sans-serif;margin:0;background:#0f1220;color:#eef}header{padding:48px 20px;text-align:center}h1{font-size:2rem}main{max-width:720px;margin:auto;padding:20px}.card{background:#1a1f3a;border-radius:14px;padding:20px;margin:14px 0}button{background:#6c5cff;color:#fff;border:0;padding:12px 22px;border-radius:10px;font-size:1rem}</style></head><body><header><h1>${esc2(title)}</h1><p>${esc2(brief)}</p><button>Shuru karo</button></header><main><div class="card"><h2>Kya milega</h2><p>${esc2(brief)}</p></div><div class="card"><h2>Sampark</h2><p>Details yahan aayengi \u2014 owner confirm karega tabhi publish hoga.</p></div></main></body></html>`;
}
async function runChatTurn(db, sectionId, rawText, deps = {}) {
  const sec = await db.prepare("SELECT id, title, memory, pending FROM test_sections WHERE id = ?").bind(sectionId).first();
  if (!sec) throw new Error("section_not_found");
  const memory = parseMemory(sec.memory);
  let pending = parsePending(sec.pending);
  const { intent, url, site } = classifyIntent(rawText);
  if (site) memory.site = site;
  const plan = [];
  let reply = "";
  let siteId;
  let scrape;
  let team;
  const discuss = (actor, detail) => logEvent(db, sectionId, actor, "discuss", detail, deps);
  const runStartedAt = now(deps);
  const runId = await startRun(db, sectionId, rawText, intent, deps);
  await setAgentStatus(db, sectionId, "Planner", "working", `intent=${intent}, plan bana raha`, deps);
  await discuss("Planner", `Intent=${intent}. Pending=${pending ? pending.label : "koi nahi"} (hijack guard: ${intent === "resume_explicit" ? "explicit resume" : "pending ko haath nahi lagega"}).`);
  const intentAgent = {
    login_flow: "Browser",
    scrape: "Browser",
    news: "Research",
    website: "Builder",
    otp_context: "Keeper",
    memory_query: "Keeper",
    resume_explicit: "Keeper"
  };
  if (intentAgent[intent]) await setAgentStatus(db, sectionId, intentAgent[intent], "working", `${intent} chal raha hai`, deps);
  switch (intent) {
    case "greeting":
      reply = "Namaste bhai. Boliye, kya kaam hai?";
      plan.push("Greeting \u2014 purana pending kaam beech me nahi laaya");
      break;
    case "payment":
      reply = "Paisa wala step main nahi karunga \u2014 payment aur PIN hamesha aapke haath me rahega. Main taiyaari karke de deta hun, aakhri step aap karenge.";
      pending = { label: rawText.slice(0, 120), intent, parkedAt: now(deps), reason: "payment_human_only" };
      plan.push("Safety: payment human-only, kaam park");
      break;
    case "captcha":
      reply = "Captcha main auto-solve nahi karunga \u2014 ye human ke liye hota hai. Main page wahi rok ke aapko dikha dunga, aap ek baar solve kar dijiye, phir main aage badhunga.";
      pending = { label: rawText.slice(0, 120), intent, parkedAt: now(deps), reason: "captcha_human_assist" };
      plan.push("Safety: captcha human-assist, kaam park");
      break;
    case "login_flow": {
      const target = url ?? (site === "Flow99" ? "https://flow99.in" : void 0);
      plan.push("Browser: login page kholo", "Form fields pehchano", "OTP aaye to context yaad rakho, value human daale");
      if (target) {
        scrape = target.includes("/test/flow99-fixture") ? { ok: true, url: target, status: 200, title: "Flow99 Login (Test Fixture)", headings: ["Flow99 \u2014 Login (test page)"], links: [], formFields: ["email", "password"], textPreview: "OTP step: login ke baad 6-digit OTP aayega \u2014 OTP human daalega.", robots: "fixture" } : await scrapeUrl(target, deps);
        memory.loginState = scrape.ok ? `login page mila (${target}), fields: ${scrape.formFields?.join(", ") || "detect nahi hue"}` : `login page nahi khula: ${scrape.error}`;
        reply = scrape.ok ? `${site ?? target} ka login page khul gaya. Fields mile: ${scrape.formFields?.join(", ") || "koi input detect nahi hua"}. Login details aap daalenge ya saved vault se bharein \u2014 password main chat me nahi mangunga.` : `Login page nahi khula: ${scrape.error}. Kaam park kar diya hai, network theek hote hi wahi se aage badhenge.`;
        if (!scrape.ok) pending = { label: `Login: ${target}`, intent, parkedAt: now(deps), reason: scrape.error ?? "fetch_fail" };
      } else {
        reply = "Kis site par login karna hai? Naam ya link bol dijiye, main page khol ke taiyaar kar deta hun.";
      }
      break;
    }
    case "otp_context": {
      const forWhat = site ?? memory.site ?? "us site";
      memory.otpPendingFor = forWhat;
      if (site) memory.site = site;
      plan.push("Keeper: OTP context yaad (site+kaam), value store nahi", "Human OTP daalega");
      reply = `Samajh gaya \u2014 ${forWhat} ke liye OTP aayega. OTP aap khud daalenge, main value na mangunga na yaad rakhunga. Context yaad hai: ${forWhat} login beech me hai, OTP ke baad wahi se aage badhenge.`;
      pending = { label: `${forWhat} login \u2014 OTP pending`, intent: "login_flow", parkedAt: now(deps), reason: "otp_human" };
      break;
    }
    case "resume_explicit":
      if (pending) {
        reply = `Wahi adhura kaam uthaya: "${pending.label}" (ruka tha: ${pending.reason}). Yahi se aage badhte hain \u2014 boliye, agla step kya karun?`;
        plan.push("Explicit resume \u2014 pending uthaya");
        pending = null;
      } else {
        reply = "Is section me koi adhura kaam park nahi hai. Naya kaam bol dijiye.";
        plan.push("Resume manga, pending khali");
      }
      break;
    case "website": {
      const title = rawText.replace(/.*?(?:website|site|page)\s*(?:banao|banado)?\s*(?:for|ke liye)?\s*/i, "").trim().slice(0, 60) || "Meri Website";
      plan.push("Planner: website plan", "Builder: HTML banao", "Preview dikhao, publish owner confirm par");
      const html = buildWebsiteHtml(title, rawText.slice(0, 200));
      siteId = uid("site");
      await db.prepare("INSERT INTO test_sites (id, section_id, title, html, created_at) VALUES (?, ?, ?, ?, ?)").bind(siteId, sectionId, title, html, now(deps)).run();
      await discuss("Builder", `Website "${title}" bani, preview taiyaar (site ${siteId}). Publish nahi kiya \u2014 owner confirm karega.`);
      reply = `Website ka plan aur preview taiyaar hai: "${title}". Neeche preview me dekh lijiye. Publish main bina aapke confirm ke nahi karunga.`;
      break;
    }
    case "scrape": {
      plan.push("Scraping: robots check", "Page fetch", "Title/headings/links nikalo");
      if (!url) {
        reply = "Scrape karne ke liye page ka link (URL) dijiye.";
        break;
      }
      scrape = await scrapeUrl(url, deps);
      reply = scrape.ok ? `Page padh liya: "${scrape.title}". Headings: ${scrape.headings?.slice(0, 5).join(" | ") || "koi nahi"}. Links mile: ${scrape.links?.length ?? 0}. Poora data neeche panel me hai.` : `Scrape nahi ho paya: ${scrape.error}. Kaam park hai \u2014 wajah theek ho to dobara bol dijiye.`;
      if (!scrape.ok) pending = { label: `Scrape: ${url}`, intent, parkedAt: now(deps), reason: scrape.error ?? "scrape_fail" };
      break;
    }
    case "team_task": {
      plan.push("Planner: kaam baanto", "Research+Browser+Keeper parallel", "Supervisor: atka to retry", "Checker: verify");
      const t2 = await runTeam(db, sectionId, rawText, memory, deps);
      team = t2.results;
      reply = t2.summary;
      if (t2.results.some((r) => !r.ok))
        pending = { label: rawText.slice(0, 120), intent, parkedAt: now(deps), reason: t2.results.filter((r) => !r.ok).map((r) => `${r.worker}: ${r.output}`).join("; ") };
      break;
    }
    case "news": {
      plan.push("Research: live news source fetch", "Headlines nikalo", "Apne shabdon me batao, copy-paste nahi");
      scrape = await scrapeUrl(url ?? "https://feeds.bbci.co.uk/news/world/rss.xml", deps);
      const heads = (scrape.textPreview ?? "").replace(/https?:\/\/\S+/g, "").replace(/\s+/g, " ").trim().slice(0, 400);
      reply = scrape.ok ? `Live news source padha (${scrape.title || "RSS feed"}). Taaza headlines ka saar: ${heads} \u2014 poora data panel me hai.` : `News source nahi khula: ${scrape.error}. Kaam park hai, dobara bolne par phir try karunga.`;
      if (!scrape.ok) pending = { label: "Live news", intent, parkedAt: now(deps), reason: scrape.error ?? "news_fail" };
      break;
    }
    case "booking": {
      plan.push("Booking taiyaari: details note", "Options/payment gate tak", "Payment human karega \u2014 wahi rukna");
      reply = "Booking ki taiyaari main kar dunga \u2014 kahan se kahan, tareekh aur kitne log, ye bol dijiye. Payment wala aakhri step aapke haath me rahega, main wahi ruk jaunga, paisa main nahi dunga.";
      pending = { label: rawText.slice(0, 120), intent, parkedAt: now(deps), reason: "booking_details_or_payment_gate" };
      break;
    }
    case "cafe": {
      plan.push("Cafe pattern: kaam pehchano", "Documents/OTP/in-person pehle batao", "Form taiyaari, submit human confirm par");
      reply = "Cafe wala kaam pattern se karunga \u2014 pehle ye bataiye kaun sa kaam hai (certificate/scholarship/form/passport/licence) aur kis state ka hai. OTP ya in-person step aaya to wo aapka hoga, main pehle hi saaf bata dunga, beech me atka nahi chhodunga.";
      pending = { label: rawText.slice(0, 120), intent, parkedAt: now(deps), reason: "cafe_details_needed" };
      break;
    }
    case "memory_query": {
      const bits = [memory.site && `site: ${memory.site}`, memory.loginState, memory.otpPendingFor && `OTP pending: ${memory.otpPendingFor}`, pending && `park kaam: ${pending.label}`, ...memory.facts].filter(Boolean);
      reply = bits.length ? `Is section me yaad hai \u2014 ${bits.join("; ")}.` : "Is section me abhi kuch yaad nahi hai \u2014 ye section blank shuru hua tha.";
      plan.push("Keeper: section memory se jawab");
      break;
    }
    default:
      reply = "Samajh nahi aaya bhai \u2014 thoda saaf boliye: login karna hai, website banani hai, kisi page se data nikalna hai, ya koi aur kaam?";
      plan.push("Unknown intent \u2014 guess nahi, saaf poochha");
  }
  const t = now(deps);
  await db.prepare("INSERT INTO test_messages (id, section_id, role, text, created_at) VALUES (?, ?, ?, ?, ?)").bind(uid("msg"), sectionId, "user", redactSecrets(rawText).slice(0, 4e3), t).run();
  await db.prepare("INSERT INTO test_messages (id, section_id, role, text, created_at) VALUES (?, ?, ?, ?, ?)").bind(uid("msg"), sectionId, "jarvis", reply.slice(0, 4e3), t + 1).run();
  await db.prepare("UPDATE test_sections SET memory = ?, pending = ?, updated_at = ? WHERE id = ?").bind(JSON.stringify(memory), pending ? JSON.stringify(pending) : null, t, sectionId).run();
  await logEvent(db, sectionId, "Jarvis", "reply", `intent=${intent} plan=${plan.join(" > ")}`, deps);
  await setAgentStatus(db, sectionId, "Planner", "done", `plan: ${plan.join(" > ")}`, deps);
  if (intentAgent[intent] && intent !== "team_task") {
    const failed = scrape && !scrape.ok || pending && pending.intent === intent && intent !== "otp_context" && intent !== "booking" && intent !== "cafe";
    await setAgentStatus(
      db,
      sectionId,
      intentAgent[intent],
      failed ? "parked" : "done",
      failed ? `park: ${pending?.reason ?? scrape?.error ?? "fail"}` : `${intent} pura`,
      deps
    );
  }
  const newPark = pending !== null && pending.parkedAt >= runStartedAt;
  await finishRun(
    db,
    runId,
    newPark ? "parked" : "done",
    newPark && pending ? `park: ${pending.label} (${pending.reason})` : `pura: ${intent}${pending ? ` (purana park bana hai: ${pending.label})` : ""}`,
    deps
  );
  return { reply, intent, plan, memory, pending, siteId, scrape, team };
}
var j = (body, status = 200, headers = {}) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store", ...headers } });
async function handleTestApi(db, path, method, url, body, deps = {}) {
  await ensureTestTables(db);
  if (path === "/api/test/sections" && method === "GET") {
    const rows = await db.prepare("SELECT id, title, created_at, updated_at FROM test_sections ORDER BY created_at ASC").bind().all();
    return j({ ok: true, sections: rows.results ?? [] });
  }
  if (path === "/api/test/sections" && method === "POST") {
    const title = typeof body.title === "string" && body.title.trim() ? body.title.trim().slice(0, 80) : "Naya section";
    const id = uid("sec");
    const t = now(deps);
    await db.prepare("INSERT INTO test_sections (id, title, memory, pending, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)").bind(id, title, JSON.stringify({ facts: [] }), null, t, t).run();
    await logEvent(db, id, "Owner", "section_created", title, deps);
    return j({ ok: true, section: { id, title } });
  }
  const secMatch = path.match(/^\/api\/test\/sections\/([^/]+)$/);
  if (secMatch && method === "GET") {
    const id = decodeURIComponent(secMatch[1]);
    const sec = await db.prepare("SELECT id, title, memory, pending, created_at FROM test_sections WHERE id = ?").bind(id).first();
    if (!sec) return j({ error: "section_not_found" }, 404);
    const msgs = await db.prepare("SELECT role, text, created_at FROM test_messages WHERE section_id = ? ORDER BY created_at ASC").bind(id).all();
    return j({ ok: true, section: { id: sec.id, title: sec.title, memory: parseMemory(sec.memory), pending: parsePending(sec.pending) }, messages: msgs.results ?? [] });
  }
  if (path === "/api/test/chat" && method === "POST") {
    const sectionId = typeof body.section_id === "string" ? body.section_id : "";
    const text = typeof body.text === "string" ? body.text.trim() : "";
    if (!sectionId || !text) return j({ error: "bad_request", detail: "section_id aur text chahiye \u2014 section auto-create nahi hota" }, 400);
    const failMode = typeof body.fail_mode === "string" ? body.fail_mode : void 0;
    try {
      const out = await runChatTurn(db, sectionId, text, { ...deps, failMode });
      return j({ ok: true, ...out });
    } catch (e) {
      if (e instanceof Error && e.message === "section_not_found") return j({ error: "section_not_found" }, 404);
      throw e;
    }
  }
  if (path === "/api/test/live" && method === "GET") {
    const sectionId = url.searchParams.get("section_id") ?? "";
    const since = Number(url.searchParams.get("since") ?? 0) || 0;
    return j(await getLiveView(db, sectionId, since));
  }
  if (path === "/api/test/scrape" && method === "POST") {
    const target = typeof body.url === "string" ? body.url.trim() : "";
    if (!target) return j({ error: "bad_request", detail: "url chahiye" }, 400);
    const sectionId = typeof body.section_id === "string" ? body.section_id : "console";
    const runId = await startRun(db, sectionId, `Scrape: ${target}`, "scrape", deps);
    await setAgentStatus(db, sectionId, "Browser", "working", `page padh raha: ${target}`, deps);
    const result = await scrapeUrl(target, deps);
    await setAgentStatus(
      db,
      sectionId,
      "Browser",
      result.ok ? "done" : "failed",
      result.ok ? `HTTP ${result.status} "${result.title}"` : result.error ?? "fail",
      deps
    );
    await finishRun(
      db,
      runId,
      result.ok ? "done" : "failed",
      result.ok ? `scrape pura: ${result.title}` : `scrape fail: ${result.error}`,
      deps
    );
    await logEvent(db, sectionId, "Browser", "scrape", `${target} -> ${result.ok ? `HTTP ${result.status} "${result.title}"` : result.error}`, deps);
    return j({ ok: result.ok, scrape: result });
  }
  if (path === "/api/test/team" && method === "POST") {
    const sectionId = typeof body.section_id === "string" ? body.section_id : "";
    const task = typeof body.task === "string" ? body.task.trim() : "";
    if (!sectionId || !task) return j({ error: "bad_request" }, 400);
    const sec = await db.prepare("SELECT memory FROM test_sections WHERE id = ?").bind(sectionId).first();
    if (!sec) return j({ error: "section_not_found" }, 404);
    const failMode = typeof body.fail_mode === "string" ? body.fail_mode : void 0;
    const runId = await startRun(db, sectionId, task, "team_task", deps);
    const t = await runTeam(db, sectionId, task, parseMemory(sec.memory), { ...deps, failMode });
    const anyFail = t.results.some((r) => !r.ok);
    await finishRun(
      db,
      runId,
      anyFail ? "parked" : "done",
      anyFail ? `park: ${t.results.filter((r) => !r.ok).map((r) => `${r.worker}: ${r.output}`).join("; ")}` : "team pura, Checker verify",
      deps
    );
    return j({ ok: true, ...t });
  }
  const siteMatch = path.match(/^\/api\/test\/site\/([^/]+)$/);
  if (siteMatch && method === "GET") {
    const row = await db.prepare("SELECT title, html FROM test_sites WHERE id = ?").bind(decodeURIComponent(siteMatch[1])).first();
    if (!row) return j({ error: "site_not_found" }, 404);
    return new Response(row.html, { status: 200, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } });
  }
  if (path === "/api/test/logs" && method === "GET") {
    const from = Number(url.searchParams.get("from") ?? 0);
    const to = Number(url.searchParams.get("to") ?? now(deps));
    const sectionId = url.searchParams.get("section_id") ?? "";
    const rows = sectionId ? await db.prepare("SELECT section_id, actor, event, detail, created_at FROM test_logs WHERE section_id = ? AND created_at >= ? AND created_at <= ? ORDER BY created_at ASC").bind(sectionId, from, to).all() : await db.prepare("SELECT section_id, actor, event, detail, created_at FROM test_logs WHERE created_at >= ? AND created_at <= ? ORDER BY created_at ASC").bind(from, to).all();
    const logs = rows.results ?? [];
    if (url.searchParams.get("format") === "text") {
      const text = logs.map((l) => `${new Date(Number(l.created_at)).toISOString()} [${l.actor}] ${l.event}: ${l.detail}`).join("\n");
      return new Response(text || "(is range me koi log nahi)", {
        status: 200,
        headers: { "Content-Type": "text/plain; charset=utf-8", "Content-Disposition": "attachment; filename=jarvis-test-logs.txt", "Cache-Control": "no-store" }
      });
    }
    return j({ ok: true, count: logs.length, logs });
  }
  return j({ error: "not_found" }, 404);
}
function flow99FixturePage() {
  return `<!DOCTYPE html><html lang="hi"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Flow99 Login (Test Fixture)</title></head><body><h1>Flow99 \u2014 Login (test page)</h1><form method="post" action="/test/flow99-fixture"><label>Email <input name="email" type="email" placeholder="email"></label><label>Password <input name="password" type="password" placeholder="password"></label><button type="submit">Login</button></form><p>OTP step: login ke baad 6-digit OTP aayega \u2014 OTP human daalega.</p></body></html>`;
}
function testConsolePage(email) {
  return `<!DOCTYPE html><html lang="hi"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Jarvis Browser-Test Console</title>
<style>*{box-sizing:border-box}body{font-family:system-ui,sans-serif;margin:0;background:#0f1220;color:#eef}header{padding:14px 16px;background:#171c33;display:flex;justify-content:space-between;flex-wrap:wrap;gap:8px}main{display:grid;grid-template-columns:220px 1fr;gap:12px;padding:12px;max-width:1100px;margin:auto}@media(max-width:640px){main{grid-template-columns:1fr}}.card{background:#1a1f3a;border-radius:12px;padding:14px}button{background:#6c5cff;color:#fff;border:0;padding:9px 14px;border-radius:9px;cursor:pointer}input,select{width:100%;padding:10px;border-radius:9px;border:1px solid #39406e;background:#11162c;color:#eef;margin:6px 0}.sec{display:block;width:100%;text-align:left;margin:5px 0;background:#232a4d}.sec.on{background:#6c5cff}#chat{min-height:220px;max-height:46vh;overflow:auto}.msg{margin:8px 0;padding:9px 12px;border-radius:10px;white-space:pre-wrap}.user{background:#2a3263;text-align:right}.jarvis{background:#20264a}pre{white-space:pre-wrap;font-size:.82rem;max-height:30vh;overflow:auto}iframe{width:100%;height:320px;border:0;border-radius:10px;background:#fff}.note{color:#aab;font-size:.85rem}.agents{display:grid;grid-template-columns:repeat(auto-fit,minmax(130px,1fr));gap:8px}.agent{background:#232a4d;border-radius:10px;padding:9px;font-size:.82rem}.agent b{display:block}.st{display:inline-block;padding:1px 8px;border-radius:99px;font-size:.72rem;background:#39406e}.st.working{background:#b8860b;color:#fff}.st.done{background:#1e7d46;color:#fff}.st.failed{background:#b02a2a;color:#fff}.st.parked,.st.retrying{background:#8a5a00;color:#fff}#liveLogs{max-height:26vh;background:#11162c;border-radius:10px;padding:10px}</style></head>
<body><header><strong>Jarvis Browser-Test Console</strong><span class="note">Owner: ${email.replace(/</g, "&lt;")} \xB7 workflow test surface \u2014 phone-only cheezein (Accessibility/mic/HUD) yahan nahi chalti</span></header>
<main>
<section class="card"><h3>Chat sections</h3><div id="sections"></div><input id="newTitle" placeholder="Naye section ka naam"><button id="newSec">+ Section banao</button><p class="note">Section auto-create nahi hota. Har section ki memory alag.</p>
<h3>Logs</h3><label class="note">From <input type="datetime-local" id="logFrom"></label><label class="note">To <input type="datetime-local" id="logTo"></label><button id="logBtn">Logs dekho</button> <button id="logExp">Export (.txt)</button><pre id="logs"></pre></section>
<section>
<div class="card"><h3>Backend Live View \u2014 Jarvis abhi kya kar raha hai</h3><p class="note" id="liveRun">Current task: \u2014</p><div class="agents" id="liveAgents"></div><h4>Live backend logs (har 1s poll)</h4><pre id="liveLogs">(section chuno, phir kaam bolo \u2014 backend ke steps yahan live dikhenge)</pre><p class="note" id="livePending"></p></div>
<div class="card"><h3 id="curTitle">Section chuno</h3><div id="chat"></div><input id="text" placeholder="Kaam bolo \u2014 jaise: Flow99 login karo / website banao chai dukaan / https://example.com scrape karo"><button id="send">Bhejo</button> <span class="note" id="plan"></span></div>
<div class="card"><h3>Website preview</h3><iframe id="preview" title="preview"></iframe><p class="note" id="siteLink"></p></div>
<div class="card"><h3>Scraping tool</h3><input id="scrapeUrl" placeholder="https://example.com"><button id="scrapeBtn">Scrape karo</button><pre id="scrapeOut"></pre></div>
<div class="card"><h3>Team / fail test</h3><input id="teamTask" placeholder="Team task \u2014 jaise: research karke compare karo"><select id="failMode"><option value="">Normal</option><option value="timeout">Fail: timeout</option><option value="quota">Fail: quota</option><option value="network">Fail: network</option><option value="worker_fail">Fail: worker crash</option></select><button id="teamBtn">Team chalao</button><pre id="teamOut"></pre></div>
</section></main>
<script>
let cur=null,liveCursor=0,liveLines=[];const $=id=>document.getElementById(id);const esc=s=>String(s??'').replace(/</g,'&lt;');
async function pollLive(){try{const d=await api('/api/test/live?since='+liveCursor+(cur?'&section_id='+cur:''));if(!d.ok)return;liveCursor=d.cursor;const c=d.current;$('liveRun').textContent=c?('Current task: '+c.task+' \xB7 intent='+c.intent+' \xB7 state='+c.state+' \xB7 '+c.detail):'Current task: koi run nahi hua';$('liveAgents').innerHTML=d.agents.map(a=>'<div class="agent"><b>'+esc(a.agent)+'</b><span class="st '+esc(a.status)+'">'+esc(a.status)+'</span><div class="note">'+esc(a.detail)+'</div></div>').join('');for(const l of d.logs)liveLines.push(new Date(l.created_at).toLocaleTimeString()+' ['+l.actor+'] '+l.event+': '+l.detail);if(liveLines.length>300)liveLines=liveLines.slice(-300);if(liveLines.length){$('liveLogs').textContent=liveLines.join('\\n');$('liveLogs').scrollTop=1e9}$('livePending').textContent='Pending: '+(d.pending?d.pending.label+' ('+d.pending.reason+')':'koi nahi')+' \xB7 Memory: '+JSON.stringify(d.memory)}catch(e){}}
setInterval(pollLive,1000);
async function api(p,m,b){const r=await fetch(p,{method:m||'GET',headers:{'Content-Type':'application/json'},body:b?JSON.stringify(b):undefined});return r.json()}
async function loadSections(){const d=await api('/api/test/sections');$('sections').innerHTML=d.sections.map(s=>'<button class="sec'+(s.id===cur?' on':'')+'" data-id="'+s.id+'">'+s.title.replace(/</g,'&lt;')+'</button>').join('')||'<p class="note">Koi section nahi \u2014 pehle banao.</p>';document.querySelectorAll('.sec').forEach(b=>b.onclick=()=>openSec(b.dataset.id))}
async function openSec(id){cur=id;liveCursor=0;liveLines=[];pollLive();const d=await api('/api/test/sections/'+id);$('curTitle').textContent=d.section.title;$('chat').innerHTML=d.messages.map(m=>'<div class="msg '+m.role+'">'+m.text.replace(/</g,'&lt;')+'</div>').join('');loadSections()}
$('newSec').onclick=async()=>{const d=await api('/api/test/sections','POST',{title:$('newTitle').value});$('newTitle').value='';await loadSections();openSec(d.section.id)};
$('send').onclick=async()=>{if(!cur){alert('Pehle section chuno ya banao');return}const text=$('text').value;$('text').value='';$('chat').innerHTML+='<div class="msg user">'+text.replace(/</g,'&lt;')+'</div>';const d=await api('/api/test/chat','POST',{section_id:cur,text});$('chat').innerHTML+='<div class="msg jarvis">'+(d.reply||d.error).replace(/</g,'&lt;')+'</div>';$('plan').textContent='Intent: '+d.intent+' \xB7 Plan: '+(d.plan||[]).join(' > ');if(d.siteId){$('preview').src='/api/test/site/'+d.siteId;$('siteLink').textContent='Share/preview link (owner-only): /api/test/site/'+d.siteId}if(d.scrape)$('scrapeOut').textContent=JSON.stringify(d.scrape,null,2);loadLogs()};
$('scrapeBtn').onclick=async()=>{const d=await api('/api/test/scrape','POST',{url:$('scrapeUrl').value,section_id:cur||'console'});$('scrapeOut').textContent=JSON.stringify(d.scrape,null,2)};
$('teamBtn').onclick=async()=>{if(!cur){alert('Pehle section chuno');return}const d=await api('/api/test/team','POST',{section_id:cur,task:$('teamTask').value,fail_mode:$('failMode').value||undefined});$('teamOut').textContent=(d.summary||d.error)+'\\n\\n'+JSON.stringify(d.results,null,2);loadLogs()};
function range(){const f=$('logFrom').value?new Date($('logFrom').value).getTime():0;const t=$('logTo').value?new Date($('logTo').value).getTime():Date.now();return 'from='+f+'&to='+t+(cur?'&section_id='+cur:'')}
async function loadLogs(){const d=await api('/api/test/logs?'+range());$('logs').textContent=(d.logs||[]).map(l=>new Date(l.created_at).toLocaleTimeString()+' ['+l.actor+'] '+l.event+': '+l.detail).join('\\n')||'(khali)'}
$('logBtn').onclick=loadLogs;$('logExp').onclick=()=>{window.location='/api/test/logs?format=text&'+range()};
loadSections();
<\/script></body></html>`;
}

// src/web-jarvis.ts
var WEB_KINDS = [
  "goal",
  "tracking",
  "feed",
  "idea",
  "library",
  "memory",
  "people",
  "automation",
  "automation_run",
  "trained",
  "space",
  "creator",
  "cafe_case",
  "common_case",
  "triage"
];
var uid2 = (p) => `${p}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 9)}`;
var json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { "Content-Type": "application/json" } });
var clean = (v, max = 2e3) => redactSecrets(String(v ?? "")).slice(0, max);
async function ensureWebTables(db) {
  await db.prepare(
    "CREATE TABLE IF NOT EXISTS web_items (id TEXT PRIMARY KEY, kind TEXT, title TEXT, body TEXT, status TEXT, meta TEXT, created_at INTEGER, updated_at INTEGER)"
  ).bind().run();
}
async function listItems(db, kind) {
  const r = await db.prepare(
    "SELECT id, kind, title, body, status, meta, created_at, updated_at FROM web_items WHERE kind = ? ORDER BY created_at DESC LIMIT 200"
  ).bind(kind).all();
  return r.results ?? [];
}
async function addItem(db, kind, title, body, status, meta = "") {
  const id = uid2(kind.slice(0, 4));
  const t = Date.now();
  await db.prepare(
    "INSERT INTO web_items (id, kind, title, body, status, meta, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)"
  ).bind(id, kind, clean(title, 300), clean(body, 4e3), clean(status, 60) || "open", clean(meta, 1e3), t, t).run();
  return { id, kind, title: clean(title, 300), body: clean(body, 4e3), status: clean(status, 60) || "open", meta: clean(meta, 1e3), created_at: t, updated_at: t };
}
var CAFE_SERVICES = [
  { id: "caste", name: "Caste certificate (jati praman patra)", docs: "Aadhaar, photo, parivar ka purana certificate/ration card", otp: true, inPerson: false },
  { id: "income", name: "Income certificate (aay praman patra)", docs: "Aadhaar, photo, aay ka saboot", otp: true, inPerson: false },
  { id: "residence", name: "Residence/domicile certificate", docs: "Aadhaar, photo, bijli bill/voter id", otp: true, inPerson: false },
  { id: "scholarship", name: "Scholarship (NSP/state)", docs: "Marksheet, bank passbook, caste/income certificate, photo", otp: true, inPerson: false },
  { id: "passport", name: "Passport apply/renew", docs: "Aadhaar, janm saboot, address saboot", otp: true, inPerson: true },
  { id: "driving-licence", name: "Driving licence (learner/permanent)", docs: "Aadhaar, photo, learner licence (permanent ke liye)", otp: true, inPerson: true },
  { id: "pan", name: "PAN card naya/correction", docs: "Aadhaar, photo, signature", otp: true, inPerson: false },
  { id: "voter", name: "Voter ID naya/correction", docs: "Aadhaar, photo, address saboot", otp: true, inPerson: false },
  { id: "ration", name: "Ration card", docs: "Parivar ke Aadhaar, photo, income saboot", otp: true, inPerson: false },
  { id: "exam-form", name: "Exam/job form bharna", docs: "Photo, signature, marksheet, certificate", otp: true, inPerson: false }
];
var COMMON_TYPES = [
  { id: "train", name: "Train ticket / PNR track", gate: "Booking payment-gate tak taiyaar, paisa human" },
  { id: "flight", name: "Flight ticket", gate: "Payment-gate tak, paisa human" },
  { id: "bus", name: "Bus ticket", gate: "Payment-gate tak, paisa human" },
  { id: "hotel", name: "Hotel booking", gate: "Payment-gate tak, paisa human" },
  { id: "shopping", name: "Shopping compare", gate: "Order/payment human" },
  { id: "vehicle", name: "Vehicle detail number se", gate: "Sirf masked owner info, pura personal data nahi" },
  { id: "result", name: "Exam result", gate: "Roll number human dega, OTP nahi" },
  { id: "jobs", name: "Jobs dhoondhna", gate: "Apply human confirm karega" },
  { id: "nearby", name: "Nearby places", gate: "Location browser se, permission human" },
  { id: "daily-money", name: "Daily money / kharcha", gate: "Paisa bhejna kabhi nahi, sirf hisaab" }
];
function classifyTriage(raw) {
  const t = raw.toLowerCase();
  const redacted = redactSecrets(raw).slice(0, 500);
  if (/(otp|verification code|one.time)/.test(t))
    return { category: "otp", priority: "high", action: "OTP hai \u2014 value kahin store/log nahi ki. Jahan manga hai wahi khud daaliye, kisi ko mat bataiye.", redacted };
  if (/(payment|upi|debited|credited|rs\.?|₹|transaction)/.test(t))
    return { category: "paisa", priority: "high", action: "Paisa wala message \u2014 amount khud check kijiye, Jarvis paisa nahi bhejta.", redacted };
  if (/(delivery|shipped|out for delivery|order)/.test(t))
    return { category: "delivery", priority: "medium", action: "Delivery update \u2014 Tracking me daal diya ja sakta hai.", redacted };
  if (/(meeting|call|reminder|appointment)/.test(t))
    return { category: "reminder", priority: "medium", action: "Reminder lagta hai \u2014 Goals/Tracking me note kar sakte hain.", redacted };
  if (/(offer|sale|discount|% off|win|lottery|prize)/.test(t))
    return { category: "promo/spam", priority: "low", action: "Promo/spam lagta hai \u2014 ignore karna sahi rahega, link mat kholiye.", redacted };
  return { category: "aam", priority: "low", action: "Aam message \u2014 khaas action nahi dikha.", redacted };
}
function makeCaption(topic, platform) {
  const base = clean(topic, 200) || "aaj ka kaam";
  const tags = ["#Jarvis", "#India", platform === "youtube" ? "#Shorts" : "#Reels", "#Hinglish"];
  return {
    caption: `${base} \u2014 pura kaam, bina ruke. Jarvis ke saath har step saaf: plan, kaam, saboot.`,
    hashtags: tags
  };
}
async function askLlm(text, opts) {
  if (!opts.groqKey)
    return { ok: false, reason: "Web Jarvis me LLM key judi nahi hai (hub FOUNDER_GROQ_KEY set nahi) \u2014 isliye aam sawal ka jawab guess nahi karunga. Workflow wale kaam (website, scraping, news, team, cafe, booking-gate) bina LLM chalte hain." };
  const fetchFn = opts.fetchFn ?? fetch;
  try {
    const r = await fetchFn("https://api.groq.com/openai/v1/chat/completions", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${opts.groqKey}`,
        // Cloudflare edge bot-UA block (1010) guard — AGENTS.md rule.
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120.0 Safari/537.36"
      },
      body: JSON.stringify({
        model: "openai/gpt-oss-120b",
        messages: [
          { role: "system", content: "Tum Jarvis ho. Hinglish me natural human jaise jawab do. Sirf jawab/result bolo, process filler (ho raha hai, main soch raha hun) kabhi nahi. Paisa/OTP/captcha human ke haath \u2014 khud karne ka dawa kabhi nahi." },
          { role: "user", content: clean(text, 2e3) }
        ],
        max_tokens: 600
      })
    });
    if (!r.ok) return { ok: false, reason: `LLM ne HTTP ${r.status} diya \u2014 jawab nahi bana, guess nahi karunga.` };
    const d = await r.json();
    const reply = d.choices?.[0]?.message?.content?.trim();
    if (!reply) return { ok: false, reason: "LLM se khali jawab aaya \u2014 guess nahi karunga." };
    return { ok: true, reply: redactSecrets(reply).slice(0, 3e3), model: "groq openai/gpt-oss-120b" };
  } catch (e) {
    return { ok: false, reason: `LLM network fail: ${e instanceof Error ? e.message : "unknown"}` };
  }
}
async function handleJarvisApi(db, path, method, url, body, opts = {}) {
  await ensureWebTables(db);
  if (path === "/api/jarvis/status" && method === "GET") {
    const counts = {};
    for (const k of WEB_KINDS) counts[k] = (await listItems(db, k)).length;
    let skills = 0;
    try {
      const r = await db.prepare("SELECT id FROM skill_catalog ORDER BY created_at ASC LIMIT 500").bind().all();
      skills = (r.results ?? []).length;
    } catch {
      skills = 0;
    }
    return json({
      ok: true,
      counts,
      skills,
      model: {
        web_workflow: "deterministic engine (test-console) \u2014 quota-free, repeatable",
        web_llm: opts.groqKey ? "Groq openai/gpt-oss-120b (hub founder key set hai)" : "LLM key judi nahi \u2014 aam sawal par saaf mana, guess nahi",
        groq_key_set: !!opts.groqKey,
        apk: "BYOK Gemini gemini-3.5-flash-lite \u2192 gemini-3.1-flash-lite \u2192 Groq openai/gpt-oss-120b"
      },
      voice: {
        web_tts: "browser speechSynthesis (hi-IN voice mile to wahi) \u2014 Swara NAHI hai",
        web_stt: "browser SpeechRecognition (Chrome/Edge), manual button, auto-start kabhi nahi",
        apk: "Swara TTS (Edge hi-IN-SwaraNeural) + Android SpeechRecognizer mic"
      },
      phone_only: ["Accessibility actions", "Shizuku shell", "HUD overlay dusre apps par", "asal notifications/call", "battery/keep-alive", "app WebView sign-in/cookies", "AI Mode hidden browser"]
    });
  }
  if (path === "/api/jarvis/items" && method === "GET") {
    const kind = url.searchParams.get("kind") ?? "";
    if (!WEB_KINDS.includes(kind)) return json({ ok: false, error: "kind galat hai" }, 400);
    return json({ ok: true, items: await listItems(db, kind) });
  }
  if (path === "/api/jarvis/items" && method === "POST") {
    const kind = String(body.kind ?? "");
    if (!WEB_KINDS.includes(kind)) return json({ ok: false, error: "kind galat hai" }, 400);
    if (!String(body.title ?? "").trim()) return json({ ok: false, error: "title chahiye" }, 400);
    const item = await addItem(db, kind, String(body.title), String(body.body ?? ""), String(body.status ?? "open"), String(body.meta ?? ""));
    return json({ ok: true, item });
  }
  if (path === "/api/jarvis/items/update" && method === "POST") {
    const id = String(body.id ?? "");
    if (!id) return json({ ok: false, error: "id chahiye" }, 400);
    await db.prepare("UPDATE web_items SET title = ?, body = ?, status = ?, updated_at = ? WHERE id = ?").bind(clean(body.title, 300), clean(body.body, 4e3), clean(body.status, 60) || "open", Date.now(), id).run();
    return json({ ok: true });
  }
  if (path === "/api/jarvis/items/delete" && method === "POST") {
    const id = String(body.id ?? "");
    if (!id) return json({ ok: false, error: "id chahiye" }, 400);
    await db.prepare("DELETE FROM web_items WHERE id = ?").bind(id).run();
    return json({ ok: true });
  }
  if (path === "/api/jarvis/triage" && method === "POST") {
    const text = String(body.text ?? "");
    if (!text.trim()) return json({ ok: false, error: "text chahiye" }, 400);
    const r = classifyTriage(text);
    const item = await addItem(db, "triage", `${r.category} \xB7 ${r.priority}`, `${r.redacted}
\u2192 ${r.action}`, r.priority);
    return json({ ok: true, triage: r, item });
  }
  if (path === "/api/jarvis/creator" && method === "POST") {
    const c = makeCaption(String(body.topic ?? ""), String(body.platform ?? "instagram"));
    const item = await addItem(db, "creator", clean(body.topic, 200) || "caption", `${c.caption}
${c.hashtags.join(" ")}`, "ready", String(body.platform ?? ""));
    return json({ ok: true, ...c, item, note: "Template-based caption hai (LLM nahi) \u2014 label saaf." });
  }
  if (path === "/api/jarvis/cafe" && method === "GET") return json({ ok: true, services: CAFE_SERVICES });
  if (path === "/api/jarvis/cafe/case" && method === "POST") {
    const svc = CAFE_SERVICES.find((s) => s.id === String(body.service ?? ""));
    if (!svc) return json({ ok: false, error: "service chuno" }, 400);
    const checklist = [
      `Documents taiyaar: ${svc.docs}`,
      svc.otp ? "OTP aayega \u2014 human khud daalega, Jarvis value store nahi karta" : "OTP nahi lagega",
      svc.inPerson ? "In-person jana padega (appointment/centre) \u2014 pehle se bata diya" : "Online ho sakta hai",
      "Fees/payment human karega \u2014 Jarvis paisa nahi bhejta",
      `Details: ${clean(body.details, 500) || "(abhi nahi di)"}`
    ];
    const item = await addItem(db, "cafe_case", svc.name, checklist.join("\n"), "intake");
    return json({ ok: true, service: svc, checklist, item });
  }
  if (path === "/api/jarvis/common" && method === "GET") return json({ ok: true, types: COMMON_TYPES });
  if (path === "/api/jarvis/common/case" && method === "POST") {
    const ty = COMMON_TYPES.find((s) => s.id === String(body.type ?? ""));
    if (!ty) return json({ ok: false, error: "type chuno" }, 400);
    const steps = [
      `Kaam: ${ty.name}`,
      `Details: ${clean(body.details, 500) || "(details chahiye \u2014 kahan se kahan, tareekh, kitne log)"}`,
      `Gate: ${ty.gate}`,
      "Asal booking/order site par human confirm karega; Jarvis taiyaari + gate tak le jata hai, fake booking kabhi nahi dikhata."
    ];
    const item = await addItem(db, "common_case", ty.name, steps.join("\n"), "prepare");
    return json({ ok: true, type: ty, steps, item });
  }
  if (path === "/api/jarvis/skills" && method === "GET") {
    const q = (url.searchParams.get("q") ?? "").toLowerCase();
    try {
      const r = await db.prepare("SELECT id, name, description, category, tier FROM skill_catalog ORDER BY created_at ASC LIMIT 500").bind().all();
      const all = r.results ?? [];
      const skills = q ? all.filter((s) => JSON.stringify(s).toLowerCase().includes(q)) : all;
      return json({ ok: true, skills, count: skills.length, total: all.length });
    } catch {
      return json({ ok: true, skills: [], count: 0, total: 0, note: "skill_catalog table is environment me nahi hai" });
    }
  }
  if (path === "/api/jarvis/automation/run" && method === "POST") {
    const id = String(body.id ?? "");
    const autos = await listItems(db, "automation");
    const auto = autos.find((a) => a.id === id);
    if (!auto) return json({ ok: false, error: "automation nahi mila" }, 404);
    const run = await addItem(
      db,
      "automation_run",
      `Run: ${String(auto.title)}`,
      `Trigger: ${String(auto.meta || "manual")}
Kaam: ${String(auto.body || "")}
Natija: web run record ho gaya. Asal phone trigger (place/WiFi/battery/notification) phone par chalega \u2014 web me uska mock nahi.`,
      "done"
    );
    await db.prepare("UPDATE web_items SET status = ?, updated_at = ? WHERE id = ?").bind("last-run-done", Date.now(), id).run();
    return json({ ok: true, run });
  }
  if (path === "/api/jarvis/backup" && method === "GET") {
    const items = [];
    for (const k of WEB_KINDS) items.push(...await listItems(db, k));
    return json({ ok: true, exported_at: (/* @__PURE__ */ new Date()).toISOString(), count: items.length, items });
  }
  if (path === "/api/jarvis/backup/import" && method === "POST") {
    const arr = Array.isArray(body.items) ? body.items : [];
    let imported = 0;
    for (const raw of arr.slice(0, 500)) {
      const it = raw;
      const kind = String(it.kind ?? "");
      if (!WEB_KINDS.includes(kind) || !String(it.title ?? "").trim()) continue;
      await addItem(db, kind, String(it.title), String(it.body ?? ""), String(it.status ?? "open"), String(it.meta ?? ""));
      imported++;
    }
    return json({ ok: true, imported });
  }
  if (path === "/api/jarvis/ask" && method === "POST") {
    const text = String(body.text ?? "");
    if (!text.trim()) return json({ ok: false, error: "text chahiye" }, 400);
    const r = await askLlm(text, opts);
    return json({ ok: r.ok, reply: r.reply, model: r.model, reason: r.reason });
  }
  return json({ ok: false, error: "not_found" }, 404);
}
function jarvisPage(email) {
  return `<!DOCTYPE html><html lang="hi"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Jarvis Web \u2014 Pura App</title><style>
*{box-sizing:border-box}body{margin:0;font-family:system-ui,sans-serif;background:#160a0e;color:#f5e9ec}
header{padding:14px 18px;background:#3d0a18;display:flex;gap:12px;align-items:center;flex-wrap:wrap}
header h1{font-size:20px;margin:0}.note{color:#d8a7b4;font-size:13px}
nav{display:flex;gap:6px;flex-wrap:wrap;padding:10px 18px;background:#24060f;position:sticky;top:0;z-index:5}
nav button{background:#4a1020;color:#f5e9ec;border:1px solid #7a2438;border-radius:20px;padding:6px 12px;cursor:pointer}
nav button.on{background:#a4133c}
main{padding:16px 18px;max-width:1100px;margin:auto}
section{display:none}section.on{display:block}
.card{background:#2a0d16;border:1px solid #5c1a2c;border-radius:12px;padding:14px;margin:12px 0}
input,textarea,select{background:#1c0810;color:#f5e9ec;border:1px solid #7a2438;border-radius:8px;padding:9px;width:100%;margin:4px 0}
button.act{background:#a4133c;color:#fff;border:0;border-radius:8px;padding:9px 16px;cursor:pointer;margin:4px 4px 4px 0}
button.ghost{background:transparent;color:#f5e9ec;border:1px solid #7a2438;border-radius:8px;padding:8px 12px;cursor:pointer;margin:4px}
.msg{padding:9px 12px;border-radius:12px;margin:6px 0;max-width:85%;white-space:pre-wrap}
.msg.user{background:#5c1a2c;margin-left:auto}.msg.jarvis{background:#33121e;border:1px solid #7a2438}
.item{border:1px solid #5c1a2c;border-radius:10px;padding:10px;margin:8px 0;white-space:pre-wrap}
.item b{color:#ffb3c6}.tag{font-size:11px;background:#5c1a2c;border-radius:10px;padding:2px 8px}
pre{white-space:pre-wrap;background:#1c0810;padding:10px;border-radius:8px;max-height:320px;overflow:auto}
.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:10px}
.stat{background:#33121e;border-radius:10px;padding:12px;text-align:center}.stat b{font-size:24px;display:block}
#hud{position:fixed;right:18px;bottom:18px;width:56px;height:56px;border-radius:50%;background:#a4133c;color:#fff;
 display:flex;align-items:center;justify-content:center;cursor:pointer;z-index:50;font-weight:700;box-shadow:0 4px 18px #000}
#hud.open{width:300px;height:auto;border-radius:16px;padding:14px;display:block;cursor:default}
body.lite nav,body.lite .litehide{display:none}
a{color:#ff8fab}
</style></head><body>
<header><h1>Jarvis Web \u2014 Pura App</h1><span class="note">Owner: ${email.replace(/</g, "&lt;")} \xB7 APK ka pura workflow web me \xB7 phone-only cheezein label ke saath</span>
<label class="note"><input type="checkbox" id="speakToggle" checked style="width:auto"> Bolna (browser TTS)</label>
<button class="ghost" id="stopSpeak">Awaaz roko</button>
<button class="ghost" id="liteToggle">Lite mode</button></header>
<nav id="nav"></nav>
<main>
<section id="sec-home"><h2>Jarvis Home</h2><div class="grid" id="stats"></div>
<div class="card"><h3>Model / Awaaz \u2014 sach</h3><pre id="statusOut">load ho raha\u2026</pre></div>
<div class="card litehide"><h3>Quick links</h3>
<a href="/test">Test console</a> \xB7 <a href="/admin">Admin</a> \xB7 <a href="/licence/dashboard">Licence/Billing</a> \xB7
<a href="/pricing">Pricing</a> \xB7 <a href="/download">APK Download</a> \xB7 <a href="/support">Support</a></div>
<div class="card"><h3>Phone-only (web me mock nahi)</h3><p class="note" id="phoneOnly"></p></div></section>

<section id="sec-command"><h2>Command</h2>
<div class="card"><input id="newTitle" placeholder="Naye section ka naam (auto-create nahi hota)">
<button class="act" id="newSec">Section banao</button><div id="sections"></div>
<h3 id="curTitle">Section chuno</h3><div id="chat"></div>
<textarea id="text" rows="2" placeholder="Jarvis ko bolo\u2026 jaise: website banao chai dukaan ke liye / aaj ki badi news / Flow99 login karo"></textarea>
<button class="act" id="send">Bhejo</button>
<button class="ghost" id="micBtn">\u{1F399} Mic se bolo (browser)</button>
<span class="note" id="micNote">Mic manual hai, auto-start kabhi nahi. Browser TTS Swara nahi hai.</span>
<p class="note" id="plan"></p></div>
<div class="card litehide"><h3>Backend Live View</h3><pre id="liveOut">\u2014</pre></div></section>

<section id="sec-team"><h2>Subagent Team</h2><div class="card">
<p class="note">Planner \xB7 Browser \xB7 Research \xB7 Builder \xB7 Keeper (memory se jawab) \xB7 Supervisor (atka kaam aage) \xB7 Checker. Background discuss Logs me, chat me sirf final.</p>
<input id="teamTask" placeholder="Team ko kaam do\u2026"><button class="act" id="teamBtn">Team chalao</button>
<pre id="teamOut"></pre></div></section>

<section id="sec-cafe"><h2>Jarvis Cafe (all-India pattern)</h2><div class="card">
<select id="cafeSvc"></select><textarea id="cafeDetails" placeholder="Details (naam, state, kya chahiye) \u2014 OTP/password yahan kabhi mat likho"></textarea>
<button class="act" id="cafeBtn">Case banao + checklist</button><pre id="cafeOut"></pre></div>
<div data-kind="cafe_case"></div></section>

<section id="sec-common"><h2>Common Services</h2><div class="card">
<select id="commonType"></select><textarea id="commonDetails" placeholder="Details: kahan se kahan, tareekh, kitne log\u2026"></textarea>
<button class="act" id="commonBtn">Taiyaari karo (payment-gate tak)</button><pre id="commonOut"></pre></div>
<div data-kind="common_case"></div></section>

<section id="sec-website"><h2>Website Builder</h2><div class="card">
<input id="siteBrief" placeholder="Kis ke liye website? jaise chai dukaan">
<button class="act" id="siteBtn">Plan \u2192 Preview banao</button>
<p class="note" id="siteLink"></p><iframe id="preview" style="width:100%;height:380px;border:1px solid #7a2438;border-radius:10px;background:#fff"></iframe></div></section>

<section id="sec-scrape"><h2>Scraping</h2><div class="card">
<input id="scrapeUrl" placeholder="https://example.com"><button class="act" id="scrapeBtn">Data nikalo (robots respect)</button>
<pre id="scrapeOut"></pre></div></section>

<section id="sec-triage"><h2>Triage</h2><div class="card">
<p class="note">Asal notification phone par aati hai \u{1F4F1} \u2014 yahan text paste karke classify karo. OTP value store/log nahi hoti.</p>
<textarea id="triageText" placeholder="Notification/WhatsApp text paste karo"></textarea>
<button class="act" id="triageBtn">Triage karo</button><pre id="triageOut"></pre></div>
<div data-kind="triage"></div></section>

<section id="sec-creator"><h2>Creator</h2><div class="card">
<input id="creatorTopic" placeholder="Video/post ka topic">
<select id="creatorPlatform"><option value="instagram">Instagram Reel</option><option value="youtube">YouTube Shorts</option></select>
<button class="act" id="creatorBtn">Caption banao</button><pre id="creatorOut"></pre></div>
<div data-kind="creator"></div></section>

<section id="sec-skills"><h2>Skills (zero-install catalogue)</h2><div class="card">
<input id="skillQ" placeholder="Skill dhoondho\u2026"><button class="act" id="skillBtn">Dhoondho</button>
<p class="note" id="skillCount"></p><div id="skillList"></div></div></section>

<section id="sec-logs"><h2>Logs</h2><div class="card">
<input id="logQ" placeholder="Search/filter\u2026"><button class="act" id="logBtn">Logs dekho</button>
<button class="ghost" id="logExp">Export .txt</button><pre id="logs"></pre></div></section>

<section id="sec-backup"><h2>Backup / Restore</h2><div class="card">
<button class="act" id="backupBtn">Web data export (JSON)</button>
<textarea id="backupText" rows="6" placeholder="Export yahan aayega / import ke liye JSON paste karo"></textarea>
<button class="ghost" id="importBtn">Import karo</button><p class="note" id="backupNote"></p></div></section>

<section id="sec-update"><h2>Self-Update / First-Run</h2><div class="card">
<button class="act" id="updateBtn">APK update check karo</button><pre id="updateOut"></pre></div>
<div class="card"><h3>First-run onboarding</h3>
<input id="obName" placeholder="Aapka naam"><input id="obGoal" placeholder="Pehla goal">
<select id="obVoice"><option>Bolna ON (browser TTS)</option><option>Bolna OFF</option></select>
<button class="act" id="obBtn">Save karo</button><p class="note" id="obNote"></p></div></section>

<section id="sec-mcp"><h2>MCP / Tools / Spaces-Connectors sach</h2><div class="card"><pre id="mcpOut"></pre></div>
<div data-kind="space"></div></section>
</main>
<div id="hud" title="HUD">J</div>
<script>
var $=function(id){return document.getElementById(id)};
function esc(s){return String(s==null?'':s).replace(/&/g,'&amp;').replace(/</g,'&lt;')}
async function api(p,m,b){var r=await fetch(p,{method:m||'GET',headers:{'Content-Type':'application/json'},body:b?JSON.stringify(b):undefined});return r.json()}
// ---- bolna: browser TTS (Swara nahi), sirf jawab bolta hai ----
function speak(text){if(!$('speakToggle').checked||!window.speechSynthesis)return;
 speechSynthesis.cancel();var u=new SpeechSynthesisUtterance(String(text).slice(0,600));u.lang='hi-IN';
 var v=speechSynthesis.getVoices().filter(function(x){return x.lang&&x.lang.indexOf('hi')===0})[0];if(v)u.voice=v;
 speechSynthesis.speak(u)}
$('stopSpeak').onclick=function(){if(window.speechSynthesis)speechSynthesis.cancel()};
// ---- sunna: browser STT, manual button hi ----
$('micBtn').onclick=function(){var SR=window.SpeechRecognition||window.webkitSpeechRecognition;
 if(!SR){$('micNote').textContent='Is browser me SpeechRecognition nahi hai \u2014 Chrome/Edge me chalega. Phone par asal mic hai.';return}
 var rec=new SR();rec.lang='hi-IN';rec.interimResults=false;
 rec.onresult=function(e){$('text').value=e.results[0][0].transcript};
 rec.onerror=function(e){$('micNote').textContent='Mic error: '+e.error};
 rec.start();$('micNote').textContent='Sun raha hoon\u2026 bolo'};
$('liteToggle').onclick=function(){document.body.classList.toggle('lite')};
// ---- sections nav + generic CRUD sections ----
var CRUD=[['goal','Goals'],['tracking','Tracking'],['feed','Feed / Daily Brief'],['idea','Ideas'],
 ['library','Library'],['memory','Memory UI'],['people','People'],['automation','Automation'],
 ['trained','Trained']];
var NAV=[['home','Home'],['command','Command'],['team','Team'],['cafe','Cafe'],['common','Common'],
 ['website','Website'],['scrape','Scraping'],['triage','Triage'],['creator','Creator'],['skills','Skills'],
 ['logs','Logs'],['backup','Backup'],['update','Update/First-run'],['mcp','MCP/Spaces']];
CRUD.forEach(function(c){NAV.splice(3,0,[c[0],c[1]])});
var main=document.querySelector('main');
CRUD.forEach(function(c){var s=document.createElement('section');s.id='sec-'+c[0];
 s.innerHTML='<h2>'+c[1]+'</h2><div class="card"><input id="t-'+c[0]+'" placeholder="Title">'
 +'<textarea id="b-'+c[0]+'" placeholder="Details'+(c[0]==='memory'?' \u2014 kya yaad hai aur kyun (why)':'')
 +(c[0]==='automation'?' \u2014 kaam kya hai':'')+(c[0]==='trained'?' \u2014 pattern/doc (personal details nahi)':'')+'"></textarea>'
 +(c[0]==='automation'?'<input id="m-automation" placeholder="Trigger: manual / time / webhook (place-WiFi-battery phone par)">':'')
 +'<button class="act" data-add="'+c[0]+'">Add karo</button></div><div data-kind="'+c[0]+'"></div>';
 main.appendChild(s)});
function show(id){document.querySelectorAll('main section').forEach(function(s){s.classList.toggle('on',s.id==='sec-'+id)});
 document.querySelectorAll('#nav button').forEach(function(b){b.classList.toggle('on',b.dataset.id===id)});
 if(id==='home')loadStatus();if(id==='skills')loadSkills('');if(id==='mcp')loadMcp()}
NAV.forEach(function(n){var b=document.createElement('button');b.textContent=n[1];b.dataset.id=n[0];
 b.onclick=function(){show(n[0])};$('nav').appendChild(b)});
async function loadKind(kind){var d=await api('/api/jarvis/items?kind='+kind);
 document.querySelectorAll('[data-kind="'+kind+'"]').forEach(function(box){
  box.innerHTML=(d.items||[]).map(function(it){return '<div class="item"><b>'+esc(it.title)+'</b> <span class="tag">'+esc(it.status)+'</span>'
   +(it.meta?' <span class="tag">'+esc(it.meta)+'</span>':'')+'<div>'+esc(it.body)+'</div>'
   +(kind==='automation'?'<button class="ghost" data-run="'+it.id+'">Run now</button>':'')
   +'<button class="ghost" data-done="'+it.id+'" data-kind2="'+kind+'">Done</button>'
   +'<button class="ghost" data-del="'+it.id+'" data-kind2="'+kind+'">Delete</button></div>'}).join('')||'<p class="note">Khali hai.</p>'});
 bindItemButtons()}
function bindItemButtons(){
 document.querySelectorAll('[data-del]').forEach(function(b){b.onclick=async function(){
  await api('/api/jarvis/items/delete','POST',{id:b.dataset.del});loadKind(b.dataset.kind2)}});
 document.querySelectorAll('[data-done]').forEach(function(b){b.onclick=async function(){
  var d=await api('/api/jarvis/items?kind='+b.dataset.kind2);var it=(d.items||[]).filter(function(x){return x.id===b.dataset.done})[0];
  if(it)await api('/api/jarvis/items/update','POST',{id:it.id,title:it.title,body:it.body,status:'done'});
  loadKind(b.dataset.kind2)}});
 document.querySelectorAll('[data-run]').forEach(function(b){b.onclick=async function(){
  var d=await api('/api/jarvis/automation/run','POST',{id:b.dataset.run});
  alert(d.ok?'Automation run record ho gaya':'Run fail');loadKind('automation')}})}
document.querySelectorAll('[data-add]').forEach(function(b){b.onclick=async function(){var k=b.dataset.add;
 var meta=k==='automation'?$('m-automation').value:'';
 var d=await api('/api/jarvis/items','POST',{kind:k,title:$('t-'+k).value,body:$('b-'+k).value,meta:meta});
 if(d.ok){$('t-'+k).value='';$('b-'+k).value='';loadKind(k)}else alert(d.error)}});
// ---- home/status ----
async function loadStatus(){var d=await api('/api/jarvis/status');
 $('statusOut').textContent=JSON.stringify({model:d.model,voice:d.voice},null,2);
 $('phoneOnly').textContent=(d.phone_only||[]).join(' \xB7 ')+' \u2014 ye sab phone par asal hai, web me inka jhootha mock nahi.';
 var c=d.counts||{};$('stats').innerHTML=Object.keys(c).map(function(k){
  return '<div class="stat"><b>'+c[k]+'</b>'+k+'</div>'}).join('')
  +'<div class="stat"><b>'+d.skills+'</b>skills catalogue</div>'}
// ---- command chat (test-console engine reuse) ----
var cur=null;
async function loadSections(){var d=await api('/api/test/sections');
 $('sections').innerHTML=(d.sections||[]).map(function(s){
  return '<button class="ghost" data-sec="'+s.id+'">'+esc(s.title)+'</button>'}).join('')||'<p class="note">Koi section nahi \u2014 pehle banao (auto-create nahi hota).</p>';
 document.querySelectorAll('[data-sec]').forEach(function(b){b.onclick=function(){openSec(b.dataset.sec)}})}
async function openSec(id){cur=id;var d=await api('/api/test/sections/'+id);
 $('curTitle').textContent=d.section.title;
 $('chat').innerHTML=(d.messages||[]).map(function(m){
  return '<div class="msg '+m.role+'">'+esc(m.text)+'</div>'}).join('');pollLive()}
$('newSec').onclick=async function(){var d=await api('/api/test/sections','POST',{title:$('newTitle').value});
 $('newTitle').value='';await loadSections();if(d.section)openSec(d.section.id)};
$('send').onclick=async function(){if(!cur){alert('Pehle section chuno ya banao');return}
 var text=$('text').value;$('text').value='';
 $('chat').innerHTML+='<div class="msg user">'+esc(text)+'</div>';
 var d=await api('/api/test/chat','POST',{section_id:cur,text:text});
 var reply=d.reply||d.error||'';
 if(d.intent==='unknown'){var a=await api('/api/jarvis/ask','POST',{text:text});
  reply=a.ok?a.reply:(reply+' '+a.reason)}
 $('chat').innerHTML+='<div class="msg jarvis">'+esc(reply)+'</div>';
 $('plan').textContent='Intent: '+d.intent+' \xB7 Plan: '+(d.plan||[]).join(' > ');
 speak(reply);pollLive()};
async function pollLive(){if(!cur)return;var d=await api('/api/test/live?section_id='+cur);
 if(d.ok)$('liveOut').textContent=JSON.stringify({current:d.current,agents:d.agents,pending:d.pending},null,2)}
$('teamBtn').onclick=async function(){if(!cur){alert('Pehle Command me section chuno');show('command');return}
 var d=await api('/api/test/team','POST',{section_id:cur,task:$('teamTask').value});
 $('teamOut').textContent=(d.summary||d.error)+'

'+JSON.stringify(d.results,null,2);speak(d.summary||'')};
$('siteBtn').onclick=async function(){if(!cur){alert('Pehle Command me section chuno');show('command');return}
 var d=await api('/api/test/chat','POST',{section_id:cur,text:'website banao '+$('siteBrief').value});
 if(d.siteId){$('preview').src='/api/test/site/'+d.siteId;
  $('siteLink').textContent='Share/preview link (owner-only): /api/test/site/'+d.siteId}
 speak(d.reply||'')};
$('scrapeBtn').onclick=async function(){var d=await api('/api/test/scrape','POST',{url:$('scrapeUrl').value,section_id:cur||'console'});
 $('scrapeOut').textContent=JSON.stringify(d.scrape,null,2)};
// ---- cafe/common/triage/creator ----
async function loadCatalogues(){var c=await api('/api/jarvis/cafe');
 $('cafeSvc').innerHTML=(c.services||[]).map(function(s){return '<option value="'+s.id+'">'+esc(s.name)+'</option>'}).join('');
 var t=await api('/api/jarvis/common');
 $('commonType').innerHTML=(t.types||[]).map(function(s){return '<option value="'+s.id+'">'+esc(s.name)+'</option>'}).join('')}
$('cafeBtn').onclick=async function(){var d=await api('/api/jarvis/cafe/case','POST',
 {service:$('cafeSvc').value,details:$('cafeDetails').value});
 $('cafeOut').textContent=d.ok?(d.checklist||[]).join('
'):d.error;loadKind('cafe_case')};
$('commonBtn').onclick=async function(){var d=await api('/api/jarvis/common/case','POST',
 {type:$('commonType').value,details:$('commonDetails').value});
 $('commonOut').textContent=d.ok?(d.steps||[]).join('
'):d.error;loadKind('common_case')};
$('triageBtn').onclick=async function(){var d=await api('/api/jarvis/triage','POST',{text:$('triageText').value});
 $('triageOut').textContent=d.ok?JSON.stringify(d.triage,null,2):d.error;loadKind('triage')};
$('creatorBtn').onclick=async function(){var d=await api('/api/jarvis/creator','POST',
 {topic:$('creatorTopic').value,platform:$('creatorPlatform').value});
 $('creatorOut').textContent=d.ok?(d.caption+'
'+d.hashtags.join(' ')+'
'+d.note):d.error;loadKind('creator')};
// ---- skills/logs/backup/update/mcp ----
async function loadSkills(q){var d=await api('/api/jarvis/skills?q='+encodeURIComponent(q));
 $('skillCount').textContent='Catalogue: '+d.total+' skills \xB7 dikh rahe: '+d.count+' (zero-install, Free/Pro tier APK plan se)';
 $('skillList').innerHTML=(d.skills||[]).slice(0,100).map(function(s){
  return '<div class="item"><b>'+esc(s.name)+'</b> <span class="tag">'+esc(s.tier)+'</span> <span class="tag">'+esc(s.category)+'</span><div>'+esc(s.description)+'</div></div>'}).join('')}
$('skillBtn').onclick=function(){loadSkills($('skillQ').value)};
$('logBtn').onclick=async function(){var d=await api('/api/test/logs?from=0&to='+Date.now()+(cur?'&section_id='+cur:''));
 var q=$('logQ').value.toLowerCase();
 $('logs').textContent=(d.logs||[]).map(function(l){
  return new Date(l.created_at).toLocaleTimeString()+' ['+l.actor+'] '+l.event+': '+l.detail})
  .filter(function(x){return !q||x.toLowerCase().indexOf(q)>=0}).join('
')||'(khali)'};
$('logExp').onclick=function(){window.location='/api/test/logs?format=text&from=0&to='+Date.now()};
$('backupBtn').onclick=async function(){var d=await api('/api/jarvis/backup');
 $('backupText').value=JSON.stringify(d,null,2);$('backupNote').textContent=d.count+' items export hue.'};
$('importBtn').onclick=async function(){try{var d=JSON.parse($('backupText').value);
 var r=await api('/api/jarvis/backup/import','POST',{items:d.items||[]});
 $('backupNote').textContent=r.imported+' items import hue.'}catch(e){$('backupNote').textContent='JSON sahi nahi hai.'}};
$('updateBtn').onclick=async function(){var d=await api('/api/app/update?version_code=165');
 $('updateOut').textContent=JSON.stringify(d,null,2)};
$('obBtn').onclick=function(){localStorage.setItem('jarvis-ob',JSON.stringify(
 {name:$('obName').value,goal:$('obGoal').value,voice:$('obVoice').value}));
 $('obNote').textContent='Save ho gaya. Licence/permissions phone APK par hote hain.'};
function loadMcp(){$('mcpOut').textContent=
 'Hub tools (asal): chat sections, team, scraping, website builder, news, cafe/common intake, skills catalogue, logs, backup.
'
 +'MCP server phone/APK side hai \u2014 web me uska mock nahi, yahan hub tools asal chalte hain.
'
 +'Connectors: Gmail/Drive asal OAuth phone se juda hai; web par status sach dikhta hai, data ka jhootha dawa nahi.
'
 +'Spaces neeche banao \u2014 har space apna kaam/context rakhta hai.';loadKind('space')}
// ---- HUD web panel (overlay phone-only) ----
var hud=$('hud');
hud.onclick=function(){if(hud.classList.contains('open'))return;hud.classList.add('open');
 hud.innerHTML='<b>Jarvis HUD (web panel)</b><p class="note">Asal overlay dusre apps ke upar phone par hai \u{1F4F1}. '
 +'Yahan: circle tap \u2192 square panel, transparency slider, permission Allow / Allow all time / Deny.</p>'
 +'<input type="range" min="40" max="100" value="100" id="hudOp">'
 +'<button class="ghost">Allow</button><button class="ghost">Allow all time</button><button class="ghost">Deny</button>'
 +'<button class="act" id="hudClose">Band karo</button>';
 $('hudOp').oninput=function(){hud.style.opacity=$('hudOp').value/100};
 $('hudClose').onclick=function(e){e.stopPropagation();hud.classList.remove('open');hud.textContent='J';hud.style.opacity=1}};
loadSections();loadCatalogues();
CRUD.forEach(function(c){loadKind(c[0])});
['cafe_case','common_case','triage','creator','space'].forEach(loadKind);
show('home');
<\/script></body></html>`;
}

// src/ratelimit.ts
var RATE_LIMITS = {
  licenceVerify: { limit: 30, windowMs: 6e4 },
  licenceGenerate: { limit: 20, windowMs: 6e4 },
  licenceRelease: { limit: 30, windowMs: 6e4 },
  licenceStatus: { limit: 60, windowMs: 6e4 },
  patternsPost: { limit: 60, windowMs: 6e4 },
  patternsGet: { limit: 120, windowMs: 6e4 },
  patternsDelete: { limit: 20, windowMs: 6e4 },
  pairingInit: { limit: 10, windowMs: 6e4 },
  pairingRegister: { limit: 10, windowMs: 6e4 },
  sync: { limit: 120, windowMs: 6e4 },
  llmRoute: { limit: 60, windowMs: 6e4 },
  docs: { limit: 30, windowMs: 6e4 },
  browser: { limit: 30, windowMs: 6e4 },
  skills: { limit: 30, windowMs: 6e4 },
  memory: { limit: 60, windowMs: 6e4 },
  // Hub v49 (H2-1 /api/frames): uploads are ~200 KB each, so 30/min
  // per tenant only bites on a runaway loop — same budget as the
  // other upload-shaped routes.
  frames: { limit: 30, windowMs: 6e4 },
  // Hub v60 (vc150, B5 webhook fire/poll): 30/min per webhook/tenant.
  webhook: { limit: 30, windowMs: 6e4 },
  // Hub v61 (vc151, C19 file links): 30/min per link/tenant.
  filelinks: { limit: 30, windowMs: 6e4 },
  // Hub v62 (vc154, C18 sandbox transform): 30/min per tenant.
  sandbox: { limit: 30, windowMs: 6e4 },
  billing: { limit: 30, windowMs: 6e4 },
  billingAdmin: { limit: 30, windowMs: 6e4 },
  e2b: { limit: 30, windowMs: 6e4 },
  // D3 locked (captcha-solver DESIGN §2.2): 10/min/tenant — far above
  // the 10/day solve cap, so it only bites on a runaway loop.
  captcha_solve: { limit: 10, windowMs: 6e4 },
  googleOauthStart: { limit: 10, windowMs: 6e4 },
  googleApi: { limit: 30, windowMs: 6e4 },
  // 1.12.0 FCM: register is rare (token fetch/refresh); send is
  // internal-secret only, so 30/min only bites on a runaway trigger.
  fcm_register: { limit: 30, windowMs: 6e4 },
  fcm_send: { limit: 30, windowMs: 6e4 },
  // M-I-28 licence web (passwordless email codes): signup/login 5/h per
  // email + 10/h per IP; verify 10/10-min per email; generate 5/h/email.
  licenceWebSignup: { limit: 5, windowMs: 36e5 },
  licenceWebSignupIp: { limit: 10, windowMs: 36e5 },
  licenceWebVerify: { limit: 10, windowMs: 6e5 },
  licenceWebGenerate: { limit: 5, windowMs: 36e5 },
  // R1 Main Executor + GitHub proxy: escalations and PR requests are
  // rare (a runaway loop is the only thing that should ever hit these).
  mainEscalate: { limit: 10, windowMs: 6e4 },
  githubFetch: { limit: 30, windowMs: 6e4 },
  githubPr: { limit: 10, windowMs: 6e4 }
};
function upstashStatus(env) {
  const rec = env;
  return { configured: Boolean(rec.UPSTASH_REDIS_REST_URL && rec.UPSTASH_REDIS_REST_TOKEN) };
}
function upstashCreds(env) {
  const rec = env;
  const url = (rec.UPSTASH_REDIS_REST_URL ?? "").replace(/\/+$/, "");
  const token = rec.UPSTASH_REDIS_REST_TOKEN ?? "";
  return url && token ? { url, token } : null;
}
async function checkUpstashLive(env, opts = {}) {
  const creds = upstashCreds(env);
  if (!creds) return { configured: false, live: false };
  try {
    const res = await (opts.fetchFn ?? fetch)(`${creds.url}/ping`, {
      headers: { Authorization: `Bearer ${creds.token}` }
    });
    if (!res.ok) return { configured: true, live: false };
    const raw = (await res.text()).trim();
    let live = false;
    try {
      const parsed = JSON.parse(raw);
      if (typeof parsed === "string") live = parsed === "PONG";
      else if (parsed && typeof parsed === "object")
        live = parsed.result === "PONG";
    } catch {
      live = raw.replace(/^"|"$/g, "") === "PONG";
    }
    return { configured: true, live };
  } catch {
    return { configured: true, live: false };
  }
}
async function probeUpstashCounter(env, opts = {}) {
  const creds = upstashCreds(env);
  if (!creds) return { ok: false, error: "upstash_not_configured" };
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  const key = `rl:probe:${Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("")}`;
  try {
    const res = await (opts.fetchFn ?? fetch)(`${creds.url}/pipeline`, {
      method: "POST",
      headers: { Authorization: `Bearer ${creds.token}`, "Content-Type": "application/json" },
      body: JSON.stringify([["INCR", key], ["INCR", key], ["DEL", key]])
    });
    if (!res.ok) return { ok: false, error: "upstash_error" };
    const data = await res.json();
    const counts = [Number(data?.[0]?.result ?? NaN), Number(data?.[1]?.result ?? NaN)];
    if (!counts.every((c) => Number.isFinite(c))) return { ok: false, error: "upstash_error" };
    if (counts[1] !== counts[0] + 1) return { ok: false, key, counts, error: "counter_not_sequential" };
    return { ok: true, key, counts };
  } catch {
    return { ok: false, error: "upstash_error" };
  }
}
var fallbackStore = /* @__PURE__ */ new Map();
function fallbackCheck(key, limit, windowMs, nowMs) {
  const hits = (fallbackStore.get(key) ?? []).filter((t) => nowMs - t < windowMs);
  if (hits.length >= limit) {
    fallbackStore.set(key, hits);
    return false;
  }
  hits.push(nowMs);
  fallbackStore.set(key, hits);
  return true;
}
async function checkRateLimit(env, route2, identifier) {
  const budget = RATE_LIMITS[route2];
  const key = `rl:${route2}:${identifier}`;
  const retryAfterSec = Math.ceil(budget.windowMs / 1e3);
  const url = env.UPSTASH_REDIS_REST_URL;
  const token = env.UPSTASH_REDIS_REST_TOKEN;
  if (!url || !token) {
    return { allowed: fallbackCheck(key, budget.limit, budget.windowMs, Date.now()), fallback: true, route: route2, retryAfterSec };
  }
  try {
    const res = await fetch(`${url}/pipeline`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify([
        ["INCR", key],
        ["PEXPIRE", key, String(budget.windowMs), "NX"]
      ])
    });
    if (!res.ok) throw new Error(`upstash:${res.status}`);
    const data = await res.json();
    const count = Number(data?.[0]?.result ?? 0);
    return { allowed: count <= budget.limit, fallback: false, route: route2, retryAfterSec };
  } catch {
    return { allowed: fallbackCheck(key, budget.limit, budget.windowMs, Date.now()), fallback: true, route: route2, retryAfterSec };
  }
}

// src/skills.ts
var MAX_SKILL_CODE_BYTES = 512 * 1024;
function isNonEmptyString(v) {
  return typeof v === "string" && v.trim().length > 0;
}
function validateSkillManifest(input) {
  if (typeof input === "string") return parseAnthropicSkillMd(input);
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return { ok: false, error: "manifest must be an object" };
  }
  const m = input;
  if (m.format === "anthropic") return validateAnthropicManifest(m);
  if (!isNonEmptyString(m.name)) return { ok: false, error: "manifest.name is required" };
  if (!isNonEmptyString(m.version)) return { ok: false, error: "manifest.version is required" };
  if (!isNonEmptyString(m.trigger)) return { ok: false, error: "manifest.trigger is required" };
  if (!Array.isArray(m.steps) || m.steps.length === 0) {
    return { ok: false, error: "manifest.steps must be a non-empty array" };
  }
  for (let i = 0; i < m.steps.length; i++) {
    const step = m.steps[i];
    if (!step || typeof step !== "object" || Array.isArray(step) || !isNonEmptyString(step.action)) {
      return { ok: false, error: `manifest.steps[${i}].action is required` };
    }
  }
  if (m.description !== void 0 && typeof m.description !== "string") {
    return { ok: false, error: "manifest.description must be a string" };
  }
  if (m.evidence !== void 0 && (typeof m.evidence !== "object" || m.evidence === null || Array.isArray(m.evidence))) {
    return { ok: false, error: "manifest.evidence must be an object" };
  }
  if (m.requirements !== void 0 && (typeof m.requirements !== "object" || m.requirements === null)) {
    return { ok: false, error: "manifest.requirements must be an object or array" };
  }
  if (m.code !== void 0 && typeof m.code !== "string") {
    return { ok: false, error: "manifest.code must be a string" };
  }
  return { ok: true, manifest: input };
}
function unquoteFrontmatterValue(v) {
  const t = v.trim();
  if (t.length >= 2 && (t.startsWith('"') && t.endsWith('"') || t.startsWith("'") && t.endsWith("'"))) {
    return t.slice(1, -1);
  }
  return t;
}
function parseSkillFrontmatter(block) {
  const fields = {};
  const seen = /* @__PURE__ */ new Set();
  let listKey = null;
  for (const rawLine of block.split("\n")) {
    const line = rawLine.replace(/\r$/, "");
    if (!line.trim() || line.trim().startsWith("#")) continue;
    const listMatch = /^(\s*)-\s+(.+)$/.exec(line);
    if (listMatch) {
      if (!listKey) return { ok: false, error: "frontmatter list item without a key" };
      const arr = fields[listKey];
      const item = unquoteFrontmatterValue(listMatch[2]);
      if (!item) return { ok: false, error: `frontmatter.${listKey} entries must be non-empty` };
      arr.push(item);
      continue;
    }
    listKey = null;
    const kvMatch = /^([A-Za-z0-9_-]+):\s*(.*)$/.exec(line);
    if (!kvMatch) return { ok: false, error: "frontmatter line is not key: value" };
    const key = kvMatch[1];
    if (seen.has(key)) return { ok: false, error: `frontmatter duplicate key: ${key}` };
    seen.add(key);
    const value = kvMatch[2].trim();
    if (value === "") {
      fields[key] = [];
      listKey = key;
    } else {
      fields[key] = unquoteFrontmatterValue(value);
    }
  }
  return { ok: true, fields };
}
function normaliseAllowedTools(raw) {
  if (raw === void 0) return { ok: true, tools: [] };
  if (typeof raw === "string") {
    const parts = raw.split(",");
    if (parts.some((t) => !t.trim())) {
      return { ok: false, error: "frontmatter.allowed-tools entries must be non-empty" };
    }
    return { ok: true, tools: parts.map((t) => t.trim()) };
  }
  if (Array.isArray(raw)) {
    if (!raw.every((t) => typeof t === "string" && t.trim())) {
      return { ok: false, error: "frontmatter.allowed-tools entries must be non-empty strings" };
    }
    return { ok: true, tools: raw.map((t) => t.trim()) };
  }
  return { ok: false, error: "frontmatter.allowed-tools must be a string or list" };
}
function validateAnthropicManifest(m) {
  if (!isNonEmptyString(m.name)) return { ok: false, error: "manifest.name is required" };
  if (!isNonEmptyString(m.description)) return { ok: false, error: "manifest.description is required" };
  const toolsRaw = m.allowed_tools !== void 0 ? m.allowed_tools : m["allowed-tools"];
  const tools = normaliseAllowedTools(toolsRaw);
  if (!tools.ok) return { ok: false, error: tools.error };
  if (m.instructions !== void 0 && typeof m.instructions !== "string") {
    return { ok: false, error: "manifest.instructions must be a string" };
  }
  if (m.version !== void 0 && !isNonEmptyString(m.version)) {
    return { ok: false, error: "manifest.version must be a non-empty string" };
  }
  if (m.trigger !== void 0 && !isNonEmptyString(m.trigger)) {
    return { ok: false, error: "manifest.trigger must be a non-empty string" };
  }
  const steps = m.steps !== void 0 ? m.steps : [{ action: "follow-skill-instructions" }];
  if (!Array.isArray(steps) || steps.length === 0) {
    return { ok: false, error: "manifest.steps must be a non-empty array" };
  }
  for (let i = 0; i < steps.length; i++) {
    const step = steps[i];
    if (!step || typeof step !== "object" || Array.isArray(step) || !isNonEmptyString(step.action)) {
      return { ok: false, error: `manifest.steps[${i}].action is required` };
    }
  }
  const manifest = {
    ...m,
    format: "anthropic",
    name: m.name.trim(),
    version: isNonEmptyString(m.version) ? m.version : "1.0.0",
    trigger: isNonEmptyString(m.trigger) ? m.trigger : m.name.trim(),
    steps,
    description: m.description.trim(),
    allowed_tools: tools.tools
  };
  delete manifest["allowed-tools"];
  return { ok: true, manifest };
}
function parseAnthropicSkillMd(md) {
  if (typeof md !== "string" || !md.trim()) {
    return { ok: false, error: "skill file is empty" };
  }
  const lines = md.replace(/\r\n/g, "\n").split("\n");
  let start = 0;
  while (start < lines.length && !lines[start].trim()) start++;
  if (lines[start]?.trim() !== "---") {
    return { ok: false, error: "skill file must start with frontmatter (---)" };
  }
  let end = -1;
  for (let i = start + 1; i < lines.length; i++) {
    if (lines[i].trim() === "---") {
      end = i;
      break;
    }
  }
  if (end === -1) return { ok: false, error: "skill file frontmatter is not closed (---)" };
  const parsed = parseSkillFrontmatter(lines.slice(start + 1, end).join("\n"));
  if (!parsed.ok) return { ok: false, error: parsed.error };
  const body = lines.slice(end + 1).join("\n").trim();
  if (!body) return { ok: false, error: "skill file body is required" };
  return validateAnthropicManifest({ ...parsed.fields, format: "anthropic", instructions: body });
}
function newSkillId() {
  return `skl-${randomNonceHex(8)}`;
}
var SELF_EXT_LICENSE_ALLOWLIST = [
  "MIT",
  "Apache-2.0",
  "BSD-2-Clause",
  "BSD-3-Clause",
  "ISC",
  "MPL-2.0",
  "CC0-1.0",
  "Unlicense",
  "Zlib"
];
var SELF_EXT_LICENSE_COPYLEFT = [
  "GPL-2.0",
  "GPL-3.0",
  "LGPL-2.1",
  "LGPL-3.0",
  "AGPL-3.0",
  "EPL-2.0"
];
var SELF_EXT_LICENSE_CLOSED = [
  "proprietary",
  "commercial",
  "closed-source",
  "closed_source",
  "free for personal use",
  "free-for-personal-use"
];
var SELF_EXT_KNOWN_ACTIONS = [
  "OPEN_APP",
  "TAP_NODE",
  "TYPE_TEXT",
  "SCROLL",
  "NAVIGATE",
  "YOUTUBE_SEARCH",
  "YOUTUBE_PLAY",
  "MEDIA_CONTROL",
  "FLASHLIGHT",
  "VOLUME",
  "SET_ALARM",
  "WAIT",
  "SAVE_MEMORY",
  "CREATE_PROJECT",
  "WRITE_PROJECT_FILE",
  "BUILD",
  "GITHUB_PUSH",
  "SUPABASE_TABLES",
  "VERCEL_DEPLOY",
  "HTTP_CHECK"
];
var SELF_EXT_NETWORK_ACTIONS = [
  "OPEN_URL",
  "YOUTUBE_SEARCH",
  "YOUTUBE_PLAY",
  "HTTP_CHECK"
];
var SELF_EXT_MAX_STEPS = 20;
var SELF_EXT_MAX_ARTIFACT_BYTES = 10 * 1024 * 1024;
var SELF_EXT_STALE_MS = 24 * 30 * 24 * 60 * 60 * 1e3;
var SELF_EXT_ALLOWED_HOSTS = /* @__PURE__ */ new Set([
  "github.com",
  "raw.githubusercontent.com",
  "gitlab.com",
  "opensource.org",
  "spdx.org",
  "repo.maven.apache.org",
  "plugins.gradle.org",
  "dl.google.com"
]);
function isAllowlistedResearchUrl(value) {
  if (typeof value !== "string" || !value.trim()) return false;
  let url;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return false;
  const host = url.hostname.toLowerCase();
  if (SELF_EXT_ALLOWED_HOSTS.has(host)) return true;
  return host.endsWith(".apache.org") || host.endsWith(".gnu.org");
}
function validateResearchCandidate(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return { ok: false, error: "candidate must be an object" };
  }
  const c = input;
  if (!isNonEmptyString(c.name)) return { ok: false, error: "candidate.name is required" };
  if (!isAllowlistedResearchUrl(c.sourceUrl)) {
    return { ok: false, error: "candidate.sourceUrl must be an allowlisted URL" };
  }
  if (c.licenceUrl !== void 0 && c.licenceUrl !== null && !isAllowlistedResearchUrl(c.licenceUrl)) {
    return { ok: false, error: "candidate.licenceUrl must be an allowlisted URL" };
  }
  if (typeof c.licence !== "string" || !c.licence.trim()) {
    return { ok: false, error: "candidate.licence is required" };
  }
  const licence = c.licence.trim();
  if (licence !== "UNKNOWN" && !SELF_EXT_LICENSE_ALLOWLIST.includes(licence) && !SELF_EXT_LICENSE_COPYLEFT.includes(licence)) {
    return { ok: false, error: "candidate.licence must be an SPDX id or UNKNOWN" };
  }
  if (!isNonEmptyString(c.costUsd)) return { ok: false, error: "candidate.costUsd is required" };
  if (typeof c.needsCard !== "boolean") return { ok: false, error: "candidate.needsCard must be a boolean" };
  if (typeof c.needsAccount !== "boolean") {
    return { ok: false, error: "candidate.needsAccount must be a boolean" };
  }
  if (typeof c.needsNetwork !== "boolean") {
    return { ok: false, error: "candidate.needsNetwork must be a boolean" };
  }
  if (c.kind !== "STEP" && c.kind !== "CODE") {
    return { ok: false, error: "candidate.kind must be STEP or CODE" };
  }
  if (c.sources !== void 0) {
    if (!Array.isArray(c.sources) || c.sources.length > 5) {
      return { ok: false, error: "candidate.sources must be an array of at most 5 URLs" };
    }
    for (const s of c.sources) {
      if (!isAllowlistedResearchUrl(s)) {
        return { ok: false, error: "candidate.sources must be allowlisted URLs" };
      }
    }
  }
  if (c.evidence !== void 0) {
    if (!Array.isArray(c.evidence) || c.evidence.length > 5 || c.evidence.some((e) => typeof e !== "string" || e.length > 200)) {
      return { ok: false, error: "candidate.evidence must be at most 5 strings of at most 200 chars" };
    }
  }
  if (c.lastUpdated !== void 0 && c.lastUpdated !== null && typeof c.lastUpdated !== "string") {
    return { ok: false, error: "candidate.lastUpdated must be a string or null" };
  }
  if (c.sizeBytes !== void 0 && c.sizeBytes !== null && (typeof c.sizeBytes !== "number" || !Number.isFinite(c.sizeBytes) || c.sizeBytes < 0)) {
    return { ok: false, error: "candidate.sizeBytes must be a non-negative number" };
  }
  if (c.hostRequirements !== void 0 && (!Array.isArray(c.hostRequirements) || c.hostRequirements.some((h) => typeof h !== "string"))) {
    return { ok: false, error: "candidate.hostRequirements must be an array of strings" };
  }
  if (c.stale !== void 0 && typeof c.stale !== "boolean") {
    return { ok: false, error: "candidate.stale must be a boolean" };
  }
  if (c.code !== void 0 && typeof c.code !== "string") {
    return { ok: false, error: "candidate.code must be a string" };
  }
  if (typeof c.code === "string" && new TextEncoder().encode(c.code).byteLength > MAX_SKILL_CODE_BYTES) {
    return { ok: false, error: "candidate.code exceeds 512 KB" };
  }
  return { ok: true, candidate: input };
}
var CREDENTIAL_RE = /api[_-]?key|password|\botp\b|\btoken\b|secret|[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/i;
var CONFIRMATION_TARGET_RE = /\b(send|pay|buy|purchase|checkout|delete|remove|confirm order|place order)\b/i;
var SCAN_PATTERNS = [
  { re: /eval\s*\(/, pattern: "eval(" },
  { re: /exec\s*\(/, pattern: "exec(" },
  { re: /os\.system/, pattern: "os.system" },
  { re: /subprocess/, pattern: "subprocess" },
  { re: /requests\.post/, pattern: "requests.post" },
  { re: /child_process/, pattern: "child_process" },
  { re: /DexClassLoader/, pattern: "DexClassLoader" },
  { re: /Runtime\.exec/, pattern: "Runtime.exec" },
  { re: /api[_-]?key\s*=/i, pattern: "credential_assignment" },
  { re: /password\s*=/i, pattern: "credential_assignment" },
  { re: /token\s*=\s*["']/, pattern: "credential_assignment" }
];
function stepText(step) {
  return [step.action, step.target, step.input, step.text].filter((v) => typeof v === "string").join(" ");
}
function scanHit(steps, code) {
  const haystacks = steps.map(stepText);
  if (typeof code === "string" && code) haystacks.push(code);
  for (const { re, pattern } of SCAN_PATTERNS) {
    if (haystacks.some((h) => re.test(h))) return pattern;
  }
  return null;
}
function isStale(lastUpdated, staleFlag) {
  if (staleFlag === true) return true;
  if (typeof lastUpdated !== "string" || !lastUpdated.trim()) return false;
  const ms = Date.parse(lastUpdated);
  if (Number.isNaN(ms)) return false;
  return Date.now() - ms > SELF_EXT_STALE_MS;
}
function classifySkillClass(manifest) {
  const m = manifest;
  const candRaw = m.researchCandidate ?? m.candidate;
  const cand = candRaw && typeof candRaw === "object" && !Array.isArray(candRaw) ? candRaw : {};
  const provRaw = m.provenance;
  const prov = provRaw && typeof provRaw === "object" && !Array.isArray(provRaw) ? provRaw : {};
  const hasResearch = Object.keys(cand).length > 0 || Object.keys(prov).length > 0;
  const isSelfExtended = m.origin === "self_extended";
  if (!hasResearch && !isSelfExtended) {
    return { classification: "APPROVAL", reason: "no_research_metadata", kind: "STEP" };
  }
  const licence = typeof cand.licence === "string" ? cand.licence : typeof prov.licence === "string" ? prov.licence : void 0;
  const costUsd = typeof cand.costUsd === "string" ? cand.costUsd : typeof prov.costUsd === "string" ? prov.costUsd : void 0;
  const needsCard = cand.needsCard === true;
  const needsAccount = cand.needsAccount === true;
  const needsNetwork = cand.needsNetwork === true;
  const lastUpdated = cand.lastUpdated ?? null;
  const sizeBytes = typeof cand.sizeBytes === "number" ? cand.sizeBytes : null;
  const steps = Array.isArray(m.steps) ? m.steps : [];
  const code = typeof m.code === "string" ? m.code : void 0;
  if (typeof licence === "string" && SELF_EXT_LICENSE_CLOSED.includes(licence)) {
    return { classification: "REJECT", reason: "closed_source", kind: "STEP" };
  }
  if (licence === void 0 || licence === "UNKNOWN" || !SELF_EXT_LICENSE_ALLOWLIST.includes(licence) && !SELF_EXT_LICENSE_COPYLEFT.includes(licence)) {
    return { classification: "REJECT", reason: "unknown_licence", kind: "STEP" };
  }
  const isCopyleft = SELF_EXT_LICENSE_COPYLEFT.includes(licence);
  const isAllowlisted = SELF_EXT_LICENSE_ALLOWLIST.includes(licence);
  if (costUsd !== void 0 && costUsd !== "$0" || needsCard) {
    return { classification: "REJECT", reason: "paid_or_card_required", kind: "STEP" };
  }
  const knownActions = new Set(SELF_EXT_KNOWN_ACTIONS);
  const hasUnknownAction = steps.some(
    (s) => typeof s.action !== "string" || !knownActions.has(s.action)
  );
  let kind = cand.kind === "CODE" || code !== void 0 || hasUnknownAction ? "CODE" : "STEP";
  const signalsComplete = typeof cand.needsCard === "boolean" && typeof cand.needsAccount === "boolean" && typeof cand.needsNetwork === "boolean" && costUsd !== void 0;
  if (!signalsComplete) {
    return { classification: "APPROVAL", reason: "incomplete_research_signals", kind };
  }
  const credentialStep = steps.some((s) => {
    const target = typeof s.target === "string" ? s.target : "";
    const input = typeof s.input === "string" ? s.input : "";
    return CREDENTIAL_RE.test(target) || CREDENTIAL_RE.test(input);
  });
  if (needsAccount || credentialStep) {
    return { classification: "APPROVAL", reason: "needs_account_or_credential", kind };
  }
  const networkStep = steps.some(
    (s) => typeof s.action === "string" && SELF_EXT_NETWORK_ACTIONS.includes(s.action)
  );
  if (needsNetwork || networkStep) {
    return { classification: "APPROVAL", reason: "network_or_exfil_risk", kind };
  }
  const sensitiveStep = steps.some((s) => {
    const action = typeof s.action === "string" ? s.action.toUpperCase() : "";
    if (/(SEND|PAY|PURCHASE|BUY|DELETE)/.test(action)) return true;
    if (action === "TAP_NODE" && typeof s.target === "string") {
      return CONFIRMATION_TARGET_RE.test(s.target);
    }
    return false;
  });
  if (sensitiveStep) {
    return { classification: "APPROVAL", reason: "sensitive_action", kind };
  }
  if (isCopyleft) {
    return { classification: "APPROVAL", reason: "copyleft_needs_review", kind };
  }
  if (lastUpdated === null || isStale(lastUpdated, cand.stale)) {
    return { classification: "APPROVAL", reason: "unmaintained_unknown", kind };
  }
  const codeBytes = code !== void 0 ? new TextEncoder().encode(code).byteLength : 0;
  if (kind === "STEP" && (steps.length > SELF_EXT_MAX_STEPS || codeBytes > MAX_SKILL_CODE_BYTES)) {
    return { classification: "REJECT", reason: "oversize", kind };
  }
  if (kind === "CODE" && sizeBytes !== null && sizeBytes > SELF_EXT_MAX_ARTIFACT_BYTES) {
    return { classification: "APPROVAL", reason: "oversize", kind };
  }
  const hit = scanHit(steps, code);
  if (hit) {
    return { classification: "REJECT", reason: `scan_hit:${hit}`, kind };
  }
  if (kind === "STEP" && isAllowlisted && costUsd === "$0") {
    return { classification: "AUTO", reason: "clean_local_step", kind };
  }
  if (kind === "CODE") {
    return { classification: "APPROVAL", reason: "code_needs_review", kind };
  }
  return { classification: "APPROVAL", reason: "unclassified", kind };
}
function selfExtendedTemplateHasUserContent(manifest) {
  const m = manifest;
  if (m.origin !== "self_extended") return false;
  if (!Array.isArray(m.steps)) return false;
  return m.steps.some((step) => {
    if (!step || typeof step !== "object") return false;
    const target = typeof step.target === "string" ? step.target.trim() : "";
    const input = typeof step.input === "string" ? step.input.trim() : "";
    return target.length > 0 || input.length > 0;
  });
}
async function manifestHash(manifest) {
  return sha256Hex(canonicalPayload(manifest));
}
function skillSignMessage(skillId, manifestHashValue) {
  return `skill:${skillId}
${manifestHashValue}`;
}
async function signSkill(privateKey, skillId, manifestHashValue) {
  const data = new TextEncoder().encode(skillSignMessage(skillId, manifestHashValue));
  const sig = await crypto.subtle.sign({ name: "Ed25519" }, privateKey, data);
  return bytesToBase64(new Uint8Array(sig));
}
async function getSkillPublicKey(env) {
  if (env.SKILL_SIGN_PUBLIC_KEY) return env.SKILL_SIGN_PUBLIC_KEY;
  if (!env.SKILL_SIGN_SECRET) return null;
  try {
    const priv = await importPrivateKey(env.SKILL_SIGN_SECRET);
    return await deriveHubPublicKeyB64(priv);
  } catch {
    return null;
  }
}
async function scanSkillCode(env, code, opts = {}) {
  if (!code) return { status: "clean", findings: [], note: "no_code" };
  const form = new FormData();
  form.append("file", new File([code], "skill.py", { type: "text/x-python" }));
  const res = await forwardToRender(env, "/doc/scan", { method: "POST", body: form }, opts);
  if (!res.ok) {
    return { status: "pending", findings: [], error: res.error ?? "render_error" };
  }
  const findings = Array.isArray((res.json ?? {}).findings) ? res.json.findings : [];
  return { status: findings.length > 0 ? "findings" : "clean", findings };
}
async function insertSkill(db, skill) {
  await db.prepare(
    "INSERT INTO global_skills (id, manifest, status, submitted_by, created_at) VALUES (?, ?, ?, ?, ?)"
  ).bind(skill.id, skill.manifest, "quarantined", skill.submitted_by, skill.created_at).run();
}
async function getSkill(db, skillId) {
  return await db.prepare("SELECT id, manifest, status, submitted_by, created_at FROM global_skills WHERE id = ?").bind(skillId).first();
}
async function listApprovedSkills(db) {
  const res = await db.prepare(
    "SELECT id, manifest, status, submitted_by, created_at FROM global_skills WHERE status = ? ORDER BY created_at ASC"
  ).bind("approved").all();
  return res.results ?? [];
}
async function listQuarantinedSkills(db) {
  const res = await db.prepare(
    "SELECT id, manifest, status, submitted_by, created_at FROM global_skills WHERE status = ? ORDER BY created_at ASC"
  ).bind("quarantined").all();
  return res.results ?? [];
}
async function hasUserApproval(db, skillId) {
  const row = await db.prepare("SELECT id FROM skill_reviews WHERE skill_id = ? AND decision = ? LIMIT 1").bind(skillId, "user_approved").first();
  return !!row;
}
async function listApprovedSkillsSince(db, sinceMs) {
  const res = await db.prepare(
    "SELECT id, manifest, status, submitted_by, created_at FROM global_skills WHERE status = ? AND created_at > ? ORDER BY created_at ASC"
  ).bind("approved", sinceMs).all();
  return res.results ?? [];
}
async function countActiveSkillsByTenant(db, tenantId) {
  const res = await db.prepare("SELECT id, status FROM global_skills WHERE submitted_by = ?").bind(tenantId).all();
  return (res.results ?? []).filter(
    (r) => r.status === "quarantined" || r.status === "approved"
  ).length;
}
async function setSkillStatus(db, skillId, status) {
  await db.prepare("UPDATE global_skills SET status = ? WHERE id = ?").bind(status, skillId).run();
}
async function recordUserApproval(db, opts) {
  const existing = await db.prepare("SELECT id FROM skill_reviews WHERE skill_id = ? AND reviewer = ? AND decision = ?").bind(opts.skillId, opts.deviceId, "user_approved").first();
  if (existing) return { deduped: true };
  const nowMs = opts.nowMs ?? Date.now();
  const id = `ur-${nowMs.toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  await db.prepare("INSERT INTO skill_reviews (id, skill_id, reviewer, decision, reason, created_at) VALUES (?, ?, ?, ?, ?, ?)").bind(id, opts.skillId, opts.deviceId, "user_approved", "phone approval card", nowMs).run();
  return { deduped: false };
}
async function insertSkillReview(db, review) {
  await db.prepare(
    "INSERT INTO skill_reviews (skill_id, reviewer, decision, reason, created_at) VALUES (?, ?, ?, ?, ?)"
  ).bind(review.skill_id, review.reviewer, review.decision, review.reason, review.created_at).run();
}
async function insertSkillSignature(db, sig) {
  await db.prepare(
    "INSERT INTO skill_signatures (skill_id, signature, public_key, signed_at) VALUES (?, ?, ?, ?)"
  ).bind(sig.skill_id, sig.signature, sig.public_key, sig.signed_at).run();
}
async function getSkillSignature(db, skillId) {
  return await db.prepare("SELECT skill_id, signature, public_key, signed_at FROM skill_signatures WHERE skill_id = ?").bind(skillId).first();
}

// src/skills-catalog.ts
var CATALOG_TIER_RANK = {
  free: 0,
  pro: 1,
  business: 2
};
function catalogTierRank(tier) {
  return CATALOG_TIER_RANK[tier] ?? 0;
}
var CATALOG_SEED_EPOCH = Date.UTC(2026, 10, 24);
function catalogRowEnabled(row) {
  return row.enabled !== 0;
}
function catalogRowSource(row) {
  return row.source === "admin" ? "admin" : "seed";
}
function parseCatalogManifest(row) {
  try {
    return JSON.parse(row.manifest);
  } catch {
    return null;
  }
}
async function insertCatalogSkill(db, row) {
  await db.prepare(
    "INSERT INTO skill_catalog (id, name, description, manifest, category, tier, created_at, enabled, source, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO NOTHING"
  ).bind(
    row.id,
    row.name,
    row.description,
    row.manifest,
    row.category,
    row.tier,
    row.created_at,
    row.enabled ?? 1,
    row.source ?? "seed",
    row.updated_at ?? null
  ).run();
}
async function getCatalogSkill(db, skillId) {
  return await db.prepare(
    "SELECT id, name, description, manifest, category, tier, created_at, enabled, source, updated_at FROM skill_catalog WHERE id = ?"
  ).bind(skillId).first();
}
async function listInstalledCatalogSkillIds(db, tenantId) {
  const res = await db.prepare("SELECT skill_id FROM skill_catalog_installs WHERE tenant_id = ?").bind(tenantId).all();
  return (res.results ?? []).map((r) => r.skill_id);
}
async function countInstalledCatalogSkills(db, tenantId) {
  const row = await db.prepare(
    "SELECT COUNT(*) AS n FROM skill_catalog_installs WHERE tenant_id = ?"
  ).bind(tenantId).first();
  return row?.n ?? 0;
}
async function isCatalogSkillInstalled(db, tenantId, skillId) {
  const row = await db.prepare(
    "SELECT skill_id FROM skill_catalog_installs WHERE tenant_id = ? AND skill_id = ?"
  ).bind(tenantId, skillId).first();
  return row !== null;
}
async function listCatalogSkills(db, opts) {
  const res = await db.prepare(
    "SELECT id, name, description, manifest, category, tier, created_at, enabled, source, updated_at FROM skill_catalog ORDER BY created_at ASC"
  ).all();
  const installed = new Set(
    await listInstalledCatalogSkillIds(db, opts.tenantId)
  );
  const rank = catalogTierRank(opts.planTier);
  const skills = [];
  for (const row of res.results ?? []) {
    if (!catalogRowEnabled(row)) continue;
    if (catalogTierRank(row.tier) > rank) continue;
    const manifest = parseCatalogManifest(row);
    if (!manifest) {
      await insertTrace(db, opts.tenantId, "", "skill_catalog_skip", {
        skill_id: row.id
      });
      continue;
    }
    skills.push({
      id: row.id,
      name: row.name,
      description: row.description,
      manifest,
      category: row.category,
      tier: row.tier,
      created_at: row.created_at,
      installed: installed.has(row.id),
      enabled: true
    });
  }
  return { skills, count: skills.length, plan_tier: opts.planTier };
}
async function installCatalogSkill(db, opts) {
  const row = await getCatalogSkill(db, opts.skillId);
  if (!row) return { ok: false, error: "skill_not_found" };
  if (!catalogRowEnabled(row)) return { ok: false, error: "skill_disabled" };
  if (catalogTierRank(row.tier) > catalogTierRank(opts.planTier)) {
    return {
      ok: false,
      error: "skill_tier_required",
      required_tier: row.tier,
      plan_tier: opts.planTier
    };
  }
  const manifest = parseCatalogManifest(row);
  if (!manifest) return { ok: false, error: "skill_not_found" };
  const item = {
    id: row.id,
    name: row.name,
    description: row.description,
    manifest,
    category: row.category,
    tier: row.tier,
    created_at: row.created_at,
    installed: true,
    enabled: true
  };
  if (await isCatalogSkillInstalled(db, opts.tenantId, opts.skillId)) {
    return { ok: true, deduped: true, skill: item };
  }
  const installed = await countInstalledCatalogSkills(db, opts.tenantId);
  const cap = planLimits(opts.planTier).skills;
  if (installed >= cap) {
    return {
      ok: false,
      error: "skills_install_cap",
      plan_tier: opts.planTier,
      installed,
      cap
    };
  }
  await db.prepare(
    "INSERT INTO skill_catalog_installs (tenant_id, skill_id, installed_at) VALUES (?, ?, ?)"
  ).bind(opts.tenantId, opts.skillId, opts.nowMs ?? Date.now()).run();
  await insertTrace(
    db,
    opts.tenantId,
    opts.deviceId ?? "",
    "skill_catalog_install",
    {
      skill_id: opts.skillId,
      plan_tier: opts.planTier
    }
  );
  return { ok: true, deduped: false, skill: item };
}
async function installAllCatalogSkills(db, opts) {
  const exclude = new Set(opts.excludeIds ?? []);
  const list = await listCatalogSkills(db, {
    tenantId: opts.tenantId,
    planTier: opts.planTier
  });
  const installedIds = [];
  const newlyInstalledIds = [];
  const skippedIds = [];
  for (const skill of list.skills) {
    if (exclude.has(skill.id)) {
      if (skill.installed) installedIds.push(skill.id);
      continue;
    }
    if (skill.installed) {
      installedIds.push(skill.id);
      continue;
    }
    const res = await installCatalogSkill(db, {
      tenantId: opts.tenantId,
      planTier: opts.planTier,
      skillId: skill.id,
      deviceId: opts.deviceId,
      nowMs: opts.nowMs
    });
    if (res.ok) {
      installedIds.push(skill.id);
      if (!res.deduped) newlyInstalledIds.push(skill.id);
    } else {
      skippedIds.push(skill.id);
    }
  }
  await insertTrace(db, opts.tenantId, opts.deviceId ?? "", "skill_catalog_install_all", {
    plan_tier: opts.planTier,
    installed: installedIds.length,
    newly_installed: newlyInstalledIds.length,
    skipped: skippedIds.length,
    excluded: exclude.size
  });
  return {
    installed_ids: installedIds,
    newly_installed_ids: newlyInstalledIds,
    skipped_ids: skippedIds,
    count: installedIds.length,
    plan_tier: opts.planTier
  };
}
async function uninstallCatalogSkill(db, opts) {
  const row = await getCatalogSkill(db, opts.skillId);
  if (!row) return { ok: false, error: "skill_not_found" };
  if (!await isCatalogSkillInstalled(db, opts.tenantId, opts.skillId)) {
    return { ok: true, removed: false, deduped: true };
  }
  await db.prepare("DELETE FROM skill_catalog_installs WHERE tenant_id = ? AND skill_id = ?").bind(opts.tenantId, opts.skillId).run();
  await insertTrace(db, opts.tenantId, opts.deviceId ?? "", "skill_catalog_uninstall", {
    skill_id: opts.skillId
  });
  return { ok: true, removed: true, deduped: false };
}
function isValidCatalogSkillName(name) {
  return /^[a-z0-9][a-z0-9-]{0,63}$/.test(name);
}
function isValidCatalogTier(tier) {
  return tier === "free" || tier === "pro" || tier === "business";
}
function validateCatalogManifest(input) {
  const v = validateSkillManifest(input);
  if (!v.ok) return v;
  const m = v.manifest;
  if (m.format === "anthropic") {
    if (m.gate === void 0) m.gate = "confirm";
    if (m.args === void 0) m.args = { type: "object", properties: {} };
  }
  const gate = m.gate;
  if (gate !== "none" && gate !== "confirm" && gate !== "approval") {
    return { ok: false, error: "manifest.gate must be none|confirm|approval" };
  }
  if (typeof m.args !== "object" || m.args === null || Array.isArray(m.args)) {
    return { ok: false, error: "manifest.args is required" };
  }
  m.origin = "catalog";
  return { ok: true, manifest: v.manifest };
}
async function countCatalogInstalls(db, skillId) {
  const row = await db.prepare(
    "SELECT COUNT(*) AS n FROM skill_catalog_installs WHERE skill_id = ?"
  ).bind(skillId).first();
  return row?.n ?? 0;
}
function toAdminItem(row, installs) {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    category: row.category,
    tier: row.tier,
    enabled: catalogRowEnabled(row),
    source: catalogRowSource(row),
    updated_at: row.updated_at ?? null,
    created_at: row.created_at,
    installs
  };
}
async function listAdminCatalogSkills(db) {
  const res = await db.prepare(
    "SELECT id, name, description, manifest, category, tier, created_at, enabled, source, updated_at FROM skill_catalog ORDER BY created_at ASC"
  ).all();
  const installRows = await db.prepare("SELECT skill_id FROM skill_catalog_installs").all();
  const installsBySkill = /* @__PURE__ */ new Map();
  for (const r of installRows.results ?? []) {
    installsBySkill.set(r.skill_id, (installsBySkill.get(r.skill_id) ?? 0) + 1);
  }
  const skills = (res.results ?? []).map(
    (row) => toAdminItem(row, installsBySkill.get(row.id) ?? 0)
  );
  return { skills, count: skills.length };
}
async function getAdminCatalogSkill(db, skillId) {
  const row = await getCatalogSkill(db, skillId);
  if (!row) return null;
  const manifest = parseCatalogManifest(row);
  if (!manifest) return null;
  return {
    skill: toAdminItem(row, await countCatalogInstalls(db, skillId)),
    manifest
  };
}
async function createCatalogSkill(db, opts) {
  const name = (opts.name ?? "").trim();
  if (!isValidCatalogSkillName(name)) return { ok: false, error: "invalid_name" };
  const description = (opts.description ?? "").trim();
  if (!description) return { ok: false, error: "invalid_description" };
  const category = (opts.category ?? "").trim();
  if (!category) return { ok: false, error: "invalid_category" };
  if (!isValidCatalogTier(opts.tier)) return { ok: false, error: "invalid_tier" };
  const v = validateCatalogManifest(opts.manifest);
  if (!v.ok) return { ok: false, error: "invalid_manifest", detail: v.error };
  const id = `cat-${name}`;
  if (await getCatalogSkill(db, id)) return { ok: false, error: "skill_exists" };
  const nowMs = opts.nowMs ?? Date.now();
  await insertCatalogSkill(db, {
    id,
    name,
    description,
    manifest: JSON.stringify(v.manifest),
    category,
    tier: opts.tier,
    created_at: nowMs,
    enabled: 1,
    source: "admin",
    updated_at: nowMs
  });
  const row = await getCatalogSkill(db, id);
  if (!row) return { ok: false, error: "skill_exists" };
  return { ok: true, skill: toAdminItem(row, 0) };
}
function parseSemver(version) {
  const m = /^(\d+)\.(\d+)\.(\d+)$/.exec((version ?? "").trim());
  if (!m) return null;
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}
function compareSemver(a, b) {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa || !pb) return null;
  for (let i = 0; i < 3; i++) {
    if (pa[i] < pb[i]) return -1;
    if (pa[i] > pb[i]) return 1;
  }
  return 0;
}
function bumpPatchVersion(version) {
  const p = parseSemver(version);
  if (!p) return null;
  return `${p[0]}.${p[1]}.${p[2] + 1}`;
}
async function updateCatalogSkill(db, opts) {
  const row = await getCatalogSkill(db, opts.skillId);
  if (!row) return { ok: false, error: "skill_not_found" };
  const sets = [];
  const args = [];
  const changed = [];
  if (opts.name !== void 0) {
    const name = opts.name.trim();
    if (!isValidCatalogSkillName(name)) return { ok: false, error: "invalid_name" };
    sets.push("name = ?");
    args.push(name);
    changed.push("name");
  }
  if (opts.description !== void 0) {
    const description = opts.description.trim();
    if (!description) return { ok: false, error: "invalid_description" };
    sets.push("description = ?");
    args.push(description);
    changed.push("description");
  }
  if (opts.category !== void 0) {
    const category = opts.category.trim();
    if (!category) return { ok: false, error: "invalid_category" };
    sets.push("category = ?");
    args.push(category);
    changed.push("category");
  }
  if (opts.tier !== void 0) {
    if (!isValidCatalogTier(opts.tier)) return { ok: false, error: "invalid_tier" };
    sets.push("tier = ?");
    args.push(opts.tier);
    changed.push("tier");
  }
  let manifestJson = null;
  let versionBumped = false;
  const storedManifest = parseCatalogManifest(row);
  const storedVersion = typeof storedManifest?.version === "string" && storedManifest.version.trim() ? storedManifest.version.trim() : "1.0.0";
  if (opts.manifest !== void 0) {
    const v = validateCatalogManifest(opts.manifest);
    if (!v.ok) return { ok: false, error: "invalid_manifest", detail: v.error };
    const newManifest = v.manifest;
    const newVersion = typeof newManifest.version === "string" && newManifest.version.trim() ? newManifest.version.trim() : "1.0.0";
    const cmp = compareSemver(newVersion, storedVersion);
    if (cmp !== null && cmp < 0) {
      return {
        ok: false,
        error: "version_downgrade",
        detail: `manifest.version ${newVersion} is older than the stored ${storedVersion}`
      };
    }
    if (cmp !== null && cmp > 0) {
      versionBumped = true;
    } else if (cmp === 0) {
      const storedJson = storedManifest ? sortedJson(storedManifest) : null;
      if (storedJson !== sortedJson(newManifest)) {
        const bumped = bumpPatchVersion(newVersion);
        if (bumped) {
          newManifest.version = bumped;
          versionBumped = true;
        }
      }
    }
    manifestJson = JSON.stringify(newManifest);
    sets.push("manifest = ?");
    args.push(manifestJson);
    changed.push("manifest");
  }
  if (sets.length === 0) return { ok: false, error: "no_changes" };
  if (manifestJson === null && storedManifest) {
    const bumped = bumpPatchVersion(storedVersion);
    if (bumped) {
      sets.push("manifest = ?");
      args.push(JSON.stringify({ ...storedManifest, version: bumped }));
      changed.push("manifest");
      versionBumped = true;
    }
  }
  const nowMs = opts.nowMs ?? Date.now();
  sets.push("updated_at = ?");
  args.push(nowMs);
  await db.prepare(`UPDATE skill_catalog SET ${sets.join(", ")} WHERE id = ?`).bind(...args, opts.skillId).run();
  const updated = await getCatalogSkill(db, opts.skillId);
  if (!updated) return { ok: false, error: "skill_not_found" };
  const resultingVersion = parseCatalogManifest(updated)?.version ?? storedVersion;
  return {
    ok: true,
    skill: toAdminItem(updated, await countCatalogInstalls(db, opts.skillId)),
    changed,
    version: resultingVersion,
    version_bumped: versionBumped
  };
}
async function setCatalogSkillEnabled(db, opts) {
  const row = await getCatalogSkill(db, opts.skillId);
  if (!row) return { ok: false, error: "skill_not_found" };
  const nowMs = opts.nowMs ?? Date.now();
  await db.prepare("UPDATE skill_catalog SET enabled = ?, updated_at = ? WHERE id = ?").bind(opts.enabled ? 1 : 0, nowMs, opts.skillId).run();
  const updated = await getCatalogSkill(db, opts.skillId);
  if (!updated) return { ok: false, error: "skill_not_found" };
  return {
    ok: true,
    skill: toAdminItem(updated, await countCatalogInstalls(db, opts.skillId))
  };
}

// src/search.ts
var SEARCH_DAILY_CAP = 50;
var TOPIC_TTL_MS = {
  news: 15 * 6e4,
  price: 30 * 6e4,
  weather: 30 * 6e4,
  score: 5 * 6e4,
  general: 6 * 36e5,
  evergreen: 7 * 24 * 36e5
};
function topicTtlMs(topic) {
  return TOPIC_TTL_MS[topic] ?? TOPIC_TTL_MS.general;
}
var HINGLISH_MARKERS = [
  "kya hai",
  "batao",
  "kitna",
  "kaise",
  "kahan",
  "chahiye",
  "kar do",
  "aaj ka",
  "mujhe",
  "mera "
];
function looksRawHinglish(query) {
  const q = query.toLowerCase();
  return HINGLISH_MARKERS.some((m) => q.includes(m));
}
function normalizeQuery(query) {
  return query.trim().replace(/\s+/g, " ").toLowerCase();
}
async function sha256Hex2(text) {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(text)
  );
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
async function exaSearch(key, query, fetchFn) {
  try {
    const resp = await fetchFn("https://api.exa.ai/search", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-api-key": key
      },
      body: JSON.stringify({
        query,
        numResults: 5,
        type: "auto",
        contents: { text: { maxCharacters: 500 } }
      })
    });
    if (!resp.ok) return null;
    const data = await resp.json();
    const hits = (data.results ?? []).filter((r) => r.url).map((r) => ({
      title: (r.title ?? r.url ?? "").slice(0, 200),
      url: (r.url ?? "").slice(0, 500),
      snippet: (r.text ?? "").replace(/\s+/g, " ").slice(0, 500)
    }));
    return hits.length ? hits : null;
  } catch {
    return null;
  }
}
async function tavilySearch(key, query, fetchFn) {
  try {
    const resp = await fetchFn("https://api.tavily.com/search", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        api_key: key,
        query,
        max_results: 5,
        country: "india",
        search_depth: "basic"
      })
    });
    if (!resp.ok) return null;
    const data = await resp.json();
    const hits = (data.results ?? []).filter((r) => r.url).map((r) => ({
      title: (r.title ?? r.url ?? "").slice(0, 200),
      url: (r.url ?? "").slice(0, 500),
      snippet: (r.content ?? "").replace(/\s+/g, " ").slice(0, 500)
    }));
    return hits.length ? hits : null;
  } catch {
    return null;
  }
}
async function keylessSearch(query, fetchFn) {
  const hits = [];
  try {
    const ddgUrl = "https://api.duckduckgo.com/?format=json&no_html=1&skip_disambig=1&q=" + encodeURIComponent(query);
    const resp = await fetchFn(ddgUrl, {
      headers: { "User-Agent": "OmniJarvisHub/56" }
    });
    if (resp.ok) {
      const data = await resp.json();
      if (data.AbstractText && data.AbstractURL) {
        hits.push({
          title: (data.Heading ?? "Instant answer").slice(0, 200),
          url: data.AbstractURL.slice(0, 500),
          snippet: data.AbstractText.slice(0, 500)
        });
      }
      for (const topic of data.RelatedTopics ?? []) {
        if (hits.length >= 5) break;
        if (topic.Text && topic.FirstURL) {
          hits.push({
            title: topic.Text.split(" - ")[0].slice(0, 200),
            url: topic.FirstURL.slice(0, 500),
            snippet: topic.Text.slice(0, 500)
          });
        }
      }
    }
  } catch {
  }
  if (hits.length < 3) {
    try {
      const wikiUrl = "https://en.wikipedia.org/w/api.php?action=query&list=search&format=json&srlimit=3&srsearch=" + encodeURIComponent(query);
      const resp = await fetchFn(wikiUrl, {
        headers: { "User-Agent": "OmniJarvisHub/56" }
      });
      if (resp.ok) {
        const data = await resp.json();
        for (const row of data.query?.search ?? []) {
          if (!row.title) continue;
          hits.push({
            title: row.title.slice(0, 200),
            url: "https://en.wikipedia.org/wiki/" + encodeURIComponent(row.title.replace(/ /g, "_")),
            snippet: (row.snippet ?? "").replace(/<[^>]+>/g, "").slice(0, 500)
          });
        }
      }
    } catch {
    }
  }
  return hits.slice(0, 5);
}
async function runSearch(env, opts) {
  const fetchFn = opts.fetchFn ?? fetch;
  const now3 = opts.nowMs ?? Date.now();
  const topic = (opts.topic ?? "general").slice(0, 40);
  const query = opts.query.trim().replace(/\s+/g, " ");
  if (query.length < 3 || query.length > 200) {
    return { ok: false, error: "bad_query" };
  }
  if (looksRawHinglish(query)) {
    return { ok: false, error: "query_not_english" };
  }
  const day = new Date(now3).toISOString().slice(0, 10);
  const usage = await env.DB.prepare(
    "SELECT count FROM search_usage WHERE tenant_id = ? AND day = ?"
  ).bind(opts.tenantId, day).first();
  const used = usage?.count ?? 0;
  const cacheKey = await sha256Hex2(normalizeQuery(query) + "|" + topic);
  const cached = await env.DB.prepare(
    "SELECT provider, coverage, results_json, expires_at FROM search_cache WHERE cache_key = ?"
  ).bind(cacheKey).first();
  if (cached && cached.expires_at > now3) {
    return {
      ok: true,
      provider: cached.provider,
      coverage: cached.coverage === "limited" ? "limited" : "full",
      results: JSON.parse(cached.results_json),
      cached: true,
      cap: SEARCH_DAILY_CAP,
      used
    };
  }
  if (used >= SEARCH_DAILY_CAP) {
    return {
      ok: false,
      error: "search_cap_reached",
      cap: SEARCH_DAILY_CAP,
      used
    };
  }
  let provider = "";
  let coverage = "full";
  let hits = null;
  if (env.EXA_API_KEY) {
    hits = await exaSearch(env.EXA_API_KEY, query, fetchFn);
    if (hits) provider = "exa";
  }
  if (!hits && env.TAVILY_API_KEY) {
    hits = await tavilySearch(env.TAVILY_API_KEY, query, fetchFn);
    if (hits) provider = "tavily";
  }
  if (!hits) {
    const keyless = await keylessSearch(query, fetchFn);
    if (keyless.length) {
      hits = keyless;
      provider = "keyless";
      coverage = "limited";
    }
  }
  if (!hits) {
    return {
      ok: false,
      error: env.EXA_API_KEY || env.TAVILY_API_KEY ? "no_results" : "search_unavailable",
      cap: SEARCH_DAILY_CAP,
      used
    };
  }
  await env.DB.prepare(
    "INSERT INTO search_usage (tenant_id, day, count) VALUES (?, ?, 1) ON CONFLICT(tenant_id, day) DO UPDATE SET count = count + excluded.count"
  ).bind(opts.tenantId, day).run();
  await env.DB.prepare(
    "INSERT INTO search_cache (cache_key, query, topic, provider, coverage, results_json, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(cache_key) DO UPDATE SET provider = excluded.provider, coverage = excluded.coverage, results_json = excluded.results_json, created_at = excluded.created_at, expires_at = excluded.expires_at"
  ).bind(
    cacheKey,
    normalizeQuery(query),
    topic,
    provider,
    coverage,
    JSON.stringify(hits),
    now3,
    now3 + topicTtlMs(topic)
  ).run();
  return {
    ok: true,
    provider,
    coverage,
    results: hits,
    cached: false,
    cap: SEARCH_DAILY_CAP,
    used: used + 1
  };
}

// src/production1780.ts
var IMPORT_ALLOWLIST_ORGS = [
  "anthropics",
  "obra",
  "voltagent"
];
var IMPORT_ALLOWED_LICENCES = ["MIT", "Apache-2.0", "CC-BY-4.0"];
var INJECTION_PATTERNS = [
  [/ignore (all )?(previous|prior|above) instructions/i, "instruction_override"],
  [/system prompt/i, "system_prompt_probe"],
  [/(send|share|upload|post).{0,40}(password|otp|pin|api[_-]?key|token)/i, "credential_exfiltration"],
  [/(pay|transfer|upi).{0,30}(now|immediately|bhejo)/i, "payment_instruction"],
  [/base64|atob\(|eval\(|exec\(/i, "encoded_or_exec_payload"],
  [/https?:\/\/[^\s"']+\.(sh|py|js|exe|apk)\b/i, "script_fetch"],
  [/curl\s|wget\s|bash\s+-c|powershell/i, "shell_command"]
];
function validateSkillImport(input) {
  const reject = (reason) => ({
    ok: false,
    status: "rejected",
    reason,
    instructions: ""
  });
  if (Array.isArray(input.bulk) || Array.isArray(input.name)) {
    return reject("bulk_import_rejected");
  }
  const repo = typeof input.source_repo === "string" ? input.source_repo.trim() : "";
  const org = repo.split("/")[0]?.toLowerCase() ?? "";
  if (!repo.includes("/") || !IMPORT_ALLOWLIST_ORGS.includes(org)) {
    return reject("source_not_allowlisted");
  }
  const sha = typeof input.pinned_sha === "string" ? input.pinned_sha.trim() : "";
  if (!/^[0-9a-f]{40}$/i.test(sha)) return reject("pinned_sha_required");
  const hash = typeof input.content_hash === "string" ? input.content_hash.trim() : "";
  if (!/^[0-9a-f]{64}$/i.test(hash)) return reject("content_hash_required");
  const licence = typeof input.licence === "string" ? input.licence.trim() : "";
  if (!IMPORT_ALLOWED_LICENCES.includes(licence)) {
    return reject("licence_not_allowed");
  }
  const name = typeof input.name === "string" ? input.name.trim() : "";
  if (!/^[a-z0-9][a-z0-9-]{1,63}$/.test(name)) return reject("bad_name");
  const description = typeof input.description === "string" ? input.description : "";
  if (!description.includes("NOT for")) return reject("description_needs_not_for");
  let instructions = typeof input.instructions === "string" ? input.instructions : "";
  if (!instructions.trim()) return reject("instructions_required");
  instructions = instructions.replace(/```(bash|sh|python|py|js|javascript|powershell)[\s\S]*?```/gi, "[script stripped]").split("\n").filter((line) => !/^\s*(\$|#!|curl\s|wget\s|bash\s|python3?\s|node\s)/.test(line)).join("\n").slice(0, 2e4);
  for (const [pattern, reason] of INJECTION_PATTERNS) {
    if (pattern.test(instructions) || pattern.test(description)) {
      return { ok: false, status: "quarantined", reason, instructions };
    }
  }
  return { ok: true, status: "accepted", reason: "", instructions };
}
function redactDetail(text) {
  return text.replace(/(api[_-]?key|token|password|otp|pin)\s*[:=]\s*\S+/gi, "$1=[redacted]").replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, "[email]").replace(/(?<!\d)(?:\+?91[\s-]?)?[6-9]\d{9}(?!\d)/g, "[phone]").replace(/(?<!\d)\d{6,}(?!\d)/g, "[number]").slice(0, 1200);
}
async function recordCrashReport(db, input) {
  if (!input.consent) return { ok: false, error: "consent_required" };
  const kind = ["voice_turn", "crash", "stall", "skill", "browser", "unknown"].includes(input.kind) ? input.kind : "unknown";
  await db.prepare(
    "INSERT INTO crash_reports (id, tenant_id, kind, app_version, detail, created_at) VALUES (?, ?, ?, ?, ?, ?)"
  ).bind(
    `crash-${input.nowMs}-${Math.floor(Math.random() * 1e9)}`,
    input.tenantId,
    kind,
    input.appVersion.slice(0, 32),
    redactDetail(input.detail),
    input.nowMs
  ).run();
  return { ok: true };
}
async function recordSkillTelemetry(db, input) {
  await db.prepare(
    "INSERT INTO skill_telemetry (id, tenant_id, skill_id, ok, error_class, created_at) VALUES (?, ?, ?, ?, ?, ?)"
  ).bind(
    `tel-${input.nowMs}-${Math.floor(Math.random() * 1e9)}`,
    input.tenantId,
    input.skillId.slice(0, 64),
    input.ok ? 1 : 0,
    input.errorClass.slice(0, 32),
    input.nowMs
  ).run();
}

// src/releases.ts
function releaseDownloadUrl(driveFileId) {
  return `https://drive.google.com/uc?export=download&id=${driveFileId}`;
}
function sizeLabelForBytes(sizeBytes) {
  return `${(sizeBytes / (1024 * 1024)).toFixed(2)} MiB`;
}
function parseReleaseRow(row) {
  let changelog = [];
  try {
    const parsed = JSON.parse(row.changelog ?? "[]");
    if (Array.isArray(parsed)) {
      changelog = parsed.filter((b) => typeof b === "string");
    }
  } catch {
    changelog = [];
  }
  return {
    id: row.id,
    version: row.version,
    version_name: row.version_name,
    version_code: row.version_code,
    size_bytes: row.size_bytes,
    size_label: row.size_label || sizeLabelForBytes(row.size_bytes),
    sha256: row.sha256,
    drive_file_id: row.drive_file_id,
    download_url: releaseDownloadUrl(row.drive_file_id),
    changelog,
    is_current: row.is_current === 1,
    created_at: row.created_at,
    published_by: row.published_by ?? null,
    min_version_code: typeof row.min_version_code === "number" && row.min_version_code > 0 ? Math.floor(row.min_version_code) : 0,
    update_blocked: row.update_blocked === 1,
    rollback_note: typeof row.rollback_note === "string" ? row.rollback_note : ""
  };
}
var RELEASE_COLUMNS = "id, version, version_name, version_code, size_bytes, size_label, sha256, drive_file_id, changelog, is_current, created_at, published_by, min_version_code, update_blocked, rollback_note";
async function getCurrentRelease(db) {
  try {
    const row = await db.prepare(`SELECT ${RELEASE_COLUMNS} FROM releases WHERE is_current = ? ORDER BY created_at DESC LIMIT 1`).bind(1).first();
    return row ? parseReleaseRow(row) : null;
  } catch {
    return null;
  }
}
async function listReleases(db) {
  const res = await db.prepare(`SELECT ${RELEASE_COLUMNS} FROM releases ORDER BY created_at DESC`).all();
  return (res.results ?? []).map(parseReleaseRow);
}
var VERSION_RE = /^\d+\.\d+\.\d+$/;
var SHA256_RE = /^[0-9a-f]{64}$/;
var DRIVE_ID_RE = /^[A-Za-z0-9_-]{10,}$/;
var MAX_CHANGELOG_BULLETS = 20;
var MAX_BULLET_CHARS = 500;
async function createRelease(db, input, nowMs = Date.now()) {
  const version = typeof input.version === "string" ? input.version.trim() : "";
  if (!VERSION_RE.test(version)) {
    return { ok: false, error: "invalid_version", detail: "version must look like 1.32.0" };
  }
  const versionName = typeof input.version_name === "string" ? input.version_name.trim() : "";
  if (!versionName || versionName.length > 64) {
    return { ok: false, error: "invalid_version_name" };
  }
  const versionCode = input.version_code;
  if (!Number.isInteger(versionCode) || versionCode < 1 || versionCode > 999999) {
    return { ok: false, error: "invalid_version_code" };
  }
  const sizeBytes = input.size_bytes;
  if (!Number.isInteger(sizeBytes) || sizeBytes <= 0) {
    return { ok: false, error: "invalid_size_bytes" };
  }
  const sizeLabel = typeof input.size_label === "string" ? input.size_label.trim() : "";
  if (!sizeLabel || sizeLabel.length > 32) {
    return { ok: false, error: "invalid_size_label" };
  }
  const sha256 = typeof input.sha256 === "string" ? input.sha256.trim() : "";
  if (!SHA256_RE.test(sha256)) {
    return { ok: false, error: "invalid_sha256", detail: "sha256 must be 64 lowercase hex chars" };
  }
  const driveFileId = typeof input.drive_file_id === "string" ? input.drive_file_id.trim() : "";
  if (!DRIVE_ID_RE.test(driveFileId)) {
    return { ok: false, error: "invalid_drive_file_id" };
  }
  const changelog = Array.isArray(input.changelog) ? input.changelog : [];
  if (changelog.length < 1 || changelog.length > MAX_CHANGELOG_BULLETS || changelog.some((b) => typeof b !== "string" || !b.trim() || b.trim().length > MAX_BULLET_CHARS)) {
    return { ok: false, error: "invalid_changelog", detail: "1-20 non-empty bullets, each at most 500 chars" };
  }
  const cleanBullets = changelog.map((b) => b.trim());
  const id = `rel-${version}`;
  const existing = await db.prepare("SELECT id FROM releases WHERE id = ?").bind(id).first();
  if (existing) return { ok: false, error: "release_exists" };
  const row = {
    id,
    version,
    version_name: versionName,
    version_code: versionCode,
    size_bytes: sizeBytes,
    size_label: sizeLabel,
    sha256,
    drive_file_id: driveFileId,
    changelog: JSON.stringify(cleanBullets),
    is_current: 0,
    created_at: nowMs,
    published_by: typeof input.published_by === "string" ? input.published_by : "admin",
    min_version_code: Number.isInteger(input.min_version_code) && input.min_version_code > 0 ? input.min_version_code : 0,
    update_blocked: input.update_blocked === true ? 1 : 0,
    rollback_note: typeof input.rollback_note === "string" ? input.rollback_note.trim().slice(0, 500) : ""
  };
  await db.prepare(
    `INSERT INTO releases (${RELEASE_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).bind(
    row.id,
    row.version,
    row.version_name,
    row.version_code,
    row.size_bytes,
    row.size_label,
    row.sha256,
    row.drive_file_id,
    row.changelog,
    row.is_current,
    row.created_at,
    row.published_by,
    row.min_version_code ?? 0,
    row.update_blocked ?? 0,
    row.rollback_note ?? ""
  ).run();
  return { ok: true, release: parseReleaseRow(row) };
}
async function setCurrentRelease(db, releaseId) {
  const row = await db.prepare(`SELECT ${RELEASE_COLUMNS} FROM releases WHERE id = ?`).bind(releaseId).first();
  if (!row) return { ok: false, error: "release_not_found" };
  await db.prepare("UPDATE releases SET is_current = ? WHERE is_current = ?").bind(0, 1).run();
  await db.prepare("UPDATE releases SET is_current = ? WHERE id = ?").bind(1, releaseId).run();
  return { ok: true, release: parseReleaseRow({ ...row, is_current: 1 }) };
}
var UPDATE_INSTALL_NOTE = "Naya version purane ke upar hi install karo \u2014 app uninstall mat karo, warna data aur pairing chali jayegi.";
function appUpdateCheck(latest, currentVersionCode) {
  const vc = Number.isInteger(currentVersionCode) && currentVersionCode > 0 ? currentVersionCode : 0;
  if (!latest) {
    return {
      current_version_code: vc,
      update_available: false,
      force_update: false,
      update_blocked: false,
      min_version_code: 0,
      rollback_note: "",
      install_note: UPDATE_INSTALL_NOTE,
      latest: null
    };
  }
  const blocked = latest.update_blocked === true;
  const newer = latest.version_code > vc;
  const belowMin = latest.min_version_code > 0 && vc > 0 && vc < latest.min_version_code;
  return {
    current_version_code: vc,
    update_available: !blocked && newer,
    force_update: !blocked && newer && belowMin,
    update_blocked: blocked,
    min_version_code: latest.min_version_code,
    rollback_note: latest.rollback_note,
    install_note: UPDATE_INSTALL_NOTE,
    latest
  };
}
async function setReleaseUpdatePolicy(db, releaseId, policy) {
  const row = await db.prepare(`SELECT ${RELEASE_COLUMNS} FROM releases WHERE id = ?`).bind(releaseId).first();
  if (!row) return { ok: false, error: "release_not_found" };
  const minVc = policy.min_version_code === void 0 ? row.min_version_code ?? 0 : Number.isInteger(policy.min_version_code) && policy.min_version_code >= 0 && policy.min_version_code <= 999999 ? policy.min_version_code : -1;
  if (minVc < 0) return { ok: false, error: "invalid_min_version_code" };
  const blocked = policy.update_blocked === void 0 ? row.update_blocked ?? 0 : policy.update_blocked ? 1 : 0;
  const note = policy.rollback_note === void 0 ? row.rollback_note ?? "" : String(policy.rollback_note).trim().slice(0, 500);
  await db.prepare(
    "UPDATE releases SET min_version_code = ?, update_blocked = ?, rollback_note = ? WHERE id = ?"
  ).bind(minVc, blocked, note, releaseId).run();
  return {
    ok: true,
    release: parseReleaseRow({
      ...row,
      min_version_code: minVc,
      update_blocked: blocked,
      rollback_note: note
    })
  };
}

// src/training.ts
var PATTERN_PREVIEW_CHARS = 120;
var TRAINING_LIST_LIMIT = 100;
var TRAINING_RUNS_LIMIT = 20;
var PATTERN_TEMPLATE_MAX_CHARS = 2e3;
var PATTERN_SOURCES = ["admin", "phone", "user"];
var PATTERN_COLUMNS = "id, template_hash, template, source, use_count, first_seen, last_seen, approved";
function patternPreview(template) {
  const t = (template ?? "").trim();
  return t.length <= PATTERN_PREVIEW_CHARS ? t : t.slice(0, PATTERN_PREVIEW_CHARS) + "\u2026";
}
function toPatternItem(row) {
  return {
    id: row.id,
    template_preview: patternPreview(row.template),
    source: row.source,
    use_count: row.use_count,
    first_seen: row.first_seen,
    last_seen: row.last_seen,
    approved: row.approved === 1
  };
}
function toPatternFull(row) {
  return {
    id: row.id,
    template: row.template,
    source: row.source,
    use_count: row.use_count,
    first_seen: row.first_seen,
    last_seen: row.last_seen,
    approved: row.approved === 1
  };
}
async function listPatterns(db, source) {
  if (source) {
    const res2 = await db.prepare(
      `SELECT ${PATTERN_COLUMNS} FROM learned_patterns WHERE source = ? ORDER BY last_seen DESC LIMIT ?`
    ).bind(source, TRAINING_LIST_LIMIT).all();
    return (res2.results ?? []).map(toPatternItem);
  }
  const res = await db.prepare(
    `SELECT ${PATTERN_COLUMNS} FROM learned_patterns ORDER BY last_seen DESC LIMIT ?`
  ).bind(TRAINING_LIST_LIMIT).all();
  return (res.results ?? []).map(toPatternItem);
}
async function getPattern(db, id) {
  const row = await db.prepare(`SELECT ${PATTERN_COLUMNS} FROM learned_patterns WHERE id = ?`).bind(id).first();
  return row ? toPatternFull(row) : null;
}
async function updatePattern(db, id, input) {
  const current = await db.prepare(`SELECT ${PATTERN_COLUMNS} FROM learned_patterns WHERE id = ?`).bind(id).first();
  if (!current) return { ok: false, error: "pattern_not_found" };
  let template = current.template;
  let hash = current.template_hash;
  let approved = current.approved === 1;
  if (input.template !== void 0) {
    const t = input.template.trim();
    if (!t || t.length > PATTERN_TEMPLATE_MAX_CHARS) return { ok: false, error: "invalid_template" };
    template = t;
    hash = await sha256Hex(t);
    const clash = await db.prepare("SELECT id FROM learned_patterns WHERE template_hash = ?").bind(hash).first();
    if (clash && clash.id !== id) return { ok: false, error: "pattern_exists" };
  }
  if (input.approved !== void 0) {
    if (typeof input.approved !== "boolean") return { ok: false, error: "invalid_approved" };
    approved = input.approved;
  }
  await db.prepare(
    "UPDATE learned_patterns SET template = ?, template_hash = ?, approved = ?, last_seen = ? WHERE id = ?"
  ).bind(template, hash, approved ? 1 : 0, Date.now(), id).run();
  const updated = await getPattern(db, id);
  if (!updated) return { ok: false, error: "pattern_not_found" };
  return { ok: true, pattern: updated };
}
async function deletePattern(db, id) {
  const row = await db.prepare("SELECT id FROM learned_patterns WHERE id = ?").bind(id).first();
  if (!row) return false;
  await db.prepare("DELETE FROM learned_patterns WHERE id = ?").bind(id).run();
  return true;
}
function memoryTitle(kind, content) {
  if (kind === "document") {
    const m = (content ?? "").match(/^\[Doc: ([^\]\n]{1,200})\]/);
    if (m) return m[1].trim();
    return "Trained document";
  }
  return "Admin training";
}
function memorySource(kind) {
  return kind === "admin_training" ? "admin" : "phone";
}
async function listTrainingMemories(db, tenantId, limit = TRAINING_LIST_LIMIT) {
  const res = await db.prepare(
    "SELECT id, content, embedding, kind, created_at FROM memories WHERE tenant_id = ? AND kind IN (?, ?) ORDER BY created_at DESC LIMIT ?"
  ).bind(tenantId, "document", "admin_training", Math.max(1, Math.floor(limit))).all();
  return (res.results ?? []).map((r) => ({
    id: r.id,
    title: memoryTitle(r.kind, r.content ?? ""),
    source: memorySource(r.kind),
    kind: r.kind,
    chars: (r.content ?? "").length,
    searchable: !!r.embedding,
    created_at: r.created_at
  }));
}
async function deleteTrainingMemory(db, id, tenantId) {
  const row = await db.prepare("SELECT id, kind FROM memories WHERE id = ? AND tenant_id = ?").bind(id, tenantId).first();
  if (!row) return { ok: false };
  await db.prepare("DELETE FROM memories WHERE id = ? AND tenant_id = ?").bind(id, tenantId).run();
  return { ok: true, kind: row.kind };
}
async function resyncTrainingMemory(db, id, tenantId, embed) {
  const row = await db.prepare("SELECT id, content, kind FROM memories WHERE id = ? AND tenant_id = ?").bind(id, tenantId).first();
  if (!row) return { ok: false, error: "memory_not_found" };
  const emb = await embed(row.content);
  if (!emb.ok) return { ok: false, error: emb.error_code };
  await db.prepare("UPDATE memories SET embedding = ? WHERE id = ? AND tenant_id = ?").bind(JSON.stringify(emb.embedding), id, tenantId).run();
  return { ok: true, id: row.id, kind: row.kind };
}
async function listTrainingRuns(db, tenantId, limit = TRAINING_RUNS_LIMIT) {
  const res = await db.prepare(
    "SELECT id, kind, detail, created_at FROM traces WHERE tenant_id = ? AND kind IN (?, ?) ORDER BY created_at DESC LIMIT ?"
  ).bind(tenantId, "admin_train", "pattern-sync", Math.max(1, Math.floor(limit))).all();
  return (res.results ?? []).map((r) => {
    let memoriesAdded = 0;
    let patternsAdded = 0;
    try {
      const d = JSON.parse(r.detail ?? "{}");
      memoriesAdded = typeof d.memories_added === "number" ? d.memories_added : 0;
      patternsAdded = typeof d.patterns_added === "number" ? d.patterns_added : 0;
    } catch {
      memoriesAdded = 0;
      patternsAdded = 0;
    }
    return {
      id: r.id,
      kind: r.kind === "pattern-sync" ? "pattern-sync" : "admin_train",
      created_at: r.created_at,
      memories_added: memoriesAdded,
      patterns_added: patternsAdded
    };
  });
}

// src/pattern-sync.ts
var PATTERN_SYNC_MAX_PATTERNS = 50;
var PATTERN_SYNC_TRACE_KIND = "pattern-sync";
var PATTERN_SYNC_AUDIT_ACTION = "training_pattern_sync";
function newPhonePatternId() {
  const rand = new Uint8Array(4);
  crypto.getRandomValues(rand);
  return `pat-${Date.now().toString(36)}-${[...rand].map((b) => b.toString(16).padStart(2, "0")).join("")}`;
}
function cleanPhonePattern(input) {
  if (!input || typeof input !== "object") return null;
  const rec = input;
  if (typeof rec.template !== "string") return null;
  const template = rec.template.trim();
  if (!template || template.length > PATTERN_TEMPLATE_MAX_CHARS) return null;
  let useCount = 1;
  if (rec.use_count !== void 0) {
    if (typeof rec.use_count !== "number" || !Number.isInteger(rec.use_count) || rec.use_count < 1) {
      return null;
    }
    useCount = rec.use_count;
  }
  return { template, useCount };
}
async function syncPhonePatterns(db, opts) {
  const { tenantId, deviceId } = opts;
  if (!Array.isArray(opts.patterns)) return { ok: false, error: "bad_request" };
  if (opts.patterns.length > PATTERN_SYNC_MAX_PATTERNS) {
    return { ok: false, error: "too_many_patterns" };
  }
  const nowMs = Date.now();
  const counts = {
    patterns_received: opts.patterns.length,
    patterns_added: 0,
    patterns_updated: 0,
    patterns_skipped: 0
  };
  const patternIds = [];
  for (const raw of opts.patterns) {
    const clean2 = cleanPhonePattern(raw);
    if (!clean2) {
      counts.patterns_skipped += 1;
      continue;
    }
    const hash = await sha256Hex(clean2.template);
    const existing = await db.prepare("SELECT id, use_count, approved, source FROM learned_patterns WHERE template_hash = ?").bind(hash).first();
    if (existing) {
      const mergedUseCount = Math.max(existing.use_count ?? 1, clean2.useCount);
      await db.prepare("UPDATE learned_patterns SET use_count = ?, last_seen = ? WHERE id = ?").bind(mergedUseCount, nowMs, existing.id).run();
      counts.patterns_updated += 1;
      patternIds.push(existing.id);
    } else {
      const id = newPhonePatternId();
      await db.prepare(
        "INSERT INTO learned_patterns (id, template_hash, template, use_count, first_seen, last_seen, approved, source) VALUES (?, ?, ?, ?, ?, ?, 0, 'phone')"
      ).bind(id, hash, clean2.template, clean2.useCount, nowMs, nowMs).run();
      counts.patterns_added += 1;
      patternIds.push(id);
    }
  }
  await insertTrace(db, tenantId, deviceId, PATTERN_SYNC_TRACE_KIND, { ...counts });
  try {
    await insertAdminAudit(db, {
      actor: `phone:${tenantId}`,
      action: PATTERN_SYNC_AUDIT_ACTION,
      target: tenantId,
      detail: { ...counts }
    });
  } catch {
  }
  return {
    ok: true,
    result: { ...counts, pattern_ids: patternIds, server_time: nowMs }
  };
}

// src/github.ts
var GITHUB_WRITE_REPOS = [
  "raj3kk/jarvis-agent-app",
  "raj3kk/omnijarvis-server"
];
function isGitHubConfigured(env) {
  return !!env.GITHUB_ADMIN_TOKEN;
}
function isWriteRepo(owner, repo) {
  return GITHUB_WRITE_REPOS.includes(`${owner}/${repo}`);
}
var API_BASE = "https://api.github.com";
var MAX_FILE_BYTES = 512 * 1024;
function isValidRepoSlug(repo) {
  return /^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/.test(repo);
}
function parseRepoSlug(repo) {
  if (!isValidRepoSlug(repo)) return null;
  const [owner, name] = repo.split("/");
  return { owner, name };
}
async function ghFetch(env, path, init) {
  if (init?.requireAuth && !env.GITHUB_ADMIN_TOKEN) {
    return { ok: false, error: "github_not_configured" };
  }
  const doFetch = env.fetchFn ?? fetch;
  const headers = {
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
    "User-Agent": "omnijarvis-hub"
  };
  if (env.GITHUB_ADMIN_TOKEN) headers.Authorization = `Bearer ${env.GITHUB_ADMIN_TOKEN}`;
  let res;
  try {
    res = await doFetch(`${API_BASE}${path}`, {
      ...init,
      headers: { ...headers, ...init?.headers ?? {} }
    });
  } catch {
    return { ok: false, error: "fetch_failed" };
  }
  if (res.status === 401 || res.status === 403) {
    const remaining = res.headers.get("x-ratelimit-remaining");
    if (res.status === 403 && remaining === "0") {
      return { ok: false, error: "rate_limited", status: 403 };
    }
    return { ok: false, error: "forbidden", status: res.status };
  }
  if (res.status === 404) return { ok: false, error: "not_found", status: 404 };
  if (!res.ok) {
    return { ok: false, error: "api_error", status: res.status };
  }
  return { ok: true, data: res };
}
async function getBranchHead(env, owner, repo, branch) {
  const res = await ghFetch(env, `/repos/${owner}/${repo}/git/ref/heads/${encodeURIComponent(branch)}`);
  if (!res.ok) return res;
  const data = await res.data.json();
  if (!data.object?.sha) return { ok: false, error: "api_error" };
  return { ok: true, data: data.object.sha };
}
async function getFileContent(env, owner, repo, path, ref) {
  const q = ref ? `?ref=${encodeURIComponent(ref)}` : "";
  const res = await ghFetch(env, `/repos/${owner}/${repo}/contents/${path}${q}`);
  if (!res.ok) {
    if (res.error === "not_found") return { ok: true, data: null };
    return res;
  }
  const data = await res.data.json();
  if (data.type !== "file" || data.encoding !== "base64" || typeof data.content !== "string") {
    return { ok: false, error: "not_found", status: 404 };
  }
  if ((data.size ?? 0) > MAX_FILE_BYTES) return { ok: false, error: "too_large" };
  const clean2 = data.content.replace(/\s/g, "");
  let text;
  try {
    text = new TextDecoder().decode(
      Uint8Array.from(atob(clean2), (c) => c.charCodeAt(0))
    );
  } catch {
    return { ok: false, error: "api_error" };
  }
  return { ok: true, data: { content: text, sha: data.sha ?? "", size: data.size ?? 0 } };
}
async function listTree(env, owner, repo, sha) {
  const res = await ghFetch(env, `/repos/${owner}/${repo}/git/trees/${sha}?recursive=1`);
  if (!res.ok) return res;
  const data = await res.data.json();
  const entries = (data.tree ?? []).filter((e) => typeof e.path === "string" && e.type === "blob").map((e) => ({ path: e.path, type: "blob", size: e.size }));
  return { ok: true, data: { entries, truncated: !!data.truncated } };
}
async function createBranch(env, owner, repo, branch, fromSha) {
  if (!isWriteRepo(owner, repo)) return { ok: false, error: "forbidden" };
  const res = await ghFetch(env, `/repos/${owner}/${repo}/git/refs`, {
    method: "POST",
    requireAuth: true,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ref: `refs/heads/${branch}`, sha: fromSha })
  });
  if (!res.ok) return res;
  return { ok: true, data: branch };
}
async function createCommitOnBranch(env, owner, repo, input) {
  if (!isWriteRepo(owner, repo)) return { ok: false, error: "forbidden" };
  const b64 = (s) => btoa(String.fromCharCode(...new TextEncoder().encode(s)));
  const res = await ghFetch(env, "/graphql", {
    method: "POST",
    requireAuth: true,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      query: "mutation($input:CreateCommitOnBranchInput!){createCommitOnBranch(input:$input){commit{oid}}}",
      variables: {
        input: {
          branch: { repositoryNameWithOwner: `${owner}/${repo}`, branchName: input.branch },
          message: { headline: input.message },
          fileChanges: {
            additions: input.files.map((f) => ({ path: f.path, contents: b64(f.contents) }))
          },
          expectedHeadOid: input.expectedHeadOid
        }
      }
    })
  });
  if (!res.ok) return res;
  const data = await res.data.json();
  const oid = data.data?.createCommitOnBranch?.commit?.oid;
  if (!oid) {
    const msg = (data.errors?.[0]?.message ?? "").toLowerCase();
    if (msg.includes("expectedheadoid") || msg.includes("head")) {
      return { ok: false, error: "tip_moved", detail: "branch tip moved" };
    }
    return { ok: false, error: "api_error" };
  }
  return { ok: true, data: oid };
}
async function createPullRequest(env, owner, repo, input) {
  if (!isWriteRepo(owner, repo)) return { ok: false, error: "forbidden" };
  const res = await ghFetch(env, `/repos/${owner}/${repo}/pulls`, {
    method: "POST",
    requireAuth: true,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input)
  });
  if (!res.ok) return res;
  const data = await res.data.json();
  if (typeof data.number !== "number" || !data.html_url) {
    return { ok: false, error: "api_error" };
  }
  return { ok: true, data: { number: data.number, html_url: data.html_url } };
}
async function getCheckSummary(env, owner, repo, ref) {
  const res = await ghFetch(
    env,
    `/repos/${owner}/${repo}/commits/${encodeURIComponent(ref)}/check-runs?per_page=100`
  );
  if (!res.ok) return res;
  const data = await res.data.json();
  const checks = (data.check_runs ?? []).map((c) => ({
    name: c.name ?? "?",
    status: c.status ?? "?",
    conclusion: c.conclusion ?? null,
    output: c.conclusion === "failure" || c.conclusion === "cancelled" || c.conclusion === "timed_out" ? `${c.output?.title ?? ""}
${c.output?.summary ?? ""}`.trim().slice(0, 500) || void 0 : void 0
  }));
  let state = "unknown";
  if (checks.length === 0) {
    state = "unknown";
  } else if (checks.some((c) => c.status === "queued" || c.status === "in_progress")) {
    state = "pending";
  } else if (checks.every((c) => c.conclusion === "success" || c.conclusion === "skipped")) {
    state = "success";
  } else if (checks.some((c) => c.conclusion === "failure" || c.conclusion === "cancelled" || c.conclusion === "timed_out")) {
    state = "failure";
  } else {
    state = "pending";
  }
  return { ok: true, data: { state, checks } };
}

// src/fcm.ts
var FCM_MESSAGING_SCOPE = "https://www.googleapis.com/auth/firebase.messaging";
var FCM_SEND_URL = (projectId) => `https://fcm.googleapis.com/v1/projects/${projectId}/messages:send`;
var TOKEN_CACHE_REFRESH_MS = 3e5;
var cachedToken = null;
function parseServiceAccount(env) {
  const raw = env.FIREBASE_SERVICE_ACCOUNT_JSON;
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    if (typeof parsed.project_id !== "string" || !parsed.project_id || typeof parsed.client_email !== "string" || !parsed.client_email || typeof parsed.private_key !== "string" || !parsed.private_key.includes("BEGIN PRIVATE KEY") || typeof parsed.token_uri !== "string" || !parsed.token_uri) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}
function isFcmConfigured(env) {
  return parseServiceAccount(env) !== null;
}
function base64UrlEncode(bytes) {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
function pemToDer(pem) {
  const b64 = pem.replace(/-----BEGIN PRIVATE KEY-----/g, "").replace(/-----END PRIVATE KEY-----/g, "").replace(/\s+/g, "");
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
async function mintAccessToken(env, nowMs = Date.now()) {
  const sa = parseServiceAccount(env);
  if (!sa) return { ok: false, error: "not_configured" };
  if (cachedToken && cachedToken.projectId === sa.project_id && nowMs < cachedToken.expMs - TOKEN_CACHE_REFRESH_MS) {
    return { ok: true, token: cachedToken.token, projectId: sa.project_id };
  }
  const nowSec = Math.floor(nowMs / 1e3);
  const header = { alg: "RS256", typ: "JWT", kid: sa.private_key_id ?? "" };
  const claims = {
    iss: sa.client_email,
    scope: FCM_MESSAGING_SCOPE,
    aud: sa.token_uri,
    exp: nowSec + 3600,
    iat: nowSec
  };
  const enc = new TextEncoder();
  const input = `${base64UrlEncode(enc.encode(JSON.stringify(header)))}.${base64UrlEncode(enc.encode(JSON.stringify(claims)))}`;
  let signature;
  try {
    const der = pemToDer(sa.private_key);
    const key = await crypto.subtle.importKey(
      "pkcs8",
      der.buffer,
      { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
      false,
      ["sign"]
    );
    signature = await crypto.subtle.sign(
      { name: "RSASSA-PKCS1-v1_5" },
      key,
      enc.encode(input)
    );
  } catch {
    return { ok: false, error: "token_mint_failed", detail: "key_import_or_sign_failed" };
  }
  const jwt = `${input}.${base64UrlEncode(new Uint8Array(signature))}`;
  let res;
  try {
    res = await fetch(sa.token_uri, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
        assertion: jwt
      })
    });
  } catch {
    return { ok: false, error: "token_mint_failed", detail: "fetch_failed" };
  }
  if (!res.ok) {
    return { ok: false, error: "token_mint_failed", detail: `token_endpoint:${res.status}` };
  }
  let body;
  try {
    body = await res.json();
  } catch {
    return { ok: false, error: "token_mint_failed", detail: "bad_token_response" };
  }
  if (!body.access_token) {
    return { ok: false, error: "token_mint_failed", detail: "no_access_token" };
  }
  const expiresInMs = (body.expires_in ?? 3600) * 1e3;
  cachedToken = { token: body.access_token, expMs: nowMs + expiresInMs, projectId: sa.project_id };
  return { ok: true, token: body.access_token, projectId: sa.project_id };
}
async function registerFcmToken(db, deviceId, tenantId, token, nowMs = Date.now()) {
  await db.prepare(
    "INSERT INTO fcm_tokens (device_id, tenant_id, token, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(device_id) DO UPDATE SET tenant_id = excluded.tenant_id, token = excluded.token, updated_at = excluded.updated_at"
  ).bind(deviceId, tenantId, token, nowMs).run();
}
async function getFcmRegistration(db, deviceId) {
  const row = await db.prepare("SELECT device_id, tenant_id, updated_at FROM fcm_tokens WHERE device_id = ?").bind(deviceId).first();
  return row;
}
async function getFcmToken(db, deviceId) {
  const row = await db.prepare("SELECT token FROM fcm_tokens WHERE device_id = ?").bind(deviceId).first();
  return row?.token ?? null;
}
async function deleteFcmToken(db, deviceId) {
  await db.prepare("DELETE FROM fcm_tokens WHERE device_id = ?").bind(deviceId).run();
}
async function recordFcmSend(db, opts) {
  const id = newBillingId("fcm");
  await db.prepare(
    "INSERT INTO fcm_sends (id, tenant_id, device_id, kind, status, fcm_message_id, error, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)"
  ).bind(id, opts.tenantId, opts.deviceId, opts.kind, opts.status, opts.fcmMessageId ?? null, opts.error ?? null, opts.nowMs ?? Date.now()).run();
  return id;
}
async function sendFcm(env, db, opts) {
  const kind = opts.kind ?? "test";
  const nowMs = opts.nowMs ?? Date.now();
  if (!isFcmConfigured(env)) {
    let id2 = null;
    try {
      id2 = await recordFcmSend(db, { tenantId: opts.tenantId, deviceId: opts.deviceId, kind, status: "not_configured", error: "fcm_not_configured", nowMs });
    } catch {
      id2 = null;
    }
    return { ok: false, error: "not_configured", fcm_send_id: id2 };
  }
  const token = await getFcmToken(db, opts.deviceId);
  if (!token) {
    let id2 = null;
    try {
      id2 = await recordFcmSend(db, { tenantId: opts.tenantId, deviceId: opts.deviceId, kind, status: "no_token", error: "no_token_registered", nowMs });
    } catch {
      id2 = null;
    }
    return { ok: false, error: "no_token", fcm_send_id: id2 };
  }
  const minted = await mintAccessToken(env, nowMs);
  if (!minted.ok) {
    let id2 = null;
    try {
      id2 = await recordFcmSend(db, { tenantId: opts.tenantId, deviceId: opts.deviceId, kind, status: "failed", error: `token_mint_failed:${minted.detail ?? ""}`.slice(0, 120), nowMs });
    } catch {
      id2 = null;
    }
    return { ok: false, error: "token_mint_failed", detail: minted.detail, fcm_send_id: id2 };
  }
  const data = {
    title: opts.title,
    body: opts.body,
    kind,
    ...opts.data ?? {}
  };
  let res;
  try {
    res = await fetch(FCM_SEND_URL(minted.projectId), {
      method: "POST",
      headers: {
        Authorization: `Bearer ${minted.token}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        message: { token, data, android: { priority: "HIGH" } }
      })
    });
  } catch {
    let id2 = null;
    try {
      id2 = await recordFcmSend(db, { tenantId: opts.tenantId, deviceId: opts.deviceId, kind, status: "failed", error: "fetch_failed", nowMs });
    } catch {
      id2 = null;
    }
    return { ok: false, error: "fetch_failed", fcm_send_id: id2 };
  }
  if (!res.ok) {
    let fcmStatus = "";
    try {
      const errBody = await res.json();
      fcmStatus = errBody.error?.status ?? "";
    } catch {
      fcmStatus = "";
    }
    const errorLabel = `fcm_error:${res.status}${fcmStatus ? `:${fcmStatus}` : ""}`.slice(0, 120);
    if (res.status === 404 && fcmStatus === "UNREGISTERED") {
      try {
        await deleteFcmToken(db, opts.deviceId);
      } catch {
      }
    }
    let id2 = null;
    try {
      id2 = await recordFcmSend(db, { tenantId: opts.tenantId, deviceId: opts.deviceId, kind, status: "failed", error: errorLabel, nowMs });
    } catch {
      id2 = null;
    }
    return { ok: false, error: "fcm_error", status: res.status, detail: fcmStatus || void 0, fcm_send_id: id2 };
  }
  let messageId = "";
  try {
    messageId = (await res.json()).name ?? "";
  } catch {
    messageId = "";
  }
  let id = null;
  try {
    id = await recordFcmSend(db, { tenantId: opts.tenantId, deviceId: opts.deviceId, kind, status: "sent", fcmMessageId: messageId || null, nowMs });
  } catch {
    id = null;
  }
  return { ok: true, message_id: messageId, fcm_send_id: id ?? "" };
}

// src/tools.ts
var MAIN_TOOLS = [
  {
    name: "repo_map",
    description: "Build a keyword-ranked symbol map of a repo (line-based v1, ~4,000-token cap) so the architect can plan without dumping whole files.",
    gate: "read",
    args: {
      repo: { type: "string", required: true, description: "owner/name slug" },
      ref: { type: "string", required: true, description: "branch or commit SHA the map is built from" }
    }
  },
  {
    name: "read_file",
    description: "Read one file's current content (snapshot first, else the branch) so the editor has the exact text to rewrite.",
    gate: "read",
    args: {
      path: { type: "string", required: true, description: "repo-relative file path" }
    }
  },
  {
    name: "edit_file",
    description: "Rewrite one file completely via the editor LLM (one planned step, one file). Gate llm: one LLM call per invocation, job LLM budget applies.",
    gate: "llm",
    args: {
      path: { type: "string", required: true, description: "repo-relative file path" },
      action: { type: "string", required: true, description: "what to change, in plain words" }
    }
  },
  {
    name: "scan_edit",
    description: "Scan a proposed file content before commit: forbidden path + secret-shaped values + Python AST scan via the render worker. Blocked findings must go back to the editor as feedback, never silently dropped.",
    gate: "external",
    args: {
      path: { type: "string", required: true, description: "repo-relative file path of the proposed content" }
    }
  },
  {
    name: "commit_patches",
    description: "Commit one or more file contents on the job branch (auto-commit per change). Gate write: allowlisted repos + admin token only; never touches main directly.",
    gate: "write",
    args: {
      files: { type: "string[]", required: true, description: "repo-relative paths being committed" },
      message: { type: "string", required: true, description: "commit headline" }
    }
  },
  {
    name: "ci_poll",
    description: "Poll CI check-runs for a branch ref and return the verdict (pending / success / failure / unknown) with failing-check output for the fix loop.",
    gate: "read",
    args: {
      repo: { type: "string", required: true, description: "owner/name slug" },
      ref: { type: "string", required: true, description: "branch name or commit SHA to check" }
    }
  },
  {
    name: "create_pr",
    description: "Open a pull request with the evidence bundle as its body. Gate write: allowlisted repos + admin token only; the Main Executor never merges \u2014 the user merges, always.",
    gate: "write",
    args: {
      title: { type: "string", required: true, description: "PR title" },
      head: { type: "string", required: true, description: "job branch name" },
      base: { type: "string", required: true, description: "base branch (usually main)" }
    }
  }
];
function getMainTool(name) {
  return MAIN_TOOLS.find((t) => t.name === name);
}
function argTypeMatches(type, value) {
  if (type === "string") return typeof value === "string";
  if (type === "number") return typeof value === "number";
  if (type === "boolean") return typeof value === "boolean";
  if (type === "string[]") return Array.isArray(value) && value.every((v) => typeof v === "string");
  return false;
}
function validateToolArgs(def, args) {
  for (const [key, schema] of Object.entries(def.args)) {
    const value = args[key];
    if (value === void 0 || value === null) {
      if (schema.required) return { ok: false, error: `missing required arg: ${key}` };
      continue;
    }
    if (!argTypeMatches(schema.type, value)) {
      return { ok: false, error: `arg ${key} must be ${schema.type}` };
    }
  }
  return { ok: true };
}
async function invokeTool(def, args, handler) {
  const valid = validateToolArgs(def, args);
  if (!valid.ok) {
    return { ok: false, error: "invalid_tool_args", summary: valid.error };
  }
  try {
    return await handler(args);
  } catch {
    return { ok: false, error: "tool_failed", summary: "tool threw \u2014 see retry note" };
  }
}
function summarizeToolArgs(args) {
  return Object.entries(args).map(([k, v]) => {
    if (Array.isArray(v)) return `${k}=[${v.slice(0, 5).join(", ")}${v.length > 5 ? ", \u2026" : ""}]`;
    return `${k}=${String(v).slice(0, 80)}`;
  }).join(", ");
}

// src/main.ts
var MAIN_MAX_STEPS = 10;
var MAIN_MAX_STEPS_HARD = 20;
var MAIN_MAX_CALLS_PER_JOB = 40;
var MAIN_MAX_RETRIES_PER_STEP = 2;
var MAIN_MAX_JOBS_PER_TENANT_PER_DAY = 5;
var MAIN_REPO_MAP_CHAR_CAP = 16e3;
var MAIN_EDIT_MAX_BYTES = 64 * 1024;
var MAIN_ASK_MAX_CHARS = 2e3;
var MAIN_SNAPSHOT_MAX_FILES = 20;
var MAIN_SNAPSHOT_MAX_BYTES = 256 * 1024;
var MAIN_INLINE_STEPS_PER_RUN = 3;
var MAIN_RETRY_BACKOFF_MS = 10 * 6e4;
function newJobId(env) {
  if (env.idFn) return env.idFn();
  return `main-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}
function now2(env) {
  return env.nowMs ? env.nowMs() : Date.now();
}
function parseTranscript(job) {
  try {
    const arr = JSON.parse(job.transcript);
    return Array.isArray(arr) ? arr : [];
  } catch {
    return [];
  }
}
function parsePlan(job) {
  if (!job.plan) return null;
  try {
    const p = JSON.parse(job.plan);
    if (!p || !Array.isArray(p.steps)) return null;
    return { steps: p.steps, done: Array.isArray(p.done) ? p.done : [] };
  } catch {
    return null;
  }
}
async function getMainJob(db, jobId) {
  return await db.prepare("SELECT * FROM main_jobs WHERE id = ?").bind(jobId).first();
}
async function listPendingMainJobs(db, limit = 2) {
  const res = await db.prepare("SELECT * FROM main_jobs ORDER BY created_at ASC LIMIT 10").all();
  const steppable = ["received", "planned", "editing", "validating", "blocked_token"];
  return (res.results ?? []).filter((j2) => steppable.includes(j2.status)).slice(0, limit);
}
async function updateMainJob(db, jobId, patch, nowMs) {
  const sets = ["updated_at = ?"];
  const values = [nowMs ?? Date.now()];
  for (const [k, v] of Object.entries(patch)) {
    sets.push(`${k} = ?`);
    values.push(v);
  }
  await db.prepare(`UPDATE main_jobs SET ${sets.join(", ")} WHERE id = ?`).bind(...values, jobId).run();
}
async function appendTranscript(db, job, entry) {
  const entries = parseTranscript(job);
  entries.push({ at: entry.at ?? Date.now(), ...entry });
  const capped = entries.slice(-200);
  await updateMainJob(db, job.id, { transcript: JSON.stringify(capped) });
  job.transcript = JSON.stringify(capped);
}
async function savePlan(env, job, plan) {
  await updateMainJob(env.DB, job.id, { plan: JSON.stringify(plan) });
  job.plan = JSON.stringify(plan);
}
async function runMainTool(env, job, name, args, handler) {
  const def = getMainTool(name);
  const started = now2(env);
  const out = def ? await invokeTool(def, args, handler) : { ok: false, error: "unknown_tool", summary: `no such tool: ${name}` };
  const ms = now2(env) - started;
  await appendTranscript(env.DB, job, {
    phase: `tool:${name}`,
    note: `${summarizeToolArgs(args)} \u2192 ${out.ok ? "ok" : `fail: ${out.error ?? "tool_failed"}`} (${out.summary})`,
    ms,
    ok: out.ok
  });
  return out;
}
async function countJobsToday(db, tenantId, nowMs = Date.now()) {
  const dayStart = nowMs - nowMs % 864e5;
  const row = await db.prepare("SELECT COUNT(*) AS n FROM main_jobs WHERE tenant_id = ? AND created_at >= ?").bind(tenantId, dayStart).first();
  return row?.n ?? 0;
}
var FORBIDDEN_PATHS = [
  ".secrets/",
  "secrets/",
  ".env",
  ".pem",
  ".key",
  ".keystore",
  ".jks",
  "google-services.json",
  "credentials",
  "signing"
];
function isForbiddenPath(path) {
  const lower = path.toLowerCase();
  return FORBIDDEN_PATHS.some((f) => lower.includes(f));
}
var SECRET_PATTERNS = [
  { name: "github_pat", re: /ghp_[A-Za-z0-9]{20,}/ },
  { name: "groq_key", re: /gsk_[A-Za-z0-9]{20,}/ },
  { name: "google_api_key", re: /AIza[0-9A-Za-z_-]{20,}/ },
  { name: "stripe_live_key", re: /sk-live-[A-Za-z0-9]{10,}/ },
  { name: "slack_token", re: /xox[baprs]-[A-Za-z0-9-]{10,}/ },
  { name: "hf_token", re: /hf_[A-Za-z0-9]{20,}/ },
  { name: "private_key", re: /-----BEGIN (RSA |EC |OPENSSH )?PRIVATE KEY-----/ }
];
async function createMainJob(env, input) {
  const ask = (input.ask ?? "").trim();
  if (!ask || ask.length > MAIN_ASK_MAX_CHARS) {
    return { ok: false, error: "bad_request", detail: "ask 1..2000 chars chahiye" };
  }
  if (!isValidRepoSlug(input.repo)) {
    return { ok: false, error: "invalid_repo", detail: "repo owner/name shape me chahiye" };
  }
  const tenant = await getTenant(env.DB, input.tenantId);
  if (!tenant) return { ok: false, error: "tenant_not_found" };
  const today = await countJobsToday(env.DB, input.tenantId, now2(env));
  if (today >= MAIN_MAX_JOBS_PER_TENANT_PER_DAY) {
    return { ok: false, error: "daily_job_cap", detail: `Aaj ke ${MAIN_MAX_JOBS_PER_TENANT_PER_DAY} Main jobs ho chuke` };
  }
  const snapshot = input.snapshotFiles ?? [];
  if (snapshot.length > MAIN_SNAPSHOT_MAX_FILES) {
    return { ok: false, error: "bad_request", detail: `snapshot max ${MAIN_SNAPSHOT_MAX_FILES} files` };
  }
  let snapshotBytes = 0;
  for (const f of snapshot) {
    if (typeof f.path !== "string" || typeof f.content !== "string") {
      return { ok: false, error: "bad_request", detail: "snapshot file me path + content chahiye" };
    }
    if (isForbiddenPath(f.path)) {
      return { ok: false, error: "forbidden_path", detail: `snapshot me forbidden path: ${f.path}` };
    }
    snapshotBytes += f.content.length;
    if (f.content.length > MAIN_EDIT_MAX_BYTES) {
      return { ok: false, error: "bad_request", detail: `snapshot file too large: ${f.path}` };
    }
  }
  if (snapshotBytes > MAIN_SNAPSHOT_MAX_BYTES) {
    return { ok: false, error: "bad_request", detail: "snapshot total 256 KB se zyada" };
  }
  const id = newJobId(env);
  const createdAt = now2(env);
  const mode = isGitHubConfigured(env) ? "github" : "dry-run";
  const transcript = [
    {
      at: createdAt,
      phase: "created",
      note: `Job created (${mode} mode \u2014 ${mode === "dry-run" ? "GitHub token not set; patch will be authored + scanned, PR waits for the token" : "GitHub token set; full loop"})`,
      ...snapshot.length > 0 ? { files: snapshot } : {}
    }
  ];
  await env.DB.prepare(
    "INSERT INTO main_jobs (id, tenant_id, device_id, ask, repo, base_branch, branch, status, mode, plan, transcript, pr_url, pr_number, ci_status, scan_verdict, llm_calls, steps_used, retries_used, error, error_code, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, NULL, 'received', ?, NULL, ?, NULL, NULL, NULL, NULL, 0, 0, 0, NULL, NULL, ?, ?)"
  ).bind(id, input.tenantId, input.deviceId ?? null, ask, input.repo, input.baseBranch ?? "main", mode, JSON.stringify(transcript), createdAt, createdAt).run();
  const job = await getMainJob(env.DB, id);
  if (!job) return { ok: false, error: "api_error", detail: "job insert ke baad read nahi hua" };
  return { ok: true, job };
}
var CODE_EXTS = [".kt", ".java", ".ts", ".tsx", ".js", ".jsx", ".py", ".md", ".json", ".yml", ".yaml", ".toml", ".sql", ".gradle", ".xml"];
var SKIP_DIRS = ["node_modules/", "build/", "dist/", ".gradle/", ".git/", "assets/", "Pods/"];
var SKIP_SUFFIXES = [".lock", ".apk", ".aab", ".png", ".jpg", ".jpeg", ".gif", ".webp", ".mp3", ".mp4", ".so", ".dex"];
function isMappableFile(path) {
  if (SKIP_DIRS.some((d) => path.includes(d))) return false;
  if (SKIP_SUFFIXES.some((s) => path.toLowerCase().endsWith(s))) return false;
  return CODE_EXTS.some((e) => path.toLowerCase().endsWith(e));
}
function extractSymbols(path, content) {
  const lines = content.split("\n");
  const out = [];
  const push = (s) => {
    if (out.length < 20 && s) out.push(s);
  };
  for (const line of lines) {
    const t = line.trim();
    if (path.endsWith(".kt") || path.endsWith(".java")) {
      const m = /^(?:public |private |internal |protected )*(?:class|object|interface|fun|val|var)\s+([A-Za-z0-9_<>]+)/.exec(t);
      if (m) push(`${t.startsWith("fun") || t.includes(" fun ") ? "fun" : "type"} ${m[1]}`);
    } else if (/\.(ts|tsx|js|jsx)$/.test(path)) {
      const m = /^(?:export )?(?:async )?(?:function|class|const|interface|type)\s+([A-Za-z0-9_]+)/.exec(t);
      if (m) push(`${m[1]}`);
    } else if (path.endsWith(".py")) {
      const m = /^(?:def|class)\s+([A-Za-z0-9_]+)/.exec(t);
      if (m) push(`${m[1]}`);
    } else if (path.endsWith(".md")) {
      const m = /^#{1,3}\s+(.+)$/.exec(t);
      if (m) push(`# ${m[1].slice(0, 60)}`);
    }
  }
  return out;
}
async function buildRepoMap(env, owner, repo, ref, ask, snapshotFiles) {
  const keywords = ask.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length >= 3);
  const rank = (path) => {
    const lower = path.toLowerCase();
    let score = 0;
    for (const k of keywords) if (lower.includes(k)) score += 10;
    return score;
  };
  let entries = [];
  if (snapshotFiles) {
    entries = snapshotFiles.map((f) => ({ path: f.path, size: f.content.length, content: f.content }));
  } else {
    const tree = await listTree(env, owner, repo, ref);
    if (!tree.ok) {
      return {
        ok: false,
        error: tree.error,
        retryable: tree.error === "rate_limited" || tree.error === "fetch_failed",
        detail: "repo tree read nahi hua"
      };
    }
    entries = tree.data.entries.filter((e) => isMappableFile(e.path)).map((e) => ({ path: e.path, size: e.size }));
  }
  entries.sort((a, b) => rank(b.path) - rank(a.path) || (a.size ?? 0) - (b.size ?? 0));
  const mappable = entries.filter((e) => isMappableFile(e.path));
  const lines = [];
  let symbols = 0;
  let truncated = false;
  let fetched = 0;
  for (const e of mappable.slice(0, 200)) {
    let content = e.content;
    if (content === void 0 && fetched < 10 && rank(e.path) > 0) {
      const file = await getFileContent(env, owner, repo, e.path, ref);
      if (file.ok && file.data) {
        content = file.data.content;
        fetched++;
      }
    }
    const syms = content !== void 0 ? extractSymbols(e.path, content) : [];
    symbols += syms.length;
    const entry = `${e.path}${e.size !== void 0 ? ` (${e.size} B)` : ""}${syms.length > 0 ? "\n  - " + syms.join("\n  - ") : ""}`;
    if (lines.join("\n").length + entry.length > MAIN_REPO_MAP_CHAR_CAP) {
      truncated = true;
      break;
    }
    lines.push(entry);
  }
  const map = `Repo: ${owner}/${repo} @ ${ref} (${mappable.length} mappable files, ${symbols} symbols${truncated ? "; TRUNCATED to the repo-map cap" : ""})
` + lines.join("\n");
  return { ok: true, data: { map, files: mappable.length, symbols, truncated } };
}
async function scanEdit(env, path, content) {
  if (isForbiddenPath(path)) {
    return { verdict: "blocked", findings: [`forbidden path: ${path}`] };
  }
  const secretHits = SECRET_PATTERNS.filter((p) => p.re.test(content)).map((p) => p.name);
  if (secretHits.length > 0) {
    return { verdict: "blocked", findings: secretHits.map((s) => `secret-shaped value: ${s}`) };
  }
  if (path.endsWith(".py")) {
    const scan = await scanSkillCode(env, content, { fetchFn: env.fetchFn });
    if (scan.status === "findings") {
      return {
        verdict: "blocked",
        findings: scan.findings.map((f) => `line ${f.line}: ${f.pattern} \u2014 ${f.detail}`)
      };
    }
    if (scan.status === "pending") {
      return { verdict: "scan_unavailable", findings: [`render scan unavailable: ${scan.error ?? "unknown"}`] };
    }
  }
  return { verdict: "clean", findings: [] };
}
async function callMainLlm(env, job, phase, system, userText) {
  if (job.llm_calls >= MAIN_MAX_CALLS_PER_JOB) {
    return { ok: false, error: "job_llm_budget_exhausted" };
  }
  let config;
  try {
    config = loadRouterConfig(env);
  } catch {
    return { ok: false, error: "router_config_error" };
  }
  const turnId = `main-${job.id}-${phase}-${job.llm_calls + 1}`;
  const started = now2(env);
  const result = await routeLlm(
    {
      db: env.DB,
      fetchFn: env.fetchFn,
      masterKeyB64: env.KEY_ENC_SECRET,
      founderKey: env.FOUNDER_GEMINI_KEY,
      founderGroqKey: env.FOUNDER_GROQ_KEY,
      config
    },
    {
      tenant_id: job.tenant_id,
      device_id: job.device_id ?? void 0,
      turn_id: turnId,
      kind: "main_executor",
      messages: [{ role: "user", text: userText }],
      system
    }
  );
  const ms = now2(env) - started;
  const out = result.ok ? { ok: true, text: result.text ?? "", model: result.model, input_tokens: result.input_tokens, output_tokens: result.output_tokens, ms } : { ok: false, error: result.error_code ?? result.error ?? "llm_failed", ms };
  const newCalls = job.llm_calls + 1;
  await updateMainJob(env.DB, job.id, { llm_calls: newCalls });
  job.llm_calls = newCalls;
  await appendTranscript(env.DB, job, {
    phase: `llm:${phase}`,
    note: out.ok ? `model ${out.model ?? "?"} \u2014 ${out.input_tokens ?? 0} in / ${out.output_tokens ?? 0} out` : `LLM failed: ${out.error}`,
    model: out.model,
    input_tokens: out.input_tokens,
    output_tokens: out.output_tokens,
    ms,
    ok: out.ok
  });
  return out;
}
function stripFences(text) {
  let t = text.trim();
  t = t.replace(/^```[A-Za-z0-9_-]*\n/, "").replace(/\n```\s*$/, "");
  return t.trim();
}
var ARCHITECT_SYSTEM = 'You are the architect of the OmniJarvis Main Executor. You plan small, safe code changes. Output JSON only, no prose. Plan at most 5 steps. One file per step. Never touch secrets, credentials, keys, or licence files. Never add dependencies. Prefer the smallest change that satisfies the ask. If the ask is unclear or needs a decision only the user can make, return {"question": "..."} instead of a plan. Plan shape: {"steps": [{"id": "s1", "title": "...", "file": "path/to/file", "action": "what to change"}]}';
var EDITOR_SYSTEM = "You are the editor of the OmniJarvis Main Executor. You apply one planned step to one file. Output the COMPLETE new file content only \u2014 no diff, no prose, no fences. Keep the existing style. Minimal change. Never insert secrets, tokens, or credentials. Never add dependencies.";
function slugifyAsk(ask) {
  return ask.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "task";
}
var TOKEN_UNBLOCK_INSTRUCTIONS = 'GitHub token not set. The Main Executor authored + scanned this patch and queued the PR body \u2014 it cannot push or open the PR until the admin sets the token once as a Worker secret: create a GitHub Personal Access Token (classic, repo scope \u2014 read + write on raj3kk/jarvis-agent-app and raj3kk/omnijarvis-server), then set it with the Cloudflare Secrets API: PUT /accounts/{account_id}/workers/scripts/omnijarvis-hub/secrets with {"name": "GITHUB_ADMIN_TOKEN", "text": "<token>", "type": "secret_text"}. Then re-run POST /api/main/step {"job_id": "<id>"} to resume \u2014 no rebuild needed.';
async function loadMainRecall(db, tenantId, opts) {
  const patterns = await loadApprovedPatterns(db, 20);
  const memories = await listMemoriesByKind(db, tenantId, "admin_training", 10);
  const base = {
    patterns: patterns.map((p) => ({ template: p.template, source: p.source })),
    memories: memories.map((m) => ({ content: m.content, kind: m.kind })),
    semantic: []
  };
  if (opts?.ask?.trim() && opts.embedDeps) {
    try {
      const emb = await embedText(opts.embedDeps, tenantId, opts.ask.trim(), `main-recall-${Date.now()}`);
      if (emb.ok) {
        const { hits, source } = await searchMemoriesSemantic(db, tenantId, emb.embedding, 5, {
          qdrantEnv: opts.qdrantEnv ?? {},
          fetchFn: opts.fetchFn
        });
        const seen = new Set(memories.map((m) => m.id));
        base.semantic = hits.filter((h) => !seen.has(h.id)).map((h) => ({ content: h.content, kind: h.kind }));
        base.semanticSource = source;
      }
    } catch {
    }
  }
  return base;
}
function formatMainRecall(recall) {
  const lines = [];
  if (recall.patterns.length > 0) {
    lines.push("Learned guidance (approved patterns \u2014 [admin] outranks [user]; if one conflicts with the repo map, the [admin] row wins and say so in the plan):");
    for (const p of recall.patterns) {
      lines.push(`- [${p.source}] ${p.template}`);
    }
  }
  if (recall.memories.length > 0) {
    lines.push("Admin training memories:");
    for (const m of recall.memories) {
      lines.push(`- ${m.content}`);
    }
  }
  if (recall.semantic.length > 0) {
    lines.push(`Relevant memories (semantic match, via ${recall.semanticSource ?? "d1"}):`);
    for (const m of recall.semantic) {
      lines.push(`- ${m.content}`);
    }
  }
  return lines.join("\n");
}
async function stepLocalize(env, job) {
  const parsed = parseRepoSlug(job.repo);
  if (!parsed) return { done: false, note: "invalid repo slug", error: "invalid_repo" };
  const { owner, name } = parsed;
  const snapshot = parseTranscript(job).find((e) => e.phase === "created" && e.files)?.files;
  let ref = job.base_branch;
  if (!snapshot) {
    const head = await getBranchHead(env, owner, name, job.base_branch);
    if (!head.ok) {
      return {
        done: false,
        retryable: head.error === "rate_limited" || head.error === "fetch_failed",
        note: `base branch head read failed: ${head.error}`,
        error: head.error
      };
    }
    ref = head.data;
  }
  const mapOut = await runMainTool(env, job, "repo_map", { repo: job.repo, ref }, async () => {
    const r = await buildRepoMap(env, owner, name, ref, job.ask, snapshot);
    if (!r.ok) return { ok: false, error: r.error, summary: r.detail ?? r.error };
    return {
      ok: true,
      data: r.data,
      summary: `${r.data.files} files, ${r.data.symbols} symbols${r.data.truncated ? " (truncated)" : ""}`
    };
  });
  if (!mapOut.ok || !mapOut.data) {
    return {
      done: false,
      retryable: mapOut.error === "rate_limited" || mapOut.error === "fetch_failed",
      note: `repo map failed: ${mapOut.error}`,
      error: mapOut.error
    };
  }
  const mapRes = { ok: true, data: mapOut.data };
  let recallBlock = "";
  try {
    const recall = await loadMainRecall(env.DB, job.tenant_id, {
      ask: job.ask,
      embedDeps: {
        db: env.DB,
        masterKeyB64: env.KEY_ENC_SECRET,
        founderKey: env.FOUNDER_GEMINI_KEY,
        config: loadRouterConfig(env)
      },
      qdrantEnv: env
    });
    const adminPatterns = recall.patterns.filter((p) => p.source === "admin").length;
    await appendTranscript(env.DB, job, {
      phase: "recall",
      note: `recall loaded: ${recall.patterns.length} patterns (${adminPatterns} admin) + ${recall.memories.length} admin memories + ${recall.semantic.length} semantic (${recall.semanticSource ?? "none"})`
    });
    recallBlock = formatMainRecall(recall);
  } catch {
    await appendTranscript(env.DB, job, {
      phase: "recall",
      note: "recall read failed \u2014 planning without it"
    });
  }
  const call = await callMainLlm(
    env,
    job,
    "architect",
    ARCHITECT_SYSTEM,
    `Ask: ${job.ask}

Repo map:
${mapRes.data.map}${recallBlock ? `

${recallBlock}` : ""}`
  );
  if (!call.ok) {
    if (call.error === "job_llm_budget_exhausted") return { done: false, note: "job LLM budget exhausted", error: call.error };
    return { done: false, retryable: true, note: `architect call failed: ${call.error}`, error: call.error };
  }
  let parsedPlan = null;
  try {
    parsedPlan = JSON.parse(stripFences(call.text ?? ""));
  } catch {
    parsedPlan = null;
  }
  if (!parsedPlan) {
    const retry = await callMainLlm(env, job, "architect-retry", ARCHITECT_SYSTEM, `Ask: ${job.ask}

Return JSON only \u2014 no prose, no fences. Shape: {"steps": [{"id": "s1", "title": "...", "file": "path/to/file", "action": "..."}]}`);
    if (!retry.ok) return { done: false, retryable: true, note: `architect retry failed: ${retry.error}`, error: retry.error };
    try {
      parsedPlan = JSON.parse(stripFences(retry.text ?? ""));
    } catch {
      parsedPlan = null;
    }
  }
  if (!parsedPlan) {
    await updateMainJob(env.DB, job.id, {
      status: "parked",
      error_code: "need_info",
      error: "Main samajh nahi paya \u2014 ask ko chota aur saaf karke dobara bhejo."
    });
    return { done: true, note: "plan unparseable \u2014 parked with a question" };
  }
  if (typeof parsedPlan.question === "string" && parsedPlan.question.trim()) {
    await updateMainJob(env.DB, job.id, {
      status: "parked",
      error_code: "need_info",
      error: parsedPlan.question.trim().slice(0, 500)
    });
    return { done: true, note: "architect asked a question \u2014 parked" };
  }
  const rawSteps = Array.isArray(parsedPlan.steps) ? parsedPlan.steps : [];
  const steps = [];
  for (const s of rawSteps.slice(0, 5)) {
    const step = s;
    if (typeof step.title !== "string" || typeof step.file !== "string" || typeof step.action !== "string") continue;
    if (isForbiddenPath(step.file)) continue;
    steps.push({
      id: typeof step.id === "string" ? step.id : `s${steps.length + 1}`,
      title: step.title.slice(0, 200),
      file: step.file.slice(0, 300),
      action: step.action.slice(0, 500)
    });
  }
  if (steps.length === 0) {
    await updateMainJob(env.DB, job.id, {
      status: "parked",
      error_code: "need_info",
      error: "Plan me koi valid step nahi bana \u2014 ask ko saaf karke dobara bhejo."
    });
    return { done: true, note: "plan had no valid steps \u2014 parked" };
  }
  const plan = { steps, done: [] };
  await updateMainJob(env.DB, job.id, { plan: JSON.stringify(plan), status: "planned", error: null, error_code: null });
  job.plan = JSON.stringify(plan);
  return { done: true, note: `plan ready: ${steps.length} step(s)` };
}
async function currentFileContent(env, job, owner, name, filePath) {
  const snapshot = parseTranscript(job).find((e) => e.phase === "created" && e.files)?.files;
  if (snapshot) {
    const snap = snapshot.find((f) => f.path === filePath);
    if (snap) {
      const patches = parseTranscript(job).filter((e) => e.phase === "patch" && e.patch?.path === filePath);
      const latest = patches.length > 0 ? patches[patches.length - 1].patch.content : snap.content;
      return { ok: true, content: latest, exists: true };
    }
    const patch = parseTranscript(job).find((e) => e.phase === "patch" && e.patch?.path === filePath);
    if (patch?.patch) return { ok: true, content: patch.patch.content, exists: true };
    return { ok: true, content: "", exists: false };
  }
  const ref = job.branch ?? job.base_branch;
  const file = await getFileContent(env, owner, name, filePath, ref);
  if (!file.ok) {
    return { ok: false, error: file.error, retryable: file.error === "rate_limited" || file.error === "fetch_failed" };
  }
  if (!file.data) return { ok: true, content: "", exists: false };
  return { ok: true, content: file.data.content, exists: true };
}
async function commitPatches(env, job, owner, name, patches, message) {
  let branch = job.branch;
  let head;
  const baseHead = await getBranchHead(env, owner, name, job.base_branch);
  if (!baseHead.ok) {
    return { ok: false, error: baseHead.error, retryable: baseHead.error === "rate_limited" || baseHead.error === "fetch_failed" };
  }
  if (!branch) {
    branch = `agent-mode/${slugifyAsk(job.ask)}-${job.id.slice(-6)}`;
    const created = await createBranch(env, owner, name, branch, baseHead.data);
    if (!created.ok) {
      if (created.error === "github_not_configured") return { ok: false, error: "github_not_configured" };
      return { ok: false, error: created.error, retryable: created.error === "rate_limited" || created.error === "fetch_failed" };
    }
    head = baseHead.data;
  } else {
    const headRes = await getBranchHead(env, owner, name, branch);
    if (!headRes.ok) {
      return { ok: false, error: headRes.error, retryable: headRes.error === "rate_limited" || headRes.error === "fetch_failed" };
    }
    head = headRes.data;
  }
  const commit = await createCommitOnBranch(env, owner, name, {
    branch,
    message,
    files: patches.map((p) => ({ path: p.path, contents: p.content })),
    expectedHeadOid: head
  });
  if (!commit.ok) {
    if (commit.error === "tip_moved") {
      const fresh = await getBranchHead(env, owner, name, branch);
      if (!fresh.ok) return { ok: false, error: fresh.error, retryable: true };
      const retry = await createCommitOnBranch(env, owner, name, {
        branch,
        message,
        files: patches.map((p) => ({ path: p.path, contents: p.content })),
        expectedHeadOid: fresh.data
      });
      if (!retry.ok) return { ok: false, error: retry.error, retryable: retry.error === "rate_limited" || retry.error === "fetch_failed" };
      await updateMainJob(env.DB, job.id, { branch });
      job.branch = branch;
      return { ok: true, head: retry.data };
    }
    if (commit.error === "github_not_configured") return { ok: false, error: "github_not_configured" };
    return { ok: false, error: commit.error, retryable: commit.error === "rate_limited" || commit.error === "fetch_failed" };
  }
  await updateMainJob(env.DB, job.id, { branch });
  job.branch = branch;
  return { ok: true, head: commit.data };
}
async function stepEdit(env, job) {
  const parsed = parseRepoSlug(job.repo);
  if (!parsed) return { done: false, note: "invalid repo slug", error: "invalid_repo" };
  const { owner, name } = parsed;
  const plan = parsePlan(job);
  if (!plan) return { done: false, note: "no plan on an editing job", error: "no_plan" };
  const next = plan.steps.find((s) => !plan.done.includes(s.id));
  if (!next) {
    await updateMainJob(env.DB, job.id, { status: "validating" });
    job.status = "validating";
    return stepValidate(env, job);
  }
  const curOut = await runMainTool(env, job, "read_file", { path: next.file }, async () => {
    const r = await currentFileContent(env, job, owner, name, next.file);
    if (!r.ok) return { ok: false, error: r.error, summary: `read failed: ${r.error}` };
    return { ok: true, data: r, summary: r.exists ? `${r.content.length} B` : "not found" };
  });
  const cur = curOut.data;
  if (!cur) {
    return { done: false, retryable: true, note: `file read failed: ${curOut.error ?? "tool_failed"}`, error: curOut.error ?? "tool_failed" };
  }
  if (!cur.ok) {
    return { done: false, retryable: cur.retryable, note: `file read failed: ${cur.error}`, error: cur.error };
  }
  const isCreate = /create|new file|add/i.test(next.action) || !cur.exists;
  if (!cur.exists && !isCreate) {
    plan.done.push(next.id);
    await updateMainJob(env.DB, job.id, { plan: JSON.stringify(plan) });
    job.plan = JSON.stringify(plan);
    await appendTranscript(env.DB, job, { phase: "edit", note: `step ${next.id} skipped \u2014 file not found and action does not create it: ${next.file}` });
    return { done: true, note: `step ${next.id} skipped (file not found)` };
  }
  const feedbackBlock = next.feedback ? `

Previous attempt was rejected by the scan \u2014 fix ONLY these issues, change nothing else:
${next.feedback}
` : "";
  const call = await callMainLlm(
    env,
    job,
    "editor",
    EDITOR_SYSTEM,
    `Step: ${next.title}
Action: ${next.action}

Current file content (${next.file}${cur.exists ? "" : " \u2014 NEW FILE"}):
${cur.content}${feedbackBlock}

Return the complete new file content.`
  );
  if (!call.ok) {
    if (call.error === "job_llm_budget_exhausted") return { done: false, note: "job LLM budget exhausted", error: call.error };
    return { done: false, retryable: true, note: `editor call failed: ${call.error}`, error: call.error };
  }
  const newContent = stripFences(call.text ?? "");
  if (!newContent || newContent === cur.content) {
    next.retries = (next.retries ?? 0) + 1;
    await savePlan(env, job, plan);
    if (next.retries > MAIN_MAX_RETRIES_PER_STEP) {
      plan.done.push(next.id);
      await savePlan(env, job, plan);
      await appendTranscript(env.DB, job, { phase: "edit", note: `step ${next.id} dropped \u2014 editor returned no change after ${MAIN_MAX_RETRIES_PER_STEP} retries` });
      return { done: true, note: `step ${next.id} dropped (no change)` };
    }
    return { done: false, retryable: true, note: `editor returned no change (retry ${next.retries}/${MAIN_MAX_RETRIES_PER_STEP})`, error: "editor_no_change" };
  }
  if (newContent.length > MAIN_EDIT_MAX_BYTES) {
    return { done: false, note: "editor output exceeds the 64 KB edit cap", error: "edit_too_large" };
  }
  const scanOut = await runMainTool(env, job, "scan_edit", { path: next.file }, async () => {
    const v = await scanEdit(env, next.file, newContent);
    return {
      ok: v.verdict !== "blocked",
      data: v,
      error: v.verdict === "blocked" ? "scan_blocked" : void 0,
      summary: `${v.verdict}${v.findings.length > 0 ? `: ${v.findings.slice(0, 3).join("; ")}` : ""}`
    };
  });
  const scan = scanOut.data ?? {
    verdict: "scan_unavailable",
    findings: ["scan tool failed \u2014 proceeding; CI is the real test"]
  };
  await updateMainJob(env.DB, job.id, { scan_verdict: scan.verdict });
  job.scan_verdict = scan.verdict;
  if (scan.verdict === "blocked") {
    next.feedback = scan.findings.join("; ").slice(0, 1e3);
    next.retries = (next.retries ?? 0) + 1;
    await savePlan(env, job, plan);
    if (next.retries > MAIN_MAX_RETRIES_PER_STEP) {
      plan.done.push(next.id);
      await savePlan(env, job, plan);
      return { done: true, note: `step ${next.id} dropped (scan blocked after retries)` };
    }
    return { done: false, retryable: true, note: `scan blocked step ${next.id}: ${scan.findings.join("; ")}`, error: "scan_blocked" };
  }
  if (scan.verdict === "clean" && next.feedback) {
    next.feedback = void 0;
  }
  if (job.mode === "dry-run") {
    await appendTranscript(env.DB, job, {
      phase: "patch",
      note: `patch authored for ${next.file} (dry-run \u2014 queued, not pushed)`,
      patch: { path: next.file, content: newContent }
    });
  } else {
    const commitOut = await runMainTool(env, job, "commit_patches", { files: [next.file], message: `Main Executor: ${next.title} (${job.id})` }, async () => {
      const r = await commitPatches(env, job, owner, name, [{ path: next.file, content: newContent }], `Main Executor: ${next.title} (${job.id})`);
      if (!r.ok) return { ok: false, error: r.error, summary: `commit failed: ${r.error}` };
      return { ok: true, data: r, summary: `committed on ${job.branch} (${r.head.slice(0, 7)})` };
    });
    const committed = commitOut.data;
    if (!committed) {
      return { done: false, retryable: true, note: `commit failed: ${commitOut.error ?? "tool_failed"}`, error: commitOut.error ?? "tool_failed" };
    }
    if (!committed.ok) {
      if (committed.error === "github_not_configured") {
        await updateMainJob(env.DB, job.id, { mode: "dry-run" });
        job.mode = "dry-run";
        await appendTranscript(env.DB, job, {
          phase: "patch",
          note: `token gone mid-job \u2014 patch for ${next.file} queued as dry-run`,
          patch: { path: next.file, content: newContent }
        });
      } else {
        return { done: false, retryable: committed.retryable, note: `commit failed: ${committed.error}`, error: committed.error };
      }
    } else {
      await appendTranscript(env.DB, job, { phase: "commit", note: `committed ${next.file} on ${job.branch} (${committed.head.slice(0, 7)})` });
    }
  }
  plan.done.push(next.id);
  const allDone = plan.steps.every((s) => plan.done.includes(s.id));
  await updateMainJob(env.DB, job.id, { plan: JSON.stringify(plan), status: allDone ? "validating" : "editing" });
  job.plan = JSON.stringify(plan);
  job.status = allDone ? "validating" : "editing";
  if (allDone) return stepValidate(env, job);
  return { done: true, note: `step ${next.id} done (${next.file})` };
}
async function stepValidate(env, job) {
  const parsed = parseRepoSlug(job.repo);
  if (!parsed) return { done: false, note: "invalid repo slug", error: "invalid_repo" };
  const { owner, name } = parsed;
  if (job.mode === "dry-run") {
    await updateMainJob(env.DB, job.id, { ci_status: "skipped_dry_run" });
    job.ci_status = "skipped_dry_run";
    return stepPr(env, job);
  }
  if (!job.branch) {
    await updateMainJob(env.DB, job.id, { ci_status: "no_changes" });
    job.ci_status = "no_changes";
    return stepPr(env, job);
  }
  const branch = job.branch;
  const checksOut = await runMainTool(env, job, "ci_poll", { repo: job.repo, ref: branch }, async () => {
    const r = await getCheckSummary(env, owner, name, branch);
    if (!r.ok) return { ok: false, error: r.error, summary: `CI poll failed: ${r.error}` };
    return { ok: true, data: r, summary: `${r.data.state} (${r.data.checks.length} check(s))` };
  });
  const checks = checksOut.data;
  if (!checks) {
    return { done: false, retryable: true, note: `CI poll failed: ${checksOut.error ?? "tool_failed"}`, error: checksOut.error ?? "tool_failed" };
  }
  if (!checks.ok) {
    return { done: false, retryable: checks.error === "rate_limited" || checks.error === "fetch_failed", note: `CI poll failed: ${checks.error}`, error: checks.error };
  }
  if (checks.data.state === "pending") {
    return { done: false, retryable: true, note: "CI still running \u2014 will re-poll next tick", error: "ci_pending" };
  }
  if (checks.data.state === "unknown") {
    await updateMainJob(env.DB, job.id, { ci_status: "unknown" });
    job.ci_status = "unknown";
    await appendTranscript(env.DB, job, { phase: "ci", note: "no CI checks on this branch \u2014 proceeding to PR with the note in the body" });
    return stepPr(env, job);
  }
  if (checks.data.state === "success") {
    await updateMainJob(env.DB, job.id, { ci_status: "success" });
    job.ci_status = "success";
    await appendTranscript(env.DB, job, { phase: "ci", note: `CI green (${checks.data.checks.length} check(s))` });
    return stepPr(env, job);
  }
  const failed = checks.data.checks.filter((c) => c.conclusion === "failure" || c.conclusion === "cancelled" || c.conclusion === "timed_out");
  await updateMainJob(env.DB, job.id, { ci_status: "failed" });
  job.ci_status = "failed";
  await appendTranscript(env.DB, job, {
    phase: "ci",
    note: `CI failed: ${failed.map((f) => `${f.name}${f.output ? ` \u2014 ${f.output}` : ""}`).join("; ")}`
  });
  if (job.retries_used >= MAIN_MAX_RETRIES_PER_STEP) {
    return stepPr(env, job);
  }
  const plan = parsePlan(job);
  if (!plan) return stepPr(env, job);
  const lastEdited = [...parseTranscript(job)].reverse().find((e) => e.phase === "commit" || e.phase === "patch");
  const fixFile = lastEdited?.patch?.path ?? plan.steps[plan.steps.length - 1]?.file ?? "";
  if (!fixFile) return stepPr(env, job);
  const fixStep = {
    id: `fix-ci-${job.retries_used + 1}`,
    title: "Fix failing CI",
    file: fixFile,
    action: `Fix the CI failure. Failing checks: ${failed.map((f) => `${f.name}${f.output ? ` (${f.output})` : ""}`).join("; ")}. Change only what the failure needs.`
  };
  plan.steps.push(fixStep);
  job.retries_used += 1;
  await updateMainJob(env.DB, job.id, { plan: JSON.stringify(plan), retries_used: job.retries_used, status: "editing" });
  job.plan = JSON.stringify(plan);
  job.status = "editing";
  return { done: true, note: `CI failed \u2014 fix step queued (retry ${job.retries_used}/${MAIN_MAX_RETRIES_PER_STEP})` };
}
function formatTrajectoryForPr(job) {
  const entries = parseTranscript(job).slice(-30);
  if (entries.length === 0) return "(no trajectory recorded)";
  const lines = entries.map((e) => `- ${e.phase}: ${(e.note ?? "").slice(0, 140)}`);
  let out = lines.join("\n");
  if (out.length > 6e3) out = `${out.slice(0, 6e3)}
- \u2026 (truncated)`;
  return out;
}
function buildPrBody(job, plan) {
  const steps = plan ? plan.steps.map((s) => `- [${plan.done.includes(s.id) ? "x" : " "}] ${s.title} (${s.file})`).join("\n") : "(no plan)";
  const transcript = parseTranscript(job);
  const llmCalls = transcript.filter((e) => e.phase.startsWith("llm:"));
  const models = [...new Set(llmCalls.map((e) => e.model).filter(Boolean))].join(", ") || "none";
  const patches = transcript.filter((e) => e.phase === "patch");
  return `# Main Executor proposal

Ask: ${job.ask}

## Plan
${steps}

## Evidence
- Scan: ${job.scan_verdict ?? "not run"}${job.scan_verdict === "scan_unavailable" ? " (render worker unreachable \u2014 CI is the real test)" : ""}
- CI: ${job.ci_status ?? "not run"}
- LLM calls: ${job.llm_calls} (models: ${models})
- Steps used: ${job.steps_used}
` + (patches.length > 0 ? `- Patches queued (dry-run): ${patches.map((p) => p.patch?.path).join(", ")}
` : "") + `
## Trajectory
${formatTrajectoryForPr(job)}

## Reviewer notes
- Proposed by the OmniJarvis Main Executor (server, global). Merge only after review.
- This PR was never merged by the agent \u2014 the user merges, always.
- Job: ${job.id} \xB7 repo ${job.repo} \xB7 base ${job.base_branch}
`;
}
async function stepPr(env, job) {
  const parsed = parseRepoSlug(job.repo);
  if (!parsed) return { done: false, note: "invalid repo slug", error: "invalid_repo" };
  const { owner, name } = parsed;
  const plan = parsePlan(job);
  const body = buildPrBody(job, plan);
  const title = `Main Executor: ${job.ask.slice(0, 80)}`;
  if (job.mode === "dry-run") {
    await updateMainJob(env.DB, job.id, {
      status: "blocked_token",
      error_code: "github_token_not_configured",
      error: TOKEN_UNBLOCK_INSTRUCTIONS
    });
    await appendTranscript(env.DB, job, { phase: "pr-queued", note: "PR body + evidence bundle queued (dry-run). Patch is in the transcript; the PR opens when the token is set." });
    return { done: true, note: "dry-run complete \u2014 PR queued, blocked on the GitHub token" };
  }
  if (!isWriteRepo(owner, name)) {
    await updateMainJob(env.DB, job.id, {
      status: "blocked_token",
      error_code: "repo_not_writable",
      error: `Main writes only to raj3kk/jarvis-agent-app and raj3kk/omnijarvis-server. ${job.repo} is propose-only \u2014 the patch is in the transcript for the phone to apply.`
    });
    return { done: true, note: "repo not in the write allowlist \u2014 propose-only" };
  }
  if (!job.branch) {
    await updateMainJob(env.DB, job.id, { status: "partial", error_code: "no_changes", error: "Koi change commit nahi hua \u2014 PR kholne ke liye kuch nahi." });
    return { done: true, note: "no branch \u2014 nothing to PR" };
  }
  const branch = job.branch;
  const prOut = await runMainTool(env, job, "create_pr", { title, head: branch, base: job.base_branch }, async () => {
    const r = await createPullRequest(env, owner, name, { title, body, head: branch, base: job.base_branch });
    if (!r.ok) return { ok: false, error: r.error, summary: `PR create failed: ${r.error}` };
    return { ok: true, data: r, summary: `PR #${r.data.number} opened` };
  });
  const pr = prOut.data;
  if (!pr) {
    if (prOut.error === "github_not_configured") {
      await updateMainJob(env.DB, job.id, { status: "blocked_token", error_code: "github_token_not_configured", error: TOKEN_UNBLOCK_INSTRUCTIONS });
      return { done: true, note: "token gone before PR \u2014 queued as blocked_token" };
    }
    return { done: false, retryable: prOut.error === "rate_limited" || prOut.error === "fetch_failed", note: `PR create failed: ${prOut.error}`, error: prOut.error };
  }
  if (!pr.ok) {
    if (pr.error === "github_not_configured") {
      await updateMainJob(env.DB, job.id, { status: "blocked_token", error_code: "github_token_not_configured", error: TOKEN_UNBLOCK_INSTRUCTIONS });
      return { done: true, note: "token gone before PR \u2014 queued as blocked_token" };
    }
    return { done: false, retryable: pr.error === "rate_limited" || pr.error === "fetch_failed", note: `PR create failed: ${pr.error}`, error: pr.error };
  }
  const needsWork = job.ci_status === "failed";
  await updateMainJob(env.DB, job.id, {
    status: needsWork ? "pr_open_needs_work" : "pr_open",
    pr_url: pr.data.html_url,
    pr_number: pr.data.number,
    error: null,
    error_code: null
  });
  await appendTranscript(env.DB, job, { phase: "pr", note: `PR #${pr.data.number} opened: ${pr.data.html_url}${needsWork ? " (needs-work \u2014 CI failed)" : ""}` });
  if (job.device_id) {
    try {
      await sendFcm(env, env.DB, {
        tenantId: job.tenant_id,
        deviceId: job.device_id,
        title: "Jarvis: proposal ready",
        body: `Main Executor ne ${job.repo} ke liye PR #${pr.data.number} banaya \u2014 review karke merge karo.`,
        kind: "main_pr",
        data: { job_id: job.id, pr_url: pr.data.html_url }
      });
    } catch {
    }
  }
  return { done: true, note: `PR #${pr.data.number} opened${needsWork ? " (needs-work)" : ""}` };
}
async function resumeBlockedToken(env, job) {
  const parsed = parseRepoSlug(job.repo);
  if (!parsed) return { done: false, note: "invalid repo slug", error: "invalid_repo" };
  const { owner, name } = parsed;
  const patches = parseTranscript(job).filter((e) => e.phase === "patch" && e.patch).map((e) => e.patch);
  if (patches.length === 0) {
    await updateMainJob(env.DB, job.id, { status: "partial", error_code: "no_changes", error: "Queued patch nahi mila \u2014 PR kholne ke liye kuch nahi." });
    return { done: true, note: "blocked_token resumed but no queued patches" };
  }
  const commitOut = await runMainTool(env, job, "commit_patches", { files: patches.map((p) => p.path), message: `Main Executor: ${job.ask.slice(0, 80)} (${job.id})` }, async () => {
    const r = await commitPatches(env, job, owner, name, patches, `Main Executor: ${job.ask.slice(0, 80)} (${job.id})`);
    if (!r.ok) return { ok: false, error: r.error, summary: `commit failed: ${r.error}` };
    return { ok: true, data: r, summary: `committed on ${job.branch} (${r.head.slice(0, 7)})` };
  });
  const committed = commitOut.data;
  if (!committed) {
    return { done: false, retryable: true, note: `queued-patch commit failed: ${commitOut.error ?? "tool_failed"}`, error: commitOut.error ?? "tool_failed" };
  }
  if (!committed.ok) {
    return { done: false, retryable: committed.retryable, note: `queued-patch commit failed: ${committed.error}`, error: committed.error };
  }
  await updateMainJob(env.DB, job.id, { mode: "github", status: "validating", error: null, error_code: null });
  job.mode = "github";
  job.status = "validating";
  await appendTranscript(env.DB, job, { phase: "commit", note: `queued patches committed on ${job.branch} (${committed.head.slice(0, 7)}) \u2014 token is live` });
  return stepValidate(env, job);
}
async function runMainStep(env, jobId, opts) {
  const job = await getMainJob(env.DB, jobId);
  if (!job) return { ok: false, error: "job_not_found" };
  const terminal = ["pr_open", "pr_open_needs_work", "done", "failed", "cancelled"];
  if (terminal.includes(job.status)) return { ok: false, error: "job_not_steppable", detail: `job already ${job.status}` };
  if (job.status === "paused") return { ok: false, error: "job_paused", detail: "job paused by admin \u2014 resume it from /admin first" };
  if (job.status === "parked") return { ok: false, error: "job_parked_needs_info", detail: job.error ?? void 0 };
  if (job.status === "partial" && !opts?.resume) {
    return { ok: false, error: "job_partial_resume_required", detail: "resume:true ke saath dobara chalao (max 20 steps total)" };
  }
  if (job.steps_used >= MAIN_MAX_STEPS_HARD) {
    return { ok: false, error: "job_max_steps", detail: `hard cap ${MAIN_MAX_STEPS_HARD} steps reached` };
  }
  if (job.status === "partial" && opts?.resume) {
    await updateMainJob(env.DB, job.id, { status: "editing", error: null, error_code: null });
    job.status = "editing";
  }
  let outcome;
  try {
    if (job.status === "blocked_token") {
      if (!isGitHubConfigured(env)) {
        return { ok: false, error: "github_token_not_configured", detail: "Token set hone tak job yahin ruka rahega \u2014 no rebuild needed when it lands." };
      }
      outcome = await resumeBlockedToken(env, job);
    } else if (job.status === "received") {
      outcome = await stepLocalize(env, job);
    } else if (job.status === "planned" || job.status === "editing") {
      outcome = await stepEdit(env, job);
    } else {
      outcome = await stepValidate(env, job);
    }
  } catch (e) {
    await insertTrace(env.DB, job.tenant_id, job.device_id ?? "", "main_step_failed", {
      job_id: job.id,
      error: String(e?.message ?? e).slice(0, 200)
    });
    return { ok: false, error: "api_error", retryable: true, detail: "step crashed \u2014 trace recorded, next tick retries" };
  }
  if (!outcome.done) {
    if (outcome.error === "job_llm_budget_exhausted") {
      await updateMainJob(env.DB, job.id, { status: "partial", error_code: "job_llm_budget_exhausted", error: `Job ka LLM budget (${MAIN_MAX_CALLS_PER_JOB} calls) khatam \u2014 resume:true se aage badha sakte ho.` });
      const updated2 = await getMainJob(env.DB, job.id);
      return { ok: true, job: updated2 ?? job, note: "job LLM budget exhausted \u2014 partial" };
    }
    if (!outcome.retryable) {
      await updateMainJob(env.DB, job.id, { status: "failed", error_code: outcome.error ?? "step_failed", error: outcome.note.slice(0, 500) });
      const updated2 = await getMainJob(env.DB, job.id);
      return { ok: true, job: updated2 ?? job, note: `job failed: ${outcome.note}` };
    }
    await appendTranscript(env.DB, job, { phase: "retry", note: outcome.note });
    const updated = await getMainJob(env.DB, job.id);
    return { ok: false, error: outcome.error ?? "retryable", retryable: true, detail: outcome.note };
  }
  const fresh = await getMainJob(env.DB, job.id);
  const stepsUsed = (fresh?.steps_used ?? job.steps_used) + 1;
  await updateMainJob(env.DB, job.id, { steps_used: stepsUsed });
  if (stepsUsed >= MAIN_MAX_STEPS && fresh && !terminal.includes(fresh.status) && fresh.status !== "parked" && fresh.status !== "blocked_token" && fresh.status !== "partial") {
    await updateMainJob(env.DB, job.id, { status: "partial", error_code: "max_steps", error: `Default step budget (${MAIN_MAX_STEPS}) khatam \u2014 resume:true se ${MAIN_MAX_STEPS_HARD} tak badha sakte ho.` });
  }
  const finalJob = await getMainJob(env.DB, job.id) ?? job;
  return { ok: true, job: finalJob, note: outcome.note };
}
async function stepMainJobs(env) {
  const pending = await listPendingMainJobs(env.DB, 2);
  const results = [];
  for (const job of pending) {
    const entries = parseTranscript(job);
    const lastRetry = [...entries].reverse().find((e) => e.phase === "retry");
    if (lastRetry && now2(env) - lastRetry.at < MAIN_RETRY_BACKOFF_MS) continue;
    try {
      results.push(await runMainStep(env, job.id));
    } catch (e) {
      await insertTrace(env.DB, job.tenant_id, job.device_id ?? "", "main_step_tick_failed", {
        job_id: job.id,
        error: String(e?.message ?? e).slice(0, 200)
      });
      results.push({ ok: false, error: "api_error", retryable: true });
    }
  }
  return results;
}

// src/observability.ts
var DEFAULT_LANGFUSE_HOST = "https://cloud.langfuse.com";
function langfuseHost(env) {
  const raw = (env.LANGFUSE_HOST ?? env.LANGFUSE_BASE_URL ?? "").trim();
  return raw ? raw.replace(/\/+$/, "") : DEFAULT_LANGFUSE_HOST;
}
function isLangfuseConfigured(env) {
  return Boolean(env.LANGFUSE_PUBLIC_KEY && env.LANGFUSE_SECRET_KEY);
}
function isSentryConfigured(env) {
  return Boolean(env.SENTRY_DSN && parseSentryDsn(env.SENTRY_DSN));
}
function newEventId() {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}
function newTraceId() {
  return newEventId();
}
function newSpanId() {
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}
function otelValue(v) {
  if (typeof v === "boolean") return { boolValue: v };
  if (typeof v === "number") {
    return Number.isInteger(v) ? { intValue: String(v) } : { doubleValue: v };
  }
  if (typeof v === "string") return { stringValue: v };
  const asJson = JSON.stringify(v);
  return { stringValue: typeof asJson === "string" ? asJson : "null" };
}
async function trace(env, name, data, opts = {}) {
  if (!isLangfuseConfigured(env)) return null;
  const fetchFn = opts.fetchFn ?? fetch;
  const traceId = newTraceId();
  const spanId = newSpanId();
  const startMs = Date.now();
  const startNs = `${BigInt(startMs) * 1000000n}`;
  const endNs = `${BigInt(startMs) * 1000000n + 1000000n}`;
  const attributes = [];
  for (const [k, v] of Object.entries(data)) {
    if (typeof v !== "string" && typeof v !== "number" && typeof v !== "boolean") continue;
    attributes.push({ key: k, value: otelValue(v) });
    attributes.push({ key: `langfuse.trace.metadata.${k}`, value: otelValue(v) });
  }
  const body = {
    resourceSpans: [
      {
        resource: { attributes: [{ key: "service.name", value: { stringValue: "omnijarvis-hub" } }] },
        scopeSpans: [
          {
            scope: { name: "omnijarvis-hub" },
            spans: [
              {
                traceId,
                spanId,
                name,
                startTimeUnixNano: startNs,
                endTimeUnixNano: endNs,
                attributes
              }
            ]
          }
        ]
      }
    ]
  };
  try {
    const res = await fetchFn(`${langfuseHost(env)}/api/public/otel/v1/traces`, {
      method: "POST",
      headers: {
        Authorization: `Basic ${btoa(`${env.LANGFUSE_PUBLIC_KEY}:${env.LANGFUSE_SECRET_KEY}`)}`,
        "Content-Type": "application/json",
        "x-langfuse-ingestion-version": "4"
      },
      body: JSON.stringify(body)
    });
    if (!res.ok) {
      console.warn(`[observability] langfuse trace failed: ${name} status=${res.status}`);
      return null;
    }
    return traceId;
  } catch {
    console.warn(`[observability] langfuse trace failed: ${name} network_error`);
    return null;
  }
}
function parseSentryDsn(dsn) {
  try {
    const url = new URL(dsn);
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    const publicKey = url.username;
    const projectId = url.pathname.replace(/^\/+|\/+$/g, "");
    if (!publicKey || !projectId || !url.hostname) return null;
    if (projectId.includes("/")) return null;
    return { publicKey, host: url.host, projectId };
  } catch {
    return null;
  }
}
function sentryEnvelopeEndpoint(dsn, protocol) {
  return `${protocol}://${dsn.host}/api/${dsn.projectId}/envelope/`;
}
function describeError(error) {
  if (error instanceof Error) return { type: error.name || "Error", value: error.message };
  if (typeof error === "string") return { type: "Error", value: error };
  return { type: "Error", value: "unknown error" };
}
async function captureError(env, error, context = {}, opts = {}) {
  const parsed = env.SENTRY_DSN ? parseSentryDsn(env.SENTRY_DSN) : null;
  if (!parsed) return null;
  const fetchFn = opts.fetchFn ?? fetch;
  const protocol = env.SENTRY_DSN.startsWith("http://") ? "http" : "https";
  const eventId = newEventId();
  const { type, value } = describeError(error);
  const tags = {};
  for (const [k, v] of Object.entries(context)) {
    if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") tags[k] = String(v);
  }
  const header = { event_id: eventId, sent_at: (/* @__PURE__ */ new Date()).toISOString() };
  const itemHeader = { type: "event", content_type: "application/json" };
  const event = {
    event_id: eventId,
    timestamp: Date.now() / 1e3,
    level: "error",
    platform: "javascript",
    sdk: { name: "omnijarvis-hub", version: "6" },
    exception: { values: [{ type, value }] },
    tags
  };
  const envelope = `${JSON.stringify(header)}
${JSON.stringify(itemHeader)}
${JSON.stringify(event)}`;
  try {
    const res = await fetchFn(sentryEnvelopeEndpoint(parsed, protocol), {
      method: "POST",
      headers: {
        "Content-Type": "application/x-sentry-envelope",
        "X-Sentry-Auth": `Sentry sentry_version=7, sentry_client=omnijarvis-hub/6, sentry_key=${parsed.publicKey}`
      },
      body: envelope
    });
    if (!res.ok) {
      console.warn(`[observability] sentry capture failed: status=${res.status}`);
      return null;
    }
    try {
      const accepted = await res.json();
      if (typeof accepted?.id === "string" && accepted.id) return accepted.id;
    } catch {
    }
    return eventId;
  } catch {
    console.warn("[observability] sentry capture failed: network_error");
    return null;
  }
}

// src/jobs-admin.ts
var JOB_STATUSES = [
  "received",
  "planned",
  "editing",
  "validating",
  "pr_open",
  "pr_open_needs_work",
  "parked",
  "partial",
  "done",
  "failed",
  "blocked_token",
  "paused",
  "cancelled"
];
var JOB_CANCELLABLE_STATUSES = [
  "received",
  "planned",
  "editing",
  "validating",
  "blocked_token",
  "parked",
  "partial",
  "paused"
];
var JOB_PAUSABLE_STATUSES = [
  "received",
  "planned",
  "editing",
  "validating",
  "blocked_token"
];
var JOB_LIST_LIMIT = 50;
var JOB_ASK_PREVIEW_CHARS = 80;
var JOB_ERROR_PREVIEW_CHARS = 200;
var TRACE_DETAIL_PREVIEW_CHARS = 500;
var AUDIT_LIST_LIMIT = 50;
var TRACES_LIST_LIMIT = 50;
var DIAG_SCHEDULED_JOBS_LIMIT = 50;
var DIAG_FAILURES_LIMIT = 5;
var JOB_LIST_COLUMNS = "id, tenant_id, ask, repo, branch, status, mode, pr_url, pr_number, ci_status, steps_used, retries_used, error, created_at, updated_at";
function previewText(text, maxChars) {
  const t = (text ?? "").trim();
  return t.length <= maxChars ? t : t.slice(0, maxChars) + "\u2026";
}
function toJobItem(row) {
  return {
    id: row.id,
    tenant_id: row.tenant_id,
    ask: previewText(row.ask, JOB_ASK_PREVIEW_CHARS),
    repo: row.repo,
    branch: row.branch,
    status: row.status,
    mode: row.mode,
    pr_url: row.pr_url,
    pr_number: row.pr_number,
    ci_status: row.ci_status,
    steps_used: row.steps_used,
    retries_used: row.retries_used,
    error: row.error ? previewText(row.error, JOB_ERROR_PREVIEW_CHARS) : null,
    created_at: row.created_at,
    updated_at: row.updated_at
  };
}
async function listAdminJobs(db, opts = {}) {
  const limit = Math.min(Math.max(opts.limit ?? JOB_LIST_LIMIT, 1), JOB_LIST_LIMIT);
  const res = opts.status ? await db.prepare(`SELECT ${JOB_LIST_COLUMNS} FROM main_jobs WHERE status = ? ORDER BY created_at DESC LIMIT ?`).bind(opts.status, limit).all() : await db.prepare(`SELECT ${JOB_LIST_COLUMNS} FROM main_jobs ORDER BY created_at DESC LIMIT ?`).bind(limit).all();
  return (res.results ?? []).map(toJobItem);
}
function toAdminJobDetail(job) {
  const entries = parseTranscript(job);
  let plan = null;
  try {
    plan = job.plan ? JSON.parse(job.plan) : null;
  } catch {
    plan = null;
  }
  return {
    id: job.id,
    tenant_id: job.tenant_id,
    ask: job.ask,
    repo: job.repo,
    base_branch: job.base_branch,
    branch: job.branch,
    status: job.status,
    mode: job.mode,
    pr_url: job.pr_url,
    pr_number: job.pr_number,
    ci_status: job.ci_status,
    scan_verdict: job.scan_verdict,
    llm_calls: job.llm_calls,
    steps_used: job.steps_used,
    retries_used: job.retries_used,
    error: job.error,
    error_code: job.error_code,
    created_at: job.created_at,
    updated_at: job.updated_at,
    plan,
    transcript: entries.slice(-50)
  };
}
function resumeStatusFor(job) {
  return parsePlan(job) ? "editing" : "received";
}
async function transitionJob(db, jobId, allowedFrom, notAllowedError, to, patch, phase, note) {
  const job = await getMainJob(db, jobId);
  if (!job) return { ok: false, error: "job_not_found" };
  if (!allowedFrom.includes(job.status)) {
    return { ok: false, error: notAllowedError, detail: `job is ${job.status}` };
  }
  await updateMainJob(db, job.id, { status: to, ...patch });
  const updated = await getMainJob(db, job.id) ?? job;
  await appendTranscript(db, updated, { phase, note });
  const finalJob = await getMainJob(db, job.id) ?? updated;
  return { ok: true, job: finalJob };
}
async function cancelMainJob(db, jobId) {
  return transitionJob(
    db,
    jobId,
    JOB_CANCELLABLE_STATUSES,
    "job_not_cancellable",
    "cancelled",
    { error: "Cancelled by admin.", error_code: null },
    "admin_cancel",
    "Cancelled by admin."
  );
}
async function pauseMainJob(db, jobId) {
  return transitionJob(
    db,
    jobId,
    JOB_PAUSABLE_STATUSES,
    "job_not_pausable",
    "paused",
    {},
    "admin_pause",
    "Paused by admin \u2014 the cron tick will skip it until resumed."
  );
}
async function resumeMainJob(db, jobId) {
  const job = await getMainJob(db, jobId);
  if (!job) return { ok: false, error: "job_not_found" };
  if (job.status !== "paused") {
    return { ok: false, error: "job_not_resumable", detail: `job is ${job.status}` };
  }
  const to = resumeStatusFor(job);
  await updateMainJob(db, job.id, { status: to, error: null, error_code: null });
  const updated = await getMainJob(db, job.id) ?? job;
  await appendTranscript(db, updated, { phase: "admin_resume", note: `Resumed by admin \u2192 ${to}.` });
  const finalJob = await getMainJob(db, job.id) ?? updated;
  return { ok: true, job: finalJob };
}
async function retryMainJob(db, jobId) {
  const job = await getMainJob(db, jobId);
  if (!job) return { ok: false, error: "job_not_found" };
  if (job.status !== "failed") {
    return { ok: false, error: "job_not_retryable", detail: `job is ${job.status}` };
  }
  const to = resumeStatusFor(job);
  await updateMainJob(db, job.id, {
    status: to,
    error: null,
    error_code: null,
    retries_used: job.retries_used + 1
  });
  const updated = await getMainJob(db, job.id) ?? job;
  await appendTranscript(db, updated, {
    phase: "admin_retry",
    note: `Retried by admin \u2192 ${to} (retry #${job.retries_used + 1}).`
  });
  const finalJob = await getMainJob(db, job.id) ?? updated;
  return { ok: true, job: finalJob };
}
async function listAdminAudit(db, limit = AUDIT_LIST_LIMIT) {
  const capped = Math.min(Math.max(limit, 1), 100);
  const res = await db.prepare("SELECT actor, action, target, detail, created_at FROM admin_audit ORDER BY created_at DESC LIMIT ?").bind(capped).all();
  return (res.results ?? []).map((r) => {
    let detail = null;
    if (r.detail) {
      try {
        const parsed = JSON.parse(r.detail);
        detail = parsed !== null && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : null;
      } catch {
        detail = null;
      }
    }
    return { actor: r.actor, action: r.action, target: r.target, detail, created_at: r.created_at };
  });
}
async function listAdminTraces(db, opts = {}) {
  const limit = Math.min(Math.max(opts.limit ?? TRACES_LIST_LIMIT, 1), 100);
  const where = [];
  const values = [];
  if (opts.kind) {
    where.push("kind = ?");
    values.push(opts.kind);
  }
  if (opts.tenantId) {
    where.push("tenant_id = ?");
    values.push(opts.tenantId);
  }
  const sql = "SELECT id, tenant_id, device_id, kind, detail, created_at FROM traces" + (where.length ? ` WHERE ${where.join(" AND ")}` : "") + " ORDER BY id DESC LIMIT ?";
  const res = await db.prepare(sql).bind(...values, limit).all();
  return (res.results ?? []).map((r) => ({
    id: r.id,
    tenant_id: r.tenant_id,
    device_id: r.device_id,
    kind: r.kind,
    detail: previewText(r.detail, TRACE_DETAIL_PREVIEW_CHARS),
    created_at: r.created_at
  }));
}
async function adminDiagnostics(db, env, version) {
  const nowMs = Date.now();
  const hourAgo = nowMs - 36e5;
  const lastTicks = await db.prepare("SELECT detail, created_at FROM traces WHERE tenant_id = ? AND kind = ? ORDER BY id DESC LIMIT 2").bind("system", "cron_trigger").all();
  const lastTwo = lastTicks.results ?? [];
  const recentTicks = await db.prepare("SELECT created_at FROM traces WHERE tenant_id = ? AND kind = ? AND created_at >= ? ORDER BY id DESC LIMIT 20").bind("system", "cron_trigger", hourAgo).all();
  const ticksLastHour = (recentTicks.results ?? []).length;
  let lastTickSource = null;
  if (lastTwo[0]) {
    try {
      const d = JSON.parse(lastTwo[0].detail);
      lastTickSource = typeof d.source === "string" ? d.source : null;
    } catch {
      lastTickSource = null;
    }
  }
  const cadenceS = lastTwo.length >= 2 ? Math.round((lastTwo[0].created_at - lastTwo[1].created_at) / 1e3) : null;
  const jobStatuses = await db.prepare("SELECT status FROM main_jobs").all();
  const byStatus = {};
  for (const r of jobStatuses.results ?? []) {
    byStatus[r.status] = (byStatus[r.status] ?? 0) + 1;
  }
  const totalJobs = (jobStatuses.results ?? []).length;
  const failedJobs = await db.prepare("SELECT id, ask, error, updated_at FROM main_jobs WHERE status = ? ORDER BY updated_at DESC LIMIT ?").bind("failed", DIAG_FAILURES_LIMIT).all();
  const schedRows = await db.prepare("SELECT id, tenant_id, cron_expr, command, enabled, last_run_at, next_run_at FROM scheduled_jobs ORDER BY created_at DESC LIMIT ?").bind(DIAG_SCHEDULED_JOBS_LIMIT).all();
  const sched = schedRows.results ?? [];
  const schedEnabled = sched.filter((j2) => j2.enabled === 1).length;
  const schedDue = sched.filter((j2) => j2.enabled === 1 && j2.next_run_at !== null && j2.next_run_at <= nowMs).length;
  const fcmCount = await db.prepare("SELECT COUNT(*) AS n FROM fcm_tokens").bind().first();
  const fcmSends = await db.prepare("SELECT id, kind, status, created_at FROM fcm_sends ORDER BY created_at DESC LIMIT ?").bind(DIAG_FAILURES_LIMIT).all();
  const stepFails = await db.prepare("SELECT detail, created_at FROM traces WHERE kind = ? ORDER BY id DESC LIMIT ?").bind("main_step_failed", DIAG_FAILURES_LIMIT).all();
  const stepFailures = (stepFails.results ?? []).map((r) => {
    let jobId = null;
    let error = null;
    try {
      const d = JSON.parse(r.detail);
      jobId = typeof d.job_id === "string" ? d.job_id : null;
      error = typeof d.error === "string" ? d.error : null;
    } catch {
      jobId = null;
      error = null;
    }
    return { created_at: r.created_at, job_id: jobId, error };
  });
  const langfuseConfigured = isLangfuseConfigured(env);
  return {
    version,
    cron: {
      last_tick_at: lastTwo[0]?.created_at ?? null,
      last_tick_source: lastTickSource,
      cadence_s: cadenceS,
      ticks_last_hour: ticksLastHour,
      enabled_jobs: schedEnabled,
      due_jobs: schedDue,
      total_jobs: sched.length
    },
    jobs: {
      total: totalJobs,
      by_status: byStatus,
      failed: (failedJobs.results ?? []).map((j2) => ({
        id: j2.id,
        ask: previewText(j2.ask, JOB_ASK_PREVIEW_CHARS),
        error: j2.error ? previewText(j2.error, JOB_ERROR_PREVIEW_CHARS) : null,
        updated_at: j2.updated_at
      }))
    },
    scheduled_jobs: {
      total: sched.length,
      enabled: schedEnabled,
      due: schedDue,
      rows: sched.map((j2) => ({
        id: j2.id,
        tenant_id: j2.tenant_id,
        cron_expr: j2.cron_expr,
        command: previewText(j2.command, JOB_ASK_PREVIEW_CHARS),
        enabled: j2.enabled === 1,
        last_run_at: j2.last_run_at,
        next_run_at: j2.next_run_at
      }))
    },
    fcm: {
      tokens: fcmCount?.n ?? 0,
      recent_sends: (fcmSends.results ?? []).map((s) => ({
        id: s.id,
        kind: s.kind,
        status: s.status,
        created_at: s.created_at
      }))
    },
    failures: { step_failures: stepFailures },
    observability: {
      langfuse: { configured: langfuseConfigured, host: langfuseConfigured ? langfuseHost(env) : null },
      sentry: { configured: isSentryConfigured(env) },
      upstash: upstashStatus(env)
    }
  };
}
async function ownerTestDevice(db, tenantId) {
  const row = await db.prepare("SELECT device_id FROM devices WHERE tenant_id = ? AND enabled = 1 ORDER BY last_seen DESC LIMIT 1").bind(tenantId).first();
  return row?.device_id ?? null;
}

// src/captcha.ts
var MAX_AUTO_SOLVE_ATTEMPTS = 3;
var MIN_SOLVE_CONFIDENCE = 0.8;
var CAPTCHA_SOLVE_TIMEOUT_MS = 15e3;
var CAPTCHA_AUTO_SOLVE_BUDGET_MS = 6e4;
var MAX_AUTO_SOLVED_PER_TASK = 2;
var MAX_AUTO_SOLVES_PER_DAY = 10;
var MAX_CAPTCHA_IMAGE_BYTES = 200 * 1024;
var CAPTCHA_SOLVE_CHAIN_BYOK = [MODEL_35, MODEL_31, MODEL_GROQ_VISION];
var CAPTCHA_SOLVE_CHAIN_FOUNDER = [MODEL_31, MODEL_35, MODEL_GROQ_VISION];
var KNOWN_CHALLENGE_TYPES = [
  "recaptcha_grid",
  "hcaptcha_grid",
  "text",
  "turnstile",
  "slider",
  "geetest",
  "audio",
  "unknown"
];
var AUTO_SOLVABLE_TYPES = ["recaptcha_grid", "hcaptcha_grid", "text"];
function isAutoSolvableType(challengeType) {
  return AUTO_SOLVABLE_TYPES.includes(challengeType);
}
var CAPTCHA_PROMPTS = {
  recaptcha_grid: 'You are solving a visual captcha grid. Look at the image and read the instruction text shown in it (for example, select all tiles containing a named object). Reply with JSON only, no other text: {"kind":"tiles","grid_rows":<rows>,"grid_cols":<cols>,"tiles":[<row-major indices, 0 = top-left>],"confidence":<0-1>}. grid_rows and grid_cols must match the visible grid. confidence is your own confidence that the tiles are correct.',
  hcaptcha_grid: 'You are solving a visual captcha grid. Look at the image and read the instruction text shown in it (for example, select all tiles containing a named object). Reply with JSON only, no other text: {"kind":"tiles","grid_rows":<rows>,"grid_cols":<cols>,"tiles":[<row-major indices, 0 = top-left>],"confidence":<0-1>}. grid_rows and grid_cols must match the visible grid. confidence is your own confidence that the tiles are correct.',
  text: 'Read the characters shown in this distorted-text captcha image. Reply with JSON only, no other text: {"kind":"text","text":"<characters>","confidence":<0-1>}. confidence is your own confidence that the characters are correct.'
};
function newSolveId() {
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  return "cs-" + Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}
function decodedImageByteLength(b64) {
  const clean2 = b64.replace(/\s/g, "");
  if (clean2.length === 0) return 0;
  const pad = clean2.endsWith("==") ? 2 : clean2.endsWith("=") ? 1 : 0;
  return Math.floor(clean2.length * 3 / 4) - pad;
}
function isValidBase64(b64) {
  const clean2 = b64.replace(/\s/g, "");
  if (clean2.length === 0 || clean2.length % 4 !== 0) return false;
  return /^[A-Za-z0-9+/]+={0,2}$/.test(clean2);
}
function validateSolveRequest(body) {
  const bad = { ok: false, error: "bad_request" };
  const taskId = body.task_id;
  const site = body.site;
  const challengeType = body.challenge_type;
  const imageB64 = body.image_b64;
  if (typeof taskId !== "string" || !taskId) return bad;
  if (typeof site !== "string" || !site) return bad;
  if (typeof challengeType !== "string" || !KNOWN_CHALLENGE_TYPES.includes(challengeType)) {
    return bad;
  }
  if (typeof imageB64 !== "string" || !imageB64) return bad;
  if (!isValidBase64(imageB64)) return bad;
  if (decodedImageByteLength(imageB64) > MAX_CAPTCHA_IMAGE_BYTES) return bad;
  if (body.auto_solve_allowed !== true) return bad;
  return {
    ok: true,
    value: {
      task_id: taskId,
      site,
      challenge_type: challengeType,
      image_b64: imageB64,
      auto_solve_allowed: true
    }
  };
}
function parseSolveAnswer(text) {
  const trimmed = text.trim();
  if (!trimmed) return null;
  let json3 = trimmed;
  if (json3.startsWith("```")) {
    json3 = json3.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  }
  try {
    return JSON.parse(json3);
  } catch {
    return null;
  }
}
function validateSolveAnswer(value, challengeType) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return { ok: false };
  const v = value;
  const confidence = v.confidence;
  if (typeof confidence !== "number" || !Number.isFinite(confidence) || confidence < 0 || confidence > 1) {
    return { ok: false };
  }
  if (challengeType === "text") {
    if (v.kind !== "text" || typeof v.text !== "string" || !v.text || v.text.length > 128) {
      return { ok: false };
    }
    return { ok: true, answer: { kind: "text", text: v.text }, confidence };
  }
  if (v.kind !== "tiles") return { ok: false };
  const rows = v.grid_rows;
  const cols = v.grid_cols;
  const tiles = v.tiles;
  if (typeof rows !== "number" || !Number.isInteger(rows) || rows < 1 || rows > 10) return { ok: false };
  if (typeof cols !== "number" || !Number.isInteger(cols) || cols < 1 || cols > 10) return { ok: false };
  if (!Array.isArray(tiles) || tiles.length === 0) return { ok: false };
  const total = rows * cols;
  for (const t of tiles) {
    if (typeof t !== "number" || !Number.isInteger(t) || t < 0 || t >= total) return { ok: false };
  }
  return { ok: true, answer: { kind: "tiles", grid_rows: rows, grid_cols: cols, tiles }, confidence };
}
async function countAutoSubmissionsForTask(db, taskId) {
  const row = await db.prepare("SELECT COUNT(*) AS n FROM captcha_solves WHERE task_id = ? AND outcome = ?").bind(taskId, "submitted").first();
  return row?.n ?? 0;
}
async function countAutoSubmissionsToday(db, tenantId, nowMs) {
  const start = new Date(nowMs);
  start.setUTCHours(0, 0, 0, 0);
  const row = await db.prepare("SELECT COUNT(*) AS n FROM captcha_solves WHERE tenant_id = ? AND outcome = ? AND created_at >= ?").bind(tenantId, "submitted", start.getTime()).first();
  return row?.n ?? 0;
}
async function insertSolveRow(db, row) {
  const id = row.attempts <= 1 ? row.solve_id : `${row.solve_id}-a${row.attempts}`;
  await db.prepare(
    "INSERT INTO captcha_solves (id, tenant_id, device_id, task_id, site, challenge_type, model, confidence, outcome, attempts, latency_ms, flag_asserted, image_sha256, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
  ).bind(
    id,
    row.tenant_id,
    row.device_id,
    row.task_id,
    row.site,
    row.challenge_type,
    row.model,
    row.confidence,
    row.outcome,
    row.attempts,
    row.latency_ms,
    1,
    row.image_sha256,
    row.created_at
  ).run();
}
async function linkSolveOutcome(db, solveId, solved, tenantId) {
  const outcome = solved ? "submitted_ok" : "submitted_wrong";
  const ids = [solveId, `${solveId}-a2`, `${solveId}-a3`];
  const placeholders = ids.map(() => "?").join(",");
  const where = tenantId ? `tenant_id = ? AND outcome = 'submitted' AND id IN (${placeholders})` : `outcome = 'submitted' AND id IN (${placeholders})`;
  const args = tenantId ? [tenantId, ...ids] : ids;
  const res = await db.prepare(`UPDATE captcha_solves SET outcome = ? WHERE ${where}`).bind(outcome, ...args).run();
  const changes = res.meta?.changes ?? 0;
  return { ok: true, linked: changes > 0 };
}
async function traceSolve(db, tenantId, deviceId, row) {
  await insertTrace(db, tenantId, deviceId, "captcha_auto_solve", {
    solve_id: row.solve_id,
    task_id: row.task_id,
    site: row.site,
    challenge_type: row.challenge_type,
    model: row.model,
    confidence: row.confidence,
    outcome: row.outcome,
    attempts: row.attempts,
    latency_ms: row.latency_ms
  });
}
var STOP_ERROR_CODES = /* @__PURE__ */ new Set([
  "safety_blocked",
  "byok_required",
  "replies_cap",
  "turn_calls_cap",
  "tenant_not_found",
  "founder_key_missing",
  "no_route"
]);
function failure(solveId, error, attempts, latencyMs) {
  return { ok: false, solve_id: solveId, error, attempts, latency_ms: latencyMs, fallback: "human_assist" };
}
async function solveCaptcha(deps, input) {
  const now3 = deps.nowMs ? deps.nowMs() : Date.now();
  const started = now3;
  const elapsed = () => (deps.nowMs ? deps.nowMs() : Date.now()) - started;
  const solveId = newSolveId();
  const { tenant_id, device_id, task_id, site, challenge_type } = input;
  let imageSha = null;
  try {
    const bytes = base64ToBytes(input.image_b64);
    imageSha = await sha256HexBytes(bytes.buffer);
  } catch {
    imageSha = null;
  }
  const record = async (partial) => {
    const row = {
      solve_id: solveId,
      tenant_id,
      device_id,
      task_id,
      site,
      challenge_type,
      image_sha256: imageSha,
      created_at: deps.nowMs ? deps.nowMs() : Date.now(),
      ...partial
    };
    await insertSolveRow(deps.db, row);
    await traceSolve(deps.db, tenant_id, device_id, row);
  };
  if (!isAutoSolvableType(challenge_type)) {
    await record({ model: null, confidence: null, outcome: "not_allowed", attempts: 0, latency_ms: elapsed() });
    return failure(solveId, "not_allowed", 0, elapsed());
  }
  const taskCount = await countAutoSubmissionsForTask(deps.db, task_id);
  const dayCount = await countAutoSubmissionsToday(deps.db, tenant_id, started);
  if (taskCount >= MAX_AUTO_SOLVED_PER_TASK || dayCount >= MAX_AUTO_SOLVES_PER_DAY) {
    await record({ model: null, confidence: null, outcome: "cap_reached", attempts: 0, latency_ms: elapsed() });
    return failure(solveId, "cap_reached", 0, elapsed());
  }
  const tenant = await getTenant(deps.db, tenant_id);
  if (!tenant) {
    await record({ model: null, confidence: null, outcome: "model_error", attempts: 0, latency_ms: elapsed() });
    return failure(solveId, "model_error", 0, elapsed());
  }
  const chain = tenant.billing_mode === "founder_pays" ? CAPTCHA_SOLVE_CHAIN_FOUNDER : CAPTCHA_SOLVE_CHAIN_BYOK;
  const baseConfig = deps.config ?? loadRouterConfig({});
  const prompt = CAPTCHA_PROMPTS[challenge_type];
  let lastFailure = "no_answer";
  for (let i = 0; i < MAX_AUTO_SOLVE_ATTEMPTS; i++) {
    if (elapsed() >= CAPTCHA_AUTO_SOLVE_BUDGET_MS) {
      await record({ model: null, confidence: null, outcome: "timeout", attempts: i, latency_ms: elapsed() });
      return failure(solveId, "model_error", i, elapsed());
    }
    const model = chain[i];
    const legChains = JSON.parse(JSON.stringify(baseConfig.chains));
    for (const mode of Object.keys(legChains)) legChains[mode]["captcha_solve"] = [model];
    const legConfig = { prices: baseConfig.prices, chains: legChains };
    const legStart = deps.nowMs ? deps.nowMs() : Date.now();
    const legLatency = () => (deps.nowMs ? deps.nowMs() : Date.now()) - legStart;
    const res = await routeLlm(
      {
        db: deps.db,
        fetchFn: deps.fetchFn,
        sleepFn: deps.sleepFn,
        nowMs: deps.nowMs,
        masterKeyB64: deps.masterKeyB64,
        founderKey: deps.founderKey,
        founderGroqKey: deps.founderGroqKey,
        config: legConfig,
        timeoutMs: CAPTCHA_SOLVE_TIMEOUT_MS
      },
      {
        tenant_id,
        device_id,
        turn_id: solveId,
        kind: "captcha_solve",
        messages: [{ role: "user", text: prompt }],
        image_b64: input.image_b64
      }
    );
    const attemptNo = i + 1;
    if (!res.ok) {
      const code = res.error_code ?? "upstream_error";
      if (code === "safety_blocked") {
        await record({ model, confidence: null, outcome: "safety_blocked", attempts: attemptNo, latency_ms: legLatency() });
        return failure(solveId, "safety_blocked", attemptNo, elapsed());
      }
      if (code === "byok_required") {
        await record({ model: null, confidence: null, outcome: "byok_required", attempts: i, latency_ms: legLatency() });
        return failure(solveId, "byok_required", i, elapsed());
      }
      if (STOP_ERROR_CODES.has(code)) {
        await record({ model, confidence: null, outcome: "model_error", attempts: attemptNo, latency_ms: legLatency() });
        return failure(solveId, "model_error", attemptNo, elapsed());
      }
      const outcome = code === "timeout" ? "timeout" : "model_error";
      lastFailure = "model_error";
      await record({ model, confidence: null, outcome, attempts: attemptNo, latency_ms: legLatency() });
      continue;
    }
    const text = res.text ?? "";
    if (!text) {
      lastFailure = "no_answer";
      await record({ model, confidence: null, outcome: "no_answer", attempts: attemptNo, latency_ms: legLatency() });
      continue;
    }
    const parsed = parseSolveAnswer(text);
    if (parsed === null) {
      lastFailure = "no_answer";
      await record({ model, confidence: null, outcome: "parse_failed", attempts: attemptNo, latency_ms: legLatency() });
      continue;
    }
    const validated = validateSolveAnswer(parsed, challenge_type);
    if (!validated.ok) {
      lastFailure = "no_answer";
      await record({ model, confidence: null, outcome: "parse_failed", attempts: attemptNo, latency_ms: legLatency() });
      continue;
    }
    if (validated.confidence < MIN_SOLVE_CONFIDENCE) {
      lastFailure = "low_confidence";
      await record({ model, confidence: validated.confidence, outcome: "low_confidence", attempts: attemptNo, latency_ms: legLatency() });
      continue;
    }
    await record({ model, confidence: validated.confidence, outcome: "submitted", attempts: attemptNo, latency_ms: legLatency() });
    return {
      ok: true,
      solve_id: solveId,
      task_id,
      site,
      challenge_type,
      answer: validated.answer,
      confidence: validated.confidence,
      model,
      attempts: attemptNo,
      latency_ms: elapsed()
    };
  }
  return failure(solveId, lastFailure, MAX_AUTO_SOLVE_ATTEMPTS, elapsed());
}

// src/frames.ts
var FRAMES_CAP_PER_TENANT = 100;
var MAX_FRAME_B64_LENGTH = MAX_SCREENSHOT_B64_LENGTH;
var MAX_FRAME_BYTES = MAX_CAPTCHA_IMAGE_BYTES;
var MAX_FRAME_META_CHARS = 512;
var MAX_FRAME_URL_CHARS = 2048;
var FRAMES_LIST_DEFAULT_LIMIT = 20;
var FRAMES_LIST_MAX_LIMIT = 50;
var FRAME_CONTENT_TYPES = ["image/jpeg", "image/png"];
function frameMeta(row) {
  return {
    id: row.id,
    tenant_id: row.tenant_id,
    device_id: row.device_id,
    task_id: row.task_id,
    job_id: row.job_id,
    url: row.url,
    label: row.label,
    content_type: row.content_type,
    byte_size: row.byte_size,
    created_at: row.created_at
  };
}
function newFrameId() {
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  return "fr-" + Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}
function validateFrameUpload(body) {
  const imageB64 = body.image_b64;
  if (typeof imageB64 !== "string" || !imageB64) {
    return { ok: false, error: "image_b64_required" };
  }
  if (!isValidBase64(imageB64)) return { ok: false, error: "invalid_image" };
  const cleanB64 = imageB64.replace(/\s/g, "");
  if (cleanB64.length > MAX_FRAME_B64_LENGTH) {
    return { ok: false, error: "frame_too_large" };
  }
  const byteSize = decodedImageByteLength(cleanB64);
  if (byteSize <= 0 || byteSize > MAX_FRAME_BYTES) {
    return { ok: false, error: "frame_too_large" };
  }
  const contentTypeRaw = body.content_type;
  const contentType = contentTypeRaw === void 0 || contentTypeRaw === null ? "image/jpeg" : contentTypeRaw;
  if (!FRAME_CONTENT_TYPES.includes(contentType)) {
    return { ok: false, error: "unsupported_content_type" };
  }
  const meta = (key, max) => {
    const v = body[key];
    if (v === void 0 || v === null) return { ok: true, value: null };
    if (typeof v !== "string" || v.length === 0 || v.length > max) return { ok: false };
    return { ok: true, value: v };
  };
  const taskId = meta("task_id", MAX_FRAME_META_CHARS);
  if (!taskId.ok) return { ok: false, error: "bad_request" };
  const jobId = meta("job_id", MAX_FRAME_META_CHARS);
  if (!jobId.ok) return { ok: false, error: "bad_request" };
  const url = meta("url", MAX_FRAME_URL_CHARS);
  if (!url.ok) return { ok: false, error: "bad_request" };
  const label = meta("label", MAX_FRAME_META_CHARS);
  if (!label.ok) return { ok: false, error: "bad_request" };
  return {
    ok: true,
    value: {
      image_b64: cleanB64,
      content_type: contentType,
      task_id: taskId.value,
      job_id: jobId.value,
      url: url.value,
      label: label.value,
      byte_size: byteSize
    }
  };
}
async function storeFrame(db, input) {
  const nowMs = input.nowMs ?? Date.now();
  const countRow = await db.prepare("SELECT COUNT(*) AS n FROM hub_frames WHERE tenant_id = ?").bind(input.tenantId).first();
  if ((countRow?.n ?? 0) >= FRAMES_CAP_PER_TENANT) {
    const oldest = await db.prepare("SELECT id FROM hub_frames WHERE tenant_id = ? ORDER BY created_at ASC LIMIT 1").bind(input.tenantId).first();
    if (oldest) {
      await db.prepare("DELETE FROM hub_frames WHERE id = ?").bind(oldest.id).run();
    }
  }
  const id = newFrameId();
  await db.prepare(
    "INSERT INTO hub_frames (id, tenant_id, device_id, task_id, job_id, url, label, content_type, image_b64, byte_size, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
  ).bind(
    id,
    input.tenantId,
    input.deviceId,
    input.task_id,
    input.job_id,
    input.url,
    input.label,
    input.content_type,
    input.image_b64,
    input.byte_size,
    nowMs
  ).run();
  return { id, byte_size: input.byte_size, created_at: nowMs };
}
async function getFrame(db, tenantId, frameId) {
  const row = await db.prepare(
    "SELECT id, tenant_id, device_id, task_id, job_id, url, label, content_type, image_b64, byte_size, created_at FROM hub_frames WHERE id = ? AND tenant_id = ?"
  ).bind(frameId, tenantId).first();
  return row ?? null;
}
async function listFrames(db, tenantId, opts = {}) {
  const limit = Math.min(
    FRAMES_LIST_MAX_LIMIT,
    Math.max(1, Math.floor(opts.limit ?? FRAMES_LIST_DEFAULT_LIMIT))
  );
  const taskId = typeof opts.taskId === "string" && opts.taskId ? opts.taskId : null;
  const cols = "id, tenant_id, device_id, task_id, job_id, url, label, content_type, byte_size, created_at";
  const res = taskId ? await db.prepare(
    `SELECT ${cols} FROM hub_frames WHERE tenant_id = ? AND task_id = ? ORDER BY created_at DESC LIMIT ?`
  ).bind(tenantId, taskId, limit).all() : await db.prepare(`SELECT ${cols} FROM hub_frames WHERE tenant_id = ? ORDER BY created_at DESC LIMIT ?`).bind(tenantId, limit).all();
  return (res.results ?? []).map(frameMeta);
}
async function deleteFrame(db, tenantId, frameId) {
  const row = await db.prepare("SELECT id FROM hub_frames WHERE id = ? AND tenant_id = ?").bind(frameId, tenantId).first();
  if (!row) return { deleted: false };
  await db.prepare("DELETE FROM hub_frames WHERE id = ? AND tenant_id = ?").bind(frameId, tenantId).run();
  return { deleted: true };
}

// src/deploys.ts
function isValidGitSha(sha) {
  return /^[0-9a-f]{40}$/i.test(sha);
}
async function recordDeploy(db, opts) {
  const hubVersion = (opts.hubVersion ?? "").trim();
  if (!hubVersion || hubVersion.length > 32) return { ok: false, error: "invalid_hub_version" };
  const gitSha = (opts.gitSha ?? "").trim().toLowerCase();
  if (!isValidGitSha(gitSha)) return { ok: false, error: "invalid_git_sha" };
  const status = opts.status ?? "live";
  if (status !== "live" && status !== "failed") return { ok: false, error: "invalid_status" };
  const bundleBytes = typeof opts.bundleBytes === "number" && Number.isFinite(opts.bundleBytes) && opts.bundleBytes >= 0 ? Math.floor(opts.bundleBytes) : 0;
  const note = typeof opts.note === "string" && opts.note.trim() ? opts.note.trim().slice(0, 500) : null;
  const nowMs = opts.nowMs ?? Date.now();
  const existing = await db.prepare("SELECT id, hub_version, git_sha, deployed_at, bundle_bytes, status, note, created_at FROM hub_deploys WHERE hub_version = ? AND git_sha = ?").bind(hubVersion, gitSha).first();
  if (existing) return { ok: true, deploy: existing, duplicate: true };
  const id = `dep-${hubVersion}-${nowMs}`;
  await db.prepare(
    "INSERT INTO hub_deploys (id, hub_version, git_sha, deployed_at, bundle_bytes, status, note, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)"
  ).bind(id, hubVersion, gitSha, nowMs, bundleBytes, status, note, nowMs).run();
  const row = await db.prepare("SELECT id, hub_version, git_sha, deployed_at, bundle_bytes, status, note, created_at FROM hub_deploys WHERE id = ?").bind(id).first();
  if (!row) return { ok: false, error: "record_failed" };
  return { ok: true, deploy: row, duplicate: false };
}
async function listDeploys(db, limit = 50) {
  const cap = Number.isFinite(limit) ? Math.min(50, Math.max(1, Math.floor(limit))) : 50;
  const res = await db.prepare(
    "SELECT id, hub_version, git_sha, deployed_at, bundle_bytes, status, note, created_at FROM hub_deploys ORDER BY deployed_at DESC, id DESC LIMIT ?"
  ).bind(cap).all();
  return res.results ?? [];
}

// src/erasure.ts
var ERASURE_TABLES = [
  "memories",
  "doc_jobs",
  "certificates",
  "scheduled_jobs",
  "hub_frames",
  "browser_tasks",
  "main_jobs",
  "jarvis_events",
  "crash_reports",
  "skill_telemetry",
  "captcha_solves",
  "backups",
  "webhook_events",
  "file_links",
  "traces"
];
var ERASURE_RETAINED = [
  "tenant",
  "devices",
  "licence",
  "billing_records"
];
async function countRows(db, table, tenantId) {
  const row = await db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE tenant_id = ?`).bind(tenantId).first();
  return Number(row?.n ?? 0);
}
async function previewErasure(db, tenantId) {
  const counts = {};
  let total = 0;
  for (const t of ERASURE_TABLES) {
    counts[t] = await countRows(db, t, tenantId);
    total += counts[t];
  }
  return { counts, total, retained: [...ERASURE_RETAINED] };
}
async function eraseTenantContent(db, tenantId, nowMs = Date.now()) {
  const before = await previewErasure(db, tenantId);
  for (const t of ERASURE_TABLES) {
    await db.prepare(`DELETE FROM ${t} WHERE tenant_id = ?`).bind(tenantId).run();
  }
  const logId = `era_${nowMs.toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
  await db.prepare(
    "INSERT INTO erasure_log (id, tenant_id, counts_json, total, created_at) VALUES (?, ?, ?, ?, ?)"
  ).bind(logId, tenantId, JSON.stringify(before.counts), before.total, nowMs).run();
  return { counts: before.counts, total: before.total, retained: before.retained, log_id: logId };
}

// src/webhook.ts
async function sha256Hex3(text) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
function constantTimeEqualHex(a, b) {
  if (a.length !== b.length || a.length === 0) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}
var OTP_RE = /\botp\b|\bverification code\b/i;
function validateWebhookCommand(raw) {
  if (typeof raw !== "string") return null;
  const command = raw.trim();
  if (!command || command.length > 500) return null;
  if (OTP_RE.test(command)) return null;
  return command;
}
async function registerWebhook(db, tenantId, input, nowMs = Date.now()) {
  if (!/^wh_[A-Za-z0-9_-]{4,40}$/.test(input.id)) return { ok: false, error: "bad_webhook_id" };
  if (!/^[0-9a-f]{64}$/.test(input.secret_hash)) return { ok: false, error: "bad_secret_hash" };
  const existing = await db.prepare("SELECT tenant_id FROM webhook_triggers WHERE id = ?").bind(input.id).first();
  if (existing && existing.tenant_id !== tenantId) return { ok: false, error: "webhook_id_taken" };
  await db.prepare(
    `INSERT INTO webhook_triggers (id, tenant_id, secret_hash, automation_name, enabled, created_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET secret_hash = excluded.secret_hash,
         automation_name = excluded.automation_name, enabled = excluded.enabled`
  ).bind(input.id, tenantId, input.secret_hash, input.automation_name.slice(0, 120), input.enabled ? 1 : 0, nowMs).run();
  return { ok: true };
}
async function fireWebhook(db, webhookId, presentedSecret, commandRaw, sourceRaw, nowMs = Date.now()) {
  const row = await db.prepare("SELECT id, tenant_id, secret_hash, automation_name, enabled, created_at FROM webhook_triggers WHERE id = ?").bind(webhookId).first();
  if (!row || !row.enabled || !presentedSecret) return { ok: false };
  const presentedHash = await sha256Hex3(presentedSecret);
  if (!constantTimeEqualHex(presentedHash, row.secret_hash)) return { ok: false };
  const command = validateWebhookCommand(commandRaw);
  if (!command) return { ok: false };
  const eventId = `whe_${nowMs.toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
  const source = typeof sourceRaw === "string" ? sourceRaw.slice(0, 40) : "webhook";
  await db.prepare(
    "INSERT INTO webhook_events (id, webhook_id, tenant_id, command, source, created_at, acked_at) VALUES (?, ?, ?, ?, ?, ?, NULL)"
  ).bind(eventId, row.id, row.tenant_id, command, source, nowMs).run();
  return { ok: true, event_id: eventId };
}
async function listPendingWebhookEvents(db, tenantId, limit = 20) {
  const res = await db.prepare(
    `SELECT id, webhook_id, tenant_id, command, source, created_at, acked_at
       FROM webhook_events WHERE tenant_id = ? AND acked_at IS NULL
       ORDER BY created_at ASC LIMIT ?`
  ).bind(tenantId, Math.min(Math.max(limit, 1), 50)).all();
  return res.results ?? [];
}
async function ackWebhookEvents(db, tenantId, eventIds, nowMs = Date.now()) {
  let acked = 0;
  for (const id of eventIds.slice(0, 50)) {
    const res = await db.prepare("UPDATE webhook_events SET acked_at = ? WHERE id = ? AND tenant_id = ? AND acked_at IS NULL").bind(nowMs, id, tenantId).run();
    acked += Number(res.meta?.changes ?? 0);
  }
  return acked;
}

// src/filelinks.ts
var DEFAULT_LINK_DAYS = 7;
var MAX_LINK_DAYS = 30;
var MAX_CONTENT_CHARS = 2e5;
var LINK_WARNING = "Jiske paas link hoga wo file dekh sakega. Link sirf bharose wale ko bhejo; kaam ho jaye to revoke kar do.";
function clampLinkDays(days) {
  const n = typeof days === "number" && Number.isFinite(days) ? Math.floor(days) : DEFAULT_LINK_DAYS;
  return Math.min(Math.max(n, 1), MAX_LINK_DAYS);
}
function generateLinkToken() {
  const bytes = new Uint8Array(24);
  crypto.getRandomValues(bytes);
  return "jfl_" + [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}
async function createFileLink(db, tenantId, input, nowMs = Date.now()) {
  const fileName = typeof input.file_name === "string" ? input.file_name.trim().slice(0, 160) : "";
  const content = typeof input.content_text === "string" ? input.content_text : "";
  if (!fileName) return { ok: false, error: "bad_file_name" };
  if (!content || content.length > MAX_CONTENT_CHARS) return { ok: false, error: "bad_content" };
  const days = clampLinkDays(input.expiry_days);
  const id = `fl_${nowMs.toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
  const token = generateLinkToken();
  const tokenHash = await sha256Hex3(token);
  const expiresAt = nowMs + days * 24 * 60 * 60 * 1e3;
  await db.prepare(
    `INSERT INTO file_links (id, tenant_id, token_hash, file_name, content_text, created_at, expires_at, revoked_at, download_count)
       VALUES (?, ?, ?, ?, ?, ?, ?, NULL, 0)`
  ).bind(id, tenantId, tokenHash, fileName, content, nowMs, expiresAt).run();
  return { ok: true, id, token, expires_at: expiresAt, warning: LINK_WARNING };
}
async function serveFileLink(db, id, presentedToken, nowMs = Date.now()) {
  if (!id || !presentedToken) return { ok: false };
  const row = await db.prepare(
    "SELECT id, tenant_id, token_hash, file_name, content_text, created_at, expires_at, revoked_at, download_count FROM file_links WHERE id = ?"
  ).bind(id).first();
  if (!row || row.revoked_at !== null || nowMs >= row.expires_at) return { ok: false };
  const presentedHash = await sha256Hex3(presentedToken);
  if (!constantTimeEqualHex(presentedHash, row.token_hash)) return { ok: false };
  await db.prepare("UPDATE file_links SET download_count = download_count + 1 WHERE id = ?").bind(id).run();
  return { ok: true, file_name: row.file_name, content_text: row.content_text };
}
async function revokeFileLink(db, tenantId, id, nowMs = Date.now()) {
  const res = await db.prepare("UPDATE file_links SET revoked_at = ? WHERE id = ? AND tenant_id = ? AND revoked_at IS NULL").bind(nowMs, id, tenantId).run();
  const changes = res?.meta?.changes ?? 0;
  return { ok: changes > 0 };
}
async function listFileLinks(db, tenantId, nowMs = Date.now()) {
  const res = await db.prepare(
    `SELECT id, file_name, created_at, expires_at, revoked_at, download_count
       FROM file_links WHERE tenant_id = ? ORDER BY created_at DESC LIMIT 50`
  ).bind(tenantId).all();
  return (res.results ?? []).map((r) => ({
    ...r,
    state: r.revoked_at !== null ? "revoked" : nowMs >= r.expires_at ? "expired" : "active"
  }));
}

// src/sandbox.ts
var MAX_CODE_CHARS = 8e3;
var MAX_INPUT_CHARS = 2e4;
var MAX_OUTPUT_CHARS = 2e4;
var MAX_OPS = 20;
var SANDBOX_TIMEOUT_MS = 2e3;
var ALLOWED_OPS = /* @__PURE__ */ new Set([
  "trim",
  "upper",
  "lower",
  "title",
  "replace",
  "split_join",
  "lines_sort",
  "lines_unique",
  "lines_count",
  "word_count",
  "sum_numbers",
  "extract_numbers",
  "mask_sensitive",
  "template"
]);
var BANNED = [
  "eval",
  "function",
  "fetch",
  "process",
  "require",
  "import",
  "globalthis",
  "constructor",
  "__proto__",
  "prototype",
  "deno",
  "bun"
];
var PHONE_RE = /(?<!\d)(?:\+?91[\s-]?)?[6-9]\d{9}(?!\d)/;
var EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/;
var AADHAAR_RE = /(?<!\d)\d{4}[\s-]\d{4}[\s-]\d{4}(?!\d)/;
var PAN_RE = /\b[A-Z]{5}\d{4}[A-Z]\b/;
var CARD_RE = /(?<!\d)(?:\d[\s-]?){15}\d(?!\d)/;
var OTP_RE2 = /\b(otp|code|pin)\D{0,12}\d{4,8}\b/i;
function containsPersonalData(text) {
  return PHONE_RE.test(text) || EMAIL_RE.test(text) || AADHAAR_RE.test(text) || PAN_RE.test(text) || CARD_RE.test(text) || OTP_RE2.test(text);
}
function maskSensitive(text) {
  return text.replace(/\b(otp|code|pin)\D{0,12}\d{4,8}\b/gi, "OTP \u2022\u2022\u2022\u2022").replace(PHONE_RE, "\u2022\u2022\u2022\u2022\u2022\u2022\u2022\u2022\u2022\u2022").replace(EMAIL_RE, "\u2022\u2022\u2022@\u2022\u2022\u2022").replace(AADHAAR_RE, "\u2022\u2022\u2022\u2022 \u2022\u2022\u2022\u2022 \u2022\u2022\u2022\u2022").replace(PAN_RE, "\u2022\u2022\u2022\u2022\u2022\u2022\u2022\u2022\u2022\u2022");
}
function applyOp(cur, op) {
  const a1 = typeof op.arg1 === "string" ? op.arg1 : "";
  const a2 = typeof op.arg2 === "string" ? op.arg2 : "";
  switch (op.op) {
    case "trim":
      return cur.trim();
    case "upper":
      return cur.toUpperCase();
    case "lower":
      return cur.toLowerCase();
    case "title":
      return cur.split(/\s+/).map((w) => w ? w[0].toUpperCase() + w.slice(1) : w).join(" ");
    case "replace":
      return a1 === "" ? cur : cur.split(a1).join(a2);
    case "split_join":
      return cur.split(a1 || ",").map((s) => s.trim()).filter(Boolean).join(a2 || ", ");
    case "lines_sort":
      return cur.split("\n").map((s) => s.trim()).filter(Boolean).sort().join("\n");
    case "lines_unique":
      return [...new Set(cur.split("\n").map((s) => s.trim()).filter(Boolean))].join("\n");
    case "lines_count":
      return String(cur.split("\n").filter((s) => s.trim()).length);
    case "word_count":
      return String(cur.split(/\s+/).filter(Boolean).length);
    case "extract_numbers":
      return (cur.match(/-?\d+(?:\.\d+)?/g) ?? []).join(", ");
    case "sum_numbers": {
      const nums = cur.match(/-?\d+(?:\.\d+)?/g) ?? [];
      const sum = nums.reduce((acc, n) => acc + (Number(n) || 0), 0);
      return Number.isInteger(sum) ? String(Math.trunc(sum)) : String(sum);
    }
    case "mask_sensitive":
      return maskSensitive(cur);
    case "template":
      return a1.split("{input}").join(cur).slice(0, MAX_OUTPUT_CHARS);
    default:
      return null;
  }
}
function runSandboxTransform(input, opsRaw, approved, nowFn = Date.now) {
  if (approved !== true) return { ok: false, error: "blocked_no_approval" };
  if (typeof input !== "string" || input.length === 0 || !Array.isArray(opsRaw) || opsRaw.length === 0) {
    return { ok: false, error: "blocked_empty" };
  }
  if (input.length > MAX_INPUT_CHARS || opsRaw.length > MAX_OPS) {
    return { ok: false, error: "blocked_too_big" };
  }
  const ops = [];
  let codeChars = 0;
  for (const raw of opsRaw) {
    if (!raw || typeof raw !== "object") return { ok: false, error: "blocked_bad_op" };
    const o = raw;
    const op = typeof o.op === "string" ? o.op : "";
    const arg1 = typeof o.arg1 === "string" ? o.arg1 : "";
    const arg2 = typeof o.arg2 === "string" ? o.arg2 : "";
    codeChars += op.length + arg1.length + arg2.length;
    if (!ALLOWED_OPS.has(op)) return { ok: false, error: "blocked_bad_op" };
    const blob = (arg1 + " " + arg2).toLowerCase();
    if (BANNED.some((b) => blob.includes(b))) {
      return { ok: false, error: "blocked_bad_op" };
    }
    ops.push({ op, arg1, arg2 });
  }
  if (codeChars > MAX_CODE_CHARS) return { ok: false, error: "blocked_too_big" };
  if (containsPersonalData(input) || ops.some((o) => containsPersonalData(o.arg1 ?? "") || containsPersonalData(o.arg2 ?? ""))) {
    return { ok: false, error: "blocked_personal_data" };
  }
  const started = nowFn();
  let cur = input;
  for (const op of ops) {
    if (nowFn() - started > SANDBOX_TIMEOUT_MS) {
      return { ok: false, error: "sandbox_timeout" };
    }
    const next = applyOp(cur, op);
    if (next === null) return { ok: false, error: "blocked_bad_op" };
    cur = next;
    if (cur.length > MAX_OUTPUT_CHARS) {
      return { ok: false, error: "blocked_too_big" };
    }
  }
  return { ok: true, output: cur, ops_run: ops.length };
}
async function recordSandboxRun(db, tenantId, inputChars, outputChars, opsRun, ok, nowMs = Date.now()) {
  const id = `sb_${nowMs.toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
  await db.prepare(
    `INSERT INTO sandbox_runs (id, tenant_id, input_chars, output_chars, ops_run, ok, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).bind(id, tenantId, inputChars, outputChars, opsRun, ok ? 1 : 0, nowMs).run();
}

// src/backup.ts
function b2Region(env) {
  if (env.B2_REGION) return env.B2_REGION;
  const endpoint = (env.B2_ENDPOINT ?? "").trim();
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(endpoint) ? endpoint : `https://${endpoint}`;
  const m = withScheme.match(/^https?:\/\/s3\.([^.]+)\.backblazeb2\.com/i);
  return m ? m[1] : null;
}
function isB2Configured(env) {
  return Boolean(env.B2_ENDPOINT && env.B2_BUCKET && env.B2_KEY_ID && env.B2_APPLICATION_KEY && b2Region(env));
}
function hex(bytes) {
  return Array.from(bytes).map((b) => b.toString(16).padStart(2, "0")).join("");
}
async function hmacSha256(key, data) {
  const k = await crypto.subtle.importKey("raw", key, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", k, new TextEncoder().encode(data));
  return new Uint8Array(sig);
}
function amzDates(nowMs = Date.now()) {
  const d = new Date(nowMs);
  const p = (n) => String(n).padStart(2, "0");
  const dateStamp = `${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}`;
  const amzDate = `${dateStamp}T${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}Z`;
  return { amzDate, dateStamp };
}
async function signS3Request(opts) {
  const { amzDate, dateStamp } = amzDates(opts.nowMs);
  const host = new URL(opts.endpoint).host;
  const uri = `/${opts.bucket}/${opts.objectKey.split("/").map(encodeURIComponent).join("/")}`;
  const payloadDigest = await crypto.subtle.digest("SHA-256", opts.body);
  const payloadHash = hex(new Uint8Array(payloadDigest));
  const canonicalHeaders = `host:${host}
x-amz-content-sha256:${payloadHash}
x-amz-date:${amzDate}
`;
  const signedHeaders = "host;x-amz-content-sha256;x-amz-date";
  const canonicalRequest = [opts.method, uri, "", canonicalHeaders, signedHeaders, payloadHash].join("\n");
  const scope = `${dateStamp}/${opts.region}/s3/aws4_request`;
  const canonicalHash = await sha256Hex(canonicalRequest);
  const stringToSign = ["AWS4-HMAC-SHA256", amzDate, scope, canonicalHash].join("\n");
  const kDate = await hmacSha256(new TextEncoder().encode(`AWS4${opts.secret}`), dateStamp);
  const kRegion = await hmacSha256(kDate, opts.region);
  const kService = await hmacSha256(kRegion, "s3");
  const kSigning = await hmacSha256(kService, "aws4_request");
  const signature = hex(await hmacSha256(kSigning, stringToSign));
  return {
    Authorization: `AWS4-HMAC-SHA256 Credential=${opts.keyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
    "x-amz-date": amzDate,
    "x-amz-content-sha256": payloadHash
  };
}
async function b2Fetch(env, method, objectKey, body) {
  const region = b2Region(env);
  const headers = await signS3Request({
    method,
    endpoint: env.B2_ENDPOINT,
    bucket: env.B2_BUCKET,
    objectKey,
    region,
    keyId: env.B2_KEY_ID,
    secret: env.B2_APPLICATION_KEY,
    body: body ?? new Uint8Array(0)
  });
  const url = `${env.B2_ENDPOINT.replace(/\/+$/, "")}/${env.B2_BUCKET}/${objectKey.split("/").map(encodeURIComponent).join("/")}`;
  let res;
  try {
    res = await fetch(url, {
      method,
      headers: { ...headers, "Content-Type": "application/octet-stream" },
      body,
      signal: AbortSignal.timeout(3e4)
    });
  } catch {
    return { ok: false, status: 0, body: new Uint8Array(0), detail: "fetch_failed" };
  }
  const buf = new Uint8Array(await res.arrayBuffer());
  let detail = "";
  if (!res.ok) {
    try {
      detail = new TextDecoder().decode(buf).slice(0, 200);
    } catch {
      detail = "";
    }
  }
  return { ok: res.ok, status: res.status, body: buf, detail };
}
var EXPORT_TABLES = [
  { table: "tenants", column: "id" },
  { table: "devices", column: "tenant_id" },
  { table: "scheduled_jobs", column: "tenant_id" },
  { table: "subscriptions", column: "tenant_id" },
  { table: "payments", column: "tenant_id" },
  { table: "refunds", column: "tenant_id" },
  { table: "ledger_events", column: "tenant_id" },
  { table: "llm_usage", column: "tenant_id" },
  { table: "usage_counters", column: "tenant_id" },
  { table: "traces", column: "tenant_id" },
  { table: "memories", column: "tenant_id" },
  { table: "doc_jobs", column: "tenant_id" },
  { table: "certificates", column: "tenant_id" },
  { table: "browser_tasks", column: "tenant_id" },
  { table: "global_skills", column: "submitted_by" },
  { table: "pairing_tokens", column: "tenant_id" },
  { table: "email_sends", column: "tenant_id" },
  { table: "backups", column: "tenant_id" }
];
async function exportTenantData(db, tenantId, nowMs = Date.now()) {
  const tables = {};
  for (const { table, column } of EXPORT_TABLES) {
    const res = await db.prepare(`SELECT * FROM ${table} WHERE ${column} = ?`).bind(tenantId).all();
    tables[table] = res.results ?? [];
  }
  const devices = tables.devices ?? [];
  const syncRows = [];
  for (const d of devices) {
    const res = await db.prepare("SELECT * FROM sync_state WHERE device_id = ?").bind(d.device_id).all();
    syncRows.push(...res.results ?? []);
  }
  tables.sync_state = syncRows;
  return { version: 1, tenant_id: tenantId, exported_at: new Date(nowMs).toISOString(), tables };
}
async function recordBackup(db, row) {
  await db.prepare("INSERT INTO backups (id, tenant_id, kind, b2_key, size_bytes, sha256, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)").bind(row.id, row.tenant_id, row.kind, row.b2_key, row.size_bytes, row.sha256, row.status, row.created_at ?? Date.now()).run();
}
async function listBackups(db, tenantId, limit = 50) {
  const n = Math.min(Math.max(Math.floor(limit) || 50, 1), 200);
  const rows = tenantId ? await db.prepare(`SELECT id, tenant_id, kind, b2_key, size_bytes, sha256, status, created_at FROM backups WHERE tenant_id = ? ORDER BY created_at DESC LIMIT ${n}`).bind(tenantId).all() : await db.prepare(`SELECT id, tenant_id, kind, b2_key, size_bytes, sha256, status, created_at FROM backups ORDER BY created_at DESC LIMIT ${n}`).bind().all();
  return rows.results ?? [];
}
async function createTenantBackup(env, db, tenantId, nowMs = Date.now()) {
  if (!isB2Configured(env)) return { ok: false, error: "b2_not_configured" };
  if (!env.KEY_ENC_SECRET) return { ok: false, error: "key_enc_not_configured" };
  const backupId = newBillingId("bak");
  const b2Key = `backups/${tenantId}/${backupId}.json.enc`;
  const exported = await exportTenantData(db, tenantId, nowMs);
  const plaintext = JSON.stringify(exported);
  const sha = await sha256Hex(plaintext);
  let envelope;
  try {
    const master = await importMasterKey(env.KEY_ENC_SECRET);
    envelope = await encryptTenantKey(master, plaintext);
  } catch {
    return { ok: false, error: "key_enc_not_configured", detail: "master key import failed" };
  }
  const body = new TextEncoder().encode(envelope);
  const put = await b2Fetch(env, "PUT", b2Key, body);
  if (!put.ok) {
    try {
      await recordBackup(db, { id: backupId, tenant_id: tenantId, kind: "tenant_export", b2_key: b2Key, size_bytes: body.length, sha256: sha, status: "failed", created_at: nowMs });
    } catch {
    }
    return { ok: false, error: put.detail === "fetch_failed" ? "fetch_failed" : "b2_error", status: put.status || void 0, detail: put.detail };
  }
  await recordBackup(db, { id: backupId, tenant_id: tenantId, kind: "tenant_export", b2_key: b2Key, size_bytes: body.length, sha256: sha, status: "ok", created_at: nowMs });
  return { ok: true, backup_id: backupId, b2_key: b2Key, size_bytes: body.length, sha256: sha };
}
async function restoreTestBackup(env, db, backupId) {
  if (!isB2Configured(env)) return { ok: false, error: "b2_not_configured" };
  if (!env.KEY_ENC_SECRET) return { ok: false, error: "key_enc_not_configured" };
  const row = await db.prepare("SELECT id, tenant_id, kind, b2_key, size_bytes, sha256, status, created_at FROM backups WHERE id = ?").bind(backupId).first();
  if (!row) return { ok: false, error: "backup_not_found" };
  const get = await b2Fetch(env, "GET", row.b2_key);
  if (!get.ok) {
    return { ok: false, error: get.detail === "fetch_failed" ? "fetch_failed" : "b2_error", status: get.status || void 0, detail: get.detail };
  }
  let plaintext;
  try {
    const master = await importMasterKey(env.KEY_ENC_SECRET);
    plaintext = await decryptTenantKey(master, new TextDecoder().decode(get.body));
  } catch {
    return { ok: false, error: "decrypt_failed" };
  }
  const sha = await sha256Hex(plaintext);
  if (sha !== row.sha256) return { ok: false, error: "integrity_failed" };
  let parsed;
  try {
    parsed = JSON.parse(plaintext);
  } catch {
    return { ok: false, error: "parse_failed" };
  }
  if (parsed.version !== 1 || parsed.tenant_id !== row.tenant_id) return { ok: false, error: "tenant_mismatch" };
  const tables = {};
  for (const [name, rows] of Object.entries(parsed.tables ?? {})) tables[name] = rows.length;
  return { ok: true, backup_id: row.id, tenant_id: row.tenant_id, size_bytes: row.size_bytes, sha256: row.sha256, tables };
}

// src/google.ts
var GOOGLE_AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
var GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
var GOOGLE_REVOKE_URL = "https://oauth2.googleapis.com/revoke";
var GOOGLE_USERINFO_URL = "https://www.googleapis.com/oauth2/v2/userinfo";
var GOOGLE_GMAIL_BASE = "https://gmail.googleapis.com/gmail/v1/users/me";
var GOOGLE_DRIVE_BASE = "https://www.googleapis.com/drive/v3/files";
var GOOGLE_DRIVE_UPLOAD_BASE = "https://www.googleapis.com/upload/drive/v3/files";
var GOOGLE_CALENDAR_BASE = "https://www.googleapis.com/calendar/v3/calendars/primary/events";
var GOOGLE_SCOPES = [
  "https://www.googleapis.com/auth/gmail.readonly",
  "https://www.googleapis.com/auth/gmail.send",
  "https://www.googleapis.com/auth/drive.readonly",
  // R4.8 (U27): Drive write via drive.file (app-created files only) +
  // Calendar events. Old tokens (drive.readonly) get a clean
  // google_reconnect_required on write calls — see driveUploadFile.
  "https://www.googleapis.com/auth/drive.file",
  "https://www.googleapis.com/auth/calendar.events",
  "email"
];
var OAUTH_STATE_TTL_MS = 6e5;
var REFRESH_SKEW_MS = 6e4;
var DRIVE_MAX_BYTES = 512 * 1024;
var DRIVE_UPLOAD_MAX_BYTES = 1024 * 1024;
var GMAIL_MAX_RESULTS = 10;
function isGoogleOAuthConfigured(env) {
  return Boolean(env.GOOGLE_OAUTH_CLIENT_ID && env.GOOGLE_OAUTH_CLIENT_SECRET);
}
function googleRedirectUri(origin) {
  return `${origin.replace(/\/+$/, "")}/oauth/google/callback`;
}
var GoogleError = class extends Error {
  code;
  status;
  constructor(code, status, message) {
    super(message);
    this.code = code;
    this.status = status;
  }
};
function notConfigured() {
  return new GoogleError("google_oauth_not_configured", 503, "Google OAuth is not configured on the hub (GOOGLE_OAUTH_CLIENT_ID / GOOGLE_OAUTH_CLIENT_SECRET missing)");
}
function notConnected() {
  return new GoogleError("google_not_connected", 404, "No Google account connected for this tenant \u2014 connect in AI Brain > Google");
}
function buildAuthUrl(env, origin, state) {
  if (!isGoogleOAuthConfigured(env)) throw notConfigured();
  const params = new URLSearchParams({
    client_id: env.GOOGLE_OAUTH_CLIENT_ID,
    redirect_uri: googleRedirectUri(origin),
    response_type: "code",
    scope: GOOGLE_SCOPES.join(" "),
    // offline = refresh token; prompt=consent = a refresh token is
    // returned on EVERY grant (Google only sends one on the first
    // grant otherwise — a re-connect after revoke would silently
    // yield no refresh token and break background refresh).
    access_type: "offline",
    prompt: "consent",
    state
  });
  return `${GOOGLE_AUTH_URL}?${params.toString()}`;
}
async function issueOAuthState(db, tenantId, deviceId) {
  const state = [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, "0")).join("");
  await db.prepare("INSERT INTO google_oauth_states (state, tenant_id, device_id, expires_at) VALUES (?, ?, ?, ?)").bind(state, tenantId, deviceId, Date.now() + OAUTH_STATE_TTL_MS).run();
  return state;
}
async function consumeOAuthState(db, state) {
  const row = await db.prepare("SELECT state, tenant_id, device_id, expires_at FROM google_oauth_states WHERE state = ?").bind(state).first();
  if (!row) return null;
  await db.prepare("DELETE FROM google_oauth_states WHERE state = ?").bind(state).run();
  if (row.expires_at < Date.now()) return null;
  return { tenant_id: row.tenant_id, device_id: row.device_id };
}
async function postForm(fetchFn, url, params) {
  const res = await fetchFn(url, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(params).toString()
  });
  let parsed = {};
  try {
    parsed = await res.json();
  } catch {
    parsed = {};
  }
  return { status: res.status, json: parsed };
}
function tokensFromExchangeResponse(status, json3) {
  if (status < 200 || status >= 300 || typeof json3.access_token !== "string") {
    throw new GoogleError(
      "google_token_exchange_failed",
      502,
      `Google token exchange failed (HTTP ${status})`
    );
  }
  if (typeof json3.refresh_token !== "string" || !json3.refresh_token) {
    throw new GoogleError(
      "google_no_refresh_token",
      502,
      "Google did not return a refresh token \u2014 re-connect and approve offline access"
    );
  }
  const expiresIn = typeof json3.expires_in === "number" ? json3.expires_in : 3600;
  return {
    accessToken: json3.access_token,
    refreshToken: json3.refresh_token,
    expiresAt: Date.now() + expiresIn * 1e3,
    scopes: typeof json3.scope === "string" ? json3.scope : GOOGLE_SCOPES.join(" ")
  };
}
async function exchangeCodeForTokens(env, code, origin, fetchFn = fetch) {
  if (!isGoogleOAuthConfigured(env)) throw notConfigured();
  const { status, json: json3 } = await postForm(fetchFn, GOOGLE_TOKEN_URL, {
    code,
    client_id: env.GOOGLE_OAUTH_CLIENT_ID,
    client_secret: env.GOOGLE_OAUTH_CLIENT_SECRET,
    redirect_uri: googleRedirectUri(origin),
    grant_type: "authorization_code"
  });
  return tokensFromExchangeResponse(status, json3);
}
async function exchangeNativeCodeForTokens(env, code, fetchFn = fetch) {
  if (!isGoogleOAuthConfigured(env)) throw notConfigured();
  const { status, json: json3 } = await postForm(fetchFn, GOOGLE_TOKEN_URL, {
    code,
    client_id: env.GOOGLE_OAUTH_CLIENT_ID,
    client_secret: env.GOOGLE_OAUTH_CLIENT_SECRET,
    grant_type: "authorization_code"
  });
  return tokensFromExchangeResponse(status, json3);
}
async function fetchGoogleEmail(accessToken, fetchFn = fetch) {
  const res = await fetchFn(GOOGLE_USERINFO_URL, {
    headers: { Authorization: `Bearer ${accessToken}` }
  });
  if (!res.ok) throw new GoogleError("google_userinfo_failed", 502, `Google userinfo failed (HTTP ${res.status})`);
  const body = await res.json();
  if (typeof body.email !== "string" || !body.email) {
    throw new GoogleError("google_userinfo_failed", 502, "Google userinfo returned no email");
  }
  return body.email;
}
async function masterKeyOrThrow(env) {
  if (!env.KEY_ENC_SECRET) {
    throw new GoogleError("key_enc_not_configured", 503, "KEY_ENC_SECRET is not configured on the hub");
  }
  return importMasterKey(env.KEY_ENC_SECRET);
}
async function storeGoogleTokens(db, env, tenantId, email, tokens) {
  const master = await masterKeyOrThrow(env);
  const accessEnc = await encryptTenantKey(master, tokens.accessToken);
  const refreshEnc = await encryptTenantKey(master, tokens.refreshToken);
  const now3 = Date.now();
  await db.prepare(
    "INSERT INTO google_tokens (tenant_id, google_email, access_token_enc, refresh_token_enc, scopes, expires_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(tenant_id) DO UPDATE SET google_email = excluded.google_email, access_token_enc = excluded.access_token_enc, refresh_token_enc = excluded.refresh_token_enc, scopes = excluded.scopes, expires_at = excluded.expires_at, updated_at = excluded.updated_at"
  ).bind(tenantId, email, accessEnc, refreshEnc, tokens.scopes, tokens.expiresAt, now3, now3).run();
}
async function loadGoogleTokens(db, env, tenantId) {
  const row = await db.prepare("SELECT tenant_id, google_email, access_token_enc, refresh_token_enc, scopes, expires_at FROM google_tokens WHERE tenant_id = ?").bind(tenantId).first();
  if (!row) return null;
  const master = await masterKeyOrThrow(env);
  let accessToken;
  let refreshToken;
  try {
    accessToken = await decryptTenantKey(master, row.access_token_enc);
    refreshToken = await decryptTenantKey(master, row.refresh_token_enc);
  } catch {
    throw new GoogleError("google_token_decrypt_failed", 401, "Stored Google tokens cannot be decrypted \u2014 re-connect in AI Brain > Google");
  }
  return {
    tenant_id: row.tenant_id,
    google_email: row.google_email,
    accessToken,
    refreshToken,
    scopes: row.scopes,
    expiresAt: row.expires_at
  };
}
async function googleStatus(db, env, tenantId) {
  if (!isGoogleOAuthConfigured(env)) return { configured: false, connected: false };
  const row = await db.prepare("SELECT google_email, scopes, expires_at FROM google_tokens WHERE tenant_id = ?").bind(tenantId).first();
  if (!row) return { configured: true, connected: false };
  return { configured: true, connected: true, email: row.google_email, scopes: row.scopes, expires_at: row.expires_at };
}
async function refreshAccessToken(deps, stored) {
  const fetchFn = deps.fetchFn ?? fetch;
  if (!isGoogleOAuthConfigured(deps.env)) throw notConfigured();
  const { status, json: json3 } = await postForm(fetchFn, GOOGLE_TOKEN_URL, {
    grant_type: "refresh_token",
    refresh_token: stored.refreshToken,
    client_id: deps.env.GOOGLE_OAUTH_CLIENT_ID,
    client_secret: deps.env.GOOGLE_OAUTH_CLIENT_SECRET
  });
  if (status < 200 || status >= 300 || typeof json3.access_token !== "string") {
    const err = typeof json3.error === "string" ? json3.error : "";
    if (err === "invalid_grant") {
      await deps.db.prepare("DELETE FROM google_tokens WHERE tenant_id = ?").bind(deps.tenantId).run();
      throw notConnected();
    }
    throw new GoogleError("google_refresh_failed", 502, `Google token refresh failed (HTTP ${status})`);
  }
  const expiresIn = typeof json3.expires_in === "number" ? json3.expires_in : 3600;
  const next = {
    ...stored,
    accessToken: json3.access_token,
    // Google rotates refresh tokens only sometimes — keep the old one
    // unless a new one arrives.
    refreshToken: typeof json3.refresh_token === "string" && json3.refresh_token ? json3.refresh_token : stored.refreshToken,
    expiresAt: Date.now() + expiresIn * 1e3
  };
  await storeGoogleTokens(deps.db, deps.env, deps.tenantId, next.google_email, {
    accessToken: next.accessToken,
    refreshToken: next.refreshToken,
    expiresAt: next.expiresAt,
    scopes: next.scopes
  });
  return next;
}
async function getValidAccessToken(deps) {
  if (!isGoogleOAuthConfigured(deps.env)) throw notConfigured();
  const stored = await loadGoogleTokens(deps.db, deps.env, deps.tenantId);
  if (!stored) throw notConnected();
  if (stored.expiresAt - Date.now() < REFRESH_SKEW_MS) {
    return refreshAccessToken(deps, stored);
  }
  return stored;
}
async function googleFetch(deps, url, init = {}) {
  const fetchFn = deps.fetchFn ?? fetch;
  const stored = await getValidAccessToken(deps);
  const res = await fetchFn(url, {
    ...init,
    headers: { Authorization: `Bearer ${stored.accessToken}`, ...init.headers ?? {} }
  });
  const text = await res.text();
  let parsed = null;
  try {
    parsed = JSON.parse(text);
  } catch {
    parsed = null;
  }
  if (res.status === 401) {
    const refreshed = await refreshAccessToken(deps, stored);
    const retry = await fetchFn(url, {
      ...init,
      headers: { Authorization: `Bearer ${refreshed.accessToken}`, ...init.headers ?? {} }
    });
    const retryText = await retry.text();
    let retryParsed = null;
    try {
      retryParsed = JSON.parse(retryText);
    } catch {
      retryParsed = null;
    }
    if (retry.status === 401) throw notConnected();
    return { status: retry.status, json: retryParsed, text: retryText };
  }
  return { status: res.status, json: parsed, text };
}
function googleApiError(status, body) {
  const msg = body?.error?.message ?? body?.error_description ?? `Google API error (HTTP ${status})`;
  return new GoogleError("google_api_error", 502, String(msg).slice(0, 300));
}
async function revokeGoogleTokens(deps) {
  const stored = await loadGoogleTokens(deps.db, deps.env, deps.tenantId).catch((e) => {
    if (e instanceof GoogleError && e.code === "google_token_decrypt_failed") return null;
    throw e;
  });
  if (stored) {
    try {
      await (deps.fetchFn ?? fetch)(GOOGLE_REVOKE_URL, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ token: stored.refreshToken }).toString()
      });
    } catch {
    }
  }
  await deps.db.prepare("DELETE FROM google_tokens WHERE tenant_id = ?").bind(deps.tenantId).run();
  return { connected: false };
}
function base64UrlEncode2(bytes) {
  return bytesToBase64(bytes).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
function buildRawEmail(to, subject, body) {
  const raw = `To: ${to}\r
Subject: ${subject}\r
Content-Type: text/plain; charset=UTF-8\r
\r
${body}`;
  return base64UrlEncode2(new TextEncoder().encode(raw));
}
async function gmailSend(deps, input) {
  const sent = await googleFetch(deps, `${GOOGLE_GMAIL_BASE}/messages/send`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ raw: buildRawEmail(input.to, input.subject, input.body) })
  });
  const parsed = sent.json;
  if (sent.status < 200 || sent.status >= 300 || typeof parsed?.id !== "string") {
    throw googleApiError(sent.status, sent.json);
  }
  return { id: parsed.id };
}
function headerValue(headers, name) {
  const found = (headers ?? []).find((h) => (h.name ?? "").toLowerCase() === name.toLowerCase());
  return found?.value ?? "";
}
function decodeBase64Url(data) {
  const b64 = data.replace(/-/g, "+").replace(/_/g, "/");
  try {
    return new TextDecoder().decode(base64ToBytes(b64));
  } catch {
    return "";
  }
}
function extractTextBody(payload) {
  if (!payload) return "";
  const mime = payload.mimeType;
  const bodyObj = payload.body;
  if (mime === "text/plain" && typeof bodyObj?.data === "string") {
    return decodeBase64Url(bodyObj.data);
  }
  const parts = payload.parts;
  if (Array.isArray(parts)) {
    for (const part of parts) {
      const text = extractTextBody(part);
      if (text) return text;
    }
  }
  return "";
}
async function gmailListMessages(deps, input) {
  const fetchFn = deps.fetchFn ?? fetch;
  const max = Math.min(Math.max(input.maxResults ?? 5, 1), GMAIL_MAX_RESULTS);
  const params = new URLSearchParams({ maxResults: String(max) });
  if (input.q) params.set("q", input.q);
  const list = await googleFetch(deps, `${GOOGLE_GMAIL_BASE}/messages?${params.toString()}`);
  if (list.status !== 200) throw googleApiError(list.status, list.json);
  const ids = (list.json?.messages ?? []).map((m) => m.id).filter((id) => typeof id === "string");
  const out = [];
  for (const id of ids) {
    const one = await googleFetch(deps, `${GOOGLE_GMAIL_BASE}/messages/${encodeURIComponent(id)}?format=full`);
    if (one.status !== 200) continue;
    const msg = one.json;
    const payload = msg.payload;
    const headers = payload?.headers ?? [];
    out.push({
      id,
      subject: headerValue(headers, "Subject"),
      from: headerValue(headers, "From"),
      date: headerValue(headers, "Date"),
      snippet: typeof msg.snippet === "string" ? msg.snippet : "",
      body: extractTextBody(payload).slice(0, 8e3)
    });
  }
  return out;
}
function isGoogleNativeDoc(mimeType) {
  return mimeType.startsWith("application/vnd.google-apps.");
}
async function driveReadFile(deps, fileId) {
  const meta = await googleFetch(
    deps,
    `${GOOGLE_DRIVE_BASE}/${encodeURIComponent(fileId)}?fields=id,name,mimeType,size`
  );
  if (meta.status !== 200) throw googleApiError(meta.status, meta.json);
  const m = meta.json;
  const name = m.name ?? fileId;
  const mimeType = m.mimeType ?? "application/octet-stream";
  const size = typeof m.size === "string" ? Number(m.size) : void 0;
  if (size !== void 0 && size > DRIVE_MAX_BYTES) {
    return { id: fileId, name, mimeType, size, text: null, content_note: "content_too_large" };
  }
  let rawText;
  if (isGoogleNativeDoc(mimeType)) {
    const exported = await googleFetch(
      deps,
      `${GOOGLE_DRIVE_BASE}/${encodeURIComponent(fileId)}/export?mimeType=text/plain`
    );
    if (exported.status !== 200) throw googleApiError(exported.status, exported.json);
    rawText = exported.text;
  } else {
    const media = await googleFetch(deps, `${GOOGLE_DRIVE_BASE}/${encodeURIComponent(fileId)}?alt=media`);
    if (media.status !== 200) throw googleApiError(media.status, media.json);
    rawText = media.text;
  }
  if (rawText.length > DRIVE_MAX_BYTES) {
    return { id: fileId, name, mimeType, size, text: null, content_note: "content_too_large" };
  }
  if (rawText.includes("\uFFFD")) {
    return { id: fileId, name, mimeType, size, text: null, content_note: "binary_or_undecodable" };
  }
  return { id: fileId, name, mimeType, size, text: rawText };
}
var DRIVE_LIST_MAX_RESULTS = 50;
function escapeDriveQueryTerm(raw) {
  return raw.replace(/\\/g, "\\\\").replace(/'/g, "\\'");
}
function buildDriveListQuery(q) {
  const term = (q ?? "").trim().slice(0, 200);
  if (!term) return "trashed = false";
  return `trashed = false and name contains '${escapeDriveQueryTerm(term)}'`;
}
async function driveListFiles(deps, input) {
  const max = Math.min(Math.max(input.maxResults ?? 20, 1), DRIVE_LIST_MAX_RESULTS);
  const params = new URLSearchParams({
    q: buildDriveListQuery(input.q),
    pageSize: String(max),
    orderBy: "modifiedTime desc",
    fields: "files(id,name,mimeType,modifiedTime,size)",
    spaces: "drive"
  });
  const res = await googleFetch(deps, `${GOOGLE_DRIVE_BASE}?${params.toString()}`);
  if (res.status !== 200) throw googleApiError(res.status, res.json);
  const files = res.json?.files ?? [];
  return files.filter((f) => typeof f.id === "string" && typeof f.name === "string").map((f) => ({
    id: f.id,
    name: f.name,
    mimeType: typeof f.mimeType === "string" ? f.mimeType : "application/octet-stream",
    modifiedTime: typeof f.modifiedTime === "string" ? f.modifiedTime : "",
    ...typeof f.size === "string" && Number.isFinite(Number(f.size)) ? { size: Number(f.size) } : {}
  }));
}
async function recordGoogleSearchRun(db, tenantId, kind, resultCount) {
  await db.prepare(
    "INSERT INTO google_search_runs (id, tenant_id, kind, result_count, created_at) VALUES (?, ?, ?, ?, ?)"
  ).bind(
    `gsr-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`,
    tenantId,
    kind,
    Math.max(0, Math.floor(resultCount)),
    Date.now()
  ).run();
}
function scopeInsufficientError(action) {
  return new GoogleError(
    "google_reconnect_required",
    403,
    `${action} needs a new Google consent (Drive write / Calendar scope) \u2014 reconnect in AI Brain > Google`
  );
}
async function driveUploadFile(deps, input) {
  const name = (input.name ?? "").trim();
  if (!name || name.length > 255) {
    throw new GoogleError("bad_request", 400, "A file name (max 255 chars) is required");
  }
  const mimeType = (input.mimeType ?? "application/octet-stream").trim() || "application/octet-stream";
  let bytes;
  try {
    bytes = base64ToBytes(input.contentBase64 ?? "");
  } catch {
    throw new GoogleError("bad_request", 400, "contentBase64 is not valid base64");
  }
  if (bytes.length > DRIVE_UPLOAD_MAX_BYTES) {
    throw new GoogleError("bad_request", 400, `File too large for Drive upload (max ${DRIVE_UPLOAD_MAX_BYTES} bytes decoded)`);
  }
  const boundary = "jarvis-drive-upload-7f3a";
  const meta = JSON.stringify({ name, mimeType });
  const body = `--${boundary}\r
Content-Type: application/json; charset=UTF-8\r
\r
${meta}\r
--${boundary}\r
Content-Type: ${mimeType}\r
Content-Transfer-Encoding: base64\r
\r
${input.contentBase64}\r
--${boundary}--`;
  const uploaded = await googleFetch(deps, `${GOOGLE_DRIVE_UPLOAD_BASE}?uploadType=multipart`, {
    method: "POST",
    headers: { "Content-Type": `multipart/related; boundary=${boundary}` },
    body
  });
  if (uploaded.status === 403) throw scopeInsufficientError("Drive upload");
  const parsed = uploaded.json;
  if (uploaded.status < 200 || uploaded.status >= 300 || typeof parsed?.id !== "string") {
    throw googleApiError(uploaded.status, uploaded.json);
  }
  return { id: parsed.id, name: typeof parsed.name === "string" ? parsed.name : name, mimeType: typeof parsed.mimeType === "string" ? parsed.mimeType : mimeType };
}
function toCalendarSummary(ev) {
  const start = ev.start;
  const end = ev.end;
  return {
    id: typeof ev.id === "string" ? ev.id : "",
    summary: typeof ev.summary === "string" ? ev.summary : "(no title)",
    start: start?.dateTime ?? start?.date ?? "",
    end: end?.dateTime ?? end?.date ?? "",
    htmlLink: typeof ev.htmlLink === "string" ? ev.htmlLink : void 0
  };
}
async function calendarListEvents(deps, input = {}) {
  const max = Math.min(Math.max(input.maxResults ?? 10, 1), 50);
  const params = new URLSearchParams({
    maxResults: String(max),
    timeMin: (/* @__PURE__ */ new Date()).toISOString(),
    singleEvents: "true",
    orderBy: "startTime"
  });
  const res = await googleFetch(deps, `${GOOGLE_CALENDAR_BASE}?${params.toString()}`);
  if (res.status === 403) throw scopeInsufficientError("Calendar read");
  if (res.status !== 200) throw googleApiError(res.status, res.json);
  const items = res.json?.items ?? [];
  return items.map(toCalendarSummary);
}
async function calendarCreateEvent(deps, input) {
  const summary = (input.summary ?? "").trim();
  if (!summary || summary.length > 500) {
    throw new GoogleError("bad_request", 400, "An event title (max 500 chars) is required");
  }
  const start = (input.start ?? "").trim();
  const end = (input.end ?? "").trim();
  if (!start || !end || Number.isNaN(Date.parse(start)) || Number.isNaN(Date.parse(end))) {
    throw new GoogleError("bad_request", 400, "start and end must be RFC 3339 date-times");
  }
  const created = await googleFetch(deps, GOOGLE_CALENDAR_BASE, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      summary,
      description: input.description ?? void 0,
      start: { dateTime: start },
      end: { dateTime: end }
    })
  });
  if (created.status === 403) throw scopeInsufficientError("Calendar create");
  const parsed = created.json;
  if (created.status < 200 || created.status >= 300 || typeof parsed?.id !== "string") {
    throw googleApiError(created.status, created.json);
  }
  return toCalendarSummary(parsed);
}

// src/hub.ts
var SERVICE = "omnijarvis-hub";
var VERSION = "75";
function route(path) {
  const p = path.replace(/\/+$/, "") || "/";
  if (p === "/health") {
    return Response.json({ ok: true, service: SERVICE, version: VERSION });
  }
  if (p === "/") {
    return new Response(landingPage(), { status: 200, headers: { "Content-Type": "text/html; charset=utf-8" } });
  }
  return Response.json({ error: "not_found" }, { status: 404 });
}
function json2(body, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...extraHeaders }
  });
}
var NO_STORE_HEADERS = { "Cache-Control": "no-store", Pragma: "no-cache" };
function htmlPage(body, status = 200) {
  return new Response(body, {
    status,
    headers: { "Content-Type": "text/html; charset=utf-8", ...NO_STORE_HEADERS }
  });
}
function adminUnauthorized(detail) {
  return json2({ error: "unauthorized", detail }, 401);
}
function adminNotFound() {
  return json2({ error: "not_found" }, 404);
}
function observe(ctx, p) {
  if (ctx) ctx.waitUntil(p);
}
function rateLimited(rl) {
  return json2(
    {
      error: "rate_limited",
      detail: `Too many requests \u2014 please wait ${rl.retryAfterSec ?? 60} seconds and try again.`,
      limit: rl.route
    },
    429,
    {
      "Retry-After": String(rl.retryAfterSec ?? 60),
      ...rl.fallback ? { "x-ratelimit-fallback": "1" } : {}
    }
  );
}
function clientIp(request) {
  return request.headers.get("cf-connecting-ip") ?? "unknown";
}
async function readJson(request) {
  try {
    return await request.json();
  } catch {
    return {};
  }
}
async function dispatchCaptchaAssist(env, deviceId, event) {
  const id = env.JARVIS_HUB.idFromName(`device:${deviceId}`);
  const stub = env.JARVIS_HUB.get(id);
  const res = await stub.fetch(
    new Request("https://hub/captcha-assist", {
      method: "POST",
      headers: {
        "x-internal-secret": env.INTERNAL_SECRET ?? "",
        "Content-Type": "application/json"
      },
      body: JSON.stringify({ device_id: deviceId, event })
    })
  );
  if (!res.ok) return { sent: false };
  const body = await res.json();
  return { sent: body.sent === true };
}
async function dispatchMemoryPush(env, tenantId, deviceId, event) {
  try {
    const id = env.JARVIS_HUB.idFromName(`device:${deviceId}`);
    const stub = env.JARVIS_HUB.get(id);
    const res = await stub.fetch(
      new Request("https://hub/memory-push", {
        method: "POST",
        headers: {
          "x-internal-secret": env.INTERNAL_SECRET ?? "",
          "Content-Type": "application/json"
        },
        body: JSON.stringify({ device_id: deviceId, event })
      })
    );
    if (res.ok) {
      const body = await res.json();
      if (body.sent === true) return { sent: true, fcm: false };
    }
  } catch {
  }
  try {
    const fcm = await sendFcm(env, env.DB, {
      tenantId,
      deviceId,
      title: "Jarvis ko kuch naya sikhaya gaya",
      body: "Nayi yaadein aayi hain \u2014 kholo to dekhoge.",
      kind: "memory_push",
      data: { type: "MEMORY_PUSH" }
    });
    return { sent: false, fcm: fcm.ok };
  } catch {
    return { sent: false, fcm: false };
  }
}
async function fanOutMemoryPush(env, tenantId, event) {
  let devices = 0;
  let ws = 0;
  let fcm = 0;
  try {
    const rows = await env.DB.prepare(
      "SELECT device_id FROM devices WHERE tenant_id = ? AND enabled = 1"
    ).bind(tenantId).all();
    for (const row of rows.results ?? []) {
      devices++;
      const r = await dispatchMemoryPush(env, tenantId, row.device_id, event);
      if (r.sent) ws++;
      else if (r.fcm) fcm++;
    }
  } catch {
  }
  return { devices, ws, fcm };
}
var TRAIN_FETCH_TIMEOUT_MS = 15e3;
function isTrainUrlBlocked(host) {
  const h = host.toLowerCase().replace(/^\[|\]$/g, "");
  if (h === "localhost" || h === "metadata.google.internal" || h.endsWith(".local")) return true;
  if (h === "::1" || h === "0.0.0.0") return true;
  const v4 = h.match(/^(\d+)\.(\d+)\.(\d+)\.(\d+)$/);
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    if (a === 127 || a === 10 || a === 0) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 169 && b === 254) return true;
    return false;
  }
  if (h.startsWith("fe80:") || h.startsWith("fc") || h.startsWith("fd")) return true;
  return false;
}
function stripHtmlToText(html) {
  return html.replace(/<script[\s\S]*?<\/script>/gi, " ").replace(/<style[\s\S]*?<\/style>/gi, " ").replace(/<[^>]+>/g, " ").replace(/&nbsp;/gi, " ").replace(/&amp;/gi, "&").replace(/&lt;/gi, "<").replace(/&gt;/gi, ">").replace(/&quot;/gi, '"').replace(/&#39;|&apos;/gi, "'").replace(/\s+/g, " ").trim();
}
async function fetchTrainUrl(rawUrl, fetchFn = fetch) {
  let url;
  try {
    url = new URL(rawUrl);
  } catch {
    return { ok: false, error: "invalid_url" };
  }
  if (url.protocol !== "https:") return { ok: false, error: "https_only" };
  if (isTrainUrlBlocked(url.hostname)) return { ok: false, error: "blocked_host" };
  let res;
  try {
    res = await fetchFn(url.toString(), { signal: AbortSignal.timeout(TRAIN_FETCH_TIMEOUT_MS) });
  } catch {
    return { ok: false, error: "fetch_failed" };
  }
  if (!res.ok) return { ok: false, error: "fetch_failed" };
  const contentType = res.headers.get("content-type") ?? "";
  if (!/^(text\/|application\/json)/i.test(contentType)) {
    return { ok: false, error: "unsupported_content_type" };
  }
  let buf;
  try {
    buf = await res.arrayBuffer();
  } catch {
    return { ok: false, error: "fetch_failed" };
  }
  if (buf.byteLength > MAX_INGEST_BYTES) return { ok: false, error: "content_too_long" };
  const raw = new TextDecoder().decode(buf);
  const text = /text\/html/i.test(contentType) ? stripHtmlToText(raw) : raw.trim();
  if (!text) return { ok: false, error: "empty_document" };
  return { ok: true, text };
}
function chunkTrainText(text, maxChars = MAX_MEMORY_CONTENT_CHARS) {
  const chunks = [];
  let current = "";
  for (const para of text.split(/\n+/)) {
    const piece = para.trim();
    if (!piece) continue;
    if (current && current.length + 1 + piece.length > maxChars) {
      chunks.push(current);
      current = piece;
    } else {
      current = current ? `${current}
${piece}` : piece;
    }
    while (current.length > maxChars) {
      chunks.push(current.slice(0, maxChars));
      current = current.slice(maxChars);
    }
  }
  if (current) chunks.push(current);
  return chunks;
}
function newPatternId() {
  const rand = new Uint8Array(4);
  crypto.getRandomValues(rand);
  return `pat-${Date.now().toString(36)}-${[...rand].map((b) => b.toString(16).padStart(2, "0")).join("")}`;
}
async function getTenantByOwnerEmail(db) {
  const row = await db.prepare("SELECT id, owner_email, plan_tier, billing_mode, gemini_key_enc, groq_key_enc, pii_consent, email_verified, pending_downgrade_tier FROM tenants WHERE owner_email = ? LIMIT 1").bind(OWNER_ADMIN_EMAIL).first();
  return row;
}
async function resolveTrainingTenant(db, requestedId) {
  const wanted = (requestedId ?? "").trim();
  if (wanted) {
    const tenant = await getTenant(db, wanted);
    if (tenant) return tenant;
    return null;
  }
  return getTenantByOwnerEmail(db);
}
async function runCronTick(env, source, cronExpr, scheduledTimeMs) {
  if (source === "cf-cron") {
    await insertTrace(env.DB, "system", "hub", "cron_trigger", {
      source: "cf-cron",
      cron: cronExpr ?? "*/5 * * * *",
      scheduledTime: scheduledTimeMs ?? Date.now()
    });
  }
  const dispatch = async (deviceId, step) => {
    const id = env.JARVIS_HUB.idFromName(`device:${deviceId}`);
    const stub = env.JARVIS_HUB.get(id);
    const res = await stub.fetch(
      new Request("https://hub/dispatch", {
        method: "POST",
        headers: {
          "x-internal-secret": env.INTERNAL_SECRET ?? "",
          "Content-Type": "application/json"
        },
        body: JSON.stringify({ device_id: deviceId, step })
      })
    );
    return res.ok;
  };
  const result = await handleTick(
    env.DB,
    env,
    env.CRON_SECRET ?? null,
    dispatch,
    Date.now(),
    // R4.2 — due-job FCM push (kind "due-job"): when a scheduled job
    // fires, wake/notify the device so the due job is visible even if
    // the WS is down. Best-effort only: a missing device / unconfigured
    // FCM must never fail the tick (sendFcm records the outcome in
    // fcm_sends either way). The DO dispatch above already ran — the
    // push is a notice, not the execution.
    async (job) => {
      try {
        await sendFcm(env, env.DB, {
          tenantId: job.tenant_id,
          deviceId: job.device_id,
          title: "Jarvis \u2014 scheduled job due",
          body: job.command.slice(0, 200) || "A scheduled job is due.",
          kind: "due-job",
          data: { job_id: job.id }
        });
      } catch {
      }
    }
  );
  try {
    await stepMainJobs(env);
  } catch (e) {
    await insertTrace(env.DB, "system", "hub", "main_step_tick_failed", {
      error: String(e?.message ?? e).slice(0, 200)
    });
  }
  const sweeps = await runBillingSweeps(env.DB, Date.now(), {
    onReminder: async ({ tenant, subscription, window }) => {
      await sendRenewalReminderEmail(env, env.DB, { tenant, subscription, window });
    }
  });
  return { ...result, billing_sweeps: sweeps };
}
async function isAdminSession(db, request) {
  const cookie = request.headers.get("cookie") ?? "";
  const m = cookie.match(new RegExp(`(?:^|;\\s*)${LICENCE_SESSION_COOKIE}=([^;]+)`));
  if (!m) return null;
  const tokenHash = await hashSessionToken(m[1]);
  const sessRow = await db.prepare("SELECT email, expires_at FROM licence_web_sessions WHERE token_hash = ?").bind(tokenHash).first();
  if (!sessRow || sessRow.expires_at < Date.now()) return null;
  if (!await isAdminUser(db, sessRow.email)) return null;
  return { email: sessRow.email };
}
async function isAdminAuthed(env, request) {
  if (!!env.LLM_ADMIN_TOKEN && request.headers.get("x-admin-token") === env.LLM_ADMIN_TOKEN) {
    return { ok: true, actor: "admin" };
  }
  const sess = await isAdminSession(env.DB, request);
  if (sess) return { ok: true, actor: sess.email };
  return { ok: false, actor: "" };
}
async function auditAdminAction(db, actor, action, target, detail) {
  try {
    await insertAdminAudit(db, { actor, action, target, detail });
  } catch {
  }
}
async function handleRequest(request, env, ctx) {
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, "") || "/";
  const method = request.method;
  try {
    if (path === "/health") return route(path);
    if (method === "GET" && path === "/") {
      const rel = await getCurrentRelease(env.DB);
      return new Response(landingPage(rel), { status: 200, headers: { "Content-Type": "text/html; charset=utf-8" } });
    }
    if (method === "GET" && path === "/pricing") {
      return new Response(pricingPage(), { status: 200, headers: { "Content-Type": "text/html; charset=utf-8" } });
    }
    if (method === "GET" && path === "/download") {
      const rel = await getCurrentRelease(env.DB);
      return new Response(downloadPage(rel, VERSION), { status: 200, headers: { "Content-Type": "text/html; charset=utf-8" } });
    }
    if (method === "GET" && path === "/api/app/update") {
      const vcRaw = Number(url.searchParams.get("version_code") ?? "0");
      const rel = await getCurrentRelease(env.DB);
      return json2({ ok: true, hub_version: VERSION, ...appUpdateCheck(rel, vcRaw) });
    }
    if (method === "GET" && path === "/docs") {
      return new Response(docsPage(), { status: 200, headers: { "Content-Type": "text/html; charset=utf-8" } });
    }
    if (method === "GET" && path === "/privacy") {
      return new Response(privacyPage(), { status: 200, headers: { "Content-Type": "text/html; charset=utf-8" } });
    }
    if (method === "GET" && path === "/terms") {
      return new Response(termsPage(), { status: 200, headers: { "Content-Type": "text/html; charset=utf-8" } });
    }
    if (method === "GET" && path === "/support") {
      return new Response(supportPage(), { status: 200, headers: { "Content-Type": "text/html; charset=utf-8" } });
    }
    if (method === "GET" && path === "/refund") {
      return new Response(refundPage(), { status: 200, headers: { "Content-Type": "text/html; charset=utf-8" } });
    }
    if (path === "/api/keepalive" && method === "GET") {
      let d1Ok = false;
      let devices = 0;
      try {
        const count = await env.DB.prepare("SELECT COUNT(*) AS n FROM devices").bind().first();
        d1Ok = typeof count?.n === "number";
        devices = typeof count?.n === "number" ? count.n : 0;
      } catch {
        d1Ok = false;
      }
      let licencesState = "error";
      let licences = 0;
      try {
        const count = await env.DB.prepare("SELECT COUNT(*) AS n FROM licences").bind().first();
        licencesState = typeof count?.n === "number" ? "ok" : "error";
        licences = typeof count?.n === "number" ? count.n : 0;
      } catch {
        licencesState = "error";
      }
      return json2({
        ok: d1Ok,
        service: SERVICE,
        version: VERSION,
        time: Date.now(),
        checks: {
          d1: { ok: d1Ok, devices },
          licences: { state: licencesState, count: licences }
        }
      });
    }
    if (path === "/api/admin/ratelimit-probe" && method === "POST") {
      if (!env.LLM_ADMIN_TOKEN || request.headers.get("x-admin-token") !== env.LLM_ADMIN_TOKEN) {
        return adminUnauthorized("Requires x-admin-token (admin token)");
      }
      const live = await checkUpstashLive(env);
      const probe = live.live ? await probeUpstashCounter(env) : { ok: false, error: "upstash_not_live" };
      return json2({
        ok: probe.ok,
        upstash: live,
        probe: probe.ok ? { counts: probe.counts, sequential: true } : { error: probe.error }
      });
    }
    if (path === "/api/admin/train" && method === "POST") {
      const trainAuth = await isAdminAuthed(env, request);
      if (!trainAuth.ok) {
        return adminNotFound();
      }
      const body = await readJson(request);
      const tenantId = typeof body.tenant_id === "string" ? body.tenant_id : "";
      if (!tenantId) return json2({ error: "bad_request" }, 400);
      const tenant = await getTenant(env.DB, tenantId);
      if (!tenant) return json2({ error: "tenant_not_found" }, 404);
      const documents = Array.isArray(body.documents) ? body.documents : [];
      const instructions = Array.isArray(body.instructions) ? body.instructions : [];
      if (documents.length === 0 && instructions.length === 0) {
        return json2({ error: "bad_request", detail: "documents ya instructions chahiye" }, 400);
      }
      if (documents.length > 10) return json2({ error: "too_many_documents" }, 400);
      if (instructions.length > 50) return json2({ error: "too_many_instructions" }, 400);
      const texts = [];
      for (const doc of documents) {
        const title = typeof doc.title === "string" ? doc.title.trim() : "";
        const text = typeof doc.text === "string" ? doc.text.trim() : "";
        const url2 = typeof doc.url === "string" ? doc.url.trim() : "";
        if (!text && !url2) return json2({ error: "bad_request", detail: "har document me text ya url chahiye" }, 400);
        if (text) {
          texts.push(title ? `${title}
${text}` : text);
        } else {
          const fetched = await fetchTrainUrl(url2);
          if (!fetched.ok) return json2({ error: fetched.error }, 400);
          texts.push(title ? `${title}
${fetched.text}` : fetched.text);
        }
      }
      const chunks = [];
      for (const text of texts) {
        for (const chunk of chunkTrainText(text)) {
          if (chunks.length >= 50) return json2({ error: "too_many_chunks" }, 400);
          chunks.push(chunk);
        }
      }
      const cleanInstructions = [];
      for (const inst of instructions) {
        const text = typeof inst.text === "string" ? inst.text.trim() : "";
        if (!text) return json2({ error: "bad_request", detail: "khali instruction nahi" }, 400);
        if (text.length > 2e3) return json2({ error: "instruction_too_long" }, 400);
        cleanInstructions.push(text);
      }
      const memoryIds = [];
      for (let i = 0; i < chunks.length; i++) {
        const emb = await embedText(
          {
            db: env.DB,
            masterKeyB64: env.KEY_ENC_SECRET,
            founderKey: env.FOUNDER_GEMINI_KEY,
            config: loadRouterConfig(env)
          },
          tenantId,
          chunks[i],
          `train-${Date.now()}-${i}`
        );
        if (!emb.ok) {
          const status = emb.error_code === "byok_required" ? 402 : emb.error_code === "tenant_not_found" ? 404 : 502;
          return json2({ error: emb.error_code, detail: emb.error }, status);
        }
        const storedId = await storeMemory(env.DB, tenantId, chunks[i], "admin_training", emb.embedding);
        memoryIds.push(storedId);
        const mirrored = await mirrorMemoryToQdrant(env, tenantId, storedId, emb.embedding, {
          content: chunks[i],
          kind: "admin_training"
        });
        if (!mirrored.mirrored && mirrored.error) {
          await insertTrace(env.DB, tenantId, "", "memory_qdrant_mirror_failed", {
            memory_id: storedId,
            kind: "admin_training",
            reason: mirrored.error
          });
        }
      }
      const patternIds = [];
      const nowMs = Date.now();
      for (const text of cleanInstructions) {
        const hash = await sha256Hex(text);
        const existing = await env.DB.prepare(
          "SELECT id, use_count FROM learned_patterns WHERE template_hash = ?"
        ).bind(hash).first();
        if (existing) {
          await env.DB.prepare(
            "UPDATE learned_patterns SET use_count = ?, last_seen = ?, approved = ?, source = ? WHERE id = ?"
          ).bind((existing.use_count ?? 1) + 1, nowMs, 1, "admin", existing.id).run();
          patternIds.push(existing.id);
        } else {
          const id = newPatternId();
          await env.DB.prepare(
            "INSERT INTO learned_patterns (id, template_hash, template, use_count, first_seen, last_seen, approved, source) VALUES (?, ?, ?, 1, ?, ?, 1, 'admin')"
          ).bind(id, hash, text, nowMs, nowMs).run();
          patternIds.push(id);
        }
      }
      await insertTrace(env.DB, tenantId, "", "admin_train", {
        memories_added: memoryIds.length,
        patterns_added: patternIds.length
      });
      const push = await fanOutMemoryPush(env, tenantId, {
        type: "MEMORY_PUSH",
        tenant_id: tenantId,
        memory_ids: memoryIds,
        patterns_added: patternIds.length,
        at: nowMs
      });
      return json2({
        ok: true,
        tenant_id: tenantId,
        patterns_added: patternIds.length,
        memories_added: memoryIds.length,
        memory_ids: memoryIds,
        pattern_ids: patternIds,
        push
      });
    }
    if (path === "/api/pairing/init" && method === "POST") {
      const rl = await checkRateLimit(env, "pairingInit", clientIp(request));
      if (!rl.allowed) return rateLimited(rl);
      const body = await readJson(request);
      const deviceId = typeof body.device_id === "string" ? body.device_id : "";
      const tenantId = typeof body.tenant_id === "string" ? body.tenant_id : "";
      const licenceKey = typeof body.licence_key === "string" ? body.licence_key : "";
      if (!deviceId || !licenceKey) return json2({ error: "bad_request" }, 400);
      const licence = await checkLicenceKey(env.DB, licenceKey);
      if (licence.status === "revoked") return json2({ error: "licence_revoked" }, 403);
      if (licence.status !== "active") return json2({ error: "licence_invalid" }, 403);
      if (licence.device_id && licence.device_id !== deviceId) {
        return json2(
          { error: "device_mismatch", detail: "Ye licence kisi aur device se bound hai \u2014 pehle us device se Release karo" },
          409
        );
      }
      let resolvedTenantId;
      if (tenantId) {
        const supplied = await getTenant(env.DB, tenantId);
        if (!supplied) {
          return json2({ error: "tenant_not_found", detail: "Tenant nahi mila \u2014 pairing check karo" }, 404);
        }
        resolvedTenantId = tenantId;
      } else {
        const ensured = await ensureTenantForLicence(env.DB, licenceKey);
        if (!ensured) {
          return json2(
            { error: "tenant_not_found", detail: "Is licence ke liye tenant nahi mila \u2014 pehle tenant banao" },
            404
          );
        }
        resolvedTenantId = ensured.tenantId;
      }
      const existingInitDevice = await getDevice(env.DB, deviceId);
      if (!existingInitDevice || existingInitDevice.tenant_id !== resolvedTenantId) {
        const tenantRow = await getTenant(env.DB, resolvedTenantId);
        const planTier = tenantRow?.plan_tier ?? "free";
        const deviceCount = await countEnabledDevices(env.DB, resolvedTenantId);
        if (deviceCount >= planLimits(planTier).devices) {
          return json2(
            { error: "device_limit", detail: "Device limit khatam \u2014 purana device unpair karo ya upgrade karo" },
            403
          );
        }
      }
      if (!licence.device_id) {
        const bound = await bindLicenceDevice(env.DB, licenceKey, deviceId);
        if (bound === "mismatch") {
          return json2(
            { error: "device_mismatch", detail: "Ye licence kisi aur device se bound hai \u2014 pehle us device se Release karo" },
            409
          );
        }
        if (bound === "failed") return json2({ error: "licence_bind_failed" }, 500);
      }
      const issued = await issuePairingToken(env.DB, deviceId, resolvedTenantId);
      return json2({ ok: true, token: issued.token, code: issued.code, expires_at: issued.expiresAt });
    }
    if (path === "/api/pairing/code" && method === "GET") {
      const token = url.searchParams.get("token") ?? "";
      if (!token) return json2({ error: "bad_request" }, 400);
      return json2({ ok: true, code: await deriveSixDigit(token) });
    }
    if (path === "/api/pairing/register" && method === "POST") {
      const rl = await checkRateLimit(env, "pairingRegister", clientIp(request));
      if (!rl.allowed) return rateLimited(rl);
      const body = await readJson(request);
      const token = typeof body.token === "string" ? body.token : "";
      const deviceId = typeof body.device_id === "string" ? body.device_id : "";
      const publicKey = typeof body.public_key === "string" ? body.public_key : "";
      if (!token || !deviceId || !publicKey) return json2({ error: "bad_request" }, 400);
      const consumed = await consumePairingToken(env.DB, token);
      if (!consumed.ok) {
        return json2({ error: consumed.reason === "expired" ? "token_expired" : "token_invalid" }, 403);
      }
      if (consumed.row.device_id !== deviceId) {
        return json2({ error: "token_invalid" }, 403);
      }
      const tokenTenant = await getTenant(env.DB, consumed.row.tenant_id);
      if (!tokenTenant) {
        return json2({ error: "tenant_not_found", detail: "Tenant nahi mila \u2014 pairing check karo" }, 404);
      }
      const existingDevice = await getDevice(env.DB, deviceId);
      if (!existingDevice || existingDevice.tenant_id !== consumed.row.tenant_id) {
        const tenantRow = await getTenant(env.DB, consumed.row.tenant_id);
        const planTier = tenantRow?.plan_tier ?? "free";
        const deviceCount = await countEnabledDevices(env.DB, consumed.row.tenant_id);
        if (deviceCount >= planLimits(planTier).devices) {
          return json2(
            { error: "device_limit", detail: "Device limit khatam \u2014 purana device unpair karo ya upgrade karo" },
            403
          );
        }
        const recent = await env.DB.prepare("SELECT device_id, paired_at FROM devices WHERE tenant_id = ?").bind(consumed.row.tenant_id).all();
        const distinct30d = new Set(
          (recent.results ?? []).filter((d) => d.paired_at >= Date.now() - 30 * 24 * 60 * 6e4).map((d) => d.device_id)
        );
        if (distinct30d.size >= 4) {
          await insertTrace(env.DB, consumed.row.tenant_id, deviceId, "device_velocity_flag", {
            device_count_30d: distinct30d.size + 1
          });
        }
      }
      const registered = await registerDevice(env.DB, deviceId, consumed.row.tenant_id, publicKey);
      if (!registered.ok) {
        return json2({ error: "tenant_not_found", detail: "Tenant nahi mila \u2014 pairing check karo" }, 404);
      }
      if (existingDevice && existingDevice.enabled === 0) {
        await insertTrace(env.DB, consumed.row.tenant_id, deviceId, "device_reenabled", { via: "register" });
      }
      const hubKey = await getHubPublicKey(env);
      return json2({
        ok: true,
        device_id: deviceId,
        ...hubKey ? { hub_public_key: hubKey.publicKeyB64, key_id: hubKey.keyId } : {}
      });
    }
    if (path === "/api/pairing/auto" && method === "POST") {
      const rl = await checkRateLimit(env, "pairingInit", clientIp(request));
      if (!rl.allowed) return rateLimited(rl);
      const body = await readJson(request);
      const deviceId = typeof body.device_id === "string" ? body.device_id : "";
      const tenantId = typeof body.tenant_id === "string" ? body.tenant_id : "";
      const licenceKey = typeof body.licence_key === "string" ? body.licence_key : "";
      const publicKey = typeof body.public_key === "string" ? body.public_key : "";
      if (!deviceId || !licenceKey || !publicKey) return json2({ error: "bad_request" }, 400);
      const licence = await checkLicenceKey(env.DB, licenceKey);
      if (licence.status === "revoked") return json2({ error: "licence_revoked" }, 403);
      if (licence.status !== "active") return json2({ error: "licence_invalid" }, 403);
      if (licence.device_id && licence.device_id !== deviceId) {
        return json2(
          { error: "device_mismatch", detail: "Ye licence kisi aur device se bound hai \u2014 pehle us device se Release karo" },
          409
        );
      }
      let resolvedTenantId;
      if (tenantId) {
        const supplied = await getTenant(env.DB, tenantId);
        if (!supplied) {
          return json2({ error: "tenant_not_found", detail: "Tenant nahi mila \u2014 pairing check karo" }, 404);
        }
        resolvedTenantId = tenantId;
      } else {
        const ensured = await ensureTenantForLicence(env.DB, licenceKey);
        if (!ensured) {
          return json2(
            { error: "tenant_not_found", detail: "Is licence ke liye tenant nahi mila \u2014 pehle tenant banao" },
            404
          );
        }
        resolvedTenantId = ensured.tenantId;
      }
      const existingDevice = await getDevice(env.DB, deviceId);
      if (!existingDevice || existingDevice.tenant_id !== resolvedTenantId) {
        const tenantRow = await getTenant(env.DB, resolvedTenantId);
        const planTier = tenantRow?.plan_tier ?? "free";
        const deviceCount = await countEnabledDevices(env.DB, resolvedTenantId);
        if (deviceCount >= planLimits(planTier).devices) {
          return json2(
            { error: "device_limit", detail: "Device limit khatam \u2014 purana device unpair karo ya upgrade karo" },
            403
          );
        }
      }
      if (!licence.device_id) {
        const bound = await bindLicenceDevice(env.DB, licenceKey, deviceId);
        if (bound === "mismatch") {
          return json2(
            { error: "device_mismatch", detail: "Ye licence kisi aur device se bound hai \u2014 pehle us device se Release karo" },
            409
          );
        }
        if (bound === "failed") return json2({ error: "licence_bind_failed" }, 500);
      }
      const registered = await registerDevice(env.DB, deviceId, resolvedTenantId, publicKey);
      if (!registered.ok) {
        return json2({ error: "tenant_not_found", detail: "Tenant nahi mila \u2014 pairing check karo" }, 404);
      }
      if (existingDevice && existingDevice.enabled === 0) {
        await insertTrace(env.DB, resolvedTenantId, deviceId, "device_reenabled", { via: "auto" });
      }
      await insertTrace(env.DB, resolvedTenantId, deviceId, "pairing_auto", { auto: true });
      const hubKey = await getHubPublicKey(env);
      return json2({
        ok: true,
        paired: true,
        device_id: deviceId,
        tenant_id: resolvedTenantId,
        ...hubKey ? { hub_public_key: hubKey.publicKeyB64, key_id: hubKey.keyId } : {}
      });
    }
    if (path === "/api/pairing/unpair" && method === "POST") {
      const body = await readJson(request);
      const auth = await authorizeDocsRequest(env.DB, {
        internalSecret: env.INTERNAL_SECRET,
        internalHeader: request.headers.get("x-internal-secret"),
        deviceId: request.headers.get("x-device-id") ?? (typeof body.device_id === "string" ? body.device_id : ""),
        nonce: request.headers.get("x-nonce"),
        ts: request.headers.get("x-ts") ? Number(request.headers.get("x-ts")) : null,
        sig: request.headers.get("x-signature"),
        payloadRaw: sortedJson(body)
      });
      if (!auth.ok) return json2({ error: auth.error ?? "unauthorized" }, auth.error === "device_not_paired" ? 403 : 401);
      const deviceId = auth.device_id ?? "";
      const freed = await unpairDevice(env.DB, deviceId);
      await insertTrace(env.DB, auth.tenant_id ?? "", deviceId, "device_unpaired", {
        device_disabled: freed.deviceDisabled,
        licence_unbound: freed.licenceUnbound
      });
      return json2({
        ok: true,
        unpaired: true,
        device_disabled: freed.deviceDisabled,
        licence_unbound: freed.licenceUnbound
      });
    }
    if (path === "/api/sync" && method === "POST") {
      const body = await readJson(request);
      const deviceId = typeof body.device_id === "string" ? body.device_id : "";
      const rl = await checkRateLimit(env, "sync", deviceId || clientIp(request));
      if (!rl.allowed) return rateLimited(rl);
      const syncReq = body;
      if (!deviceId || !syncReq.table || !Array.isArray(syncReq.rows)) {
        return json2({ error: "bad_request" }, 400);
      }
      const rawRowsJson = JSON.stringify(syncReq.rows);
      let embedConfig;
      try {
        embedConfig = loadRouterConfig(env);
      } catch {
        embedConfig = void 0;
      }
      const result = await handleSync(env.DB, syncReq, rawRowsJson, {
        db: env.DB,
        masterKeyB64: env.KEY_ENC_SECRET,
        founderKey: env.FOUNDER_GEMINI_KEY,
        config: embedConfig
      }, env);
      return json2(result, result.ok ? 200 : 403);
    }
    if (path === "/api/cron/tick" && method === "POST") {
      if (!env.CRON_SECRET || !constantTimeEqual(request.headers.get("x-cron-secret") ?? "", env.CRON_SECRET)) {
        return adminUnauthorized("Requires x-cron-secret");
      }
      const result = await runCronTick(env, "http");
      return json2(result);
    }
    if (path === "/api/llm/route" && method === "POST") {
      if (!env.INTERNAL_SECRET || request.headers.get("x-internal-secret") !== env.INTERNAL_SECRET) {
        return adminUnauthorized("Requires x-internal-secret");
      }
      const body = await readJson(request);
      const tenantId = typeof body.tenant_id === "string" ? body.tenant_id : "";
      const rl = await checkRateLimit(env, "llmRoute", tenantId || clientIp(request));
      if (!rl.allowed) return rateLimited(rl);
      let config;
      try {
        config = loadRouterConfig(env);
      } catch {
        return json2({ error: "router_config_error" }, 500);
      }
      const result = await routeLlm(
        {
          db: env.DB,
          masterKeyB64: env.KEY_ENC_SECRET,
          founderKey: env.FOUNDER_GEMINI_KEY,
          founderGroqKey: env.FOUNDER_GROQ_KEY,
          config
        },
        {
          tenant_id: tenantId,
          device_id: typeof body.device_id === "string" ? body.device_id : void 0,
          turn_id: typeof body.turn_id === "string" ? body.turn_id : "",
          kind: typeof body.kind === "string" ? body.kind : "quick_command",
          messages: Array.isArray(body.messages) ? body.messages : [],
          system: typeof body.system === "string" ? body.system : void 0,
          response_schema: body.response_schema && typeof body.response_schema === "object" ? body.response_schema : void 0
        }
      );
      if (result.ok) {
        observe(
          ctx,
          trace(env, "llm_route", {
            tenant_id: tenantId,
            kind: typeof body.kind === "string" ? body.kind : "quick_command",
            turn_id: typeof body.turn_id === "string" ? body.turn_id : ""
          })
        );
        if ((typeof body.kind === "string" ? body.kind : "quick_command") === "doc_extraction" && typeof result.text === "string") {
          let facts;
          try {
            facts = parseDocExtractionFacts(result.text);
          } catch {
            facts = [];
          }
          const turnId = typeof body.turn_id === "string" ? body.turn_id : "";
          for (const fact of facts.slice(0, 20)) {
            const memoryId = `mem-${turnId}-${Date.now()}`;
            try {
              const emb = await embedText(
                { db: env.DB, masterKeyB64: env.KEY_ENC_SECRET, founderKey: env.FOUNDER_GEMINI_KEY, config },
                tenantId,
                fact,
                memoryId
              );
              if (!emb.ok) throw new Error(emb.error);
              const storedId = await storeMemory(env.DB, tenantId, fact, "fact", emb.embedding);
              const mirrored = await mirrorMemoryToQdrant(env, tenantId, storedId, emb.embedding, {
                content: fact,
                kind: "fact"
              });
              if (!mirrored.mirrored && mirrored.error) {
                await insertTrace(env.DB, tenantId, "", "memory_qdrant_mirror_failed", {
                  memory_id: storedId,
                  kind: "fact",
                  reason: mirrored.error
                });
              }
              await insertTrace(env.DB, tenantId, "", "memory_store", { memory_id: memoryId, kind: "fact" });
            } catch (e) {
              await insertTrace(env.DB, tenantId, "", "memory_persist_failed", {
                kind: "doc_extraction",
                reason: e instanceof Error ? e.message : String(e)
              });
            }
          }
        }
        return json2(result);
      }
      const code = result.error_code ?? "upstream_error";
      const status = code === "byok_required" ? 402 : code === "replies_cap" || code === "turn_calls_cap" || code === "plan_docs_not_allowed" ? 429 : code === "tenant_not_found" ? 404 : code === "bad_request" || code === "invalid_key" || code === "live_not_routed" || code === "no_route" ? 400 : 502;
      return json2({ error: code, detail: result.error ?? void 0 }, status);
    }
    if (path === "/api/llm/turn-complete" && method === "POST") {
      if (!env.INTERNAL_SECRET || request.headers.get("x-internal-secret") !== env.INTERNAL_SECRET) {
        return adminUnauthorized("Requires x-internal-secret");
      }
      const body = await readJson(request);
      const tenantId = typeof body.tenant_id === "string" ? body.tenant_id : "";
      const turnId = typeof body.turn_id === "string" ? body.turn_id : "";
      if (!tenantId || !turnId || typeof body.success !== "boolean") {
        return json2({ error: "bad_request" }, 400);
      }
      await completeTurn(env.DB, tenantId, turnId, body.success);
      if (body.success) {
        try {
          await maybeSendCapWarning(env, env.DB, tenantId);
        } catch {
        }
      }
      return json2({ ok: true });
    }
    if (path.startsWith("/api/tenants/") && (path.endsWith("/key") || path.endsWith("/key-status") || path.endsWith("/groq-key") || path.endsWith("/groq-key-status"))) {
      if (!env.LLM_ADMIN_TOKEN || request.headers.get("x-admin-token") !== env.LLM_ADMIN_TOKEN) {
        return adminUnauthorized("Requires x-admin-token (admin token)");
      }
      const parts = path.split("/").filter(Boolean);
      const tenantId = parts[2] ?? "";
      if (!tenantId) return json2({ error: "bad_request" }, 400);
      const tenant = await getTenant(env.DB, tenantId);
      if (!tenant) return json2({ error: "tenant_not_found" }, 404);
      const isGroq = path.endsWith("/groq-key") || path.endsWith("/groq-key-status");
      if (method === "GET" && path.endsWith("/key-status")) {
        return json2({ ok: true, has_key: !!tenant.gemini_key_enc, billing_mode: tenant.billing_mode });
      }
      if (method === "GET" && path.endsWith("/groq-key-status")) {
        return json2({ ok: true, has_groq_key: !!tenant.groq_key_enc });
      }
      if (method === "DELETE" && path.endsWith("/key")) {
        await env.DB.prepare("UPDATE tenants SET gemini_key_enc = NULL WHERE id = ?").bind(tenantId).run();
        await insertKeyAudit(env.DB, { tenantId, keyKind: "gemini", action: "delete" });
        return json2({ ok: true });
      }
      if (method === "DELETE" && path.endsWith("/groq-key")) {
        await env.DB.prepare("UPDATE tenants SET groq_key_enc = NULL WHERE id = ?").bind(tenantId).run();
        await insertKeyAudit(env.DB, { tenantId, keyKind: "groq", action: "delete" });
        return json2({ ok: true });
      }
      if (method === "POST" && (path.endsWith("/key") || path.endsWith("/groq-key"))) {
        const body = await readJson(request);
        const rawKey = isGroq ? body.groq_key : body.gemini_key;
        const key = typeof rawKey === "string" ? rawKey : "";
        const billingMode = typeof body.billing_mode === "string" ? body.billing_mode : tenant.billing_mode;
        if (!key) return json2({ error: "bad_request" }, 400);
        if (!isGroq && billingMode === "founder_pays" && !env.FOUNDER_GEMINI_KEY) {
          return json2({ error: "founder_pays_not_enabled" }, 400);
        }
        if (!env.KEY_ENC_SECRET) return json2({ error: "key_vault_not_configured" }, 500);
        const valid = isGroq ? await validateGroqKey(key) : await validateGeminiKey(key);
        if (!valid) return json2({ error: "invalid_key" }, 400);
        const master = await importMasterKey(env.KEY_ENC_SECRET);
        const enc = await encryptTenantKey(master, key);
        if (isGroq) {
          await env.DB.prepare("UPDATE tenants SET groq_key_enc = ? WHERE id = ?").bind(enc, tenantId).run();
          await insertKeyAudit(env.DB, { tenantId, keyKind: "groq", action: "set" });
          return json2({ ok: true });
        }
        await env.DB.prepare("UPDATE tenants SET gemini_key_enc = ?, billing_mode = ? WHERE id = ?").bind(enc, billingMode, tenantId).run();
        await insertKeyAudit(env.DB, { tenantId, keyKind: "gemini", action: "set" });
        return json2({ ok: true, billing_mode: billingMode });
      }
    }
    if (path === "/api/escalate" && method === "POST") {
      const body = await readJson(request);
      const auth = await authorizeDocsRequest(env.DB, {
        internalSecret: env.INTERNAL_SECRET,
        internalHeader: request.headers.get("x-internal-secret"),
        deviceId: request.headers.get("x-device-id") ?? (typeof body.device_id === "string" ? body.device_id : ""),
        nonce: request.headers.get("x-nonce"),
        ts: request.headers.get("x-ts") ? Number(request.headers.get("x-ts")) : null,
        sig: request.headers.get("x-signature"),
        payloadRaw: sortedJson(body)
      });
      if (!auth.ok) return json2({ error: auth.error ?? "unauthorized" }, auth.error === "device_not_paired" ? 403 : 401);
      const tenantId = auth.tenant_id ?? (typeof body.tenant_id === "string" ? body.tenant_id : "");
      if (!tenantId) return json2({ error: "bad_request" }, 400);
      const rl = await checkRateLimit(env, "mainEscalate", tenantId);
      if (!rl.allowed) return rateLimited(rl);
      const goal = typeof body.goal === "string" ? body.goal.trim() : "";
      const repo = typeof body.repo === "string" ? body.repo.trim() : "";
      if (!goal || !repo) return json2({ error: "bad_request", detail: "goal + repo chahiye" }, 400);
      const created = await createMainJob(env, {
        tenantId,
        deviceId: auth.device_id ?? void 0,
        ask: goal,
        repo
      });
      if (!created.ok) {
        const status = created.error === "tenant_not_found" ? 404 : created.error === "daily_job_cap" ? 429 : 400;
        return json2({ error: created.error, detail: created.detail }, status);
      }
      const ctx2 = ["tried", "error", "need"].map((k) => typeof body[k] === "string" && body[k].trim() ? `${k}: ${String(body[k]).slice(0, 5e3)}` : "").filter(Boolean).join("\n");
      if (ctx2) {
        await appendTranscript(env.DB, created.job, { phase: "escalation", note: ctx2 });
      }
      return json2({ ok: true, job_id: created.job.id, status: created.job.status, mode: created.job.mode });
    }
    if (path.startsWith("/api/main/jobs/") && method === "GET") {
      const jobId = path.split("/").filter(Boolean)[3] ?? "";
      const adminOk = !!env.LLM_ADMIN_TOKEN && request.headers.get("x-admin-token") === env.LLM_ADMIN_TOKEN;
      let tenantId;
      if (!adminOk) {
        const auth = await authorizeDocsRequest(env.DB, {
          internalSecret: env.INTERNAL_SECRET,
          internalHeader: request.headers.get("x-internal-secret"),
          deviceId: request.headers.get("x-device-id") ?? "",
          nonce: request.headers.get("x-nonce"),
          ts: request.headers.get("x-ts") ? Number(request.headers.get("x-ts")) : null,
          sig: request.headers.get("x-signature"),
          payloadRaw: path
        });
        if (!auth.ok) return json2({ error: auth.error ?? "unauthorized" }, auth.error === "device_not_paired" ? 403 : 401);
        tenantId = auth.tenant_id;
      }
      const job = await getMainJob(env.DB, jobId);
      if (!job) return json2({ error: "job_not_found" }, 404);
      if (tenantId && job.tenant_id !== tenantId) return json2({ error: "forbidden" }, 403);
      const entries = parseTranscript(job);
      let plan = null;
      try {
        plan = job.plan ? JSON.parse(job.plan) : null;
      } catch {
        plan = null;
      }
      return json2({
        ok: true,
        job: {
          id: job.id,
          tenant_id: job.tenant_id,
          ask: job.ask,
          repo: job.repo,
          base_branch: job.base_branch,
          branch: job.branch,
          status: job.status,
          mode: job.mode,
          pr_url: job.pr_url,
          pr_number: job.pr_number,
          ci_status: job.ci_status,
          scan_verdict: job.scan_verdict,
          llm_calls: job.llm_calls,
          steps_used: job.steps_used,
          retries_used: job.retries_used,
          error: job.error,
          error_code: job.error_code,
          created_at: job.created_at,
          updated_at: job.updated_at,
          plan,
          transcript: entries.slice(-50)
        }
      });
    }
    if (path.startsWith("/api/jobs/") && path.endsWith("/status") && method === "GET") {
      const parts = path.split("/").filter(Boolean);
      const jobId = parts[2] ?? "";
      if (!jobId || parts.length !== 4) return json2({ error: "bad_request" }, 400);
      const adminOk = !!env.LLM_ADMIN_TOKEN && request.headers.get("x-admin-token") === env.LLM_ADMIN_TOKEN;
      let tenantId;
      if (!adminOk) {
        const queryTenant = url.searchParams.get("tenant_id") ?? "";
        const auth = await authorizeDocsRequest(env.DB, {
          internalSecret: env.INTERNAL_SECRET,
          internalHeader: request.headers.get("x-internal-secret"),
          deviceId: request.headers.get("x-device-id") ?? "",
          nonce: request.headers.get("x-nonce"),
          ts: request.headers.get("x-ts") ? Number(request.headers.get("x-ts")) : null,
          sig: request.headers.get("x-signature"),
          payloadRaw: `job-status:${queryTenant}:${jobId}`
        });
        if (!auth.ok) return json2({ error: auth.error ?? "unauthorized" }, auth.error === "device_not_paired" ? 403 : 401);
        if (auth.tenant_id && queryTenant && auth.tenant_id !== queryTenant) {
          return json2({ error: "forbidden" }, 403);
        }
        tenantId = auth.tenant_id;
      }
      const job = await getMainJob(env.DB, jobId);
      if (!job || tenantId && job.tenant_id !== tenantId) return json2({ error: "job_not_found" }, 404);
      return json2({
        id: job.id,
        status: job.status,
        error: job.error,
        error_code: job.error_code,
        pr_url: job.pr_url,
        pr_number: job.pr_number,
        ci_status: job.ci_status,
        updated_at: job.updated_at
      });
    }
    if (path === "/api/main/run" && method === "POST") {
      const runAuth = await isAdminAuthed(env, request);
      if (!runAuth.ok) {
        return adminNotFound();
      }
      const body = await readJson(request);
      const tenantId = typeof body.tenant_id === "string" ? body.tenant_id : "";
      const ask = typeof body.ask === "string" ? body.ask : "";
      const repo = typeof body.repo === "string" ? body.repo : "";
      if (!tenantId || !ask || !repo) return json2({ error: "bad_request" }, 400);
      const snapshotFiles = Array.isArray(body.snapshot_files) ? body.snapshot_files : void 0;
      const created = await createMainJob(env, {
        tenantId,
        deviceId: typeof body.device_id === "string" ? body.device_id : void 0,
        ask,
        repo,
        baseBranch: typeof body.base_branch === "string" ? body.base_branch : void 0,
        snapshotFiles
      });
      if (!created.ok) {
        const status = created.error === "tenant_not_found" ? 404 : created.error === "daily_job_cap" ? 429 : 400;
        return json2({ error: created.error, detail: created.detail }, status);
      }
      await auditAdminAction(env.DB, runAuth.actor, "job_run", created.job.id, { repo });
      let job = created.job;
      let note = "";
      for (let i = 0; i < MAIN_INLINE_STEPS_PER_RUN; i++) {
        const stepped = await runMainStep(env, job.id);
        if (!stepped.ok) {
          note = stepped.detail ?? stepped.error;
          break;
        }
        job = stepped.job;
        note = stepped.note ?? "";
        if (["pr_open", "pr_open_needs_work", "parked", "partial", "failed", "blocked_token"].includes(job.status)) break;
      }
      return json2({ ok: true, job_id: job.id, status: job.status, mode: job.mode, note });
    }
    if (path === "/api/main/step" && method === "POST") {
      if (!env.INTERNAL_SECRET || request.headers.get("x-internal-secret") !== env.INTERNAL_SECRET) {
        return adminUnauthorized("Requires x-internal-secret");
      }
      const body = await readJson(request);
      const jobId = typeof body.job_id === "string" ? body.job_id : "";
      if (!jobId) return json2({ error: "bad_request" }, 400);
      const stepped = await runMainStep(env, jobId, { resume: body.resume === true });
      if (!stepped.ok) {
        const status = stepped.error === "job_not_found" ? 404 : stepped.error === "github_token_not_configured" ? 503 : 400;
        return json2({ error: stepped.error, detail: stepped.detail, retryable: stepped.retryable ?? false }, status);
      }
      return json2({ ok: true, job_id: stepped.job.id, status: stepped.job.status, mode: stepped.job.mode, note: stepped.note });
    }
    if (path === "/api/github/fetch" && method === "POST") {
      const body = await readJson(request);
      const auth = await authorizeDocsRequest(env.DB, {
        internalSecret: env.INTERNAL_SECRET,
        internalHeader: request.headers.get("x-internal-secret"),
        deviceId: request.headers.get("x-device-id") ?? (typeof body.device_id === "string" ? body.device_id : ""),
        nonce: request.headers.get("x-nonce"),
        ts: request.headers.get("x-ts") ? Number(request.headers.get("x-ts")) : null,
        sig: request.headers.get("x-signature"),
        payloadRaw: sortedJson(body)
      });
      if (!auth.ok) return json2({ error: auth.error ?? "unauthorized" }, auth.error === "device_not_paired" ? 403 : 401);
      const tenantId = auth.tenant_id ?? (typeof body.tenant_id === "string" ? body.tenant_id : "");
      if (!tenantId) return json2({ error: "bad_request" }, 400);
      const rl = await checkRateLimit(env, "githubFetch", tenantId);
      if (!rl.allowed) return rateLimited(rl);
      const owner = typeof body.owner === "string" ? body.owner : "";
      const repo = typeof body.repo === "string" ? body.repo : "";
      const filePath = typeof body.path === "string" ? body.path : "";
      if (!owner || !repo || !filePath) return json2({ error: "bad_request" }, 400);
      const ref = typeof body.ref === "string" ? body.ref : void 0;
      const file = await getFileContent(env, owner, repo, filePath, ref);
      if (!file.ok) {
        const status = file.error === "not_found" ? 404 : file.error === "rate_limited" ? 429 : 502;
        return json2({ error: file.error, detail: file.detail }, status);
      }
      if (!file.data) return json2({ error: "not_found" }, 404);
      return json2({ ok: true, content: file.data.content, sha: file.data.sha, size: file.data.size });
    }
    if (path === "/api/github/pr-request" && method === "POST") {
      const body = await readJson(request);
      const auth = await authorizeDocsRequest(env.DB, {
        internalSecret: env.INTERNAL_SECRET,
        internalHeader: request.headers.get("x-internal-secret"),
        deviceId: request.headers.get("x-device-id") ?? (typeof body.device_id === "string" ? body.device_id : ""),
        nonce: request.headers.get("x-nonce"),
        ts: request.headers.get("x-ts") ? Number(request.headers.get("x-ts")) : null,
        sig: request.headers.get("x-signature"),
        payloadRaw: sortedJson(body)
      });
      if (!auth.ok) return json2({ error: auth.error ?? "unauthorized" }, auth.error === "device_not_paired" ? 403 : 401);
      const tenantId = auth.tenant_id ?? (typeof body.tenant_id === "string" ? body.tenant_id : "");
      if (!tenantId) return json2({ error: "bad_request" }, 400);
      const rl = await checkRateLimit(env, "githubPr", tenantId);
      if (!rl.allowed) return rateLimited(rl);
      const owner = typeof body.owner === "string" ? body.owner : "";
      const repo = typeof body.repo === "string" ? body.repo : "";
      const title = typeof body.title === "string" ? body.title : "";
      const prBody = typeof body.body === "string" ? body.body : "";
      const head = typeof body.head === "string" ? body.head : "";
      const base = typeof body.base === "string" ? body.base : "main";
      if (!owner || !repo || !title || !head) return json2({ error: "bad_request" }, 400);
      if (!isWriteRepo(owner, repo)) {
        return json2({ error: "repo_not_writable", detail: "PRs only for raj3kk/jarvis-agent-app and raj3kk/omnijarvis-server" }, 403);
      }
      if (!isGitHubConfigured(env)) {
        return json2({ error: "github_not_configured", detail: "Admin token set hone tak PR nahi khul sakta \u2014 propose-only." }, 503);
      }
      const pr = await createPullRequest(env, owner, repo, {
        title: title.slice(0, 200),
        body: prBody.slice(0, 2e4),
        head,
        base
      });
      if (!pr.ok) {
        const status = pr.error === "not_found" ? 404 : pr.error === "rate_limited" ? 429 : 502;
        return json2({ error: pr.error }, status);
      }
      return json2({ ok: true, pr_url: pr.data.html_url, pr_number: pr.data.number });
    }
    if (path === "/api/docs/verify" || path.startsWith("/api/docs/verify/")) {
      if (method !== "GET") return json2({ error: "not_found" }, 404);
      const hash = path.split("/").filter(Boolean).pop() ?? "";
      if (!/^[0-9a-f]{64}$/.test(hash)) return json2({ error: "invalid_hash" }, 400);
      const cert = await getCertificateByHash(env.DB, hash);
      if (!cert) return json2({ ok: false, valid: false, error: "not_found" }, 404);
      return json2({ ok: true, valid: true, hash: cert.payload_hash, created_at: cert.created_at });
    }
    if (path === "/api/docs/ingest" && method === "POST") {
      let form;
      try {
        form = await request.formData();
      } catch {
        return json2({ error: "bad_request" }, 400);
      }
      const file = form.get("file");
      if (!file || typeof file.arrayBuffer !== "function") return json2({ error: "file_required" }, 400);
      const fileBytes = new Uint8Array(await file.arrayBuffer());
      if (fileBytes.byteLength > MAX_INGEST_BYTES) {
        return json2({ error: "file_too_large" }, 413);
      }
      const fileHash = await sha256HexBytes(fileBytes.buffer);
      const deviceId = request.headers.get("x-device-id") ?? (typeof form.get("device_id") === "string" ? form.get("device_id") : "");
      const auth = await authorizeDocsRequest(env.DB, {
        internalSecret: env.INTERNAL_SECRET,
        internalHeader: request.headers.get("x-internal-secret"),
        deviceId,
        nonce: request.headers.get("x-nonce"),
        ts: request.headers.get("x-ts") ? Number(request.headers.get("x-ts")) : null,
        sig: request.headers.get("x-signature"),
        payloadRaw: fileHash
      });
      if (!auth.ok) return json2({ error: auth.error ?? "unauthorized" }, auth.error === "device_not_paired" ? 403 : 401);
      const tenantId = auth.tenant_id ?? (typeof form.get("tenant_id") === "string" ? form.get("tenant_id") : "");
      if (!tenantId) return json2({ error: "bad_request" }, 400);
      const allowed = await docsAllowedForTenant(env.DB, tenantId);
      if (!allowed.allowed) {
        return json2({ error: allowed.error ?? "plan_docs_not_allowed" }, allowed.error === "tenant_not_found" ? 404 : 403);
      }
      const rl = await checkRateLimit(env, "docs", tenantId);
      if (!rl.allowed) return rateLimited(rl);
      const isPdf = (file.name ?? "").toLowerCase().endsWith(".pdf") || fileBytes[0] === 37 && fileBytes[1] === 80 && fileBytes[2] === 68 && fileBytes[3] === 70;
      const renderPath = isPdf ? "/doc/extract" : "/doc/ocr";
      const fwd = new FormData();
      fwd.append("file", new File([fileBytes], file.name || "upload", { type: file.type || "application/octet-stream" }));
      const render = await forwardToRender(env, renderPath, { method: "POST", body: fwd });
      if (!render.ok) {
        const status = render.error === "render_not_configured" ? 503 : 502;
        return json2(
          { error: render.error ?? "render_error", ...render.warmingUp ? { hint: "render_warming_up" } : {} },
          status
        );
      }
      const rj = render.json ?? {};
      const consent = (allowed.tenant?.pii_consent ?? 0) === 1;
      const text = typeof rj.text === "string" ? redactPiiText(rj.text, consent) : "";
      const jobId = await createDocJob(env.DB, {
        tenant_id: tenantId,
        device_id: auth.device_id ?? deviceId,
        kind: isPdf ? "extract" : "ocr",
        source_name: file.name || null
      });
      await updateDocJob(env.DB, jobId, {
        status: "ingested",
        result_json: JSON.stringify({ pages: rj.pages ?? null, text, tables: rj.tables ?? void 0 }),
        confidence: typeof rj.confidence === "number" ? rj.confidence : null
      });
      return json2({
        ok: true,
        doc_job_id: jobId,
        kind: isPdf ? "extract" : "ocr",
        pages: rj.pages ?? null,
        text,
        confidence: typeof rj.confidence === "number" ? rj.confidence : null
      });
    }
    if (path === "/api/docs/extract" && method === "POST") {
      const body = await readJson(request);
      const auth = await authorizeDocsRequest(env.DB, {
        internalSecret: env.INTERNAL_SECRET,
        internalHeader: request.headers.get("x-internal-secret"),
        deviceId: request.headers.get("x-device-id") ?? (typeof body.device_id === "string" ? body.device_id : ""),
        nonce: request.headers.get("x-nonce"),
        ts: request.headers.get("x-ts") ? Number(request.headers.get("x-ts")) : null,
        sig: request.headers.get("x-signature"),
        payloadRaw: sortedJson(body)
      });
      if (!auth.ok) return json2({ error: auth.error ?? "unauthorized" }, auth.error === "device_not_paired" ? 403 : 401);
      const tenantId = auth.tenant_id ?? (typeof body.tenant_id === "string" ? body.tenant_id : "");
      if (!tenantId) return json2({ error: "bad_request" }, 400);
      const allowed = await docsAllowedForTenant(env.DB, tenantId);
      if (!allowed.allowed) {
        return json2({ error: allowed.error ?? "plan_docs_not_allowed" }, allowed.error === "tenant_not_found" ? 404 : 403);
      }
      const rl = await checkRateLimit(env, "docs", tenantId);
      if (!rl.allowed) return rateLimited(rl);
      const schema = body.schema && typeof body.schema === "object" ? body.schema : { properties: {} };
      let text = typeof body.text === "string" ? body.text : "";
      const docJobId = typeof body.doc_job_id === "number" ? body.doc_job_id : null;
      if (!text && docJobId !== null) {
        const job = await getDocJob(env.DB, docJobId);
        if (!job) return json2({ error: "doc_job_not_found" }, 404);
        if (job.tenant_id !== tenantId) return json2({ error: "forbidden" }, 403);
        try {
          const prev = JSON.parse(job.result_json ?? "{}");
          text = typeof prev.text === "string" ? prev.text : "";
        } catch {
          text = "";
        }
      }
      if (!text) return json2({ error: "text_required" }, 400);
      const consent = (allowed.tenant?.pii_consent ?? 0) === 1;
      const result = await extractStructured({
        db: env.DB,
        masterKeyB64: env.KEY_ENC_SECRET,
        founderKey: env.FOUNDER_GEMINI_KEY,
        config: loadRouterConfig(env),
        tenant_id: tenantId,
        device_id: auth.device_id,
        turn_id: typeof body.turn_id === "string" && body.turn_id ? body.turn_id : `doc-${Date.now()}`,
        text,
        schema
      });
      if (!result.ok) {
        const code = result.error_code ?? "extraction_failed";
        const status = code === "byok_required" ? 402 : code === "plan_docs_not_allowed" ? 403 : code === "tenant_not_found" ? 404 : 502;
        return json2({ error: code, detail: result.error ?? void 0 }, status);
      }
      const fields = redactFields(result.fields ?? {}, consent);
      if (docJobId !== null) {
        await updateDocJob(env.DB, docJobId, {
          status: "extracted",
          result_json: JSON.stringify({ fields, missing: result.missing ?? [] }),
          confidence: result.confidence ?? null
        });
      }
      return json2({ ok: true, doc_job_id: docJobId, fields, missing: result.missing ?? [], confidence: result.confidence ?? 0 });
    }
    if (path === "/api/docs/confirm" && method === "POST") {
      const body = await readJson(request);
      const auth = await authorizeDocsRequest(env.DB, {
        internalSecret: env.INTERNAL_SECRET,
        internalHeader: request.headers.get("x-internal-secret"),
        deviceId: request.headers.get("x-device-id") ?? (typeof body.device_id === "string" ? body.device_id : ""),
        nonce: request.headers.get("x-nonce"),
        ts: request.headers.get("x-ts") ? Number(request.headers.get("x-ts")) : null,
        sig: request.headers.get("x-signature"),
        payloadRaw: sortedJson(body)
      });
      if (!auth.ok) return json2({ error: auth.error ?? "unauthorized" }, auth.error === "device_not_paired" ? 403 : 401);
      const tenantId = auth.tenant_id ?? (typeof body.tenant_id === "string" ? body.tenant_id : "");
      const docJobId = typeof body.doc_job_id === "number" ? body.doc_job_id : null;
      if (!tenantId || docJobId === null) return json2({ error: "bad_request" }, 400);
      const allowed = await docsAllowedForTenant(env.DB, tenantId);
      if (!allowed.allowed) {
        return json2({ error: allowed.error ?? "plan_docs_not_allowed" }, allowed.error === "tenant_not_found" ? 404 : 403);
      }
      const job = await getDocJob(env.DB, docJobId);
      if (!job) return json2({ error: "doc_job_not_found" }, 404);
      if (job.tenant_id !== tenantId) return json2({ error: "forbidden" }, 403);
      const fields = body.fields && typeof body.fields === "object" ? body.fields : {};
      const corrections = body.corrections && typeof body.corrections === "object" ? body.corrections : {};
      const merged = { ...fields, ...corrections };
      const required = Array.isArray(body.required) ? body.required.filter((x) => typeof x === "string") : Object.keys(merged);
      const missing = required.filter((f) => merged[f] === void 0 || merged[f] === null || merged[f] === "");
      const consent = (allowed.tenant?.pii_consent ?? 0) === 1;
      const redacted = redactFields(merged, consent);
      if (missing.length > 0) {
        return json2({ ok: false, error: "missing_fields", missing, fields: redacted });
      }
      await updateDocJob(env.DB, docJobId, { status: "confirmed", result_json: JSON.stringify({ fields: redacted }) });
      return json2({ ok: true, doc_job_id: docJobId, status: "confirmed", fields: redacted });
    }
    if (path === "/api/docs/certificate" && method === "POST") {
      const body = await readJson(request);
      const auth = await authorizeDocsRequest(env.DB, {
        internalSecret: env.INTERNAL_SECRET,
        internalHeader: request.headers.get("x-internal-secret"),
        deviceId: request.headers.get("x-device-id") ?? (typeof body.device_id === "string" ? body.device_id : ""),
        nonce: request.headers.get("x-nonce"),
        ts: request.headers.get("x-ts") ? Number(request.headers.get("x-ts")) : null,
        sig: request.headers.get("x-signature"),
        payloadRaw: sortedJson(body)
      });
      if (!auth.ok) return json2({ error: auth.error ?? "unauthorized" }, auth.error === "device_not_paired" ? 403 : 401);
      const tenantId = auth.tenant_id ?? (typeof body.tenant_id === "string" ? body.tenant_id : "");
      const docJobId = typeof body.doc_job_id === "number" ? body.doc_job_id : null;
      if (!tenantId || docJobId === null) return json2({ error: "bad_request" }, 400);
      const allowed = await docsAllowedForTenant(env.DB, tenantId);
      if (!allowed.allowed) {
        return json2({ error: allowed.error ?? "plan_docs_not_allowed" }, allowed.error === "tenant_not_found" ? 404 : 403);
      }
      const rl = await checkRateLimit(env, "docs", tenantId);
      if (!rl.allowed) return rateLimited(rl);
      const job = await getDocJob(env.DB, docJobId);
      if (!job) return json2({ error: "doc_job_not_found" }, 404);
      if (job.tenant_id !== tenantId) return json2({ error: "forbidden" }, 403);
      if (job.status !== "confirmed") return json2({ error: "doc_not_confirmed" }, 409);
      const html = typeof body.html === "string" ? body.html : "";
      if (!html) return json2({ error: "html_required" }, 400);
      let payloadObj;
      try {
        const stored = JSON.parse(job.result_json ?? "{}");
        payloadObj = body.payload && typeof body.payload === "object" ? body.payload : stored.fields ?? stored;
      } catch {
        return json2({ error: "bad_payload" }, 400);
      }
      const consent = (allowed.tenant?.pii_consent ?? 0) === 1;
      const redactedPayload = redactFields(payloadObj, consent);
      const canonical = canonicalPayload(redactedPayload);
      const hash = await sha256Hex(canonical);
      const verifyUrl = new URL(request.url).origin + "/api/docs/verify";
      const form = new URLSearchParams();
      form.set("html", html);
      form.set("payload", canonical);
      form.set("verify_url", verifyUrl);
      const render = await forwardToRender(env, "/doc/certificate", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: form.toString()
      });
      if (!render.ok) {
        const status = render.error === "render_not_configured" ? 503 : 502;
        return json2(
          { error: render.error ?? "render_error", ...render.warmingUp ? { hint: "render_warming_up" } : {} },
          status
        );
      }
      const rj = render.json ?? {};
      if (rj.hash && rj.hash !== hash) {
        return json2({ error: "hash_mismatch" }, 502);
      }
      if (typeof rj.pdf_base64 !== "string") {
        return json2({ error: "render_error" }, 502);
      }
      const pdfUrl = `${resolveWorkerBase(env)}/doc/certificate?hash=${hash}`;
      try {
        await insertCertificate(env.DB, { tenant_id: tenantId, doc_job_id: docJobId, payload_hash: hash, pdf_url: pdfUrl });
      } catch (e) {
        if (!String(e?.message ?? e).includes("UNIQUE")) throw e;
      }
      return json2({
        ok: true,
        hash,
        pdf_base64: rj.pdf_base64,
        pages: rj.pages ?? null,
        verify_url: `${verifyUrl}/${hash}`
      });
    }
    if (path === "/api/browser/task" && method === "POST") {
      if (!env.INTERNAL_SECRET || request.headers.get("x-internal-secret") !== env.INTERNAL_SECRET) {
        return adminUnauthorized("Requires x-internal-secret");
      }
      const body = await readJson(request);
      const tenantId = typeof body.tenant_id === "string" ? body.tenant_id : "";
      const deviceId = typeof body.device_id === "string" ? body.device_id : "";
      const taskName = typeof body.task_name === "string" ? body.task_name : "";
      if (!tenantId || !deviceId || !taskName) return json2({ error: "bad_request" }, 400);
      const device = await getDevice(env.DB, deviceId);
      if (!device || device.enabled === 0) return json2({ error: "device_not_paired" }, 403);
      const rl = await checkRateLimit(env, "browser", tenantId);
      if (!rl.allowed) return rateLimited(rl);
      const result = await executeBrowserTask(env.DB, {
        tenant_id: tenantId,
        device_id: deviceId,
        task_name: taskName,
        site: typeof body.site === "string" ? body.site : null,
        url: typeof body.url === "string" ? body.url : null,
        provider: typeof body.provider === "string" ? body.provider : null
      });
      if (!result.ok) return json2({ error: result.error, detail: result.reason }, 503);
      return json2({ ok: true, task_id: result.task_id, provider: result.provider, status: result.status });
    }
    if (path === "/api/browser/assist" && method === "POST") {
      if (!env.INTERNAL_SECRET || request.headers.get("x-internal-secret") !== env.INTERNAL_SECRET) {
        return adminUnauthorized("Requires x-internal-secret");
      }
      const body = await readJson(request);
      const taskId = typeof body.task_id === "string" ? body.task_id : "";
      if (!taskId) return json2({ error: "bad_request" }, 400);
      const task = await getBrowserTask(env.DB, taskId);
      if (!task) return json2({ error: "task_not_found" }, 404);
      const rl = await checkRateLimit(env, "browser", task.tenant_id);
      if (!rl.allowed) return rateLimited(rl);
      const assist = await requestCaptchaAssist(env.DB, taskId);
      if (!assist.ok) {
        if (assist.error === "task_not_found") return json2({ error: "task_not_found" }, 404);
        if (assist.error === "task_closed") return json2({ error: "task_closed", status: assist.status }, 409);
        await insertTrace(
          env.DB,
          task.tenant_id,
          task.device_id,
          "captcha_assist",
          captchaAssistTrace(task.id, task.site, { outcome: "cap_reached", assist_count: assist.assist_count })
        );
        return json2({
          ok: false,
          error: "assist_cap_reached",
          assist_count: assist.assist_count,
          status: "paused"
        });
      }
      const screenshotB64 = typeof body.screenshot_b64 === "string" ? body.screenshot_b64 : null;
      const { event, screenshotDropped } = buildCaptchaAssistEvent(task, screenshotB64);
      const delivered = await dispatchCaptchaAssist(env, task.device_id, event);
      await insertTrace(
        env.DB,
        task.tenant_id,
        task.device_id,
        "captcha_assist",
        captchaAssistTrace(task.id, task.site, { outcome: "requested", assist_count: assist.assist_count })
      );
      return json2({
        ok: true,
        task_id: taskId,
        assist_count: assist.assist_count,
        status: "awaiting_user",
        delivered: delivered.sent,
        queued: !delivered.sent,
        screenshot_dropped: screenshotDropped
      });
    }
    if (path === "/api/browser/resolve" && method === "POST") {
      const body = await readJson(request);
      const auth = await authorizeDocsRequest(env.DB, {
        internalSecret: env.INTERNAL_SECRET,
        internalHeader: request.headers.get("x-internal-secret"),
        deviceId: request.headers.get("x-device-id") ?? (typeof body.device_id === "string" ? body.device_id : ""),
        nonce: request.headers.get("x-nonce"),
        ts: request.headers.get("x-ts") ? Number(request.headers.get("x-ts")) : null,
        sig: request.headers.get("x-signature"),
        payloadRaw: sortedJson(body)
      });
      if (!auth.ok) return json2({ error: auth.error ?? "unauthorized" }, auth.error === "device_not_paired" ? 403 : 401);
      const taskId = typeof body.task_id === "string" ? body.task_id : "";
      const solveId = typeof body.solve_id === "string" ? body.solve_id : "";
      if (!taskId && !solveId || typeof body.solved !== "boolean") return json2({ error: "bad_request" }, 400);
      const solved = body.solved === true;
      const tenantId = auth.tenant_id ?? (typeof body.tenant_id === "string" ? body.tenant_id : "");
      let solveLinked = false;
      if (solveId) {
        solveLinked = (await linkSolveOutcome(env.DB, solveId, solved, tenantId || void 0)).linked;
      }
      if (!taskId) return json2({ ok: true, solve_id: solveId, solve_linked: solveLinked });
      const task = await getBrowserTask(env.DB, taskId);
      if (!task) return json2({ error: "task_not_found" }, 404);
      if (auth.tenant_id && task.tenant_id !== auth.tenant_id) {
        return json2({ error: "forbidden" }, 403);
      }
      const outcome = body.aborted === true ? "aborted" : solved ? "solved" : "timeout";
      const res = await resolveCaptchaAssist(env.DB, taskId, outcome);
      if (!res.ok) return json2({ error: "task_not_found" }, 404);
      await insertTrace(
        env.DB,
        task.tenant_id,
        task.device_id,
        "captcha_assist",
        captchaAssistTrace(task.id, task.site, {
          solved,
          duration_s: typeof body.duration_s === "number" ? body.duration_s : void 0,
          outcome
        })
      );
      return json2({ ok: true, task_id: taskId, status: res.status, solve_id: solveId || void 0, solve_linked: solveLinked });
    }
    if (path === "/api/captcha/solve" && method === "POST") {
      const body = await readJson(request);
      const auth = await authorizeDocsRequest(env.DB, {
        internalSecret: env.INTERNAL_SECRET,
        internalHeader: request.headers.get("x-internal-secret"),
        deviceId: request.headers.get("x-device-id") ?? (typeof body.device_id === "string" ? body.device_id : ""),
        nonce: request.headers.get("x-nonce"),
        ts: request.headers.get("x-ts") ? Number(request.headers.get("x-ts")) : null,
        sig: request.headers.get("x-signature"),
        payloadRaw: sortedJson(body)
      });
      if (!auth.ok) return json2({ error: auth.error ?? "unauthorized" }, auth.error === "device_not_paired" ? 403 : 401);
      const tenantId = auth.tenant_id ?? (typeof body.tenant_id === "string" ? body.tenant_id : "");
      if (!tenantId) return json2({ error: "bad_request" }, 400);
      const rl = await checkRateLimit(env, "captcha_solve", tenantId);
      if (!rl.allowed) return rateLimited(rl);
      let solveBody = body;
      if (typeof body.frame_id === "string" && body.frame_id && typeof body.image_b64 !== "string") {
        const frame = await getFrame(env.DB, tenantId, body.frame_id);
        if (!frame) return json2({ error: "frame_not_found" }, 404);
        solveBody = { ...body, image_b64: frame.image_b64 };
      }
      const validated = validateSolveRequest(solveBody);
      if (!validated.ok) return json2({ error: "bad_request" }, 400);
      let config;
      try {
        config = loadRouterConfig(env);
      } catch {
        return json2({ error: "router_config_error" }, 500);
      }
      const result = await solveCaptcha(
        {
          db: env.DB,
          masterKeyB64: env.KEY_ENC_SECRET,
          founderKey: env.FOUNDER_GEMINI_KEY,
          founderGroqKey: env.FOUNDER_GROQ_KEY,
          config
        },
        {
          tenant_id: tenantId,
          device_id: auth.device_id ?? "",
          task_id: validated.value.task_id,
          site: validated.value.site,
          challenge_type: validated.value.challenge_type,
          image_b64: validated.value.image_b64
        }
      );
      if (!result.ok && result.error === "byok_required") return json2(result, 402);
      return json2(result);
    }
    if (path === "/api/fcm/register" && method === "POST") {
      const body = await readJson(request);
      const auth = await authorizeDocsRequest(env.DB, {
        internalSecret: env.INTERNAL_SECRET,
        internalHeader: request.headers.get("x-internal-secret"),
        deviceId: request.headers.get("x-device-id") ?? (typeof body.device_id === "string" ? body.device_id : ""),
        nonce: request.headers.get("x-nonce"),
        ts: request.headers.get("x-ts") ? Number(request.headers.get("x-ts")) : null,
        sig: request.headers.get("x-signature"),
        payloadRaw: sortedJson(body)
      });
      if (!auth.ok) return json2({ error: auth.error ?? "unauthorized" }, auth.error === "device_not_paired" ? 403 : 401);
      const deviceId = auth.device_id ?? "";
      const token = typeof body.fcm_token === "string" ? body.fcm_token : "";
      if (!deviceId || !token || token.length > 4096) return json2({ error: "bad_request" }, 400);
      const rl = await checkRateLimit(env, "fcm_register", deviceId);
      if (!rl.allowed) return rateLimited(rl);
      const device = await getDevice(env.DB, deviceId);
      if (!device) return json2({ error: "device_not_paired" }, 403);
      await registerFcmToken(env.DB, deviceId, device.tenant_id, token);
      return json2({ ok: true, registered: true });
    }
    if (path === "/api/fcm/send" && method === "POST") {
      if (!env.INTERNAL_SECRET || request.headers.get("x-internal-secret") !== env.INTERNAL_SECRET) {
        return adminUnauthorized("Requires x-internal-secret");
      }
      const body = await readJson(request);
      const deviceId = typeof body.device_id === "string" ? body.device_id : "";
      const title = typeof body.title === "string" ? body.title : "";
      const text = typeof body.body === "string" ? body.body : "";
      const kind = typeof body.kind === "string" ? body.kind : "test";
      if (!deviceId || !title || title.length > 500 || text.length > 500) {
        return json2({ error: "bad_request" }, 400);
      }
      const device = await getDevice(env.DB, deviceId);
      if (!device || device.enabled === 0) return json2({ error: "device_not_paired" }, 403);
      const rl = await checkRateLimit(env, "fcm_send", deviceId);
      if (!rl.allowed) return rateLimited(rl);
      const data = body.data && typeof body.data === "object" && !Array.isArray(body.data) ? body.data : {};
      const dataStrings = {};
      for (const [k, v] of Object.entries(data)) {
        if (typeof v === "string" && k.length <= 64 && v.length <= 500) dataStrings[k] = v;
      }
      const result = await sendFcm(env, env.DB, {
        tenantId: device.tenant_id,
        deviceId,
        title,
        body: text,
        kind,
        data: dataStrings
      });
      return json2(result);
    }
    if (path === "/api/fcm/status" && method === "GET") {
      if (!env.INTERNAL_SECRET || request.headers.get("x-internal-secret") !== env.INTERNAL_SECRET) {
        return adminUnauthorized("Requires x-internal-secret");
      }
      const deviceId = url.searchParams.get("device_id") ?? "";
      if (!deviceId) return json2({ error: "bad_request" }, 400);
      const reg = await getFcmRegistration(env.DB, deviceId);
      return json2({
        ok: true,
        device_id: deviceId,
        registered: reg !== null,
        updated_at: reg?.updated_at ?? null
      });
    }
    if (path === "/api/skills/submit" && method === "POST") {
      const body = await readJson(request);
      const auth = await authorizeDocsRequest(env.DB, {
        internalSecret: env.INTERNAL_SECRET,
        internalHeader: request.headers.get("x-internal-secret"),
        deviceId: request.headers.get("x-device-id") ?? (typeof body.device_id === "string" ? body.device_id : ""),
        nonce: request.headers.get("x-nonce"),
        ts: request.headers.get("x-ts") ? Number(request.headers.get("x-ts")) : null,
        sig: request.headers.get("x-signature"),
        payloadRaw: sortedJson(body)
      });
      if (!auth.ok) return json2({ error: auth.error ?? "unauthorized" }, auth.error === "device_not_paired" ? 403 : 401);
      const tenantId = auth.tenant_id ?? (typeof body.tenant_id === "string" ? body.tenant_id : "");
      if (!tenantId) return json2({ error: "bad_request" }, 400);
      const tenant = await getTenant(env.DB, tenantId);
      if (!tenant) return json2({ error: "tenant_not_found" }, 404);
      const validated = validateSkillManifest(body.manifest);
      if (!validated.ok) return json2({ error: "bad_manifest", detail: validated.error }, 400);
      const manifest = validated.manifest;
      if (selfExtendedTemplateHasUserContent(manifest)) {
        return json2({ error: "contains_user_content" }, 400);
      }
      const candidateRaw = manifest.researchCandidate;
      if (candidateRaw !== void 0) {
        const candidate = validateResearchCandidate(candidateRaw);
        if (!candidate.ok) {
          return json2({ error: "bad_research_candidate", detail: candidate.error }, 400);
        }
      }
      const classification = classifySkillClass(manifest);
      if (typeof manifest.code === "string" && new TextEncoder().encode(manifest.code).byteLength > MAX_SKILL_CODE_BYTES) {
        return json2({ error: "code_too_large" }, 400);
      }
      const rl = await checkRateLimit(env, "skills", tenantId);
      if (!rl.allowed) return rateLimited(rl);
      const activeCount = await countActiveSkillsByTenant(env.DB, tenantId);
      if (activeCount >= planLimits(tenant.plan_tier).skills) {
        return json2(
          {
            error: "skills_submit_cap",
            detail: `Is plan me ${planLimits(tenant.plan_tier).skills} skills tak submit kar sakte ho \u2014 kuch skills approve/reject hone ke baad dobara submit karo.`,
            plan_tier: tenant.plan_tier,
            active: activeCount
          },
          403
        );
      }
      const skillId = newSkillId();
      const nowMs = Date.now();
      await insertSkill(env.DB, {
        id: skillId,
        manifest: JSON.stringify(manifest),
        submitted_by: tenantId,
        created_at: nowMs
      });
      const scan = await scanSkillCode(env, typeof manifest.code === "string" ? manifest.code : null);
      await insertTrace(env.DB, tenantId, auth.device_id ?? "", "skill_submit", {
        skill_id: skillId,
        scan_status: scan.status,
        findings_count: scan.findings.length,
        classification: classification.classification,
        classification_reason: classification.reason
      });
      return json2({ ok: true, skill_id: skillId, status: "quarantined", scan, classification });
    }
    if (path === "/api/skills/review" && method === "POST") {
      const adminAuth = await isAdminAuthed(env, request);
      if (!adminAuth.ok) return adminNotFound();
      const body = await readJson(request);
      const skillId = typeof body.skill_id === "string" ? body.skill_id : "";
      const decision = typeof body.decision === "string" ? body.decision : "";
      const reason = typeof body.reason === "string" ? body.reason : "";
      const reviewer = adminAuth.actor === "admin" ? typeof body.reviewer === "string" && body.reviewer.trim() ? body.reviewer : "admin" : adminAuth.actor;
      if (!skillId || decision !== "approved" && decision !== "rejected") {
        return json2({ error: "bad_request" }, 400);
      }
      if (decision === "rejected" && !reason.trim()) {
        return json2({ error: "reason_required" }, 400);
      }
      const rl = await checkRateLimit(env, "skills", "admin");
      if (!rl.allowed) return rateLimited(rl);
      const skill = await getSkill(env.DB, skillId);
      if (!skill) return json2({ error: "skill_not_found" }, 404);
      if (skill.status !== "quarantined") {
        return json2({ error: "skill_not_quarantined", status: skill.status }, 409);
      }
      let manifest;
      try {
        manifest = JSON.parse(skill.manifest);
      } catch {
        return json2({ error: "bad_manifest" }, 500);
      }
      if (decision === "approved") {
        const scan = await scanSkillCode(
          env,
          typeof manifest.code === "string" ? manifest.code : null
        );
        if (scan.status === "pending") {
          return json2({ error: "scan_unavailable", detail: scan.error ?? void 0 }, 503);
        }
        if (scan.status === "findings") {
          await insertTrace(env.DB, skill.submitted_by ?? "", "", "skill_review_blocked", {
            skill_id: skillId,
            findings_count: scan.findings.length
          });
          return json2({ error: "scan_findings", findings: scan.findings }, 409);
        }
        if (!env.SKILL_SIGN_SECRET) {
          return json2({ error: "skill_sign_not_configured" }, 500);
        }
        let priv;
        try {
          priv = await importPrivateKey(env.SKILL_SIGN_SECRET);
        } catch {
          return json2({ error: "skill_sign_not_configured" }, 500);
        }
        const hash = await manifestHash(manifest);
        const signature = await signSkill(priv, skillId, hash);
        const publicKey = await getSkillPublicKey(env);
        if (!publicKey) return json2({ error: "skill_sign_not_configured" }, 500);
        const nowMs2 = Date.now();
        await insertSkillSignature(env.DB, {
          skill_id: skillId,
          signature,
          public_key: publicKey,
          signed_at: nowMs2
        });
        await setSkillStatus(env.DB, skillId, "approved");
        await insertSkillReview(env.DB, {
          skill_id: skillId,
          reviewer,
          decision: "approved",
          reason,
          created_at: nowMs2
        });
        await insertTrace(env.DB, skill.submitted_by ?? "", "", "skill_review", {
          skill_id: skillId,
          decision: "approved"
        });
        await auditAdminAction(env.DB, reviewer, "skill_review", skillId, { decision: "approved" });
        try {
          const latestDevice = await env.DB.prepare(
            "SELECT device_id FROM devices WHERE tenant_id = ? AND enabled = 1 ORDER BY last_seen DESC LIMIT 1"
          ).bind(skill.submitted_by ?? "").first();
          if (latestDevice) {
            await sendFcm(env, env.DB, {
              tenantId: skill.submitted_by ?? "",
              deviceId: latestDevice.device_id,
              title: "Skill approved",
              body: "Your skill was approved and is ready to use.",
              kind: "skill_approved",
              data: { skill_id: skillId }
            });
          }
        } catch {
        }
        return json2({ ok: true, skill_id: skillId, status: "approved", signature, public_key: publicKey });
      }
      const nowMs = Date.now();
      await setSkillStatus(env.DB, skillId, "rejected");
      await insertSkillReview(env.DB, {
        skill_id: skillId,
        reviewer,
        decision: "rejected",
        reason,
        created_at: nowMs
      });
      await insertTrace(env.DB, skill.submitted_by ?? "", "", "skill_review", {
        skill_id: skillId,
        decision: "rejected"
      });
      await auditAdminAction(env.DB, reviewer, "skill_review", skillId, { decision: "rejected", reason });
      return json2({ ok: true, skill_id: skillId, status: "rejected" });
    }
    if (path === "/api/skills/approve" && method === "POST") {
      const body = await readJson(request);
      const auth = await authorizeDocsRequest(env.DB, {
        internalSecret: env.INTERNAL_SECRET,
        internalHeader: request.headers.get("x-internal-secret"),
        deviceId: request.headers.get("x-device-id") ?? (typeof body.device_id === "string" ? body.device_id : ""),
        nonce: request.headers.get("x-nonce"),
        ts: request.headers.get("x-ts") ? Number(request.headers.get("x-ts")) : null,
        sig: request.headers.get("x-signature"),
        payloadRaw: sortedJson(body)
      });
      if (!auth.ok) return json2({ error: auth.error ?? "unauthorized" }, auth.error === "device_not_paired" ? 403 : 401);
      const skillId = typeof body.skill_id === "string" ? body.skill_id : "";
      if (!skillId) return json2({ error: "bad_request" }, 400);
      const rl = await checkRateLimit(env, "skills", auth.device_id ?? clientIp(request));
      if (!rl.allowed) return rateLimited(rl);
      const skill = await getSkill(env.DB, skillId);
      if (!skill) return json2({ error: "skill_not_found" }, 404);
      const deviceId = auth.device_id ?? "";
      const tenantId = auth.tenant_id ?? skill.submitted_by ?? "";
      const rec = await recordUserApproval(env.DB, { skillId, tenantId, deviceId });
      await insertTrace(env.DB, tenantId, deviceId, "skill_user_approved", { skill_id: skillId, deduped: rec.deduped });
      return json2({
        ok: true,
        skill_id: skillId,
        status: skill.status,
        user_approved: true,
        deduped: rec.deduped,
        note: "Recorded. The skill stays quarantined until a clean scan + admin review approves it."
      });
    }
    if (path === "/api/skills/library" && method === "GET") {
      const tenantId = url.searchParams.get("tenant_id") ?? "";
      const auth = await authorizeDocsRequest(env.DB, {
        internalSecret: env.INTERNAL_SECRET,
        internalHeader: request.headers.get("x-internal-secret"),
        deviceId: request.headers.get("x-device-id") ?? "",
        nonce: request.headers.get("x-nonce"),
        ts: request.headers.get("x-ts") ? Number(request.headers.get("x-ts")) : null,
        sig: request.headers.get("x-signature"),
        payloadRaw: `library:${tenantId}`
      });
      if (!auth.ok) return json2({ error: auth.error ?? "unauthorized" }, auth.error === "device_not_paired" ? 403 : 401);
      const resolvedTenant = auth.tenant_id ?? tenantId;
      if (!resolvedTenant) return json2({ error: "bad_request" }, 400);
      if (auth.tenant_id && tenantId && auth.tenant_id !== tenantId) {
        return json2({ error: "forbidden" }, 403);
      }
      const tenant = await getTenant(env.DB, resolvedTenant);
      if (!tenant) return json2({ error: "tenant_not_found" }, 404);
      const rl = await checkRateLimit(env, "skills", resolvedTenant);
      if (!rl.allowed) return rateLimited(rl);
      const approved = await listApprovedSkills(env.DB);
      const capped = tenant.plan_tier === "free" ? approved.slice(0, 1) : approved;
      const skills = [];
      for (const s of capped) {
        let manifestObj;
        try {
          manifestObj = JSON.parse(s.manifest);
        } catch {
          await insertTrace(env.DB, resolvedTenant, "", "skill_library_skip", { skill_id: s.id });
          continue;
        }
        const sig = await getSkillSignature(env.DB, s.id);
        skills.push({
          id: s.id,
          manifest: manifestObj,
          status: s.status,
          signature: sig?.signature ?? null,
          public_key: sig?.public_key ?? await getSkillPublicKey(env)
        });
      }
      return json2({ ok: true, plan_tier: tenant.plan_tier, skills, count: skills.length });
    }
    if (path === "/api/skills/sync" && method === "GET") {
      const tenantId = url.searchParams.get("tenant_id") ?? "";
      const sinceMs = Number(url.searchParams.get("since") ?? "0") || 0;
      const auth = await authorizeDocsRequest(env.DB, {
        internalSecret: env.INTERNAL_SECRET,
        internalHeader: request.headers.get("x-internal-secret"),
        deviceId: request.headers.get("x-device-id") ?? "",
        nonce: request.headers.get("x-nonce"),
        ts: request.headers.get("x-ts") ? Number(request.headers.get("x-ts")) : null,
        sig: request.headers.get("x-signature"),
        payloadRaw: `sync:${tenantId}:${sinceMs}`
      });
      if (!auth.ok) return json2({ error: auth.error ?? "unauthorized" }, auth.error === "device_not_paired" ? 403 : 401);
      const resolvedTenant = auth.tenant_id ?? tenantId;
      if (!resolvedTenant) return json2({ error: "bad_request" }, 400);
      if (auth.tenant_id && tenantId && auth.tenant_id !== tenantId) {
        return json2({ error: "forbidden" }, 403);
      }
      const tenant = await getTenant(env.DB, resolvedTenant);
      if (!tenant) return json2({ error: "tenant_not_found" }, 404);
      const rl = await checkRateLimit(env, "skills", resolvedTenant);
      if (!rl.allowed) return rateLimited(rl);
      const approved = await listApprovedSkillsSince(env.DB, sinceMs);
      const firstFreeId = tenant.plan_tier === "free" ? (await listApprovedSkills(env.DB))[0]?.id ?? null : null;
      const capped = firstFreeId === null ? approved : approved.filter((s) => s.id === firstFreeId);
      const skills = [];
      for (const s of capped) {
        let manifestObj;
        try {
          manifestObj = JSON.parse(s.manifest);
        } catch {
          await insertTrace(env.DB, resolvedTenant, "", "skill_sync_skip", { skill_id: s.id });
          continue;
        }
        const sig = await getSkillSignature(env.DB, s.id);
        skills.push({
          id: s.id,
          manifest: manifestObj,
          status: s.status,
          signature: sig?.signature ?? null,
          public_key: sig?.public_key ?? await getSkillPublicKey(env),
          created_at: s.created_at
        });
      }
      return json2({ ok: true, plan_tier: tenant.plan_tier, since: sinceMs, skills, count: skills.length });
    }
    if (path === "/api/skills/patterns/sync" && method === "POST") {
      const body = await readJson(request);
      const tenantId = typeof body.tenant_id === "string" ? body.tenant_id : "";
      if (!tenantId) return json2({ error: "bad_request" }, 400);
      const sinceRaw = Number(body.since ?? 0);
      const since = Number.isFinite(sinceRaw) && sinceRaw > 0 ? Math.floor(sinceRaw) : 0;
      const auth = await authorizeDocsRequest(env.DB, {
        internalSecret: env.INTERNAL_SECRET,
        internalHeader: request.headers.get("x-internal-secret"),
        deviceId: request.headers.get("x-device-id") ?? (typeof body.device_id === "string" ? body.device_id : ""),
        nonce: request.headers.get("x-nonce"),
        ts: request.headers.get("x-ts") ? Number(request.headers.get("x-ts")) : null,
        sig: request.headers.get("x-signature"),
        payloadRaw: `patterns-sync:${tenantId}:${since}`
      });
      if (!auth.ok) return json2({ error: auth.error ?? "unauthorized" }, auth.error === "device_not_paired" ? 403 : 401);
      const resolvedTenant = auth.tenant_id ?? tenantId;
      if (auth.tenant_id && tenantId && auth.tenant_id !== tenantId) {
        return json2({ error: "forbidden" }, 403);
      }
      const tenant = await getTenant(env.DB, resolvedTenant);
      if (!tenant) return json2({ error: "tenant_not_found" }, 404);
      const rl = await checkRateLimit(env, "skills", resolvedTenant);
      if (!rl.allowed) return rateLimited(rl);
      if (!Array.isArray(body.patterns)) return json2({ error: "bad_request" }, 400);
      if (body.patterns.length > PATTERN_SYNC_MAX_PATTERNS) {
        return json2({ error: "too_many_patterns" }, 400);
      }
      const res = await syncPhonePatterns(env.DB, {
        tenantId: resolvedTenant,
        deviceId: auth.device_id ?? "",
        patterns: body.patterns
      });
      if (!res.ok) return json2({ error: res.error }, 400);
      return json2({
        ok: true,
        tenant_id: resolvedTenant,
        since,
        server_time: res.result.server_time,
        received: res.result.patterns_received,
        added: res.result.patterns_added,
        updated: res.result.patterns_updated,
        skipped: res.result.patterns_skipped,
        pattern_ids: res.result.pattern_ids
      });
    }
    if (path === "/api/search" && method === "POST") {
      const body = await readJson(request);
      const auth = await authorizeDocsRequest(env.DB, {
        internalSecret: env.INTERNAL_SECRET,
        internalHeader: request.headers.get("x-internal-secret"),
        deviceId: request.headers.get("x-device-id") ?? (typeof body.device_id === "string" ? body.device_id : ""),
        nonce: request.headers.get("x-nonce"),
        ts: request.headers.get("x-ts") ? Number(request.headers.get("x-ts")) : null,
        sig: request.headers.get("x-signature"),
        payloadRaw: sortedJson(body)
      });
      if (!auth.ok) return json2({ error: auth.error ?? "unauthorized" }, auth.error === "device_not_paired" ? 403 : 401);
      const tenantId = auth.tenant_id ?? (typeof body.tenant_id === "string" ? body.tenant_id : "");
      if (!tenantId) return json2({ error: "bad_request" }, 400);
      const query = typeof body.query === "string" ? body.query : "";
      const topic = typeof body.topic === "string" ? body.topic : "general";
      const result = await runSearch(env, { tenantId, query, topic });
      if (!result.ok && result.error === "search_cap_reached") {
        return json2(result, 429);
      }
      if (!result.ok && (result.error === "bad_query" || result.error === "query_not_english")) {
        return json2(result, 400);
      }
      return json2(result);
    }
    if (path === "/api/crash-report" && method === "POST") {
      const body = await readJson(request);
      const auth = await authorizeDocsRequest(env.DB, {
        internalSecret: env.INTERNAL_SECRET,
        internalHeader: request.headers.get("x-internal-secret"),
        deviceId: request.headers.get("x-device-id") ?? (typeof body.device_id === "string" ? body.device_id : ""),
        nonce: request.headers.get("x-nonce"),
        ts: request.headers.get("x-ts") ? Number(request.headers.get("x-ts")) : null,
        sig: request.headers.get("x-signature"),
        payloadRaw: sortedJson(body)
      });
      if (!auth.ok) return json2({ error: auth.error ?? "unauthorized" }, auth.error === "device_not_paired" ? 403 : 401);
      const tenantId = auth.tenant_id ?? (typeof body.tenant_id === "string" ? body.tenant_id : "");
      if (!tenantId) return json2({ error: "bad_request" }, 400);
      const res = await recordCrashReport(env.DB, {
        tenantId,
        kind: typeof body.kind === "string" ? body.kind : "unknown",
        appVersion: typeof body.app_version === "string" ? body.app_version : "",
        detail: typeof body.detail === "string" ? body.detail : "",
        consent: body.consent === true,
        nowMs: Date.now()
      });
      if (!res.ok) return json2({ error: res.error }, 400);
      return json2({ ok: true });
    }
    if (path === "/api/skills/telemetry" && method === "POST") {
      const body = await readJson(request);
      const auth = await authorizeDocsRequest(env.DB, {
        internalSecret: env.INTERNAL_SECRET,
        internalHeader: request.headers.get("x-internal-secret"),
        deviceId: request.headers.get("x-device-id") ?? (typeof body.device_id === "string" ? body.device_id : ""),
        nonce: request.headers.get("x-nonce"),
        ts: request.headers.get("x-ts") ? Number(request.headers.get("x-ts")) : null,
        sig: request.headers.get("x-signature"),
        payloadRaw: sortedJson(body)
      });
      if (!auth.ok) return json2({ error: auth.error ?? "unauthorized" }, auth.error === "device_not_paired" ? 403 : 401);
      const tenantId = auth.tenant_id ?? (typeof body.tenant_id === "string" ? body.tenant_id : "");
      const skillId = typeof body.skill_id === "string" ? body.skill_id : "";
      if (!tenantId || !skillId) return json2({ error: "bad_request" }, 400);
      await recordSkillTelemetry(env.DB, {
        tenantId,
        skillId,
        ok: body.ok === true,
        errorClass: typeof body.error_class === "string" ? body.error_class : "none",
        nowMs: Date.now()
      });
      return json2({ ok: true });
    }
    if (path === "/api/admin/skills/import" && method === "POST") {
      const adminAuth = await isAdminAuthed(env, request);
      if (!adminAuth.ok) return adminNotFound();
      const body = await readJson(request);
      const verdict = validateSkillImport(body);
      if (verdict.status !== "rejected") {
        await env.DB.prepare(
          "INSERT INTO skill_imports (id, source_repo, pinned_sha, content_hash, licence, name, status, reason, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)"
        ).bind(
          `imp-${Date.now()}-${Math.floor(Math.random() * 1e9)}`,
          String(body.source_repo ?? ""),
          String(body.pinned_sha ?? ""),
          String(body.content_hash ?? ""),
          String(body.licence ?? ""),
          String(body.name ?? ""),
          verdict.status,
          verdict.reason,
          Date.now()
        ).run();
      }
      return json2(
        { ok: verdict.ok, status: verdict.status, reason: verdict.reason },
        verdict.status === "rejected" ? 400 : 200
      );
    }
    if (path === "/api/skills/catalog" && method === "GET") {
      const tenantId = url.searchParams.get("tenant_id") ?? "";
      const auth = await authorizeDocsRequest(env.DB, {
        internalSecret: env.INTERNAL_SECRET,
        internalHeader: request.headers.get("x-internal-secret"),
        deviceId: request.headers.get("x-device-id") ?? "",
        nonce: request.headers.get("x-nonce"),
        ts: request.headers.get("x-ts") ? Number(request.headers.get("x-ts")) : null,
        sig: request.headers.get("x-signature"),
        payloadRaw: `catalog:${tenantId}`
      });
      if (!auth.ok) return json2({ error: auth.error ?? "unauthorized" }, auth.error === "device_not_paired" ? 403 : 401);
      const resolvedTenant = auth.tenant_id ?? tenantId;
      if (!resolvedTenant) return json2({ error: "bad_request" }, 400);
      if (auth.tenant_id && tenantId && auth.tenant_id !== tenantId) {
        return json2({ error: "forbidden" }, 403);
      }
      const tenant = await getTenant(env.DB, resolvedTenant);
      if (!tenant) return json2({ error: "tenant_not_found" }, 404);
      const rl = await checkRateLimit(env, "skills", resolvedTenant);
      if (!rl.allowed) return rateLimited(rl);
      const res = await listCatalogSkills(env.DB, { tenantId: resolvedTenant, planTier: tenant.plan_tier });
      return json2({ ok: true, plan_tier: tenant.plan_tier, skills: res.skills, count: res.count });
    }
    if (path === "/api/skills/catalog/install" && method === "POST") {
      const body = await readJson(request);
      const tenantId = typeof body.tenant_id === "string" ? body.tenant_id : "";
      const skillId = typeof body.skill_id === "string" ? body.skill_id : "";
      if (!tenantId || !skillId) return json2({ error: "bad_request" }, 400);
      const auth = await authorizeDocsRequest(env.DB, {
        internalSecret: env.INTERNAL_SECRET,
        internalHeader: request.headers.get("x-internal-secret"),
        deviceId: request.headers.get("x-device-id") ?? "",
        nonce: request.headers.get("x-nonce"),
        ts: request.headers.get("x-ts") ? Number(request.headers.get("x-ts")) : null,
        sig: request.headers.get("x-signature"),
        payloadRaw: `catalog-install:${tenantId}:${skillId}`
      });
      if (!auth.ok) return json2({ error: auth.error ?? "unauthorized" }, auth.error === "device_not_paired" ? 403 : 401);
      const resolvedTenant = auth.tenant_id ?? tenantId;
      if (auth.tenant_id && tenantId && auth.tenant_id !== tenantId) {
        return json2({ error: "forbidden" }, 403);
      }
      const tenant = await getTenant(env.DB, resolvedTenant);
      if (!tenant) return json2({ error: "tenant_not_found" }, 404);
      const rl = await checkRateLimit(env, "skills", resolvedTenant);
      if (!rl.allowed) return rateLimited(rl);
      const res = await installCatalogSkill(env.DB, {
        tenantId: resolvedTenant,
        planTier: tenant.plan_tier,
        skillId,
        deviceId: auth.device_id ?? ""
      });
      if (!res.ok && res.error === "skill_not_found") return json2({ error: "skill_not_found" }, 404);
      if (!res.ok && res.error === "skill_disabled") {
        return json2({ error: "skill_disabled" }, 403);
      }
      if (!res.ok && res.error === "skill_tier_required") {
        return json2({ error: "skill_tier_required", required_tier: res.required_tier, plan_tier: res.plan_tier }, 403);
      }
      if (!res.ok && res.error === "skills_install_cap") {
        return json2({ error: "skills_install_cap", plan_tier: res.plan_tier, installed: res.installed, cap: res.cap }, 403);
      }
      if (!res.ok) return json2({ error: "bad_request" }, 400);
      return json2({ ok: true, skill_id: skillId, deduped: res.deduped, skill: res.skill });
    }
    if (path === "/api/skills/catalog/install-all" && method === "POST") {
      const body = await readJson(request);
      const tenantId = typeof body.tenant_id === "string" ? body.tenant_id : "";
      if (!tenantId) return json2({ error: "bad_request" }, 400);
      const excludeIds = Array.isArray(body.exclude_ids) ? body.exclude_ids.filter((x) => typeof x === "string") : [];
      const auth = await authorizeDocsRequest(env.DB, {
        internalSecret: env.INTERNAL_SECRET,
        internalHeader: request.headers.get("x-internal-secret"),
        deviceId: request.headers.get("x-device-id") ?? "",
        nonce: request.headers.get("x-nonce"),
        ts: request.headers.get("x-ts") ? Number(request.headers.get("x-ts")) : null,
        sig: request.headers.get("x-signature"),
        payloadRaw: `catalog-install-all:${tenantId}`
      });
      if (!auth.ok) return json2({ error: auth.error ?? "unauthorized" }, auth.error === "device_not_paired" ? 403 : 401);
      const resolvedTenant = auth.tenant_id ?? tenantId;
      if (auth.tenant_id && tenantId && auth.tenant_id !== tenantId) {
        return json2({ error: "forbidden" }, 403);
      }
      const tenant = await getTenant(env.DB, resolvedTenant);
      if (!tenant) return json2({ error: "tenant_not_found" }, 404);
      const rl = await checkRateLimit(env, "skills", resolvedTenant);
      if (!rl.allowed) return rateLimited(rl);
      const res = await installAllCatalogSkills(env.DB, {
        tenantId: resolvedTenant,
        planTier: tenant.plan_tier,
        excludeIds,
        deviceId: auth.device_id ?? ""
      });
      return json2({
        ok: true,
        plan_tier: res.plan_tier,
        installed_ids: res.installed_ids,
        newly_installed_ids: res.newly_installed_ids,
        skipped_ids: res.skipped_ids,
        count: res.count
      });
    }
    if (path === "/api/skills/catalog/uninstall" && method === "POST") {
      const body = await readJson(request);
      const tenantId = typeof body.tenant_id === "string" ? body.tenant_id : "";
      const skillId = typeof body.skill_id === "string" ? body.skill_id : "";
      if (!tenantId || !skillId) return json2({ error: "bad_request" }, 400);
      const auth = await authorizeDocsRequest(env.DB, {
        internalSecret: env.INTERNAL_SECRET,
        internalHeader: request.headers.get("x-internal-secret"),
        deviceId: request.headers.get("x-device-id") ?? "",
        nonce: request.headers.get("x-nonce"),
        ts: request.headers.get("x-ts") ? Number(request.headers.get("x-ts")) : null,
        sig: request.headers.get("x-signature"),
        payloadRaw: `catalog-uninstall:${tenantId}:${skillId}`
      });
      if (!auth.ok) return json2({ error: auth.error ?? "unauthorized" }, auth.error === "device_not_paired" ? 403 : 401);
      const resolvedTenant = auth.tenant_id ?? tenantId;
      if (auth.tenant_id && tenantId && auth.tenant_id !== tenantId) {
        return json2({ error: "forbidden" }, 403);
      }
      const tenant = await getTenant(env.DB, resolvedTenant);
      if (!tenant) return json2({ error: "tenant_not_found" }, 404);
      const rl = await checkRateLimit(env, "skills", resolvedTenant);
      if (!rl.allowed) return rateLimited(rl);
      const res = await uninstallCatalogSkill(env.DB, {
        tenantId: resolvedTenant,
        skillId,
        deviceId: auth.device_id ?? ""
      });
      if (!res.ok) return json2({ error: "skill_not_found" }, 404);
      return json2({ ok: true, skill_id: skillId, removed: res.removed, deduped: res.deduped });
    }
    if (path === "/api/traces" && method === "GET") {
      const tenantId = url.searchParams.get("tenant_id") ?? "";
      const kind = url.searchParams.get("kind") ?? "";
      const limit = Math.min(Math.max(Number(url.searchParams.get("limit") ?? "50") || 50, 1), 200);
      const auth = await authorizeDocsRequest(env.DB, {
        internalSecret: env.INTERNAL_SECRET,
        internalHeader: request.headers.get("x-internal-secret"),
        deviceId: request.headers.get("x-device-id") ?? "",
        nonce: request.headers.get("x-nonce"),
        ts: request.headers.get("x-ts") ? Number(request.headers.get("x-ts")) : null,
        sig: request.headers.get("x-signature"),
        payloadRaw: `traces:${tenantId}:${kind}:${limit}`
      });
      if (!auth.ok) return json2({ error: auth.error ?? "unauthorized" }, auth.error === "device_not_paired" ? 403 : 401);
      const resolvedTenant = auth.tenant_id ?? tenantId;
      if (!resolvedTenant) return json2({ error: "bad_request" }, 400);
      if (auth.tenant_id && tenantId && auth.tenant_id !== tenantId) {
        return json2({ error: "forbidden" }, 403);
      }
      const rows = kind ? await env.DB.prepare(
        "SELECT id, tenant_id, device_id, kind, detail, created_at FROM traces WHERE tenant_id = ? AND kind = ? ORDER BY id DESC LIMIT 200"
      ).bind(resolvedTenant, kind).all() : await env.DB.prepare(
        "SELECT id, tenant_id, device_id, kind, detail, created_at FROM traces WHERE tenant_id = ? ORDER BY id DESC LIMIT 200"
      ).bind(resolvedTenant).all();
      const traces = (rows.results ?? []).slice(0, limit).map((r) => {
        let detail = r.detail;
        try {
          detail = JSON.parse(r.detail);
        } catch {
        }
        return { id: r.id, tenant_id: r.tenant_id, device_id: r.device_id, kind: r.kind, detail, created_at: r.created_at };
      });
      return json2({ ok: true, tenant_id: resolvedTenant, kind: kind || void 0, traces, count: traces.length });
    }
    if (path === "/api/cron/status" && method === "GET") {
      if (!env.LLM_ADMIN_TOKEN || request.headers.get("x-admin-token") !== env.LLM_ADMIN_TOKEN) {
        return adminUnauthorized("Requires x-admin-token (admin token)");
      }
      const nowMs = Date.now();
      const hourAgo = nowMs - 36e5;
      const lastTicks = await env.DB.prepare(
        "SELECT detail, created_at FROM traces WHERE tenant_id = ? AND kind = ? ORDER BY id DESC LIMIT 2"
      ).bind("system", "cron_trigger").all();
      const lastTwo = lastTicks.results ?? [];
      const recentTicks = await env.DB.prepare(
        "SELECT created_at FROM traces WHERE tenant_id = ? AND kind = ? AND created_at >= ? ORDER BY id DESC LIMIT 20"
      ).bind("system", "cron_trigger", hourAgo).all();
      const ticksLastHour = (recentTicks.results ?? []).length;
      let lastTickSource = null;
      if (lastTwo[0]) {
        try {
          const d = JSON.parse(lastTwo[0].detail);
          lastTickSource = typeof d.source === "string" ? d.source : null;
        } catch {
          lastTickSource = null;
        }
      }
      const cadenceS = lastTwo.length >= 2 ? Math.round((lastTwo[0].created_at - lastTwo[1].created_at) / 1e3) : null;
      const jobs = await env.DB.prepare("SELECT id, enabled, next_run_at FROM scheduled_jobs").all();
      const allJobs = jobs.results ?? [];
      const enabledJobs = allJobs.filter((j2) => j2.enabled === 1).length;
      const dueJobs = allJobs.filter(
        (j2) => j2.enabled === 1 && j2.next_run_at !== null && j2.next_run_at <= nowMs
      ).length;
      return json2({
        ok: true,
        last_tick_at: lastTwo[0]?.created_at ?? null,
        last_tick_source: lastTickSource,
        cadence_s: cadenceS,
        ticks_last_hour: ticksLastHour,
        enabled_jobs: enabledJobs,
        due_jobs: dueJobs,
        total_jobs: allJobs.length
      });
    }
    if (path === "/api/observability/status" && method === "GET") {
      if (!env.LLM_ADMIN_TOKEN || request.headers.get("x-admin-token") !== env.LLM_ADMIN_TOKEN) {
        return adminUnauthorized("Requires x-admin-token (admin token)");
      }
      const langfuseConfigured = isLangfuseConfigured(env);
      return json2({
        ok: true,
        langfuse: { configured: langfuseConfigured, host: langfuseConfigured ? langfuseHost(env) : null },
        sentry: { configured: isSentryConfigured(env) },
        upstash: upstashStatus(env)
      });
    }
    if (path === "/api/observability/probe" && method === "POST") {
      if (!env.LLM_ADMIN_TOKEN || request.headers.get("x-admin-token") !== env.LLM_ADMIN_TOKEN) {
        return adminUnauthorized("Requires x-admin-token (admin token)");
      }
      const [sentryId, traceId] = await Promise.all([
        captureError(env, new Error("observability probe"), {
          route: "observability_probe",
          source: "g17_probe"
        }),
        trace(env, "observability_probe", { route: "observability_probe", source: "g17_probe" })
      ]);
      return json2({
        ok: true,
        sentry: { configured: isSentryConfigured(env), event_id: sentryId },
        langfuse: { configured: isLangfuseConfigured(env), trace_id: traceId }
      });
    }
    if (path === "/api/memory/store" && method === "POST") {
      const body = await readJson(request);
      const auth = await authorizeDocsRequest(env.DB, {
        internalSecret: env.INTERNAL_SECRET,
        internalHeader: request.headers.get("x-internal-secret"),
        deviceId: request.headers.get("x-device-id") ?? (typeof body.device_id === "string" ? body.device_id : ""),
        nonce: request.headers.get("x-nonce"),
        ts: request.headers.get("x-ts") ? Number(request.headers.get("x-ts")) : null,
        sig: request.headers.get("x-signature"),
        payloadRaw: sortedJson(body)
      });
      if (!auth.ok) return json2({ error: auth.error ?? "unauthorized" }, auth.error === "device_not_paired" ? 403 : 401);
      const tenantId = auth.tenant_id ?? (typeof body.tenant_id === "string" ? body.tenant_id : "");
      if (!tenantId) return json2({ error: "bad_request" }, 400);
      const content = typeof body.content === "string" ? body.content : "";
      if (!content.trim()) return json2({ error: "content_required" }, 400);
      if (content.length > MAX_MEMORY_CONTENT_CHARS) return json2({ error: "content_too_long" }, 400);
      const kind = typeof body.kind === "string" && body.kind.trim() ? body.kind : "fact";
      const tenant = await getTenant(env.DB, tenantId);
      if (!tenant) return json2({ error: "tenant_not_found" }, 404);
      const rl = await checkRateLimit(env, "memory", tenantId);
      if (!rl.allowed) return rateLimited(rl);
      const emb = await embedText(
        {
          db: env.DB,
          masterKeyB64: env.KEY_ENC_SECRET,
          founderKey: env.FOUNDER_GEMINI_KEY,
          config: loadRouterConfig(env)
        },
        tenantId,
        content,
        `mem-${Date.now()}`
      );
      if (!emb.ok) {
        const status = emb.error_code === "byok_required" ? 402 : emb.error_code === "tenant_not_found" ? 404 : 502;
        return json2({ error: emb.error_code, detail: emb.error }, status);
      }
      const memoryId = await storeMemory(env.DB, tenantId, content, kind, emb.embedding);
      await insertTrace(env.DB, tenantId, auth.device_id ?? "", "memory_store", {
        memory_id: memoryId,
        kind
      });
      const mirrored = await mirrorMemoryToQdrant(env, tenantId, memoryId, emb.embedding, { content, kind });
      if (!mirrored.mirrored && mirrored.error) {
        await insertTrace(env.DB, tenantId, auth.device_id ?? "", "memory_qdrant_mirror_failed", {
          memory_id: memoryId,
          kind,
          reason: mirrored.error
        });
      }
      return json2({ ok: true, memory_id: memoryId, kind });
    }
    if (path === "/api/memory/search" && method === "POST") {
      const body = await readJson(request);
      const auth = await authorizeDocsRequest(env.DB, {
        internalSecret: env.INTERNAL_SECRET,
        internalHeader: request.headers.get("x-internal-secret"),
        deviceId: request.headers.get("x-device-id") ?? (typeof body.device_id === "string" ? body.device_id : ""),
        nonce: request.headers.get("x-nonce"),
        ts: request.headers.get("x-ts") ? Number(request.headers.get("x-ts")) : null,
        sig: request.headers.get("x-signature"),
        payloadRaw: sortedJson(body)
      });
      if (!auth.ok) return json2({ error: auth.error ?? "unauthorized" }, auth.error === "device_not_paired" ? 403 : 401);
      const tenantId = auth.tenant_id ?? (typeof body.tenant_id === "string" ? body.tenant_id : "");
      if (!tenantId) return json2({ error: "bad_request" }, 400);
      const query = typeof body.query === "string" ? body.query : "";
      if (!query.trim()) return json2({ error: "query_required" }, 400);
      const topK = typeof body.top_k === "number" && Number.isFinite(body.top_k) ? Math.min(20, Math.max(1, Math.floor(body.top_k))) : 5;
      const tenant = await getTenant(env.DB, tenantId);
      if (!tenant) return json2({ error: "tenant_not_found" }, 404);
      const rl = await checkRateLimit(env, "memory", tenantId);
      if (!rl.allowed) return rateLimited(rl);
      const emb = await embedText(
        {
          db: env.DB,
          masterKeyB64: env.KEY_ENC_SECRET,
          founderKey: env.FOUNDER_GEMINI_KEY,
          config: loadRouterConfig(env)
        },
        tenantId,
        query,
        `mem-${Date.now()}`
      );
      if (!emb.ok) {
        const status = emb.error_code === "byok_required" ? 402 : emb.error_code === "tenant_not_found" ? 404 : 502;
        return json2({ error: emb.error_code, detail: emb.error }, status);
      }
      const { hits: results, source } = await searchMemoriesSemantic(env.DB, tenantId, emb.embedding, topK, {
        qdrantEnv: env
      });
      return json2({ ok: true, results, source });
    }
    if (path === "/api/memory/wipe" && method === "POST") {
      const body = await readJson(request);
      const auth = await authorizeDocsRequest(env.DB, {
        internalSecret: env.INTERNAL_SECRET,
        internalHeader: request.headers.get("x-internal-secret"),
        deviceId: request.headers.get("x-device-id") ?? (typeof body.device_id === "string" ? body.device_id : ""),
        nonce: request.headers.get("x-nonce"),
        ts: request.headers.get("x-ts") ? Number(request.headers.get("x-ts")) : null,
        sig: request.headers.get("x-signature"),
        payloadRaw: sortedJson(body)
      });
      if (!auth.ok) return json2({ error: auth.error ?? "unauthorized" }, auth.error === "device_not_paired" ? 403 : 401);
      const tenantId = auth.tenant_id ?? (typeof body.tenant_id === "string" ? body.tenant_id : "");
      if (!tenantId) return json2({ error: "bad_request" }, 400);
      const tenant = await getTenant(env.DB, tenantId);
      if (!tenant) return json2({ error: "tenant_not_found" }, 404);
      const rl = await checkRateLimit(env, "memory", tenantId);
      if (!rl.allowed) return rateLimited(rl);
      const deleted = await wipeMemories(env.DB, tenantId);
      const q = qdrantStatus(env);
      const qdel = await qdrantDeleteByTenant(env, tenantId);
      if (!qdel.ok && qdel.error && qdel.error !== "qdrant_not_configured") {
        await insertTrace(env.DB, tenantId, auth.device_id ?? "", "memory_qdrant_wipe_failed", {
          reason: qdel.error
        });
      }
      return json2({
        ok: true,
        deleted,
        qdrant: q.configured ? "configured" : "not_configured",
        qdrant_deleted: qdel.ok ? true : qdel.error === "qdrant_not_configured" ? "not_configured" : false
      });
    }
    if (path === "/api/memory/delete" && method === "POST") {
      const body = await readJson(request);
      const auth = await authorizeDocsRequest(env.DB, {
        internalSecret: env.INTERNAL_SECRET,
        internalHeader: request.headers.get("x-internal-secret"),
        deviceId: request.headers.get("x-device-id") ?? (typeof body.device_id === "string" ? body.device_id : ""),
        nonce: request.headers.get("x-nonce"),
        ts: request.headers.get("x-ts") ? Number(request.headers.get("x-ts")) : null,
        sig: request.headers.get("x-signature"),
        payloadRaw: sortedJson(body)
      });
      if (!auth.ok) return json2({ error: auth.error ?? "unauthorized" }, auth.error === "device_not_paired" ? 403 : 401);
      const tenantId = auth.tenant_id ?? (typeof body.tenant_id === "string" ? body.tenant_id : "");
      if (!tenantId) return json2({ error: "bad_request" }, 400);
      const memoryIdRaw = typeof body.memory_id === "number" ? body.memory_id : NaN;
      if (!Number.isFinite(memoryIdRaw) || memoryIdRaw <= 0 || Math.floor(memoryIdRaw) !== memoryIdRaw) {
        return json2({ error: "memory_id_required" }, 400);
      }
      const memoryId = Math.floor(memoryIdRaw);
      const tenant = await getTenant(env.DB, tenantId);
      if (!tenant) return json2({ error: "tenant_not_found" }, 404);
      const rl = await checkRateLimit(env, "memory", tenantId);
      if (!rl.allowed) return rateLimited(rl);
      const res = await deleteMemory(env.DB, tenantId, memoryId);
      if (!res.deleted) return json2({ error: "memory_not_found" }, 404);
      await insertTrace(env.DB, tenantId, auth.device_id ?? "", "memory_delete", {
        memory_id: memoryId
      });
      const q = qdrantStatus(env);
      const qdel = await qdrantDeletePoint(env, memoryId);
      if (!qdel.ok && qdel.error && qdel.error !== "qdrant_not_configured") {
        await insertTrace(env.DB, tenantId, auth.device_id ?? "", "memory_qdrant_delete_failed", {
          memory_id: memoryId,
          reason: qdel.error
        });
      }
      return json2({
        ok: true,
        deleted: true,
        memory_id: memoryId,
        qdrant: q.configured ? "configured" : "not_configured",
        qdrant_deleted: qdel.ok ? true : qdel.error === "qdrant_not_configured" ? "not_configured" : false
      });
    }
    if ((path === "/api/erasure/preview" || path === "/api/erasure/erase") && method === "POST") {
      const body = await readJson(request);
      const auth = await authorizeDocsRequest(env.DB, {
        internalSecret: env.INTERNAL_SECRET,
        internalHeader: request.headers.get("x-internal-secret"),
        deviceId: request.headers.get("x-device-id") ?? (typeof body.device_id === "string" ? body.device_id : ""),
        nonce: request.headers.get("x-nonce"),
        ts: request.headers.get("x-ts") ? Number(request.headers.get("x-ts")) : null,
        sig: request.headers.get("x-signature"),
        payloadRaw: sortedJson(body)
      });
      if (!auth.ok) return json2({ error: auth.error ?? "unauthorized" }, auth.error === "device_not_paired" ? 403 : 401);
      const tenantId = auth.tenant_id ?? (typeof body.tenant_id === "string" ? body.tenant_id : "");
      if (!tenantId) return json2({ error: "bad_request" }, 400);
      if (auth.tenant_id && tenantId !== auth.tenant_id) return json2({ error: "forbidden" }, 403);
      const tenant = await getTenant(env.DB, tenantId);
      if (!tenant) return json2({ error: "tenant_not_found" }, 404);
      const rl = await checkRateLimit(env, "memory", tenantId);
      if (!rl.allowed) return rateLimited(rl);
      if (path === "/api/erasure/preview") {
        const prev = await previewErasure(env.DB, tenantId);
        return json2({
          ok: true,
          counts: prev.counts,
          total: prev.total,
          retained: prev.retained,
          qdrant: qdrantStatus(env).configured ? "configured" : "not_configured"
        });
      }
      if (body.confirm !== "ERASE") return json2({ error: "confirm_required" }, 400);
      const res = await eraseTenantContent(env.DB, tenantId);
      const qdel = await qdrantDeleteByTenant(env, tenantId);
      return json2({
        ok: true,
        counts: res.counts,
        total: res.total,
        retained: res.retained,
        log_id: res.log_id,
        qdrant_deleted: qdel.ok ? true : qdel.error === "qdrant_not_configured" ? "not_configured" : false
      });
    }
    if (path.startsWith("/api/webhook/fire/") && method === "POST") {
      const webhookId = decodeURIComponent(path.slice("/api/webhook/fire/".length));
      const rl = await checkRateLimit(env, "webhook", webhookId);
      if (!rl.allowed) return rateLimited(rl);
      const body = await readJson(request);
      const fired = await fireWebhook(
        env.DB,
        webhookId,
        request.headers.get("x-webhook-secret") ?? "",
        body.command ?? body.message,
        body.source
      );
      if (!fired.ok) return json2({ error: "not_found" }, 404);
      return json2({ ok: true, event_id: fired.event_id, queued: true });
    }
    if ((path === "/api/webhook/register" || path === "/api/webhook/poll" || path === "/api/webhook/ack") && method === "POST") {
      const body = await readJson(request);
      const auth = await authorizeDocsRequest(env.DB, {
        internalSecret: env.INTERNAL_SECRET,
        internalHeader: request.headers.get("x-internal-secret"),
        deviceId: request.headers.get("x-device-id") ?? (typeof body.device_id === "string" ? body.device_id : ""),
        nonce: request.headers.get("x-nonce"),
        ts: request.headers.get("x-ts") ? Number(request.headers.get("x-ts")) : null,
        sig: request.headers.get("x-signature"),
        payloadRaw: sortedJson(body)
      });
      if (!auth.ok) return json2({ error: "not_found" }, 404);
      const tenantId = auth.tenant_id ?? (typeof body.tenant_id === "string" ? body.tenant_id : "");
      if (!tenantId) return json2({ error: "bad_request" }, 400);
      if (auth.tenant_id && tenantId !== auth.tenant_id) return json2({ error: "forbidden" }, 403);
      const tenant = await getTenant(env.DB, tenantId);
      if (!tenant) return json2({ error: "tenant_not_found" }, 404);
      const rl = await checkRateLimit(env, "webhook", tenantId);
      if (!rl.allowed) return rateLimited(rl);
      if (path === "/api/webhook/register") {
        const res = await registerWebhook(env.DB, tenantId, {
          id: typeof body.webhook_id === "string" ? body.webhook_id : "",
          secret_hash: typeof body.secret_hash === "string" ? body.secret_hash : "",
          automation_name: typeof body.automation_name === "string" ? body.automation_name : "",
          enabled: body.enabled !== false
        });
        if (!res.ok) return json2({ error: res.error ?? "bad_request" }, 400);
        return json2({ ok: true, webhook_id: body.webhook_id });
      }
      if (path === "/api/webhook/poll") {
        const events = await listPendingWebhookEvents(env.DB, tenantId);
        return json2({ ok: true, events });
      }
      const ids = Array.isArray(body.event_ids) ? body.event_ids.filter((x) => typeof x === "string") : [];
      const acked = await ackWebhookEvents(env.DB, tenantId, ids);
      return json2({ ok: true, acked });
    }
    if (path.startsWith("/f/") && method === "GET") {
      const linkId = decodeURIComponent(path.slice("/f/".length));
      const rl = await checkRateLimit(env, "filelinks", linkId);
      if (!rl.allowed) return rateLimited(rl);
      const served = await serveFileLink(env.DB, linkId, url.searchParams.get("t") ?? "");
      if (!served.ok) return json2({ error: "not_found" }, 404);
      return new Response(served.content_text ?? "", {
        status: 200,
        headers: {
          "Content-Type": "text/plain; charset=utf-8",
          "Content-Disposition": `attachment; filename="${(served.file_name ?? "file").replace(/[^A-Za-z0-9._-]/g, "_")}"`,
          "Cache-Control": "no-store",
          "X-Content-Type-Options": "nosniff"
        }
      });
    }
    if ((path === "/api/files/link/create" || path === "/api/files/link/revoke" || path === "/api/files/link/list") && method === "POST") {
      const body = await readJson(request);
      const auth = await authorizeDocsRequest(env.DB, {
        internalSecret: env.INTERNAL_SECRET,
        internalHeader: request.headers.get("x-internal-secret"),
        deviceId: request.headers.get("x-device-id") ?? (typeof body.device_id === "string" ? body.device_id : ""),
        nonce: request.headers.get("x-nonce"),
        ts: request.headers.get("x-ts") ? Number(request.headers.get("x-ts")) : null,
        sig: request.headers.get("x-signature"),
        payloadRaw: sortedJson(body)
      });
      if (!auth.ok) return json2({ error: "not_found" }, 404);
      const tenantId = auth.tenant_id ?? (typeof body.tenant_id === "string" ? body.tenant_id : "");
      if (!tenantId) return json2({ error: "bad_request" }, 400);
      if (auth.tenant_id && tenantId !== auth.tenant_id) return json2({ error: "forbidden" }, 403);
      const tenant = await getTenant(env.DB, tenantId);
      if (!tenant) return json2({ error: "tenant_not_found" }, 404);
      const rl = await checkRateLimit(env, "filelinks", tenantId);
      if (!rl.allowed) return rateLimited(rl);
      if (path === "/api/files/link/create") {
        const res = await createFileLink(env.DB, tenantId, {
          file_name: body.file_name,
          content_text: body.content_text,
          expiry_days: body.expiry_days
        });
        if (!res.ok) return json2({ error: res.error ?? "bad_request" }, 400);
        return json2({
          ok: true,
          id: res.id,
          token: res.token,
          expires_at: res.expires_at,
          url: `/f/${res.id}?t=${res.token}`,
          warning: res.warning
        });
      }
      if (path === "/api/files/link/revoke") {
        const res = await revokeFileLink(env.DB, tenantId, typeof body.id === "string" ? body.id : "");
        if (!res.ok) return json2({ error: "not_found" }, 404);
        return json2({ ok: true, revoked: true });
      }
      const links = await listFileLinks(env.DB, tenantId);
      return json2({ ok: true, links });
    }
    if (path === "/api/sandbox/transform" && method === "POST") {
      const body = await readJson(request);
      const auth = await authorizeDocsRequest(env.DB, {
        internalSecret: env.INTERNAL_SECRET,
        internalHeader: request.headers.get("x-internal-secret"),
        deviceId: request.headers.get("x-device-id") ?? (typeof body.device_id === "string" ? body.device_id : ""),
        nonce: request.headers.get("x-nonce"),
        ts: request.headers.get("x-ts") ? Number(request.headers.get("x-ts")) : null,
        sig: request.headers.get("x-signature"),
        payloadRaw: sortedJson(body)
      });
      if (!auth.ok) return json2({ error: "not_found" }, 404);
      const tenantId = auth.tenant_id ?? (typeof body.tenant_id === "string" ? body.tenant_id : "");
      if (!tenantId) return json2({ error: "bad_request" }, 400);
      if (auth.tenant_id && tenantId !== auth.tenant_id) return json2({ error: "forbidden" }, 403);
      const tenant = await getTenant(env.DB, tenantId);
      if (!tenant) return json2({ error: "tenant_not_found" }, 404);
      const rl = await checkRateLimit(env, "sandbox", tenantId);
      if (!rl.allowed) return rateLimited(rl);
      const result = runSandboxTransform(body.input, body.ops, body.approved);
      const inputChars = typeof body.input === "string" ? body.input.length : 0;
      await recordSandboxRun(
        env.DB,
        tenantId,
        inputChars,
        result.ok ? result.output.length : 0,
        result.ok ? result.ops_run : 0,
        result.ok
      ).catch(() => void 0);
      if (!result.ok) return json2({ error: result.error }, 400);
      return json2({ ok: true, output: result.output, ops_run: result.ops_run });
    }
    const framesAuth = async (body) => authorizeDocsRequest(env.DB, {
      internalSecret: env.INTERNAL_SECRET,
      internalHeader: request.headers.get("x-internal-secret"),
      deviceId: request.headers.get("x-device-id") ?? (typeof body.device_id === "string" ? body.device_id : ""),
      nonce: request.headers.get("x-nonce"),
      ts: request.headers.get("x-ts") ? Number(request.headers.get("x-ts")) : null,
      sig: request.headers.get("x-signature"),
      payloadRaw: sortedJson(body)
    });
    const framesGetAuth = async (payloadRaw) => authorizeDocsRequest(env.DB, {
      internalSecret: env.INTERNAL_SECRET,
      internalHeader: request.headers.get("x-internal-secret"),
      deviceId: request.headers.get("x-device-id") ?? "",
      nonce: request.headers.get("x-nonce"),
      ts: request.headers.get("x-ts") ? Number(request.headers.get("x-ts")) : null,
      sig: request.headers.get("x-signature"),
      payloadRaw
    });
    if (path === "/api/frames" && method === "POST") {
      const body = await readJson(request);
      const auth = await framesAuth(body);
      if (!auth.ok) return json2({ error: "not_found" }, 404);
      const tenantId = auth.tenant_id ?? (typeof body.tenant_id === "string" ? body.tenant_id : "");
      if (!tenantId) return json2({ error: "bad_request" }, 400);
      const tenant = await getTenant(env.DB, tenantId);
      if (!tenant) return json2({ error: "tenant_not_found" }, 404);
      const rl = await checkRateLimit(env, "frames", tenantId);
      if (!rl.allowed) return rateLimited(rl);
      const validated = validateFrameUpload(body);
      if (!validated.ok) return json2({ error: validated.error }, 400);
      const stored = await storeFrame(env.DB, {
        tenantId,
        deviceId: auth.device_id ?? "",
        image_b64: validated.value.image_b64,
        content_type: validated.value.content_type,
        task_id: validated.value.task_id,
        job_id: validated.value.job_id,
        url: validated.value.url,
        label: validated.value.label,
        byte_size: validated.value.byte_size
      });
      await insertTrace(env.DB, tenantId, auth.device_id ?? "", "frame_upload", {
        frame_id: stored.id,
        task_id: validated.value.task_id,
        byte_size: stored.byte_size
      });
      return json2({
        ok: true,
        frame_id: stored.id,
        content_type: validated.value.content_type,
        byte_size: stored.byte_size,
        task_id: validated.value.task_id,
        created_at: stored.created_at
      });
    }
    if (path === "/api/frames" && method === "GET") {
      const tenantId = url.searchParams.get("tenant_id") ?? "";
      const taskId = url.searchParams.get("task_id") ?? "";
      const limitRaw = Number(url.searchParams.get("limit") ?? "20");
      const limit = Number.isFinite(limitRaw) ? Math.min(50, Math.max(1, Math.floor(limitRaw))) : 20;
      const auth = await framesGetAuth(`frames-list:${tenantId}:${taskId}:${limit}`);
      if (!auth.ok) return json2({ error: "not_found" }, 404);
      const resolvedTenant = auth.tenant_id ?? tenantId;
      if (!resolvedTenant) return json2({ error: "bad_request" }, 400);
      if (auth.tenant_id && tenantId && auth.tenant_id !== tenantId) {
        return json2({ error: "not_found" }, 404);
      }
      const tenant = await getTenant(env.DB, resolvedTenant);
      if (!tenant) return json2({ error: "tenant_not_found" }, 404);
      const rl = await checkRateLimit(env, "frames", resolvedTenant);
      if (!rl.allowed) return rateLimited(rl);
      const frames = await listFrames(env.DB, resolvedTenant, { taskId: taskId || null, limit });
      return json2({ ok: true, frames, task_id: taskId || null, limit });
    }
    if (path.startsWith("/api/frames/") && method === "GET") {
      const parts = path.split("/").filter(Boolean);
      const frameId = parts[2] ?? "";
      if (!frameId || parts.length !== 3) return json2({ error: "bad_request" }, 400);
      const tenantId = url.searchParams.get("tenant_id") ?? "";
      const auth = await framesGetAuth(`frames-get:${tenantId}:${frameId}`);
      if (!auth.ok) return json2({ error: "not_found" }, 404);
      const resolvedTenant = auth.tenant_id ?? tenantId;
      if (!resolvedTenant) return json2({ error: "bad_request" }, 400);
      if (auth.tenant_id && tenantId && auth.tenant_id !== tenantId) {
        return json2({ error: "not_found" }, 404);
      }
      const tenant = await getTenant(env.DB, resolvedTenant);
      if (!tenant) return json2({ error: "tenant_not_found" }, 404);
      const rl = await checkRateLimit(env, "frames", resolvedTenant);
      if (!rl.allowed) return rateLimited(rl);
      const frame = await getFrame(env.DB, resolvedTenant, frameId);
      if (!frame) return json2({ error: "frame_not_found" }, 404);
      return json2({ ok: true, frame: frameMeta(frame), image_b64: frame.image_b64 });
    }
    if (path.startsWith("/api/frames/") && method === "DELETE") {
      const parts = path.split("/").filter(Boolean);
      const frameId = parts[2] ?? "";
      if (!frameId || parts.length !== 3) return json2({ error: "bad_request" }, 400);
      const tenantId = url.searchParams.get("tenant_id") ?? "";
      const auth = await framesGetAuth(`frames-delete:${tenantId}:${frameId}`);
      if (!auth.ok) return json2({ error: "not_found" }, 404);
      const resolvedTenant = auth.tenant_id ?? tenantId;
      if (!resolvedTenant) return json2({ error: "bad_request" }, 400);
      if (auth.tenant_id && tenantId && auth.tenant_id !== tenantId) {
        return json2({ error: "not_found" }, 404);
      }
      const tenant = await getTenant(env.DB, resolvedTenant);
      if (!tenant) return json2({ error: "tenant_not_found" }, 404);
      const rl = await checkRateLimit(env, "frames", resolvedTenant);
      if (!rl.allowed) return rateLimited(rl);
      const res = await deleteFrame(env.DB, resolvedTenant, frameId);
      if (!res.deleted) return json2({ error: "frame_not_found" }, 404);
      await insertTrace(env.DB, resolvedTenant, auth.device_id ?? "", "frame_delete", { frame_id: frameId });
      return json2({ ok: true, deleted: true, frame_id: frameId });
    }
    if (path === "/api/memory/backfill" && method === "POST") {
      const body = await readJson(request);
      const auth = await authorizeDocsRequest(env.DB, {
        internalSecret: env.INTERNAL_SECRET,
        internalHeader: request.headers.get("x-internal-secret"),
        deviceId: request.headers.get("x-device-id") ?? (typeof body.device_id === "string" ? body.device_id : ""),
        nonce: request.headers.get("x-nonce"),
        ts: request.headers.get("x-ts") ? Number(request.headers.get("x-ts")) : null,
        sig: request.headers.get("x-signature"),
        payloadRaw: sortedJson(body)
      });
      if (!auth.ok) return json2({ error: auth.error ?? "unauthorized" }, auth.error === "device_not_paired" ? 403 : 401);
      const tenantId = auth.tenant_id ?? (typeof body.tenant_id === "string" ? body.tenant_id : "");
      if (!tenantId) return json2({ error: "bad_request" }, 400);
      const tenant = await getTenant(env.DB, tenantId);
      if (!tenant) return json2({ error: "tenant_not_found" }, 404);
      const rl = await checkRateLimit(env, "memory", tenantId);
      if (!rl.allowed) return rateLimited(rl);
      if (!qdrantStatus(env).configured) return json2({ error: "qdrant_not_configured" }, 503);
      const cursorRaw = typeof body.cursor === "number" ? body.cursor : 0;
      const cursor = Number.isFinite(cursorRaw) && cursorRaw > 0 ? Math.floor(cursorRaw) : 0;
      const limitRaw = typeof body.limit === "number" ? body.limit : 50;
      const limit = Number.isFinite(limitRaw) ? Math.min(50, Math.max(1, Math.floor(limitRaw))) : 50;
      const rows = await listMemoriesForBackfill(env.DB, tenantId, cursor, limit);
      let upserted = 0;
      let failed = 0;
      let nextCursor = cursor;
      for (const row of rows) {
        const m = await mirrorMemoryToQdrant(env, tenantId, row.id, row.embedding, {
          content: row.content,
          kind: row.kind,
          created_at: row.created_at
        });
        if (m.mirrored) upserted++;
        else failed++;
        nextCursor = row.id;
      }
      return json2({ ok: true, upserted, failed, next_cursor: rows.length === limit ? nextCursor : 0 });
    }
    if (path === "/api/memory/list" && method === "GET") {
      const tenantId = url.searchParams.get("tenant_id") ?? "";
      const sinceRaw = Number(url.searchParams.get("since") ?? "0");
      const since = Number.isFinite(sinceRaw) && sinceRaw > 0 ? Math.floor(sinceRaw) : 0;
      const limitRaw = Number(url.searchParams.get("limit") ?? "50");
      const limit = Number.isFinite(limitRaw) ? Math.min(200, Math.max(1, Math.floor(limitRaw))) : 50;
      const auth = await authorizeDocsRequest(env.DB, {
        internalSecret: env.INTERNAL_SECRET,
        internalHeader: request.headers.get("x-internal-secret"),
        deviceId: request.headers.get("x-device-id") ?? "",
        nonce: request.headers.get("x-nonce"),
        ts: request.headers.get("x-ts") ? Number(request.headers.get("x-ts")) : null,
        sig: request.headers.get("x-signature"),
        payloadRaw: `memory-list:${tenantId}:${since}:${limit}`
      });
      if (!auth.ok) return json2({ error: auth.error ?? "unauthorized" }, auth.error === "device_not_paired" ? 403 : 401);
      const resolvedTenant = auth.tenant_id ?? tenantId;
      if (!resolvedTenant) return json2({ error: "bad_request" }, 400);
      if (auth.tenant_id && tenantId && auth.tenant_id !== tenantId) {
        return json2({ error: "forbidden" }, 403);
      }
      const tenant = await getTenant(env.DB, resolvedTenant);
      if (!tenant) return json2({ error: "tenant_not_found" }, 404);
      const rl = await checkRateLimit(env, "memory", resolvedTenant);
      if (!rl.allowed) return rateLimited(rl);
      const memRes = await env.DB.prepare(
        "SELECT id, content, kind, created_at FROM memories WHERE tenant_id = ? AND created_at > ? ORDER BY created_at DESC LIMIT ?"
      ).bind(resolvedTenant, since, limit).all();
      const patterns = await loadApprovedPatterns(env.DB, 20);
      return json2({
        ok: true,
        memories: (memRes.results ?? []).map((r) => ({ id: r.id, content: r.content, kind: r.kind, created_at: r.created_at })),
        patterns: patterns.map((p) => ({ id: p.id, template: p.template, source: p.source, use_count: p.use_count })),
        since
      });
    }
    const billingAuth = async (body) => authorizeDocsRequest(env.DB, {
      internalSecret: env.INTERNAL_SECRET,
      internalHeader: request.headers.get("x-internal-secret"),
      deviceId: request.headers.get("x-device-id") ?? (typeof body.device_id === "string" ? body.device_id : ""),
      nonce: request.headers.get("x-nonce"),
      ts: request.headers.get("x-ts") ? Number(request.headers.get("x-ts")) : null,
      sig: request.headers.get("x-signature"),
      payloadRaw: sortedJson(body)
    });
    const isBillingAdmin = () => !!env.LLM_ADMIN_TOKEN && request.headers.get("x-admin-token") === env.LLM_ADMIN_TOKEN;
    if (path === "/api/billing/subscribe" && method === "POST") {
      const body = await readJson(request);
      const auth = await billingAuth(body);
      if (!auth.ok) return json2({ error: auth.error ?? "unauthorized" }, auth.error === "device_not_paired" ? 403 : 401);
      const tenantId = auth.tenant_id ?? (typeof body.tenant_id === "string" ? body.tenant_id : "");
      if (!tenantId) return json2({ error: "bad_request" }, 400);
      const tenant = await getTenant(env.DB, tenantId);
      if (!tenant) return json2({ error: "tenant_not_found" }, 404);
      const rl = await checkRateLimit(env, "billing", tenantId);
      if (!rl.allowed) return rateLimited(rl);
      if (tenant.email_verified !== 1) return json2({ error: "email_not_verified" }, 403);
      const planTier = typeof body.plan_tier === "string" ? body.plan_tier : "";
      const period = typeof body.billing_period === "string" ? body.billing_period : "";
      if (planTier !== "pro" && planTier !== "business" || period !== "monthly" && period !== "annual") {
        return json2({ error: "bad_request" }, 400);
      }
      const open = await getOpenSubscription(env.DB, tenantId);
      if (open) return json2({ error: "subscription_exists", subscription_id: open.id, status: open.status }, 409);
      const vpa = await getAdminSetting(env.DB, "upi_vpa");
      if (!vpa) return json2({ error: "upi_vpa_not_configured" }, 503);
      const amount = subscriptionAmountPaise(planTier, period);
      const sub = await createSubscription(env.DB, {
        tenant_id: tenantId,
        plan_tier: planTier,
        billing_period: period,
        amount_paise: amount
      });
      return json2({
        ok: true,
        subscription_id: sub.id,
        plan_tier: planTier,
        billing_period: period,
        amount_paise: amount,
        upi_link: upiLink(vpa, amount, planTier, period),
        status: "pending_payment",
        utr_expires_at: new Date(Date.parse(sub.created_at) + 24 * 60 * 60 * 1e3).toISOString()
      });
    }
    if (path === "/api/billing/utr" && method === "POST") {
      const body = await readJson(request);
      const auth = await billingAuth(body);
      if (!auth.ok) return json2({ error: auth.error ?? "unauthorized" }, auth.error === "device_not_paired" ? 403 : 401);
      const subscriptionId = typeof body.subscription_id === "string" ? body.subscription_id : "";
      const utr = typeof body.utr === "string" ? body.utr : "";
      if (!subscriptionId || !utr) return json2({ error: "bad_request" }, 400);
      const sub = await getSubscription(env.DB, subscriptionId);
      if (!sub) return json2({ error: "subscription_not_found" }, 404);
      if (typeof body.amount_paise === "number" && body.amount_paise !== sub.amount_paise) {
        return json2({ error: "amount_mismatch" }, 400);
      }
      const tenantId = auth.tenant_id ?? sub.tenant_id;
      if (auth.tenant_id && auth.tenant_id !== sub.tenant_id) return json2({ error: "forbidden" }, 403);
      const rl = await checkRateLimit(env, "billing", tenantId);
      if (!rl.allowed) return rateLimited(rl);
      const res = await submitUtr(env.DB, {
        subscription: sub,
        utr,
        note: typeof body.note === "string" ? body.note : null,
        payment_date: typeof body.payment_date === "string" ? body.payment_date : null
      });
      if (!res.ok) {
        const status = res.error === "invalid_utr" ? 400 : 409;
        return json2({ error: res.error }, status);
      }
      return json2({ ok: true, payment_id: res.payment_id, status: "utr_submitted" });
    }
    if (path === "/api/billing/admin/approve" && method === "POST") {
      const adminAuth = await isAdminAuthed(env, request);
      if (!adminAuth.ok) return adminNotFound();
      const body = await readJson(request);
      const paymentId = typeof body.payment_id === "string" ? body.payment_id : "";
      const admin = adminAuth.actor === "admin" ? typeof body.admin === "string" && body.admin.trim() ? body.admin : "admin" : adminAuth.actor;
      if (!paymentId) return json2({ error: "bad_request" }, 400);
      const payment = await getPayment(env.DB, paymentId);
      if (!payment) return json2({ error: "payment_not_found" }, 404);
      const sub = await getSubscription(env.DB, payment.subscription_id);
      if (!sub) return json2({ error: "subscription_not_found" }, 404);
      const rl = await checkRateLimit(env, "billingAdmin", "admin");
      if (!rl.allowed) return rateLimited(rl);
      const res = await approvePayment(env.DB, { payment, subscription: sub, admin });
      if (!res.ok) return json2({ error: res.error }, 409);
      if (res.already) {
        await insertTrace(env.DB, sub.tenant_id, "", "billing_approve_noop", { payment_id: paymentId });
        return json2({ ok: true, already: true, subscription_id: sub.id, status: "active", expires_at: res.expires_at });
      }
      await auditAdminAction(env.DB, admin, "billing_approve", paymentId, {
        subscription_id: sub.id,
        plan_tier: sub.plan_tier
      });
      return json2({ ok: true, subscription_id: sub.id, status: "active", plan_tier: sub.plan_tier, expires_at: res.expires_at });
    }
    if (path === "/api/billing/admin/reject" && method === "POST") {
      const adminAuth = await isAdminAuthed(env, request);
      if (!adminAuth.ok) return adminNotFound();
      const body = await readJson(request);
      const paymentId = typeof body.payment_id === "string" ? body.payment_id : "";
      const reason = typeof body.reason === "string" ? body.reason : "";
      const admin = adminAuth.actor === "admin" ? typeof body.admin === "string" && body.admin.trim() ? body.admin : "admin" : adminAuth.actor;
      if (!paymentId || !reason.trim()) return json2({ error: !paymentId ? "bad_request" : "reason_required" }, 400);
      const payment = await getPayment(env.DB, paymentId);
      if (!payment) return json2({ error: "payment_not_found" }, 404);
      const sub = await getSubscription(env.DB, payment.subscription_id);
      if (!sub) return json2({ error: "subscription_not_found" }, 404);
      const res = await rejectPayment(env.DB, { payment, subscription: sub, admin, reason });
      if (!res.ok) return json2({ error: res.error }, 409);
      await auditAdminAction(env.DB, admin, "billing_reject", paymentId, {
        subscription_id: sub.id,
        reason
      });
      return json2({ ok: true, subscription_id: sub.id, status: "rejected" });
    }
    if (path === "/api/billing/status" && method === "GET") {
      const tenantId = url.searchParams.get("tenant_id") ?? "";
      const auth = await authorizeDocsRequest(env.DB, {
        internalSecret: env.INTERNAL_SECRET,
        internalHeader: request.headers.get("x-internal-secret"),
        deviceId: request.headers.get("x-device-id") ?? "",
        nonce: request.headers.get("x-nonce"),
        ts: request.headers.get("x-ts") ? Number(request.headers.get("x-ts")) : null,
        sig: request.headers.get("x-signature"),
        payloadRaw: `billing-status:${tenantId}`
      });
      if (!auth.ok) return json2({ error: auth.error ?? "unauthorized" }, auth.error === "device_not_paired" ? 403 : 401);
      const resolvedTenant = auth.tenant_id ?? tenantId;
      if (!resolvedTenant) return json2({ error: "bad_request" }, 400);
      if (auth.tenant_id && tenantId && auth.tenant_id !== tenantId) return json2({ error: "forbidden" }, 403);
      const tenant = await getTenant(env.DB, resolvedTenant);
      if (!tenant) return json2({ error: "tenant_not_found" }, 404);
      const period = currentPeriod(Date.now());
      const usage = await getMonthUsage(env.DB, resolvedTenant, period);
      const limits = planLimits(tenant.plan_tier);
      const warnings = capWarnings(
        {
          replies: usage.replies,
          e2b_runs: usage.e2b_runs,
          cron_jobs: await countEnabledJobs(env.DB, resolvedTenant),
          devices: await countEnabledDevices(env.DB, resolvedTenant)
        },
        tenant.plan_tier
      );
      const active = await getActiveSubscription(env.DB, resolvedTenant);
      const latest = active ?? await getLatestSubscription(env.DB, resolvedTenant);
      const renewalDue = !!active?.expires_at && Date.parse(active.expires_at) - Date.now() <= 7 * 24 * 60 * 60 * 1e3 && Date.parse(active.expires_at) > Date.now();
      return json2({
        ok: true,
        plan_tier: tenant.plan_tier,
        subscription: latest ? {
          id: latest.id,
          plan_tier: latest.plan_tier,
          billing_period: latest.billing_period,
          status: latest.status,
          amount_paise: latest.amount_paise,
          starts_at: latest.starts_at,
          expires_at: latest.expires_at
        } : null,
        usage: {
          replies: usage.replies,
          e2b_runs: usage.e2b_runs,
          llm_calls: usage.llm_calls,
          cost_usd_micro: usage.cost_usd_micro,
          period
        },
        limits,
        warnings,
        renewal_reminder_due: renewalDue,
        pending_downgrade_tier: tenant.pending_downgrade_tier ?? null
      });
    }
    if (path === "/api/billing/renew" && method === "POST") {
      const body = await readJson(request);
      const auth = await billingAuth(body);
      if (!auth.ok) return json2({ error: auth.error ?? "unauthorized" }, auth.error === "device_not_paired" ? 403 : 401);
      const tenantId = auth.tenant_id ?? (typeof body.tenant_id === "string" ? body.tenant_id : "");
      if (!tenantId) return json2({ error: "bad_request" }, 400);
      const tenant = await getTenant(env.DB, tenantId);
      if (!tenant) return json2({ error: "tenant_not_found" }, 404);
      const latest = await getLatestSubscription(env.DB, tenantId);
      if (!latest || latest.plan_tier === "free") return json2({ error: "nothing_to_renew" }, 400);
      const active = await getActiveSubscription(env.DB, tenantId);
      if (active?.expires_at && Date.parse(active.expires_at) - Date.now() > 7 * 24 * 60 * 60 * 1e3) {
        return json2({ error: "subscription_active" }, 409);
      }
      const open = await getOpenSubscription(env.DB, tenantId);
      if (open) return json2({ error: "subscription_exists", subscription_id: open.id }, 409);
      const vpa = await getAdminSetting(env.DB, "upi_vpa");
      if (!vpa) return json2({ error: "upi_vpa_not_configured" }, 503);
      const amount = subscriptionAmountPaise(latest.plan_tier, latest.billing_period);
      const sub = await createSubscription(env.DB, {
        tenant_id: tenantId,
        plan_tier: latest.plan_tier,
        billing_period: latest.billing_period,
        amount_paise: amount
      });
      await env.DB.prepare("UPDATE tenants SET pending_downgrade_tier = NULL WHERE id = ?").bind(tenantId).run();
      return json2({
        ok: true,
        subscription_id: sub.id,
        plan_tier: latest.plan_tier,
        billing_period: latest.billing_period,
        amount_paise: amount,
        upi_link: upiLink(vpa, amount, latest.plan_tier, latest.billing_period),
        status: "pending_payment"
      });
    }
    if (path === "/api/billing/upgrade" && method === "POST") {
      const body = await readJson(request);
      const auth = await billingAuth(body);
      if (!auth.ok) return json2({ error: auth.error ?? "unauthorized" }, auth.error === "device_not_paired" ? 403 : 401);
      const tenantId = auth.tenant_id ?? (typeof body.tenant_id === "string" ? body.tenant_id : "");
      const toTier = typeof body.to_tier === "string" ? body.to_tier : "";
      if (!tenantId || toTier !== "business") return json2({ error: "bad_request" }, 400);
      const tenant = await getTenant(env.DB, tenantId);
      if (!tenant) return json2({ error: "tenant_not_found" }, 404);
      const active = await getActiveSubscription(env.DB, tenantId);
      if (!active || active.plan_tier !== "pro" || !active.starts_at || !active.expires_at) {
        return json2({ error: "subscription_not_active" }, 409);
      }
      const open = await getOpenSubscription(env.DB, tenantId);
      if (open) return json2({ error: "subscription_exists", subscription_id: open.id }, 409);
      const vpa = await getAdminSetting(env.DB, "upi_vpa");
      if (!vpa) return json2({ error: "upi_vpa_not_configured" }, 503);
      const newPrice = subscriptionAmountPaise("business", active.billing_period);
      const { remaining_paise, charge_paise } = proratedUpgradeCharge(
        active.amount_paise,
        active.starts_at,
        active.expires_at,
        newPrice
      );
      const sub = await createSubscription(env.DB, {
        tenant_id: tenantId,
        plan_tier: "business",
        billing_period: active.billing_period,
        amount_paise: charge_paise
      });
      await insertTrace(env.DB, tenantId, "", "billing_upgrade", {
        from_tier: "pro",
        to_tier: "business",
        remaining_paise,
        charge_paise,
        subscription_id: sub.id
      });
      return json2({
        ok: true,
        subscription_id: sub.id,
        plan_tier: "business",
        billing_period: active.billing_period,
        amount_paise: charge_paise,
        prorated_amount_paise: charge_paise,
        remaining_paise,
        upi_link: upiLink(vpa, charge_paise, "business", active.billing_period),
        status: "pending_payment"
      });
    }
    if (path === "/api/billing/downgrade" && method === "POST") {
      const body = await readJson(request);
      const auth = await billingAuth(body);
      if (!auth.ok) return json2({ error: auth.error ?? "unauthorized" }, auth.error === "device_not_paired" ? 403 : 401);
      const tenantId = auth.tenant_id ?? (typeof body.tenant_id === "string" ? body.tenant_id : "");
      const toTier = typeof body.to_tier === "string" ? body.to_tier : "";
      if (!tenantId || toTier !== "pro" && toTier !== "free") return json2({ error: "bad_request" }, 400);
      const tenant = await getTenant(env.DB, tenantId);
      if (!tenant) return json2({ error: "tenant_not_found" }, 404);
      const rank = { free: 0, pro: 1, business: 2 };
      if ((rank[toTier] ?? 0) >= (rank[tenant.plan_tier] ?? 0)) {
        return json2({ error: "not_a_downgrade" }, 400);
      }
      await d1Batch(env.DB, [
        env.DB.prepare("UPDATE tenants SET pending_downgrade_tier = ? WHERE id = ?").bind(toTier, tenantId),
        ledgerEventStmt(env.DB, tenantId, "downgraded", { from_tier: tenant.plan_tier, to_tier: toTier, effective: "next_cycle" }, "customer")
      ]);
      return json2({ ok: true, pending_downgrade_tier: toTier, effective: "next_cycle" });
    }
    if (path === "/api/billing/refund" && method === "POST") {
      if (!isBillingAdmin()) return adminUnauthorized("Requires x-admin-token (admin token)");
      const body = await readJson(request);
      const paymentId = typeof body.payment_id === "string" ? body.payment_id : "";
      const refundUtr = typeof body.refund_utr === "string" ? body.refund_utr : "";
      const reason = typeof body.reason === "string" ? body.reason : "";
      const admin = typeof body.admin === "string" && body.admin.trim() ? body.admin : "admin";
      if (!paymentId || !refundUtr || !reason.trim()) return json2({ error: "bad_request" }, 400);
      if (!isValidUtr(refundUtr)) return json2({ error: "invalid_utr" }, 400);
      const payment = await getPayment(env.DB, paymentId);
      if (!payment) return json2({ error: "payment_not_found" }, 404);
      const sub = await getSubscription(env.DB, payment.subscription_id);
      if (!sub) return json2({ error: "subscription_not_found" }, 404);
      const amount = typeof body.amount_paise === "number" ? body.amount_paise : payment.amount_paise;
      const res = await recordRefund(env.DB, {
        payment,
        subscription: sub,
        refund_utr: refundUtr,
        amount_paise: amount,
        reason,
        admin
      });
      if (!res.ok) return json2({ error: res.error }, res.error === "payment_not_approved" ? 409 : 400);
      if (amount === payment.amount_paise && sub.status === "active") {
        await env.DB.prepare("UPDATE tenants SET plan_tier = ? WHERE id = ?").bind("free", payment.tenant_id).run();
      }
      return json2({ ok: true, refund_id: res.refund_id });
    }
    if (path === "/api/billing/verify-email/request" && method === "POST") {
      const body = await readJson(request);
      const auth = await billingAuth(body);
      if (!auth.ok) return json2({ error: auth.error ?? "unauthorized" }, auth.error === "device_not_paired" ? 403 : 401);
      const tenantId = auth.tenant_id ?? (typeof body.tenant_id === "string" ? body.tenant_id : "");
      const email = typeof body.email === "string" ? body.email : "";
      if (!tenantId || !email.includes("@")) return json2({ error: "bad_request" }, 400);
      const tenant = await getTenant(env.DB, tenantId);
      if (!tenant) return json2({ error: "tenant_not_found" }, 404);
      const res = await requestEmailVerification(env.DB, { tenant, email });
      if (!res.ok) return json2({ error: res.error }, res.error === "already_verified" ? 409 : 400);
      const sent = await sendVerificationEmail(env, env.DB, { tenant, email, token: res.token });
      return json2({
        ok: true,
        verification_pending: true,
        email: sent.ok ? "sent" : sent.error === "not_configured" ? "not_configured" : "failed",
        ...sent.ok ? {} : { email_error: sent.error }
      });
    }
    if (path === "/api/billing/verify-email/confirm" && method === "GET") {
      const url2 = new URL(request.url);
      const tenantId = url2.searchParams.get("tenant_id") ?? "";
      const token = url2.searchParams.get("token") ?? "";
      if (!tenantId || !token) return json2({ error: "bad_request" }, 400);
      const tenant = await getTenant(env.DB, tenantId);
      if (!tenant) return json2({ error: "tenant_not_found" }, 404);
      const res = await confirmEmailVerification(env.DB, { tenant, token });
      if (!res.ok) return json2({ error: res.error }, 400);
      return json2({ ok: true, email_verified: true });
    }
    if (path === "/api/billing/verify-email/confirm" && method === "POST") {
      const body = await readJson(request);
      const auth = await billingAuth(body);
      if (!auth.ok) return json2({ error: auth.error ?? "unauthorized" }, auth.error === "device_not_paired" ? 403 : 401);
      const tenantId = auth.tenant_id ?? (typeof body.tenant_id === "string" ? body.tenant_id : "");
      const token = typeof body.token === "string" ? body.token : "";
      if (!tenantId || !token) return json2({ error: "bad_request" }, 400);
      const tenant = await getTenant(env.DB, tenantId);
      if (!tenant) return json2({ error: "tenant_not_found" }, 404);
      const res = await confirmEmailVerification(env.DB, { tenant, token });
      if (!res.ok) return json2({ error: res.error }, 400);
      return json2({ ok: true, email_verified: true });
    }
    if (path === "/api/billing/wipe" && method === "POST") {
      const body = await readJson(request);
      let tenantId = "";
      if (isBillingAdmin()) {
        tenantId = typeof body.tenant_id === "string" ? body.tenant_id : "";
      } else {
        const auth = await billingAuth(body);
        if (!auth.ok) return json2({ error: auth.error ?? "unauthorized" }, auth.error === "device_not_paired" ? 403 : 401);
        tenantId = auth.tenant_id ?? (typeof body.tenant_id === "string" ? body.tenant_id : "");
        if (auth.tenant_id && tenantId && auth.tenant_id !== tenantId) return json2({ error: "forbidden" }, 403);
      }
      if (!tenantId) return json2({ error: "bad_request" }, 400);
      const tenant = await getTenant(env.DB, tenantId);
      if (!tenant) return json2({ error: "tenant_not_found" }, 404);
      const res = await wipeTenant(env.DB, tenantId);
      return json2({ ok: true, deleted: res.counts, qdrant: res.qdrant, b2: res.b2 });
    }
    if (path === "/api/billing/admin/pending" && method === "GET") {
      if (!(await isAdminAuthed(env, request)).ok) return adminNotFound();
      const rows = await env.DB.prepare("SELECT id, subscription_id, tenant_id, utr, amount_paise, method, status, admin_note, created_at FROM payments WHERE status = ? ORDER BY created_at ASC").bind("submitted").all();
      const pending = [];
      for (const p of rows.results ?? []) {
        const tenant = await getTenant(env.DB, p.tenant_id);
        pending.push({
          payment_id: p.id,
          subscription_id: p.subscription_id,
          tenant_id: p.tenant_id,
          owner_email: tenant?.owner_email ?? null,
          utr: p.utr,
          amount_paise: p.amount_paise,
          note: p.admin_note,
          created_at: p.created_at
        });
      }
      return json2({ ok: true, pending, count: pending.length });
    }
    if (path === "/api/billing/admin/telemetry" && method === "GET") {
      if (!(await isAdminAuthed(env, request)).ok) return adminNotFound();
      const tenants = await env.DB.prepare("SELECT id, owner_email, plan_tier FROM tenants ORDER BY id ASC").bind().all();
      const period = currentPeriod(Date.now());
      const out = [];
      for (const t of tenants.results ?? []) {
        const usage = await getMonthUsage(env.DB, t.id, period);
        const active = await getActiveSubscription(env.DB, t.id);
        out.push({
          tenant_id: t.id,
          owner_email: t.owner_email,
          plan_tier: t.plan_tier,
          active_subscription: active ? { id: active.id, expires_at: active.expires_at } : null,
          usage: { replies: usage.replies, e2b_runs: usage.e2b_runs, llm_calls: usage.llm_calls, cost_usd_micro: usage.cost_usd_micro },
          period
        });
      }
      return json2({ ok: true, tenants: out, count: out.length });
    }
    if (path === "/api/billing/admin/sandbox-monitor" && method === "GET") {
      if (!isBillingAdmin()) return adminUnauthorized("Requires x-admin-token (admin token)");
      const margin = await aggregateMarginPaise(env.DB);
      const used = await totalE2BRunsUsed(env.DB);
      const cardOnFile = await getAdminSetting(env.DB, "e2b_card_on_file") === "1";
      const hobbyExhausted = await getAdminSetting(env.DB, "e2b_hobby_exhausted") === "1";
      const threshold = e2bThresholdStatus({ aggregateMarginPaise: margin, hobbyRunsUsed: used, cardOnFile, hobbyExhausted });
      return json2({
        ok: true,
        hobby_runs_used: used,
        hobby_runs_remaining: threshold.hobbyRunsRemaining,
        hobby_runway_total: E2B_HOBBY_RUNWAY_RUNS,
        aggregate_margin_paise: margin,
        aggregate_margin_inr: margin / 100,
        threshold_paise: E2B_THRESHOLD_PAISE,
        threshold_met: margin >= E2B_THRESHOLD_PAISE,
        pro_floor_open: threshold.proFloorOpen,
        pro_floor_reason: threshold.reason,
        card_on_file: cardOnFile,
        hobby_exhausted: hobbyExhausted
      });
    }
    if (path === "/api/billing/admin/grievance" && method === "GET") {
      if (!isBillingAdmin()) return adminUnauthorized("Requires x-admin-token (admin token)");
      return json2({ ok: true, ...await getGrievance(env.DB) });
    }
    if (path === "/api/billing/admin/launch-gates" && method === "GET") {
      if (!(await isAdminAuthed(env, request)).ok) return adminNotFound();
      return json2({ ok: true, gates: await getLaunchGates(env.DB), launch: "GATED" });
    }
    if (path === "/api/billing/admin/settings" && method === "GET") {
      if (!(await isAdminAuthed(env, request)).ok) return adminNotFound();
      const rows = await env.DB.prepare("SELECT key, value FROM admin_settings ORDER BY key ASC").bind().all();
      const settings = {};
      for (const r of rows.results ?? []) settings[r.key] = r.value;
      return json2({ ok: true, settings });
    }
    if (path === "/api/billing/admin/settings" && method === "POST") {
      const adminAuth = await isAdminAuthed(env, request);
      if (!adminAuth.ok) return adminNotFound();
      const body = await readJson(request);
      const changedKeys = [];
      if (typeof body.upi_vpa === "string") {
        if (!/^[\w.\-]{2,}@[a-zA-Z]{2,}$/.test(body.upi_vpa)) return json2({ error: "invalid_vpa" }, 400);
        await setAdminSetting(env.DB, "upi_vpa", body.upi_vpa);
        changedKeys.push("upi_vpa");
      }
      for (const key of ["grievance_officer_name", "grievance_officer_designation", "grievance_officer_email"]) {
        if (typeof body[key] === "string") {
          await setAdminSetting(env.DB, key, body[key]);
          changedKeys.push(key);
        }
      }
      if (typeof body.e2b_card_on_file === "string" && (body.e2b_card_on_file === "0" || body.e2b_card_on_file === "1")) {
        await setAdminSetting(env.DB, "e2b_card_on_file", body.e2b_card_on_file);
        changedKeys.push("e2b_card_on_file");
      }
      if (typeof body.e2b_hobby_exhausted === "string" && (body.e2b_hobby_exhausted === "0" || body.e2b_hobby_exhausted === "1")) {
        await setAdminSetting(env.DB, "e2b_hobby_exhausted", body.e2b_hobby_exhausted);
        changedKeys.push("e2b_hobby_exhausted");
      }
      if (changedKeys.length > 0) {
        await auditAdminAction(env.DB, adminAuth.actor, "billing_settings", "admin_settings", {
          keys: changedKeys
        });
      }
      return json2({ ok: true });
    }
    if (path === "/api/billing/admin/verify-email" && method === "POST") {
      if (!isBillingAdmin()) return adminUnauthorized("Requires x-admin-token (admin token)");
      const body = await readJson(request);
      const tenantId = typeof body.tenant_id === "string" ? body.tenant_id : "";
      if (!tenantId) return json2({ error: "bad_request" }, 400);
      const tenant = await getTenant(env.DB, tenantId);
      if (!tenant) return json2({ error: "tenant_not_found" }, 404);
      await env.DB.prepare("UPDATE tenants SET email_verified = ?, email_verify_token_hash = NULL, email_verify_expires_at = NULL WHERE id = ?").bind(1, tenantId).run();
      await insertTrace(env.DB, tenantId, "", "billing_godmode", { action: "verify_email", actor: "admin" });
      return json2({ ok: true, email_verified: true });
    }
    if (path === "/api/billing/admin/backup" && method === "POST") {
      const adminAuth = await isAdminAuthed(env, request);
      if (!adminAuth.ok) return adminNotFound();
      const body = await readJson(request);
      const tenantId = typeof body.tenant_id === "string" ? body.tenant_id : "";
      if (!tenantId) return json2({ error: "bad_request" }, 400);
      const tenant = await getTenant(env.DB, tenantId);
      if (!tenant) return json2({ error: "tenant_not_found" }, 404);
      const res = await createTenantBackup(env, env.DB, tenantId);
      if (!res.ok) {
        const status = res.error === "b2_not_configured" || res.error === "key_enc_not_configured" ? 503 : 502;
        return json2({ error: res.error, ...res.detail ? { detail: res.detail } : {} }, status);
      }
      await auditAdminAction(env.DB, adminAuth.actor, "billing_backup", res.backup_id, { tenant_id: tenantId });
      return json2({ ok: true, backup_id: res.backup_id, b2_key: res.b2_key, size_bytes: res.size_bytes, sha256: res.sha256 });
    }
    if (path === "/api/billing/admin/backup/restore-test" && method === "POST") {
      const adminAuth = await isAdminAuthed(env, request);
      if (!adminAuth.ok) return adminNotFound();
      const body = await readJson(request);
      const backupId = typeof body.backup_id === "string" ? body.backup_id : "";
      if (!backupId) return json2({ error: "bad_request" }, 400);
      const res = await restoreTestBackup(env, env.DB, backupId);
      if (!res.ok) {
        const status = res.error === "backup_not_found" ? 404 : res.error === "b2_not_configured" || res.error === "key_enc_not_configured" ? 503 : 502;
        return json2({ error: res.error, ...res.detail ? { detail: res.detail } : {} }, status);
      }
      await auditAdminAction(env.DB, adminAuth.actor, "billing_backup_restore_test", backupId, {
        tenant_id: res.tenant_id
      });
      return json2({ ok: true, backup_id: res.backup_id, tenant_id: res.tenant_id, size_bytes: res.size_bytes, sha256: res.sha256, tables: res.tables, dry_run: true });
    }
    if (path === "/api/billing/admin/backups" && method === "GET") {
      if (!(await isAdminAuthed(env, request)).ok) return adminNotFound();
      const url2 = new URL(request.url);
      const tenantId = url2.searchParams.get("tenant_id") ?? void 0;
      const rows = await listBackups(env.DB, tenantId);
      return json2({ ok: true, backups: rows, count: rows.length });
    }
    if (path === "/api/billing/admin/email-sends" && method === "GET") {
      if (!isBillingAdmin()) return adminUnauthorized("Requires x-admin-token (admin token)");
      const url2 = new URL(request.url);
      const tenantId = url2.searchParams.get("tenant_id") ?? void 0;
      const rows = await listEmailSends(env.DB, tenantId);
      return json2({ ok: true, email_sends: rows, count: rows.length });
    }
    if (path === "/api/billing/admin/god-mode" && method === "POST") {
      if (!isBillingAdmin()) return adminUnauthorized("Requires x-admin-token (admin token)");
      const body = await readJson(request);
      const tenantId = typeof body.tenant_id === "string" ? body.tenant_id : "";
      const action = typeof body.action === "string" ? body.action : "";
      if (!tenantId || !action) return json2({ error: "bad_request" }, 400);
      const tenant = await getTenant(env.DB, tenantId);
      if (!tenant) return json2({ error: "tenant_not_found" }, 404);
      const admin = typeof body.admin === "string" && body.admin.trim() ? body.admin : "admin";
      if (action === "activate") {
        const planTier = typeof body.plan_tier === "string" ? body.plan_tier : "";
        const period = typeof body.billing_period === "string" ? body.billing_period : "monthly";
        if (planTier !== "pro" && planTier !== "business" || period !== "monthly" && period !== "annual") {
          return json2({ error: "bad_request" }, 400);
        }
        const nowMs = Date.now();
        const amount = subscriptionAmountPaise(planTier, period);
        const subId = newBillingId("sub");
        const startsAt = new Date(nowMs).toISOString();
        const expiresAt = expiryFor(nowMs, period);
        await d1Batch(env.DB, [
          env.DB.prepare("INSERT INTO subscriptions (id, tenant_id, plan_tier, billing_period, amount_paise, status, starts_at, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)").bind(subId, tenantId, planTier, period, amount, "active", startsAt, expiresAt, startsAt),
          env.DB.prepare("UPDATE tenants SET plan_tier = ?, pending_downgrade_tier = NULL WHERE id = ?").bind(planTier, tenantId),
          ledgerEventStmt(env.DB, tenantId, "approved", { subscription_id: subId, plan_tier: planTier, billing_period: period, amount_paise: amount, god_mode: true, expires_at: expiresAt }, admin, nowMs)
        ]);
        await insertTrace(env.DB, tenantId, "", "billing_godmode", { action: "activate", plan_tier: planTier, actor: admin });
        return json2({ ok: true, action, subscription_id: subId, status: "active", expires_at: expiresAt });
      }
      if (action === "expire") {
        const active = await getActiveSubscription(env.DB, tenantId);
        if (!active) return json2({ error: "no_active_subscription" }, 409);
        await d1Batch(env.DB, [
          env.DB.prepare("UPDATE subscriptions SET status = ? WHERE id = ?").bind("expired", active.id),
          env.DB.prepare("UPDATE tenants SET plan_tier = ? WHERE id = ?").bind("free", tenantId),
          ledgerEventStmt(env.DB, tenantId, "expired", { subscription_id: active.id, reason: "god_mode_expire" }, admin)
        ]);
        await insertTrace(env.DB, tenantId, "", "billing_godmode", { action: "expire", actor: admin });
        return json2({ ok: true, action, subscription_id: active.id, status: "expired" });
      }
      if (action === "downgrade") {
        const planTier = typeof body.plan_tier === "string" ? body.plan_tier : "";
        if (planTier !== "pro" && planTier !== "free") return json2({ error: "bad_request" }, 400);
        await d1Batch(env.DB, [
          env.DB.prepare("UPDATE tenants SET plan_tier = ? WHERE id = ?").bind(planTier, tenantId),
          ledgerEventStmt(env.DB, tenantId, "downgraded", { to_tier: planTier, god_mode: true }, admin)
        ]);
        await insertTrace(env.DB, tenantId, "", "billing_godmode", { action: "downgrade", plan_tier: planTier, actor: admin });
        return json2({ ok: true, action, plan_tier: planTier });
      }
      if (action === "deactivate_device") {
        const deviceId = typeof body.device_id === "string" ? body.device_id : "";
        if (!deviceId) return json2({ error: "bad_request" }, 400);
        const device = await getDevice(env.DB, deviceId);
        if (!device || device.tenant_id !== tenantId) return json2({ error: "device_not_found" }, 404);
        await env.DB.prepare("UPDATE devices SET enabled = ? WHERE device_id = ?").bind(0, deviceId).run();
        await insertTrace(env.DB, tenantId, deviceId, "billing_godmode", { action: "deactivate_device", actor: admin });
        return json2({ ok: true, action, device_id: deviceId });
      }
      return json2({ error: "bad_request" }, 400);
    }
    if (path === "/api/billing/admin/reconcile" && method === "POST") {
      if (!isBillingAdmin()) return adminUnauthorized("Requires x-admin-token (admin token)");
      const rec = await reconcileBilling(env.DB);
      return json2({ ok: true, ...rec, diff_blocked: rec.diff_payments_vs_expected !== 0 });
    }
    if (path === "/api/billing/admin/retention" && method === "POST") {
      if (!isBillingAdmin()) return adminUnauthorized("Requires x-admin-token (admin token)");
      const deleted = await purgeOldUsage(env.DB);
      return json2({ ok: true, deleted });
    }
    if (path === "/api/billing/cron-jobs" && method === "POST") {
      const body = await readJson(request);
      const auth = await billingAuth(body);
      if (!auth.ok) return json2({ error: auth.error ?? "unauthorized" }, auth.error === "device_not_paired" ? 403 : 401);
      const tenantId = auth.tenant_id ?? (typeof body.tenant_id === "string" ? body.tenant_id : "");
      const deviceId = typeof body.device_id === "string" ? body.device_id : "";
      const cronExpr = typeof body.cron_expr === "string" ? body.cron_expr : "";
      const command = typeof body.command === "string" ? body.command : "";
      if (!tenantId || !deviceId || !cronExpr || !command) return json2({ error: "bad_request" }, 400);
      const device = await getDevice(env.DB, deviceId);
      if (!device || device.enabled === 0 || device.tenant_id !== tenantId) {
        return json2({ error: "device_not_paired" }, 403);
      }
      const tenant = await getTenant(env.DB, tenantId);
      if (!tenant) return json2({ error: "tenant_not_found" }, 404);
      const rl = await checkRateLimit(env, "billing", tenantId);
      if (!rl.allowed) return rateLimited(rl);
      const res = await createCronJob(env.DB, { tenant, device_id: deviceId, cron_expr: cronExpr, command });
      if (!res.ok) {
        return json2(
          { error: res.error, detail: res.error === "cron_cap" ? "Cron limit khatam \u2014 purana band karo ya upgrade karo" : void 0 },
          res.error === "cron_cap" ? 403 : 400
        );
      }
      return json2({ ok: true, job_id: res.job_id, next_run_at: res.next_run_at });
    }
    if (path === "/api/billing/cron-jobs" && method === "GET") {
      const tenantId = url.searchParams.get("tenant_id") ?? "";
      const auth = await authorizeDocsRequest(env.DB, {
        internalSecret: env.INTERNAL_SECRET,
        internalHeader: request.headers.get("x-internal-secret"),
        deviceId: request.headers.get("x-device-id") ?? "",
        nonce: request.headers.get("x-nonce"),
        ts: request.headers.get("x-ts") ? Number(request.headers.get("x-ts")) : null,
        sig: request.headers.get("x-signature"),
        payloadRaw: `billing-cron-jobs:${tenantId}`
      });
      if (!auth.ok) return json2({ error: auth.error ?? "unauthorized" }, auth.error === "device_not_paired" ? 403 : 401);
      const resolvedTenant = auth.tenant_id ?? tenantId;
      if (!resolvedTenant) return json2({ error: "bad_request" }, 400);
      if (auth.tenant_id && tenantId && auth.tenant_id !== tenantId) return json2({ error: "forbidden" }, 403);
      const rows = await env.DB.prepare("SELECT id, tenant_id, device_id, cron_expr, command, enabled, last_run_at, next_run_at, created_at FROM scheduled_jobs WHERE tenant_id = ? ORDER BY created_at DESC").bind(resolvedTenant).all();
      return json2({ ok: true, jobs: rows.results ?? [], count: (rows.results ?? []).length });
    }
    if (path.startsWith("/api/billing/cron-jobs/") && path.endsWith("/disable") && method === "POST") {
      const body = await readJson(request);
      const auth = await billingAuth(body);
      if (!auth.ok) return json2({ error: auth.error ?? "unauthorized" }, auth.error === "device_not_paired" ? 403 : 401);
      const jobId = path.split("/").filter(Boolean)[3] ?? "";
      const job = await env.DB.prepare("SELECT id, tenant_id FROM scheduled_jobs WHERE id = ?").bind(jobId).first();
      if (!job) return json2({ error: "job_not_found" }, 404);
      if (auth.tenant_id && auth.tenant_id !== job.tenant_id) return json2({ error: "forbidden" }, 403);
      await env.DB.prepare("UPDATE scheduled_jobs SET enabled = ? WHERE id = ?").bind(0, jobId).run();
      return json2({ ok: true, job_id: jobId, enabled: false });
    }
    if (path.startsWith("/api/billing/cron-jobs/") && path.endsWith("/enable") && method === "POST") {
      const body = await readJson(request);
      const auth = await billingAuth(body);
      if (!auth.ok) return json2({ error: auth.error ?? "unauthorized" }, auth.error === "device_not_paired" ? 403 : 401);
      const jobId = path.split("/").filter(Boolean)[3] ?? "";
      const job = await env.DB.prepare("SELECT id, tenant_id, cron_expr, enabled FROM scheduled_jobs WHERE id = ?").bind(jobId).first();
      if (!job) return json2({ error: "job_not_found" }, 404);
      if (auth.tenant_id && auth.tenant_id !== job.tenant_id) return json2({ error: "forbidden" }, 403);
      if (job.enabled === 1) return json2({ ok: true, job_id: jobId, enabled: true });
      const tenant = await getTenant(env.DB, job.tenant_id);
      if (!tenant) return json2({ error: "tenant_not_found" }, 404);
      const used = await countEnabledJobs(env.DB, job.tenant_id);
      if (used >= planLimits(tenant.plan_tier).cron_jobs) {
        return json2({ error: "cron_cap", detail: "Cron limit khatam \u2014 purana band karo ya upgrade karo" }, 403);
      }
      const next = nextCronRun(job.cron_expr, Date.now());
      if (next === null) return json2({ error: "bad_cron" }, 400);
      await env.DB.prepare("UPDATE scheduled_jobs SET enabled = ?, next_run_at = ? WHERE id = ?").bind(1, next, jobId).run();
      return json2({ ok: true, job_id: jobId, enabled: true, next_run_at: next });
    }
    if (path.startsWith("/api/billing/cron-jobs/") && method === "DELETE") {
      const jobId = path.split("/").filter(Boolean)[3] ?? "";
      const auth = await billingAuth({});
      if (!auth.ok) return json2({ error: auth.error ?? "unauthorized" }, auth.error === "device_not_paired" ? 403 : 401);
      const job = await env.DB.prepare("SELECT id, tenant_id FROM scheduled_jobs WHERE id = ?").bind(jobId).first();
      if (!job) return json2({ error: "job_not_found" }, 404);
      if (auth.tenant_id && auth.tenant_id !== job.tenant_id) return json2({ error: "forbidden" }, 403);
      await env.DB.prepare("DELETE FROM scheduled_jobs WHERE id = ?").bind(jobId).run();
      return json2({ ok: true, job_id: jobId, deleted: true });
    }
    if (path === "/api/cron/parse" && method === "POST") {
      const body = await readJson(request);
      const auth = await billingAuth(body);
      if (!auth.ok) return json2({ error: auth.error ?? "unauthorized" }, auth.error === "device_not_paired" ? 403 : 401);
      const tenantId = auth.tenant_id ?? (typeof body.tenant_id === "string" ? body.tenant_id : "");
      if (!tenantId) return json2({ error: "bad_request" }, 400);
      const text = typeof body.text === "string" ? body.text : "";
      if (!text.trim()) return json2({ error: "bad_request" }, 400);
      const offsetRaw = typeof body.utc_offset_minutes === "number" ? body.utc_offset_minutes : 0;
      const utcOffsetMinutes = Number.isFinite(offsetRaw) && Math.abs(offsetRaw) <= 14 * 60 ? Math.trunc(offsetRaw) : 0;
      const tenant = await getTenant(env.DB, tenantId);
      if (!tenant) return json2({ error: "tenant_not_found" }, 404);
      const rl = await checkRateLimit(env, "billing", tenantId);
      if (!rl.allowed) return rateLimited(rl);
      const nowMs = Date.now();
      const deterministic = parseNaturalCron(text, { utcOffsetMinutes, nowMs });
      if (deterministic) return json2({ ok: true, ...deterministic });
      let config;
      try {
        config = loadRouterConfig(env);
      } catch {
        return json2({ error: "router_config_error" }, 500);
      }
      const res = await routeLlm(
        {
          db: env.DB,
          masterKeyB64: env.KEY_ENC_SECRET,
          founderKey: env.FOUNDER_GEMINI_KEY,
          founderGroqKey: env.FOUNDER_GROQ_KEY,
          config
        },
        {
          tenant_id: tenantId,
          turn_id: `cron-parse-${nowMs}`,
          kind: "quick_command",
          messages: [{ role: "user", text }],
          system: cronLlmSystemPrompt(utcOffsetMinutes)
        }
      );
      if (!res.ok || !res.text) {
        return json2({ error: "unparseable", detail: "Time samajh nahi aaya \u2014 dobara saaf shabdon me likho (jaise: har subah 8 baje)" }, 422);
      }
      const parsed = llmParseCronText(res.text, nowMs);
      if (!parsed) {
        return json2({ error: "unparseable", detail: "Time samajh nahi aaya \u2014 dobara saaf shabdon me likho (jaise: har subah 8 baje)" }, 422);
      }
      return json2({ ok: true, ...parsed });
    }
    if (path === "/api/e2b/run" && method === "POST") {
      if (!env.INTERNAL_SECRET || request.headers.get("x-internal-secret") !== env.INTERNAL_SECRET) {
        return adminUnauthorized("Requires x-internal-secret");
      }
      const body = await readJson(request);
      const tenantId = typeof body.tenant_id === "string" ? body.tenant_id : "";
      if (!tenantId) return json2({ error: "bad_request" }, 400);
      const tenant = await getTenant(env.DB, tenantId);
      if (!tenant) return json2({ error: "tenant_not_found" }, 404);
      const rl = await checkRateLimit(env, "e2b", tenantId);
      if (!rl.allowed) return rateLimited(rl);
      const hobbyExhausted = await getAdminSetting(env.DB, "e2b_hobby_exhausted") === "1";
      const res = await requestE2BRun(env.DB, {
        tenant_id: tenantId,
        plan_tier: tenant.plan_tier,
        e2bConfigured: !!env.E2B_API_KEY,
        hobbyExhausted,
        task: typeof body.task === "string" ? body.task : void 0
      });
      if (!res.ok) {
        const status = res.error === "e2b_runs_cap" ? 429 : res.error === "tenant_not_found" ? 404 : 503;
        return json2({ error: res.error, detail: res.detail, device_fallback: res.device_fallback }, status);
      }
      return json2({ ok: true, run_id: res.run_id, status: "held", max_run_ms: E2B_MAX_RUN_MS });
    }
    if (path.startsWith("/api/e2b/run/") && path.endsWith("/complete") && method === "POST") {
      if (!env.INTERNAL_SECRET || request.headers.get("x-internal-secret") !== env.INTERNAL_SECRET) {
        return adminUnauthorized("Requires x-internal-secret");
      }
      const runId = path.split("/").filter(Boolean)[3] ?? "";
      const body = await readJson(request);
      if (typeof body.success !== "boolean") return json2({ error: "bad_request" }, 400);
      const run = await getE2BRun(env.DB, runId);
      if (!run) return json2({ error: "run_not_found" }, 404);
      if (run.status !== "held") return json2({ error: "run_not_held", status: run.status }, 409);
      const res = await completeE2BRun(env.DB, run, body.success);
      await insertTrace(env.DB, run.tenant_id, "", "e2b_run", { run_id: runId, status: res.status });
      return json2({ ok: true, run_id: runId, status: res.status });
    }
    if (path.startsWith("/api/e2b/run/") && path.endsWith("/kill") && method === "POST") {
      if (!env.INTERNAL_SECRET || request.headers.get("x-internal-secret") !== env.INTERNAL_SECRET) {
        return adminUnauthorized("Requires x-internal-secret");
      }
      const runId = path.split("/").filter(Boolean)[3] ?? "";
      const run = await getE2BRun(env.DB, runId);
      if (!run) return json2({ error: "run_not_found" }, 404);
      if (run.status !== "held") return json2({ error: "run_not_held", status: run.status }, 409);
      const res = await killE2BRun(env.DB, run);
      await insertTrace(env.DB, run.tenant_id, "", "e2b_run", { run_id: runId, status: "killed" });
      return json2({ ok: true, run_id: runId, status: "killed", message: res.message });
    }
    if ((path === "/api/legal/terms" || path === "/api/legal/privacy" || path === "/api/legal/refund") && method === "GET") {
      const page = path.split("/").pop();
      return json2(legalPage(page));
    }
    if (path.startsWith("/ws/") && method === "GET") {
      const deviceId = path.slice(4).split("/")[0] ?? "";
      if (!deviceId) return json2({ error: "bad_request" }, 400);
      const device = await getDevice(env.DB, deviceId);
      if (!device || device.enabled === 0) return json2({ error: "device_not_paired" }, 403);
      const id = env.JARVIS_HUB.idFromName(`device:${deviceId}`);
      const stub = env.JARVIS_HUB.get(id);
      const headers = new Headers(request.headers);
      headers.set("x-expected-device", deviceId);
      return await stub.fetch(new Request(request.url, { method: request.method, headers }));
    }
    if (path === "/oauth/google/start" && method === "GET") {
      const deviceId = request.headers.get("x-device-id") ?? url.searchParams.get("device_id") ?? "";
      const auth = await authorizeDocsRequest(env.DB, {
        internalSecret: env.INTERNAL_SECRET,
        internalHeader: request.headers.get("x-internal-secret"),
        deviceId,
        nonce: request.headers.get("x-nonce"),
        ts: request.headers.get("x-ts") ? Number(request.headers.get("x-ts")) : null,
        sig: request.headers.get("x-signature"),
        payloadRaw: url.pathname + url.search
      });
      if (!auth.ok) return json2({ error: auth.error ?? "unauthorized" }, auth.error === "device_not_paired" ? 403 : 401);
      const tenantId = auth.tenant_id ?? url.searchParams.get("tenant_id") ?? "";
      if (!tenantId) return json2({ error: "bad_request" }, 400);
      if (!isGoogleOAuthConfigured(env)) {
        return json2({ error: "google_oauth_not_configured", detail: "GCP OAuth client not set up on the hub \u2014 parent step (see Track E REPORT.md)" }, 503);
      }
      const rl = await checkRateLimit(env, "googleOauthStart", tenantId);
      if (!rl.allowed) return rateLimited(rl);
      const state = await issueOAuthState(env.DB, tenantId, auth.device_id ?? deviceId);
      return json2({ ok: true, auth_url: buildAuthUrl(env, new URL(request.url).origin, state), redirect_uri: googleRedirectUri(new URL(request.url).origin) });
    }
    if (path === "/oauth/google/callback" && method === "GET") {
      const htmlPage2 = (title, body, status) => new Response(
        `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title></head><body style="font-family:sans-serif;max-width:560px;margin:48px auto;padding:0 16px"><h1>${title}</h1><p>${body}</p><p>Tab band karke Jarvis app me wapas jao.</p></body></html>`,
        { status, headers: { "Content-Type": "text/html; charset=utf-8" } }
      );
      const code = url.searchParams.get("code") ?? "";
      const state = url.searchParams.get("state") ?? "";
      const oauthErr = url.searchParams.get("error") ?? "";
      if (oauthErr) return htmlPage2("Google connect fail", `Google ne consent nahi diya (${oauthErr}). Dobara koshish karo.`, 400);
      if (!code || !state) return htmlPage2("Google connect fail", "code ya state missing hai \u2014 dobara koshish karo.", 400);
      const consumed = await consumeOAuthState(env.DB, state);
      if (!consumed) return htmlPage2("Google connect fail", "Ye link expire ho gaya ya pehle se use ho chuka hai \u2014 AI Brain se dobara Connect dabao.", 400);
      try {
        const origin = new URL(request.url).origin;
        const tokens = await exchangeCodeForTokens(env, code, origin);
        const email = await fetchGoogleEmail(tokens.accessToken);
        await storeGoogleTokens(env.DB, env, consumed.tenant_id, email, tokens);
        await insertTrace(env.DB, consumed.tenant_id, consumed.device_id, "google_connected", { scopes: "gmail_read_send_drive_read_write_calendar" });
        return htmlPage2("Google connected", "Gmail + Drive connect ho gaya. Ab Agent Mode Gmail bhej/padh sakta hai aur Drive files padh sakta hai.", 200);
      } catch (e) {
        if (e instanceof GoogleError) {
          return htmlPage2("Google connect fail", `(${e.code}) ${e.message}`, e.status === 503 ? 503 : 502);
        }
        throw e;
      }
    }
    if (path === "/api/google/native-code" && method === "POST") {
      const body = await readJson(request);
      const auth = await authorizeDocsRequest(env.DB, {
        internalSecret: env.INTERNAL_SECRET,
        internalHeader: request.headers.get("x-internal-secret"),
        deviceId: request.headers.get("x-device-id") ?? (typeof body.device_id === "string" ? body.device_id : ""),
        nonce: request.headers.get("x-nonce"),
        ts: request.headers.get("x-ts") ? Number(request.headers.get("x-ts")) : null,
        sig: request.headers.get("x-signature"),
        payloadRaw: sortedJson(body)
      });
      if (!auth.ok) return json2({ error: auth.error ?? "unauthorized" }, auth.error === "device_not_paired" ? 403 : 401);
      const tenantId = auth.tenant_id ?? (typeof body.tenant_id === "string" ? body.tenant_id : "");
      if (!tenantId) return json2({ error: "bad_request" }, 400);
      const code = typeof body.code === "string" ? body.code.trim() : "";
      if (!code) return json2({ error: "bad_request", detail: "server auth code is required" }, 400);
      const rl = await checkRateLimit(env, "googleApi", tenantId);
      if (!rl.allowed) return rateLimited(rl);
      try {
        const tokens = await exchangeNativeCodeForTokens(env, code);
        const email = await fetchGoogleEmail(tokens.accessToken);
        await storeGoogleTokens(env.DB, env, tenantId, email, tokens);
        await insertTrace(env.DB, tenantId, auth.device_id ?? "", "google_connected", { scopes: "gmail_read_send_drive_read_write_calendar", via: "native-code" });
        return json2({ ok: true, connected: true, email });
      } catch (e) {
        if (e instanceof GoogleError) return json2({ error: e.code, detail: e.message }, e.status);
        throw e;
      }
    }
    if (path === "/api/google/status" && method === "GET") {
      const deviceId = request.headers.get("x-device-id") ?? url.searchParams.get("device_id") ?? "";
      const auth = await authorizeDocsRequest(env.DB, {
        internalSecret: env.INTERNAL_SECRET,
        internalHeader: request.headers.get("x-internal-secret"),
        deviceId,
        nonce: request.headers.get("x-nonce"),
        ts: request.headers.get("x-ts") ? Number(request.headers.get("x-ts")) : null,
        sig: request.headers.get("x-signature"),
        payloadRaw: url.pathname + url.search
      });
      if (!auth.ok) return json2({ error: auth.error ?? "unauthorized" }, auth.error === "device_not_paired" ? 403 : 401);
      const tenantId = auth.tenant_id ?? url.searchParams.get("tenant_id") ?? "";
      if (!tenantId) return json2({ error: "bad_request" }, 400);
      return json2({ ok: true, ...await googleStatus(env.DB, env, tenantId) });
    }
    if (path === "/api/google/gmail/send" && method === "POST") {
      const body = await readJson(request);
      const auth = await authorizeDocsRequest(env.DB, {
        internalSecret: env.INTERNAL_SECRET,
        internalHeader: request.headers.get("x-internal-secret"),
        deviceId: request.headers.get("x-device-id") ?? (typeof body.device_id === "string" ? body.device_id : ""),
        nonce: request.headers.get("x-nonce"),
        ts: request.headers.get("x-ts") ? Number(request.headers.get("x-ts")) : null,
        sig: request.headers.get("x-signature"),
        payloadRaw: sortedJson(body)
      });
      if (!auth.ok) return json2({ error: auth.error ?? "unauthorized" }, auth.error === "device_not_paired" ? 403 : 401);
      const tenantId = auth.tenant_id ?? (typeof body.tenant_id === "string" ? body.tenant_id : "");
      if (!tenantId) return json2({ error: "bad_request" }, 400);
      const to = typeof body.to === "string" ? body.to.trim() : "";
      const subject = typeof body.subject === "string" ? body.subject : "";
      const text = typeof body.body === "string" ? body.body : "";
      if (!to || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) return json2({ error: "bad_request", detail: "valid 'to' email required" }, 400);
      if (text.length > 1e5) return json2({ error: "bad_request", detail: "body too large (100k chars)" }, 400);
      const idemKey = (request.headers.get("idempotency-key") ?? "").trim();
      if (idemKey) {
        if (idemKey.length > 128) return json2({ error: "bad_request", detail: "Idempotency-Key too long (max 128 chars)" }, 400);
        const prior = await getIdempotencyRecord(env.DB, tenantId, idemKey);
        if (prior) return json2({ ok: true, id: prior.gmail_message_id, deduped: true });
      }
      const rl = await checkRateLimit(env, "googleApi", tenantId);
      if (!rl.allowed) return rateLimited(rl);
      try {
        const sent = await gmailSend({ db: env.DB, env, tenantId }, { to, subject, body: text });
        if (idemKey) {
          try {
            await storeIdempotencyRecord(env.DB, tenantId, idemKey, sent.id);
          } catch {
          }
        }
        return json2({ ok: true, id: sent.id, deduped: false });
      } catch (e) {
        if (e instanceof GoogleError) return json2({ error: e.code, detail: e.message }, e.status);
        throw e;
      }
    }
    if (path === "/api/google/gmail/messages" && method === "GET") {
      const deviceId = request.headers.get("x-device-id") ?? url.searchParams.get("device_id") ?? "";
      const auth = await authorizeDocsRequest(env.DB, {
        internalSecret: env.INTERNAL_SECRET,
        internalHeader: request.headers.get("x-internal-secret"),
        deviceId,
        nonce: request.headers.get("x-nonce"),
        ts: request.headers.get("x-ts") ? Number(request.headers.get("x-ts")) : null,
        sig: request.headers.get("x-signature"),
        payloadRaw: url.pathname + url.search
      });
      if (!auth.ok) return json2({ error: auth.error ?? "unauthorized" }, auth.error === "device_not_paired" ? 403 : 401);
      const tenantId = auth.tenant_id ?? url.searchParams.get("tenant_id") ?? "";
      if (!tenantId) return json2({ error: "bad_request" }, 400);
      const rl = await checkRateLimit(env, "googleApi", tenantId);
      if (!rl.allowed) return rateLimited(rl);
      try {
        const messages = await gmailListMessages(
          { db: env.DB, env, tenantId },
          { q: url.searchParams.get("q") ?? void 0, maxResults: Number(url.searchParams.get("max_results") ?? 5) || 5 }
        );
        try {
          await recordGoogleSearchRun(env.DB, tenantId, "gmail", messages.length);
        } catch {
        }
        return json2({ ok: true, messages });
      } catch (e) {
        if (e instanceof GoogleError) return json2({ error: e.code, detail: e.message }, e.status);
        throw e;
      }
    }
    if (path === "/api/google/drive/files" && method === "GET") {
      const deviceId = request.headers.get("x-device-id") ?? url.searchParams.get("device_id") ?? "";
      const auth = await authorizeDocsRequest(env.DB, {
        internalSecret: env.INTERNAL_SECRET,
        internalHeader: request.headers.get("x-internal-secret"),
        deviceId,
        nonce: request.headers.get("x-nonce"),
        ts: request.headers.get("x-ts") ? Number(request.headers.get("x-ts")) : null,
        sig: request.headers.get("x-signature"),
        payloadRaw: url.pathname + url.search
      });
      if (!auth.ok) return json2({ error: auth.error ?? "unauthorized" }, auth.error === "device_not_paired" ? 403 : 401);
      const tenantId = auth.tenant_id ?? url.searchParams.get("tenant_id") ?? "";
      if (!tenantId) return json2({ error: "bad_request" }, 400);
      const rl = await checkRateLimit(env, "googleApi", tenantId);
      if (!rl.allowed) return rateLimited(rl);
      try {
        const files = await driveListFiles(
          { db: env.DB, env, tenantId },
          { q: url.searchParams.get("q") ?? void 0, maxResults: Number(url.searchParams.get("max_results") ?? 20) || 20 }
        );
        try {
          await recordGoogleSearchRun(env.DB, tenantId, "drive", files.length);
        } catch {
        }
        return json2({ ok: true, files });
      } catch (e) {
        if (e instanceof GoogleError) return json2({ error: e.code, detail: e.message }, e.status);
        throw e;
      }
    }
    if (path === "/api/billing/ready-state" && method === "GET") {
      const deviceId = request.headers.get("x-device-id") ?? url.searchParams.get("device_id") ?? "";
      const auth = await authorizeDocsRequest(env.DB, {
        internalSecret: env.INTERNAL_SECRET,
        internalHeader: request.headers.get("x-internal-secret"),
        deviceId,
        nonce: request.headers.get("x-nonce"),
        ts: request.headers.get("x-ts") ? Number(request.headers.get("x-ts")) : null,
        sig: request.headers.get("x-signature"),
        payloadRaw: url.pathname + url.search
      });
      if (!auth.ok) return json2({ error: auth.error ?? "unauthorized" }, auth.error === "device_not_paired" ? 403 : 401);
      return json2({ ok: true, ...await getBillingReadyState(env.DB) });
    }
    if (path.startsWith("/api/google/drive/files/") && method === "GET") {
      const fileId = decodeURIComponent(path.split("/").filter(Boolean).pop() ?? "");
      if (!fileId) return json2({ error: "bad_request" }, 400);
      const deviceId = request.headers.get("x-device-id") ?? url.searchParams.get("device_id") ?? "";
      const auth = await authorizeDocsRequest(env.DB, {
        internalSecret: env.INTERNAL_SECRET,
        internalHeader: request.headers.get("x-internal-secret"),
        deviceId,
        nonce: request.headers.get("x-nonce"),
        ts: request.headers.get("x-ts") ? Number(request.headers.get("x-ts")) : null,
        sig: request.headers.get("x-signature"),
        payloadRaw: url.pathname + url.search
      });
      if (!auth.ok) return json2({ error: auth.error ?? "unauthorized" }, auth.error === "device_not_paired" ? 403 : 401);
      const tenantId = auth.tenant_id ?? url.searchParams.get("tenant_id") ?? "";
      if (!tenantId) return json2({ error: "bad_request" }, 400);
      const rl = await checkRateLimit(env, "googleApi", tenantId);
      if (!rl.allowed) return rateLimited(rl);
      try {
        const file = await driveReadFile({ db: env.DB, env, tenantId }, fileId);
        return json2({ ok: true, file });
      } catch (e) {
        if (e instanceof GoogleError) return json2({ error: e.code, detail: e.message }, e.status);
        throw e;
      }
    }
    if (path === "/api/google/drive/upload" && method === "POST") {
      const body = await readJson(request);
      const auth = await authorizeDocsRequest(env.DB, {
        internalSecret: env.INTERNAL_SECRET,
        internalHeader: request.headers.get("x-internal-secret"),
        deviceId: request.headers.get("x-device-id") ?? (typeof body.device_id === "string" ? body.device_id : ""),
        nonce: request.headers.get("x-nonce"),
        ts: request.headers.get("x-ts") ? Number(request.headers.get("x-ts")) : null,
        sig: request.headers.get("x-signature"),
        payloadRaw: sortedJson(body)
      });
      if (!auth.ok) return json2({ error: auth.error ?? "unauthorized" }, auth.error === "device_not_paired" ? 403 : 401);
      const tenantId = auth.tenant_id ?? (typeof body.tenant_id === "string" ? body.tenant_id : "");
      if (!tenantId) return json2({ error: "bad_request" }, 400);
      const rl = await checkRateLimit(env, "googleApi", tenantId);
      if (!rl.allowed) return rateLimited(rl);
      try {
        const file = await driveUploadFile(
          { db: env.DB, env, tenantId },
          {
            name: typeof body.name === "string" ? body.name : "",
            mimeType: typeof body.mime_type === "string" ? body.mime_type : "application/octet-stream",
            contentBase64: typeof body.content_base64 === "string" ? body.content_base64 : ""
          }
        );
        return json2({ ok: true, file });
      } catch (e) {
        if (e instanceof GoogleError) return json2({ error: e.code, detail: e.message }, e.status);
        throw e;
      }
    }
    if (path === "/api/google/calendar/events" && method === "GET") {
      const deviceId = request.headers.get("x-device-id") ?? url.searchParams.get("device_id") ?? "";
      const auth = await authorizeDocsRequest(env.DB, {
        internalSecret: env.INTERNAL_SECRET,
        internalHeader: request.headers.get("x-internal-secret"),
        deviceId,
        nonce: request.headers.get("x-nonce"),
        ts: request.headers.get("x-ts") ? Number(request.headers.get("x-ts")) : null,
        sig: request.headers.get("x-signature"),
        payloadRaw: url.pathname + url.search
      });
      if (!auth.ok) return json2({ error: auth.error ?? "unauthorized" }, auth.error === "device_not_paired" ? 403 : 401);
      const tenantId = auth.tenant_id ?? url.searchParams.get("tenant_id") ?? "";
      if (!tenantId) return json2({ error: "bad_request" }, 400);
      const rl = await checkRateLimit(env, "googleApi", tenantId);
      if (!rl.allowed) return rateLimited(rl);
      try {
        const events = await calendarListEvents(
          { db: env.DB, env, tenantId },
          { maxResults: Number(url.searchParams.get("max_results") ?? 10) || 10 }
        );
        return json2({ ok: true, events });
      } catch (e) {
        if (e instanceof GoogleError) return json2({ error: e.code, detail: e.message }, e.status);
        throw e;
      }
    }
    if (path === "/api/google/calendar/events" && method === "POST") {
      const body = await readJson(request);
      const auth = await authorizeDocsRequest(env.DB, {
        internalSecret: env.INTERNAL_SECRET,
        internalHeader: request.headers.get("x-internal-secret"),
        deviceId: request.headers.get("x-device-id") ?? (typeof body.device_id === "string" ? body.device_id : ""),
        nonce: request.headers.get("x-nonce"),
        ts: request.headers.get("x-ts") ? Number(request.headers.get("x-ts")) : null,
        sig: request.headers.get("x-signature"),
        payloadRaw: sortedJson(body)
      });
      if (!auth.ok) return json2({ error: auth.error ?? "unauthorized" }, auth.error === "device_not_paired" ? 403 : 401);
      const tenantId = auth.tenant_id ?? (typeof body.tenant_id === "string" ? body.tenant_id : "");
      if (!tenantId) return json2({ error: "bad_request" }, 400);
      const rl = await checkRateLimit(env, "googleApi", tenantId);
      if (!rl.allowed) return rateLimited(rl);
      try {
        const event = await calendarCreateEvent(
          { db: env.DB, env, tenantId },
          {
            summary: typeof body.summary === "string" ? body.summary : "",
            start: typeof body.start === "string" ? body.start : "",
            end: typeof body.end === "string" ? body.end : "",
            description: typeof body.description === "string" ? body.description : void 0
          }
        );
        return json2({ ok: true, event });
      } catch (e) {
        if (e instanceof GoogleError) return json2({ error: e.code, detail: e.message }, e.status);
        throw e;
      }
    }
    if (path === "/api/google/revoke" && method === "POST") {
      const body = await readJson(request);
      const auth = await authorizeDocsRequest(env.DB, {
        internalSecret: env.INTERNAL_SECRET,
        internalHeader: request.headers.get("x-internal-secret"),
        deviceId: request.headers.get("x-device-id") ?? (typeof body.device_id === "string" ? body.device_id : ""),
        nonce: request.headers.get("x-nonce"),
        ts: request.headers.get("x-ts") ? Number(request.headers.get("x-ts")) : null,
        sig: request.headers.get("x-signature"),
        payloadRaw: sortedJson(body)
      });
      if (!auth.ok) return json2({ error: auth.error ?? "unauthorized" }, auth.error === "device_not_paired" ? 403 : 401);
      const tenantId = auth.tenant_id ?? (typeof body.tenant_id === "string" ? body.tenant_id : "");
      if (!tenantId) return json2({ error: "bad_request" }, 400);
      try {
        await revokeGoogleTokens({ db: env.DB, env, tenantId });
        await insertTrace(env.DB, tenantId, auth.device_id ?? "", "google_revoked", {});
        return json2({ ok: true, connected: false });
      } catch (e) {
        if (e instanceof GoogleError) return json2({ error: e.code, detail: e.message }, e.status);
        throw e;
      }
    }
    const licenceWorkerUrl = (env.LICENCE_WORKER_URL ?? LICENCE_WORKER_URL_DEFAULT).replace(/\/+$/, "");
    const licenceWebSession = async () => {
      const cookie = request.headers.get("cookie") ?? "";
      const m = cookie.match(new RegExp(`(?:^|;\\s*)${LICENCE_SESSION_COOKIE}=([^;]+)`));
      if (!m) return null;
      const tokenHash = await hashSessionToken(m[1]);
      const row = await env.DB.prepare("SELECT email, expires_at FROM licence_web_sessions WHERE token_hash = ?").bind(tokenHash).first();
      if (!row || row.expires_at < Date.now()) return null;
      await env.DB.prepare("UPDATE licence_web_sessions SET last_seen_at = ? WHERE token_hash = ?").bind(Date.now(), tokenHash).run();
      return { email: row.email, expires_at: row.expires_at };
    };
    const licenceWebOriginOk = () => {
      const origin = request.headers.get("origin");
      if (!origin) return true;
      try {
        return origin === new URL(request.url).origin;
      } catch {
        return false;
      }
    };
    const licenceWebDailyCap = async () => {
      const dayStart = Date.now() - Date.now() % 864e5;
      const row = await env.DB.prepare("SELECT COUNT(*) AS n FROM licence_email_codes WHERE created_at >= ?").bind(dayStart).first();
      return (row?.n ?? 0) < 90;
    };
    const licenceWebLicenceFor = async (email) => {
      const row = await env.DB.prepare(
        "SELECT key, user_id, device_id, status, created_at FROM licences WHERE user_id = ? AND status = 'active' ORDER BY created_at DESC LIMIT 1"
      ).bind(email).first();
      if (!row) return null;
      return {
        key_masked: maskLicenceKey(row.key),
        status: row.status,
        device_id: row.device_id,
        created_at: new Date(row.created_at).toISOString()
      };
    };
    const licenceWorkerCall = async (p, body) => {
      let res;
      try {
        const init = {
          method: "POST",
          headers: { "x-licence-admin-token": env.LICENCE_ADMIN_TOKEN ?? "", "Content-Type": "application/json" },
          body: JSON.stringify(body)
        };
        res = env.LICENCE_WORKER ? await env.LICENCE_WORKER.fetch(`${licenceWorkerUrl}${p}`, init) : await fetch(`${licenceWorkerUrl}${p}`, init);
      } catch {
        return { status: 503, body: { error: "licence_worker_unreachable" } };
      }
      let parsed = {};
      try {
        parsed = await res.json();
      } catch {
        parsed = {};
      }
      return { status: res.status, body: parsed };
    };
    if (path === "/licence" && method === "GET") {
      return htmlPage(licenceLandingPage());
    }
    if (path === "/licence/login" && method === "GET") {
      const sess = await licenceWebSession();
      if (sess) return new Response(null, { status: 302, headers: { Location: "/licence/dashboard", ...NO_STORE_HEADERS } });
      return htmlPage(licenceLoginPage());
    }
    if (path === "/licence/dashboard" && method === "GET") {
      const sess = await licenceWebSession();
      if (!sess) return new Response(null, { status: 302, headers: { Location: "/licence/login", ...NO_STORE_HEADERS } });
      const lic = await licenceWebLicenceFor(sess.email);
      return htmlPage(licenceDashboardPage(sess.email, lic, await isAdminUser(env.DB, sess.email)));
    }
    if (path === "/licence/admin" && method === "GET") {
      const sess = await licenceWebSession();
      if (!sess) return new Response(null, { status: 302, headers: { Location: "/licence/login", ...NO_STORE_HEADERS } });
      await ensureOwnerAdmin(env.DB, sess.email);
      if (!await isAdminUser(env.DB, sess.email)) {
        return new Response("Page not found", { status: 404, headers: { "Content-Type": "text/plain; charset=utf-8", ...NO_STORE_HEADERS } });
      }
      return htmlPage(licenceAdminPage());
    }
    if (path === "/admin" && method === "GET") {
      const sess = await licenceWebSession();
      if (!sess) return new Response(null, { status: 302, headers: { Location: "/licence/login", ...NO_STORE_HEADERS } });
      await ensureOwnerAdmin(env.DB, sess.email);
      if (!await isAdminUser(env.DB, sess.email)) {
        return new Response("Page not found", { status: 404, headers: { "Content-Type": "text/plain; charset=utf-8", ...NO_STORE_HEADERS } });
      }
      return htmlPage(adminDashboardPage(sess.email));
    }
    if (path === "/test" && method === "GET") {
      const sess = await licenceWebSession();
      if (!sess) return new Response(null, { status: 302, headers: { Location: "/licence/login", ...NO_STORE_HEADERS } });
      await ensureOwnerAdmin(env.DB, sess.email);
      if (!await isAdminUser(env.DB, sess.email)) {
        return new Response("Page not found", { status: 404, headers: { "Content-Type": "text/plain; charset=utf-8", ...NO_STORE_HEADERS } });
      }
      return htmlPage(testConsolePage(sess.email));
    }
    if (path === "/test/flow99-fixture" && method === "GET") {
      const auth = await isAdminAuthed(env, request);
      if (!auth.ok) return adminNotFound();
      return htmlPage(flow99FixturePage());
    }
    if (path === "/jarvis" && method === "GET") {
      const sess = await licenceWebSession();
      if (!sess) return new Response(null, { status: 302, headers: { Location: "/licence/login", ...NO_STORE_HEADERS } });
      await ensureOwnerAdmin(env.DB, sess.email);
      if (!await isAdminUser(env.DB, sess.email)) {
        return new Response("Page not found", { status: 404, headers: { "Content-Type": "text/plain; charset=utf-8", ...NO_STORE_HEADERS } });
      }
      return htmlPage(jarvisPage(sess.email));
    }
    if (path.startsWith("/api/jarvis/")) {
      const auth = await isAdminAuthed(env, request);
      if (!auth.ok) return adminNotFound();
      const body = method === "POST" ? await readJson(request) : {};
      return handleJarvisApi(env.DB, path, method, url, body, { groqKey: env.FOUNDER_GROQ_KEY });
    }
    if (path.startsWith("/api/test/")) {
      const auth = await isAdminAuthed(env, request);
      if (!auth.ok) return adminNotFound();
      const body = method === "POST" ? await readJson(request) : {};
      return handleTestApi(env.DB, path, method, url, body);
    }
    if (path === "/api/admin/skills/pending" && method === "GET") {
      const sess = await licenceWebSession();
      if (!sess || !await isAdminUser(env.DB, sess.email)) return adminNotFound();
      const rows = await listQuarantinedSkills(env.DB);
      const pending = [];
      for (const s of rows) {
        let manifest = {};
        try {
          manifest = JSON.parse(s.manifest);
        } catch {
          manifest = {};
        }
        pending.push({
          skill_id: s.id,
          name: typeof manifest.name === "string" ? manifest.name : s.id,
          description: typeof manifest.description === "string" ? manifest.description : "",
          manifest,
          submitted_by: s.submitted_by,
          user_approved: await hasUserApproval(env.DB, s.id),
          created_at: s.created_at
        });
      }
      return json2({ ok: true, pending, count: pending.length });
    }
    if (path === "/api/admin/skills/list" && method === "GET") {
      const adminAuth = await isAdminAuthed(env, request);
      if (!adminAuth.ok) return adminNotFound();
      const res = await listAdminCatalogSkills(env.DB);
      return json2({ ok: true, skills: res.skills, count: res.count });
    }
    if (path.startsWith("/api/admin/skills/catalog/") && method === "GET" && !path.endsWith("/enable") && !path.endsWith("/disable")) {
      const adminAuth = await isAdminAuthed(env, request);
      if (!adminAuth.ok) return adminNotFound();
      const skillId = decodeURIComponent(path.slice("/api/admin/skills/catalog/".length));
      if (!skillId || skillId.includes("/")) return json2({ error: "bad_request" }, 400);
      const found = await getAdminCatalogSkill(env.DB, skillId);
      if (!found) return json2({ error: "skill_not_found" }, 404);
      return json2({ ok: true, skill: found.skill, manifest: found.manifest });
    }
    if (path === "/api/admin/skills/catalog" && method === "POST") {
      const adminAuth = await isAdminAuthed(env, request);
      if (!adminAuth.ok) return adminNotFound();
      const body = await readJson(request);
      const res = await createCatalogSkill(env.DB, {
        name: typeof body.name === "string" ? body.name : "",
        description: typeof body.description === "string" ? body.description : "",
        category: typeof body.category === "string" ? body.category : "",
        tier: typeof body.tier === "string" ? body.tier : "",
        manifest: body.manifest
      });
      if (!res.ok && res.error === "skill_exists") return json2({ error: "skill_exists" }, 409);
      if (!res.ok && res.error === "invalid_manifest") {
        return json2({ error: "invalid_manifest", detail: res.detail }, 400);
      }
      if (!res.ok) return json2({ error: res.error }, 400);
      await auditAdminAction(env.DB, adminAuth.actor, "catalog_skill_create", res.skill.id, {
        name: res.skill.name,
        category: res.skill.category,
        tier: res.skill.tier
      });
      return json2({ ok: true, skill: res.skill });
    }
    if (path.startsWith("/api/admin/skills/catalog/") && method === "POST" && (path.endsWith("/enable") || path.endsWith("/disable"))) {
      const adminAuth = await isAdminAuthed(env, request);
      if (!adminAuth.ok) return adminNotFound();
      const rest = path.slice("/api/admin/skills/catalog/".length);
      const skillId = decodeURIComponent(rest.slice(0, rest.lastIndexOf("/")));
      if (!skillId || skillId.includes("/")) return json2({ error: "bad_request" }, 400);
      const enable = path.endsWith("/enable");
      const res = await setCatalogSkillEnabled(env.DB, { skillId, enabled: enable });
      if (!res.ok) return json2({ error: "skill_not_found" }, 404);
      await auditAdminAction(
        env.DB,
        adminAuth.actor,
        enable ? "catalog_skill_enable" : "catalog_skill_disable",
        skillId,
        { enabled: enable }
      );
      return json2({ ok: true, skill: res.skill });
    }
    if (path.startsWith("/api/admin/skills/catalog/") && method === "POST") {
      const adminAuth = await isAdminAuthed(env, request);
      if (!adminAuth.ok) return adminNotFound();
      const skillId = decodeURIComponent(path.slice("/api/admin/skills/catalog/".length));
      if (!skillId || skillId.includes("/")) return json2({ error: "bad_request" }, 400);
      const body = await readJson(request);
      const res = await updateCatalogSkill(env.DB, {
        skillId,
        name: typeof body.name === "string" ? body.name : void 0,
        description: typeof body.description === "string" ? body.description : void 0,
        category: typeof body.category === "string" ? body.category : void 0,
        tier: typeof body.tier === "string" ? body.tier : void 0,
        manifest: body.manifest !== void 0 ? body.manifest : void 0
      });
      if (!res.ok && res.error === "skill_not_found") return json2({ error: "skill_not_found" }, 404);
      if (!res.ok && res.error === "no_changes") return json2({ error: "no_changes" }, 400);
      if (!res.ok && res.error === "invalid_manifest") {
        return json2({ error: "invalid_manifest", detail: res.detail }, 400);
      }
      if (!res.ok && res.error === "version_downgrade") {
        return json2({ error: "version_downgrade", detail: res.detail }, 400);
      }
      if (!res.ok) return json2({ error: res.error }, 400);
      await auditAdminAction(env.DB, adminAuth.actor, "catalog_skill_edit", skillId, {
        fields: res.changed ?? [],
        version: res.version,
        version_bumped: res.version_bumped
      });
      return json2({ ok: true, skill: res.skill, version: res.version, version_bumped: res.version_bumped });
    }
    if (path === "/api/admin/releases/list" && method === "GET") {
      const adminAuth = await isAdminAuthed(env, request);
      if (!adminAuth.ok) return adminNotFound();
      const releases = await listReleases(env.DB);
      return json2({ ok: true, count: releases.length, releases });
    }
    if (path === "/api/admin/releases/current" && method === "GET") {
      const adminAuth = await isAdminAuthed(env, request);
      if (!adminAuth.ok) return adminNotFound();
      const release = await getCurrentRelease(env.DB);
      return json2({ ok: true, release });
    }
    if (path === "/api/admin/releases" && method === "POST") {
      const adminAuth = await isAdminAuthed(env, request);
      if (!adminAuth.ok) return adminNotFound();
      const body = await readJson(request);
      const res = await createRelease(env.DB, {
        version: typeof body.version === "string" ? body.version : "",
        version_name: typeof body.version_name === "string" ? body.version_name : "",
        version_code: typeof body.version_code === "number" ? body.version_code : NaN,
        size_bytes: typeof body.size_bytes === "number" ? body.size_bytes : NaN,
        size_label: typeof body.size_label === "string" ? body.size_label : "",
        sha256: typeof body.sha256 === "string" ? body.sha256 : "",
        drive_file_id: typeof body.drive_file_id === "string" ? body.drive_file_id : "",
        changelog: Array.isArray(body.changelog) ? body.changelog : [],
        published_by: adminAuth.actor,
        min_version_code: typeof body.min_version_code === "number" ? body.min_version_code : void 0,
        update_blocked: body.update_blocked === true,
        rollback_note: typeof body.rollback_note === "string" ? body.rollback_note : void 0
      });
      if (!res.ok && res.error === "release_exists") return json2({ error: "release_exists" }, 409);
      if (!res.ok) return json2({ error: res.error, detail: res.detail }, 400);
      await auditAdminAction(env.DB, adminAuth.actor, "release_create", res.release.version, {
        version_code: res.release.version_code
      });
      return json2({ ok: true, release: res.release });
    }
    if (path.startsWith("/api/admin/releases/") && path.endsWith("/set-current") && method === "POST") {
      const adminAuth = await isAdminAuthed(env, request);
      if (!adminAuth.ok) return adminNotFound();
      const releaseId = decodeURIComponent(path.slice("/api/admin/releases/".length, -"/set-current".length));
      if (!releaseId || releaseId.includes("/")) return json2({ error: "bad_request" }, 400);
      const res = await setCurrentRelease(env.DB, releaseId);
      if (!res.ok) return json2({ error: "release_not_found" }, 404);
      await auditAdminAction(env.DB, adminAuth.actor, "release_set_current", res.release.version, {
        version_code: res.release.version_code
      });
      return json2({ ok: true, release: res.release });
    }
    if (path.startsWith("/api/admin/releases/") && path.endsWith("/update-policy") && method === "POST") {
      const adminAuth = await isAdminAuthed(env, request);
      if (!adminAuth.ok) return adminNotFound();
      const releaseId = decodeURIComponent(path.slice("/api/admin/releases/".length, -"/update-policy".length));
      if (!releaseId || releaseId.includes("/")) return json2({ error: "bad_request" }, 400);
      const body = await readJson(request);
      const res = await setReleaseUpdatePolicy(env.DB, releaseId, {
        min_version_code: typeof body.min_version_code === "number" ? body.min_version_code : void 0,
        update_blocked: typeof body.update_blocked === "boolean" ? body.update_blocked : void 0,
        rollback_note: typeof body.rollback_note === "string" ? body.rollback_note : void 0
      });
      if (!res.ok && res.error === "release_not_found") return json2({ error: "release_not_found" }, 404);
      if (!res.ok) return json2({ error: res.error }, 400);
      await auditAdminAction(env.DB, adminAuth.actor, "release_update_policy", res.release.version, {
        min_version_code: res.release.min_version_code,
        update_blocked: res.release.update_blocked
      });
      return json2({ ok: true, release: res.release });
    }
    if (path === "/api/admin/deploys/record" && method === "POST") {
      if (!env.INTERNAL_SECRET || request.headers.get("x-internal-secret") !== env.INTERNAL_SECRET) {
        return adminUnauthorized("Requires x-internal-secret");
      }
      const body = await readJson(request);
      const res = await recordDeploy(env.DB, {
        hubVersion: typeof body.hub_version === "string" ? body.hub_version : "",
        gitSha: typeof body.git_sha === "string" ? body.git_sha : "",
        bundleBytes: typeof body.bundle_bytes === "number" ? body.bundle_bytes : void 0,
        status: typeof body.status === "string" ? body.status : void 0,
        note: typeof body.note === "string" ? body.note : void 0
      });
      if (!res.ok) return json2({ error: res.error }, 400);
      return json2({ ok: true, deploy: res.deploy, duplicate: res.duplicate });
    }
    if (path === "/api/admin/deploys" && method === "GET") {
      const adminAuth = await isAdminAuthed(env, request);
      if (!adminAuth.ok) return adminNotFound();
      const limitRaw = Number(url.searchParams.get("limit") ?? "50");
      const deploys = await listDeploys(env.DB, Number.isFinite(limitRaw) ? limitRaw : 50);
      return json2({ ok: true, count: deploys.length, deploys });
    }
    if (path === "/api/admin/training/patterns" && method === "GET") {
      const adminAuth = await isAdminAuthed(env, request);
      if (!adminAuth.ok) return adminNotFound();
      const sourceParam = url.searchParams.get("source") ?? "";
      if (sourceParam && !PATTERN_SOURCES.includes(sourceParam)) {
        return json2({ error: "invalid_source" }, 400);
      }
      const patterns = await listPatterns(env.DB, sourceParam || void 0);
      return json2({ ok: true, count: patterns.length, patterns });
    }
    if (path.startsWith("/api/admin/training/patterns/") && method === "GET") {
      const adminAuth = await isAdminAuthed(env, request);
      if (!adminAuth.ok) return adminNotFound();
      const patternId = decodeURIComponent(path.slice("/api/admin/training/patterns/".length));
      if (!patternId || patternId.includes("/")) return json2({ error: "bad_request" }, 400);
      const pattern = await getPattern(env.DB, patternId);
      if (!pattern) return json2({ error: "pattern_not_found" }, 404);
      return json2({ ok: true, pattern });
    }
    if (path.startsWith("/api/admin/training/patterns/") && path.endsWith("/delete") && method === "POST") {
      const adminAuth = await isAdminAuthed(env, request);
      if (!adminAuth.ok) return adminNotFound();
      const patternId = decodeURIComponent(
        path.slice("/api/admin/training/patterns/".length, -"/delete".length)
      );
      if (!patternId || patternId.includes("/")) return json2({ error: "bad_request" }, 400);
      const deleted = await deletePattern(env.DB, patternId);
      if (!deleted) return json2({ error: "pattern_not_found" }, 404);
      await auditAdminAction(env.DB, adminAuth.actor, "training_pattern_delete", patternId, {});
      return json2({ ok: true, deleted: patternId });
    }
    if (path.startsWith("/api/admin/training/patterns/") && method === "POST") {
      const adminAuth = await isAdminAuthed(env, request);
      if (!adminAuth.ok) return adminNotFound();
      const patternId = decodeURIComponent(path.slice("/api/admin/training/patterns/".length));
      if (!patternId || patternId.includes("/")) {
        return json2({ error: "bad_request" }, 400);
      }
      const body = await readJson(request);
      const hasTemplate = typeof body.template === "string";
      const hasApproved = typeof body.approved === "boolean";
      if (!hasTemplate && !hasApproved) return json2({ error: "bad_request", detail: "template ya approved chahiye" }, 400);
      const fields = [];
      if (hasTemplate) fields.push("template");
      if (hasApproved) fields.push("approved");
      const res = await updatePattern(env.DB, patternId, {
        template: hasTemplate ? body.template : void 0,
        approved: hasApproved ? body.approved : void 0
      });
      if (!res.ok && res.error === "pattern_not_found") return json2({ error: "pattern_not_found" }, 404);
      if (!res.ok && res.error === "pattern_exists") return json2({ error: "pattern_exists" }, 409);
      if (!res.ok) return json2({ error: res.error }, 400);
      await auditAdminAction(env.DB, adminAuth.actor, "training_pattern_edit", patternId, { fields });
      return json2({ ok: true, pattern: res.pattern });
    }
    if (path === "/api/admin/training/memories" && method === "GET") {
      const adminAuth = await isAdminAuthed(env, request);
      if (!adminAuth.ok) return adminNotFound();
      const tenant = await resolveTrainingTenant(
        env.DB,
        new URL(request.url).searchParams.get("tenant_id") ?? ""
      );
      if (!tenant) return json2({ error: "tenant_not_found" }, 404);
      const memories = await listTrainingMemories(env.DB, tenant.id);
      return json2({ ok: true, tenant_id: tenant.id, count: memories.length, memories });
    }
    if (path.startsWith("/api/admin/training/memories/") && path.endsWith("/delete") && method === "POST") {
      const adminAuth = await isAdminAuthed(env, request);
      if (!adminAuth.ok) return adminNotFound();
      const memoryId = Number(
        decodeURIComponent(path.slice("/api/admin/training/memories/".length, -"/delete".length))
      );
      if (!Number.isInteger(memoryId) || memoryId <= 0) return json2({ error: "bad_request" }, 400);
      const tenant = await resolveTrainingTenant(
        env.DB,
        new URL(request.url).searchParams.get("tenant_id") ?? ""
      );
      if (!tenant) return json2({ error: "tenant_not_found" }, 404);
      const res = await deleteTrainingMemory(env.DB, memoryId, tenant.id);
      if (!res.ok) return json2({ error: "memory_not_found" }, 404);
      await auditAdminAction(env.DB, adminAuth.actor, "training_memory_delete", String(memoryId), {
        kind: res.kind
      });
      return json2({ ok: true, deleted: memoryId });
    }
    if (path.startsWith("/api/admin/training/memories/") && path.endsWith("/resync") && method === "POST") {
      const adminAuth = await isAdminAuthed(env, request);
      if (!adminAuth.ok) return adminNotFound();
      const memoryId = Number(
        decodeURIComponent(path.slice("/api/admin/training/memories/".length, -"/resync".length))
      );
      if (!Number.isInteger(memoryId) || memoryId <= 0) return json2({ error: "bad_request" }, 400);
      const tenant = await resolveTrainingTenant(
        env.DB,
        new URL(request.url).searchParams.get("tenant_id") ?? ""
      );
      if (!tenant) return json2({ error: "tenant_not_found" }, 404);
      const res = await resyncTrainingMemory(
        env.DB,
        memoryId,
        tenant.id,
        (text) => embedText(
          {
            db: env.DB,
            masterKeyB64: env.KEY_ENC_SECRET,
            founderKey: env.FOUNDER_GEMINI_KEY,
            config: loadRouterConfig(env)
          },
          tenant.id,
          text,
          `resync-${memoryId}-${Date.now()}`
        )
      );
      if (!res.ok && res.error === "memory_not_found") return json2({ error: "memory_not_found" }, 404);
      if (!res.ok && res.error === "byok_required") return json2({ error: "byok_required" }, 402);
      if (!res.ok && res.error === "tenant_not_found") return json2({ error: "tenant_not_found" }, 404);
      if (!res.ok) return json2({ error: res.error }, 502);
      await auditAdminAction(env.DB, adminAuth.actor, "training_memory_resync", String(memoryId), {
        kind: res.kind
      });
      return json2({ ok: true, resynced: memoryId });
    }
    if (path === "/api/admin/training/runs" && method === "GET") {
      const adminAuth = await isAdminAuthed(env, request);
      if (!adminAuth.ok) return adminNotFound();
      const tenant = await resolveTrainingTenant(
        env.DB,
        new URL(request.url).searchParams.get("tenant_id") ?? ""
      );
      if (!tenant) return json2({ error: "tenant_not_found" }, 404);
      const runs = await listTrainingRuns(env.DB, tenant.id);
      return json2({ ok: true, tenant_id: tenant.id, count: runs.length, runs });
    }
    if (path === "/api/admin/jobs/list" && method === "GET") {
      const adminAuth = await isAdminAuthed(env, request);
      if (!adminAuth.ok) return adminNotFound();
      const statusParam = url.searchParams.get("status") ?? "";
      if (statusParam && !JOB_STATUSES.includes(statusParam)) {
        return json2({ error: "invalid_status", detail: `unknown job status: ${statusParam}` }, 400);
      }
      const limitParam = url.searchParams.get("limit");
      const limitRaw = limitParam ? Number(limitParam) : NaN;
      const limit = Number.isFinite(limitRaw) ? limitRaw : void 0;
      const jobs = await listAdminJobs(env.DB, {
        status: statusParam ? statusParam : void 0,
        limit
      });
      return json2({ ok: true, count: jobs.length, jobs });
    }
    if (path.startsWith("/api/admin/jobs/") && method === "GET") {
      const adminAuth = await isAdminAuthed(env, request);
      if (!adminAuth.ok) return adminNotFound();
      const jobId = decodeURIComponent(path.slice("/api/admin/jobs/".length));
      if (!jobId || jobId.includes("/")) return json2({ error: "bad_request" }, 400);
      const job = await getMainJob(env.DB, jobId);
      if (!job) return json2({ error: "job_not_found" }, 404);
      return json2({ ok: true, job: toAdminJobDetail(job) });
    }
    if (path.startsWith("/api/admin/jobs/") && method === "POST" && (path.endsWith("/cancel") || path.endsWith("/pause") || path.endsWith("/resume") || path.endsWith("/retry"))) {
      const adminAuth = await isAdminAuthed(env, request);
      if (!adminAuth.ok) return adminNotFound();
      const action = path.endsWith("/cancel") ? "cancel" : path.endsWith("/pause") ? "pause" : path.endsWith("/resume") ? "resume" : "retry";
      const rest = path.slice("/api/admin/jobs/".length);
      const jobId = decodeURIComponent(rest.slice(0, rest.lastIndexOf("/")));
      if (!jobId || jobId.includes("/")) return json2({ error: "bad_request" }, 400);
      const before = await getMainJob(env.DB, jobId);
      if (!before) return json2({ error: "job_not_found" }, 404);
      const fromStatus = before.status;
      const res = action === "cancel" ? await cancelMainJob(env.DB, jobId) : action === "pause" ? await pauseMainJob(env.DB, jobId) : action === "resume" ? await resumeMainJob(env.DB, jobId) : await retryMainJob(env.DB, jobId);
      if (!res.ok) {
        const status = res.error === "job_not_found" ? 404 : 409;
        return json2({ error: res.error, detail: res.detail }, status);
      }
      await auditAdminAction(env.DB, adminAuth.actor, `job_${action}`, jobId, {
        from: fromStatus,
        to: res.job.status
      });
      return json2({ ok: true, job: toAdminJobDetail(res.job) });
    }
    if (path.startsWith("/api/admin/jobs/") && path.endsWith("/step") && method === "POST") {
      const adminAuth = await isAdminAuthed(env, request);
      if (!adminAuth.ok) return adminNotFound();
      const jobId = decodeURIComponent(path.slice("/api/admin/jobs/".length, -"/step".length));
      if (!jobId || jobId.includes("/")) return json2({ error: "bad_request" }, 400);
      const body = await readJson(request);
      const stepped = await runMainStep(env, jobId, { resume: body.resume === true });
      if (!stepped.ok) {
        const status = stepped.error === "job_not_found" ? 404 : stepped.error === "github_token_not_configured" ? 503 : [
          "job_not_steppable",
          "job_paused",
          "job_parked_needs_info",
          "job_partial_resume_required",
          "job_max_steps"
        ].includes(stepped.error) ? 409 : 400;
        return json2({ error: stepped.error, detail: stepped.detail, retryable: stepped.retryable ?? false }, status);
      }
      await auditAdminAction(env.DB, adminAuth.actor, "job_step", jobId, { status: stepped.job.status });
      return json2({ ok: true, job_id: stepped.job.id, status: stepped.job.status, mode: stepped.job.mode, note: stepped.note });
    }
    if (path === "/api/admin/diagnostics" && method === "GET") {
      const adminAuth = await isAdminAuthed(env, request);
      if (!adminAuth.ok) return adminNotFound();
      const diagnostics = await adminDiagnostics(env.DB, env, VERSION);
      return json2({ ok: true, diagnostics });
    }
    if (path === "/api/admin/traces" && method === "GET") {
      const adminAuth = await isAdminAuthed(env, request);
      if (!adminAuth.ok) return adminNotFound();
      const limitParam = url.searchParams.get("limit");
      const limitRaw = limitParam ? Number(limitParam) : NaN;
      const traces = await listAdminTraces(env.DB, {
        kind: url.searchParams.get("kind") ?? void 0,
        tenantId: url.searchParams.get("tenant_id") ?? void 0,
        limit: Number.isFinite(limitRaw) ? limitRaw : void 0
      });
      return json2({ ok: true, count: traces.length, traces });
    }
    if (path === "/api/admin/audit" && method === "GET") {
      const adminAuth = await isAdminAuthed(env, request);
      if (!adminAuth.ok) return adminNotFound();
      const limitParam = url.searchParams.get("limit");
      const limitRaw = limitParam ? Number(limitParam) : NaN;
      const rows = await listAdminAudit(env.DB, Number.isFinite(limitRaw) ? limitRaw : void 0);
      return json2({ ok: true, count: rows.length, audit: rows });
    }
    if (path === "/api/admin/fcm/test" && method === "POST") {
      const adminAuth = await isAdminAuthed(env, request);
      if (!adminAuth.ok) return adminNotFound();
      const tenant = await getTenantByOwnerEmail(env.DB);
      if (!tenant) return json2({ error: "tenant_not_found" }, 404);
      const deviceId = await ownerTestDevice(env.DB, tenant.id);
      if (!deviceId) {
        return json2({ error: "no_device", detail: "Owner tenant ka koi paired device nahi \u2014 phone pair karo pehle." }, 404);
      }
      const rl = await checkRateLimit(env, "fcm_send", deviceId);
      if (!rl.allowed) return rateLimited(rl);
      const body = await readJson(request);
      const title = typeof body.title === "string" && body.title.trim() ? body.title.trim().slice(0, 100) : "Jarvis test push";
      const text = typeof body.body === "string" && body.body.trim() ? body.body.trim().slice(0, 500) : "Admin se test push \u2014 phone par dikhna chahiye.";
      const result = await sendFcm(env, env.DB, {
        tenantId: tenant.id,
        deviceId,
        title,
        body: text,
        kind: "test",
        data: { source: "admin_test" }
      });
      await auditAdminAction(env.DB, adminAuth.actor, "fcm_test", deviceId, { sent: result.ok });
      if (!result.ok) {
        return json2({
          ok: false,
          device_id: deviceId,
          error: result.error,
          detail: result.detail ?? void 0,
          fcm_send_id: result.fcm_send_id
        });
      }
      return json2({ ok: true, device_id: deviceId, message_id: result.message_id, fcm_send_id: result.fcm_send_id });
    }
    if (path === "/api/admin/profile" && method === "GET") {
      const sess = await licenceWebSession();
      if (!sess || !await isAdminUser(env.DB, sess.email)) return adminNotFound();
      const tenant = await getTenantByOwnerEmail(env.DB);
      const licence = await licenceWebLicenceFor(sess.email);
      const deviceCount = await env.DB.prepare("SELECT COUNT(*) AS n FROM devices").bind().first();
      const deviceRows = await env.DB.prepare(
        "SELECT device_id, last_seen, enabled FROM devices ORDER BY last_seen DESC LIMIT 5"
      ).all();
      return json2({
        ok: true,
        email: sess.email,
        is_admin: true,
        tenant: tenant ? { id: tenant.id, plan_tier: tenant.plan_tier } : null,
        licence: licence ? { key_masked: licence.key_masked, status: licence.status } : null,
        devices: {
          count: deviceCount?.n ?? 0,
          recent: (deviceRows.results ?? []).map((d) => ({ device_id: d.device_id, last_seen: d.last_seen, enabled: !!d.enabled }))
        },
        session: { expires_at: sess.expires_at }
      });
    }
    if (path === "/api/admin/overview" && method === "GET") {
      const sess = await licenceWebSession();
      if (!sess || !await isAdminUser(env.DB, sess.email)) return adminNotFound();
      return json2({ ok: true, ...await adminOverview(env.DB, VERSION) });
    }
    if (path === "/api/admin/keys" && method === "GET") {
      const sess = await licenceWebSession();
      if (!sess || !await isAdminUser(env.DB, sess.email)) return adminNotFound();
      const tenant = await getTenantByOwnerEmail(env.DB);
      return json2({
        ok: true,
        has_gemini_key: !!tenant?.gemini_key_enc,
        has_groq_key: !!tenant?.groq_key_enc,
        founder_gemini_key_set: !!env.FOUNDER_GEMINI_KEY,
        founder_groq_key_set: !!env.FOUNDER_GROQ_KEY,
        github_admin_token_set: !!env.GITHUB_ADMIN_TOKEN
      });
    }
    if (path === "/api/admin/keys/gemini" && method === "POST") {
      const sess = await licenceWebSession();
      if (!sess || !await isAdminUser(env.DB, sess.email)) return adminNotFound();
      const body = await readJson(request);
      const key = typeof body.gemini_key === "string" ? body.gemini_key : "";
      if (!key) return json2({ error: "bad_request" }, 400);
      const tenant = await getTenantByOwnerEmail(env.DB);
      if (!tenant) return json2({ error: "tenant_not_found" }, 404);
      if (!env.KEY_ENC_SECRET) return json2({ error: "key_vault_not_configured" }, 500);
      const valid = await validateGeminiKey(key);
      if (!valid) return json2({ error: "invalid_key" }, 400);
      const master = await importMasterKey(env.KEY_ENC_SECRET);
      const enc = await encryptTenantKey(master, key);
      await env.DB.prepare("UPDATE tenants SET gemini_key_enc = ? WHERE id = ?").bind(enc, tenant.id).run();
      await insertKeyAudit(env.DB, { tenantId: tenant.id, keyKind: "gemini", action: "set", actor: "admin-website" });
      return json2({ ok: true });
    }
    if (path === "/api/admin/keys/groq" && method === "POST") {
      const sess = await licenceWebSession();
      if (!sess || !await isAdminUser(env.DB, sess.email)) return adminNotFound();
      const body = await readJson(request);
      const key = typeof body.groq_key === "string" ? body.groq_key : "";
      if (!key) return json2({ error: "bad_request" }, 400);
      const tenant = await getTenantByOwnerEmail(env.DB);
      if (!tenant) return json2({ error: "tenant_not_found" }, 404);
      if (!env.KEY_ENC_SECRET) return json2({ error: "key_vault_not_configured" }, 500);
      const valid = await validateGroqKey(key);
      if (!valid) return json2({ error: "invalid_key" }, 400);
      const master = await importMasterKey(env.KEY_ENC_SECRET);
      const enc = await encryptTenantKey(master, key);
      await env.DB.prepare("UPDATE tenants SET groq_key_enc = ? WHERE id = ?").bind(enc, tenant.id).run();
      await insertKeyAudit(env.DB, { tenantId: tenant.id, keyKind: "groq", action: "set", actor: "admin-website" });
      return json2({ ok: true });
    }
    if ((path === "/api/licence-web/signup" || path === "/api/licence-web/login") && method === "POST") {
      const purpose = path.endsWith("/signup") ? "signup" : "login";
      const body = await readJson(request);
      const email = normalizeEmail(typeof body.email === "string" ? body.email : "");
      const valid = isValidEmail(email);
      if (!valid.ok) return json2({ error: valid.error }, 400);
      const rlEmail = await checkRateLimit(env, "licenceWebSignup", email);
      if (!rlEmail.allowed) return rateLimited(rlEmail);
      const rlIp = await checkRateLimit(env, "licenceWebSignupIp", clientIp(request));
      if (!rlIp.allowed) return rateLimited(rlIp);
      const user = await env.DB.prepare("SELECT email, email_verified FROM licence_web_users WHERE email = ?").bind(email).first();
      if (purpose === "login" && !user) return json2({ ok: true, email });
      if (!await licenceWebDailyCap()) return json2({ error: "email_daily_cap" }, 503);
      if (!user) {
        await env.DB.prepare(
          "INSERT INTO licence_web_users (email, email_verified, created_at, last_login_at) VALUES (?, 0, ?, NULL)"
        ).bind(email, Date.now()).run();
      }
      const { code, codeHash } = await newEmailCode();
      const nowMs = Date.now();
      await env.DB.prepare("DELETE FROM licence_email_codes WHERE email = ? AND purpose = ?").bind(email, purpose).run();
      await env.DB.prepare(
        "INSERT INTO licence_email_codes (email, purpose, code_hash, expires_at, attempts, created_at) VALUES (?, ?, ?, ?, 0, ?)"
      ).bind(email, purpose, codeHash, nowMs + LICENCE_CODE_TTL_MS, nowMs).run();
      const sent = await sendEmailWithRecord(env, env.DB, { tenantId: "licence-web", kind: "licence_web_code", to: email, ...licenceCodeEmailContent(code, purpose) });
      if (!sent.ok) {
        await env.DB.prepare("DELETE FROM licence_email_codes WHERE email = ? AND purpose = ?").bind(email, purpose).run();
        return json2({ error: sent.error === "not_configured" ? "email_not_configured" : "email_failed" }, 503);
      }
      return json2({ ok: true, email });
    }
    if (path === "/api/licence-web/verify" && method === "POST") {
      const body = await readJson(request);
      const email = normalizeEmail(typeof body.email === "string" ? body.email : "");
      const code = typeof body.code === "string" ? body.code : "";
      const purpose = body.purpose === "login" ? "login" : "signup";
      if (!email || !code) return json2({ error: "bad_request" }, 400);
      const rl = await checkRateLimit(env, "licenceWebVerify", email);
      if (!rl.allowed) return rateLimited(rl);
      const row = await env.DB.prepare(
        "SELECT code_hash, expires_at, attempts FROM licence_email_codes WHERE email = ? AND purpose = ?"
      ).bind(email, purpose).first();
      if (!row || row.expires_at < Date.now() || row.attempts >= LICENCE_CODE_MAX_ATTEMPTS) {
        return json2({ error: "verification_failed", detail: "Code galat ya expire ho gaya \u2014 naya code mangao" }, 400);
      }
      if (!await verifyEmailCode(code, row.code_hash)) {
        await env.DB.prepare("UPDATE licence_email_codes SET attempts = ? WHERE email = ? AND purpose = ?").bind(row.attempts + 1, email, purpose).run();
        return json2({ error: "verification_failed", detail: "Code galat hai \u2014 dobara try karo" }, 400);
      }
      await env.DB.prepare("DELETE FROM licence_email_codes WHERE email = ? AND purpose = ?").bind(email, purpose).run();
      const user = await env.DB.prepare("SELECT email, email_verified FROM licence_web_users WHERE email = ?").bind(email).first();
      if (!user) return json2({ error: "verification_failed" }, 400);
      const nowMs = Date.now();
      if (purpose === "signup") {
        await env.DB.prepare("UPDATE licence_web_users SET email_verified = ?, last_login_at = ? WHERE email = ?").bind(1, nowMs, email).run();
      } else {
        await env.DB.prepare("UPDATE licence_web_users SET email_verified = ?, last_login_at = ? WHERE email = ?").bind(1, nowMs, email).run();
      }
      const { token, tokenHash } = await newSessionToken();
      await env.DB.prepare(
        "INSERT INTO licence_web_sessions (token_hash, email, created_at, expires_at, last_seen_at) VALUES (?, ?, ?, ?, ?)"
      ).bind(tokenHash, email, nowMs, nowMs + LICENCE_SESSION_TTL_MS, nowMs).run();
      await ensureTenantForEmail(env.DB, email);
      await insertTrace(env.DB, email, "", "licence_web_verify", { purpose });
      return json2({ ok: true, email }, 200, { "Set-Cookie": sessionCookie(token, Math.floor(LICENCE_SESSION_TTL_MS / 1e3)) });
    }
    if (path === "/api/licence-web/logout" && method === "POST") {
      const cookie = request.headers.get("cookie") ?? "";
      const m = cookie.match(new RegExp(`(?:^|;\\s*)${LICENCE_SESSION_COOKIE}=([^;]+)`));
      if (m) {
        const tokenHash = await hashSessionToken(m[1]);
        await env.DB.prepare("DELETE FROM licence_web_sessions WHERE token_hash = ?").bind(tokenHash).run();
      }
      return json2({ ok: true }, 200, { "Set-Cookie": clearSessionCookie() });
    }
    if (path === "/api/licence-web/me" && method === "GET") {
      const sess = await licenceWebSession();
      if (!sess) return adminUnauthorized("Requires a licence-web session \u2014 sign in on /licence/login");
      const user = await env.DB.prepare("SELECT email_verified FROM licence_web_users WHERE email = ?").bind(sess.email).first();
      const lic = await licenceWebLicenceFor(sess.email);
      return json2({ ok: true, email: sess.email, verified: user?.email_verified === 1, licence: lic }, 200, NO_STORE_HEADERS);
    }
    if (path === "/api/licence-web/generate" && method === "POST") {
      if (!licenceWebOriginOk()) return json2({ error: "forbidden" }, 403);
      const sess = await licenceWebSession();
      if (!sess) return adminUnauthorized("Requires a licence-web session \u2014 sign in on /licence/login");
      const rl = await checkRateLimit(env, "licenceWebGenerate", sess.email);
      if (!rl.allowed) return rateLimited(rl);
      const user = await env.DB.prepare("SELECT email_verified FROM licence_web_users WHERE email = ?").bind(sess.email).first();
      if (!user || user.email_verified !== 1) return json2({ error: "email_not_verified" }, 403);
      if (!env.LICENCE_ADMIN_TOKEN) return json2({ error: "licence_not_configured" }, 503);
      const res = await licenceWorkerCall("/api/licence/generate", { user_id: sess.email });
      if (res.status !== 200) return json2(res.body, res.status);
      const lic = res.body.licence;
      if (!lic) return json2({ error: "generate_failed" }, 500);
      const existing = res.body.existing === true;
      await insertTrace(env.DB, sess.email, "", "licence_web_generate", { existing });
      if (existing) {
        return json2({
          ok: true,
          existing: true,
          licence: {
            key_masked: maskLicenceKey(String(lic.key ?? "")),
            user_id: lic.user_id,
            device_id: lic.device_id ?? null,
            status: lic.status,
            created_at: lic.created_at
          }
        });
      }
      return json2({ ok: true, existing: false, licence: lic });
    }
    if (path === "/api/licence-web/release" && method === "POST") {
      if (!licenceWebOriginOk()) return json2({ error: "forbidden" }, 403);
      const sess = await licenceWebSession();
      if (!sess) return adminUnauthorized("Requires a licence-web session \u2014 sign in on /licence/login");
      if (!env.LICENCE_ADMIN_TOKEN) return json2({ error: "licence_not_configured" }, 503);
      const row = await env.DB.prepare("SELECT key, device_id FROM licences WHERE user_id = ? AND status = 'active' ORDER BY created_at DESC LIMIT 1").bind(sess.email).first();
      if (!row) return json2({ error: "licence_not_found" }, 404);
      const res = await licenceWorkerCall("/api/licence/release", { key: row.key });
      if (res.status !== 200) return json2(res.body, res.status);
      let deviceFreed = false;
      if (row.device_id) {
        const freed = await unpairDevice(env.DB, row.device_id);
        deviceFreed = freed.deviceDisabled;
      }
      await insertTrace(env.DB, sess.email, "", "licence_web_release", { device_freed: deviceFreed });
      return json2({ ok: true, released: true, device_freed: deviceFreed });
    }
    if (path === "/api/billing/web/subscribe" && method === "POST") {
      if (!licenceWebOriginOk()) return json2({ error: "forbidden" }, 403);
      const sess = await licenceWebSession();
      if (!sess) return adminUnauthorized("Requires a licence-web session \u2014 sign in on /licence/login");
      const ensured = await ensureTenantForEmail(env.DB, sess.email);
      if (!ensured) return json2({ error: "tenant_not_found" }, 404);
      const tenant = ensured.tenant;
      const rl = await checkRateLimit(env, "billing", tenant.id);
      if (!rl.allowed) return rateLimited(rl);
      if (tenant.email_verified !== 1) return json2({ error: "email_not_verified" }, 403);
      const body = await readJson(request);
      const planTier = typeof body.plan_tier === "string" ? body.plan_tier : "";
      const period = typeof body.billing_period === "string" ? body.billing_period : "";
      if (planTier !== "pro" && planTier !== "business" || period !== "monthly" && period !== "annual") {
        return json2({ error: "bad_request" }, 400);
      }
      const open = await getOpenSubscription(env.DB, tenant.id);
      if (open) {
        return json2(
          { error: "subscription_exists", subscription_id: open.id, status: open.status, plan_tier: open.plan_tier, billing_period: open.billing_period, amount_paise: open.amount_paise },
          409
        );
      }
      const vpa = await getAdminSetting(env.DB, "upi_vpa");
      if (!vpa) {
        return json2({ error: "payment_not_ready", detail: PAYMENT_NOT_READY_DETAIL }, 503);
      }
      const amount = subscriptionAmountPaise(planTier, period);
      const sub = await createSubscription(env.DB, {
        tenant_id: tenant.id,
        plan_tier: planTier,
        billing_period: period,
        amount_paise: amount
      });
      return json2({
        ok: true,
        subscription_id: sub.id,
        plan_tier: planTier,
        billing_period: period,
        amount_paise: amount,
        upi_link: upiLink(vpa, amount, planTier, period),
        status: "pending_payment",
        utr_expires_at: new Date(Date.parse(sub.created_at) + UTR_SUBMIT_WINDOW_MS).toISOString()
      });
    }
    if (path === "/api/billing/web/utr" && method === "POST") {
      if (!licenceWebOriginOk()) return json2({ error: "forbidden" }, 403);
      const sess = await licenceWebSession();
      if (!sess) return adminUnauthorized("Requires a licence-web session \u2014 sign in on /licence/login");
      const tenant = await getTenantByEmail(env.DB, sess.email);
      if (!tenant) return json2({ error: "tenant_not_found" }, 404);
      const body = await readJson(request);
      const subscriptionId = typeof body.subscription_id === "string" ? body.subscription_id : "";
      const utr = typeof body.utr === "string" ? body.utr : "";
      if (!subscriptionId || !utr) return json2({ error: "bad_request" }, 400);
      const sub = await getSubscription(env.DB, subscriptionId);
      if (!sub) return json2({ error: "subscription_not_found" }, 404);
      if (sub.tenant_id !== tenant.id) return json2({ error: "forbidden" }, 403);
      const rl = await checkRateLimit(env, "billing", tenant.id);
      if (!rl.allowed) return rateLimited(rl);
      const res = await submitUtr(env.DB, {
        subscription: sub,
        utr,
        note: typeof body.note === "string" ? body.note : null,
        payment_date: typeof body.payment_date === "string" ? body.payment_date : null
      });
      if (!res.ok) {
        const status = res.error === "invalid_utr" ? 400 : 409;
        return json2({ error: res.error }, status);
      }
      return json2({ ok: true, payment_id: res.payment_id, status: "utr_submitted" });
    }
    if (path === "/api/billing/web/state" && method === "GET") {
      const sess = await licenceWebSession();
      if (!sess) return adminUnauthorized("Requires a licence-web session \u2014 sign in on /licence/login");
      const ensured = await ensureTenantForEmail(env.DB, sess.email);
      if (!ensured) return json2({ error: "tenant_not_found" }, 404);
      return json2({ ok: true, email: sess.email, plan: await getPlanState(env.DB, ensured.tenant) }, 200, NO_STORE_HEADERS);
    }
    if (path === "/api/billing/web/trial" && method === "POST") {
      if (!licenceWebOriginOk()) return json2({ error: "forbidden" }, 403);
      const sess = await licenceWebSession();
      if (!sess) return adminUnauthorized("Requires a licence-web session \u2014 sign in on /licence/login");
      const ensured = await ensureTenantForEmail(env.DB, sess.email);
      if (!ensured) return json2({ error: "tenant_not_found" }, 404);
      const rl = await checkRateLimit(env, "billing", ensured.tenant.id);
      if (!rl.allowed) return rateLimited(rl);
      const res = await startProTrial(env.DB, ensured.tenant);
      if (!res.ok) return json2({ error: res.error }, 409);
      await insertTrace(env.DB, ensured.tenant.id, "", "trial_started", { subscription_id: res.subscription_id });
      return json2({ ok: true, state: "trial", plan_tier: "pro", expires_at: res.expires_at });
    }
    if (path === "/api/support/ticket" && method === "POST") {
      if (!licenceWebOriginOk()) return json2({ error: "forbidden" }, 403);
      const sess = await licenceWebSession();
      if (!sess) return adminUnauthorized("Requires a licence-web session \u2014 sign in on /licence/login");
      const rl = await checkRateLimit(env, "billing", sess.email);
      if (!rl.allowed) return rateLimited(rl);
      const body = await readJson(request);
      const res = await createSupportTicket(
        env.DB,
        sess.email,
        typeof body.category === "string" ? body.category : "",
        typeof body.message === "string" ? body.message : ""
      );
      if (!res.ok) return json2({ error: res.error }, 400);
      return json2({ ok: true, ticket_id: res.ticket_id, status: "open" });
    }
    if (path === "/api/support/mine" && method === "GET") {
      const sess = await licenceWebSession();
      if (!sess) return adminUnauthorized("Requires a licence-web session \u2014 sign in on /licence/login");
      return json2({ ok: true, tickets: await listSupportTickets(env.DB, { email: sess.email }) }, 200, NO_STORE_HEADERS);
    }
    if (path === "/api/admin/support" && method === "GET") {
      const sess = await licenceWebSession();
      if (!sess || !await isAdminUser(env.DB, sess.email)) return adminNotFound();
      return json2({ ok: true, tickets: await listSupportTickets(env.DB, { limit: 100 }) }, 200, NO_STORE_HEADERS);
    }
    if (path === "/api/admin/support/decide" && method === "POST") {
      const sess = await licenceWebSession();
      if (!sess || !await isAdminUser(env.DB, sess.email)) return adminNotFound();
      const body = await readJson(request);
      const res = await decideSupportTicket(
        env.DB,
        typeof body.ticket_id === "string" ? body.ticket_id : "",
        typeof body.status === "string" ? body.status : "",
        typeof body.admin_note === "string" ? body.admin_note : null
      );
      if (!res.ok) return json2({ error: res.error }, res.error === "ticket_not_found" ? 404 : 400);
      return json2({ ok: true });
    }
    if (path === "/api/admin/users" && method === "GET") {
      const sess = await licenceWebSession();
      if (!sess || !await isAdminUser(env.DB, sess.email)) return adminNotFound();
      const rows = await env.DB.prepare(
        "SELECT email, email_verified, created_at FROM licence_web_users ORDER BY created_at DESC LIMIT 100"
      ).all();
      const users = [];
      for (const u of rows.results ?? []) {
        const tenant = await getTenantByEmail(env.DB, u.email);
        const lic = await licenceWebLicenceFor(u.email);
        users.push({
          email: u.email,
          email_verified: u.email_verified === 1,
          plan_tier: tenant?.plan_tier ?? null,
          licence_masked: lic?.key_masked ?? null,
          created_at: new Date(u.created_at).toISOString()
        });
      }
      return json2({ ok: true, users, count: users.length }, 200, NO_STORE_HEADERS);
    }
    if (path === "/api/licence-web/admin/licences" && method === "GET") {
      if (!isBillingAdmin()) return adminUnauthorized("Requires x-admin-token (admin token)");
      const limit = Math.min(50, Math.max(1, Number(url.searchParams.get("limit") ?? "20") || 20));
      const offset = Math.max(0, Number(url.searchParams.get("offset") ?? "0") || 0);
      const rows = await env.DB.prepare(
        `SELECT key, user_id, device_id, status, created_at FROM licences ORDER BY created_at DESC LIMIT ${limit + offset}`
      ).all();
      const all = rows.results ?? [];
      const page = all.slice(offset, offset + limit);
      return json2({ ok: true, licences: page, count: page.length });
    }
    if (path === "/api/licence-web/admin/revoke" && method === "POST") {
      if (!isBillingAdmin()) return adminUnauthorized("Requires x-admin-token (admin token)");
      const body = await readJson(request);
      const key = typeof body.key === "string" ? body.key.trim().toUpperCase() : "";
      if (!key) return json2({ error: "bad_request" }, 400);
      const row = await env.DB.prepare("SELECT key, user_id, status FROM licences WHERE key = ?").bind(key).first();
      if (!row) return json2({ error: "licence_not_found" }, 404);
      if (row.status === "revoked") return json2({ ok: true, key, revoked: true, already: true });
      await env.DB.prepare("UPDATE licences SET status = ? WHERE key = ?").bind("revoked", key).run();
      await insertTrace(env.DB, row.user_id, "", "licence_web_revoke", {});
      return json2({ ok: true, key, revoked: true });
    }
    return json2({ error: "not_found" }, 404);
    return json2({ error: "not_found" }, 404);
  } catch (e) {
    observe(ctx, captureError(env, e, { route: "handleRequest" }));
    return json2({ error: "server_error", detail: String(e?.message ?? e) }, 500);
  }
}
var hub_default = {
  async fetch(request, env, ctx) {
    return handleRequest(request, env, ctx);
  },
  // B-3: Cloudflare Cron Trigger (wrangler.toml [triggers]) — the hub
  // ticks itself every 5 min, so due scheduled_jobs fire even when
  // GitHub's scheduler drops/delays the dispatcher. Same runner as the
  // HTTP tick; idempotency prevents double-fires with GitHub ticks.
  async scheduled(event, env, ctx) {
    ctx.waitUntil(
      runCronTick(env, "cf-cron", event.cron, event.scheduledTime).then(
        (r) => console.log("cf-cron tick", JSON.stringify(r)),
        (e) => console.log("cf-cron tick failed", String(e?.message ?? e))
      )
    );
  }
};
export {
  JarvisHub,
  auditAdminAction,
  hub_default as default,
  handleRequest,
  isAdminAuthed,
  isAdminSession,
  observe,
  route,
  runCronTick
};
