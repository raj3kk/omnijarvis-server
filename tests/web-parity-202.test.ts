/**
 * web-parity-202.test.ts — 2.0.2 bug batch web/server parity.
 * Point 1 LLM timeout/retry/fallback/cancel, 2 tap/workflow verify,
 * 3 speak fail fallback, 4 mic auto-start rule, 5 launch/tab restore.
 */
import { describe, expect, it } from "vitest";
import { FakeD1 } from "./fake-d1";
import { askLlm, handleJarvisApi, jarvisPage, type JarvisOpts } from "../src/web-jarvis";
import { openBrowserPage, pageFingerprint } from "../src/web-gap";

const call = (db: FakeD1, path: string, body: Record<string, unknown> = {}, opts: JarvisOpts = {}) => {
  const u = new URL(`https://hub${path}`);
  return handleJarvisApi(db as never, u.pathname, "POST", u, body, opts);
};
const j = async (r: Response) => (await r.json()) as Record<string, never>;

/** Signal abort par hi reject hone wala hung fetch. */
const hangFetch = (seen: string[]) =>
  ((_url: string, init?: RequestInit) => {
    seen.push(String(_url));
    return new Promise((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () =>
        reject(Object.assign(new Error("aborted"), { name: "AbortError" })));
    });
  }) as unknown as typeof fetch;

const geminiReply = (text: string) => new Response(JSON.stringify({
  candidates: [{ content: { parts: [{ text }] } }],
}), { status: 200 });

describe("point 1: LLM timeout / fallback / cancel", () => {
  it("pehla model hang -> timeout par agla model jawab deta hai, label sahi", async () => {
    const seen: string[] = [];
    const ff = (async (url: string, init?: RequestInit) => {
      seen.push(String(url));
      if (String(url).includes("gemini-3.5")) return hangFetch([])(url, init);
      return geminiReply("3.1 se jawab");
    }) as unknown as typeof fetch;
    const t0 = Date.now();
    const r = await askLlm("sawal", {
      geminiKey: "g-not-real", geminiKeySource: "BYOK (aapki Admin me saved key)",
      fetchFn: ff, llmLegTimeoutMs: 40, llmTotalTimeoutMs: 2000,
    });
    expect(r.ok).toBe(true);
    expect(r.model).toBe("Gemini gemini-3.1-flash-lite");
    expect(r.key_source).toContain("BYOK");
    expect(r.tried[0].status).toContain("timeout 40ms");
    expect(Date.now() - t0).toBeLessThan(1500);
    expect(JSON.stringify(r)).not.toContain("g-not-real");
  });

  it("saare leg hang -> kul budget me saaf mana, jawab atka nahi", async () => {
    const seen: string[] = [];
    const t0 = Date.now();
    const r = await askLlm("sawal", {
      geminiKey: "g-not-real", groqKey: "q-not-real",
      fetchFn: hangFetch(seen), llmLegTimeoutMs: 30, llmTotalTimeoutMs: 55,
    });
    expect(r.ok).toBe(false);
    expect(r.reason).toContain("guess nahi");
    expect(r.tried.map((t) => t.status).join(" ")).toContain("timeout");
    expect(Date.now() - t0).toBeLessThan(1500);
  });

  it("cancel -> chain wahi rukti hai, agla model call nahi hota", async () => {
    const seen: string[] = [];
    const ctrl = new AbortController();
    const p = askLlm("sawal", {
      geminiKey: "g-not-real", groqKey: "q-not-real",
      fetchFn: hangFetch(seen), signal: ctrl.signal,
      llmLegTimeoutMs: 5000, llmTotalTimeoutMs: 10000,
    });
    setTimeout(() => ctrl.abort(), 20);
    const r = await p;
    expect(r.ok).toBe(false);
    expect(r.cancelled).toBe(true);
    expect(r.reason).toContain("cancel");
    expect(seen.length).toBe(1);
  });
});

