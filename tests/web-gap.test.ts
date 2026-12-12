/**
 * web-gap.test.ts — hub v76 WebFix B: browser mechanism (tabs/history/
 * click/type/login-context, captcha/password gate) + GAP slices
 * (skill execute, recall, logs PDF, research, MCP, lookup gate).
 * Fake pass nahi: jo web me nahi ho sakta uska saaf mana test hai.
 */
import { describe, expect, it } from "vitest";
import { FakeD1 } from "./fake-d1";
import { handleJarvisApi, jarvisPage, type JarvisOpts } from "../src/web-jarvis";
import {
  extractPage, lookupPrepare, makePdf, openBrowserPage, recallSearch,
  safeCalc, skillExecutor, skillManaReason,
} from "../src/web-gap";

const call = (db: FakeD1, path: string, method = "GET", body: Record<string, unknown> = {}, opts: JarvisOpts = {}) => {
  const u = new URL(`https://hub${path}`);
  return handleJarvisApi(db as never, u.pathname, method, u, body, opts);
};
const j = async (r: Response) => (await r.json()) as Record<string, never>;

const PAGE = `<html><head><title>Test Site</title></head><body>
<h1>Namaste</h1><a href="/about">About page</a><a href="https://example.org/x">Bahar</a>
<form action="/search" method="get"><input name="q" placeholder="Dhoondho"><input type="submit"></form>
<form action="/login" method="post"><input name="username"><input name="password" type="password">
<input name="otp_code"></form><p>Yahan captcha bhi hai: verify you are human</p></body></html>`;

const fakeFetch = (headers: Record<string, string> = {}) =>
  (async (url: string) => new Response(PAGE, { status: 200, headers })) as unknown as typeof fetch;

describe("browser extract + gates", () => {
  it("links relative resolve, forms fields, password/otp blocked, captcha+login detect", () => {
    const p = extractPage(PAGE, "https://example.com/home");
    expect(p.title).toBe("Test Site");
    expect(p.links?.[0].href).toBe("https://example.com/about");
    expect(p.forms?.length).toBe(2);
    const login = p.forms?.find((f) => f.action.endsWith("/login"));
    expect(login?.fields.find((f) => f.name === "password")?.blocked).toBe(true);
    expect(login?.fields.find((f) => f.name === "otp_code")?.blocked).toBe(true);
    expect(login?.fields.find((f) => f.name === "username")?.blocked).toBe(false);
    expect(p.captcha).toBe(true);
    expect(p.loginPage).toBe(true);
    expect(p.gate).toContain("auto-solve kabhi nahi");
  });
  it("open: frameable sach, cookie naam hi value nahi, SSRF block", async () => {
    const ok = await openBrowserPage("example.com", { fetchFn: fakeFetch({ "set-cookie": "session=SECRETVALUE; Path=/" }) });
    expect(ok.ok).toBe(true);
    expect(ok.frameable).toBe(true);
    expect(ok.cookieNames).toContain("session");
    expect(JSON.stringify(ok)).not.toContain("SECRETVALUE");
    const denied = await openBrowserPage("https://example.com", { fetchFn: fakeFetch({ "x-frame-options": "DENY" }) });
    expect(denied.frameable).toBe(false);
    expect(denied.frameNote).toContain("naya tab");
    expect((await openBrowserPage("http://127.0.0.1/admin", { fetchFn: fakeFetch() })).ok).toBe(false);
  });
  it("form submit: GET asal, POST confirm bina gate, password kabhi nahi", async () => {
    let seen = "";
    const ff = (async (url: string) => { seen = String(url); return new Response(PAGE, { status: 200 }); }) as unknown as typeof fetch;
    const get = await openBrowserPage("https://example.com/search", { fetchFn: ff },
      { method: "get", fields: { q: "chai" } });
    expect(get.ok).toBe(true);
    expect(seen).toContain("q=chai");
    const post = await openBrowserPage("https://example.com/login", { fetchFn: ff },
      { method: "post", fields: { username: "x" } });
    expect(post.ok).toBe(false);
    expect(post.gate).toBe("confirm");
    const pw = await openBrowserPage("https://example.com/login", { fetchFn: ff },
      { method: "post", fields: { password: "hunter2" }, confirm: true });
    expect(pw.ok).toBe(false);
    expect(JSON.stringify(pw)).not.toContain("hunter2");
  });
  it("tabs/history persist, tab context credential nahi", async () => {
    const db = new FakeD1();
    const r = await j(await call(db, "/api/jarvis/browser/open", "POST",
      { url: "https://example.com" }, { fetchFn: fakeFetch() }));
    expect(r.ok).toBe(true);
    expect(r.tab_id).toBeTruthy();
    expect(String(r.session_note)).toContain("cookies nahi jate");
    const tabs = await j(await call(db, "/api/jarvis/browser/tabs"));
    expect((tabs.tabs as unknown[]).length).toBe(1);
    expect((tabs.history as unknown[]).length).toBe(1);
    const again = await j(await call(db, "/api/jarvis/browser/open", "POST",
      { url: "https://example.com/about", tab_id: r.tab_id }, { fetchFn: fakeFetch() }));
    expect(again.tab_id).toBe(r.tab_id);
    expect(((await j(await call(db, "/api/jarvis/browser/tabs"))).tabs as unknown[]).length).toBe(1);
  });
});

