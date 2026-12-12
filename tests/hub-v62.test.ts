import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  containsPersonalData,
  recordSandboxRun,
  runSandboxTransform,
} from "../src/sandbox";
import type { D1Like } from "../src/db";

const SQL51 = readFileSync(
  new URL("../d1/migrations/0051_sandbox_runs.sql", import.meta.url), "utf8");

describe("hub v62 sandbox transform (vc154 C18)", () => {
  it("migration audit log me content column nahi", () => {
    expect(SQL51).toContain("sandbox_runs");
    expect(SQL51).toContain("input_chars");
    expect(SQL51).not.toContain("content_text");
    expect(SQL51).not.toContain("input_text");
  });

  it("approved ops chalte hain", () => {
    const r = runSandboxTransform("b\na", [{ op: "lines_sort" }], true);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.output).toBe("a\nb");
    const s = runSandboxTransform("10 20 30", [{ op: "sum_numbers" }], true);
    if (s.ok) expect(s.output).toBe("60");
  });

  it("bina approve kabhi nahi", () => {
    expect(runSandboxTransform("x", [{ op: "upper" }], false))
      .toEqual({ ok: false, error: "blocked_no_approval" });
    expect(runSandboxTransform("x", [{ op: "upper" }], undefined).ok).toBe(false);
  });

  it("personal data reject — phone email aadhaar pan otp", () => {
    for (const bad of [
      "call 9876543210", "a@b.com", "1234 5678 9012",
      "ABCDE1234F", "OTP 482913",
    ]) {
      expect(containsPersonalData(bad)).toBe(true);
      expect(runSandboxTransform(bad, [{ op: "upper" }], true))
        .toEqual({ ok: false, error: "blocked_personal_data" });
    }
    expect(containsPersonalData("order shipped hai")).toBe(false);
  });

  it("escape koshish fail-safe reject", () => {
    for (const op of [
      { op: "eval", arg1: "1+1" },
      { op: "replace", arg1: "a", arg2: "fetch('https://x')" },
      { op: "template", arg1: "{input} process.env" },
      { op: "__proto__" },
      { op: "constructor" },
    ]) {
      expect(runSandboxTransform("aaa", [op], true))
        .toEqual({ ok: false, error: "blocked_bad_op" });
    }
  });

  it("size cap aur timeout fail-safe", () => {
    expect(runSandboxTransform("x".repeat(20_001), [{ op: "upper" }], true))
      .toEqual({ ok: false, error: "blocked_too_big" });
    expect(runSandboxTransform("x", Array(21).fill({ op: "upper" }), true))
      .toEqual({ ok: false, error: "blocked_too_big" });
    let t = 0;
    const slow = runSandboxTransform(
      "x", [{ op: "upper" }, { op: "lower" }], true,
      () => (t += 3000));
    expect(slow).toEqual({ ok: false, error: "sandbox_timeout" });
  });

  it("audit record sizes hi rakhta hai", async () => {
    const rows: unknown[][] = [];
    const db = {
      prepare(sql: string) {
        let args: unknown[] = [];
        const stmt = {
          bind(...a: unknown[]) { args = a; return stmt; },
          async run() { rows.push(args); return { success: true, meta: { changes: 1 } }; },
          async first() { return null; },
          async all() { return { results: [] }; },
        };
        void sql;
        return stmt;
      },
    } as unknown as D1Like;
    await recordSandboxRun(db, "t1", 10, 5, 2, true, 123);
    expect(rows.length).toBe(1);
    expect(rows[0]).toContain("t1");
    expect(rows[0]).not.toContain("secret-content");
  });
});
