// Admin Panel Slice 4 (hub v26) — training management from /admin:
// learned patterns list/get/edit/delete, trained docs (memories)
// list/delete/re-sync (metadata only — content never returned),
// per-run training report from traces kind 'admin_train'.
// Patterns: admin-slice3.test.ts (seedAdminSession/callHub/auditRows).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeD1 } from "./fake-d1";
import { handleRequest, type Env } from "../src/hub";
import { OWNER_ADMIN_EMAIL, adminDashboardPage } from "../src/admin";
import { newSessionToken } from "../src/licence-web";
import { sha256Hex } from "../src/docs";
import { resyncTrainingMemory } from "../src/training";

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

async function ownerCookie(db: FakeD1): Promise<string> {
  const token = await seedAdminSession(db, OWNER_ADMIN_EMAIL, 1);
  return `lic_session=${token}`;
}

async function seedPattern(
  db: FakeD1,
  opts: {
    id: string;
    template: string;
    source?: string;
    use_count?: number;
    first_seen?: number;
    last_seen?: number;
    approved?: number;
  },
): Promise<void> {
  const hash = await sha256Hex(opts.template);
  await db
    .prepare(
      "INSERT INTO learned_patterns (id, template_hash, template, use_count, first_seen, last_seen, approved, source) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(
      opts.id,
      hash,
      opts.template,
      opts.use_count ?? 1,
      opts.first_seen ?? 1700000000000,
      opts.last_seen ?? 1700000000000,
      opts.approved ?? 1,
      opts.source ?? "admin",
    )
    .run();
}

async function seedMemory(
  db: FakeD1,
  opts: {
    id: number;
    tenant_id?: string;
    content: string;
    embedding?: string | null;
    kind: string;
    created_at?: number;
  },
): Promise<void> {
  await db
    .prepare(
      "INSERT INTO memories (id, tenant_id, content, embedding, kind, created_at) VALUES (?, ?, ?, ?, ?, ?)",
    )
    .bind(
      opts.id,
      opts.tenant_id ?? "t-admin",
      opts.content,
      opts.embedding !== undefined ? opts.embedding : "[0.1,0.2]",
      opts.kind,
      opts.created_at ?? 1700000000000,
    )
    .run();
}

