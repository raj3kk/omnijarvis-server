/**
 * web-parity-202-addendum.test.ts — 2.0.2 addendum points 6-11 web parity.
 * 6 screen/tap alternative, 7 shown==spoken, 8 naya kaam upar,
 * 9 live source label, 10 intent/slot context, 11 subagent asal kaam.
 * Chat export 2143 ke asal case: screen sawal, comedy video, train
 * Purnea->Patna, flow99 login pending hijack, duplicate bhejna.
 */
import { describe, expect, it } from "vitest";
import { FakeD1 } from "./fake-d1";
import {
  classifyIntent, extractSlots, getLiveView, handleTestApi, runChatTurn,
  verifyWorkerResults, type TestDeps,
} from "../src/test-console";
import { handleJarvisApi, jarvisPage, type JarvisOpts } from "../src/web-jarvis";

const PAGE = `<html><head><title>Test Page</title></head><body><h1>Heading Ek</h1>
<form><input name="email" type="email"></form><a href="https://example.test/do">Do</a></body></html>`;

function fakeFetch(map: Record<string, { status?: number; body: string; delayMs?: number }>): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const u = String(input);
    for (const [k, v] of Object.entries(map)) {
      if (u.includes(k)) {
        if (v.delayMs) await new Promise((r) => setTimeout(r, v.delayMs));
        if (init?.signal?.aborted) throw Object.assign(new Error("aborted"), { name: "AbortError" });
        return new Response(v.body, { status: v.status ?? 200 });
      }
    }
    if (u.endsWith("/robots.txt")) return new Response("User-agent: *\nAllow: /", { status: 200 });
    return new Response("not found", { status: 404 });
  }) as typeof fetch;
}
const deps = (over: TestDeps = {}): TestDeps => ({
  fetchFn: fakeFetch({ "example.test": { body: PAGE }, "bbci.co.uk": { body: "<html><title>BBC</title><body>Taaza khabar ek</body></html>" } }),
  ...over,
});
async function newSection(db: FakeD1): Promise<string> {
  const res = await handleTestApi(db as never, "/api/test/sections", "POST", new URL("https://hub/x"), { title: "T" }, deps());
  return ((await res.json()) as { section: { id: string } }).section.id;
}
const j = async (r: Response) => (await r.json()) as Record<string, never>;

describe("point 6: screen/tap alternative route, lecture nahi", () => {
  it("screen sawal: ek line sach + browser alternative, dobara chhota", async () => {
    const db = new FakeD1(); const s = await newSection(db);
    const a = await runChatTurn(db as never, s, "mera screen p kya show ho raha hai", deps());
    expect(a.intent).toBe("screen_query");
    expect(a.reply).toContain("nahi dikhti");
    expect(a.reply).not.toContain("restart");
    expect(a.alternative?.url).toContain("#tab-5");
    const b = await runChatTurn(db as never, s, "screen par kya hai", deps());
    expect(b.reply.length).toBeLessThan(a.reply.length);
  });
  it("comedy video: YouTube browser route, login pending hijack nahi", async () => {
    const db = new FakeD1(); const s = await newSection(db);
    await runChatTurn(db as never, s, "OTP aayega Flow99 ke liye", deps());
    const v = await runChatTurn(db as never, s, "koi v comedy video chalao", deps());
    expect(v.intent).toBe("media_play");
    expect(v.alternative?.url).toContain("youtube.com/results");
    expect(v.alternative?.url).toContain("comedy");
    expect(v.pending?.label).toContain("OTP"); // purana park raha
  });
  it("browser open fail: alternative route hamesha", async () => {
    const db = new FakeD1();
    const down = (async () => { throw new Error("down"); }) as unknown as typeof fetch;
    const r = await j(await handleJarvisApi(db as never, "/api/jarvis/browser/open", "POST",
      new URL("https://hub/x"), { url: "https://example.com" }, { fetchFn: down } as JarvisOpts));
    expect(r.ok).toBe(false);
    expect((r.alternative as { url: string }).url).toContain("example.com");
  });
});

