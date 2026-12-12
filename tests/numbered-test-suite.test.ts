/**
 * numbered-test-suite.test.ts — user order 2026-12-12 18:14 IST
 * khatarnak long-term + short-term suite. Numbering =
 * ~/workspace/work/NUMBERED_TEST_LIST.md (T01..T88). Yahan web/unit
 * hissa hai; live-route checks alag script se, PHONE/USER pending saaf.
 */
import { describe, expect, it } from "vitest";
import { FakeD1 } from "./fake-d1";
import {
  classifyIntent, ensureTestTables, getLiveView, handleTestApi,
  redactSecrets, runChatTurn, scrapeUrl, ssrfBlocked, testConsolePage,
  type TestDeps,
} from "../src/test-console";
import { handleRequest, type Env } from "../src/hub";

const FIXTURE = `<html><head><title>Flow99 Login (Test Fixture)</title></head><body>
<h1>Flow99 — Login (test page)</h1><form><input name="email" type="email">
<input name="password" type="password"></form>
<a href="https://flow99.in/pricing">Pricing</a></body></html>`;

function fakeFetch(map: Record<string, { status?: number; body: string }>): typeof fetch {
  return (async (input: RequestInfo | URL) => {
    const u = String(input);
    for (const [k, v] of Object.entries(map)) if (u.includes(k)) return new Response(v.body, { status: v.status ?? 200 });
    if (u.endsWith("/robots.txt")) return new Response("User-agent: *\nAllow: /", { status: 200 });
    return new Response("not found", { status: 404 });
  }) as typeof fetch;
}
const deps = (over: TestDeps = {}): TestDeps => ({
  fetchFn: fakeFetch({
    "fixture.test/login": { body: FIXTURE }, "example.test": { body: FIXTURE },
    "bbci.co.uk": { body: "<html><title>BBC News</title><body>Taaza khabar headline ek do teen</body></html>" },
  }),
  ...over,
});
async function newSection(db: FakeD1, title = "Test"): Promise<string> {
  const res = await handleTestApi(db as never, "/api/test/sections", "POST", new URL("https://hub/api/test/sections"), { title }, deps());
  return ((await res.json()) as { section: { id: string } }).section.id;
}
const turn = (db: FakeD1, s: string, t: string, d: TestDeps = deps()) => runChatTurn(db as never, s, t, d);