describe("GAP slices", () => {
  it("recall ranked, title weight, khali query khali", async () => {
    const db = new FakeD1();
    await call(db, "/api/jarvis/items", "POST", { kind: "memory", title: "Chai dukaan ka plan", body: "Patna me chai dukaan kholni hai, budget 50000" });
    await call(db, "/api/jarvis/items", "POST", { kind: "memory", title: "Train yatra", body: "Delhi jana hai" });
    const r = await j(await call(db, "/api/jarvis/memory/search", "POST", { query: "chai dukaan budget kya tha" }));
    const hits = r.hits as Array<{ title: string }>;
    expect(hits[0].title).toContain("Chai");
    expect(String(r.note)).toContain("Qdrant");
    expect(recallSearch([{ title: "x", body: "y" }], "kya hai")).toEqual([]);
  });
  it("logs PDF asal bytes + content-type", async () => {
    const pdf = makePdf("Jarvis Logs", ["line ek", "x".repeat(200)]);
    expect(new TextDecoder().decode(pdf.slice(0, 8))).toBe("%PDF-1.4");
    expect(new TextDecoder().decode(pdf.slice(-5))).toBe("%%EOF");
    const db = new FakeD1();
    const res = await call(db, "/api/jarvis/logs.pdf");
    expect(res.headers.get("content-type")).toBe("application/pdf");
    const buf = new Uint8Array(await res.arrayBuffer());
    expect(new TextDecoder().decode(buf.slice(0, 4))).toBe("%PDF");
  });
  it("skill execute safe subset + baaki saaf mana", async () => {
    expect(skillExecutor({ id: "cat-creator-captions", name: "Creator captions" })).toBe("caption");
    expect(skillExecutor({ id: "accessibility-actions", name: "Accessibility" })).toBeNull();
    expect(skillManaReason({ id: "upi-pay", name: "UPI pay" })).toContain("human gate");
    const db = new FakeD1();
    // skill_catalog fake me seed karo
    await db.prepare("CREATE TABLE IF NOT EXISTS skill_catalog (id TEXT, name TEXT, description TEXT, category TEXT, tier TEXT, created_at INTEGER)").bind().run();
    await db.prepare("INSERT INTO skill_catalog (id, name, description, category, tier, created_at) VALUES (?, ?, ?, ?, ?, ?)")
      .bind("cat-daily-money", "Daily money hisaab", "kharcha", "money", "free", 1).run();
    await db.prepare("INSERT INTO skill_catalog (id, name, description, category, tier, created_at) VALUES (?, ?, ?, ?, ?, ?)")
      .bind("cat-hud-overlay", "HUD overlay", "overlay", "phone", "pro", 2).run();
    const run = await j(await call(db, "/api/jarvis/skills/run", "POST", { skill_id: "cat-daily-money", input: "1200*3+500" }));
    expect(run.executed).toBe(true);
    expect(String(run.output)).toContain("4100");
    const mana = await j(await call(db, "/api/jarvis/skills/run", "POST", { skill_id: "cat-hud-overlay", input: "" }));
    expect(mana.executed).toBe(false);
    expect(String(mana.reason)).toContain("phone");
    expect(safeCalc("2*(3+4)").value).toBe(14);
    expect(safeCalc("1/0").ok).toBe(false);
    expect(safeCalc("alert(1)").ok).toBe(false);
  });
  it("lookup prepare: PNR/vehicle format + masked + official links, asal data dawa nahi", () => {
    const pnr = lookupPrepare("train", "PNR 1234567890 train 12345");
    expect(pnr.checks.join(" ")).toContain("10 ank");
    expect(pnr.checks.join(" ")).not.toContain("1234567890");
    expect(pnr.gate).toContain("free official API se nahi");
    const veh = lookupPrepare("vehicle", "BR01AB1234");
    expect(veh.checks.join(" ")).toContain("masked");
    expect(veh.checks.join(" ")).not.toContain("BR01AB1234");
  });
  it("research report sources+citations save, source na mile to saaf", async () => {
    const db = new FakeD1();
    const r = await j(await call(db, "/api/jarvis/research", "POST",
      { topic: "chai", urls: ["https://example.com/chai"] }, { fetchFn: fakeFetch() }));
    expect(r.ok).toBe(true);
    expect(String(r.report)).toContain("[1]");
    expect(String(r.report)).toContain("Seema");
    const saved = await j(await call(db, "/api/jarvis/items?kind=research"));
    expect((saved.items as unknown[]).length).toBe(1);
  });
  it("MCP tools/list + tools/call asal, galat tool error", async () => {
    const db = new FakeD1();
    const list = await j(await call(db, "/api/jarvis/mcp", "POST", { jsonrpc: "2.0", id: 1, method: "tools/list" }));
    const tools = (list.result as { tools: Array<{ name: string }> }).tools;
    expect(tools.map((t) => t.name)).toContain("jarvis.browser_open");
    const calc = await j(await call(db, "/api/jarvis/mcp", "POST",
      { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "jarvis.calc", arguments: { expr: "50*4" } } }));
    expect(JSON.stringify(calc)).toContain("200");
    const tri = await j(await call(db, "/api/jarvis/mcp", "POST",
      { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "jarvis.triage", arguments: { text: "Your OTP is 991122" } } }));
    expect(JSON.stringify(tri)).not.toContain("991122");
    const bad = await j(await call(db, "/api/jarvis/mcp", "POST",
      { jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "jarvis.galat", arguments: {} } }));
    expect((bad.error as { code: number }).code).toBe(-32602);
  });
  it("page me Browser/Research section + tab UI + PDF button, JS syntax sahi", () => {
    const page = jarvisPage("owner@example.com");
    for (const needle of ["sec-browser", "tabBar", "sec-research", "logPdf", "mcpCall", "data-skillrun", "auto-solve kabhi nahi"])
      expect(page).toContain(needle);
    // User rule 2026-12-12 18:51: jo APK me nahi, wo web Jarvis me nahi.
    expect(page).not.toContain('href="/test"');
    const script = page.match(/<script>([\s\S]*)<\/script>/)?.[1] ?? "";
    expect(() => new Function(script)).not.toThrow();
  });
});