async function seedTrace(
  db: FakeD1,
  opts: { id: number; tenant_id?: string; kind: string; detail: string; created_at?: number },
): Promise<void> {
  await db
    .prepare(
      "INSERT INTO traces (id, tenant_id, device_id, kind, detail, created_at) VALUES (?, ?, ?, ?, ?, ?)",
    )
    .bind(opts.id, opts.tenant_id ?? "t-admin", "", opts.kind, opts.detail, opts.created_at ?? 1700000000000)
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

describe("Slice 4 session gating — 404 not_found without auth, 404 for non-admin session (hub v43)", () => {
  const routes: Array<[string, string, unknown]> = [
    ["GET", "/api/admin/training/patterns", null],
    ["GET", "/api/admin/training/patterns/pat-1", null],
    ["POST", "/api/admin/training/patterns/pat-1", { template: "x" }],
    ["POST", "/api/admin/training/patterns/pat-1/delete", {}],
    ["GET", "/api/admin/training/memories", null],
    ["POST", "/api/admin/training/memories/1/delete", {}],
    ["POST", "/api/admin/training/memories/1/resync", {}],
    ["GET", "/api/admin/training/runs", null],
  ];
  it.each(routes)("unauthenticated %s %s -> 404", async (method, path, body) => {
    const db = new FakeD1();
    await seedTenant(db);
    const res = await callHub(db, method, path, body);
    expect(res.status).toBe(404);
    expect(res.body.error).toBe("not_found");
  });
  it("non-admin session -> 404 on the patterns list", async () => {
    const db = new FakeD1();
    await seedTenant(db);
    const token = await seedAdminSession(db, "someone-else@example.com", 0);
    const res = await callHub(db, "GET", "/api/admin/training/patterns", null, {
      cookie: `lic_session=${token}`,
    });
    expect(res.status).toBe(404);
    expect(res.body.error).toBe("not_found");
  });
  it("x-admin-token still works on the patterns list", async () => {
    const db = new FakeD1();
    await seedTenant(db);
    const res = await callHub(db, "GET", "/api/admin/training/patterns", null, {
      headers: { "x-admin-token": "test-admin-token" },
    });
    expect(res.status).toBe(200);
    expect(res.body.count).toBe(0);
  });
});

describe("Slice 4 patterns list + get-one", () => {
  it("list: truncated preview, no full template, newest last_seen first", async () => {
    const db = new FakeD1();
    await seedTenant(db);
    const longTemplate = "Hamesha Hinglish me jawab do, aur har jawab ke end me ek chhota sa summary bhi do jo do line se zyada lamba na ho kabhi bhi kisi bhi haalat me";
    await seedPattern(db, { id: "pat-old", template: "Short instruction", last_seen: 1700000000000 });
    await seedPattern(db, { id: "pat-new", template: longTemplate, source: "user", use_count: 7, last_seen: 1700000001000, approved: 0 });
    const cookie = await ownerCookie(db);
    const res = await callHub(db, "GET", "/api/admin/training/patterns", null, { cookie });
    expect(res.status).toBe(200);
    const patterns = res.body.patterns as Array<Record<string, unknown>>;
    expect(patterns).toHaveLength(2);
    expect(patterns[0].id).toBe("pat-new");
    expect(patterns[0].template_preview).toBe(longTemplate.slice(0, 120) + "…");
    expect(patterns[0].approved).toBe(false);
    expect(patterns[0].use_count).toBe(7);
    expect(patterns[1].id).toBe("pat-old");
    expect(patterns[1].template_preview).toBe("Short instruction");
    // The list never carries the full template.
    for (const p of patterns) expect(p).not.toHaveProperty("template");
  });

  it("get-one: full template (explicit drill-down); unknown -> 404; slashed id -> 400", async () => {
    const db = new FakeD1();
    await seedTenant(db);
    await seedPattern(db, { id: "pat-1", template: "Full template text here" });
    const cookie = await ownerCookie(db);
    const ok = await callHub(db, "GET", "/api/admin/training/patterns/pat-1", null, { cookie });
    expect(ok.status).toBe(200);
    expect((ok.body.pattern as Record<string, unknown>).template).toBe("Full template text here");
    const missing = await callHub(db, "GET", "/api/admin/training/patterns/pat-nope", null, { cookie });
    expect(missing.status).toBe(404);
    expect(missing.body.error).toBe("pattern_not_found");
    const slashed = await callHub(db, "GET", "/api/admin/training/patterns/a%2Fb", null, { cookie });
    expect(slashed.status).toBe(400);
  });
});

describe("Slice 4 pattern edit + delete", () => {
  it("edit template: re-hashes, returns updated row, audit has field NAMES only", async () => {
    const db = new FakeD1();
    await seedTenant(db);
    await seedPattern(db, { id: "pat-1", template: "Old instruction" });
    const cookie = await ownerCookie(db);
    const before = await db
      .prepare("SELECT template_hash FROM learned_patterns WHERE id = ?")
      .bind("pat-1")
      .first<{ template_hash: string }>();
    const res = await callHub(db, "POST", "/api/admin/training/patterns/pat-1", { template: "New instruction" }, { cookie });
    expect(res.status).toBe(200);
    expect((res.body.pattern as Record<string, unknown>).template).toBe("New instruction");
    const after = await db
      .prepare("SELECT template_hash, template FROM learned_patterns WHERE id = ?")
      .bind("pat-1")
      .first<{ template_hash: string; template: string }>();
    expect(after?.template).toBe("New instruction");
    expect(after?.template_hash).not.toBe(before?.template_hash);
    expect(after?.template_hash).toBe(await sha256Hex("New instruction"));
    const audits = await auditRows(db);
    expect(audits).toHaveLength(1);
    expect(audits[0].action).toBe("training_pattern_edit");
    expect(audits[0].target).toBe("pat-1");
    const detail = JSON.parse(String(audits[0].detail)) as Record<string, unknown>;
    expect(detail).toEqual({ fields: ["template"] });
    expect(JSON.stringify(audits[0])).not.toContain("New instruction");
  });

  it("edit approved toggle only; edit to an existing template -> 409; unknown -> 404", async () => {
    const db = new FakeD1();
    await seedTenant(db);
    await seedPattern(db, { id: "pat-1", template: "First", approved: 1 });
    await seedPattern(db, { id: "pat-2", template: "Second", approved: 0 });
    const cookie = await ownerCookie(db);
    const toggle = await callHub(db, "POST", "/api/admin/training/patterns/pat-2", { approved: true }, { cookie });
    expect(toggle.status).toBe(200);
    expect((toggle.body.pattern as Record<string, unknown>).approved).toBe(true);
    const clash = await callHub(db, "POST", "/api/admin/training/patterns/pat-1", { template: "Second" }, { cookie });
    expect(clash.status).toBe(409);
    expect(clash.body.error).toBe("pattern_exists");
    const missing = await callHub(db, "POST", "/api/admin/training/patterns/pat-nope", { template: "x" }, { cookie });
    expect(missing.status).toBe(404);
    const empty = await callHub(db, "POST", "/api/admin/training/patterns/pat-1", { template: "   " }, { cookie });
    expect(empty.status).toBe(400);
    expect(empty.body.error).toBe("invalid_template");
    const neither = await callHub(db, "POST", "/api/admin/training/patterns/pat-1", {}, { cookie });
    expect(neither.status).toBe(400);
  });

  it("delete: row gone + audit row; unknown -> 404", async () => {
    const db = new FakeD1();
    await seedTenant(db);
    await seedPattern(db, { id: "pat-1", template: "Delete me" });
    const cookie = await ownerCookie(db);
    const res = await callHub(db, "POST", "/api/admin/training/patterns/pat-1/delete", {}, { cookie });
    expect(res.status).toBe(200);
    const gone = await db.prepare("SELECT id FROM learned_patterns WHERE id = ?").bind("pat-1").first();
    expect(gone).toBeNull();
    const audits = await auditRows(db);
    expect(audits).toHaveLength(1);
    expect(audits[0].action).toBe("training_pattern_delete");
    const missing = await callHub(db, "POST", "/api/admin/training/patterns/pat-1/delete", {}, { cookie });
    expect(missing.status).toBe(404);
  });
});

describe("Slice 4 trained docs list — metadata only, tenant-scoped", () => {
  it("list: titles derived, no content anywhere, other kinds/tenants excluded", async () => {
    const db = new FakeD1();
    await seedTenant(db);
    await seedTenant(db, "t-other");
    await seedMemory(db, {
      id: 1,
      content: "[Doc: My Land Record]\nSECRET-DOC-CONTENT-11111 khesra details yahan hain",
      kind: "document",
      created_at: 1700000003000,
    });
    await seedMemory(db, {
      id: 2,
      content: "Plain synced text without the doc prefix SECRET-DOC-CONTENT-22222",
      embedding: null,
      kind: "document",
      created_at: 1700000002000,
    });
    await seedMemory(db, {
      id: 3,
      content: "Admin console chunk SECRET-DOC-CONTENT-33333",
      kind: "admin_training",
      created_at: 1700000001000,
    });
    await seedMemory(db, { id: 4, content: "Just a fact, not training", kind: "fact" });
    await seedMemory(db, { id: 5, tenant_id: "t-other", content: "Other tenant doc", kind: "document" });
    const cookie = await ownerCookie(db);
    const res = await callHub(db, "GET", "/api/admin/training/memories", null, { cookie });
    expect(res.status).toBe(200);
    expect(res.body.tenant_id).toBe("t-admin");
    const memories = res.body.memories as Array<Record<string, unknown>>;
    expect(memories).toHaveLength(3);
    expect(memories[0].id).toBe(1);
    expect(memories[0].title).toBe("My Land Record");
    expect(memories[0].source).toBe("phone");
    expect(memories[0].searchable).toBe(true);
    expect(memories[1].id).toBe(2);
    expect(memories[1].title).toBe("Trained document");
    expect(memories[1].searchable).toBe(false);
    expect(memories[2].id).toBe(3);
    expect(memories[2].title).toBe("Admin training");
    expect(memories[2].source).toBe("admin");
    for (const m of memories) expect(m).not.toHaveProperty("content");
    const raw = JSON.stringify(res.body);
    expect(raw).not.toContain("SECRET-DOC-CONTENT-11111");
    expect(raw).not.toContain("SECRET-DOC-CONTENT-22222");
    expect(raw).not.toContain("SECRET-DOC-CONTENT-33333");
    expect(raw).not.toContain("khesra details");
  });

  it("?tenant_id= scopes the list; unknown tenant -> 404", async () => {
    const db = new FakeD1();
    await seedTenant(db);
    await seedTenant(db, "t-other");
    await seedMemory(db, { id: 1, content: "[Doc: Owner doc]\ntext", kind: "document" });
    await seedMemory(db, { id: 2, tenant_id: "t-other", content: "[Doc: Other doc]\ntext", kind: "document" });
    const cookie = await ownerCookie(db);
    const other = await callHub(db, "GET", "/api/admin/training/memories?tenant_id=t-other", null, { cookie });
    expect(other.status).toBe(200);
    const rows = other.body.memories as Array<Record<string, unknown>>;
    expect(rows).toHaveLength(1);
    expect(rows[0].title).toBe("Other doc");
    const missing = await callHub(db, "GET", "/api/admin/training/memories?tenant_id=t-nope", null, { cookie });
    expect(missing.status).toBe(404);
    expect(missing.body.error).toBe("tenant_not_found");
  });
});

describe("Slice 4 trained doc delete + re-sync", () => {
  it("delete: hub copy gone + audit row with kind; other tenant's row -> 404; bad id -> 400", async () => {
    const db = new FakeD1();
    await seedTenant(db);
    await seedTenant(db, "t-other");
    await seedMemory(db, { id: 1, content: "[Doc: Gone]\ntext", kind: "document" });
    await seedMemory(db, { id: 2, tenant_id: "t-other", content: "[Doc: Theirs]\ntext", kind: "document" });
    const cookie = await ownerCookie(db);
    const res = await callHub(db, "POST", "/api/admin/training/memories/1/delete", {}, { cookie });
    expect(res.status).toBe(200);
    const gone = await db.prepare("SELECT id FROM memories WHERE id = ?").bind(1).first();
    expect(gone).toBeNull();
    const audits = await auditRows(db);
    expect(audits).toHaveLength(1);
    expect(audits[0].action).toBe("training_memory_delete");
    const detail = JSON.parse(String(audits[0].detail)) as Record<string, unknown>;
    expect(detail).toEqual({ kind: "document" });
    const theirs = await callHub(db, "POST", "/api/admin/training/memories/2/delete", {}, { cookie });
    expect(theirs.status).toBe(404);
    expect(theirs.body.error).toBe("memory_not_found");
    const bad = await callHub(db, "POST", "/api/admin/training/memories/abc/delete", {}, { cookie });
    expect(bad.status).toBe(400);
  });

  it("resync module: stub embed updates the embedding; unknown id -> memory_not_found", async () => {
    const db = new FakeD1();
    await seedTenant(db);
    await seedMemory(db, { id: 1, content: "[Doc: Re]\ntext", embedding: null, kind: "document" });
    const ok = await resyncTrainingMemory(db as never, 1, "t-admin", async () => ({
      ok: true as const,
      embedding: [0.5, 0.6],
    }));
    expect(ok.ok).toBe(true);
    const row = await db.prepare("SELECT embedding FROM memories WHERE id = ?").bind(1).first<{ embedding: string }>();
    expect(row?.embedding).toBe("[0.5,0.6]");
    const missing = await resyncTrainingMemory(db as never, 99, "t-admin", async () => ({
      ok: true as const,
      embedding: [0.5],
    }));
    expect(missing).toEqual({ ok: false, error: "memory_not_found" });
    const failed = await resyncTrainingMemory(db as never, 1, "t-admin", async () => ({
      ok: false as const,
      error: "no key",
      error_code: "byok_required",
    }));
    expect(failed).toEqual({ ok: false, error: "byok_required" });
  });

  it("resync route without a key -> 402 byok_required (train-route mapping)", async () => {
    const db = new FakeD1();
    await seedTenant(db);
    await seedMemory(db, { id: 1, content: "[Doc: Re]\ntext", embedding: null, kind: "document" });
    const cookie = await ownerCookie(db);
    const res = await callHub(db, "POST", "/api/admin/training/memories/1/resync", {}, { cookie });
    expect(res.status).toBe(402);
    expect(res.body.error).toBe("byok_required");
  });

  it("resync route unknown id -> 404", async () => {
    const db = new FakeD1();
    await seedTenant(db);
    const cookie = await ownerCookie(db);
    const res = await callHub(db, "POST", "/api/admin/training/memories/99/resync", {}, { cookie });
    expect(res.status).toBe(404);
    expect(res.body.error).toBe("memory_not_found");
  });
});

describe("Slice 4 training runs report", () => {
  it("list: counts parsed, corrupt detail -> zeros, other kinds excluded, tenant-scoped", async () => {
    const db = new FakeD1();
    await seedTenant(db);
    await seedTenant(db, "t-other");
    await seedTrace(db, {
      id: 1,
      kind: "admin_train",
      detail: JSON.stringify({ memories_added: 3, patterns_added: 2 }),
      created_at: 1700000002000,
    });
    await seedTrace(db, { id: 2, kind: "admin_train", detail: "not-json{", created_at: 1700000001000 });
    await seedTrace(db, { id: 3, kind: "cron_trigger", detail: JSON.stringify({}), created_at: 1700000003000 });
    await seedTrace(db, {
      id: 4,
      tenant_id: "t-other",
      kind: "admin_train",
      detail: JSON.stringify({ memories_added: 9, patterns_added: 9 }),
    });
    const cookie = await ownerCookie(db);
    const res = await callHub(db, "GET", "/api/admin/training/runs", null, { cookie });
    expect(res.status).toBe(200);
    const runs = res.body.runs as Array<Record<string, unknown>>;
    expect(runs).toHaveLength(2);
    expect(runs[0].memories_added).toBe(3);
    expect(runs[0].patterns_added).toBe(2);
    expect(runs[1].memories_added).toBe(0);
    expect(runs[1].patterns_added).toBe(0);
  });
});

describe("Slice 4 /admin page", () => {
  it("dashboard HTML has the Training sections + the new API paths", async () => {
    const html = adminDashboardPage(OWNER_ADMIN_EMAIL);
    expect(html).toContain("Training — learned patterns");
    expect(html).toContain("Training — trained docs");
    expect(html).toContain("Training — runs");
    expect(html).toContain("/api/admin/training/patterns");
    expect(html).toContain("/api/admin/training/memories");
    expect(html).toContain("/api/admin/training/runs");
    expect(html).toContain("phone par saved copy rehti hai");
    expect(html).toContain("content kabhi nahi");
  });
});
