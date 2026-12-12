/**
 * Hub v49 tests — /api/frames (H2-1 / Browser G8).
 *
 * POST /api/frames (upload) · GET /api/frames (list, metadata-only) ·
 * GET /api/frames/:id (one frame + image bytes) · DELETE /api/frames/:id ·
 * POST /api/captcha/solve accepts frame_id (stored frame feeds the
 * vision chain) · migration 0038 hub_frames · VERSION 49.
 *
 * Auth on every frames route is authorizeDocsRequest (device-signed
 * or x-internal-secret), tenant-scoped — with the deliberate,
 * brief-specified difference from the /api/memory/* siblings: an
 * unauthenticated caller gets 404 {"error":"not_found"} (the
 * unknown-route shape), never 401/403, so nothing about the endpoint
 * or a frame id leaks. Cross-tenant frame ids are 404
 * frame_not_found for the same reason.
 *
 * Upstream Gemini is a MOCKED fetch — no real key, no network.
 */
import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { FakeD1 } from "./fake-d1";
import { handleRequest, type Env } from "../src/hub";
import { bytesToBase64 } from "../src/crypto";
import { MAX_CAPTCHA_IMAGE_BYTES } from "../src/captcha";
import { MODEL_35 } from "../src/router";
import { encryptTenantKey, importMasterKey } from "../src/keyvault";
import { RATE_LIMITS, resetRateLimitFallback } from "../src/ratelimit";
import {
  FRAMES_CAP_PER_TENANT,
  MAX_FRAME_B64_LENGTH,
  deleteFrame,
  frameMeta,
  getFrame,
  listFrames,
  newFrameId,
  storeFrame,
  validateFrameUpload,
} from "../src/frames";

const FIXED_NOW = Date.UTC(2026, 10, 22, 1, 0, 0);
const INTERNAL = { "x-internal-secret": "test-internal" };
/** Small valid base64 "PNG" (test fixture — not a real image). */
const FRAME_B64 = Buffer.from("fake-frame-png-bytes").toString("base64");
const TILES_JSON = JSON.stringify({ kind: "tiles", grid_rows: 3, grid_cols: 3, tiles: [0, 4, 7], confidence: 0.87 });

function fakeEnv(db: FakeD1, overrides: Partial<Env> = {}): Env {
  return {
    DB: db as unknown as Env["DB"],
    JWT_SECRET: "test-jwt",
    INTERNAL_SECRET: "test-internal",
    LLM_ADMIN_TOKEN: "test-admin",
    KEY_ENC_SECRET: "test-key-enc",
    ...overrides,
  } as Env;
}

async function seedTenant(db: FakeD1, id = "t-1"): Promise<void> {
  await db
    .prepare(
      "INSERT INTO tenants (id, owner_email, plan_tier, billing_mode, gemini_key_enc, pii_consent, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(id, `${id}@example.com`, "pro", "byok", null, 0, FIXED_NOW)
    .run();
}

async function makeMasterKeyB64(): Promise<string> {
  const k = (await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, true, ["encrypt", "decrypt"])) as CryptoKey;
  const raw = new Uint8Array((await crypto.subtle.exportKey("raw", k)) as ArrayBuffer);
  return bytesToBase64(raw);
}