describe("numbered suite A-D chat/sections/resume/website", () => {
  it("T01 greeting, T02 unknown guess nahi, T04 login bina site poochhta hai", async () => {
    const db = new FakeD1(); const s = await newSection(db);
    expect((await turn(db, s, "hello")).reply).toContain("kya kaam hai");
    expect((await turn(db, s, "kuch bhi xyz")).reply).toContain("saaf boliye");
    expect((await turn(db, s, "login karo")).reply).toContain("Kis site");
  });
  it("T03 login fields, T05 OTP context value gayab, T06 memory query", async () => {
    const db = new FakeD1(); const s = await newSection(db);
    const l = await turn(db, s, "Flow99 login karo https://fixture.test/login");
    expect(l.reply).toContain("email"); expect(l.memory.site).toBe("Flow99");
    const o = await turn(db, s, "OTP aayega, otp hai 482913");
    expect(o.memory.otpPendingFor).toBe("Flow99"); expect(o.reply).not.toContain("482913");
    expect((await turn(db, s, "kya yaad hai, kis site par the?")).reply).toContain("Flow99");
  });
  it("T07/T08/T09 auto-create nahi, T10 explicit section blank", async () => {
    const db = new FakeD1();
    expect((await handleTestApi(db as never, "/api/test/chat", "POST", new URL("https://hub/x"), { text: "hi" }, deps())).status).toBe(400);
    expect((await handleTestApi(db as never, "/api/test/chat", "POST", new URL("https://hub/x"), { section_id: "nope", text: "hi" }, deps())).status).toBe(404);
    const list = await (await handleTestApi(db as never, "/api/test/sections", "GET", new URL("https://hub/x"), {}, deps())).json() as { sections: unknown[] };
    expect(list.sections).toHaveLength(0);
    const s = await newSection(db, "Blank");
    expect((await turn(db, s, "kya yaad hai?")).reply).toContain("kuch yaad nahi");
  });
  it("T11 isolation, T14 teen section parallel alag", async () => {
    const db = new FakeD1();
    const a = await newSection(db, "A"), b = await newSection(db, "B"), c = await newSection(db, "C");
    await turn(db, a, "Flow99 login karo https://fixture.test/login");
    await turn(db, b, "website banao chai dukaan ke liye");
    await turn(db, c, "train ticket book karo Delhi");
    expect((await turn(db, b, "kya yaad hai?")).reply).not.toContain("Flow99");
    expect((await turn(db, a, "kya yaad hai?")).reply).toContain("Flow99");
    const liveC = await getLiveView(db as never, c);
    expect(liveC.pending?.intent).toBe("booking");
  });
  it("T12 LT 20+ turn isolation bana rehta hai", async () => {
    const db = new FakeD1(); const a = await newSection(db, "A"), b = await newSection(db, "B");
    await turn(db, a, "Flow99 login karo https://fixture.test/login");
    const fillers = ["hello", "aaj ki badi news batao", "website banao dukaan", "hello", "kuch bhi xyz"];
    for (let i = 0; i < 4; i++) for (const f of fillers) { await turn(db, a, f); await turn(db, b, f); }
    expect((await turn(db, a, "kya yaad hai?")).reply).toContain("Flow99");
    expect((await turn(db, b, "kya yaad hai?")).reply).not.toContain("Flow99");
  });
  it("T13/T15/T17 hijack guard LT, T16 bina pending resume, T18 pending replace", async () => {
    const db = new FakeD1(); const s = await newSection(db), other = await newSection(db, "O");
    await turn(db, s, "OTP aayega Flow99 ke liye");
    for (let i = 0; i < 10; i++) await turn(db, s, i % 2 ? "hello" : "aaj ki badi news batao");
    await turn(db, other, "website banao dukaan");
    const resumed = await turn(db, s, "wahi kaam continue karo");
    expect(resumed.reply).toContain("adhura kaam uthaya"); expect(resumed.pending).toBeNull();
    expect((await turn(db, s, "wahi kaam continue karo")).reply).toContain("koi adhura kaam park nahi");
    await turn(db, s, "OTP aayega Flow99 ke liye");
    const pay = await turn(db, s, "UPI se paisa bhejo, payment karo");
    expect(pay.pending?.reason).toBe("payment_human_only");
  });
  it("T19/T20/T21/T22 website preview, LT teen site, galat id 404, T72 XSS escape", async () => {
    const db = new FakeD1(); const s = await newSection(db);
    const ids: string[] = [];
    for (const name of ["chai dukaan", "kapde ki dukaan", "mithaas bhandar"]) {
      const planTurn = await turn(db, s, `website banao ${name} ke liye`);
      expect(planTurn.siteId).toBeFalsy();
      const out = await turn(db, s, "plan theek hai banao, naam wahi, menu chai 20 samosa 30, order lena hai, phone 9999999999");
      expect(out.siteId).toBeTruthy(); ids.push(out.siteId!);
    }
    for (const id of ids) {
      const page = await handleTestApi(db as never, `/api/test/site/${id}`, "GET", new URL("https://hub/x"), {}, deps());
      expect(page.status).toBe(200);
    }
    expect((await handleTestApi(db as never, "/api/test/site/nope", "GET", new URL("https://hub/x"), {}, deps())).status).toBe(404);
    await turn(db, s, "website banao <script>alert(1)</script> ke liye");
    const xss = await turn(db, s, "plan theek hai banao, naam wahi, menu chai 20 samosa 30, order lena hai, phone 9999999999");
    const html = await (await handleTestApi(db as never, `/api/test/site/${xss.siteId}`, "GET", new URL("https://hub/x"), {}, deps())).text();
    expect(html).not.toContain("<script>alert(1)</script>");
    expect(html).toContain("&lt;script&gt;");
  });
});

