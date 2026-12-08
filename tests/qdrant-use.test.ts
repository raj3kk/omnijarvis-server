/**
 * Qdrant-use tests: the hub actually uses Qdrant for memory/search.
 *
 * mirrorMemoryToQdrant (best-effort, never fails a write) ·
 * qdrantDeleteByTenant (DPDP wipe) · searchMemoriesSemantic (Qdrant-first,
 * D1 fallback, honest `source`) · listMemoriesForBackfill (cursor paging) ·
 * Main recall semantic section · hub routes (/api/memory/store|search|
 * wipe|backfill) with Qdrant configured.
 *
 * Gemini embeddings are MOCKED (keyword -> fixed vector; no real key in CI),
 * Qdrant is a MOCKED fetch — no real cluster, no key. The live smoke
 * against the real cluster is a separate script (see DESIGN.md §10).
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { FakeD1 } from "./fake-d1";
import { genDeviceKey, type DeviceKey } from "./helpers";
import { handleRequest, type Env } from "../src/hub";
import { canonicalString } from "../src/crypto";
import { sortedJson } from "../src/docs";
import { encryptTenantKey, importMasterKey } from "../src/keyvault";
import { bytesToBase64 } from "../src/crypto";
import { loadRouterConfig } from "../src/router";
import { formatMainRecall, loadMainRecall } from "../src/main";
import {
  QDRANT_COLLECTION,
  listMemoriesForBackfill,
  mirrorMemoryToQdrant,
  qdrantDeleteByTenant,
  searchMemoriesSemantic,
} from "../src/memory";

const FIXED_NOW = Date.UTC(2026, 10, 22, 1, 0, 0);
const QENV = { QDRANT_URL: "https://qdrant-test.example.com", QDRANT_API_KEY: "test-key" };

type FetchFn = typeof fetch;

afterEach(() => {
  vi.unstubAllGlobals();
});

function jsonResp(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

function fakeEnv(db: FakeD1, overrides: Partial<Env> = {}): Env {
  return {
    JARVIS_HUB: {
      idFromName: (name: string) => ({ name }),
      get: () => ({
        fetch: async () => new Response(JSON.stringify({ ok: true }), { status: 200 }),
      }),
    } as unknown as DurableObjectNamespace,
    DB: db as unknown as D1Database,
    INTERNAL_SECRET: "test-internal",
    CRON_SECRET: "test-cron",
    KEY_ENC_SECRET: "test-key-enc",
    LLM_ADMIN_TOKEN: "test-admin",
    ...overrides,
  };
}

async function makeMasterKeyB64(): Promise<string> {
  const k = (await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, true, ["encrypt", "decrypt"])) as CryptoKey;
  const raw = new Uint8Array((await crypto.subtle.exportKey("raw", k)) as ArrayBuffer);
  return bytesToBase64(raw);
}

async function seedTenant(db: FakeD1, id: string, masterB64: string): Promise<void> {
  const master = await importMasterKey(masterB64);
  const enc = await encryptTenantKey(master, "TEST-GEMINI-KEY-1");
  await db
    .prepare(
      "INSERT INTO tenants (id, owner_email, plan_tier, billing_mode, gemini_key_enc, pii_consent, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(id, `${id}@example.com`, "pro", "byok", enc, 0, FIXED_NOW)
    .run();
}

async function seedMemory(
  db: FakeD1,
  tenantId: string,
  content: string,
  embedding: number[] | null,
  kind = "fact",
  createdAt = FIXED_NOW,
): Promise<number> {
  await db
    .prepare("INSERT INTO memories (tenant_id, content, embedding, kind, created_at) VALUES (?, ?, ?, ?, ?)")
    .bind(tenantId, content, embedding === null ? null : JSON.stringify(embedding), kind, createdAt)
    .run();
  const row = await db
    .prepare("SELECT id FROM memories WHERE tenant_id = ? AND content = ? ORDER BY id DESC LIMIT 1")
    .bind(tenantId, content)
    .first<{ id: number }>();
  if (!row) throw new Error("seed failed");
  return row.id;
}

/** Gemini embedContent mock: keyword -> fixed vector (deterministic cosine). */
function stubEmbed(): void {
  vi.stubGlobal(
    "fetch",
    async (url: unknown, init?: { body?: unknown }) => {
      const u = String(url);
      if (u.includes("generativelanguage.googleapis.com") && u.includes(":embedContent")) {
        const parsed = JSON.parse(String(init?.body ?? "{}")) as {
          content?: { parts?: Array<{ text?: string }> };
        };
        const text = parsed.content?.parts?.[0]?.text ?? "";
        let values: number[];
        if (/\bcat/i.test(text)) values = [1, 0];
        else if (/\bdog/i.test(text)) values = [0, 1];
        else values = [0.7071, 0.7071];
        return new Response(
          JSON.stringify({ embedding: { values }, usageMetadata: { promptTokenCount: 5 } }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({ error: "unexpected fetch " + u }), { status: 500 });
    },
  );
}

/** Global fetch stub that ALSO answers Qdrant calls (collection + points + search + delete). */
function stubEmbedAndQdrant(opts: {
  searchHits?: Array<{ id: number; score: number; content: string; kind: string }>;
  searchStatus?: number;
  upsertStatus?: number;
  deleteStatus?: number;
  calls?: Array<{ url: string; method?: string; body?: string }>;
}): void {
  const calls = opts.calls ?? [];
  vi.stubGlobal(
    "fetch",
    async (url: unknown, init?: { body?: unknown; method?: string }) => {
      const u = String(url);
      if (u.includes("generativelanguage.googleapis.com") && u.includes(":embedContent")) {
        const parsed = JSON.parse(String(init?.body ?? "{}")) as {
          content?: { parts?: Array<{ text?: string }> };
        };
        const text = parsed.content?.parts?.[0]?.text ?? "";
        let values: number[];
        if (/\bcat/i.test(text)) values = [1, 0];
        else if (/\bdog/i.test(text)) values = [0, 1];
        else values = [0.7071, 0.7071];
        return new Response(
          JSON.stringify({ embedding: { values }, usageMetadata: { promptTokenCount: 5 } }),
          { status: 200 },
        );
      }
      if (u.includes("qdrant-test.example.com")) {
        calls.push({ url: u, method: init?.method, body: init?.body ? String(init.body) : undefined });
        if (u.endsWith(`/collections/${QDRANT_COLLECTION}`) && !init?.method) {
          return jsonResp({ result: { name: QDRANT_COLLECTION, payload_schema: { tenant_id: { data_type: "keyword" } } } });
        }
        if (u.endsWith("/points/search")) {
          if ((opts.searchStatus ?? 200) !== 200) return new Response("err", { status: opts.searchStatus });
          return jsonResp({
            result: (opts.searchHits ?? []).map((h) => ({
              id: h.id,
              score: h.score,
              payload: { tenant_id: "t-1", memory_id: h.id, kind: h.kind, content: h.content, created_at: 5 },
            })),
          });
        }
        if (u.endsWith("/points/delete")) {
          if ((opts.deleteStatus ?? 200) !== 200) return new Response("err", { status: opts.deleteStatus });
          return jsonResp({ result: { operation_id: 1, status: "completed" }, status: "ok" });
        }
        if (u.endsWith("/points")) {
          if ((opts.upsertStatus ?? 200) !== 200) return new Response("err", { status: opts.upsertStatus });
          return jsonResp({ result: { operation_id: 1, status: "completed" }, status: "ok" });
        }
        return jsonResp({ result: true });
      }
      return new Response(JSON.stringify({ error: "unexpected fetch " + u }), { status: 500 });
    },
  );
}

async function postMemory(
  env: Env,
  path: string,
  body: Record<string, unknown>,
  headers: Record<string, string> = { "x-internal-secret": "test-internal" },
): Promise<Response> {
  return handleRequest(
    new Request(`https://hub${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...headers },
      body: JSON.stringify(body),
    }),
    env,
  );
}

describe("mirrorMemoryToQdrant", () => {
  it("not configured -> {mirrored:false}, no error, fetch never called", async () => {
    let called = 0;
    const fetchFn = (async () => {
      called++;
      return jsonResp({});
    }) as unknown as FetchFn;
    expect(await mirrorMemoryToQdrant({}, "t-1", 7, [1, 0], { content: "x" }, { fetchFn })).toEqual({
      mirrored: false,
    });
    expect(called).toBe(0);
  });

  it("configured + upsert ok -> mirrored:true, point carries tenant payload", async () => {
    const calls: Array<{ url: string; method?: string; body?: string }> = [];
    const fetchFn = (async (url: string, init?: RequestInit) => {
      calls.push({ url, method: init?.method, body: init?.body ? String(init.body) : undefined });
      if (url.endsWith(`/collections/${QDRANT_COLLECTION}`) && !init?.method) {
        return jsonResp({ result: { name: QDRANT_COLLECTION, payload_schema: { tenant_id: { data_type: "keyword" } } } });
      }
      return jsonResp({ result: { operation_id: 1, status: "completed" }, status: "ok" });
    }) as unknown as FetchFn;
    expect(
      await mirrorMemoryToQdrant(QENV, "t-1", 7, [0.1, 0.2], { content: "cats are cute", kind: "fact" }, { fetchFn }),
    ).toEqual({ mirrored: true });
    const points = JSON.parse(calls[calls.length - 1].body ?? "{}") as {
      points: Array<{ id: number; vector: number[]; payload: Record<string, unknown> }>;
    };
    expect(points.points[0].id).toBe(7);
    expect(points.points[0].vector).toEqual([0.1, 0.2]);
    expect(points.points[0].payload.tenant_id).toBe("t-1");
    expect(points.points[0].payload.content).toBe("cats are cute");
  });

  it("upsert 500 -> mirrored:false + qdrant_error (never throws)", async () => {
    const fetchFn = (async (url: string, init?: RequestInit) => {
      if (url.endsWith(`/collections/${QDRANT_COLLECTION}`) && !init?.method) {
        return jsonResp({ result: { name: QDRANT_COLLECTION, payload_schema: { tenant_id: { data_type: "keyword" } } } });
      }
      return new Response("err", { status: 500 });
    }) as unknown as FetchFn;
    expect(await mirrorMemoryToQdrant(QENV, "t-1", 7, [1, 0], {}, { fetchFn })).toEqual({
      mirrored: false,
      error: "qdrant_error",
    });
  });

  it("fetch throws -> mirrored:false + qdrant_error (never throws)", async () => {
    const fetchFn = (async () => {
      throw new Error("boom");
    }) as unknown as FetchFn;
    expect(await mirrorMemoryToQdrant(QENV, "t-1", 7, [1, 0], {}, { fetchFn })).toEqual({
      mirrored: false,
      error: "qdrant_error",
    });
  });
});

describe("qdrantDeleteByTenant", () => {
  it("not configured -> qdrant_not_configured", async () => {
    expect(await qdrantDeleteByTenant({}, "t-1")).toEqual({ ok: false, error: "qdrant_not_configured" });
  });

  it("posts tenant filter + wait:true, ok -> deleted:true", async () => {
    let body: Record<string, unknown> = {};
    let url = "";
    const fetchFn = (async (u: string, init?: RequestInit) => {
      url = u;
      body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      return jsonResp({ result: { operation_id: 1, status: "completed" }, status: "ok" });
    }) as unknown as FetchFn;
    expect(await qdrantDeleteByTenant(QENV, "t-1", { fetchFn })).toEqual({ ok: true, deleted: true });
    expect(url).toBe(`https://qdrant-test.example.com/collections/${QDRANT_COLLECTION}/points/delete`);
    expect(body).toEqual({
      filter: { must: [{ key: "tenant_id", match: { value: "t-1" } }] },
      wait: true,
    });
  });

  it("500 -> qdrant_error", async () => {
    const fetchFn = (async () => new Response("err", { status: 500 })) as unknown as FetchFn;
    expect(await qdrantDeleteByTenant(QENV, "t-1", { fetchFn })).toEqual({ ok: false, error: "qdrant_error" });
  });
});

describe("searchMemoriesSemantic", () => {
  it("Qdrant ok -> Qdrant hits + source qdrant (D1 rows ignored)", async () => {
    const db = new FakeD1();
    await seedMemory(db, "t-1", "dogs bark loudly", [0, 1]);
    const fetchFn = (async () =>
      jsonResp({
        result: [{ id: 99, score: 0.95, payload: { tenant_id: "t-1", memory_id: 99, kind: "fact", content: "cats rule", created_at: 5 } }],
      })) as unknown as FetchFn;
    const res = await searchMemoriesSemantic(db, "t-1", [1, 0], 5, { qdrantEnv: QENV, fetchFn });
    expect(res.source).toBe("qdrant");
    expect(res.hits).toEqual([{ id: 99, content: "cats rule", kind: "fact", score: 0.95, created_at: 5 }]);
  });

  it("Qdrant 500 -> D1 fallback hits + source d1", async () => {
    const db = new FakeD1();
    await seedMemory(db, "t-1", "cats are cute", [1, 0]);
    await seedMemory(db, "t-1", "dogs bark loudly", [0, 1]);
    const fetchFn = (async () => new Response("err", { status: 500 })) as unknown as FetchFn;
    const res = await searchMemoriesSemantic(db, "t-1", [1, 0], 5, { qdrantEnv: QENV, fetchFn });
    expect(res.source).toBe("d1");
    expect(res.hits[0].content).toBe("cats are cute");
    expect(res.hits[0].score).toBeCloseTo(1);
  });

  it("not configured -> D1 hits + source d1 (fetch never called)", async () => {
    const db = new FakeD1();
    await seedMemory(db, "t-1", "cats are cute", [1, 0]);
    let called = 0;
    const fetchFn = (async () => {
      called++;
      return jsonResp({});
    }) as unknown as FetchFn;
    const res = await searchMemoriesSemantic(db, "t-1", [1, 0], 5, { qdrantEnv: {}, fetchFn });
    expect(res.source).toBe("d1");
    expect(res.hits).toHaveLength(1);
    expect(called).toBe(0);
  });
});

describe("listMemoriesForBackfill", () => {
  it("returns embedded rows in id order; skips null/bad embeddings; cursor + limit work", async () => {
    const db = new FakeD1();
    const id1 = await seedMemory(db, "t-1", "one", [1, 0], "fact", FIXED_NOW);
    await seedMemory(db, "t-1", "no-embedding", null, "fact", FIXED_NOW + 1);
    const id3 = await seedMemory(db, "t-1", "three", [0, 1], "fact", FIXED_NOW + 2);
    await db
      .prepare("INSERT INTO memories (tenant_id, content, embedding, kind, created_at) VALUES (?, ?, ?, ?, ?)")
      .bind("t-1", "bad-json", "{not json", "fact", FIXED_NOW + 3)
      .run();
    const id5 = await seedMemory(db, "t-1", "five", [1, 1], "note", FIXED_NOW + 4);
    await seedMemory(db, "t-2", "other tenant", [1, 0], "fact", FIXED_NOW + 5);

    const all = await listMemoriesForBackfill(db, "t-1", 0, 50);
    expect(all.map((r) => r.id)).toEqual([id1, id3, id5]);
    expect(all[0]).toMatchObject({ content: "one", embedding: [1, 0], kind: "fact" });
    expect(all[2]).toMatchObject({ content: "five", kind: "note" });

    const page = await listMemoriesForBackfill(db, "t-1", id1, 1);
    expect(page.map((r) => r.id)).toEqual([id3]);
    const empty = await listMemoriesForBackfill(db, "t-1", id5, 50);
    expect(empty).toEqual([]);
  });
});

describe("Main recall semantic section", () => {
  it("no opts -> old behaviour: semantic [] and no semantic section", async () => {
    const db = new FakeD1();
    await db
      .prepare("INSERT INTO memories (tenant_id, content, embedding, kind, created_at) VALUES (?, ?, ?, ?, ?)")
      .bind("t-1", "admin memory 0", JSON.stringify([1, 0]), "admin_training", FIXED_NOW)
      .run();
    const recall = await loadMainRecall(db, "t-1");
    expect(recall.semantic).toEqual([]);
    expect(recall.semanticSource).toBeUndefined();
    expect(formatMainRecall(recall)).not.toContain("Relevant memories");
    expect(formatMainRecall(recall)).toContain("Admin training memories:");
  });

  it("ask + embedDeps + Qdrant hits -> semantic merged, deduped, section says via qdrant", async () => {
    const db = new FakeD1();
    const master = await makeMasterKeyB64();
    await seedTenant(db, "t-1", master);
    await seedMemory(db, "t-1", "admin memory cats", [1, 0], "admin_training", FIXED_NOW);
    await seedMemory(db, "t-1", "dogs bark loudly", [0, 1], "fact", FIXED_NOW + 1);
    stubEmbed();
    const qdrantFetch = (async () =>
      jsonResp({
        result: [
          { id: 1, score: 0.99, payload: { tenant_id: "t-1", memory_id: 1, kind: "admin_training", content: "admin memory cats", created_at: 1 } },
          { id: 2, score: 0.9, payload: { tenant_id: "t-1", memory_id: 2, kind: "fact", content: "dogs bark loudly", created_at: 2 } },
        ],
      })) as unknown as FetchFn;
    const recall = await loadMainRecall(db, "t-1", {
      ask: "tell me about cats",
      embedDeps: { db, masterKeyB64: master, config: loadRouterConfig({}) },
      qdrantEnv: QENV,
      fetchFn: qdrantFetch,
    });
    expect(recall.semanticSource).toBe("qdrant");
    // id 1 is already in admin_training -> deduped; id 2 survives.
    expect(recall.semantic).toEqual([{ content: "dogs bark loudly", kind: "fact" }]);
    expect(formatMainRecall(recall)).toContain("Relevant memories (semantic match, via qdrant):");
    expect(formatMainRecall(recall)).toContain("dogs bark loudly");
  });

  it("Qdrant 500 -> D1 fallback, source d1", async () => {
    const db = new FakeD1();
    const master = await makeMasterKeyB64();
    await seedTenant(db, "t-1", master);
    await seedMemory(db, "t-1", "cats are cute", [1, 0], "fact", FIXED_NOW);
    stubEmbed();
    const qdrantFetch = (async () => new Response("err", { status: 500 })) as unknown as FetchFn;
    const recall = await loadMainRecall(db, "t-1", {
      ask: "cats",
      embedDeps: { db, masterKeyB64: master, config: loadRouterConfig({}) },
      qdrantEnv: QENV,
      fetchFn: qdrantFetch,
    });
    expect(recall.semanticSource).toBe("d1");
    expect(recall.semantic).toEqual([{ content: "cats are cute", kind: "fact" }]);
  });
});

describe("hub routes with Qdrant configured", () => {
  it("search: Qdrant ok -> source qdrant + Qdrant hits", async () => {
    const db = new FakeD1();
    const master = await makeMasterKeyB64();
    await seedTenant(db, "t-1", master);
    stubEmbedAndQdrant({
      searchHits: [{ id: 7, score: 0.93, content: "cats from qdrant", kind: "fact" }],
    });
    const env = fakeEnv(db, { KEY_ENC_SECRET: master, ...QENV });
    const res = await postMemory(env, "/api/memory/search", { tenant_id: "t-1", query: "cats", top_k: 5 });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { ok: boolean; source: string; results: Array<{ content: string }> };
    expect(body.ok).toBe(true);
    expect(body.source).toBe("qdrant");
    expect(body.results).toEqual([
      { id: 7, content: "cats from qdrant", kind: "fact", score: 0.93, created_at: 5 },
    ]);
  });

  it("search: Qdrant 500 -> source d1 + D1 hits (chat never fails)", async () => {
    const db = new FakeD1();
    const master = await makeMasterKeyB64();
    await seedTenant(db, "t-1", master);
    stubEmbedAndQdrant({ searchStatus: 500 });
    const env = fakeEnv(db, { KEY_ENC_SECRET: master, ...QENV });
    await postMemory(env, "/api/memory/store", { tenant_id: "t-1", content: "cats are cute" });
    const res = await postMemory(env, "/api/memory/search", { tenant_id: "t-1", query: "cats", top_k: 5 });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { ok: boolean; source: string; results: Array<{ content: string; score: number }> };
    expect(body.source).toBe("d1");
    expect(body.results[0].content).toBe("cats are cute");
    expect(body.results[0].score).toBeCloseTo(1);
  });

  it("store: Qdrant upsert 500 -> still 200, D1 row stored (mirror never fails the write)", async () => {
    const db = new FakeD1();
    const master = await makeMasterKeyB64();
    await seedTenant(db, "t-1", master);
    stubEmbedAndQdrant({ upsertStatus: 500 });
    const env = fakeEnv(db, { KEY_ENC_SECRET: master, ...QENV });
    const res = await postMemory(env, "/api/memory/store", { tenant_id: "t-1", content: "cats are cute" });
    expect(res.status).toBe(200);
    expect(((await res.json()) as Record<string, unknown>).ok).toBe(true);
    const count = await db
      .prepare("SELECT COUNT(*) AS n FROM memories WHERE tenant_id = ?")
      .bind("t-1")
      .first<{ n: number }>();
    expect(count?.n).toBe(1);
    const traces = await db
      .prepare("SELECT kind FROM traces WHERE tenant_id = ? AND kind = ?")
      .bind("t-1", "memory_qdrant_mirror_failed")
      .all<{ kind: string }>();
    expect((traces.results ?? []).length).toBe(1);
  });

  it("store: Qdrant ok -> points PUT called with the D1 id + payload", async () => {
    const db = new FakeD1();
    const master = await makeMasterKeyB64();
    await seedTenant(db, "t-1", master);
    const calls: Array<{ url: string; method?: string; body?: string }> = [];
    stubEmbedAndQdrant({ calls });
    const env = fakeEnv(db, { KEY_ENC_SECRET: master, ...QENV });
    const res = await postMemory(env, "/api/memory/store", { tenant_id: "t-1", content: "cats are cute" });
    expect(res.status).toBe(200);
    const put = calls.find((c) => c.url.endsWith("/points") && c.method === "PUT");
    expect(put).toBeDefined();
    const points = JSON.parse(put?.body ?? "{}") as {
      points: Array<{ id: number; vector: number[]; payload: Record<string, unknown> }>;
    };
    expect(points.points[0].id).toBe(1);
    expect(points.points[0].vector).toEqual([1, 0]);
    expect(points.points[0].payload.tenant_id).toBe("t-1");
    expect(points.points[0].payload.content).toBe("cats are cute");
  });

  it("wipe: Qdrant configured -> qdrant_deleted true + delete called with tenant filter", async () => {
    const db = new FakeD1();
    const master = await makeMasterKeyB64();
    await seedTenant(db, "t-1", master);
    const calls: Array<{ url: string; method?: string; body?: string }> = [];
    stubEmbedAndQdrant({ calls });
    const env = fakeEnv(db, { KEY_ENC_SECRET: master, ...QENV });
    await postMemory(env, "/api/memory/store", { tenant_id: "t-1", content: "cats are cute" });
    const wipe = await postMemory(env, "/api/memory/wipe", { tenant_id: "t-1" });
    expect(wipe.status).toBe(200);
    const body = (await wipe.json()) as Record<string, unknown>;
    expect(body.deleted).toBe(1);
    expect(body.qdrant).toBe("configured");
    expect(body.qdrant_deleted).toBe(true);
    const del = calls.find((c) => c.url.endsWith("/points/delete"));
    expect(del).toBeDefined();
    expect(JSON.parse(del?.body ?? "{}")).toMatchObject({
      filter: { must: [{ key: "tenant_id", match: { value: "t-1" } }] },
    });
  });

  it("wipe: Qdrant not configured -> qdrant_deleted not_configured", async () => {
    const db = new FakeD1();
    const master = await makeMasterKeyB64();
    await seedTenant(db, "t-1", master);
    stubEmbed();
    const env = fakeEnv(db, { KEY_ENC_SECRET: master });
    await postMemory(env, "/api/memory/store", { tenant_id: "t-1", content: "cats are cute" });
    const wipe = await postMemory(env, "/api/memory/wipe", { tenant_id: "t-1" });
    const body = (await wipe.json()) as Record<string, unknown>;
    expect(body.deleted).toBe(1);
    expect(body.qdrant).toBe("not_configured");
    expect(body.qdrant_deleted).toBe("not_configured");
  });

  it("backfill: seeds -> upserted 2, second call upserted 0 (cursor 0); not configured -> 503", async () => {
    const db = new FakeD1();
    const master = await makeMasterKeyB64();
    await seedTenant(db, "t-1", master);
    await seedMemory(db, "t-1", "one", [1, 0]);
    await seedMemory(db, "t-1", "two", [0, 1]);
    await seedMemory(db, "t-1", "no-embedding", null);
    const calls: Array<{ url: string; method?: string; body?: string }> = [];
    stubEmbedAndQdrant({ calls });
    const env = fakeEnv(db, { KEY_ENC_SECRET: master, ...QENV });
    const first = await postMemory(env, "/api/memory/backfill", { tenant_id: "t-1" });
    expect(first.status).toBe(200);
    const firstBody = (await first.json()) as Record<string, unknown>;
    expect(firstBody).toMatchObject({ ok: true, upserted: 2, failed: 0, next_cursor: 0 });
    const puts = calls.filter((c) => c.url.endsWith("/points") && c.method === "PUT");
    expect(puts).toHaveLength(2);

    const envOff = fakeEnv(db, { KEY_ENC_SECRET: master });
    const off = await postMemory(envOff, "/api/memory/backfill", { tenant_id: "t-1" });
    expect(off.status).toBe(503);
    expect(((await off.json()) as Record<string, unknown>).error).toBe("qdrant_not_configured");
  });
});
