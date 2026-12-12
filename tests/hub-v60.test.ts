import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  ackWebhookEvents,
  fireWebhook,
  listPendingWebhookEvents,
  registerWebhook,
  sha256Hex,
  validateWebhookCommand,
} from "../src/webhook";
import type { D1Like } from "../src/db";

const SQL49 = readFileSync(new URL("../d1/migrations/0049_webhook_triggers.sql", import.meta.url), "utf8");

// Minimal in-memory D1 fake for webhook tables.
function fakeDb() {
  const triggers = new Map<string, Record<string, unknown>>();
  const events: Record<string, unknown>[] = [];
  const db = {
    prepare(sql: string) {
      let args: unknown[] = [];
      const stmt = {
        bind(...a: unknown[]) { args = a; return stmt; },
        async first<T>() {
          if (sql.includes("FROM webhook_triggers")) {
            const row = triggers.get(String(args[0]));
            return (row ?? null) as T;
          }
          return null as T;
        },
        async all<T>() {
          const rows = events.filter((e) => e.tenant_id === args[0] && e.acked_at === null);
          return { results: rows as T[] };
        },
        async run() {
          if (sql.includes("INSERT INTO webhook_triggers")) {
            triggers.set(String(args[0]), {
              id: args[0], tenant_id: args[1], secret_hash: args[2],
              automation_name: args[3], enabled: args[4], created_at: args[5],
            });
            return { success: true, meta: { changes: 1 } };
          }
          if (sql.includes("INSERT INTO webhook_events")) {
            events.push({
              id: args[0], webhook_id: args[1], tenant_id: args[2],
              command: args[3], source: args[4], created_at: args[5], acked_at: null,
            });
            return { success: true, meta: { changes: 1 } };
          }
          if (sql.includes("UPDATE webhook_events")) {
            const row = events.find((e) => e.id === args[1] && e.tenant_id === args[2] && e.acked_at === null);
            if (row) { row.acked_at = args[0]; return { success: true, meta: { changes: 1 } }; }
            return { success: true, meta: { changes: 0 } };
          }
          return { success: true, meta: { changes: 0 } };
        },
      };
      return stmt;
    },
  } as unknown as D1Like;
  return { db, triggers, events };
}

describe("hub v60 webhook triggers (vc150 B5)", () => {
  it("migration stores secret hash only", () => {
    expect(SQL49).toContain("webhook_triggers");
    expect(SQL49).toContain("secret_hash");
    expect(SQL49).toContain("webhook_events");
  });

  it("register validates id and hash, cross-tenant id rejected", async () => {
    const { db } = fakeDb();
    const hash = await sha256Hex("jwh_testsecret");
    expect((await registerWebhook(db, "t1", { id: "bad id!", secret_hash: hash, automation_name: "x", enabled: true })).ok).toBe(false);
    expect((await registerWebhook(db, "t1", { id: "wh_abc123", secret_hash: "plaintext", automation_name: "x", enabled: true })).ok).toBe(false);
    expect((await registerWebhook(db, "t1", { id: "wh_abc123", secret_hash: hash, automation_name: "Form", enabled: true })).ok).toBe(true);
    expect((await registerWebhook(db, "t2", { id: "wh_abc123", secret_hash: hash, automation_name: "Chori", enabled: true })).ok).toBe(false);
  });

  it("fire needs correct secret, queues event, poll+ack drains", async () => {
    const { db } = fakeDb();
    const hash = await sha256Hex("jwh_testsecret");
    await registerWebhook(db, "t1", { id: "wh_abc123", secret_hash: hash, automation_name: "Form", enabled: true });
    expect((await fireWebhook(db, "wh_abc123", "galat", "brief banao", "form")).ok).toBe(false);
    expect((await fireWebhook(db, "wh_unknown", "jwh_testsecret", "brief banao", "form")).ok).toBe(false);
    const fired = await fireWebhook(db, "wh_abc123", "jwh_testsecret", "brief banao", "form", 1700000000000);
    expect(fired.ok).toBe(true);
    const pending = await listPendingWebhookEvents(db, "t1");
    expect(pending.length).toBe(1);
    expect(pending[0].command).toBe("brief banao");
    expect(await listPendingWebhookEvents(db, "t2")).toEqual([]);
    expect(await ackWebhookEvents(db, "t2", [fired.event_id!])).toBe(0);
    expect(await ackWebhookEvents(db, "t1", [fired.event_id!])).toBe(1);
    expect(await listPendingWebhookEvents(db, "t1")).toEqual([]);
  });

  it("disabled webhook and OTP command rejected", async () => {
    const { db } = fakeDb();
    const hash = await sha256Hex("jwh_testsecret");
    await registerWebhook(db, "t1", { id: "wh_off123", secret_hash: hash, automation_name: "x", enabled: false });
    expect((await fireWebhook(db, "wh_off123", "jwh_testsecret", "brief banao", "form")).ok).toBe(false);
    expect(validateWebhookCommand("OTP 123456 bhar do")).toBeNull();
    expect(validateWebhookCommand("x".repeat(501))).toBeNull();
    expect(validateWebhookCommand("  brief banao  ")).toBe("brief banao");
  });
});