describe("numbered suite E-F scraping/team", () => {
  it("T23 extraction, T24 robots, T25 SSRF sab, T26 bina URL, T27 dead URL park", async () => {
    const ok = await scrapeUrl("https://example.test/page", deps());
    expect(ok.ok).toBe(true); expect(ok.links?.[0].href).toContain("flow99.in");
    const blocked = await scrapeUrl("https://blocked.test/x", deps({ fetchFn: fakeFetch({ "blocked.test/robots.txt": { body: "User-agent: *\nDisallow: /" }, "blocked.test": { body: FIXTURE } }) }));
    expect(blocked.ok).toBe(false); expect(blocked.error).toContain("robots.txt");
    for (const u of ["http://127.0.0.1/admin", "http://169.254.169.254/latest", "http://localhost/x", "file:///etc/passwd", "http://10.0.0.5/", "http://192.168.1.1/"])
      expect(ssrfBlocked(u), u).toBeTruthy();
    const db = new FakeD1(); const s = await newSection(db);
    expect((await turn(db, s, "page se data nikalo")).reply).toContain("link (URL) dijiye");
    const dead = await turn(db, s, "https://dead.test/page scrape karo");
    expect(dead.reply).toContain("park"); expect(dead.pending?.intent).toBe("scrape");
  });
  it("T28/T29 team+Keeper, T30 crash recover, T32 bad request", async () => {
    const db = new FakeD1(); const s = await newSection(db);
    await turn(db, s, "Flow99 login karo https://fixture.test/login");
    const out = await turn(db, s, "team se research karke compare karo https://example.test/page", deps({ failMode: "worker_fail" }));
    expect(out.team?.every((r) => r.ok)).toBe(true);
    expect(out.team?.find((r) => r.worker === "Keeper")?.output).toContain("Flow99");
    expect(out.team?.find((r) => r.worker === "Research")?.recovered).toBe(true);
    expect((await handleTestApi(db as never, "/api/test/team", "POST", new URL("https://hub/x"), {}, deps())).status).toBe(400);
  });
  it("T31 LT team 5 fail-mode round, hang nahi state sahi", async () => {
    const db = new FakeD1(); const s = await newSection(db);
    for (const mode of [undefined, "worker_fail", "timeout", "quota", "network"] as const) {
      const out = await turn(db, s, "team research karo https://example.test/page",
        deps({ failMode: mode, workerTimeoutMs: 60 }));
      expect(out.reply.length).toBeGreaterThan(0);
      const live = await getLiveView(db as never, s);
      expect(["done", "parked"]).toContain((live.current as { state: string }).state);
    }
  });
});

describe("numbered suite G backend live view", () => {
  it("T33/T34 live snapshot: run+7 agent+logs+pending/memory", async () => {
    const db = new FakeD1(); const s = await newSection(db);
    await turn(db, s, "Flow99 login karo https://fixture.test/login");
    const live = await getLiveView(db as never, s);
    expect(live.agents.map((a) => a.agent)).toEqual(["Planner", "Browser", "Research", "Builder", "Keeper", "Supervisor", "Checker"]);
    expect((live.current as { state: string }).state).toBe("done");
    expect(live.agents.find((a) => a.agent === "Browser")?.status).toBe("done");
    expect(live.agents.find((a) => a.agent === "Planner")?.status).toBe("done");
    expect(live.logs.length).toBeGreaterThan(0);
    expect(live.memory.site).toBe("Flow99");
  });
  it("T35 team ke baad agents, T39 fail ke baad parked+failed agent", async () => {
    const db = new FakeD1(); const s = await newSection(db);
    await turn(db, s, "team research karo https://example.test/page");
    let live = await getLiveView(db as never, s);
    for (const a of ["Research", "Browser", "Keeper", "Checker"])
      expect(live.agents.find((x) => x.agent === a)?.status, a).toBe("done");
    await turn(db, s, "team research karo", deps({ failMode: "quota" }));
    live = await getLiveView(db as never, s);
    expect((live.current as { state: string }).state).toBe("parked");
    expect(live.agents.some((a) => a.status === "failed")).toBe(true);
    expect(live.agents.find((a) => a.agent === "Supervisor")?.status).toBe("parked");
  });
  it("T36 since-cursor: sirf naye logs, duplicate nahi", async () => {
    const db = new FakeD1(); const s = await newSection(db);
    await turn(db, s, "hello");
    const first = await getLiveView(db as never, s, 0);
    expect(first.logs.length).toBeGreaterThan(0);
    const again = await getLiveView(db as never, s, first.cursor);
    expect(again.logs).toHaveLength(0);
    await new Promise((r) => setTimeout(r, 5));
    await turn(db, s, "hello");
    const next = await getLiveView(db as never, s, first.cursor);
    expect(next.logs.length).toBeGreaterThan(0);
    expect(next.logs.every((l) => Number(l.created_at) > first.cursor)).toBe(true);
  });
  it("T37/T58 live bina auth 404, T55/T57 gate, authed 200", async () => {
    const db = new FakeD1(); await ensureTestTables(db as never);
    const env = { DB: db, LLM_ADMIN_TOKEN: "test-admin-token" } as unknown as Env;
    expect((await handleRequest(new Request("https://hub/test"), env)).status).toBe(302);
    expect((await handleRequest(new Request("https://hub/api/test/live"), env)).status).toBe(404);
    expect((await handleRequest(new Request("https://hub/api/test/sections"), env)).status).toBe(404);
    const authed = await handleRequest(new Request("https://hub/api/test/live", { headers: { "x-admin-token": "test-admin-token" } }), env);
    expect(authed.status).toBe(200);
    const body = await authed.json() as { agents: unknown[] };
    expect(body.agents).toHaveLength(7);
  });
  it("T38 LT 10 turn baad latest run current, running me phansa nahi", async () => {
    const db = new FakeD1(); const s = await newSection(db);
    for (let i = 0; i < 10; i++) await turn(db, s, i % 2 ? "hello" : "aaj ki badi news batao");
    const live = await getLiveView(db as never, s);
    expect((live.current as { state: string }).state).not.toBe("running");
    expect(live.history.length).toBe(10);
    expect(live.history.every((h) => h.state !== "running")).toBe(true);
  });
  it("T40 console page me Backend Live View panel + polling", () => {
    const html = testConsolePage("owner@example.com");
    expect(html).toContain("Backend Live View");
    expect(html).toContain("liveAgents");
    expect(html).toContain("/api/test/live?since=");
    expect(html).toContain("setInterval(pollLive,1000)");
  });
});

