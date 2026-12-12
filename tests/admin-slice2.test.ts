// Admin Panel Slice 2 (hub v24) — catalog CRUD from /admin:
// add/edit/enable/disable a catalog skill (migration 0022) +
// admin list endpoint + audit rows.
// Patterns: admin-slice1.test.ts (seedAdminSession/callHub/auditRows),
// skills.test.ts (x-internal-secret phone catalog calls),
// skills-catalog.test.ts (seedCatalogSkills).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeD1 } from "./fake-d1";
import { handleRequest, type Env } from "../src/hub";
import { OWNER_ADMIN_EMAIL, adminDashboardPage } from "../src/admin";
import { newSessionToken } from "../src/licence-web";
import { bumpPatchVersion, seedCatalogSkills } from "../src/skills-catalog";

const INTERNAL = { "x-internal-secret": "test-internal" };

function fakeEnv(db: FakeD1, overrides: Partial<Env> = {}): Env {
  return {
    DB: db as unknown as Env["DB"],
    JWT_SECRET: "test-jwt-secret",
    INTERNAL_SECRET: "test-internal",
    LLM_ADMIN_TOKEN: "test-admin",
    KEY_ENC_SECRET: "test-key-enc-secret",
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

/** A valid v1 catalog manifest (catalog bar: gate + args + origin forced). */
function adminManifest(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    name: "test-skill",
    description: "A test skill from admin",
    version: "1.0.0",
    trigger: "test",
    steps: [{ action: "follow-skill-instructions" }],
    gate: "confirm",
    args: { type: "object", properties: {} },
    ...overrides,
  };
}

function createBody(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    name: "test-skill",
    description: "A test skill from admin",
    category: "productivity",
    tier: "pro",
    manifest: adminManifest(),
    ...overrides,
  };
}

