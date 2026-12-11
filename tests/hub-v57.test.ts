// Hub v57 — app self-update: /api/app/update + min-version gate +
// kill-switch + rollback note (migration 0046, vc142 point 3).
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { FakeD1 } from "./fake-d1";
import { handleRequest, type Env } from "../src/hub";
import {
  appUpdateCheck,
  seedReleases,
  setReleaseUpdatePolicy,
} from "../src/releases";

const SQL46 = readFileSync(
  new URL("../d1/migrations/0046_app_update_policy.sql", import.meta.url),
  "utf8",
);

function fakeEnv(db: FakeD1): Env {
  return {
    DB: db as unknown as Env["DB"],
    JWT_SECRET: "test-jwt",
    INTERNAL_SECRET: "test-internal",
    LLM_ADMIN_TOKEN: "test-admin",
    KEY_ENC_SECRET: "test-key-enc",
  } as unknown as Env;
}

async function update(db: FakeD1, vc: number) {
  const res = await handleRequest(
    new Request(`https://hub.test/api/app/update?version_code=${vc}`),
    fakeEnv(db),
  );
  return { status: res.status, body: (await res.json()) as Record<string, any> };
}

describe("hub v57 app self-update (vc142)", () => {
  it("migration 0046 adds policy columns + records itself", () => {
    expect(SQL46).toContain("ADD COLUMN min_version_code");
    expect(SQL46).toContain("ADD COLUMN update_blocked");
    expect(SQL46).toContain("ADD COLUMN rollback_note");
    expect(SQL46).toContain("0046_app_update_policy.sql");
  });

  it("newer current release = update available, install-over note", async () => {
    const db = new FakeD1();
    await seedReleases(db as never);
    const r = await update(db, 70);
    expect(r.status).toBe(200);
    expect(r.body.hub_version).toBe("57");
    expect(r.body.update_available).toBe(true);
    expect(r.body.force_update).toBe(false);
    expect(r.body.latest.version_code).toBe(74);
    expect(r.body.latest.download_url).toContain("drive.google.com");
    expect(r.body.install_note).toContain("uninstall mat karo");
    const same = await update(db, 74);
    expect(same.body.update_available).toBe(false);
  });

  it("min-version gate forces below-minimum installs only", async () => {
    const db = new FakeD1();
    await seedReleases(db as never);
    const set = await setReleaseUpdatePolicy(db as never, "rel-1.31.0", {
      min_version_code: 72,
      rollback_note: "Masla ho to purana version hub /download se milega.",
    });
    expect(set.ok).toBe(true);
    const old = await update(db, 70);
    expect(old.body.force_update).toBe(true);
    expect(old.body.min_version_code).toBe(72);
    expect(old.body.rollback_note).toContain("purana version");
    const okVc = await update(db, 73);
    expect(okVc.body.update_available).toBe(true);
    expect(okVc.body.force_update).toBe(false);
  });

  it("kill-switch blocks the offer even below minimum", async () => {
    const db = new FakeD1();
    await seedReleases(db as never);
    await setReleaseUpdatePolicy(db as never, "rel-1.31.0", {
      min_version_code: 72,
      update_blocked: true,
    });
    const r = await update(db, 70);
    expect(r.body.update_blocked).toBe(true);
    expect(r.body.update_available).toBe(false);
    expect(r.body.force_update).toBe(false);
  });

  it("no current release = honest no-update, never fake", () => {
    const c = appUpdateCheck(null, 141);
    expect(c.update_available).toBe(false);
    expect(c.latest).toBeNull();
  });

  it("admin update-policy route is owner-gated (404 unauth)", async () => {
    const db = new FakeD1();
    await seedReleases(db as never);
    const res = await handleRequest(
      new Request("https://hub.test/api/admin/releases/rel-1.31.0/update-policy", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ update_blocked: true }),
      }),
      fakeEnv(db),
    );
    expect(res.status).toBe(404);
  });
});