describe("point 7: shown == spoken", () => {
  it("har intent me spoken bilkul reply", async () => {
    const db = new FakeD1(); const s = await newSection(db);
    for (const t of ["hello", "mera screen p kya show ho raha hai", "comedy video chalao", "aaj ki badi news batao"]) {
      const out = await runChatTurn(db as never, s, t, deps());
      expect(out.spoken).toBe(out.reply);
    }
  });
  it("page: pura jawab chunks me, chup truncation nahi; plan chat me nahi", () => {
    const html = jarvisPage("owner@example.com");
    expect(html).not.toContain("text.slice(0,retried?240:600)");
    expect(html).toContain("chunks");
    expect(html).toContain("speak(reply)");
    expect(html).toContain("speak(d.reply)");
    expect(html).not.toContain("speak('Plan taiyaar hai");
    expect(html).not.toContain("speak('Website theek ho gayi')");
    expect(html).toContain("/api/test/chat/finalize");
  });
  it("finalize: history me wahi final jawab jo dikha/bola", async () => {
    const db = new FakeD1(); const s = await newSection(db);
    await runChatTurn(db as never, s, "kuch bhi xyz", deps());
    const fin = await handleTestApi(db as never, "/api/test/chat/finalize", "POST", new URL("https://hub/x"),
      { section_id: s, reply: "LLM final jawab yahi hai" }, deps());
    expect(fin.status).toBe(200);
    const sec = await j(await handleTestApi(db as never, `/api/test/sections/${s}`, "GET", new URL("https://hub/x"), {}, deps()));
    const msgs = sec.messages as Array<{ role: string; text: string }>;
    expect(msgs[msgs.length - 1].text).toBe("LLM final jawab yahi hai");
  });
});

describe("point 8: naya kaam purane atke se upar", () => {
  it("concurrent: slow purana superseded, naya jawab history me, late overwrite nahi", async () => {
    const db = new FakeD1(); const s = await newSection(db);
    const slow = deps({ fetchFn: fakeFetch({ "slow.test": { body: PAGE, delayMs: 120 } }) });
    const oldP = runChatTurn(db as never, s, "https://slow.test/page scrape karo", slow);
    await new Promise((r) => setTimeout(r, 20));
    const fresh = await runChatTurn(db as never, s, "hello", deps());
    expect(fresh.reply).toContain("kya kaam hai");
    const old = await oldP;
    expect(old.superseded).toBe(true);
    const sec = await j(await handleTestApi(db as never, `/api/test/sections/${s}`, "GET", new URL("https://hub/x"), {}, deps()));
    const texts = (sec.messages as Array<{ text: string }>).map((m) => m.text).join(" | ");
    expect(texts).toContain("hello");
    expect(texts).not.toContain("scrape karo");
  });
  it("wahi text in-flight dobara: duplicate reaction, dusra run nahi", async () => {
    const db = new FakeD1(); const s = await newSection(db);
    const slow = deps({ fetchFn: fakeFetch({ "slow.test": { body: PAGE, delayMs: 100 } }) });
    const first = runChatTurn(db as never, s, "https://slow.test/page scrape karo", slow);
    await new Promise((r) => setTimeout(r, 20));
    const dup = await runChatTurn(db as never, s, "https://slow.test/page scrape karo", slow);
    expect(dup.duplicate).toBe(true);
    expect(dup.reply).toContain("duplicate nahi");
    await first;
  });
  it("website plan pending par train sawal hijack nahi, plan park raha", async () => {
    const db = new FakeD1(); const s = await newSection(db);
    await runChatTurn(db as never, s, "website banao chai dukaan ke liye", deps());
    const train = await runChatTurn(db as never, s, "Purnea se Patna ka train dekho kal kitne baje hai", deps());
    expect(train.intent).toBe("train_info");
    expect(train.memory.websitePlan?.title).toContain("chai");
    const built = await runChatTurn(db as never, s, "plan theek hai banao, menu chai 20", deps());
    expect(built.intent).toBe("website");
    expect(built.siteId).toBeTruthy();
  });
  it("pending queue: naya park purane ko gayab nahi karta, resume ek-ek uthata hai", async () => {
    const db = new FakeD1(); const s = await newSection(db);
    await runChatTurn(db as never, s, "OTP aayega Flow99 ke liye", deps());
    const pay = await runChatTurn(db as never, s, "UPI se paisa bhejo, payment karo", deps());
    expect(pay.pending?.reason).toBe("payment_human_only");
    expect(pay.memory.parked?.some((p) => p.label.includes("OTP"))).toBe(true);
    const r1 = await runChatTurn(db as never, s, "wahi kaam continue karo", deps());
    expect(r1.reply).toContain("paisa");
    const r2 = await runChatTurn(db as never, s, "wahi kaam continue karo", deps());
    expect(r2.reply).toContain("OTP");
  });
  it("page send guard: block nahi, abort+preempt", () => {
    const html = jarvisPage("owner@example.com");
    expect(html).not.toContain("if(sending)return");
    expect(html).toContain("sendCtrl.abort()");
    expect(html).toContain("naya kaam upar");
  });
});

