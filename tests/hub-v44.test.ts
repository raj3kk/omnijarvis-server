/**
 * Hub v44 tests — Audit 2 + Audit 3 agent-code fixes.
 *
 * H2-2 POST /api/memory/delete (tenant-scoped single delete, D1 +
 * Qdrant point delete) · H2-5 licence-web.ts zero JS dialogs (in-page
 * modal) · H2-7 hub_deploys table/history (record + list routes,
 * deploy-script record) · S3-3 skill version auto-bump on edit
 * (updateCatalogSkill bumps the manifest patch version unless the
 * admin typed a newer one; downgrade rejected) · VERSION 44.
 *
 * Qdrant is a MOCKED fetch — no real cluster, no key. Gemini
 * embeddings are not needed here (delete does not embed).
 */
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeD1 } from "./fake-d1";
import { handleRequest, type Env } from "../src/hub";
import { OWNER_ADMIN_EMAIL } from "../src/admin";
import { newSessionToken } from "../src/licence-web";
import {
  bumpPatchVersion,
  getAdminCatalogSkill,
  seedCatalogSkills,
  updateCatalogSkill,
} from "../src/skills-catalog";
import { listDeploys, recordDeploy } from "../src/deploys";

const FIXED_NOW = Date.UTC(2026, 10, 22, 1, 0, 0);
const INTERNAL = { "x-internal-secret": "test-internal" };
const QENV = { QDRANT_URL: "https://qdrant-test.example.com", QDRANT_API_KEY: "test-key" };