async function ownerCookie(db: FakeD1): Promise<string> {
  const token = await seedAdminSession(db, OWNER_ADMIN_EMAIL, 1);
  return `lic_session=${token}`;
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

describe("Slice 2 session gating — 404 not_found without auth, 404 for non-admin session (hub v43)", () => {
  const routes: Array<[string, string, unknown]> = [
    ["GET", "/api/admin/skills/list", null],
    ["GET", "/api/admin/skills/catalog/cat-email-management", null],
    ["POST", "/api/admin/skills/catalog", createBody()],
    ["POST", "/api/admin/skills/catalog/cat-email-management", { description: "x" }],
    ["POST", "/api/admin/skills/catalog/cat-email-management/enable", {}],
    ["POST", "/api/admin/skills/catalog/cat-email-management/disable", {}],
  ];
  it.each(routes)("unauthenticated %s %s -> 404", async (method, path, body) => {
    const db = new FakeD1();
    await seedTenant(db);
    const res = await callHub(db, method, path, body);
    expect(res.status).toBe(404);
    expect(res.body.error).toBe("not_found");
  });
  it("non-admin session -> 404 on the list", async () => {
    const db = new FakeD1();
    await seedTenant(db);
    const token = await seedAdminSession(db, "someone-else@example.com", 0);
    const res = await callHub(db, "GET", "/api/admin/skills/list", null, {
      cookie: `lic_session=${token}`,
    });
    expect(res.status).toBe(404);
    expect(res.body.error).toBe("not_found");
  });
  it("x-admin-token still works on the list (machine callers)", async () => {
    const db = new FakeD1();
    await seedTenant(db);
    await seedCatalogSkills(db);
    const res = await callHub(db, "GET", "/api/admin/skills/list", null, {
      headers: { "x-admin-token": "test-admin" },
    });
    expect(res.status).toBe(200);
    expect(res.body.count).toBe(72);
  });
});

describe("Slice 2 admin list — all rows, disabled included, installs counted", () => {
  it("owner session sees 54 seeds (enabled, source seed) + installs counts", async () => {
    const db = new FakeD1();
    await seedTenant(db, "t-pro");
    await seedTenant(db, "t-free");
    await seedCatalogSkills(db);
    // One install so the installs column is exercised.
    await db
      .prepare("INSERT INTO skill_catalog_installs (tenant_id, skill_id, installed_at) VALUES (?, ?, ?)")
      .bind("t-pro", "cat-email-management", 1700000000000)
      .run();
    const cookie = await ownerCookie(db);
    const res = await callHub(db, "GET", "/api/admin/skills/list", null, { cookie });
    expect(res.status).toBe(200);
    expect(res.body.count).toBe(72);
    const skills = res.body.skills as Array<Record<string, unknown>>;
    expect(skills[0].id).toBe("cat-email-management");
    expect(skills.every((s) => s.enabled === true)).toBe(true);
    expect(skills.every((s) => s.source === "seed")).toBe(true);
    expect(skills.find((s) => s.id === "cat-email-management")?.installs).toBe(1);
    expect(skills.find((s) => s.id === "cat-scheduling")?.installs).toBe(0);
    // The list is metadata only — no manifest payload.
    expect(skills.every((s) => s.manifest === undefined)).toBe(true);
  });

  it("a disabled skill stays in the admin list (enabled=false)", async () => {
    const db = new FakeD1();
    await seedTenant(db);
    await seedCatalogSkills(db);
    const cookie = await ownerCookie(db);
    const off = await callHub(
      db,
      "POST",
      "/api/admin/skills/catalog/cat-scheduling/disable",
      {},
      { cookie },
    );
    expect(off.status).toBe(200);
    const res = await callHub(db, "GET", "/api/admin/skills/list", null, { cookie });
    expect(res.body.count).toBe(72);
    const skills = res.body.skills as Array<Record<string, unknown>>;
    expect(skills.find((s) => s.id === "cat-scheduling")?.enabled).toBe(false);
  });
});

describe("Slice 2 create — valid + audit, duplicates + validation errors", () => {
  it("creates an admin skill (source admin, enabled) + audit row with actor = owner email", async () => {
    const db = new FakeD1();
    await seedTenant(db);
    await seedCatalogSkills(db);
    const cookie = await ownerCookie(db);
    const res = await callHub(db, "POST", "/api/admin/skills/catalog", createBody(), { cookie });
    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);
    const skill = res.body.skill as Record<string, unknown>;
    expect(skill.id).toBe("cat-test-skill");
    expect(skill.name).toBe("test-skill");
    expect(skill.source).toBe("admin");
    expect(skill.enabled).toBe(true);
    expect(skill.installs).toBe(0);
    const rows = await auditRows(db);
    expect(rows).toHaveLength(1);
    expect(rows[0].actor).toBe(OWNER_ADMIN_EMAIL);
    expect(rows[0].action).toBe("catalog_skill_create");
    expect(rows[0].target).toBe("cat-test-skill");
    const detail = JSON.parse(String(rows[0].detail)) as Record<string, unknown>;
    expect(detail.name).toBe("test-skill");
    expect(detail.tier).toBe("pro");
    // The new skill shows up in the admin list (73 rows now: 72 catalog + 1 admin).
    const list = await callHub(db, "GET", "/api/admin/skills/list", null, { cookie });
    expect(list.body.count).toBe(73);
  });

  it("create via x-admin-token works, audit actor is 'admin'", async () => {
    const db = new FakeD1();
    await seedTenant(db);
    const res = await callHub(db, "POST", "/api/admin/skills/catalog", createBody(), {
      headers: { "x-admin-token": "test-admin" },
    });
    expect(res.status).toBe(200);
    const rows = await auditRows(db);
    expect(rows[0].actor).toBe("admin");
    expect(rows[0].action).toBe("catalog_skill_create");
  });

  it("duplicate name -> 409 skill_exists, no audit row", async () => {
    const db = new FakeD1();
    await seedTenant(db);
    const cookie = await ownerCookie(db);
    expect((await callHub(db, "POST", "/api/admin/skills/catalog", createBody(), { cookie })).status).toBe(200);
    const dup = await callHub(db, "POST", "/api/admin/skills/catalog", createBody(), { cookie });
    expect(dup.status).toBe(409);
    expect(dup.body.error).toBe("skill_exists");
    expect(await auditRows(db)).toHaveLength(1);
  });

  it("duplicate of a seed id -> 409 (email-management already exists)", async () => {
    const db = new FakeD1();
    await seedTenant(db);
    await seedCatalogSkills(db);
    const cookie = await ownerCookie(db);
    const res = await callHub(
      db,
      "POST",
      "/api/admin/skills/catalog",
      createBody({ name: "email-management" }),
      { cookie },
    );
    expect(res.status).toBe(409);
    expect(res.body.error).toBe("skill_exists");
  });

  it.each([
    ["bad name (spaces)", { name: "My Skill" }, "invalid_name"],
    ["bad name (uppercase)", { name: "Test-Skill" }, "invalid_name"],
    ["empty description", { description: "   " }, "invalid_description"],
    ["empty category", { category: "" }, "invalid_category"],
    ["bad tier", { tier: "enterprise" }, "invalid_tier"],
  ])("create %s -> 400 %s", async (_label, overrides, error) => {
    const db = new FakeD1();
    await seedTenant(db);
    const cookie = await ownerCookie(db);
    const res = await callHub(db, "POST", "/api/admin/skills/catalog", createBody(overrides), { cookie });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe(error);
    expect(await auditRows(db)).toHaveLength(0);
  });

  it("invalid manifest (no steps) -> 400 invalid_manifest with a field-named detail", async () => {
    const db = new FakeD1();
    await seedTenant(db);
    const cookie = await ownerCookie(db);
    const res = await callHub(
      db,
      "POST",
      "/api/admin/skills/catalog",
      createBody({ manifest: adminManifest({ steps: [] }) }),
      { cookie },
    );
    expect(res.status).toBe(400);
    expect(res.body.error).toBe("invalid_manifest");
    expect(typeof res.body.detail).toBe("string");
    expect(res.body.detail).toContain("steps");
  });

  it("manifest without gate/args -> 400 invalid_manifest (catalog bar)", async () => {
    const db = new FakeD1();
    await seedTenant(db);
    const cookie = await ownerCookie(db);
    const { gate: _g, args: _a, ...bare } = adminManifest();
    const res = await callHub(
      db,
      "POST",
      "/api/admin/skills/catalog",
      createBody({ manifest: bare }),
      { cookie },
    );
    expect(res.status).toBe(400);
    expect(res.body.error).toBe("invalid_manifest");
  });

  it("Anthropic SKILL.md string manifest -> 200, stored as anthropic (origin forced to catalog)", async () => {
    const db = new FakeD1();
    await seedTenant(db);
    const cookie = await ownerCookie(db);
    const md = `---\nname: md-skill\ndescription: A skill from a SKILL.md file\nallowed-tools: web-search\n---\n\nDo the research, then report with sources.`;
    const res = await callHub(
      db,
      "POST",
      "/api/admin/skills/catalog",
      createBody({ name: "md-skill", manifest: md }),
      { cookie },
    );
    expect(res.status).toBe(200);
    const get = await callHub(db, "GET", "/api/admin/skills/catalog/cat-md-skill", null, { cookie });
    expect(get.status).toBe(200);
    const manifest = get.body.manifest as Record<string, unknown>;
    expect(manifest.format).toBe("anthropic");
    expect(manifest.origin).toBe("catalog");
    expect(manifest.gate).toBe("confirm");
  });
});