describe("point 9: live-info source hamesha, scraped vs grounded saaf", () => {
  it("train: slots + scraped label + NTES alternative, grounded dawa nahi", async () => {
    const db = new FakeD1(); const s = await newSection(db);
    const out = await runChatTurn(db as never, s, "Purnea se Patna ka train dekho kl kitne baze hai", deps());
    expect(out.intent).toBe("train_info");
    expect(out.slots).toMatchObject({ from: "purnea", to: "patna", date: "kal" });
    expect(out.source?.kind).toBe("scraped");
    expect(out.reply).toContain("grounded");
    expect(out.reply).toContain("guess nahi");
    expect(out.alternative?.url).toContain("indianrail");
    expect(out.spoken).toBe(out.reply);
  });
  it("live_info + news source label", async () => {
    const db = new FakeD1(); const s = await newSection(db);
    const ddg = JSON.stringify({ AbstractText: "Chai garam peya hai.", AbstractURL: "https://example.test/chai", Heading: "Chai", RelatedTopics: [] });
    const d = deps({ fetchFn: fakeFetch({ "api.duckduckgo.com": { body: ddg }, "example.test/chai": { body: PAGE }, "bbci.co.uk": { body: "<html><title>BBC</title><body>Khabar</body></html>" } }) });
    const li = await runChatTurn(db as never, s, "chai ke baare me batao", d);
    expect(li.source?.kind).toBe("scraped");
    expect(li.reply).toContain("scraped snippets hain, AI Mode/grounded jawab nahi");
    const news = await runChatTurn(db as never, s, "aaj ki badi news batao", d);
    expect(news.source?.kind).toBe("scraped");
    expect(news.reply).toContain("scraped RSS");
    expect(news.reply).not.toContain("http");
  });
  it("ask model jawab: source=model, live nahi; research scraped label", async () => {
    const db = new FakeD1();
    const gemini = (async () => new Response(JSON.stringify({
      candidates: [{ content: { parts: [{ text: "Jawab" }] } }],
    }), { status: 200 })) as unknown as typeof fetch;
    const ask = await j(await handleJarvisApi(db as never, "/api/jarvis/ask", "POST", new URL("https://hub/x"),
      { text: "sawal" }, { geminiKey: "g-not-real", fetchFn: gemini } as JarvisOpts));
    expect((ask.source as { kind: string }).kind).toBe("model");
    expect((ask.source as { label: string }).label).toContain("live source");
    const res = await j(await handleJarvisApi(db as never, "/api/jarvis/research", "POST", new URL("https://hub/x"),
      { topic: "chai", urls: ["https://example.test/chai"] },
      { fetchFn: fakeFetch({ "example.test": { body: PAGE } }) } as JarvisOpts));
    expect((res.source as { kind: string }).kind).toBe("scraped");
    expect(String(res.report)).toContain("grounded jawab nahi");
  });
});

describe("point 10: intent fidelity + slot/context yaad", () => {
  it("extractSlots route/date/topic/service/state", () => {
    expect(extractSlots("Purnea se Patna kal")).toMatchObject({ from: "purnea", to: "patna", date: "kal" });
    expect(extractSlots("comdy video chalao").topic).toBe("comedy video");
    expect(extractSlots("bihar caste certificate")).toMatchObject({ service: "caste", state: "bihar" });
    expect(classifyIntent("train ticket book karo").intent).toBe("booking");
    expect(classifyIntent("Purnea se Patna train kitne baje").intent).toBe("train_info");
  });
  it("follow-up 'jo bole the' aakhri kaam uthata hai, detail dobara nahi", async () => {
    const db = new FakeD1(); const s = await newSection(db);
    await runChatTurn(db as never, s, "comedy video chalao", deps());
    const again = await runChatTurn(db as never, s, "jo bole the", deps());
    expect(again.intent).toBe("media_play");
    expect(again.alternative?.url).toContain("comedy");
    expect(again.reply).not.toContain("detail");
  });
  it("booking/cafe bole slots yaad, sirf adhoora poochha", async () => {
    const db = new FakeD1(); const s = await newSection(db);
    const b = await runChatTurn(db as never, s, "Purnea se Patna train ticket book karo kal", deps());
    expect(b.reply).toContain("purnea");
    expect(b.reply).toContain("patna");
    expect(b.reply).toContain("Details pure hain");
    const c = await runChatTurn(db as never, s, "cafe se bihar caste certificate banana hai", deps());
    expect(c.reply).toContain("caste");
    expect(c.reply).toContain("bihar");
    expect(c.reply).not.toContain("Bas ye bataiye");
  });
});

