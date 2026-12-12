// Hub v45 — /download + releases registry updated to 1.36.16 (migration 0034).
// Verifies the live path end to end: a 1.36.16 current row (same values as
// migration 0034) drives /download + the home chip, and /health reports 45.
import { describe, expect, it } from "vitest";
import { FakeD1 } from "./fake-d1";
import { handleRequest, type Env } from "../src/hub";
import { OWNER_ADMIN_EMAIL } from "../src/admin";

function fakeEnv(db: FakeD1, overrides: Partial<Env> = {}): Env {
  return {
    DB: db as unknown as Env["DB"],
    JWT_SECRET: "test-jwt-secret",
    INTERNAL_SECRET: "test-internal-secret",
    LLM_ADMIN_TOKEN: "test-llm-admin-token",
    KEY_ENC_SECRET: "test-key-enc-secret-32-chars-long!!",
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

async function seedCurrent13616(db: FakeD1): Promise<void> {
  await db
    .prepare(
      "INSERT INTO releases (id, version, version_name, version_code, size_bytes, size_label, sha256, drive_file_id, changelog, is_current, created_at, published_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(
      "rel-1.36.16",
      "1.36.16",
      "1.36.16-PRO",
      98,
      18009062,
      "17.17 MiB",
      "a18944539bce2d56e6464a05a2b787e3eb4eb464f2994a8b5d4c84112dc98f7a",
      "19IMTCSRoTdo92n2trGq7ZHERhgFcu7z0",
      JSON.stringify(["Skills now really run — a generic skill-step executor means 0 of the 50 skills are left with no execution path (was 32). A skill you install now does its work instead of only being named in a prompt"]),
      1,
      1796812140000,
      "admin",
    )
    .run();
}

async function callHubText(
  db: FakeD1,
  method: string,
  path: string,
): Promise<{ status: number; text: string }> {
  const res = await handleRequest(
    new Request(`https://hub.test${path}`, { method }),
    fakeEnv(db),
    { waitUntil: () => {} } as never,
  );
  return { status: res.status, text: await res.text() };
}

describe("Hub v45 (1.36.16 current: migration 0034)", () => {
  it("GET /health reports version 46", async () => {
    const db = new FakeD1();
    const res = await handleRequest(
      new Request("https://hub.test/health"),
      fakeEnv(db),
      { waitUntil: () => {} } as never,
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.version).toBe("73");
  });

  it("seeded 1.36.16 current row -> /download shows 1.36.16 + Hub v46", async () => {
    const db = new FakeD1();
    await seedTenant(db);
    await seedCurrent13616(db);
    const page = await callHubText(db, "GET", "/download");
    expect(page.status).toBe(200);
    expect(page.text).toContain("1.36.16");
    expect(page.text).toContain("17.17 MiB");
    expect(page.text).toContain("19IMTCSRoTdo92n2trGq7ZHERhgFcu7z0");
    expect(page.text).toContain("Skills now really run");
    expect(page.text).toContain("Hub v73");
    expect(page.text).toContain("The current hub version is v73.");
    expect(page.text).not.toContain("1.36.15");
  });

  it("home chip follows the 1.36.16 current row", async () => {
    const db = new FakeD1();
    await seedTenant(db);
    await seedCurrent13616(db);
    const home = await callHubText(db, "GET", "/");
    expect(home.status).toBe(200);
    expect(home.text).toContain("App v1.36.16 · 17.17 MiB");
  });
});