async function seedTenantWithKeys(
  db: FakeD1,
  id: string,
  masterB64: string,
  opts: { geminiKey?: string | null; groqKey?: string | null } = {},
): Promise<void> {
  const master = await importMasterKey(masterB64);
  const geminiKey = opts.geminiKey === undefined ? "TEST-GEMINI-KEY-1" : opts.geminiKey;
  const groqKey = opts.groqKey === undefined ? "gsk_test_groq_key_1" : opts.groqKey;
  const keyEnc = geminiKey === null ? null : await encryptTenantKey(master, geminiKey);
  const groqKeyEnc = groqKey === null ? null : await encryptTenantKey(master, groqKey);
  await db
    .prepare("INSERT INTO tenants (id, owner_email, plan_tier, billing_mode, gemini_key_enc, groq_key_enc, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
    .bind(id, `${id}@example.com`, "pro", "byok", keyEnc, groqKeyEnc, FIXED_NOW)
    .run();
}

async function callHub(
  db: FakeD1,
  method: string,
  path: string,
  body: unknown = null,
  opts: { headers?: Record<string, string>; env?: Env } = {},
): Promise<{ status: number; body: Record<string, unknown>; text: string }> {
  const headers: Record<string, string> = { ...(opts.headers ?? {}) };
  if (body !== null) headers["Content-Type"] = "application/json";
  const res = await handleRequest(
    new Request(`https://hub${path}`, {
      method,
      headers,
      body: body === null ? undefined : JSON.stringify(body),
    }),
    opts.env ?? fakeEnv(db),
  );
  const text = await res.text();
  let parsed: Record<string, unknown> = {};
  try {
    parsed = JSON.parse(text) as Record<string, unknown>;
  } catch {
    parsed = {};
  }
  return { status: res.status, body: parsed, text };
}

function uploadBody(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return { tenant_id: "t-1", image_b64: FRAME_B64, content_type: "image/png", task_id: "bt-0000000000000001", ...overrides };
}

async function uploadFrame(db: FakeD1, overrides: Record<string, unknown> = {}): Promise<string> {
  const res = await callHub(db, "POST", "/api/frames", uploadBody(overrides), { headers: INTERNAL });
  expect(res.status).toBe(200);
  expect(typeof res.body.frame_id).toBe("string");
  return res.body.frame_id as string;
}

function okGeminiText(text: string): Response {
  return new Response(
    JSON.stringify({
      candidates: [{ content: { parts: [{ text }] }, finishReason: "STOP" }],
      usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 20 },
    }),
    { status: 200 },
  );
}

beforeEach(() => {
  resetRateLimitFallback();
  vi.unstubAllGlobals();
});

describe("frames.ts unit: validateFrameUpload", () => {
  it("missing image -> image_b64_required; empty string too", () => {
    expect(validateFrameUpload({})).toEqual({ ok: false, error: "image_b64_required" });
    expect(validateFrameUpload({ image_b64: "" })).toEqual({ ok: false, error: "image_b64_required" });
    expect(validateFrameUpload({ image_b64: 42 })).toEqual({ ok: false, error: "image_b64_required" });
  });

  it("bad base64 chars -> invalid_image", () => {
    expect(validateFrameUpload({ image_b64: "not base64!!!" })).toEqual({ ok: false, error: "invalid_image" });
  });

  it("over the 273,000-char cap -> frame_too_large", () => {
    const big = Buffer.alloc(MAX_FRAME_B64_LENGTH, 0x41).toString("base64");
    expect(big.length).toBeGreaterThan(MAX_FRAME_B64_LENGTH);
    expect(validateFrameUpload({ image_b64: big })).toEqual({ ok: false, error: "frame_too_large" });
  });

  it("decoded over 200 KiB -> frame_too_large (same gate as captcha)", () => {
    const big = Buffer.alloc(MAX_CAPTCHA_IMAGE_BYTES + 1, 0x41).toString("base64");
    expect(validateFrameUpload({ image_b64: big })).toEqual({ ok: false, error: "frame_too_large" });
  });

  it("unknown content type -> unsupported_content_type; omitted defaults to image/jpeg", () => {
    expect(validateFrameUpload({ image_b64: FRAME_B64, content_type: "image/gif" })).toEqual({
      ok: false,
      error: "unsupported_content_type",
    });
    const d = validateFrameUpload({ image_b64: FRAME_B64 });
    expect(d.ok).toBe(true);
    if (d.ok) {
      expect(d.value.content_type).toBe("image/jpeg");
      expect(d.value.byte_size).toBe(Buffer.from("fake-frame-png-bytes").length);
      expect(d.value.task_id).toBeNull();
    }
    const p = validateFrameUpload({ image_b64: FRAME_B64, content_type: "image/png", task_id: "bt-1", url: "https://example.com", label: "login" });
    expect(p.ok).toBe(true);
    if (p.ok) expect(p.value.content_type).toBe("image/png");
  });

  it("bad meta strings -> bad_request (empty task_id, over-long url)", () => {
    expect(validateFrameUpload({ image_b64: FRAME_B64, task_id: "" })).toEqual({ ok: false, error: "bad_request" });
    expect(validateFrameUpload({ image_b64: FRAME_B64, url: "https://x.example/" + "a".repeat(2048) })).toEqual({
      ok: false,
      error: "bad_request",
    });
    expect(validateFrameUpload({ image_b64: FRAME_B64, task_id: 7 })).toEqual({ ok: false, error: "bad_request" });
  });

  it("whitespace in base64 is stripped before storing", () => {
    const spaced = FRAME_B64.slice(0, 8) + " \n " + FRAME_B64.slice(8);
    const r = validateFrameUpload({ image_b64: spaced });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.value.image_b64).toBe(FRAME_B64);
  });
});