describe("Slice 2 get one + edit — manifest round-trip, id stable, audit fields", () => {
  it("GET one returns the row + parsed manifest; unknown id -> 404", async () => {
    const db = new FakeD1();
    await seedTenant(db);
    await seedCatalogSkills(db);
    const cookie = await ownerCookie(db);
    const res = await callHub(db, "GET", "/api/admin/skills/catalog/cat-email-management", null, { cookie });
    expect(res.status).toBe(200);
    const skill = res.body.skill as Record<string, unknown>;
    expect(skill.id).toBe("cat-email-management");
    expect(skill.source).toBe("seed");
    const manifest = res.body.manifest as Record<string, unknown>;
    expect(manifest.name).toBe("email-management");
    const missing = await callHub(db, "GET", "/api/admin/skills/catalog/cat-nope", null, { cookie });
    expect(missing.status).toBe(404);
    expect(missing.body.error).toBe("skill_not_found");
  });

  it("edit description + tier -> 200 + audit row with changed field NAMES only", async () => {
    const db = new FakeD1();
    await seedTenant(db);
    await seedCatalogSkills(db);
    const cookie = await ownerCookie(db);
    // Version-relative (hub v52): cat-scheduling is 1.0.1 since the
    // trigger-only pass — a metadata-only edit bumps whatever the
    // stored version is, so read it first instead of pinning 1.0.1.
    const before = await callHub(db, "GET", "/api/admin/skills/catalog/cat-scheduling", null, { cookie });
    const storedVersion = (before.body.manifest as Record<string, unknown>).version as string;
    const bumped = bumpPatchVersion(storedVersion);
    const res = await callHub(
      db,
      "POST",
      "/api/admin/skills/catalog/cat-scheduling",
      { description: "New description", tier: "free" },
      { cookie },
    );
    expect(res.status).toBe(200);
    const skill = res.body.skill as Record<string, unknown>;
    expect(skill.description).toBe("New description");
    expect(skill.tier).toBe("free");
    expect(skill.updated_at).not.toBeNull();
    // Hub v44 (S3-3): a metadata-only edit auto-bumps the stored
    // manifest version, so "manifest" joins the changed fields and the
    // audit row records the resulting version + bump flag.
    expect(res.body.version).toBe(bumped);
    expect(res.body.version_bumped).toBe(true);
    const rows = await auditRows(db);
    expect(rows).toHaveLength(1);
    expect(rows[0].action).toBe("catalog_skill_edit");
    expect(rows[0].target).toBe("cat-scheduling");
    const detail = JSON.parse(String(rows[0].detail)) as Record<string, unknown>;
    expect(detail.fields).toEqual(["description", "tier", "manifest"]);
    expect(detail.version).toBe(bumped);
    expect(detail.version_bumped).toBe(true);
    expect(JSON.stringify(detail)).not.toContain("New description");
  });

  it("edit name -> 200, id stays cat-<old name>", async () => {
    const db = new FakeD1();
    await seedTenant(db);
    const cookie = await ownerCookie(db);
    await callHub(db, "POST", "/api/admin/skills/catalog", createBody(), { cookie });
    const res = await callHub(
      db,
      "POST",
      "/api/admin/skills/catalog/cat-test-skill",
      { name: "renamed-skill" },
      { cookie },
    );
    expect(res.status).toBe(200);
    expect((res.body.skill as Record<string, unknown>).id).toBe("cat-test-skill");
    expect((res.body.skill as Record<string, unknown>).name).toBe("renamed-skill");
    const list = await callHub(db, "GET", "/api/admin/skills/list", null, { cookie });
    expect(list.body.count).toBe(1);
  });

  it("edit manifest -> 200, stored manifest is the new one", async () => {
    const db = new FakeD1();
    await seedTenant(db);
    const cookie = await ownerCookie(db);
    await callHub(db, "POST", "/api/admin/skills/catalog", createBody(), { cookie });
    const res = await callHub(
      db,
      "POST",
      "/api/admin/skills/catalog/cat-test-skill",
      { manifest: adminManifest({ trigger: "renamed-trigger" }) },
      { cookie },
    );
    expect(res.status).toBe(200);
    const get = await callHub(db, "GET", "/api/admin/skills/catalog/cat-test-skill", null, { cookie });
    expect((get.body.manifest as Record<string, unknown>).trigger).toBe("renamed-trigger");
  });

  it("edit with no changes -> 400 no_changes; unknown id -> 404; bad manifest -> 400", async () => {
    const db = new FakeD1();
    await seedTenant(db);
    await seedCatalogSkills(db);
    const cookie = await ownerCookie(db);
    const empty = await callHub(db, "POST", "/api/admin/skills/catalog/cat-scheduling", {}, { cookie });
    expect(empty.status).toBe(400);
    expect(empty.body.error).toBe("no_changes");
    const missing = await callHub(db, "POST", "/api/admin/skills/catalog/cat-nope", { description: "x" }, { cookie });
    expect(missing.status).toBe(404);
    const bad = await callHub(
      db,
      "POST",
      "/api/admin/skills/catalog/cat-scheduling",
      { manifest: { name: "x" } },
      { cookie },
    );
    expect(bad.status).toBe(400);
    expect(bad.body.error).toBe("invalid_manifest");
    expect(await auditRows(db)).toHaveLength(0);
  });
});

