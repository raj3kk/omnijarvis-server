// Admin Panel Slice 3 (hub v25) — releases registry from /admin:
// list/current/add/set-current (migration 0023) + /download and the
// home chip reading the current release from D1 (fallback = hardcoded
// constants when the table has no current row).
// Patterns: admin-slice2.test.ts (seedAdminSession/callHub/auditRows).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeD1 } from "./fake-d1";
import { handleRequest, type Env } from "../src/hub";
import { OWNER_ADMIN_EMAIL, adminDashboardPage } from "../src/admin";
import { newSessionToken } from "../src/licence-web";
import { seedReleases } from "../src/releases";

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

async function callHubText(
  db: FakeD1,
  method: string,
  path: string,
): Promise<{ status: number; text: string }> {
  const res = await handleRequest(new Request(`https://hub${path}`, { method }), fakeEnv(db));
  return { status: res.status, text: await res.text() };
}

async function auditRows(db: FakeD1): Promise<Array<Record<string, unknown>>> {
  const res = await db
    .prepare("SELECT actor, action, target, detail FROM admin_audit ORDER BY created_at ASC")
    .all<Record<string, unknown>>();
  return res.results ?? [];
}

const SHA_132 = "a".repeat(64);

function createBody(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    version: "1.32.0",
    version_name: "1.32.0-PRO",
    version_code: 75,
    size_bytes: 17100000,
    size_label: "16.31 MiB",
    sha256: SHA_132,
    drive_file_id: "1testDriveFileIdXYZ",
    changelog: ["First change in 1.32.0", "Second change in 1.32.0"],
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

describe("Slice 3 session gating — 404 not_found without auth, 404 for non-admin session (hub v43)", () => {
  const routes: Array<[string, string, unknown]> = [
    ["GET", "/api/admin/releases/list", null],
    ["GET", "/api/admin/releases/current", null],
    ["POST", "/api/admin/releases", createBody()],
    ["POST", "/api/admin/releases/rel-1.31.0/set-current", {}],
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
    const res = await callHub(db, "GET", "/api/admin/releases/list", null, {
      cookie: `lic_session=${token}`,
    });
    expect(res.status).toBe(404);
    expect(res.body.error).toBe("not_found");
  });
  it("x-admin-token still works on the list (machine callers)", async () => {
    const db = new FakeD1();
    await seedTenant(db);
    await seedReleases(db);
    const res = await callHub(db, "GET", "/api/admin/releases/list", null, {
      headers: { "x-admin-token": "test-admin" },
    });
    expect(res.status).toBe(200);
    expect(res.body.count).toBe(2);
  });
});