describe("frames.ts unit: store/get/list/delete", () => {
  it("newFrameId shape is fr- + 16 hex", () => {
    expect(newFrameId()).toMatch(/^fr-[0-9a-f]{16}$/);
  });

  it("store then get returns the bytes; wrong tenant gets null", async () => {
    const db = new FakeD1();
    await seedTenant(db, "t-1");
    await seedTenant(db, "t-2");
    const stored = await storeFrame(db, {
      tenantId: "t-1",
      deviceId: "dev-1",
      image_b64: FRAME_B64,
      content_type: "image/png",
      task_id: "bt-1",
      job_id: null,
      url: "https://example.com/login",
      label: "login page",
      byte_size: 21,
      nowMs: FIXED_NOW,
    });
    expect(stored.id).toMatch(/^fr-[0-9a-f]{16}$/);
    const row = await getFrame(db, "t-1", stored.id);
    expect(row?.image_b64).toBe(FRAME_B64);
    expect(row?.content_type).toBe("image/png");
    expect(row?.url).toBe("https://example.com/login");
    expect(await getFrame(db, "t-2", stored.id)).toBeNull();
    expect(await getFrame(db, "t-1", "fr-0000000000000000")).toBeNull();
  });

  it("list is newest-first, metadata only, task filter works", async () => {
    const db = new FakeD1();
    await seedTenant(db, "t-1");
    const base = {
      tenantId: "t-1",
      deviceId: "dev-1",
      image_b64: FRAME_B64,
      content_type: "image/png" as const,
      job_id: null,
      url: null,
      label: null,
      byte_size: 21,
    };
    await storeFrame(db, { ...base, task_id: "bt-1", nowMs: FIXED_NOW });
    await storeFrame(db, { ...base, task_id: "bt-2", nowMs: FIXED_NOW + 1000 });
    await storeFrame(db, { ...base, task_id: "bt-1", nowMs: FIXED_NOW + 2000 });
    const all = await listFrames(db, "t-1", {});
    expect(all).toHaveLength(3);
    expect(all[0].task_id).toBe("bt-1");
    expect(all[0].created_at).toBe(FIXED_NOW + 2000);
    expect("image_b64" in all[0]).toBe(false);
    expect(frameMeta).toBeDefined();
    const filtered = await listFrames(db, "t-1", { taskId: "bt-1" });
    expect(filtered).toHaveLength(2);
    expect(filtered.every((f) => f.task_id === "bt-1")).toBe(true);
    const limited = await listFrames(db, "t-1", { limit: 1 });
    expect(limited).toHaveLength(1);
    expect(await listFrames(db, "t-2", {})).toHaveLength(0);
  });

  it("delete is tenant-scoped; second delete is false", async () => {
    const db = new FakeD1();
    await seedTenant(db, "t-1");
    await seedTenant(db, "t-2");
    const stored = await storeFrame(db, {
      tenantId: "t-1",
      deviceId: "dev-1",
      image_b64: FRAME_B64,
      content_type: "image/jpeg",
      task_id: null,
      job_id: null,
      url: null,
      label: null,
      byte_size: 21,
      nowMs: FIXED_NOW,
    });
    expect(await deleteFrame(db, "t-2", stored.id)).toEqual({ deleted: false });
    expect(await getFrame(db, "t-1", stored.id)).not.toBeNull();
    expect(await deleteFrame(db, "t-1", stored.id)).toEqual({ deleted: true });
    expect(await getFrame(db, "t-1", stored.id)).toBeNull();
    expect(await deleteFrame(db, "t-1", stored.id)).toEqual({ deleted: false });
  });

  it(`cap: storing ${FRAMES_CAP_PER_TENANT + 1} frames evicts the oldest, keeps 100`, async () => {
    const db = new FakeD1();
    await seedTenant(db, "t-1");
    const base = {
      tenantId: "t-1",
      deviceId: "dev-1",
      image_b64: FRAME_B64,
      content_type: "image/jpeg" as const,
      task_id: null,
      job_id: null,
      url: null,
      label: null,
      byte_size: 21,
    };
    let firstId = "";
    for (let i = 0; i <= FRAMES_CAP_PER_TENANT; i++) {
      const s = await storeFrame(db, { ...base, nowMs: FIXED_NOW + i });
      if (i === 0) firstId = s.id;
    }
    const countRow = await db
      .prepare("SELECT COUNT(*) AS n FROM hub_frames WHERE tenant_id = ?")
      .bind("t-1")
      .first<{ n: number }>();
    expect(countRow?.n).toBe(FRAMES_CAP_PER_TENANT);
    expect(await getFrame(db, "t-1", firstId)).toBeNull();
    // listFrames caps at 50 per call, so the newest page is 50 —
    // the count query above is the cap proof, not the list length.
    const page = await listFrames(db, "t-1", { limit: 200 });
    expect(page).toHaveLength(50);
    expect(page.some((f) => f.id === firstId)).toBe(false);
  });
});