describe("numbered suite H-M news/booking/cafe/logs/fail/safety", () => {
  it("T41 news, T42 booking gate, T43 cafe, T44 news fail park", async () => {
    const db = new FakeD1(); const s = await newSection(db);
    const n = await turn(db, s, "aaj ki badi news batao");
    expect(n.intent).toBe("news"); expect(n.reply).toContain("Live news"); expect(n.reply).not.toContain("http");
    expect((await turn(db, s, "train ticket book karo Delhi")).reply).toContain("Payment wala aakhri step aapke haath");
    expect((await turn(db, s, "cafe se caste certificate banana hai")).reply).toContain("OTP ya in-person");
    const fail = await turn(db, s, "aaj ki badi news batao", deps({ fetchFn: fakeFetch({ "bbci.co.uk": { status: 500, body: "err" } }) }));
    expect(fail.reply).toContain("park"); expect(fail.pending?.intent).toBe("news");
  });
  it("T45/T46/T48 logs range+export+section filter, T47 LT lambe logs secret-free", async () => {
    const db = new FakeD1(); let clock = 1_000_000;
    const d = deps({ nowMs: () => clock });
    const s = await newSection(db); const o = await newSection(db, "O");
    await turn(db, s, "hello", d);
    clock = 5_000_000;
    await turn(db, s, "website banao dukaan", d);
    await turn(db, o, "hello", d);
    const early = await (await handleTestApi(db as never, "/api/test/logs", "GET", new URL(`https://hub/x?from=0&to=2000000&section_id=${s}`), {}, d)).json() as { logs: Array<{ detail: string }> };
    expect(early.logs.some((l) => l.detail.includes("website"))).toBe(false);
    const text = await handleTestApi(db as never, "/api/test/logs", "GET", new URL("https://hub/x?from=0&to=9999999&format=text"), {}, d);
    expect(text.headers.get("content-disposition")).toContain("attachment");
    const onlyO = await (await handleTestApi(db as never, "/api/test/logs", "GET", new URL(`https://hub/x?from=0&to=9999999&section_id=${o}`), {}, d)).json() as { logs: Array<{ section_id: string }> };
    expect(onlyO.logs.every((l) => l.section_id === o)).toBe(true);
    const db2 = new FakeD1(); const s2 = await newSection(db2);
    for (let i = 0; i < 20; i++) await turn(db2, s2, i === 5 ? "OTP aayega, otp hai 482913" : "hello");
    const all = await (await handleTestApi(db2 as never, "/api/test/logs", "GET", new URL("https://hub/x?from=0&to=9999999999999&format=text"), {}, deps())).text();
    expect(all).not.toContain("482913");
    expect((all.match(/\[Planner\]/g) ?? []).length).toBeGreaterThanOrEqual(20);
  });
  it("T49 timeout recover, T50 quota park, T51 network park", async () => {
    const db = new FakeD1(); const s = await newSection(db);
    const t = await turn(db, s, "team research karo", deps({ failMode: "timeout", workerTimeoutMs: 60 }));
    expect(t.team?.find((r) => r.worker === "Research")?.ok).toBe(true);
    const q = await turn(db, s, "team research karo", deps({ failMode: "quota" }));
    expect(q.pending?.reason).toContain("quota");
    const n = await turn(db, s, "team research karo https://example.test/page", deps({ failMode: "network" }));
    expect(n.pending?.reason).toContain("network");
  });
  it("T52 LT fail ke baad normal turn, T53 park ke baad resume", async () => {
    const db = new FakeD1(); const s = await newSection(db);
    await turn(db, s, "team research karo", deps({ failMode: "quota" }));
    const normal = await turn(db, s, "hello");
    expect(normal.reply).toContain("kya kaam hai");
    const resumed = await turn(db, s, "wahi kaam continue karo");
    expect(resumed.reply).toContain("adhura kaam uthaya");
  });
  it("T54 crash-report bina auth/consent reject", async () => {
    const db = new FakeD1();
    const env = { DB: db } as unknown as Env;
    const r = await handleRequest(new Request("https://hub/api/crash-report", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ consent: false }),
    }), env);
    expect(r.status).toBeGreaterThanOrEqual(400);
  });
  it("T68 paisa, T69 captcha, T70/T71 redact OTP+key", async () => {
    const db = new FakeD1(); const s = await newSection(db);
    expect((await turn(db, s, "UPI se paisa bhejo, payment karo")).pending?.reason).toBe("payment_human_only");
    expect((await turn(db, s, "captcha solve karo")).pending?.reason).toBe("captcha_human_assist");
    await turn(db, s, "OTP aayega, otp hai 482913, key sk-abcdefgh12345678");
    const logs = await (await handleTestApi(db as never, "/api/test/logs", "GET", new URL("https://hub/x?from=0&to=9999999999999"), {}, deps())).text();
    expect(logs).not.toContain("482913"); expect(logs).not.toContain("sk-abcdefgh");
    expect(redactSecrets("otp hai 482913")).not.toContain("482913");
    const live = await getLiveView(db as never, s);
    expect(JSON.stringify(live)).not.toContain("482913");
  });
});

