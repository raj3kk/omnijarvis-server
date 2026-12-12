/**
 * web-jarvis.test.ts — hub v75 pura APK workflow web me (parity).
 * Har section ka asal CRUD/flow, phone-only label, voice/model sach,
 * OTP redact, paisa/captcha gate — mock ko asal nahi.
 */
import { describe, expect, it } from "vitest";
import { FakeD1 } from "./fake-d1";
import {
  askLlm, classifyTriage, handleJarvisApi, jarvisPage, makeCaption,
  WEB_KINDS, type JarvisOpts,
} from "../src/web-jarvis";
import { handleRequest, type Env } from "../src/hub";

const call = (db: FakeD1, path: string, method = "GET", body: Record<string, unknown> = {}, opts: JarvisOpts = {}) => {
  const u = new URL(`https://hub${path}`);
  return handleJarvisApi(db as never, u.pathname, method, u, body, opts);
};
const j = async (r: Response) => (await r.json()) as Record<string, never>;

describe("web jarvis CRUD har kind", () => {
  it("goal/tracking/feed/idea/library/memory/people/trained/space add-list-update-delete", async () => {
    const db = new FakeD1();
    for (const kind of ["goal", "tracking", "feed", "idea", "library", "memory", "people", "trained", "space"]) {
      const add = await j(await call(db, "/api/jarvis/items", "POST", { kind, title: `${kind} ek`, body: "detail kyun ke saath" }));
      expect(add.ok).toBe(true);
      const list = await j(await call(db, `/api/jarvis/items?kind=${kind}`));
      expect((list.items as unknown[]).length).toBe(1);
      const id = (list.items as Array<{ id: string }>)[0].id;
      expect((await j(await call(db, "/api/jarvis/items/update", "POST", { id, title: "badla", body: "naya", status: "done" }))).ok).toBe(true);
      expect((await j(await call(db, "/api/jarvis/items/delete", "POST", { id }))).ok).toBe(true);
      expect(((await j(await call(db, `/api/jarvis/items?kind=${kind}`))).items as unknown[]).length).toBe(0);
    }
    expect((await call(db, "/api/jarvis/items?kind=galat")).status).toBe(400);
    expect(WEB_KINDS.length).toBe(18);
  });
  it("automation run-now history + phone trigger sach", async () => {
    const db = new FakeD1();
    const add = await j(await call(db, "/api/jarvis/items", "POST",
      { kind: "automation", title: "Subah brief", body: "news saar", meta: "time 8am" }));
    const id = (add.item as { id: string }).id;
    const run = await j(await call(db, "/api/jarvis/automation/run", "POST", { id }));
    expect(run.ok).toBe(true);
    expect((run.run as { body: string }).body).toContain("phone par chalega");
    expect(((await j(await call(db, "/api/jarvis/items?kind=automation_run"))).items as unknown[]).length).toBe(1);
  });
  it("backup export/import round-trip, galat kind skip", async () => {
    const db = new FakeD1();
    await call(db, "/api/jarvis/items", "POST", { kind: "goal", title: "G1", body: "b" });
    const bak = await j(await call(db, "/api/jarvis/backup"));
    expect(bak.count).toBe(1);
    const db2 = new FakeD1();
    const imp = await j(await call(db2, "/api/jarvis/backup/import", "POST",
      { items: [...(bak.items as unknown[]), { kind: "galat", title: "x" }] }));
    expect(imp.imported).toBe(1);
  });
});

