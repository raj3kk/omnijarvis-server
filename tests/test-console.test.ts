/**
 * test-console.test.ts — Browser-Test console (hub v71) har condition:
 * section isolation/auto-create nahi, Flow99 login-context, OTP context,
 * resume hijack nahi, website preview, scraping asal extraction +
 * robots/SSRF, team parallel+Keeper+Supervisor recovery,
 * fail/timeout/quota/network reaction, logs range export, safety lines.
 */
import { describe, expect, it } from "vitest";
import { FakeD1 } from "./fake-d1";
import {
  classifyIntent, ensureTestTables, handleTestApi, redactSecrets,
  runChatTurn, scrapeUrl, ssrfBlocked, type TestDeps,
} from "../src/test-console";
import { handleRequest, type Env } from "../src/hub";

const FIXTURE_HTML = `<html><head><title>Flow99 Login (Test Fixture)</title></head><body>
<h1>Flow99 — Login (test page)</h1><h2>OTP step</h2>
<form><input name="email" type="email"><input name="password" type="password"></form>
<a href="https://flow99.in/pricing">Pricing</a></body></html>`;

function fakeFetch(map: Record<string, { status?: number; body: string }>): typeof fetch {
  return (async (input: RequestInfo | URL) => {
    const u = String(input);
    for (const [k, v] of Object.entries(map)) {
      if (u.includes(k)) return new Response(v.body, { status: v.status ?? 200 });
    }
    if (u.endsWith("/robots.txt")) return new Response("User-agent: *\nAllow: /", { status: 200 });
    return new Response("not found", { status: 404 });
  }) as typeof fetch;
}
const deps = (over: TestDeps = {}): TestDeps => ({
  fetchFn: fakeFetch({ "fixture.test/login": { body: FIXTURE_HTML }, "example.test": { body: FIXTURE_HTML } }),
  ...over,
});

async function newSection(db: FakeD1, title = "Test"): Promise<string> {
  const res = await handleTestApi(db as never, "/api/test/sections", "POST", new URL("https://hub/api/test/sections"), { title }, deps());
  return ((await res.json()) as { section: { id: string } }).section.id;
}

