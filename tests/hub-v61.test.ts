import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  clampLinkDays,
  createFileLink,
  listFileLinks,
  revokeFileLink,
  serveFileLink,
} from "../src/filelinks";
import type { D1Like } from "../src/db";

const SQL50 = readFileSync(new URL("../d1/migrations/0050_file_links.sql", import.meta.url), "utf8");
const now = 1_765_238_400_000;

function fakeDb() {
  const links = new Map<string, Record<string, unknown>>();
  const db = {
    prepare(sql: string) {
      let args: unknown[] = [];
      const stmt = {
        bind(...a: unknown[]) { args = a; return stmt; },
        async first<T>() {
          if (sql.includes("FROM file_links")) return (links.get(String(args[0])) ?? null) as T;
          return null as T;
        },
        async all<T>() {
          const rows = [...links.values()].filter((r) => r.tenant_id === args[0]);
          return { results: rows as T[] };
        },
        async run() {
          if (sql.includes("INSERT INTO file_links")) {
            links.set(String(args[0]), {
              id: args[0], tenant_id: args[1], token_hash: args[2], file_name: args[3],
              content_text: args[4], created_at: args[5], expires_at: args[6],
              revoked_at: null, download_count: 0,
            });
            return { success: true, meta: { changes: 1 } };
          }
          if (sql.includes("download_count = download_count + 1")) {
            const row = links.get(String(args[0]));
            if (row) row.download_count = Number(row.download_count) + 1;
            return { success: true, meta: { changes: row ? 1 : 0 } };
          }
          if (sql.includes("SET revoked_at")) {
            const row = links.get(String(args[1]));
            if (row && row.tenant_id === args[2] && row.revoked_at === null) {
              row.revoked_at = args[0];
              return { success: true, meta: { changes: 1 } };
            }
            return { success: true, meta: { changes: 0 } };
          }
          return { success: true, meta: { changes: 0 } };
        },
      };
      return stmt;
    },
  } as unknown as D1Like;
  return { db, links };
}

describe("hub v61 file links (vc151 C19)", () => {
  it("migration stores token hash only with expiry and revoke", () => {
    expect(SQL50).toContain("file_links");
    expect(SQL50).toContain("token_hash");
    expect(SQL50).toContain("expires_at");
    expect(SQL50).toContain("revoked_at");
  });

  it("expiry default 7 days, clamped 1..30", () => {
    expect(clampLinkDays(undefined)).toBe(7);
    expect(clampLinkDays(365)).toBe(30);
    expect(clampLinkDays(0)).toBe(1);
  });

  it("create then serve with token, wrong token rejected", async () => {
    const { db, links } = fakeDb();
    const created = await createFileLink(db, "t1", { file_name: "report.txt", content_text: "hello" }, now);
    expect(created.ok).toBe(true);
    expect(created.expires_at).toBe(now + 7 * 24 * 60 * 60 * 1000);
    expect(created.warning).toContain("revoke");
    const stored = links.get(created.id!);
    expect(String(stored?.token_hash)).not.toContain(created.token!);
    const served = await serveFileLink(db, created.id!, created.token!, now + 1000);
    expect(served.ok).toBe(true);
    expect(served.content_text).toBe("hello");
    expect((await serveFileLink(db, created.id!, "galat", now + 1000)).ok).toBe(false);
    expect((await serveFileLink(db, "fl_unknown", created.token!, now + 1000)).ok).toBe(false);
  });

  it("expired and revoked links never serve, cross-tenant revoke fails", async () => {
    const { db } = fakeDb();
    const created = await createFileLink(db, "t1", { file_name: "a.txt", content_text: "x", expiry_days: 1 }, now);
    const after2Days = now + 2 * 24 * 60 * 60 * 1000;
    expect((await serveFileLink(db, created.id!, created.token!, after2Days)).ok).toBe(false);
    const second = await createFileLink(db, "t1", { file_name: "b.txt", content_text: "y" }, now);
    expect((await revokeFileLink(db, "t2", second.id!, now + 1000)).ok).toBe(false);
    expect((await revokeFileLink(db, "t1", second.id!, now + 1000)).ok).toBe(true);
    expect((await serveFileLink(db, second.id!, second.token!, now + 2000)).ok).toBe(false);
    const listed = await listFileLinks(db, "t1", now + 2000);
    expect(listed.find((l) => l.id === second.id)?.state).toBe("revoked");
  });

  it("bad input rejected", async () => {
    const { db } = fakeDb();
    expect((await createFileLink(db, "t1", { file_name: "", content_text: "x" }, now)).ok).toBe(false);
    expect((await createFileLink(db, "t1", { file_name: "a.txt", content_text: "" }, now)).ok).toBe(false);
  });
});
