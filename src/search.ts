/**
 * Hub v56 (vc141 point 8) — provider-agnostic live search.
 *
 * Order: Exa (primary) -> Tavily (secondary/India) -> keyless
 * fallback (DuckDuckGo Instant Answer API + Wikipedia API,
 * both keyless and LIMITED: instant answers / encyclopedic
 * only, labelled coverage="limited", never presented as full
 * web search) -> honest-unavailable. DDG HTML scraping stays
 * REJECTED (202 blocks); Instant Answer API only. SearXNG is
 * the real open-source option but AGPL + a Python host is
 * needed (cannot run on Workers/phone sensibly) — future
 * option only if a free host appears.
 *
 * Keys: EXA_API_KEY / TAVILY_API_KEY Worker secrets. Absent
 * keys never produce fake results — the keyless layer answers
 * what it can and everything else is search_unavailable.
 * Raw Hinglish is never searched: the app intent layer sends
 * an English query; this module rejects Hinglish-shaped
 * queries too (defence in depth). country=IN where supported.
 * D1 cache (topic TTL) + per-tenant daily caps apply to ALL
 * layers (migration 0045: search_cache, search_usage).
 */

export interface SearchEnv {
  DB: D1Database;
  EXA_API_KEY?: string;
  TAVILY_API_KEY?: string;
}

export interface SearchHit {
  title: string;
  url: string;
  snippet: string;
}

export interface SearchOutcome {
  ok: boolean;
  provider?: string;
  coverage?: "full" | "limited";
  results?: SearchHit[];
  cached?: boolean;
  error?: string;
  cap?: number;
  used?: number;
}

export const SEARCH_PROVIDER_ORDER = [
  "exa",
  "tavily",
  "keyless",
  "unavailable",
] as const;

export const SEARCH_DAILY_CAP = 50;

const TOPIC_TTL_MS: Record<string, number> = {
  news: 15 * 60_000,
  price: 30 * 60_000,
  weather: 30 * 60_000,
  score: 5 * 60_000,
  general: 6 * 3_600_000,
  evergreen: 7 * 24 * 3_600_000,
};

export function topicTtlMs(topic: string): number {
  return TOPIC_TTL_MS[topic] ?? TOPIC_TTL_MS.general;
}

const HINGLISH_MARKERS = [
  "kya hai", "batao", "kitna", "kaise", "kahan", "chahiye",
  "kar do", "aaj ka", "mujhe", "mera ",
];

export function looksRawHinglish(query: string): boolean {
  const q = query.toLowerCase();
  return HINGLISH_MARKERS.some((m) => q.includes(m));
}

export function normalizeQuery(query: string): string {
  return query.trim().replace(/\s+/g, " ").toLowerCase();
}

async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(text),
  );
  return [...new Uint8Array(digest)]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

type FetchFn = typeof fetch;

async function exaSearch(
  key: string,
  query: string,
  fetchFn: FetchFn,
): Promise<SearchHit[] | null> {
  try {
    const resp = await fetchFn("https://api.exa.ai/search", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-api-key": key,
      },
      body: JSON.stringify({
        query,
        numResults: 5,
        type: "auto",
        contents: { text: { maxCharacters: 500 } },
      }),
    });
    if (!resp.ok) return null;
    const data = (await resp.json()) as {
      results?: Array<{ title?: string; url?: string; text?: string }>;
    };
    const hits = (data.results ?? [])
      .filter((r) => r.url)
      .map((r) => ({
        title: (r.title ?? r.url ?? "").slice(0, 200),
        url: (r.url ?? "").slice(0, 500),
        snippet: (r.text ?? "").replace(/\s+/g, " ").slice(0, 500),
      }));
    return hits.length ? hits : null;
  } catch {
    return null;
  }
}

async function tavilySearch(
  key: string,
  query: string,
  fetchFn: FetchFn,
): Promise<SearchHit[] | null> {
  try {
    const resp = await fetchFn("https://api.tavily.com/search", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        api_key: key,
        query,
        max_results: 5,
        country: "india",
        search_depth: "basic",
      }),
    });
    if (!resp.ok) return null;
    const data = (await resp.json()) as {
      results?: Array<{ title?: string; url?: string; content?: string }>;
    };
    const hits = (data.results ?? [])
      .filter((r) => r.url)
      .map((r) => ({
        title: (r.title ?? r.url ?? "").slice(0, 200),
        url: (r.url ?? "").slice(0, 500),
        snippet: (r.content ?? "").replace(/\s+/g, " ").slice(0, 500),
      }));
    return hits.length ? hits : null;
  } catch {
    return null;
  }
}