describe("Slice 3 list + current — seeded 1.28.3 history + 1.31.0 current", () => {
  it("list returns both rows, newest first; current is 1.31.0 with changelog + download URL", async () => {
    const db = new FakeD1();
    await seedTenant(db);
    await seedReleases(db);
    const cookie = await ownerCookie(db);
    const list = await callHub(db, "GET", "/api/admin/releases/list", null, { cookie });
    expect(list.status).toBe(200);
    expect(list.body.count).toBe(2);
    const releases = list.body.releases as Array<Record<string, unknown>>;
    expect(releases[0].version).toBe("1.31.0");
    expect(releases[0].is_current).toBe(true);
    expect(releases[1].version).toBe("1.28.3");
    expect(releases[1].is_current).toBe(false);
    const current = await callHub(db, "GET", "/api/admin/releases/current", null, { cookie });
    expect(current.status).toBe(200);
    const rel = current.body.release as Record<string, unknown>;
    expect(rel.version).toBe("1.31.0");
    expect(rel.version_code).toBe(74);
    expect(rel.size_bytes).toBe(17090648);
    expect(rel.size_label).toBe("16.30 MiB");
    expect(rel.sha256).toBe("2b941e31a870d80ab76dce1ba40a41b8bb2f6d5637b6ed7eaedfef2f0686e124");
    expect(rel.drive_file_id).toBe("1csNzPDCHrdd1WlIE-KrEAG-k3NalyLvy");
    expect(rel.download_url).toBe("https://drive.google.com/uc?export=download&id=1csNzPDCHrdd1WlIE-KrEAG-k3NalyLvy");
    expect(rel.changelog).toEqual(
      expect.arrayContaining(["Browser camera — a photo upload in the browser offers Camera; denying permission opens the gallery picker instead, never a crash"]),
    );
  });

  it("empty registry -> list 0 rows, current null (pages fall back to constants)", async () => {
    const db = new FakeD1();
    await seedTenant(db);
    const cookie = await ownerCookie(db);
    const list = await callHub(db, "GET", "/api/admin/releases/list", null, { cookie });
    expect(list.body.count).toBe(0);
    const current = await callHub(db, "GET", "/api/admin/releases/current", null, { cookie });
    expect(current.body.release).toBeNull();
  });

  it("corrupt changelog JSON -> row still lists, changelog is []", async () => {
    const db = new FakeD1();
    await seedTenant(db);
    await db
      .prepare(
        "INSERT INTO releases (id, version, version_name, version_code, size_bytes, size_label, sha256, drive_file_id, changelog, is_current, created_at, published_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      )
      .bind("rel-1.33.0", "1.33.0", "1.33.0-PRO", 76, 17100000, "16.31 MiB", SHA_132, "1testDriveFileIdXYZ", "not-json", 1, 1796500000000, "admin")
      .run();
    const cookie = await ownerCookie(db);
    const current = await callHub(db, "GET", "/api/admin/releases/current", null, { cookie });
    expect(current.status).toBe(200);
    expect((current.body.release as Record<string, unknown>).changelog).toEqual([]);
  });
});

describe("Slice 3 create — valid + audit, duplicates + validation errors", () => {
  it("creates a release (is_current=false, never auto-current) + audit row with actor = owner email", async () => {
    const db = new FakeD1();
    await seedTenant(db);
    await seedReleases(db);
    const cookie = await ownerCookie(db);
    const res = await callHub(db, "POST", "/api/admin/releases", createBody(), { cookie });
    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);
    const rel = res.body.release as Record<string, unknown>;
    expect(rel.id).toBe("rel-1.32.0");
    expect(rel.version).toBe("1.32.0");
    expect(rel.is_current).toBe(false);
    expect(rel.published_by).toBe(OWNER_ADMIN_EMAIL);
    const rows = await auditRows(db);
    expect(rows).toHaveLength(1);
    expect(rows[0].actor).toBe(OWNER_ADMIN_EMAIL);
    expect(rows[0].action).toBe("release_create");
    expect(rows[0].target).toBe("1.32.0");
    const detail = JSON.parse(String(rows[0].detail)) as Record<string, unknown>;
    expect(detail.version_code).toBe(75);
    // The new row shows up in the list (3 rows now); current is still 1.31.0.
    const list = await callHub(db, "GET", "/api/admin/releases/list", null, { cookie });
    expect(list.body.count).toBe(3);
    const current = await callHub(db, "GET", "/api/admin/releases/current", null, { cookie });
    expect((current.body.release as Record<string, unknown>).version).toBe("1.31.0");
  });

  it("create via x-admin-token works, audit actor is 'admin'", async () => {
    const db = new FakeD1();
    await seedTenant(db);
    const res = await callHub(db, "POST", "/api/admin/releases", createBody(), {
      headers: { "x-admin-token": "test-admin" },
    });
    expect(res.status).toBe(200);
    const rows = await auditRows(db);
    expect(rows[0].actor).toBe("admin");
    expect(rows[0].action).toBe("release_create");
  });

  it("duplicate version -> 409 release_exists, no extra audit row", async () => {
    const db = new FakeD1();
    await seedTenant(db);
    const cookie = await ownerCookie(db);
    expect((await callHub(db, "POST", "/api/admin/releases", createBody(), { cookie })).status).toBe(200);
    const dup = await callHub(db, "POST", "/api/admin/releases", createBody(), { cookie });
    expect(dup.status).toBe(409);
    expect(dup.body.error).toBe("release_exists");
    expect(await auditRows(db)).toHaveLength(1);
  });

  it("duplicate of a seeded version -> 409 (1.31.0 already exists)", async () => {
    const db = new FakeD1();
    await seedTenant(db);
    await seedReleases(db);
    const cookie = await ownerCookie(db);
    const res = await callHub(
      db,
      "POST",
      "/api/admin/releases",
      createBody({ version: "1.31.0", version_name: "1.31.0-PRO", version_code: 74 }),
      { cookie },
    );
    expect(res.status).toBe(409);
    expect(res.body.error).toBe("release_exists");
  });

  it.each([
    ["bad version (two parts)", { version: "1.32" }, "invalid_version"],
    ["bad version (letters)", { version: "v1.32.0" }, "invalid_version"],
    ["empty version name", { version_name: "   " }, "invalid_version_name"],
    ["version code 0", { version_code: 0 }, "invalid_version_code"],
    ["version code 1.5", { version_code: 1.5 }, "invalid_version_code"],
    ["version code as string", { version_code: "75" }, "invalid_version_code"],
    ["size bytes 0", { size_bytes: 0 }, "invalid_size_bytes"],
    ["empty size label", { size_label: "" }, "invalid_size_label"],
    ["short sha256", { sha256: "abc" }, "invalid_sha256"],
    ["uppercase sha256", { sha256: "A".repeat(64) }, "invalid_sha256"],
    ["short drive id", { drive_file_id: "abc" }, "invalid_drive_file_id"],
    ["empty changelog", { changelog: [] }, "invalid_changelog"],
    ["21 changelog bullets", { changelog: Array.from({ length: 21 }, (_, i) => `bullet ${i}`) }, "invalid_changelog"],
    ["bullet over 500 chars", { changelog: ["x".repeat(501)] }, "invalid_changelog"],
  ])("create %s -> 400 %s", async (_label, overrides, error) => {
    const db = new FakeD1();
    await seedTenant(db);
    const cookie = await ownerCookie(db);
    const res = await callHub(db, "POST", "/api/admin/releases", createBody(overrides), { cookie });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe(error);
    expect(await auditRows(db)).toHaveLength(0);
  });
});