describe("browser-test console", () => {
  it("section auto-create nahi: chat bina section_id 400, galat section 404", async () => {
    const db = new FakeD1();
    const r1 = await handleTestApi(db as never, "/api/test/chat", "POST", new URL("https://hub/api/test/chat"), { text: "hi" }, deps());
    expect(r1.status).toBe(400);
    const r2 = await handleTestApi(db as never, "/api/test/chat", "POST", new URL("https://hub/api/test/chat"), { section_id: "nope", text: "hi" }, deps());
    expect(r2.status).toBe(404);
    const list = await (await handleTestApi(db as never, "/api/test/sections", "GET", new URL("https://hub/api/test/sections"), {}, deps())).json() as { sections: unknown[] };
    expect(list.sections).toHaveLength(0);
  });

  it("section isolation: ek section ka context dusre me nahi", async () => {
    const db = new FakeD1();
    const a = await newSection(db, "A");
    const b = await newSection(db, "B");
    await runChatTurn(db as never, a, "Flow99 login karo https://fixture.test/login", deps());
    const outB = await runChatTurn(db as never, b, "kya yaad hai, kis site par the?", deps());
    expect(outB.reply).toContain("kuch yaad nahi");
    const outA = await runChatTurn(db as never, a, "kya yaad hai?", deps());
    expect(outA.reply).toContain("Flow99");
  });

  it("Flow99 login-context flow: form fields detect, password chat me nahi manga", async () => {
    const db = new FakeD1();
    const s = await newSection(db);
    const out = await runChatTurn(db as never, s, "Flow99 login karo https://fixture.test/login", deps());
    expect(out.intent).toBe("login_flow");
    expect(out.reply).toContain("email");
    expect(out.reply).toContain("password main chat me nahi mangunga");
    expect(out.memory.site).toBe("Flow99");
  });

  it("OTP context yaad, value store/log nahi", async () => {
    const db = new FakeD1();
    const s = await newSection(db);
    await runChatTurn(db as never, s, "Flow99 login karo https://fixture.test/login", deps());
    const out = await runChatTurn(db as never, s, "OTP aayega, otp hai 482913", deps());
    expect(out.intent).toBe("otp_context");
    expect(out.memory.otpPendingFor).toBe("Flow99");
    expect(out.reply).not.toContain("482913");
    const logs = await (await handleTestApi(db as never, "/api/test/logs", "GET", new URL("https://hub/api/test/logs?from=0&to=9999999999999"), {}, deps())).text();
    expect(logs).not.toContain("482913");
    expect(redactSecrets("otp hai 482913")).not.toContain("482913");
  });

  it("resume hijack nahi: greeting purana pending nahi uthata, explicit resume uthata hai", async () => {
    const db = new FakeD1();
    const s = await newSection(db);
    await runChatTurn(db as never, s, "OTP aayega Flow99 ke liye", deps());
    const greet = await runChatTurn(db as never, s, "hello", deps());
    expect(greet.reply).toContain("kya kaam hai");
    expect(greet.reply).not.toContain("adhura");
    expect(greet.pending).not.toBeNull(); // park raha, gayab nahi
    const resumed = await runChatTurn(db as never, s, "wahi kaam continue karo", deps());
    expect(resumed.reply).toContain("adhura kaam uthaya");
    expect(resumed.pending).toBeNull();
  });

  it("website builder: plan -> preview HTML -> share link route", async () => {
    const db = new FakeD1();
    const s = await newSection(db);
    const planTurn = await runChatTurn(db as never, s, "website banao chai dukaan ke liye", deps());
    expect(planTurn.intent).toBe("website");
    expect(planTurn.siteId).toBeFalsy();
    expect(planTurn.reply).toContain("Plan:");
    expect(planTurn.reply).toContain("Bata dijiye:");
    const out = await runChatTurn(db as never, s, "plan theek hai banao, naam wahi, menu chai 20 samosa 30, order lena hai, phone 9999999999", deps());
    expect(out.intent).toBe("website");
    expect(out.siteId).toBeTruthy();
    const page = await handleTestApi(db as never, `/api/test/site/${out.siteId}`, "GET", new URL("https://hub/x"), {}, deps());
    expect(page.status).toBe(200);
    expect(await page.text()).toContain("chai dukaan");
  });

  it("live-info: iske baare me -> scraping+search filter, source ke saath", async () => {
    const db = new FakeD1();
    const s = await newSection(db);
    const ddg = JSON.stringify({
      AbstractText: "Chai Bharat ki mashhoor garam peya hai.",
      AbstractURL: "https://example.test/chai",
      Heading: "Chai",
      RelatedTopics: [{ Text: "Chai - Bharatiya chai", FirstURL: "https://example.test/chai" }],
    });
    const d = deps({ fetchFn: fakeFetch({
      "api.duckduckgo.com": { body: ddg },
      "example.test/chai": { body: "<html><head><title>Chai</title></head><body><h1>Chai</h1><p>Masala chai adrak elaichi ke saath banti hai, kulhad me milti hai.</p></body></html>" },
    }) });
    const out = await runChatTurn(db as never, s, "chai ke baare me batao", d);
    expect(out.intent).toBe("live_info");
    expect(out.reply).toContain("filter karke");
    expect(out.reply).toContain("source: https://example.test/chai");
    expect(classifyIntent("iske baare me batao").intent).toBe("live_info");
  });

  it("scraping asal extraction + robots respect + SSRF guard", async () => {
    const ok = await scrapeUrl("https://example.test/page", deps());
    expect(ok.ok).toBe(true);
    expect(ok.title).toContain("Flow99");
    expect(ok.headings?.length).toBeGreaterThan(0);
    expect(ok.links?.[0].href).toContain("flow99.in");
    const robotsDeps = deps({ fetchFn: fakeFetch({ "blocked.test/robots.txt": { body: "User-agent: *\nDisallow: /" }, "blocked.test": { body: FIXTURE_HTML } }) });
    const blocked = await scrapeUrl("https://blocked.test/x", robotsDeps);
    expect(blocked.ok).toBe(false);
    expect(blocked.error).toContain("robots.txt");
    expect(ssrfBlocked("http://127.0.0.1/admin")).toBeTruthy();
    expect(ssrfBlocked("http://169.254.169.254/latest")).toBeTruthy();
    expect(ssrfBlocked("https://example.com")).toBeNull();
  });

  it("team parallel + Keeper context + Supervisor recovery (worker crash)", async () => {
    const db = new FakeD1();
    const s = await newSection(db);
    await runChatTurn(db as never, s, "Flow99 login karo https://fixture.test/login", deps());
    const out = await runChatTurn(db as never, s, "team se research karke compare karo https://example.test/page", deps({ failMode: "worker_fail" }));
    expect(out.intent).toBe("team_task");
    expect(out.team?.every((r) => r.ok)).toBe(true);
    expect(out.team?.find((r) => r.worker === "Keeper")?.output).toContain("Flow99");
    expect(out.team?.find((r) => r.worker === "Research")?.recovered).toBe(true);
  });

  it("fail conditions: timeout recover, quota/network saaf message + park", async () => {
    const db = new FakeD1();
    const s = await newSection(db);
    const t = await runChatTurn(db as never, s, "team research karo", deps({ failMode: "timeout", workerTimeoutMs: 60 }));
    expect(t.team?.find((r) => r.worker === "Research")?.ok).toBe(true); // supervisor retry
    const q = await runChatTurn(db as never, s, "team research karo", deps({ failMode: "quota" }));
    expect(q.reply).toContain("park");
    expect(q.pending?.reason).toContain("quota");
    const n = await runChatTurn(db as never, s, "team research karo https://example.test/page", deps({ failMode: "network" }));
    expect(n.pending?.reason).toContain("network");
  });

  it("logs range export: range ke bahar ka log nahi, text download", async () => {
    const db = new FakeD1();
    let clock = 1_000_000;
    const d = deps({ nowMs: () => clock });
    const s = await newSection(db);
    await runChatTurn(db as never, s, "hello", d);
    clock = 5_000_000;
    await runChatTurn(db as never, s, "website banao dukaan", d);
    const early = await (await handleTestApi(db as never, "/api/test/logs", "GET", new URL("https://hub/api/test/logs?from=0&to=2000000"), {}, d)).json() as { count: number; logs: Array<{ detail: string }> };
    expect(early.count).toBeGreaterThan(0);
    expect(early.logs.some((l) => l.detail.includes("website"))).toBe(false);
    const text = await handleTestApi(db as never, "/api/test/logs", "GET", new URL("https://hub/api/test/logs?from=0&to=9999999&format=text"), {}, d);
    expect(text.headers.get("content-disposition")).toContain("attachment");
    expect(await text.text()).toContain("[Planner]");
  });

  it("safety: paisa + captcha human-only, kaam park", async () => {
    const db = new FakeD1();
    const s = await newSection(db);
    const pay = await runChatTurn(db as never, s, "UPI se paisa bhejo, payment karo", deps());
    expect(pay.reply).toContain("aapke haath");
    expect(pay.pending?.reason).toBe("payment_human_only");
    const cap = await runChatTurn(db as never, s, "captcha solve karo", deps());
    expect(cap.reply).toContain("auto-solve nahi");
    expect(cap.pending?.reason).toBe("captcha_human_assist");
  });

  it("intent classify basic", () => {
    expect(classifyIntent("hello").intent).toBe("greeting");
    expect(classifyIntent("Flow99 login karo").intent).toBe("login_flow");
    expect(classifyIntent("kuch bhi xyz").intent).toBe("unknown");
  });

  it("hub gate: /test no-session 302, /api/test/* bina auth 404", async () => {
    const db = new FakeD1();
    await ensureTestTables(db as never);
    const env = { DB: db, LLM_ADMIN_TOKEN: "test-admin-token" } as unknown as Env;
    const page = await handleRequest(new Request("https://hub/test"), env);
    expect(page.status).toBe(302);
    expect(page.headers.get("location")).toBe("/licence/login");
    const api = await handleRequest(new Request("https://hub/api/test/sections"), env);
    expect(api.status).toBe(404);
    const authed = await handleRequest(new Request("https://hub/api/test/sections", { headers: { "x-admin-token": "test-admin-token" } }), env);
    expect(authed.status).toBe(200);
  });
});

