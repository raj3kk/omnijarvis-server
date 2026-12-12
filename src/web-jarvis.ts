/**
 * Web Jarvis — pura APK workflow mechanism web me (hub v75,
 * user order 2026-12-12 18:18/18:20 IST: "PURA APK hi web banao").
 *
 * /test console sirf workflow-test tha; ye /jarvis full app hai:
 * Home, Command chat sections, HUD panel, Trained, Automation,
 * Cafe, Common-services, Subagent team + Live View, Memory UI,
 * Goals/Tracking/Feed/Ideas/Library, Spaces, Creator, MCP, Logs,
 * Website builder, Scraping, Triage, People, Skills, Backup,
 * First-run, Self-update, Admin/Billing links — sab ek jagah.
 * Chat/team/logs/website/scraping engine test-console.ts se reuse
 * (wahi rules: chat=bola hua, discuss logs me, hijack guard).
 *
 * Sach saaf: Accessibility, Shizuku, HUD overlay dusre apps par,
 * asal notifications/call/battery phone-only hain — page par label
 * hai, mock ko asal nahi dikhaya. Bolna browser TTS hai (Swara
 * nahi), sunna browser SpeechRecognition (manual button, auto-start
 * kabhi nahi). Model: workflow deterministic; aam sawal par hub me
 * FOUNDER_GROQ_KEY set ho to Groq openai/gpt-oss-120b asal jawab,
 * na ho to saaf mana — fake jawab kabhi nahi. Paisa/OTP human,
 * captcha auto-solve kabhi nahi, OTP value store/log nahi.
 */
import type { D1Like } from "./db";
import { ensureTestTables, redactSecrets, scrapeUrl } from "./test-console";
import { lookupPrepare, makePdf, MCP_TOOLS, openBrowserPage, recallSearch, safeCalc, skillExecutor, skillManaReason, summarizeText } from "./web-gap";

export const WEB_KINDS = [
  "goal", "tracking", "feed", "idea", "library", "memory", "people",
  "automation", "automation_run", "trained", "space", "creator",
  "cafe_case", "common_case", "triage",
  "browser_tab", "browser_history", "research",
] as const;
export type WebKind = (typeof WEB_KINDS)[number];

const uid = (p: string) => `${p}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 9)}`;
const json = (o: unknown, status = 200) =>
  new Response(JSON.stringify(o), { status, headers: { "Content-Type": "application/json" } });
const clean = (v: unknown, max = 2000) => redactSecrets(String(v ?? "")).slice(0, max);

export async function ensureWebTables(db: D1Like): Promise<void> {
  await db.prepare(
    "CREATE TABLE IF NOT EXISTS web_items (id TEXT PRIMARY KEY, kind TEXT, title TEXT, body TEXT, status TEXT, meta TEXT, created_at INTEGER, updated_at INTEGER)",
  ).bind().run();
}

export interface JarvisOpts { groqKey?: string; fetchFn?: typeof fetch }

async function listItems(db: D1Like, kind: string) {
  const r = await db.prepare(
    "SELECT id, kind, title, body, status, meta, created_at, updated_at FROM web_items WHERE kind = ? ORDER BY created_at DESC LIMIT 200",
  ).bind(kind).all();
  return (r.results ?? []) as Array<Record<string, unknown>>;
}

async function addItem(db: D1Like, kind: string, title: string, body: string, status: string, meta = "") {
  const id = uid(kind.slice(0, 4));
  const t = Date.now();
  await db.prepare(
    "INSERT INTO web_items (id, kind, title, body, status, meta, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
  ).bind(id, kind, clean(title, 300), clean(body, 4000), clean(status, 60) || "open", clean(meta, 1000), t, t).run();
  return { id, kind, title: clean(title, 300), body: clean(body, 4000), status: clean(status, 60) || "open", meta: clean(meta, 1000), created_at: t, updated_at: t };
}

/** Cafe service catalogue — all-India pattern, OTP/in-person pehle batana. */
export const CAFE_SERVICES = [
  { id: "caste", name: "Caste certificate (jati praman patra)", docs: "Aadhaar, photo, parivar ka purana certificate/ration card", otp: true, inPerson: false },
  { id: "income", name: "Income certificate (aay praman patra)", docs: "Aadhaar, photo, aay ka saboot", otp: true, inPerson: false },
  { id: "residence", name: "Residence/domicile certificate", docs: "Aadhaar, photo, bijli bill/voter id", otp: true, inPerson: false },
  { id: "scholarship", name: "Scholarship (NSP/state)", docs: "Marksheet, bank passbook, caste/income certificate, photo", otp: true, inPerson: false },
  { id: "passport", name: "Passport apply/renew", docs: "Aadhaar, janm saboot, address saboot", otp: true, inPerson: true },
  { id: "driving-licence", name: "Driving licence (learner/permanent)", docs: "Aadhaar, photo, learner licence (permanent ke liye)", otp: true, inPerson: true },
  { id: "pan", name: "PAN card naya/correction", docs: "Aadhaar, photo, signature", otp: true, inPerson: false },
  { id: "voter", name: "Voter ID naya/correction", docs: "Aadhaar, photo, address saboot", otp: true, inPerson: false },
  { id: "ration", name: "Ration card", docs: "Parivar ke Aadhaar, photo, income saboot", otp: true, inPerson: false },
  { id: "exam-form", name: "Exam/job form bharna", docs: "Photo, signature, marksheet, certificate", otp: true, inPerson: false },
] as const;

export const COMMON_TYPES = [
  { id: "train", name: "Train ticket / PNR track", gate: "Booking payment-gate tak taiyaar, paisa human" },
  { id: "flight", name: "Flight ticket", gate: "Payment-gate tak, paisa human" },
  { id: "bus", name: "Bus ticket", gate: "Payment-gate tak, paisa human" },
  { id: "hotel", name: "Hotel booking", gate: "Payment-gate tak, paisa human" },
  { id: "shopping", name: "Shopping compare", gate: "Order/payment human" },
  { id: "vehicle", name: "Vehicle detail number se", gate: "Sirf masked owner info, pura personal data nahi" },
  { id: "result", name: "Exam result", gate: "Roll number human dega, OTP nahi" },
  { id: "jobs", name: "Jobs dhoondhna", gate: "Apply human confirm karega" },
  { id: "nearby", name: "Nearby places", gate: "Location browser se, permission human" },
  { id: "daily-money", name: "Daily money / kharcha", gate: "Paisa bhejna kabhi nahi, sirf hisaab" },
] as const;

/** Triage: paste kiya notification text classify; OTP value kabhi store nahi. */
export function classifyTriage(raw: string): { category: string; priority: string; action: string; redacted: string } {
  const t = raw.toLowerCase();
  const redacted = redactSecrets(raw).slice(0, 500);
  if (/(otp|verification code|one.time)/.test(t))
    return { category: "otp", priority: "high", action: "OTP hai — value kahin store/log nahi ki. Jahan manga hai wahi khud daaliye, kisi ko mat bataiye.", redacted };
  if (/(payment|upi|debited|credited|rs\.?|₹|transaction)/.test(t))
    return { category: "paisa", priority: "high", action: "Paisa wala message — amount khud check kijiye, Jarvis paisa nahi bhejta.", redacted };
  if (/(delivery|shipped|out for delivery|order)/.test(t))
    return { category: "delivery", priority: "medium", action: "Delivery update — Tracking me daal diya ja sakta hai.", redacted };
  if (/(meeting|call|reminder|appointment)/.test(t))
    return { category: "reminder", priority: "medium", action: "Reminder lagta hai — Goals/Tracking me note kar sakte hain.", redacted };
  if (/(offer|sale|discount|% off|win|lottery|prize)/.test(t))
    return { category: "promo/spam", priority: "low", action: "Promo/spam lagta hai — ignore karna sahi rahega, link mat kholiye.", redacted };
  return { category: "aam", priority: "low", action: "Aam message — khaas action nahi dikha.", redacted };
}

export function makeCaption(topic: string, platform: string): { caption: string; hashtags: string[] } {
  const base = clean(topic, 200) || "aaj ka kaam";
  const tags = ["#Jarvis", "#India", platform === "youtube" ? "#Shorts" : "#Reels", "#Hinglish"];
  return {
    caption: `${base} — pura kaam, bina ruke. Jarvis ke saath har step saaf: plan, kaam, saboot.`,
    hashtags: tags,
  };
}