describe("Slice 3 set-current — exactly one current release", () => {
  it("create + set-current switches the current release; old one clears; audit row written", async () => {
    const db = new FakeD1();
    await seedTenant(db);
    await seedReleases(db);
    const cookie = await ownerCookie(db);
    await callHub(db, "POST", "/api/admin/releases", createBody(), { cookie });
    const set = await callHub(db, "POST", "/api/admin/releases/rel-1.32.0/set-current", {}, { cookie });
    expect(set.status).toBe(200);
    expect((set.body.release as Record<string, unknown>).version).toBe("1.32.0");
    expect((set.body.release as Record<string, unknown>).is_current).toBe(true);
    const current = await callHub(db, "GET", "/api/admin/releases/current", null, { cookie });
    expect((current.body.release as Record<string, unknown>).version).toBe("1.32.0");
    const list = await callHub(db, "GET", "/api/admin/releases/list", null, { cookie });
    const releases = list.body.releases as Array<Record<string, unknown>>;
    expect(releases.find((r) => r.version === "1.31.0")?.is_current).toBe(false);
    expect(releases.filter((r) => r.is_current === true)).toHaveLength(1);
    const rows = await auditRows(db);
    expect(rows).toHaveLength(2);
    expect(rows[1].action).toBe("release_set_current");
    expect(rows[1].target).toBe("1.32.0");
    expect(rows[1].actor).toBe(OWNER_ADMIN_EMAIL);
  });

  it("set-current on the already-current release -> 200, still exactly one current", async () => {
    const db = new FakeD1();
    await seedTenant(db);
    await seedReleases(db);
    const cookie = await ownerCookie(db);
    const set = await callHub(db, "POST", "/api/admin/releases/rel-1.31.0/set-current", {}, { cookie });
    expect(set.status).toBe(200);
    const list = await callHub(db, "GET", "/api/admin/releases/list", null, { cookie });
    const releases = list.body.releases as Array<Record<string, unknown>>;
    expect(releases.filter((r) => r.is_current === true)).toHaveLength(1);
  });

  it("set-current unknown id -> 404, no audit row; bad id (slash) -> 400", async () => {
    const db = new FakeD1();
    await seedTenant(db);
    await seedReleases(db);
    const cookie = await ownerCookie(db);
    const missing = await callHub(db, "POST", "/api/admin/releases/rel-9.9.9/set-current", {}, { cookie });
    expect(missing.status).toBe(404);
    expect(missing.body.error).toBe("release_not_found");
    const bad = await callHub(db, "POST", "/api/admin/releases/rel-1.31.0/extra/set-current", {}, { cookie });
    expect(bad.status).toBe(400);
    expect(await auditRows(db)).toHaveLength(0);
  });
});