describe("POST /api/frames route", () => {
  it("no secret -> 404 not_found (not 401); wrong secret -> 404", async () => {
    const db = new FakeD1();
    await seedTenant(db);
    const noAuth = await callHub(db, "POST", "/api/frames", uploadBody());
    expect(noAuth.status).toBe(404);
    expect(noAuth.body.error).toBe("not_found");
    const wrong = await callHub(db, "POST", "/api/frames", uploadBody(), { headers: { "x-internal-secret": "nope" } });
    expect(wrong.status).toBe(404);
    expect(wrong.body.error).toBe("not_found");
  });

  it("missing tenant -> 400; unknown tenant -> 404 tenant_not_found", async () => {
    const db = new FakeD1();
    const { tenant_id: _t, ...noTenant } = uploadBody();
    const missing = await callHub(db, "POST", "/api/frames", noTenant, { headers: INTERNAL });
    expect(missing.status).toBe(400);
    const unknown = await callHub(db, "POST", "/api/frames", uploadBody({ tenant_id: "t-ghost" }), { headers: INTERNAL });
    expect(unknown.status).toBe(404);
    expect(unknown.body.error).toBe("tenant_not_found");
  });

  it("validation errors keep their own 400 codes", async () => {
    const db = new FakeD1();
    await seedTenant(db);
    const { image_b64: _i, ...noImage } = uploadBody();
    expect((await callHub(db, "POST", "/api/frames", noImage, { headers: INTERNAL })).body.error).toBe("image_b64_required");
    const bad = await callHub(db, "POST", "/api/frames", uploadBody({ image_b64: "%%%" }), { headers: INTERNAL });
    expect(bad.status).toBe(400);
    expect(bad.body.error).toBe("invalid_image");
    const big = Buffer.alloc(MAX_CAPTCHA_IMAGE_BYTES + 1, 0x41).toString("base64");
    const tooBig = await callHub(db, "POST", "/api/frames", uploadBody({ image_b64: big }), { headers: INTERNAL });
    expect(tooBig.status).toBe(400);
    expect(tooBig.body.error).toBe("frame_too_large");
    const badType = await callHub(db, "POST", "/api/frames", uploadBody({ content_type: "image/gif" }), { headers: INTERNAL });
    expect(badType.status).toBe(400);
    expect(badType.body.error).toBe("unsupported_content_type");
  });

  it("upload 200: returns frame_id + size, stores the row + trace (ids only)", async () => {
    const db = new FakeD1();
    await seedTenant(db);
    const res = await callHub(db, "POST", "/api/frames", uploadBody(), { headers: INTERNAL });
    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);
    expect(String(res.body.frame_id)).toMatch(/^fr-[0-9a-f]{16}$/);
    expect(res.body.content_type).toBe("image/png");
    expect(res.body.byte_size).toBe(Buffer.from("fake-frame-png-bytes").length);
    expect(res.body.task_id).toBe("bt-0000000000000001");
    const row = await getFrame(db, "t-1", res.body.frame_id as string);
    expect(row?.image_b64).toBe(FRAME_B64);
    const traces = (await db.prepare("SELECT * FROM traces").all()).results as Record<string, unknown>[];
    expect(traces.some((t) => t.kind === "frame_upload")).toBe(true);
    expect(JSON.stringify(traces)).not.toContain(FRAME_B64);
  });
});