/** Keyless layer: DDG Instant Answer + Wikipedia. Limited. */
export async function keylessSearch(
  query: string,
  fetchFn: FetchFn,
): Promise<SearchHit[]> {
  const hits: SearchHit[] = [];
  try {
    const ddgUrl =
      "https://api.duckduckgo.com/?format=json&no_html=1&skip_disambig=1&q=" +
      encodeURIComponent(query);
    const resp = await fetchFn(ddgUrl, {
      headers: { "User-Agent": "OmniJarvisHub/56" },
    });
    if (resp.ok) {
      const data = (await resp.json()) as {
        AbstractText?: string;
        AbstractURL?: string;
        Heading?: string;
        RelatedTopics?: Array<{ Text?: string; FirstURL?: string }>;
      };
      if (data.AbstractText && data.AbstractURL) {
        hits.push({
          title: (data.Heading ?? "Instant answer").slice(0, 200),
          url: data.AbstractURL.slice(0, 500),
          snippet: data.AbstractText.slice(0, 500),
        });
      }
      for (const topic of data.RelatedTopics ?? []) {
        if (hits.length >= 5) break;
        if (topic.Text && topic.FirstURL) {
          hits.push({
            title: topic.Text.split(" - ")[0].slice(0, 200),
            url: topic.FirstURL.slice(0, 500),
            snippet: topic.Text.slice(0, 500),
          });
        }
      }
    }
  } catch {
    // keyless layer is best-effort; Wikipedia still tries
  }
  if (hits.length < 3) {
    try {
      const wikiUrl =
        "https://en.wikipedia.org/w/api.php?action=query&list=search" +
        "&format=json&srlimit=3&srsearch=" +
        encodeURIComponent(query);
      const resp = await fetchFn(wikiUrl, {
        headers: { "User-Agent": "OmniJarvisHub/56" },
      });
      if (resp.ok) {
        const data = (await resp.json()) as {
          query?: {
            search?: Array<{ title?: string; snippet?: string }>;
          };
        };
        for (const row of data.query?.search ?? []) {
          if (!row.title) continue;
          hits.push({
            title: row.title.slice(0, 200),
            url:
              "https://en.wikipedia.org/wiki/" +
              encodeURIComponent(row.title.replace(/ /g, "_")),
            snippet: (row.snippet ?? "")
              .replace(/<[^>]+>/g, "")
              .slice(0, 500),
          });
        }
      }
    } catch {
      // honest empty below
    }
  }
  return hits.slice(0, 5);
}

export async function runSearch(
  env: SearchEnv,
  opts: {
    tenantId: string;
    query: string;
    topic?: string;
    nowMs?: number;
    fetchFn?: FetchFn;
  },
): Promise<SearchOutcome> {
  const fetchFn = opts.fetchFn ?? fetch;
  const now = opts.nowMs ?? Date.now();
  const topic = (opts.topic ?? "general").slice(0, 40);
  const query = opts.query.trim().replace(/\s+/g, " ");
  if (query.length < 3 || query.length > 200) {
    return { ok: false, error: "bad_query" };
  }
  if (looksRawHinglish(query)) {
    return { ok: false, error: "query_not_english" };
  }

  // Per-tenant daily cap (all layers, cache hits included in
  // the count check but a cache hit does not consume quota).
  const day = new Date(now).toISOString().slice(0, 10);
  const usage = await env.DB.prepare(
    "SELECT count FROM search_usage WHERE tenant_id = ? AND day = ?",
  )
    .bind(opts.tenantId, day)
    .first<{ count: number }>();
  const used = usage?.count ?? 0;

  const cacheKey = await sha256Hex(normalizeQuery(query) + "|" + topic);
  const cached = await env.DB.prepare(
    "SELECT provider, coverage, results_json, expires_at FROM search_cache WHERE cache_key = ?",
  )
    .bind(cacheKey)
    .first<{
      provider: string;
      coverage: string;
      results_json: string;
      expires_at: number;
    }>();
  if (cached && cached.expires_at > now) {
    return {
      ok: true,
      provider: cached.provider,
      coverage: cached.coverage === "limited" ? "limited" : "full",
      results: JSON.parse(cached.results_json) as SearchHit[],
      cached: true,
      cap: SEARCH_DAILY_CAP,
      used,
    };
  }

  if (used >= SEARCH_DAILY_CAP) {
    return {
      ok: false,
      error: "search_cap_reached",
      cap: SEARCH_DAILY_CAP,
      used,
    };
  }

  let provider = "";
  let coverage: "full" | "limited" = "full";
  let hits: SearchHit[] | null = null;

  if (env.EXA_API_KEY) {
    hits = await exaSearch(env.EXA_API_KEY, query, fetchFn);
    if (hits) provider = "exa";
  }
  if (!hits && env.TAVILY_API_KEY) {
    hits = await tavilySearch(env.TAVILY_API_KEY, query, fetchFn);
    if (hits) provider = "tavily";
  }
  if (!hits) {
    const keyless = await keylessSearch(query, fetchFn);
    if (keyless.length) {
      hits = keyless;
      provider = "keyless";
      coverage = "limited";
    }
  }
  if (!hits) {
    return {
      ok: false,
      error: env.EXA_API_KEY || env.TAVILY_API_KEY
        ? "no_results"
        : "search_unavailable",
      cap: SEARCH_DAILY_CAP,
      used,
    };
  }

  await env.DB.prepare(
    "INSERT INTO search_usage (tenant_id, day, count) VALUES (?, ?, 1) " +
      "ON CONFLICT(tenant_id, day) DO UPDATE SET count = count + excluded.count",
  )
    .bind(opts.tenantId, day)
    .run();
  await env.DB.prepare(
    "INSERT INTO search_cache (cache_key, query, topic, provider, coverage, results_json, created_at, expires_at) " +
      "VALUES (?, ?, ?, ?, ?, ?, ?, ?) " +
      "ON CONFLICT(cache_key) DO UPDATE SET provider = excluded.provider, " +
      "coverage = excluded.coverage, results_json = excluded.results_json, " +
      "created_at = excluded.created_at, expires_at = excluded.expires_at",
  )
    .bind(
      cacheKey,
      normalizeQuery(query),
      topic,
      provider,
      coverage,
      JSON.stringify(hits),
      now,
      now + topicTtlMs(topic),
    )
    .run();

  return {
    ok: true,
    provider,
    coverage,
    results: hits,
    cached: false,
    cap: SEARCH_DAILY_CAP,
    used: used + 1,
  };
}