describe("Slice 3 /download + home chip read the registry (fallback = constants)", () => {
  it("seeded registry -> /download shows 1.31.0 + its bullets + Hub v46", async () => {
    const db = new FakeD1();
    await seedTenant(db);
    await seedReleases(db);
    const page = await callHubText(db, "GET", "/download");
    expect(page.status).toBe(200);
    expect(page.text).toContain("1.31.0");
    expect(page.text).toContain("16.30 MiB");
    expect(page.text).toContain("1csNzPDCHrdd1WlIE-KrEAG-k3NalyLvy");
    expect(page.text).toContain("Browser camera");
    expect(page.text).toContain("What changed in v1.31.0");
    expect(page.text).toContain("Hub v49");
    expect(page.text).toContain("The current hub version is v49.");
    expect(page.text).not.toContain("16.22 MiB");
  });

  it("empty registry -> /download falls back to the 1.36.17 constants", async () => {
    const db = new FakeD1();
    await seedTenant(db);
    const page = await callHubText(db, "GET", "/download");
    expect(page.status).toBe(200);
    expect(page.text).toContain("1.36.17");
    expect(page.text).toContain("17.17 MiB");
    expect(page.text).toContain("1hNhxw7Rt-SPdH4dzijvLg5Q1KQ69a0Xa");
    expect(page.text).toContain("Google sign-in now stays inside");
    expect(page.text).toContain("The current hub version is v49.");
  });

  it("set-current flips /download: after publishing 1.32.0 the page shows it", async () => {
    const db = new FakeD1();
    await seedTenant(db);
    await seedReleases(db);
    const cookie = await ownerCookie(db);
    await callHub(db, "POST", "/api/admin/releases", createBody(), { cookie });
    await callHub(db, "POST", "/api/admin/releases/rel-1.32.0/set-current", {}, { cookie });
    const page = await callHubText(db, "GET", "/download");
    expect(page.text).toContain("1.32.0");
    expect(page.text).toContain("16.31 MiB");
    expect(page.text).toContain("First change in 1.32.0");
    expect(page.text).not.toContain("1.31.0");
  });

  it("home chip follows the registry too (1.31.0 seeded, 1.36.17 fallback)", async () => {
    const seeded = new FakeD1();
    await seedTenant(seeded);
    await seedReleases(seeded);
    const withRows = await callHubText(seeded, "GET", "/");
    expect(withRows.status).toBe(200);
    expect(withRows.text).toContain("App v1.31.0 · 16.30 MiB");
    const empty = new FakeD1();
    await seedTenant(empty);
    const noRows = await callHubText(empty, "GET", "/");
    expect(noRows.text).toContain("App v1.36.17 · 17.17 MiB");
  });
});

describe("Slice 3 /admin page — releases section + publish form", () => {
  it("dashboard HTML has the releases section, the form and the API paths", () => {
    const html = adminDashboardPage(OWNER_ADMIN_EMAIL);
    expect(html).toContain("Releases");
    expect(html).toContain("Publish a release");
    expect(html).toContain('id="releases"');
    expect(html).toContain('id="relVersion"');
    expect(html).toContain('id="relVersionName"');
    expect(html).toContain('id="relVersionCode"');
    expect(html).toContain('id="relSizeBytes"');
    expect(html).toContain('id="relSizeLabel"');
    expect(html).toContain('id="relSha"');
    expect(html).toContain('id="relDriveId"');
    expect(html).toContain('id="relChangelog"');
    expect(html).toContain('id="relSaveBtn"');
    expect(html).toContain("/api/admin/releases/list");
    expect(html).toContain("/api/admin/releases");
    // The Slice 2 catalog section is still there, untouched.
    expect(html).toContain("Skills — catalog");
    expect(html).toContain('id="skillsCatalog"');
  });
});
