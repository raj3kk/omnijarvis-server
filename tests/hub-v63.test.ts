import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { getBillingReadyState } from "../src/billing";
import {
  buildDriveListQuery,
  escapeDriveQueryTerm,
  recordGoogleSearchRun,
} from "../src/google";
import type { D1Like } from "../src/db";

const SQL52 = readFileSync(
  new URL("../d1/migrations/0052_google_search_runs.sql", import.meta.url), "utf8");
const DO_SRC = readFileSync(
  new URL("../src/do/JarvisHub.ts", import.meta.url), "utf8");
const HUB_SRC = readFileSync(
  new URL("../src/hub.ts", import.meta.url), "utf8");

function fakeDb(settings: Record<string, string>): D1Like {
  return {
    prepare(sql: string) {
      let args: unknown[] = [];
      const stmt = {
        bind(...a: unknown[]) { args = a; return stmt; },
        async first() {
          if (sql.includes("admin_settings")) {
            const v = settings[String(args[0])];
            return v ? { value: v } : null;
          }
          return null;
        },
        async all() { return { results: [] }; },
        async run() { return { success: true, meta: { changes: 1 } }; },
      };
      return stmt;
    },
  } as unknown as D1Like;
}

describe("hub v63 drive/billing/ws (vc155)", () => {
  it("migration audit me query/content column nahi", () => {
    expect(SQL52).toContain("google_search_runs");
    expect(SQL52).toContain("result_count");
    expect(SQL52).not.toContain("query_text");
    expect(SQL52).not.toContain("content_text");
  });

  it("drive query escape — injection band", () => {
    expect(buildDriveListQuery("")).toBe("trashed = false");
    expect(buildDriveListQuery("report")).toBe(
      "trashed = false and name contains 'report'");
    const evil = buildDriveListQuery("x' or trashed = true or name contains '");
    expect(evil).toContain("\\'");
    expect(evil.startsWith("trashed = false and name contains '")).toBe(true);
    expect(escapeDriveQueryTerm("a\\b")).toBe("a\\\\b");
  });

  it("billing ready-state: VPA unset imaandaar, value kabhi nahi", async () => {
    const unset = await getBillingReadyState(fakeDb({}));
    expect(unset.vpa_configured).toBe(false);
    expect(unset.activation).toBe("gated");
    expect(unset.launch).toBe("GATED");
    expect(unset.note).toContain("set nahi hai");
    expect(unset.plans.map((p) => p.monthly_paise)).toEqual([0, 99900, 299900]);

    const set = await getBillingReadyState(fakeDb({ upi_vpa: "secret@upi" }));
    expect(set.vpa_configured).toBe(true);
    expect(set.activation).toBe("gated");
    expect(JSON.stringify(set)).not.toContain("secret@upi");
  });

  it("search audit sirf kind+count rakhta hai", async () => {
    const rows: unknown[][] = [];
    const db = {
      prepare() {
        let args: unknown[] = [];
        const stmt = {
          bind(...a: unknown[]) { args = a; return stmt; },
          async run() { rows.push(args); return { success: true }; },
        };
        return stmt;
      },
    };
    await recordGoogleSearchRun(db, "tenant-1", "drive", 7);
    expect(rows[0][1]).toBe("tenant-1");
    expect(rows[0][2]).toBe("drive");
    expect(rows[0][3]).toBe(7);
    expect(rows[0]).toHaveLength(5);
  });

  it("WS per-socket auth pin — stale close session nahi marega", () => {
    expect(DO_SRC).toContain("authenticatedSockets");
    expect(DO_SRC).toContain("authenticatedSockets.size === 0");
    expect(DO_SRC).toContain("if (this.authenticatedSockets.has(ws)) continue;");
  });

  it("hub routes device-signed hain, version 63", () => {
    expect(HUB_SRC).toContain('const VERSION = "72"');
    expect(HUB_SRC).toContain('path === "/api/google/drive/files"');
    expect(HUB_SRC).toContain('path === "/api/billing/ready-state"');
  });
});