describe("GET /api/frames + GET/DELETE /api/frames/:id routes", () => {
  it("list unauth -> 404; get unauth -> 404; delete unauth -> 404", async () => {
    const db = new FakeD1();
    await seedTenant(db);
    const id = await uploadFrame(db);
    expect((await callHub(db, "GET", "/api/frames?tenant_id=t-1")).status).toBe(404);
    expect((await callHub(db, "GET", `/api/frames/${id}?tenant_id=t-1`)).status).toBe(404);
    expect((await callHub(db, "DELETE", `/api/frames/${id}?tenant_id=t-1`)).status).toBe(404);
  });

  it("list returns metadata only, newest first, task filter + limit cap 50", async () => {
    const db = new FakeD1();
    await seedTenant(db);
    // created_at is Date.now() ms: three back-to-back uploads can share a
    // millisecond, and ORDER BY created_at DESC ties are unordered
    // (FakeD1's stable sort keeps insertion order on ties), so the
    // "newest first" assertion flakes. Pin the clock to strictly
    // increasing values for the three uploads (same FIXED_NOW pattern
    // the storeFrame unit tests use via nowMs).
    let now = FIXED_NOW;
    const dateSpy = vi.spyOn(Date, "now").mockImplementation(() => (now += 1000));
    try {
      await uploadFrame(db, { task_id: "bt-1" });
      await uploadFrame(db, { task_id: "bt-2" });
      await uploadFrame(db, { task_id: "bt-1" });
    } finally {
      dateSpy.mockRestore();
    }
    const res = await callHub(db, "GET", "/api/frames?tenant_id=t-1", null, { headers: INTERNAL });
    expect(res.status).toBe(200);
    const frames = res.body.frames as Record<string, unknown>[];
    expect(frames).toHaveLength(3);
    expect(frames.every((f) => !("image_b64" in f))).toBe(true);
    expect(frames[0].task_id).toBe("bt-1");
    const filtered = await callHub(db, "GET", "/api/frames?tenant_id=t-1&task_id=bt-2", null, { headers: INTERNAL });
    expect((filtered.body.frames as unknown[])).toHaveLength(1);
    const capped = await callHub(db, "GET", "/api/frames?tenant_id=t-1&limit=200", null, { headers: INTERNAL });
    expect(capped.body.limit).toBe(50);
    const empty = await callHub(db, "GET", "/api/frames?tenant_id=t-1&task_id=bt-nope", null, { headers: INTERNAL });
    expect((empty.body.frames as unknown[])).toHaveLength(0);
  });

  it("get returns the bytes; unknown id + cross-tenant id are 404 frame_not_found", async () => {
    const db = new FakeD1();
    await seedTenant(db, "t-1");
    await seedTenant(db, "t-2");
    const id = await uploadFrame(db);
    const res = await callHub(db, "GET", `/api/frames/${id}?tenant_id=t-1`, null, { headers: INTERNAL });
    expect(res.status).toBe(200);
    expect(res.body.image_b64).toBe(FRAME_B64);
    expect((res.body.frame as Record<string, unknown>).id).toBe(id);
    expect((res.body.frame as Record<string, unknown>).content_type).toBe("image/png");
    const unknown = await callHub(db, "GET", "/api/frames/fr-0000000000000000?tenant_id=t-1", null, { headers: INTERNAL });
    expect(unknown.status).toBe(404);
    expect(unknown.body.error).toBe("frame_not_found");
    const cross = await callHub(db, "GET", `/api/frames/${id}?tenant_id=t-2`, null, { headers: INTERNAL });
    expect(cross.status).toBe(404);
    expect(cross.body.error).toBe("frame_not_found");
    const badPath = await callHub(db, "GET", "/api/frames/a/b?tenant_id=t-1", null, { headers: INTERNAL });
    expect(badPath.status).toBe(400);
  });

  it("delete removes the frame; second delete + get-after-delete are 404", async () => {
    const db = new FakeD1();
    await seedTenant(db);
    const id = await uploadFrame(db);
    const res = await callHub(db, "DELETE", `/api/frames/${id}?tenant_id=t-1`, null, { headers: INTERNAL });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true, deleted: true, frame_id: id });
    expect((await callHub(db, "GET", `/api/frames/${id}?tenant_id=t-1`, null, { headers: INTERNAL })).status).toBe(404);
    const again = await callHub(db, "DELETE", `/api/frames/${id}?tenant_id=t-1`, null, { headers: INTERNAL });
    expect(again.status).toBe(404);
    expect(again.body.error).toBe("frame_not_found");
    const traces = (await db.prepare("SELECT * FROM traces").all()).results as Record<string, unknown>[];
    expect(traces.some((t) => t.kind === "frame_delete")).toBe(true);
  });
});