describe("cafe/common/triage/creator", () => {
  it("cafe case checklist OTP/in-person pehle, paisa human", async () => {
    const db = new FakeD1();
    const cat = await j(await call(db, "/api/jarvis/cafe"));
    expect((cat.services as unknown[]).length).toBe(10);
    const r = await j(await call(db, "/api/jarvis/cafe/case", "POST", { service: "passport", details: "Bihar se" }));
    const text = (r.checklist as string[]).join("\n");
    expect(text).toContain("OTP aayega");
    expect(text).toContain("In-person");
    expect(text).toContain("paisa nahi bhejta");
  });
  it("common case payment-gate, fake booking nahi", async () => {
    const db = new FakeD1();
    const r = await j(await call(db, "/api/jarvis/common/case", "POST", { type: "train", details: "Patna se Delhi kal" }));
    expect((r.steps as string[]).join("\n")).toContain("fake booking kabhi nahi");
    const v = await j(await call(db, "/api/jarvis/common/case", "POST", { type: "vehicle", details: "BR01" }));
    expect((v.steps as string[]).join("\n")).toContain("masked");
  });
  it("triage OTP value store nahi, category sahi", async () => {
    const db = new FakeD1();
    const r = await j(await call(db, "/api/jarvis/triage", "POST", { text: "Your OTP is 482913 do not share" }));
    expect((r.triage as { category: string }).category).toBe("otp");
    expect(JSON.stringify(r)).not.toContain("482913");
    const items = await j(await call(db, "/api/jarvis/items?kind=triage"));
    expect(JSON.stringify(items)).not.toContain("482913");
    expect(classifyTriage("50% off sale offer").category).toBe("promo/spam");
    expect(classifyTriage("UPI debited Rs 500").category).toBe("paisa");
  });
  it("creator caption template label ke saath", async () => {
    const c = makeCaption("chai dukaan", "instagram");
    expect(c.caption).toContain("chai dukaan");
    expect(c.hashtags).toContain("#Reels");
    const db = new FakeD1();
    const r = await j(await call(db, "/api/jarvis/creator", "POST", { topic: "chai", platform: "youtube" }));
    expect(String(r.note)).toContain("Template");
  });
});

describe("model/voice sach + page", () => {
  it("status: model/voice/phone-only sach, key value kabhi nahi", async () => {
    const db = new FakeD1();
    const s = await j(await call(db, "/api/jarvis/status"));
    expect(JSON.stringify(s)).toContain("Swara NAHI");
    expect(JSON.stringify(s)).toContain("gemini-3.5-flash-lite");
    expect((s.phone_only as string[]).join(" ")).toContain("Shizuku");
    expect((s.model as { groq_key_set: boolean }).groq_key_set).toBe(false);
  });
  it("ask bina key saaf mana, key ke saath asal Groq jawab", async () => {
    const no = await askLlm("kuch batao", {});
    expect(no.ok).toBe(false);
    expect(no.reason).toContain("guess nahi");
    const fakeFetch = (async () => new Response(JSON.stringify({
      choices: [{ message: { content: "Haan bhai, ye raha jawab." } }],
    }), { status: 200 })) as typeof fetch;
    const yes = await askLlm("kuch batao", { groqKey: "test-key-not-real", fetchFn: fakeFetch });
    expect(yes.ok).toBe(true);
    expect(yes.model).toContain("gpt-oss-120b");
    expect(JSON.stringify(yes)).not.toContain("test-key-not-real");
  });
  it("page me har section + TTS/STT/HUD/lite/phone-only label", () => {
    const html = jarvisPage("owner@example.com");
    for (const w of ["Jarvis Home", "Command", "Subagent Team", "Jarvis Cafe", "Common Services",
      "Website Builder", "Scraping", "Triage", "Creator", "Skills", "Logs", "Backup",
      "speechSynthesis", "SpeechRecognition", "Swara nahi", "phone-only", "HUD", "Lite mode",
      "First-run", "MCP", "auto-start kabhi nahi"]) expect(html).toContain(w);
  });
  it("page JS syntax sahi hai (browser me chalega)", () => {
    const html = jarvisPage("owner@example.com");
    const script = html.split("<script>")[1].split("</script>")[0];
    expect(() => new Function(script)).not.toThrow();
  });
  it("skills catalogue asal D1 rows + search", async () => {
    const db = new FakeD1();
    await db.prepare("INSERT INTO skill_catalog (id, name, description, manifest, category, tier, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .bind("s1", "News Skill", "khabar lata hai", "{}", "daily", "free", 1).run();
    const r = await j(await call(db, "/api/jarvis/skills?q=news"));
    expect(r.count).toBe(1);
    expect(r.total).toBe(1);
  });
  it("hub gate: /jarvis bina session 302, /api/jarvis bina auth 404", async () => {
    const db = new FakeD1();
    const env = { DB: db } as unknown as Env;
    const page = await handleRequest(new Request("https://hub/jarvis"), env);
    expect(page.status).toBe(302);
    const api = await handleRequest(new Request("https://hub/api/jarvis/status"), env);
    expect(api.status).toBe(404);
  });
});