/** Aam sawal ka asal LLM jawab — sirf hub founder Groq key se, warna saaf mana. */
export async function askLlm(text: string, opts: JarvisOpts): Promise<{ ok: boolean; reply?: string; model?: string; reason?: string }> {
  if (!opts.groqKey)
    return { ok: false, reason: "Web Jarvis me LLM key judi nahi hai (hub FOUNDER_GROQ_KEY set nahi) — isliye aam sawal ka jawab guess nahi karunga. Workflow wale kaam (website, scraping, news, team, cafe, booking-gate) bina LLM chalte hain." };
  const fetchFn = opts.fetchFn ?? fetch;
  try {
    const r = await fetchFn("https://api.groq.com/openai/v1/chat/completions", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${opts.groqKey}`,
        // Cloudflare edge bot-UA block (1010) guard — AGENTS.md rule.
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120.0 Safari/537.36",
      },
      body: JSON.stringify({
        model: "openai/gpt-oss-120b",
        messages: [
          { role: "system", content: "Tum Jarvis ho. Hinglish me natural human jaise jawab do. Sirf jawab/result bolo, process filler (ho raha hai, main soch raha hun) kabhi nahi. Paisa/OTP/captcha human ke haath — khud karne ka dawa kabhi nahi." },
          { role: "user", content: clean(text, 2000) },
        ],
        max_tokens: 600,
      }),
    });
    if (!r.ok) return { ok: false, reason: `LLM ne HTTP ${r.status} diya — jawab nahi bana, guess nahi karunga.` };
    const d = (await r.json()) as { choices?: Array<{ message?: { content?: string } }> };
    const reply = d.choices?.[0]?.message?.content?.trim();
    if (!reply) return { ok: false, reason: "LLM se khali jawab aaya — guess nahi karunga." };
    return { ok: true, reply: redactSecrets(reply).slice(0, 3000), model: "groq openai/gpt-oss-120b" };
  } catch (e) {
    return { ok: false, reason: `LLM network fail: ${e instanceof Error ? e.message : "unknown"}` };
  }
}

export async function handleJarvisApi(
  db: D1Like, path: string, method: string, url: URL,
  body: Record<string, unknown>, opts: JarvisOpts = {},
): Promise<Response> {
  await ensureWebTables(db);
  if (path === "/api/jarvis/status" && method === "GET") {
    const counts: Record<string, number> = {};
    for (const k of WEB_KINDS) counts[k] = (await listItems(db, k)).length;
    let skills = 0;
    try {
      const r = await db.prepare("SELECT id FROM skill_catalog ORDER BY created_at ASC LIMIT 500").bind().all();
      skills = (r.results ?? []).length;
    } catch { skills = 0; }
    return json({
      ok: true, counts, skills,
      model: {
        web_workflow: "deterministic engine (test-console) — quota-free, repeatable",
        web_llm: opts.groqKey ? "Groq openai/gpt-oss-120b (hub founder key set hai)" : "LLM key judi nahi — aam sawal par saaf mana, guess nahi",
        groq_key_set: !!opts.groqKey,
        apk: "BYOK Gemini gemini-3.5-flash-lite → gemini-3.1-flash-lite → Groq openai/gpt-oss-120b",
      },
      voice: {
        web_tts: "browser speechSynthesis (hi-IN voice mile to wahi) — Swara NAHI hai",
        web_stt: "browser SpeechRecognition (Chrome/Edge), manual button, auto-start kabhi nahi",
        apk: "Swara TTS (Edge hi-IN-SwaraNeural) + Android SpeechRecognizer mic",
      },
      phone_only: ["Accessibility actions", "Shizuku shell", "HUD overlay dusre apps par", "asal notifications/call", "battery/keep-alive", "app WebView sign-in/cookies", "AI Mode hidden browser"],
    });
  }
  if (path === "/api/jarvis/items" && method === "GET") {
    const kind = url.searchParams.get("kind") ?? "";
    if (!(WEB_KINDS as readonly string[]).includes(kind)) return json({ ok: false, error: "kind galat hai" }, 400);
    return json({ ok: true, items: await listItems(db, kind) });
  }
  if (path === "/api/jarvis/items" && method === "POST") {
    const kind = String(body.kind ?? "");
    if (!(WEB_KINDS as readonly string[]).includes(kind)) return json({ ok: false, error: "kind galat hai" }, 400);
    if (!String(body.title ?? "").trim()) return json({ ok: false, error: "title chahiye" }, 400);
    const item = await addItem(db, kind, String(body.title), String(body.body ?? ""), String(body.status ?? "open"), String(body.meta ?? ""));
    return json({ ok: true, item });
  }
  if (path === "/api/jarvis/items/update" && method === "POST") {
    const id = String(body.id ?? "");
    if (!id) return json({ ok: false, error: "id chahiye" }, 400);
    await db.prepare("UPDATE web_items SET title = ?, body = ?, status = ?, updated_at = ? WHERE id = ?")
      .bind(clean(body.title, 300), clean(body.body, 4000), clean(body.status, 60) || "open", Date.now(), id).run();
    return json({ ok: true });
  }
  if (path === "/api/jarvis/items/delete" && method === "POST") {
    const id = String(body.id ?? "");
    if (!id) return json({ ok: false, error: "id chahiye" }, 400);
    await db.prepare("DELETE FROM web_items WHERE id = ?").bind(id).run();
    return json({ ok: true });
  }
  if (path === "/api/jarvis/triage" && method === "POST") {
    const text = String(body.text ?? "");
    if (!text.trim()) return json({ ok: false, error: "text chahiye" }, 400);
    const r = classifyTriage(text);
    const item = await addItem(db, "triage", `${r.category} · ${r.priority}`, `${r.redacted}\n→ ${r.action}`, r.priority);
    return json({ ok: true, triage: r, item });
  }
  if (path === "/api/jarvis/creator" && method === "POST") {
    const c = makeCaption(String(body.topic ?? ""), String(body.platform ?? "instagram"));
    const item = await addItem(db, "creator", clean(body.topic, 200) || "caption", `${c.caption}\n${c.hashtags.join(" ")}`, "ready", String(body.platform ?? ""));
    return json({ ok: true, ...c, item, note: "Template-based caption hai (LLM nahi) — label saaf." });
  }
  if (path === "/api/jarvis/cafe" && method === "GET") return json({ ok: true, services: CAFE_SERVICES });
  if (path === "/api/jarvis/cafe/case" && method === "POST") {
    const svc = CAFE_SERVICES.find((s) => s.id === String(body.service ?? ""));
    if (!svc) return json({ ok: false, error: "service chuno" }, 400);
    const checklist = [
      `Documents taiyaar: ${svc.docs}`,
      svc.otp ? "OTP aayega — human khud daalega, Jarvis value store nahi karta" : "OTP nahi lagega",
      svc.inPerson ? "In-person jana padega (appointment/centre) — pehle se bata diya" : "Online ho sakta hai",
      "Fees/payment human karega — Jarvis paisa nahi bhejta",
      `Details: ${clean(body.details, 500) || "(abhi nahi di)"}`,
    ];
    const item = await addItem(db, "cafe_case", svc.name, checklist.join("\n"), "intake");
    return json({ ok: true, service: svc, checklist, item });
  }
  if (path === "/api/jarvis/common" && method === "GET") return json({ ok: true, types: COMMON_TYPES });
  if (path === "/api/jarvis/common/case" && method === "POST") {
    const ty = COMMON_TYPES.find((s) => s.id === String(body.type ?? ""));
    if (!ty) return json({ ok: false, error: "type chuno" }, 400);
    const steps = [
      `Kaam: ${ty.name}`,
      `Details: ${clean(body.details, 500) || "(details chahiye — kahan se kahan, tareekh, kitne log)"}`,
      `Gate: ${ty.gate}`,
      "Asal booking/order site par human confirm karega; Jarvis taiyaari + gate tak le jata hai, fake booking kabhi nahi dikhata.",
    ];
    const prep = lookupPrepare(ty.id, String(body.details ?? ""));
    steps.push(...prep.checks, `Gate sach: ${prep.gate}`,
      ...prep.officialLinks.map((l) => `Official: ${l.name} — ${l.url}`));
    const item = await addItem(db, "common_case", ty.name, steps.join("\n"), "prepare");
    return json({ ok: true, type: ty, steps, lookup: prep, item });
  }
  if (path === "/api/jarvis/skills" && method === "GET") {
    const q = (url.searchParams.get("q") ?? "").toLowerCase();
    try {
      const r = await db.prepare("SELECT id, name, description, category, tier FROM skill_catalog ORDER BY created_at ASC LIMIT 500").bind().all();
      const all = (r.results ?? []) as Array<Record<string, unknown>>;
      const skills = q ? all.filter((s) => JSON.stringify(s).toLowerCase().includes(q)) : all;
      return json({ ok: true, skills, count: skills.length, total: all.length });
    } catch {
      return json({ ok: true, skills: [], count: 0, total: 0, note: "skill_catalog table is environment me nahi hai" });
    }
  }
  if (path === "/api/jarvis/automation/run" && method === "POST") {
    const id = String(body.id ?? "");
    const autos = await listItems(db, "automation");
    const auto = autos.find((a) => a.id === id);
    if (!auto) return json({ ok: false, error: "automation nahi mila" }, 404);
    const run = await addItem(db, "automation_run", `Run: ${String(auto.title)}`,
      `Trigger: ${String(auto.meta || "manual")}\nKaam: ${String(auto.body || "")}\nNatija: web run record ho gaya. Asal phone trigger (place/WiFi/battery/notification) phone par chalega — web me uska mock nahi.`, "done");
    await db.prepare("UPDATE web_items SET status = ?, updated_at = ? WHERE id = ?").bind("last-run-done", Date.now(), id).run();
    return json({ ok: true, run });
  }
  if (path === "/api/jarvis/backup" && method === "GET") {
    const items: unknown[] = [];
    for (const k of WEB_KINDS) items.push(...(await listItems(db, k)));
    return json({ ok: true, exported_at: new Date().toISOString(), count: items.length, items });
  }
  if (path === "/api/jarvis/backup/import" && method === "POST") {
    const arr = Array.isArray(body.items) ? body.items : [];
    let imported = 0;
    for (const raw of arr.slice(0, 500)) {
      const it = raw as Record<string, unknown>;
      const kind = String(it.kind ?? "");
      if (!(WEB_KINDS as readonly string[]).includes(kind) || !String(it.title ?? "").trim()) continue;
      await addItem(db, kind, String(it.title), String(it.body ?? ""), String(it.status ?? "open"), String(it.meta ?? ""));
      imported++;
    }
    return json({ ok: true, imported });
  }
  if (path === "/api/jarvis/ask" && method === "POST") {
    const text = String(body.text ?? "");
    if (!text.trim()) return json({ ok: false, error: "text chahiye" }, 400);
    const ctx = clean(body.context, 1500);
    const r = await askLlm(ctx ? `Yaad se mila context:\n${ctx}\n\nSawal: ${text}` : text, opts);
    return json({ ok: r.ok, reply: r.reply, model: r.model, reason: r.reason });
  }
  // ---- v76 browser mechanism: tabs/history/click/type/login-context ----
  if (path === "/api/jarvis/browser/open" && method === "POST") {
    const urlIn = String(body.url ?? "");
    if (!urlIn.trim()) return json({ ok: false, error: "url chahiye" }, 400);
    const page = await openBrowserPage(urlIn, { fetchFn: opts.fetchFn });
    const host = (() => { try { return new URL(page.url).hostname; } catch { return page.url; } })();
    const context = page.captcha ? "captcha — human solve karega (SL-4)"
      : page.loginPage ? "login page — password/OTP human, context yaad hai credential nahi"
      : "page khula";
    let tabId = String(body.tab_id ?? "");
    if (tabId) {
      await db.prepare("UPDATE web_items SET title = ?, body = ?, status = ?, meta = ?, updated_at = ? WHERE id = ?")
        .bind(clean(page.title || host, 300), clean(`${page.url}\n${context}`, 1000), "active", clean(page.url, 500), Date.now(), tabId).run();
    } else {
      const tab = await addItem(db, "browser_tab", page.title || host, `${page.url}\n${context}`, "active", page.url);
      tabId = tab.id;
    }
    await addItem(db, "browser_history", page.title || host, page.url, page.ok ? "opened" : "failed", host);
    return json({
      ok: page.ok, page, tab_id: tabId, context,
      session_note: "Extract view me aapke cookies nahi jate (cookie naam hi, value discard). Iframe/naya tab aapke browser me khulta hai — login/session wahi rehta hai, yahi continuity hai.",
    });
  }
  if (path === "/api/jarvis/browser/form" && method === "POST") {
    const action = String(body.action ?? "");
    if (!action) return json({ ok: false, error: "form action chahiye" }, 400);
    const fields = (body.fields && typeof body.fields === "object" ? body.fields : {}) as Record<string, string>;
    const page = await openBrowserPage(action, { fetchFn: opts.fetchFn },
      { method: String(body.method ?? "get"), fields, confirm: body.confirm === true });
    if (page.ok) await addItem(db, "browser_history", page.title || "form submit", page.url, "form", "");
    return json({ ok: page.ok, page });
  }
  if (path === "/api/jarvis/browser/tabs" && method === "GET") {
    return json({ ok: true, tabs: await listItems(db, "browser_tab"), history: (await listItems(db, "browser_history")).slice(0, 50) });
  }
  // ---- v76 memory recall (token-rank; Qdrant semantic phone/hub-memory) ----
  if (path === "/api/jarvis/memory/search" && method === "POST") {
    const query = String(body.query ?? "");
    if (!query.trim()) return json({ ok: false, error: "query chahiye" }, 400);
    const pool = [
      ...(await listItems(db, "memory")), ...(await listItems(db, "trained")),
      ...(await listItems(db, "people")), ...(await listItems(db, "goal")),
    ];
    const hits = recallSearch(pool, query, 5).map((h) => ({
      id: h.item.id, kind: h.item.kind, title: h.item.title, body: h.item.body,
      score: h.score, matched: h.matched,
    }));
    return json({
      ok: true, hits,
      note: "Web recall token-rank search hai (title weight + phrase bonus). Asal semantic (Qdrant embedding) hub/phone memory me hai — web items usse jude nahi, dawa nahi.",
    });
  }
  // ---- v76 skill execute safe subset ----
  if (path === "/api/jarvis/skills/run" && method === "POST") {
    const skillId = String(body.skill_id ?? "");
    const input = String(body.input ?? "");
    let skill: Record<string, unknown> | undefined;
    try {
      const r = await db.prepare("SELECT id, name, description, category, tier FROM skill_catalog ORDER BY created_at ASC LIMIT 500").bind().all();
      skill = ((r.results ?? []) as Array<Record<string, unknown>>).find((s) => String(s.id) === skillId);
    } catch { skill = undefined; }
    if (!skill) return json({ ok: false, error: "skill catalogue me nahi mila" }, 404);
    const executor = skillExecutor(skill);
    if (!executor) return json({ ok: false, executed: false, skill, reason: skillManaReason(skill) });
    let output = "";
    if (executor === "caption") { const c = makeCaption(input || String(skill.name), "instagram"); output = `${c.caption}\n${c.hashtags.join(" ")}`; }
    else if (executor === "triage") { const t = classifyTriage(input); output = `${t.category} · ${t.priority}\n${t.action}`; }
    else if (executor === "cafe") {
      const svc = CAFE_SERVICES.find((s) => input.toLowerCase().includes(s.id)) ?? CAFE_SERVICES[0];
      output = `${svc.name}\nDocuments: ${svc.docs}\n${svc.otp ? "OTP human daalega" : "OTP nahi"}${svc.inPerson ? " · in-person jana padega" : ""}\nFees human.`;
    } else if (executor === "common") {
      const ty = COMMON_TYPES.find((s) => input.toLowerCase().includes(s.id)) ?? COMMON_TYPES[0];
      const prep = lookupPrepare(ty.id, input);
      output = [ty.name, ...prep.checks, prep.gate, ...prep.officialLinks.map((l) => `${l.name}: ${l.url}`)].join("\n");
    } else if (executor === "browser") {
      const urlIn = input.match(/https?:\/\/\S+/)?.[0] ?? input;
      const page = await openBrowserPage(urlIn, { fetchFn: opts.fetchFn });
      output = page.ok ? `${page.title}\n${(page.text ?? "").slice(0, 800)}` : `Browser fail: ${page.error}`;
    } else if (executor === "memory") {
      const pool = [...(await listItems(db, "memory")), ...(await listItems(db, "trained"))];
      const hits = recallSearch(pool, input, 5);
      output = hits.length ? hits.map((h) => `• ${String(h.item.title)}: ${String(h.item.body).slice(0, 200)}`).join("\n") : "Memory me is baare me kuch nahi mila.";
    } else if (executor === "calc") {
      const c = safeCalc(input);
      output = c.ok ? `${input} = ${c.value}` : `Hisaab fail: ${c.error}`;
    } else if (executor === "summarize") output = summarizeText(input);
    else if (executor === "logs") output = "Logs PDF taiyaar hai — Logs section se Export PDF dabao (asal PDF download hoga).";
    else if (executor === "website") output = `Website brief note ho gaya: ${clean(input, 300) || String(skill.name)} — Website section me Plan → Preview banao, public publish hosting+owner confirm gate hai.`;
    else if (executor === "research") output = `Research topic note: ${clean(input, 300)} — Research section se report banao (sources+citations ke saath).`;
    return json({ ok: true, executed: true, executor, skill, output: clean(output, 3000) });
  }
  // ---- v76 logs PDF export (asal PDF bytes) ----
  if (path === "/api/jarvis/logs.pdf" && method === "GET") {
    await ensureTestTables(db);
    const sectionId = url.searchParams.get("section_id") ?? "";
    const r = sectionId
      ? await db.prepare("SELECT section_id, actor, event, detail, created_at FROM test_logs WHERE section_id = ? ORDER BY created_at ASC LIMIT 1000").bind(sectionId).all()
      : await db.prepare("SELECT section_id, actor, event, detail, created_at FROM test_logs ORDER BY created_at ASC LIMIT 1000").bind().all();
    const rows = (r.results ?? []) as Array<Record<string, unknown>>;
    const lines = rows.map((l) =>
      `${new Date(Number(l.created_at)).toISOString()} [${String(l.actor)}] ${String(l.event)}: ${redactSecrets(String(l.detail ?? ""))}`);
    const pdf = makePdf(`Jarvis Logs — ${new Date().toISOString()} (${rows.length} lines)`, lines.length ? lines : ["(logs khali hain)"]);
    return new Response(pdf as unknown as BodyInit, {
      headers: { "Content-Type": "application/pdf", "Content-Disposition": "attachment; filename=jarvis-logs.pdf" },
    });
  }
  // ---- v76 deep research report ----
  if (path === "/api/jarvis/research" && method === "POST") {
    const topic = clean(body.topic, 300);
    if (!topic) return json({ ok: false, error: "topic chahiye" }, 400);
    const givenUrls = Array.isArray(body.urls) ? body.urls.map(String).slice(0, 5) : [];
    const fetchFn = opts.fetchFn ?? fetch;
    const sources: Array<{ url: string; title: string; excerpt: string }> = [];
    for (const u of givenUrls) {
      const sc = await scrapeUrl(u, { fetchFn });
      if (sc.ok) sources.push({ url: u, title: sc.title ?? u, excerpt: (sc.textPreview ?? "").slice(0, 600) });
    }
    if (!sources.length) {
      try {
        const w = await fetchFn(`https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(topic)}&format=json&srlimit=3`,
          { headers: { "User-Agent": "JarvisResearch/1.0 (owner web app)" } });
        const wd = (await w.json()) as { query?: { search?: Array<{ title: string; snippet: string }> } };
        for (const hit of wd.query?.search ?? []) {
          const pageUrl = `https://en.wikipedia.org/wiki/${encodeURIComponent(hit.title.replace(/ /g, "_"))}`;
          const sc = await scrapeUrl(pageUrl, { fetchFn });
          sources.push({ url: pageUrl, title: hit.title, excerpt: (sc.ok ? sc.textPreview ?? "" : hit.snippet.replace(/<[^>]+>/g, "")).slice(0, 600) });
        }
      } catch { /* source nahi mila — report me saaf */ }
    }
    let synthesis = "";
    if (sources.length && opts.groqKey) {
      const llm = await askLlm(
        `Topic: ${topic}\nSources:\n${sources.map((s, i) => `[${i + 1}] ${s.title}: ${s.excerpt}`).join("\n")}\nIn sources ke aadhar par Hinglish report likho: mukhya baatein, alag raay ho to woh, nishkarsh. Source number [1] jaise cite karo. Sources se bahar guess mat karo.`,
        opts);
      if (llm.ok) synthesis = llm.reply ?? "";
    }
    const report = [
      `# Deep Research: ${topic}`,
      synthesis ? `\n## Saar (LLM synthesis, sources par aadharit)\n${synthesis}` : "\n## Saar\nLLM synthesis nahi hua (key nahi ya fail) — neeche sources ke asal excerpt hain, guess nahi.",
      "\n## Sources",
      ...(sources.length ? sources.map((s, i) => `[${i + 1}] ${s.title} — ${s.url}\n${s.excerpt}`) : ["Koi source nahi mila — topic badal kar ya URL dekar dobara try karo."]),
      "\n## Seema\nReport inhi sources tak hai; paisa/OTP/captcha wala kaam isse nahi hota. AI Mode live search alag slice hai (GAP).",
    ].join("\n");
    const item = await addItem(db, "research", topic, report.slice(0, 4000), sources.length ? "done" : "no-source");
    return json({ ok: true, topic, sources: sources.map((s) => ({ url: s.url, title: s.title })), report, item });
  }
  // ---- v76 MCP tool call (hub safe tools, JSON-RPC) ----
  if (path === "/api/jarvis/mcp" && method === "POST") {
    const rpcId = body.id ?? null;
    const rpcMethod = String(body.method ?? "");
    if (rpcMethod === "tools/list")
      return json({ jsonrpc: "2.0", id: rpcId, result: { tools: MCP_TOOLS } });
    if (rpcMethod === "tools/call") {
      const params = (body.params ?? {}) as Record<string, unknown>;
      const name = String(params.name ?? "");
      const args = (params.arguments ?? {}) as Record<string, unknown>;
      const tool = MCP_TOOLS.find((t) => t.name === name);
      if (!tool) return json({ jsonrpc: "2.0", id: rpcId, error: { code: -32602, message: `tool nahi hai: ${name}` } });
      // Wahi handlers reuse — andar ka call, koi nakli raasta nahi.
      const route: Record<string, [string, Record<string, unknown>]> = {
        "jarvis.browser_open": ["/api/jarvis/browser/open", { url: args.url }],
        "jarvis.memory_search": ["/api/jarvis/memory/search", { query: args.query }],
        "jarvis.skill_run": ["/api/jarvis/skills/run", { skill_id: args.skill_id, input: args.input }],
        "jarvis.triage": ["/api/jarvis/triage", { text: args.text }],
        "jarvis.caption": ["/api/jarvis/creator", { topic: args.topic }],
        "jarvis.cafe_case": ["/api/jarvis/cafe/case", { service: args.service, details: args.details }],
        "jarvis.lookup_prepare": ["/api/jarvis/common/case", { type: args.type, details: args.details }],
        "jarvis.research": ["/api/jarvis/research", { topic: args.topic }],
      };
      if (name === "jarvis.calc") {
        const c = safeCalc(String(args.expr ?? ""));
        return json({ jsonrpc: "2.0", id: rpcId, result: { content: [{ type: "text", text: c.ok ? String(c.value) : `fail: ${c.error}` }], isError: !c.ok } });
      }
      const [routePath, routeBody] = route[name];
      const inner = await handleJarvisApi(db, routePath, "POST", new URL(`https://hub${routePath}`), routeBody, opts);
      const data = await inner.json() as Record<string, unknown>;
      return json({
        jsonrpc: "2.0", id: rpcId,
        result: { content: [{ type: "text", text: clean(JSON.stringify(data), 3000) }], structuredContent: data, isError: data.ok === false },
      });
    }
    return json({ jsonrpc: "2.0", id: rpcId, error: { code: -32601, message: `method nahi hai: ${rpcMethod} (tools/list ya tools/call)` } });
  }
  return json({ ok: false, error: "not_found" }, 404);
}

