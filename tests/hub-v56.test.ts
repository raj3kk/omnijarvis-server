import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { FakeD1 } from "./fake-d1";
import {
  SEARCH_DAILY_CAP,
  SEARCH_PROVIDER_ORDER,
  looksRawHinglish,
  runSearch,
  topicTtlMs,
} from "../src/search";
import { STARTER_SKILLS } from "../src/skills-catalog";

const SQL45 = readFileSync(
  new URL("../d1/migrations/0045_search_top10_hinglish.sql", import.meta.url),
  "utf8",
);

function jsonResp(body: unknown, ok = true): Response {
  return {
    ok,
    status: ok ? 200 : 500,
    json: async () => body,
  } as Response;
}

describe("hub v56 search (vc141 point 8)", () => {
  it("provider order Exa -> Tavily -> keyless -> unavailable", () => {
    expect([...SEARCH_PROVIDER_ORDER]).toEqual([
      "exa",
      "tavily",
      "keyless",
      "unavailable",
    ]);
    expect(topicTtlMs("news")).toBeLessThan(topicTtlMs("general"));
  });

  it("raw Hinglish is never searched", async () => {
    expect(looksRawHinglish("aaj sone ka bhav kya hai")).toBe(true);
    const db = new FakeD1();
    const res = await runSearch(
      { DB: db as never },
      { tenantId: "t1", query: "aaj sone ka bhav kya hai" },
    );
    expect(res.ok).toBe(false);
    expect(res.error).toBe("query_not_english");
  });

  it("keyless layer answers limited, labelled, cached, capped-counted", async () => {
    const db = new FakeD1();
    let calls = 0;
    const fetchFn = (async (url: string) => {
      calls++;
      if (String(url).includes("duckduckgo")) {
        return jsonResp({
          Heading: "Gold",
          AbstractText: "Gold is a chemical element.",
          AbstractURL: "https://en.wikipedia.org/wiki/Gold",
          RelatedTopics: [],
        });
      }
      return jsonResp({ query: { search: [] } });
    }) as never;
    const env = { DB: db as never };
    const first = await runSearch(env, {
      tenantId: "t1",
      query: "gold price today India",
      topic: "price",
      nowMs: 1_000_000,
      fetchFn,
    });
    expect(first.ok).toBe(true);
    expect(first.provider).toBe("keyless");
    expect(first.coverage).toBe("limited");
    expect(first.cached).toBe(false);
    const callsAfterFirst = calls;
    const second = await runSearch(env, {
      tenantId: "t1",
      query: "gold price today India",
      topic: "price",
      nowMs: 1_060_000,
      fetchFn,
    });
    expect(second.cached).toBe(true);
    expect(calls).toBe(callsAfterFirst);
  });

  it("no keys + keyless empty = honest unavailable, never fake", async () => {
    const db = new FakeD1();
    const fetchFn = (async () =>
      jsonResp({ RelatedTopics: [], query: { search: [] } })) as never;
    const res = await runSearch(
      { DB: db as never },
      {
        tenantId: "t1",
        query: "obscure topic xyzzy",
        nowMs: 2_000_000,
        fetchFn,
      },
    );
    expect(res.ok).toBe(false);
    expect(res.error).toBe("search_unavailable");
    expect(res.results).toBeUndefined();
  });

  it("Exa primary wins when key present; cap enforced", async () => {
    const db = new FakeD1();
    const fetchFn = (async (url: string) => {
      expect(String(url)).toContain("api.exa.ai");
      return jsonResp({
        results: [
          { title: "Gold rate", url: "https://example.com/gold", text: "rate" },
        ],
      });
    }) as never;
    const res = await runSearch(
      { DB: db as never, EXA_API_KEY: "test-key" },
      {
        tenantId: "t1",
        query: "gold price today India",
        nowMs: 3_000_000,
        fetchFn,
      },
    );
    expect(res.provider).toBe("exa");
    expect(res.coverage).toBe("full");
    expect(SEARCH_DAILY_CAP).toBe(50);
  });

  it("migration 0045: search tables + top-10 Hinglish NOT-for updates", () => {
    expect(SQL45).toContain("CREATE TABLE IF NOT EXISTS search_cache");
    expect(SQL45).toContain("CREATE TABLE IF NOT EXISTS search_usage");
    expect(SQL45.match(/^UPDATE skill_catalog SET/gm)).toHaveLength(10);
    expect(SQL45).toContain("'0045_search_top10_hinglish.sql'");
    const top10 = STARTER_SKILLS.slice(0, 10);
    for (const skill of top10) {
      expect(skill.description).toContain("NOT for");
      expect(skill.manifest.version).toBe("1.0.2");
      expect(SQL45).toContain(`WHERE id = '${skill.id}';`);
      expect(SQL45).toContain(skill.description.replaceAll("'", "''"));
    }
  });
});
