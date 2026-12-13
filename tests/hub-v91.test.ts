/**
 * Hub v91 — app 2.0.3-PRO vc168 release registry point (migration 0065).
 * /download + /api/app/update current release 2.0.3 dikhaye: vc167 par
 * update hai, vc168 par nahi. Fallback constants bhi 2.0.3.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { FakeD1 } from "./fake-d1";
import { handleRequest, type Env } from "../src/hub";
import { resetRateLimitFallback } from "../src/ratelimit";
import { APK_SHA256, APK_SIZE, APK_VERSION, downloadPage } from "../src/site";

beforeEach(() => {
  resetRateLimitFallback();
  vi.unstubAllGlobals();
});

function fakeEnv(db: FakeD1): Env {
  return {
    DB: db as unknown as Env["DB"],
  } as Env;
}

async function seed203(db: FakeD1): Promise<void> {
  await db
    .prepare(
      "INSERT INTO releases (id, version, version_name, version_code, size_bytes, size_label, sha256, drive_file_id, changelog, is_current, created_at, published_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(
      "rel-2.0.3",
      "2.0.3",
      "2.0.3-PRO",
      168,
      98301404,
      "93.75 MiB",
      "51a4d5072fa04a22e4f757aad92d97d12aec757272ae10368fd04ddcb4f51403",
      "1ulIOr7B4I3j1vww0nmnL5GI3lWvRzlQ4",
      JSON.stringify(["Train, mausam, video aur form jaise kaam ab seedha chalenge"]),
      1,
      Date.now(),
      "jad-fix-2030",
    )
    .run();
}

describe("hub v91 release 2.0.3 point", () => {
  it("fallback constants 2.0.3 / 93.75 MiB / sahi SHA", () => {
    expect(APK_VERSION).toBe("2.0.3");
    expect(APK_SIZE).toBe("93.75 MiB");
    expect(APK_SHA256).toBe(
      "51a4d5072fa04a22e4f757aad92d97d12aec757272ae10368fd04ddcb4f51403",
    );
    const html = downloadPage(null);
    expect(html).toContain("2.0.3");
    expect(html).toContain("1ulIOr7B4I3j1vww0nmnL5GI3lWvRzlQ4");
    expect(html).toContain("The current hub version is v91.");
  });

  it("migration 0065 rel-2.0.3 vc168 current karta hai", () => {
    const sql = readFileSync("d1/migrations/0065_release203_jad_fix.sql", "utf8");
    expect(sql).toContain("'rel-2.0.3', '2.0.3', '2.0.3-PRO', 168, 98301404");
    expect(sql).toContain("UPDATE releases SET is_current = 0 WHERE is_current = 1;");
    expect(sql).toContain("'0065_release203_jad_fix.sql'");
  });

  it("/api/app/update: vc167 par update hai, vc168 par nahi", async () => {
    const db = new FakeD1();
    await seed203(db);
    const env = fakeEnv(db);
    const r167 = await handleRequest(
      new Request("https://hub.test/api/app/update?version_code=167"),
      env,
    );
    const b167 = (await r167.json()) as Record<string, unknown>;
    expect(b167.hub_version).toBe("91");
    expect(b167.update_available).toBe(true);
    expect((b167.latest as Record<string, unknown>).version).toBe("2.0.3");
    expect((b167.latest as Record<string, unknown>).version_code).toBe(168);

    const r168 = await handleRequest(
      new Request("https://hub.test/api/app/update?version_code=168"),
      env,
    );
    const b168 = (await r168.json()) as Record<string, unknown>;
    expect(b168.update_available).toBe(false);
  });

  it("/download registry se 2.0.3 dikhata hai, /health v91", async () => {
    const db = new FakeD1();
    await seed203(db);
    const env = fakeEnv(db);
    const dl = await handleRequest(new Request("https://hub.test/download"), env);
    expect(dl.status).toBe(200);
    const text = await dl.text();
    expect(text).toContain("v2.0.3");
    expect(text).toContain("93.75 MiB");
    const health = await handleRequest(new Request("https://hub.test/health"), env);
    expect(health.status).toBe(200);
    expect(((await health.json()) as Record<string, unknown>).version).toBe("91");
  });
});