export function jarvisPage(email: string): string {
  return `<!DOCTYPE html><html lang="hi"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Jarvis Web — Pura App</title><style>
*{box-sizing:border-box}body{margin:0;font-family:system-ui,sans-serif;background:#160a0e;color:#f5e9ec}
header{padding:14px 18px;background:#3d0a18;display:flex;gap:12px;align-items:center;flex-wrap:wrap}
header h1{font-size:20px;margin:0}.note{color:#d8a7b4;font-size:13px}
nav{display:flex;gap:6px;flex-wrap:wrap;padding:10px 18px;background:#24060f;position:sticky;top:0;z-index:5}
nav button{background:#4a1020;color:#f5e9ec;border:1px solid #7a2438;border-radius:20px;padding:6px 12px;cursor:pointer}
nav button.on{background:#a4133c}
main{padding:16px 18px;max-width:1100px;margin:auto}
section{display:none}section.on{display:block}
.card{background:#2a0d16;border:1px solid #5c1a2c;border-radius:12px;padding:14px;margin:12px 0}
input,textarea,select{background:#1c0810;color:#f5e9ec;border:1px solid #7a2438;border-radius:8px;padding:9px;width:100%;margin:4px 0}
button.act{background:#a4133c;color:#fff;border:0;border-radius:8px;padding:9px 16px;cursor:pointer;margin:4px 4px 4px 0}
button.ghost{background:transparent;color:#f5e9ec;border:1px solid #7a2438;border-radius:8px;padding:8px 12px;cursor:pointer;margin:4px}
.msg{padding:9px 12px;border-radius:12px;margin:6px 0;max-width:85%;white-space:pre-wrap}
.msg.user{background:#5c1a2c;margin-left:auto}.msg.jarvis{background:#33121e;border:1px solid #7a2438}
.item{border:1px solid #5c1a2c;border-radius:10px;padding:10px;margin:8px 0;white-space:pre-wrap}
.item b{color:#ffb3c6}.tag{font-size:11px;background:#5c1a2c;border-radius:10px;padding:2px 8px}
pre{white-space:pre-wrap;background:#1c0810;padding:10px;border-radius:8px;max-height:320px;overflow:auto}
.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:10px}
.stat{background:#33121e;border-radius:10px;padding:12px;text-align:center}.stat b{font-size:24px;display:block}
#hud{position:fixed;right:18px;bottom:18px;width:56px;height:56px;border-radius:50%;background:#a4133c;color:#fff;
 display:flex;align-items:center;justify-content:center;cursor:pointer;z-index:50;font-weight:700;box-shadow:0 4px 18px #000}
#hud.open{width:300px;height:auto;border-radius:16px;padding:14px;display:block;cursor:default}
body.lite nav,body.lite .litehide{display:none}
a{color:#ff8fab}
</style></head><body>
<header><h1>Jarvis Web — Pura App</h1><span class="note">Owner: ${email.replace(/</g, "&lt;")} · APK ka pura workflow web me · phone-only cheezein label ke saath</span>
<label class="note"><input type="checkbox" id="speakToggle" checked style="width:auto"> Bolna (browser TTS)</label>
<button class="ghost" id="stopSpeak">Awaaz roko</button>
<button class="ghost" id="liteToggle">Lite mode</button></header>
<nav id="nav"></nav>
<main>
<section id="sec-home"><h2>Jarvis Home</h2><div class="grid" id="stats"></div>
<div class="card"><h3>Model / Awaaz — sach</h3><pre id="statusOut">load ho raha…</pre></div>
<div class="card litehide"><h3>Quick links</h3>
<a href="/test">Test console</a> · <a href="/admin">Admin</a> · <a href="/licence/dashboard">Licence/Billing</a> ·
<a href="/pricing">Pricing</a> · <a href="/download">APK Download</a> · <a href="/support">Support</a></div>
<div class="card"><h3>Phone-only (web me mock nahi)</h3><p class="note" id="phoneOnly"></p></div></section>

<section id="sec-command"><h2>Command</h2>
<div class="card"><input id="newTitle" placeholder="Naye section ka naam (auto-create nahi hota)">
<button class="act" id="newSec">Section banao</button><div id="sections"></div>
<h3 id="curTitle">Section chuno</h3><div id="chat"></div>
<textarea id="text" rows="2" placeholder="Jarvis ko bolo… jaise: website banao chai dukaan ke liye / aaj ki badi news / Flow99 login karo"></textarea>
<button class="act" id="send">Bhejo</button>
<button class="ghost" id="micBtn">🎙 Mic se bolo (browser)</button>
<span class="note" id="micNote">Mic manual hai, auto-start kabhi nahi. Browser TTS Swara nahi hai.</span>
<p class="note" id="plan"></p></div>
<div class="card litehide"><h3>Backend Live View</h3><pre id="liveOut">—</pre></div></section>

<section id="sec-team"><h2>Subagent Team</h2><div class="card">
<p class="note">Planner · Browser · Research · Builder · Keeper (memory se jawab) · Supervisor (atka kaam aage) · Checker. Background discuss Logs me, chat me sirf final.</p>
<input id="teamTask" placeholder="Team ko kaam do…"><button class="act" id="teamBtn">Team chalao</button>
<pre id="teamOut"></pre></div></section>

<section id="sec-cafe"><h2>Jarvis Cafe (all-India pattern)</h2><div class="card">
<select id="cafeSvc"></select><textarea id="cafeDetails" placeholder="Details (naam, state, kya chahiye) — OTP/password yahan kabhi mat likho"></textarea>
<button class="act" id="cafeBtn">Case banao + checklist</button><pre id="cafeOut"></pre></div>
<div data-kind="cafe_case"></div></section>

<section id="sec-common"><h2>Common Services</h2><div class="card">
<select id="commonType"></select><textarea id="commonDetails" placeholder="Details: kahan se kahan, tareekh, kitne log…"></textarea>
<button class="act" id="commonBtn">Taiyaari karo (payment-gate tak)</button><pre id="commonOut"></pre></div>
<div data-kind="common_case"></div></section>

<section id="sec-website"><h2>Website Builder</h2><div class="card">
<input id="siteBrief" placeholder="Kis ke liye website? jaise chai dukaan">
<button class="act" id="siteBtn">Plan → Preview banao</button>
<p class="note" id="siteLink"></p><iframe id="preview" style="width:100%;height:380px;border:1px solid #7a2438;border-radius:10px;background:#fff"></iframe></div></section>

<section id="sec-scrape"><h2>Scraping</h2><div class="card">
<input id="scrapeUrl" placeholder="https://example.com"><button class="act" id="scrapeBtn">Data nikalo (robots respect)</button>
<pre id="scrapeOut"></pre></div></section>


<section id="sec-browser"><h2>Browser (APK jaisa mechanism)</h2><div class="card">
<div id="tabBar"></div>
<input id="addr" placeholder="URL likho — jaise example.com ya https://en.wikipedia.org">
<button class="act" id="goBtn">Kholo</button><button class="ghost" id="newTabBtn">+ Naya tab</button>
<button class="ghost" id="extBtn">Naye browser tab me kholo (login/session wahi)</button>
<p class="note" id="browserNote">Tabs/history yahan save rehte hain. Iframe site allow kare to andar khulta hai aur login aapke browser session se rehta hai; extract view me cookies nahi jate. Password/OTP/captcha human — auto-solve kabhi nahi.</p>
<iframe id="frame" style="width:100%;height:420px;border:1px solid #7a2438;border-radius:10px;background:#fff;display:none"></iframe>
<div id="pageView"></div></div>
<div class="card"><h3>History</h3><div id="histList"></div></div></section>

<section id="sec-research"><h2>Deep Research</h2><div class="card">
<input id="resTopic" placeholder="Topic — jaise Bihar scholarship 2026">
<textarea id="resUrls" rows="2" placeholder="Source URL (optional, ek line me ek)"></textarea>
<button class="act" id="resBtn">Report banao</button><pre id="resOut"></pre></div>
<div data-kind="research"></div></section>

<section id="sec-triage"><h2>Triage</h2><div class="card">
<p class="note">Asal notification phone par aati hai 📱 — yahan text paste karke classify karo. OTP value store/log nahi hoti.</p>
<textarea id="triageText" placeholder="Notification/WhatsApp text paste karo"></textarea>
<button class="act" id="triageBtn">Triage karo</button><pre id="triageOut"></pre></div>
<div data-kind="triage"></div></section>

<section id="sec-creator"><h2>Creator</h2><div class="card">
<input id="creatorTopic" placeholder="Video/post ka topic">
<select id="creatorPlatform"><option value="instagram">Instagram Reel</option><option value="youtube">YouTube Shorts</option></select>
<button class="act" id="creatorBtn">Caption banao</button><pre id="creatorOut"></pre></div>
<div data-kind="creator"></div></section>

<section id="sec-skills"><h2>Skills (zero-install catalogue)</h2><div class="card">
<input id="skillQ" placeholder="Skill dhoondho…"><button class="act" id="skillBtn">Dhoondho</button>
<input id="skillInput" placeholder="Skill ko input do (topic/text/URL/hisaab) — phir skill par Run dabao">
<p class="note" id="skillCount"></p><pre id="skillOut"></pre><div id="skillList"></div></div></section>

<section id="sec-logs"><h2>Logs</h2><div class="card">
<input id="logQ" placeholder="Search/filter…"><button class="act" id="logBtn">Logs dekho</button>
<button class="ghost" id="logExp">Export .txt</button><button class="ghost" id="logPdf">Export PDF</button><pre id="logs"></pre></div></section>

<section id="sec-backup"><h2>Backup / Restore</h2><div class="card">
<button class="act" id="backupBtn">Web data export (JSON)</button>
<textarea id="backupText" rows="6" placeholder="Export yahan aayega / import ke liye JSON paste karo"></textarea>
<button class="ghost" id="importBtn">Import karo</button><p class="note" id="backupNote"></p></div></section>

<section id="sec-update"><h2>Self-Update / First-Run</h2><div class="card">
<button class="act" id="updateBtn">APK update check karo</button><pre id="updateOut"></pre></div>
<div class="card"><h3>First-run onboarding</h3>
<input id="obName" placeholder="Aapka naam"><input id="obGoal" placeholder="Pehla goal">
<select id="obVoice"><option>Bolna ON (browser TTS)</option><option>Bolna OFF</option></select>
<button class="act" id="obBtn">Save karo</button><p class="note" id="obNote"></p></div></section>

<section id="sec-mcp"><h2>MCP / Tools / Spaces-Connectors sach</h2><div class="card"><pre id="mcpOut"></pre>
<select id="mcpTool"></select><textarea id="mcpArgs" rows="2" placeholder='Arguments JSON — jaise {"expr":"1200*3"}'></textarea>
<button class="act" id="mcpCall">Tool call karo (JSON-RPC)</button><pre id="mcpResult"></pre></div>
<div data-kind="space"></div></section>
</main>
<div id="hud" title="HUD">J</div>
<script>
var $=function(id){return document.getElementById(id)};
function esc(s){return String(s==null?'':s).replace(/&/g,'&amp;').replace(/</g,'&lt;')}
async function api(p,m,b){var r=await fetch(p,{method:m||'GET',headers:{'Content-Type':'application/json'},body:b?JSON.stringify(b):undefined});return r.json()}
// ---- bolna: browser TTS (Swara nahi), sirf jawab bolta hai ----
function speak(text){if(!$('speakToggle').checked||!window.speechSynthesis)return;
 speechSynthesis.cancel();var u=new SpeechSynthesisUtterance(String(text).slice(0,600));u.lang='hi-IN';
 var v=speechSynthesis.getVoices().filter(function(x){return x.lang&&x.lang.indexOf('hi')===0})[0];if(v)u.voice=v;
 speechSynthesis.speak(u)}
$('stopSpeak').onclick=function(){if(window.speechSynthesis)speechSynthesis.cancel()};
// ---- sunna: browser STT, manual button hi ----
$('micBtn').onclick=function(){var SR=window.SpeechRecognition||window.webkitSpeechRecognition;
 if(!SR){$('micNote').textContent='Is browser me SpeechRecognition nahi hai — Chrome/Edge me chalega. Phone par asal mic hai.';return}
 var rec=new SR();rec.lang='hi-IN';rec.interimResults=false;
 rec.onresult=function(e){$('text').value=e.results[0][0].transcript};
 rec.onerror=function(e){$('micNote').textContent='Mic error: '+e.error};
 rec.start();$('micNote').textContent='Sun raha hoon… bolo'};
$('liteToggle').onclick=function(){document.body.classList.toggle('lite')};
// ---- sections nav + generic CRUD sections ----
var CRUD=[['goal','Goals'],['tracking','Tracking'],['feed','Feed / Daily Brief'],['idea','Ideas'],
 ['library','Library'],['memory','Memory UI'],['people','People'],['automation','Automation'],
 ['trained','Trained']];
var NAV=[['home','Home'],['command','Command'],['team','Team'],['cafe','Cafe'],['common','Common'],
 ['website','Website'],['browser','Browser'],['research','Research'],['scrape','Scraping'],['triage','Triage'],['creator','Creator'],['skills','Skills'],
 ['logs','Logs'],['backup','Backup'],['update','Update/First-run'],['mcp','MCP/Spaces']];
CRUD.forEach(function(c){NAV.splice(3,0,[c[0],c[1]])});
var main=document.querySelector('main');
CRUD.forEach(function(c){var s=document.createElement('section');s.id='sec-'+c[0];
 s.innerHTML='<h2>'+c[1]+'</h2><div class="card"><input id="t-'+c[0]+'" placeholder="Title">'
 +'<textarea id="b-'+c[0]+'" placeholder="Details'+(c[0]==='memory'?' — kya yaad hai aur kyun (why)':'')
 +(c[0]==='automation'?' — kaam kya hai':'')+(c[0]==='trained'?' — pattern/doc (personal details nahi)':'')+'"></textarea>'
 +(c[0]==='automation'?'<input id="m-automation" placeholder="Trigger: manual / time / webhook (place-WiFi-battery phone par)">':'')
 +'<button class="act" data-add="'+c[0]+'">Add karo</button></div><div data-kind="'+c[0]+'"></div>';
 main.appendChild(s)});
function show(id){document.querySelectorAll('main section').forEach(function(s){s.classList.toggle('on',s.id==='sec-'+id)});
 document.querySelectorAll('#nav button').forEach(function(b){b.classList.toggle('on',b.dataset.id===id)});
 if(id==='home')loadStatus();if(id==='skills')loadSkills('');if(id==='mcp')loadMcp()}
NAV.forEach(function(n){var b=document.createElement('button');b.textContent=n[1];b.dataset.id=n[0];
 b.onclick=function(){show(n[0])};$('nav').appendChild(b)});
async function loadKind(kind){var d=await api('/api/jarvis/items?kind='+kind);
 document.querySelectorAll('[data-kind="'+kind+'"]').forEach(function(box){
  box.innerHTML=(d.items||[]).map(function(it){return '<div class="item"><b>'+esc(it.title)+'</b> <span class="tag">'+esc(it.status)+'</span>'
   +(it.meta?' <span class="tag">'+esc(it.meta)+'</span>':'')+'<div>'+esc(it.body)+'</div>'
   +(kind==='automation'?'<button class="ghost" data-run="'+it.id+'">Run now</button>':'')
   +'<button class="ghost" data-done="'+it.id+'" data-kind2="'+kind+'">Done</button>'
   +'<button class="ghost" data-del="'+it.id+'" data-kind2="'+kind+'">Delete</button></div>'}).join('')||'<p class="note">Khali hai.</p>'});
 bindItemButtons()}
function bindItemButtons(){
 document.querySelectorAll('[data-del]').forEach(function(b){b.onclick=async function(){
  await api('/api/jarvis/items/delete','POST',{id:b.dataset.del});loadKind(b.dataset.kind2)}});
 document.querySelectorAll('[data-done]').forEach(function(b){b.onclick=async function(){
  var d=await api('/api/jarvis/items?kind='+b.dataset.kind2);var it=(d.items||[]).filter(function(x){return x.id===b.dataset.done})[0];
  if(it)await api('/api/jarvis/items/update','POST',{id:it.id,title:it.title,body:it.body,status:'done'});
  loadKind(b.dataset.kind2)}});
 document.querySelectorAll('[data-run]').forEach(function(b){b.onclick=async function(){
  var d=await api('/api/jarvis/automation/run','POST',{id:b.dataset.run});
  alert(d.ok?'Automation run record ho gaya':'Run fail');loadKind('automation')}})}
document.querySelectorAll('[data-add]').forEach(function(b){b.onclick=async function(){var k=b.dataset.add;
 var meta=k==='automation'?$('m-automation').value:'';
 var d=await api('/api/jarvis/items','POST',{kind:k,title:$('t-'+k).value,body:$('b-'+k).value,meta:meta});
 if(d.ok){$('t-'+k).value='';$('b-'+k).value='';loadKind(k)}else alert(d.error)}});
// ---- home/status ----
async function loadStatus(){var d=await api('/api/jarvis/status');
 $('statusOut').textContent=JSON.stringify({model:d.model,voice:d.voice},null,2);
 $('phoneOnly').textContent=(d.phone_only||[]).join(' · ')+' — ye sab phone par asal hai, web me inka jhootha mock nahi.';
 var c=d.counts||{};$('stats').innerHTML=Object.keys(c).map(function(k){
  return '<div class="stat"><b>'+c[k]+'</b>'+k+'</div>'}).join('')
  +'<div class="stat"><b>'+d.skills+'</b>skills catalogue</div>'}
// ---- command chat (test-console engine reuse) ----
var cur=null;
async function loadSections(){var d=await api('/api/test/sections');
 $('sections').innerHTML=(d.sections||[]).map(function(s){
  return '<button class="ghost" data-sec="'+s.id+'">'+esc(s.title)+'</button>'}).join('')||'<p class="note">Koi section nahi — pehle banao (auto-create nahi hota).</p>';
 document.querySelectorAll('[data-sec]').forEach(function(b){b.onclick=function(){openSec(b.dataset.sec)}})}
async function openSec(id){cur=id;var d=await api('/api/test/sections/'+id);
 $('curTitle').textContent=d.section.title;
 $('chat').innerHTML=(d.messages||[]).map(function(m){
  return '<div class="msg '+m.role+'">'+esc(m.text)+'</div>'}).join('');pollLive()}
$('newSec').onclick=async function(){var d=await api('/api/test/sections','POST',{title:$('newTitle').value});
 $('newTitle').value='';await loadSections();if(d.section)openSec(d.section.id)};
$('send').onclick=async function(){if(!cur){alert('Pehle section chuno ya banao');return}
 var text=$('text').value;$('text').value='';
 $('chat').innerHTML+='<div class="msg user">'+esc(text)+'</div>';
 var d=await api('/api/test/chat','POST',{section_id:cur,text:text});
 var reply=d.reply||d.error||'';
 if(d.intent==='unknown'){var rec=await api('/api/jarvis/memory/search','POST',{query:text});
  var ctx=(rec.hits||[]).map(function(h){return h.title+': '+h.body}).join(String.fromCharCode(10));
  var a=await api('/api/jarvis/ask','POST',{text:text,context:ctx});
  reply=a.ok?a.reply:(ctx?('Yaad se mila: '+ctx):(reply+' '+a.reason))}
 $('chat').innerHTML+='<div class="msg jarvis">'+esc(reply)+'</div>';
 $('plan').textContent='Intent: '+d.intent+' · Plan: '+(d.plan||[]).join(' > ');
 speak(reply);pollLive()};
async function pollLive(){if(!cur)return;var d=await api('/api/test/live?section_id='+cur);
 if(d.ok)$('liveOut').textContent=JSON.stringify({current:d.current,agents:d.agents,pending:d.pending},null,2)}
$('teamBtn').onclick=async function(){if(!cur){alert('Pehle Command me section chuno');show('command');return}
 var d=await api('/api/test/team','POST',{section_id:cur,task:$('teamTask').value});
 $('teamOut').textContent=(d.summary||d.error)+'\\n\\n'+JSON.stringify(d.results,null,2);speak(d.summary||'')};
$('siteBtn').onclick=async function(){if(!cur){alert('Pehle Command me section chuno');show('command');return}
 var d=await api('/api/test/chat','POST',{section_id:cur,text:'website banao '+$('siteBrief').value});
 if(d.siteId){$('preview').src='/api/test/site/'+d.siteId;
  $('siteLink').textContent='Share/preview link (owner-only): /api/test/site/'+d.siteId}
 speak(d.reply||'')};
$('scrapeBtn').onclick=async function(){var d=await api('/api/test/scrape','POST',{url:$('scrapeUrl').value,section_id:cur||'console'});
 $('scrapeOut').textContent=JSON.stringify(d.scrape,null,2)};
// ---- cafe/common/triage/creator ----
async function loadCatalogues(){var c=await api('/api/jarvis/cafe');
 $('cafeSvc').innerHTML=(c.services||[]).map(function(s){return '<option value="'+s.id+'">'+esc(s.name)+'</option>'}).join('');
 var t=await api('/api/jarvis/common');
 $('commonType').innerHTML=(t.types||[]).map(function(s){return '<option value="'+s.id+'">'+esc(s.name)+'</option>'}).join('')}
$('cafeBtn').onclick=async function(){var d=await api('/api/jarvis/cafe/case','POST',
 {service:$('cafeSvc').value,details:$('cafeDetails').value});
 $('cafeOut').textContent=d.ok?(d.checklist||[]).join('\\n'):d.error;loadKind('cafe_case')};
$('commonBtn').onclick=async function(){var d=await api('/api/jarvis/common/case','POST',
 {type:$('commonType').value,details:$('commonDetails').value});
 $('commonOut').textContent=d.ok?(d.steps||[]).join('\\n'):d.error;loadKind('common_case')};
$('triageBtn').onclick=async function(){var d=await api('/api/jarvis/triage','POST',{text:$('triageText').value});
 $('triageOut').textContent=d.ok?JSON.stringify(d.triage,null,2):d.error;loadKind('triage')};
$('creatorBtn').onclick=async function(){var d=await api('/api/jarvis/creator','POST',
 {topic:$('creatorTopic').value,platform:$('creatorPlatform').value});
 $('creatorOut').textContent=d.ok?(d.caption+'\\n'+d.hashtags.join(' ')+'\\n'+d.note):d.error;loadKind('creator')};
// ---- skills/logs/backup/update/mcp ----
async function loadSkills(q){var d=await api('/api/jarvis/skills?q='+encodeURIComponent(q));
 $('skillCount').textContent='Catalogue: '+d.total+' skills · dikh rahe: '+d.count+' (zero-install, Free/Pro tier APK plan se)';
 $('skillList').innerHTML=(d.skills||[]).slice(0,100).map(function(s){
  return '<div class="item"><b>'+esc(s.name)+'</b> <span class="tag">'+esc(s.tier)+'</span> <span class="tag">'+esc(s.category)+'</span><div>'+esc(s.description)+'</div><button class="ghost" data-skillrun="'+esc(s.id)+'">Run karo</button></div>'}).join('')}
$('skillBtn').onclick=function(){loadSkills($('skillQ').value)};
$('logBtn').onclick=async function(){var d=await api('/api/test/logs?from=0&to='+Date.now()+(cur?'&section_id='+cur:''));
 var q=$('logQ').value.toLowerCase();
 $('logs').textContent=(d.logs||[]).map(function(l){
  return new Date(l.created_at).toLocaleTimeString()+' ['+l.actor+'] '+l.event+': '+l.detail})
  .filter(function(x){return !q||x.toLowerCase().indexOf(q)>=0}).join('\\n')||'(khali)'};
$('logExp').onclick=function(){window.location='/api/test/logs?format=text&from=0&to='+Date.now()};
$('backupBtn').onclick=async function(){var d=await api('/api/jarvis/backup');
 $('backupText').value=JSON.stringify(d,null,2);$('backupNote').textContent=d.count+' items export hue.'};
$('importBtn').onclick=async function(){try{var d=JSON.parse($('backupText').value);
 var r=await api('/api/jarvis/backup/import','POST',{items:d.items||[]});
 $('backupNote').textContent=r.imported+' items import hue.'}catch(e){$('backupNote').textContent='JSON sahi nahi hai.'}};
$('updateBtn').onclick=async function(){var d=await api('/api/app/update?version_code=165');
 $('updateOut').textContent=JSON.stringify(d,null,2)};
$('obBtn').onclick=function(){localStorage.setItem('jarvis-ob',JSON.stringify(
 {name:$('obName').value,goal:$('obGoal').value,voice:$('obVoice').value}));
 $('obNote').textContent='Save ho gaya. Licence/permissions phone APK par hote hain.'};
function loadMcp(){$('mcpOut').textContent=
 'Hub tools (asal): chat sections, team, scraping, website builder, news, cafe/common intake, skills catalogue, logs, backup.\\n'
 +'MCP server phone/APK side hai — web me uska mock nahi, yahan hub tools asal chalte hain.\\n'
 +'Connectors: Gmail/Drive asal OAuth phone se juda hai; web par status sach dikhta hai, data ka jhootha dawa nahi.\\n'
 +'Spaces neeche banao — har space apna kaam/context rakhta hai.';loadKind('space')}
// ---- HUD web panel (overlay phone-only) ----
var hud=$('hud');
hud.onclick=function(){if(hud.classList.contains('open'))return;hud.classList.add('open');
 hud.innerHTML='<b>Jarvis HUD (web panel)</b><p class="note">Asal overlay dusre apps ke upar phone par hai 📱. '
 +'Yahan: circle tap → square panel, transparency slider, permission Allow / Allow all time / Deny.</p>'
 +'<input type="range" min="40" max="100" value="100" id="hudOp">'
 +'<button class="ghost">Allow</button><button class="ghost">Allow all time</button><button class="ghost">Deny</button>'
 +'<button class="act" id="hudClose">Band karo</button>';
 $('hudOp').oninput=function(){hud.style.opacity=$('hudOp').value/100};
 $('hudClose').onclick=function(e){e.stopPropagation();hud.classList.remove('open');hud.textContent='J';hud.style.opacity=1}};
// ---- Browser mechanism: tabs/history/click/type/login-context ----
var curTab=null,curUrl='';
async function loadTabs(){var d=await api('/api/jarvis/browser/tabs');
 $('tabBar').innerHTML=(d.tabs||[]).map(function(t){
  return '<button class="ghost" data-tab="'+t.id+'" data-url="'+esc(t.meta)+'">'+esc(String(t.title).slice(0,28))+'</button>'
   +'<button class="ghost" data-closetab="'+t.id+'">×</button>'}).join('')||'<span class="note">Koi tab nahi — URL kholo.</span>';
 $('histList').innerHTML=(d.history||[]).slice(0,20).map(function(h){
  return '<div class="item"><b>'+esc(h.title)+'</b> <span class="tag">'+esc(h.status)+'</span><div>'
   +'<a href="#" data-hist="'+esc(h.body)+'">'+esc(h.body)+'</a></div></div>'}).join('')||'<p class="note">History khali.</p>';
 document.querySelectorAll('[data-tab]').forEach(function(b){b.onclick=function(){curTab=b.dataset.tab;$('addr').value=b.dataset.url;openUrl(b.dataset.url)}});
 document.querySelectorAll('[data-closetab]').forEach(function(b){b.onclick=async function(){
  await api('/api/jarvis/items/delete','POST',{id:b.dataset.closetab});if(curTab===b.dataset.closetab)curTab=null;loadTabs()}});
 document.querySelectorAll('[data-hist]').forEach(function(a){a.onclick=function(e){e.preventDefault();$('addr').value=a.dataset.hist;openUrl(a.dataset.hist)}})}
function renderPage(d){var pg=d.page||{};curUrl=pg.url||curUrl;
 if(pg.frameable){$('frame').style.display='block';$('frame').src=pg.url}else{$('frame').style.display='none';$('frame').src='about:blank'}
 var links=(pg.links||[]).map(function(l){
  return '<div><a href="#" data-link="'+esc(l.href)+'">'+esc(l.text)+'</a> <span class="note">'+esc(l.href)+'</span></div>'}).join('');
 var forms=(pg.forms||[]).map(function(f,fi){
  return '<div class="item"><b>Form ('+esc(f.method.toUpperCase())+')</b> '+esc(f.action)
   +f.fields.map(function(x){return '<label class="note">'+esc(x.label)
     +(x.blocked?' — 🔒 '+esc(x.blockReason):'')
     +'<input data-form="'+fi+'" data-field="'+esc(x.name)+'" '+(x.blocked?'disabled placeholder="human gate"':'')+'></label>'}).join('')
   +'<button class="act" data-submitform="'+fi+'">Submit karo</button>'
   +(f.method==='post'?'<label class="note"><input type="checkbox" data-confirm="'+fi+'" style="width:auto"> POST confirm (site par asal badlav ho sakta hai)</label>':'')
   +'</div>'}).join('');
 $('pageView').innerHTML='<h3>'+esc(pg.title||pg.url)+'</h3>'
  +(pg.gate?'<p class="note">⚠ '+esc(pg.gate)+'</p>':'')
  +(pg.error?'<p class="note">'+esc(pg.error)+'</p>':'')
  +'<p class="note">'+esc(pg.frameNote||'')+' Cookies (naam hi, value kabhi nahi): '+esc((pg.cookieNames||[]).join(', ')||'koi nahi')
  +' · Context: '+esc(d.context||'')+'</p>'
  +'<pre>'+esc(pg.text||'')+'</pre><h4>Links (click = isi tab me khulega)</h4>'+(links||'<p class="note">Link nahi mile.</p>')+forms;
 document.querySelectorAll('[data-link]').forEach(function(a){a.onclick=function(e){e.preventDefault();$('addr').value=a.dataset.link;openUrl(a.dataset.link)}});
 document.querySelectorAll('[data-submitform]').forEach(function(b){b.onclick=async function(){
  var fi=b.dataset.submitform,f=(pg.forms||[])[fi];var fields={};
  document.querySelectorAll('[data-form="'+fi+'"]').forEach(function(inp){if(!inp.disabled)fields[inp.dataset.field]=inp.value});
  var conf=document.querySelector('[data-confirm="'+fi+'"]');
  var r=await api('/api/jarvis/browser/form','POST',{action:f.action,method:f.method,fields:fields,confirm:conf?conf.checked:false});
  if(r.page)renderPage(r);else $('browserNote').textContent=r.error||'form fail';loadTabs()}})}
async function openUrl(u){$('browserNote').textContent='Khul raha hai…';
 var d=await api('/api/jarvis/browser/open','POST',{url:u,tab_id:curTab||undefined});
 if(d.tab_id)curTab=d.tab_id;
 $('browserNote').textContent=d.session_note||d.error||'';
 renderPage(d);loadTabs()}
$('goBtn').onclick=function(){openUrl($('addr').value)};
$('newTabBtn').onclick=function(){curTab=null;$('addr').value='';$('pageView').innerHTML='';$('frame').style.display='none';$('addr').focus()};
$('extBtn').onclick=function(){var u=$('addr').value||curUrl;if(u)window.open(/^https?:/.test(u)?u:'https://'+u,'_blank')};
// ---- Research ----
$('resBtn').onclick=async function(){$('resOut').textContent='Sources padh raha hoon…';
 var urls=$('resUrls').value.split('\\n').map(function(x){return x.trim()}).filter(Boolean);
 var d=await api('/api/jarvis/research','POST',{topic:$('resTopic').value,urls:urls});
 $('resOut').textContent=d.ok?d.report:d.error;loadKind('research');speak('Research report taiyaar hai')};
// ---- Skills run ----
document.addEventListener('click',async function(e){var b=e.target.closest?e.target.closest('[data-skillrun]'):null;if(!b)return;
 $('skillOut').textContent='Skill chal raha hai…';
 var d=await api('/api/jarvis/skills/run','POST',{skill_id:b.dataset.skillrun,input:$('skillInput').value});
 $('skillOut').textContent=d.ok?('Executor: '+d.executor+'\\n'+d.output):('Nahi chala: '+(d.reason||d.error))});
// ---- Logs PDF + MCP call ----
$('logPdf').onclick=function(){window.location='/api/jarvis/logs.pdf'+(cur?'?section_id='+cur:'')};
async function loadMcpTools(){var d=await api('/api/jarvis/mcp','POST',{jsonrpc:'2.0',id:1,method:'tools/list'});
 var tools=(d.result&&d.result.tools)||[];
 $('mcpTool').innerHTML=tools.map(function(t){return '<option value="'+t.name+'">'+t.name+' — '+esc(t.description)+'</option>'}).join('')}
$('mcpCall').onclick=async function(){var args={};try{args=JSON.parse($('mcpArgs').value||'{}')}catch(e){$('mcpResult').textContent='Arguments JSON sahi nahi hai.';return}
 var d=await api('/api/jarvis/mcp','POST',{jsonrpc:'2.0',id:2,method:'tools/call',params:{name:$('mcpTool').value,arguments:args}});
 $('mcpResult').textContent=JSON.stringify(d,null,2)};
loadSections();loadCatalogues();
loadTabs();loadMcpTools();loadKind('research');
CRUD.forEach(function(c){loadKind(c[0])});
['cafe_case','common_case','triage','creator','space'].forEach(loadKind);
show('home');
</script></body></html>`;
}