describe("Slice 2 disable/enable — phone catalog + install follow the flag", () => {
  it("disable -> phone list drops the skill, install -> 403 skill_disabled; re-enable restores both", async () => {
    const db = new FakeD1();
    await seedTenant(db, "t-pro");
    await seedCatalogSkills(db);
    const cookie = await ownerCookie(db);
    const off = await callHub(db, "POST", "/api/admin/skills/catalog/cat-scheduling/disable", {}, { cookie });
    expect(off.status).toBe(200);
    expect((off.body.skill as Record<string, unknown>).enabled).toBe(false);
    const rows = await auditRows(db);
    expect(rows[0].action).toBe("catalog_skill_disable");
    expect(rows[0].actor).toBe(OWNER_ADMIN_EMAIL);

    const list = await handleRequest(
      new Request("https://hub/api/skills/catalog?tenant_id=t-pro", {
        method: "GET",
        headers: INTERNAL,
      }),
      fakeEnv(db),
    );
    const listBody = (await list.json()) as Record<string, unknown>;
    expect(listBody.count).toBe(71);
    expect((listBody.skills as Array<Record<string, unknown>>).map((s) => s.id)).not.toContain("cat-scheduling");

    const install = await handleRequest(
      new Request("https://hub/api/skills/catalog/install", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...INTERNAL },
        body: JSON.stringify({ tenant_id: "t-pro", skill_id: "cat-scheduling" }),
      }),
      fakeEnv(db),
    );
    expect(install.status).toBe(403);
    expect(((await install.json()) as Record<string, unknown>).error).toBe("skill_disabled");

    const on = await callHub(db, "POST", "/api/admin/skills/catalog/cat-scheduling/enable", {}, { cookie });
    expect(on.status).toBe(200);
    expect((on.body.skill as Record<string, unknown>).enabled).toBe(true);
    const list2 = await handleRequest(
      new Request("https://hub/api/skills/catalog?tenant_id=t-pro", {
        method: "GET",
        headers: INTERNAL,
      }),
      fakeEnv(db),
    );
    expect(((await list2.json()) as Record<string, unknown>).count).toBe(72);
    expect(await auditRows(db)).toHaveLength(2);
  });

  it("disable/enable unknown id -> 404, no audit row", async () => {
    const db = new FakeD1();
    await seedTenant(db);
    const cookie = await ownerCookie(db);
    const res = await callHub(db, "POST", "/api/admin/skills/catalog/cat-nope/disable", {}, { cookie });
    expect(res.status).toBe(404);
    expect(res.body.error).toBe("skill_not_found");
    expect(await auditRows(db)).toHaveLength(0);
  });

  it("existing installs survive a disable (the phone keeps what it installed)", async () => {
    const db = new FakeD1();
    await seedTenant(db, "t-pro");
    await seedCatalogSkills(db);
    await db
      .prepare("INSERT INTO skill_catalog_installs (tenant_id, skill_id, installed_at) VALUES (?, ?, ?)")
      .bind("t-pro", "cat-scheduling", 1700000000000)
      .run();
    const cookie = await ownerCookie(db);
    await callHub(db, "POST", "/api/admin/skills/catalog/cat-scheduling/disable", {}, { cookie });
    const res = await callHub(db, "GET", "/api/admin/skills/list", null, { cookie });
    const skills = res.body.skills as Array<Record<string, unknown>>;
    expect(skills.find((s) => s.id === "cat-scheduling")?.installs).toBe(1);
  });

  it("legacy rows (no enabled column) count as enabled in the phone list", async () => {
    const db = new FakeD1();
    await seedTenant(db, "t-pro");
    // 7-column INSERT, like the pre-0022 seeds: no enabled/source/updated_at.
    await db
      .prepare(
        "INSERT INTO skill_catalog (id, name, description, manifest, category, tier, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
      )
      .bind(
        "cat-legacy",
        "legacy",
        "written before migration 0022",
        JSON.stringify(adminManifest({ name: "legacy" })),
        "productivity",
        "free",
        1,
      )
      .run();
    const list = await handleRequest(
      new Request("https://hub/api/skills/catalog?tenant_id=t-pro", {
        method: "GET",
        headers: INTERNAL,
      }),
      fakeEnv(db),
    );
    const body = (await list.json()) as Record<string, unknown>;
    expect(body.count).toBe(1);
    expect(((body.skills as Array<Record<string, unknown>>)[0]).enabled).toBe(true);
  });
});

describe("Slice 2 /admin page — catalog section + add/edit form", () => {
  it("dashboard HTML has the catalog section, the form and the loadCatalog wiring", () => {
    const html = adminDashboardPage(OWNER_ADMIN_EMAIL);
    expect(html).toContain("Skills — catalog");
    expect(html).toContain("Add / edit catalog skill");
    expect(html).toContain('id="skillsCatalog"');
    expect(html).toContain('id="catName"');
    expect(html).toContain('id="catManifest"');
    expect(html).toContain('id="catSaveBtn"');
    expect(html).toContain("/api/admin/skills/list");
    expect(html).toContain("/api/admin/skills/catalog");
    // The Slice 1 review queue is still there, untouched.
    expect(html).toContain("Skills — review queue");
    expect(html).toContain('id="skillsQueue"');
  });
});