describe("POST /api/captcha/solve with frame_id (hub v49)", () => {
  function solveBody(overrides: Record<string, unknown> = {}): Record<string, unknown> {
    return {
      tenant_id: "t-1",
      task_id: "bt-0000000000000001",
      site: "example.com",
      challenge_type: "recaptcha_grid",
      auto_solve_allowed: true,
      ...overrides,
    };
  }

  it("unknown frame_id -> 404 frame_not_found (no vision call)", async () => {
    const db = new FakeD1();
    const master = await makeMasterKeyB64();
    await seedTenantWithKeys(db, "t-1", master);
    const res = await callHub(db, "POST", "/api/captcha/solve", solveBody({ frame_id: "fr-0000000000000000" }), {
      headers: INTERNAL,
      env: fakeEnv(db, { KEY_ENC_SECRET: master }),
    });
    expect(res.status).toBe(404);
    expect(res.body.error).toBe("frame_not_found");
  });

  it("stored frame + key-less tenant -> 402 byok_required (resolution reached the solver)", async () => {
    const db = new FakeD1();
    const master = await makeMasterKeyB64();
    await seedTenantWithKeys(db, "t-1", master, { geminiKey: null, groqKey: null });
    const id = await uploadFrame(db);
    const res = await callHub(db, "POST", "/api/captcha/solve", solveBody({ frame_id: id }), {
      headers: INTERNAL,
      env: fakeEnv(db, { KEY_ENC_SECRET: master }),
    });
    expect(res.status).toBe(402);
    expect(res.body.error).toBe("byok_required");
    expect(res.body.fallback).toBe("human_assist");
  });

  it("stored frame feeds the vision chain (mocked Gemini sees the frame bytes, 200 ok:true)", async () => {
    const db = new FakeD1();
    const master = await makeMasterKeyB64();
    await seedTenantWithKeys(db, "t-1", master);
    const id = await uploadFrame(db);
    const calls: { url: string; body: string }[] = [];
    vi.stubGlobal(
      "fetch",
      async (url: unknown, init?: { body?: unknown }) => {
        const u = String(url);
        calls.push({ url: u, body: String(init?.body ?? "") });
        if (u.includes("generativelanguage.googleapis.com")) return okGeminiText(TILES_JSON);
        return new Response(JSON.stringify({ error: "unexpected fetch " + u }), { status: 500 });
      },
    );
    const res = await callHub(db, "POST", "/api/captcha/solve", solveBody({ frame_id: id }), {
      headers: INTERNAL,
      env: fakeEnv(db, { KEY_ENC_SECRET: master }),
    });
    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);
    expect(res.body.model).toBe(MODEL_35);
    expect(res.body.answer).toEqual({ kind: "tiles", grid_rows: 3, grid_cols: 3, tiles: [0, 4, 7] });
    expect(calls.some((c) => c.body.includes(FRAME_B64))).toBe(true);
  });

  it("explicit image_b64 wins over frame_id (no frame lookup needed)", async () => {
    const db = new FakeD1();
    const master = await makeMasterKeyB64();
    await seedTenantWithKeys(db, "t-1", master, { geminiKey: null, groqKey: null });
    const res = await callHub(
      db,
      "POST",
      "/api/captcha/solve",
      solveBody({ frame_id: "fr-0000000000000000", image_b64: FRAME_B64 }),
      { headers: INTERNAL, env: fakeEnv(db, { KEY_ENC_SECRET: master }) },
    );
    expect(res.status).toBe(402);
    expect(res.body.error).toBe("byok_required");
  });
});