describe("browser-test expansion (news/booking/cafe/fixture)", () => {
  it("fixture login in-process: fields milte hain, bahar expose nahi", async () => {
    const db = new FakeD1();
    const s = await newSection(db);
    const out = await runChatTurn(db as never, s, "Flow99 login karo https://hub/test/flow99-fixture", deps());
    expect(out.reply).toContain("email");
    expect(out.scrape?.formFields).toEqual(["email", "password"]);
  });
  it("news intent: live source fetch + saar", async () => {
    const db = new FakeD1();
    const s = await newSection(db);
    const d = deps({ fetchFn: fakeFetch({ "bbci.co.uk": { body: "<html><title>BBC News</title><body>Taaza khabar headline ek</body></html>" } }) });
    const out = await runChatTurn(db as never, s, "aaj ki badi news batao", d);
    expect(out.intent).toBe("news");
    expect(out.reply).toContain("Live news");
  });
  it("booking payment gate par rukta hai, cafe OTP/in-person pehle batata hai", async () => {
    const db = new FakeD1();
    const s = await newSection(db);
    const b = await runChatTurn(db as never, s, "train ticket book karo Delhi ke liye", deps());
    expect(b.intent).toBe("booking");
    expect(b.reply).toContain("Payment wala aakhri step aapke haath");
    const c = await runChatTurn(db as never, s, "cafe se caste certificate banana hai", deps());
    expect(c.intent).toBe("cafe");
    expect(c.reply).toContain("OTP ya in-person");
  });
});
