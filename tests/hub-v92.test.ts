/**
 * Hub v93 — app 2.0.4-PRO vc169 release registry point (migration 0065).
 * /download + /api/app/update current release 2.0.4 dikhaye: vc168 par
 * update hai, vc169 par nahi. Fallback constants bhi 2.0.4.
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

async function seed204(db: FakeD1): Promise<void> {
  await db
    .prepare(
      "INSERT INTO releases (id, version, version_name, version_code, size_bytes, size_label, sha256, drive_file_id, changelog, is_current, created_at, published_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(
      "rel-2.0.4",
      "2.0.4",
      "2.0.4-PRO",
      169,
      98317788,
      "93.76 MiB",
      "7a52641ac9fbc3150c628f63ffcc809258f7f6f5bc75be66132e2c94b91812a3",
      "1btaYn_SqH5hS39nhLVa7B2tudpZu9Ueh",
      JSON.stringify(["Samajh kar khud pura karega"]),
      1,
      Date.now(),
      "samajh-2040",
    )
    .run();
}

describe("hub v92 release 2.0.4 point", () => {
  it("fallback constants 2.0.4 / 93.76 MiB / sahi SHA", () => {
    expect(APK_VERSION).toBe("2.0.4");
    expect(APK_SIZE).toBe("93.76 MiB");
    expect(APK_SHA256).toBe(
      "7a52641ac9fbc3150c628f63ffcc809258f7f6f5bc75be66132e2c94b91812a3",
    );
    const html = downloadPage(null);
    expect(html).toContain("2.0.4");
    expect(html).toContain("1btaYn_SqH5hS39nhLVa7B2tudpZu9Ueh");
    expect(html).toContain("The current hub version is v93.");
  });

  it("migration 0066 rel-2.0.4 vc169 current karta hai", () => {
    const sql = readFileSync("d1/migrations/0066_release204_samajh.sql", "utf8");
    expect(sql).toContain("'rel-2.0.4', '2.0.4', '2.0.4-PRO', 169, 98317788");
    expect(sql).toContain("UPDATE releases SET is_current = 0 WHERE is_current = 1;");
    expect(sql).toContain("'0066_release204_samajh.sql'");
  });

  it("/api/app/update: vc168 par update hai, vc169 par nahi", async () => {
    const db = new FakeD1();
    await seed204(db);
    const env = fakeEnv(db);
    const r168 = await handleRequest(
      new Request("https://hub.test/api/app/update?version_code=168"),
      env,
    );
    const b168 = (await r168.json()) as Record<string, unknown>;
    expect(b168.hub_version).toBe("93");
    expect(b168.update_available).toBe(true);
    expect((b168.latest as Record<string, unknown>).version).toBe("2.0.4");
    expect((b168.latest as Record<string, unknown>).version_code).toBe(169);

    const r169 = await handleRequest(
      new Request("https://hub.test/api/app/update?version_code=169"),
      env,
    );
    const b169 = (await r169.json()) as Record<string, unknown>;
    expect(b169.update_available).toBe(false);
  });

  it("/download registry se 2.0.4 dikhata hai, /health v92", async () => {
    const db = new FakeD1();
    await seed204(db);
    const env = fakeEnv(db);
    const dl = await handleRequest(new Request("https://hub.test/download"), env);
    expect(dl.status).toBe(200);
    const text = await dl.text();
    expect(text).toContain("v2.0.4");
    expect(text).toContain("93.76 MiB");
    const health = await handleRequest(new Request("https://hub.test/health"), env);
    expect(health.status).toBe(200);
    expect(((await health.json()) as Record<string, unknown>).version).toBe("93");
  });
});