describe("migration 0038 (hub_frames) + VERSION 49", () => {
  it("frames rate-limit bucket exists (30/min)", () => {
    expect(RATE_LIMITS.frames).toEqual({ limit: 30, windowMs: 60_000 });
  });

  it("0038 creates hub_frames + indexes + records itself; non-destructive", () => {
    const sql = readFileSync(new URL("../d1/migrations/0038_hub_frames.sql", import.meta.url), "utf8");
    expect(sql).toContain("CREATE TABLE IF NOT EXISTS hub_frames (");
    expect(sql).toContain("id TEXT PRIMARY KEY");
    expect(sql).toContain("tenant_id TEXT NOT NULL");
    expect(sql).toContain("image_b64 TEXT NOT NULL");
    expect(sql).toContain("byte_size INTEGER NOT NULL");
    expect(sql).toContain("CREATE INDEX IF NOT EXISTS idx_hub_frames_tenant_created ON hub_frames(tenant_id, created_at DESC)");
    expect(sql).toContain("CREATE INDEX IF NOT EXISTS idx_hub_frames_task ON hub_frames(tenant_id, task_id)");
    expect(sql).toContain(
      "INSERT OR IGNORE INTO d1_migrations (name, applied_at) VALUES ('0038_hub_frames.sql'",
    );
    const code = sql.replace(/--[^\n]*/g, "").replace(/\/\*[\s\S]*?\*\//g, "");
    expect(code).not.toMatch(/DROP\s+TABLE/i);
    expect(code).not.toMatch(/TRUNCATE/i);
    expect(code).not.toMatch(/DELETE\s+FROM/i);
    expect(code.toLowerCase()).not.toContain("secret");
  });

  it("/health reports version 55; /download footer is Hub v64", async () => {
    const db = new FakeD1();
    const health = await callHub(db, "GET", "/health");
    expect(health.status).toBe(200);
    expect(health.body.version).toBe("64");
    const dl = await callHub(db, "GET", "/download");
    expect(dl.status).toBe(200);
    expect(dl.text).toContain("Hub v64");
    expect(dl.text).toContain("The current hub version is v64.");
  });
});
