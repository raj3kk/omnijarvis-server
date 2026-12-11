import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ERASURE_TABLES, eraseTenantContent, previewErasure } from "../src/erasure";
import type { D1Like } from "../src/db";

const SQL48 = readFileSync(new URL("../d1/migrations/0048_unified_erasure.sql", import.meta.url), "utf8");

// Minimal in-memory D1 fake: tenant rows per table.
function fakeDb(seed: Record<string, string[]>) {
  const tables = new Map(Object.entries(seed).map(([k, v]) => [k, [...v]]));
  const log: unknown[][] = [];
  const db = {
    prepare(sql: string) {
      let args: unknown[] = [];
      const stmt = {
        bind(...a: unknown[]) { args = a; return stmt; },
        async first<T>() {
          const m = sql.match(/FROM (\w+)/);
          const rows = tables.get(m?.[1] ?? "") ?? [];
          return { n: rows.filter((t) => t === args[0]).length } as T;
        },
        async all<T>() { return { results: [] as T[] }; },
        async run() {
          const del = sql.match(/DELETE FROM (\w+)/);
          if (del) {
            const rows = tables.get(del[1]) ?? [];
            tables.set(del[1], rows.filter((t) => t !== args[0]));
          }
          if (sql.includes("INSERT INTO erasure_log")) log.push(args);
          return { success: true };
        },
      };
      return stmt;
    },
  } as unknown as D1Like;
  return { db, tables, log };
}

describe("hub v59 unified erasure (vc147)", () => {
  it("migration creates counts-only audit log", () => {
    expect(SQL48).toContain("erasure_log");
    expect(SQL48).toContain("counts_json");
  });
  it("preview counts only this tenant, retained named", async () => {
    const seed: Record<string, string[]> = {};
    for (const t of ERASURE_TABLES) seed[t] = ["t1", "t1", "other"];
    const { db } = fakeDb(seed);
    const prev = await previewErasure(db, "t1");
    expect(prev.total).toBe(ERASURE_TABLES.length * 2);
    expect(prev.counts.memories).toBe(2);
    expect(prev.retained).toContain("billing_records");
  });
  it("erase deletes tenant rows everywhere, other tenant untouched, log written", async () => {
    const seed: Record<string, string[]> = {};
    for (const t of ERASURE_TABLES) seed[t] = ["t1", "other"];
    const { db, tables, log } = fakeDb(seed);
    const res = await eraseTenantContent(db, "t1", 1700000000000);
    expect(res.total).toBe(ERASURE_TABLES.length);
    for (const t of ERASURE_TABLES) expect(tables.get(t)).toEqual(["other"]);
    expect(log.length).toBe(1);
    expect(String(log[0][2])).toContain("memories");
    // second erase is a clean zero, not an error
    const again = await eraseTenantContent(db, "t1", 1700000001000);
    expect(again.total).toBe(0);
  });
});