function fakeEnv(db: FakeD1, overrides: Partial<Env> = {}): Env {
  return {
    DB: db as unknown as Env["DB"],
    JWT_SECRET: "test-jwt",
    INTERNAL_SECRET: "test-internal",
    LLM_ADMIN_TOKEN: "test-admin",
    KEY_ENC_SECRET: "dGVzdC1rZXktZW5jLXNlY3JldA==",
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

async function seedMemory(db: FakeD1, tenantId: string, content: string): Promise<number> {
  await db
    .prepare("INSERT INTO memories (tenant_id, content, embedding, kind, created_at) VALUES (?, ?, ?, ?, ?)")
    .bind(tenantId, content, JSON.stringify([1, 0]), "fact", FIXED_NOW)
    .run();
  const row = await db
    .prepare("SELECT id FROM memories WHERE tenant_id = ? AND content = ? ORDER BY id DESC LIMIT 1")
    .bind(tenantId, content)
    .first<{ id: number }>();
  if (!row) throw new Error("seed failed");
  return row.id;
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

async function ownerCookie(db: FakeD1): Promise<string> {
  const token = await seedAdminSession(db, OWNER_ADMIN_EMAIL, 1);
  return `lic_session=${token}`;
}

/** Qdrant stub: records calls, 200s the points/delete endpoint. */
function stubQdrantDelete(opts: { status?: number; calls?: Array<{ url: string; body?: string }> }): void {
  const calls = opts.calls ?? [];
  vi.stubGlobal(
    "fetch",
    async (url: unknown, init?: { body?: unknown; method?: string }) => {
      const u = String(url);
      if (u.includes("qdrant-test.example.com")) {
        calls.push({ url: u, body: init?.body ? String(init.body) : undefined });
        if (u.endsWith("/points/delete")) {
          if ((opts.status ?? 200) !== 200) return new Response("err", { status: opts.status });
          return new Response(JSON.stringify({ result: { operation_id: 1, status: "completed" }, status: "ok" }), {
            status: 200,
          });
        }
        return new Response(JSON.stringify({ result: true }), { status: 200 });
      }
      return new Response(JSON.stringify({ error: "unexpected fetch " + u }), { status: 500 });
    },
  );
}

/** A valid v1 catalog manifest (same shape as admin-slice2.test.ts). */
function adminManifest(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    name: "email-management",
    description: "A test skill from admin",
    version: "1.0.0",
    trigger: "email",
    steps: [{ action: "follow-skill-instructions" }],
    gate: "confirm",
    args: { type: "object", properties: {} },
    ...overrides,
  };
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

// ---------------------------------------------------------------- H2-2: /api/memory/delete
describe("H2-2 POST /api/memory/delete", () => {
  it("401 without auth; 400 without memory_id; 404 for an unknown id", async () => {
    const db = new FakeD1();
    await seedTenant(db, "t-1");
    const id = await seedMemory(db, "t-1", "keep me");
    const noAuth = await callHub(db, "POST", "/api/memory/delete", { tenant_id: "t-1", memory_id: id }, { headers: {} });
    expect(noAuth.status).toBe(401);
    const noId = await callHub(db, "POST", "/api/memory/delete", { tenant_id: "t-1" }, { headers: INTERNAL });
    expect(noId.status).toBe(400);
    expect(noId.body.error).toBe("memory_id_required");
    const badId = await callHub(db, "POST", "/api/memory/delete", { tenant_id: "t-1", memory_id: "x" }, { headers: INTERNAL });
    expect(badId.status).toBe(400);
    const unknown = await callHub(db, "POST", "/api/memory/delete", { tenant_id: "t-1", memory_id: 99999 }, { headers: INTERNAL });
    expect(unknown.status).toBe(404);
    expect(unknown.body.error).toBe("memory_not_found");
  });

  it("deletes only the tenant's own row — another tenant's id is a 404", async () => {
    const db = new FakeD1();
    await seedTenant(db, "t-1");
    await seedTenant(db, "t-2");
    const id = await seedMemory(db, "t-1", "t1 only");
    const cross = await callHub(db, "POST", "/api/memory/delete", { tenant_id: "t-2", memory_id: id }, { headers: INTERNAL });
    expect(cross.status).toBe(404);
    const stillThere = await db.prepare("SELECT id FROM memories WHERE id = ?").bind(id).first<{ id: number }>();
    expect(stillThere?.id).toBe(id);
    const ok = await callHub(db, "POST", "/api/memory/delete", { tenant_id: "t-1", memory_id: id }, { headers: INTERNAL });
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({ ok: true, deleted: true, memory_id: id, qdrant: "not_configured", qdrant_deleted: "not_configured" });
    const gone = await db.prepare("SELECT id FROM memories WHERE id = ?").bind(id).first<{ id: number }>();
    expect(gone).toBeNull();
  });

  it("Qdrant configured -> point delete called with the D1 id, qdrant_deleted true", async () => {
    const db = new FakeD1();
    await seedTenant(db, "t-1");
    const id = await seedMemory(db, "t-1", "mirror me");
    const calls: Array<{ url: string; body?: string }> = [];
    stubQdrantDelete({ calls });
    const env = fakeEnv(db, QENV);
    const res = await callHub(db, "POST", "/api/memory/delete", { tenant_id: "t-1", memory_id: id }, { headers: INTERNAL, env });
    expect(res.status).toBe(200);
    expect(res.body.qdrant).toBe("configured");
    expect(res.body.qdrant_deleted).toBe(true);
    const del = calls.find((c) => c.url.endsWith("/points/delete"));
    expect(del).toBeDefined();
    expect(JSON.parse(del?.body ?? "{}")).toMatchObject({ points: [id], wait: true });
  });

  it("Qdrant failure -> D1 delete still stands, qdrant_deleted false, trace written", async () => {
    const db = new FakeD1();
    await seedTenant(db, "t-1");
    const id = await seedMemory(db, "t-1", "qdrant down");
    stubQdrantDelete({ status: 500 });
    const env = fakeEnv(db, QENV);
    const res = await callHub(db, "POST", "/api/memory/delete", { tenant_id: "t-1", memory_id: id }, { headers: INTERNAL, env });
    expect(res.status).toBe(200);
    expect(res.body.deleted).toBe(true);
    expect(res.body.qdrant_deleted).toBe(false);
    const gone = await db.prepare("SELECT id FROM memories WHERE id = ?").bind(id).first<{ id: number }>();
    expect(gone).toBeNull();
    const trace = await db
      .prepare("SELECT kind FROM traces WHERE tenant_id = ? AND kind = ?")
      .bind("t-1", "memory_qdrant_delete_failed")
      .first<{ kind: string }>();
    expect(trace?.kind).toBe("memory_qdrant_delete_failed");
  });
});

// ---------------------------------------------------------------- H2-7: hub_deploys
describe("H2-7 hub_deploys record + list", () => {
  const SHA = "7205f4874f1890048a945a970b628fcedbc4f812";
  const SHA2 = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";

  it("recordDeploy: bad hub_version / git_sha / status rejected; ok records once", async () => {
    const db = new FakeD1();
    expect((await recordDeploy(db, { hubVersion: "", gitSha: SHA })).ok).toBe(false);
    expect((await recordDeploy(db, { hubVersion: "44", gitSha: "short" })).ok).toBe(false);
    expect((await recordDeploy(db, { hubVersion: "44", gitSha: SHA, status: "weird" })).ok).toBe(false);
    const first = await recordDeploy(db, { hubVersion: "44", gitSha: SHA, bundleBytes: 123, nowMs: 1000 });
    expect(first.ok).toBe(true);
    if (!first.ok) throw new Error("unreachable");
    expect(first.duplicate).toBe(false);
    expect(first.deploy.hub_version).toBe("44");
    expect(first.deploy.bundle_bytes).toBe(123);
    const dup = await recordDeploy(db, { hubVersion: "44", gitSha: SHA, bundleBytes: 999, nowMs: 2000 });
    expect(dup.ok).toBe(true);
    if (!dup.ok) throw new Error("unreachable");
    expect(dup.duplicate).toBe(true);
    expect(dup.deploy.bundle_bytes).toBe(123);
    expect((await listDeploys(db)).length).toBe(1);
  });

  it("listDeploys: newest first", async () => {
    const db = new FakeD1();
    await recordDeploy(db, { hubVersion: "43", gitSha: SHA, nowMs: 1000 });
    await recordDeploy(db, { hubVersion: "44", gitSha: SHA2, nowMs: 2000 });
    const rows = await listDeploys(db);
    expect(rows.map((r) => r.hub_version)).toEqual(["44", "43"]);
  });

  it("POST /api/admin/deploys/record needs x-internal-secret; GET list needs owner session", async () => {
    const db = new FakeD1();
    const noSecret = await callHub(db, "POST", "/api/admin/deploys/record", { hub_version: "44", git_sha: SHA }, { headers: {} });
    expect(noSecret.status).toBe(401);
    const bad = await callHub(db, "POST", "/api/admin/deploys/record", { hub_version: "44", git_sha: "nope" }, { headers: INTERNAL });
    expect(bad.status).toBe(400);
    expect(bad.body.error).toBe("invalid_git_sha");
    const ok = await callHub(db, "POST", "/api/admin/deploys/record", { hub_version: "44", git_sha: SHA, bundle_bytes: 10 }, { headers: INTERNAL });
    expect(ok.status).toBe(200);
    expect(ok.body.duplicate).toBe(false);
    const again = await callHub(db, "POST", "/api/admin/deploys/record", { hub_version: "44", git_sha: SHA }, { headers: INTERNAL });
    expect(again.body.duplicate).toBe(true);
    const noAuth = await callHub(db, "GET", "/api/admin/deploys");
    expect(noAuth.status).toBe(404);
    const cookie = await ownerCookie(db);
    const list = await callHub(db, "GET", "/api/admin/deploys", null, { cookie });
    expect(list.status).toBe(200);
    expect(list.body.count).toBe(1);
    expect((list.body.deploys as Array<Record<string, unknown>>)[0].hub_version).toBe("44");
  });
});

// ---------------------------------------------------------------- H2-5: licence-web zero dialogs
describe("H2-5 licence-web.ts has no JS dialogs", () => {
  it("zero confirm()/prompt()/alert() in licence-web.ts; modal + askConfirm in both pages", async () => {
    const src = readFileSync(new URL("../src/licence-web.ts", import.meta.url), "utf-8");
    expect(src).not.toContain("confirm(");
    expect(src).not.toContain("prompt(");
    expect(src).not.toContain("alert(");
    expect(src).toContain('id="confirmModal"');
    expect(src).toContain("function askConfirm(title,body)");
    const { licenceDashboardPage, licenceAdminPage } = await import("../src/licence-web");
    expect(licenceDashboardPage("owner@example.com", null)).toContain('id="confirmModal"');
    expect(licenceAdminPage()).toContain('id="confirmModal"');
  });
});

// ---------------------------------------------------------------- S3-3: skill version auto-bump
// NOTE (hub v52): the expectations below are version-RELATIVE — they read
// the seeded version first and expect bumpPatchVersion of it. The seed
// version moves on catalogue edits (email is 1.0.1 since the v52
// trigger-only pass); pinning "1.0.0" here would break on every such
// edit, as it did when the v52 pass landed.
describe("S3-3 updateCatalogSkill auto-bumps the manifest version", () => {
  it("manifest edit, same version + changed content -> patch bumped", async () => {
    const db = new FakeD1();
    await seedCatalogSkills(db);
    const before = await getAdminCatalogSkill(db, "cat-email-management");
    const storedVersion = before?.manifest.version ?? "1.0.0";
    const res = await updateCatalogSkill(db, {
      skillId: "cat-email-management",
      manifest: adminManifest({
        version: storedVersion,
        description: "changed description",
      }),
    });
    expect(res.ok).toBe(true);
    if (!res.ok) throw new Error("unreachable");
    expect(res.version).toBe(bumpPatchVersion(storedVersion));
    expect(res.version_bumped).toBe(true);
    const stored = await getAdminCatalogSkill(db, "cat-email-management");
    expect(stored?.manifest.version).toBe(bumpPatchVersion(storedVersion));
  });

  it("admin types a newer version -> kept, not re-bumped", async () => {
    const db = new FakeD1();
    await seedCatalogSkills(db);
    const res = await updateCatalogSkill(db, {
      skillId: "cat-email-management",
      manifest: adminManifest({ version: "1.2.0", description: "changed" }),
    });
    expect(res.ok).toBe(true);
    if (!res.ok) throw new Error("unreachable");
    expect(res.version).toBe("1.2.0");
    expect(res.version_bumped).toBe(true);
  });

  it("older version -> version_downgrade, row untouched", async () => {
    const db = new FakeD1();
    await seedCatalogSkills(db);
    await updateCatalogSkill(db, { skillId: "cat-email-management", manifest: adminManifest({ version: "1.2.0" }) });
    const res = await updateCatalogSkill(db, {
      skillId: "cat-email-management",
      manifest: adminManifest({ version: "0.9.0" }),
    });
    expect(res.ok).toBe(false);
    if (res.ok) throw new Error("unreachable");
    expect(res.error).toBe("version_downgrade");
    const stored = await getAdminCatalogSkill(db, "cat-email-management");
    expect(stored?.manifest.version).toBe("1.2.0");
  });

  it("name-only edit bumps the stored manifest version too", async () => {
    const db = new FakeD1();
    await seedCatalogSkills(db);
    const before = await getAdminCatalogSkill(db, "cat-email-management");
    const storedVersion = before?.manifest.version ?? "1.0.0";
    const res = await updateCatalogSkill(db, { skillId: "cat-email-management", description: "new words" });
    expect(res.ok).toBe(true);
    if (!res.ok) throw new Error("unreachable");
    expect(res.version).toBe(bumpPatchVersion(storedVersion));
    expect(res.version_bumped).toBe(true);
    expect(res.changed).toContain("manifest");
  });

  it("identical manifest re-save does not bump", async () => {
    const db = new FakeD1();
    await seedCatalogSkills(db);
    const stored = await getAdminCatalogSkill(db, "cat-email-management");
    if (!stored) throw new Error("seed missing");
    const res = await updateCatalogSkill(db, { skillId: "cat-email-management", manifest: stored.manifest });
    expect(res.ok).toBe(true);
    if (!res.ok) throw new Error("unreachable");
    expect(res.version).toBe(stored.manifest.version);
    expect(res.version_bumped).toBe(false);
  });

  it("non-semver version is left alone, never guessed at", async () => {
    const db = new FakeD1();
    await seedCatalogSkills(db);
    const res = await updateCatalogSkill(db, {
      skillId: "cat-email-management",
      manifest: adminManifest({ version: "2.0", description: "changed" }),
    });
    expect(res.ok).toBe(true);
    if (!res.ok) throw new Error("unreachable");
    expect(res.version).toBe("2.0");
    expect(res.version_bumped).toBe(false);
  });

  it("HTTP edit route returns version + version_bumped and audits them", async () => {
    const db = new FakeD1();
    await seedCatalogSkills(db);
    const before = await getAdminCatalogSkill(db, "cat-email-management");
    const bumped = bumpPatchVersion(before?.manifest.version ?? "1.0.0");
    const cookie = await ownerCookie(db);
    const res = await callHub(db, "POST", "/api/admin/skills/catalog/cat-email-management", { description: "via http" }, { cookie });
    expect(res.status).toBe(200);
    expect(res.body.version).toBe(bumped);
    expect(res.body.version_bumped).toBe(true);
    const rows = await db
      .prepare("SELECT detail FROM admin_audit WHERE action = ?")
      .bind("catalog_skill_edit")
      .all<Record<string, unknown>>();
    expect(rows.results?.length).toBe(1);
    const detail = JSON.parse(String(rows.results?.[0].detail ?? "{}")) as Record<string, unknown>;
    expect(detail.version).toBe(bumped);
    expect(detail.version_bumped).toBe(true);
  });
});

// ---------------------------------------------------------------- admin UI + version
describe("H2-7 admin UI + VERSION 44", () => {
  it("admin.ts has the Hub deploys section + loader + auto-bump toast", () => {
    const src = readFileSync(new URL("../src/admin.ts", import.meta.url), "utf-8");
    expect(src).toContain('id="sec-deploys"');
    expect(src).toContain("loadDeploys()");
    expect(src).toContain("/api/admin/deploys");
    expect(src).toContain("auto-bumped");
  });

  it("GET /health reports version 46", async () => {
    const db = new FakeD1();
    const res = await callHub(db, "GET", "/health");
    expect(res.status).toBe(200);
    expect(res.body.version).toBe("53");
  });
});