describe("point 11: subagent asal kaam — baantna, parallel, Keeper, Supervisor, Checker", () => {
  it("subtasks + parallel overlap saboot + Checker pass + live logs", async () => {
    const db = new FakeD1(); const s = await newSection(db);
    await runChatTurn(db as never, s, "Flow99 login karo https://example.test/login", deps());
    const slow = deps({ fetchFn: fakeFetch({ "example.test": { body: PAGE, delayMs: 60 } }) });
    const res = await j(await handleTestApi(db as never, "/api/test/team", "POST", new URL("https://hub/x"),
      { section_id: s, task: "team research karke compare karo https://example.test/page" }, slow));
    expect((res.subtasks as unknown[]).length).toBe(3);
    expect((res.parallel as { overlapped: boolean }).overlapped).toBe(true);
    expect((res.checker as { ok: boolean }).ok).toBe(true);
    const results = res.results as Array<{ worker: string; ok: boolean; output: string }>;
    expect(results.find((r) => r.worker === "Keeper")?.output).toContain("Flow99");
    expect(results.find((r) => r.worker === "Research")?.output).toContain("Test Page");
    const live = await getLiveView(db as never, s);
    const logText = live.logs.map((l) => `[${l.actor}] ${l.detail}`).join("\n");
    expect(logText).toContain("Kaam baanta");
    expect(logText).toContain("Jaanch:");
    expect(logText).toContain("Parallel saboot");
    for (const a of ["Planner", "Research", "Browser", "Keeper", "Supervisor", "Checker"])
      expect(live.agents.find((x) => x.agent === a)?.status, a).toBe("done");
  });
  it("Checker fail-string/ready output ko pass nahi karta", () => {
    const v = verifyWorkerResults([
      { worker: "Research", ok: true, output: "Research fail: network", ms: 1 },
      { worker: "Browser", ok: true, output: "Browser ready hai — URL mile to page khol ke check karunga.", ms: 1 },
      { worker: "Keeper", ok: true, output: "Context yaad hai: site=Flow99 — dobara nahi poochha.", ms: 1 },
    ], { facts: [], site: "Flow99" }, "task https://example.test/page");
    expect(v.ok).toBe(false);
    expect(v.checks.filter((c) => !c.ok).map((c) => c.worker)).toEqual(["Research", "Browser"]);
  });
  it("dead page: worker asal fail, summary park — safal dawa nahi", async () => {
    const db = new FakeD1(); const s = await newSection(db);
    const out = await runChatTurn(db as never, s, "team research karo https://dead.test/page", deps());
    expect(out.team?.find((r) => r.worker === "Research")?.ok).toBe(false);
    expect(out.reply).toContain("park");
    expect(out.checker?.ok).toBe(false);
  });
  it("quota par Supervisor retry nahi (attempts=1), timeout par retry recover", async () => {
    const db = new FakeD1(); const s = await newSection(db);
    const q = await runChatTurn(db as never, s, "team research karo", deps({ failMode: "quota" }));
    expect(q.team?.find((r) => r.worker === "Research")?.attempts).toBe(1);
    expect(q.pending?.reason).toContain("quota");
    const t = await runChatTurn(db as never, s, "team research karo", deps({ failMode: "timeout", workerTimeoutMs: 50 }));
    const research = t.team?.find((r) => r.worker === "Research");
    expect(research?.ok).toBe(true);
    expect(research?.recovered).toBe(true);
    expect(research?.attempts).toBe(2);
  });
  it("website team me Builder asal html+score, page live view logs dikhata hai", async () => {
    const db = new FakeD1(); const s = await newSection(db);
    const res = await j(await handleTestApi(db as never, "/api/test/team", "POST", new URL("https://hub/x"),
      { section_id: s, task: "team website banao chai dukaan" }, deps()));
    const results = res.results as Array<{ worker: string; output: string }>;
    expect(results.find((r) => r.worker === "Builder")?.output).toContain("quality check");
    const html = jarvisPage("owner@example.com");
    expect(html).toContain("teamLive");
    expect(html).toContain("renderLive");
    expect(html).toContain("backend logs");
    expect(html).toContain("Park queue");
  });
});