describe("point 2: browser verify asal saboot se", () => {
  const PAGE = (t: string) =>
    `<html><head><title>${t}</title></head><body><h1>${t}</h1></body></html>`;

  it("page timeout bounded, purana screen note", async () => {
    const seen: string[] = [];
    const r = await openBrowserPage("https://example.com", {
      fetchFn: hangFetch(seen), timeoutMs: 30,
    });
    expect(r.ok).toBe(false);
    expect(r.error).toContain("Timeout 30ms");
    expect(r.error).toContain("loop nahi");
  });

  it("redirect final URL + fingerprint: same page same, badla page alag", async () => {
    const ff = (async () => {
      const res = new Response(PAGE("Final"), { status: 200 });
      Object.defineProperty(res, "url", { value: "https://example.com/final" });
      return res;
    }) as unknown as typeof fetch;
    const r = await openBrowserPage("https://example.com/start", { fetchFn: ff });
    expect(r.url).toBe("https://example.com/final");
    expect(r.requestedUrl).toBe("https://example.com/start");
    expect(r.fingerprint).toBe(pageFingerprint(r.url, "Final", r.text ?? ""));
    expect(pageFingerprint("https://x", "A", "ek")).not.toBe(
      pageFingerprint("https://x", "B", "do"));
  });

  it("fail par tab overwrite/naya tab nahi; same fingerprint = screen nahi badla", async () => {
    const db = new FakeD1();
    const okFetch = (async () => new Response(PAGE("Ek"), { status: 200 })) as unknown as typeof fetch;
    const first = await j(await call(db, "/api/jarvis/browser/open",
      { url: "https://example.com" }, { fetchFn: okFetch }));
    expect(first.ok).toBe(true);
    const fp = (first.page as { fingerprint: string }).fingerprint;

    const again = await j(await call(db, "/api/jarvis/browser/open",
      { url: "https://example.com", tab_id: first.tab_id, prev_fingerprint: fp },
      { fetchFn: okFetch }));
    expect(again.changed).toBe(false);
    expect(String(again.verify_note)).toContain("Screen nahi badla");
    expect(String(again.verify_note)).toContain("loop nahi");

    const downFetch = (async () => { throw new Error("down"); }) as unknown as typeof fetch;
    const fail = await j(await call(db, "/api/jarvis/browser/open",
      { url: "https://example.com/do", tab_id: first.tab_id }, { fetchFn: downFetch }));
    expect(fail.ok).toBe(false);
    expect(String(fail.session_note)).toContain("Network fail");
    const tabs = await j(await handleJarvisApi(db as never, "/api/jarvis/browser/tabs",
      "GET", new URL("https://hub/api/jarvis/browser/tabs"), {}, {}));
    const tabList = tabs.tabs as Array<{ meta: string }>;
    expect(tabList.length).toBe(1);
    expect(tabList[0].meta).toBe("https://example.com");
  });
});

describe("point 3/4/5: page guards", () => {
  const html = jarvisPage("owner@example.com");
  it("dono script parse hote hain", () => {
    const scripts = html.split("<script>").slice(1).map((x) => x.split("</script>")[0]);
    expect(scripts.length).toBe(2);
    for (const sc of scripts) expect(() => new Function(sc)).not.toThrow();
  });
  it("speak fail: bounded ek retry + chat jawab note, silent nahi", () => {
    expect(html).toContain("voiceNote");
    expect(html).toContain("u.onerror");
    expect(html).toContain("Bolna fail");
    expect(html).toContain("jawab chat me upar hai");
    expect(html).toContain("onvoiceschanged");
  });
  it("mic: sirf button, toggle band, background par band, restore nahi", () => {
    expect(html).toContain("micRec");
    expect(html).toContain("visibilitychange");
    expect(html).toContain("pagehide");
    expect(html).toContain("Mic permission band hai");
    // rec.start sirf mic button handler ke andar ek jagah
    expect(html.split("rec.start()").length - 1).toBe(1);
    expect(html).not.toContain("jarvis-mic");
  });
  it("launch/tab restore: galat hash blank nahi, section/tab state wapas, duplicate send nahi", () => {
    expect(html).toContain("if(!LABELS[i])i=0");
    expect(html).toContain("jarvis-cur-sec");
    // Addendum point 8: send block nahi — naya kaam abort+preempt,
    // wahi text duplicate guard. Purana if(sending)return hata.
    expect(html).toContain("sendCtrl.abort()");
    expect(html).toContain("duplicate nahi chalega");
    expect(html).toContain("document.hidden");
    expect(html).toContain("prev_fingerprint");
    expect(html).toContain("purana screen waisa hi hai");
    expect(html).toContain("45s timeout");
  });
});