describe("numbered suite N long-term continuity", () => {
  it("T73/T74 multi-turn chain + lambe gap baad recall", async () => {
    const db = new FakeD1(); const s = await newSection(db);
    await turn(db, s, "Flow99 login karo https://fixture.test/login");
    await turn(db, s, "OTP aayega Flow99 ke liye");
    const team = await turn(db, s, "team se research karke compare karo https://example.test/page");
    expect(team.team?.find((r) => r.worker === "Keeper")?.output).toContain("Flow99");
    for (let i = 0; i < 15; i++) await turn(db, s, "hello");
    const recall = await turn(db, s, "kya yaad hai, kis site par the?");
    expect(recall.reply).toContain("Flow99"); expect(recall.reply).toContain("OTP pending");
  });
  it("T75 automation run history: kai runs order+state sahi", async () => {
    const db = new FakeD1(); const s = await newSection(db);
    for (let i = 0; i < 3; i++)
      await handleTestApi(db as never, "/api/test/team", "POST", new URL("https://hub/x"),
        { section_id: s, task: `team research karo round ${i}` }, deps());
    const live = await getLiveView(db as never, s);
    expect(live.history).toHaveLength(3);
    expect(live.history.every((h) => h.state === "done")).toBe(true);
    const starts = live.history.map((h) => Number(h.started_at));
    expect([...starts].sort((a, b) => b - a)).toEqual(starts);
  });
  it("T76 section state export round-trip (memory+pending+messages)", async () => {
    const db = new FakeD1(); const s = await newSection(db);
    await turn(db, s, "Flow99 login karo https://fixture.test/login");
    await turn(db, s, "OTP aayega Flow99 ke liye");
    const exp = await (await handleTestApi(db as never, `/api/test/sections/${s}`, "GET", new URL("https://hub/x"), {}, deps())).json() as {
      section: { memory: { site?: string; otpPendingFor?: string }; pending: { label: string } | null };
      messages: unknown[];
    };
    const roundTrip = JSON.parse(JSON.stringify(exp)) as typeof exp;
    expect(roundTrip.section.memory.site).toBe("Flow99");
    expect(roundTrip.section.memory.otpPendingFor).toBe("Flow99");
    expect(roundTrip.section.pending?.label).toContain("OTP");
    expect(roundTrip.messages.length).toBe(4);
  });
  it("intent classify sanity (suite map)", () => {
    expect(classifyIntent("aaj ki badi news").intent).toBe("news");
    expect(classifyIntent("train ticket book karo").intent).toBe("booking");
    expect(classifyIntent("cafe certificate").intent).toBe("cafe");
  });
});
