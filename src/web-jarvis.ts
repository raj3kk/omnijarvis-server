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
 * kabhi nahi). Model (hub v78, user complaint 2026-12-12 18:44 IST
 * "preview show nahi hota; API key pehle set karo; kaun sa AI use ho
 * raha hai saaf dikhe"): workflow deterministic; aam sawal par APK
 * jaisi chain — Gemini gemini-3.5-flash-lite → gemini-3.1-flash-lite
 * → Groq openai/gpt-oss-120b backup. Key existing BYOK (owner tenant,
 * encrypted) ya founder hub key se; chat me bheji key kabhi use/save
 * nahi, key value kabhi print nahi. Har jawab par model naam dikhta
 * hai. Preview srcdoc se turant khulta hai, Website tab bina section
 * chune bhi chalta hai. Parity rule (2026-12-12 18:51 IST): jo APK
 * me nahi wo web me nahi — web-only accha item APK me add hoga,
 * faisla work/CHECKLIST_WEBFIX_A.md parity table me. Paisa/OTP
 * human, captcha auto-solve kabhi nahi, OTP value store/log nahi.
 */
import type { D1Like } from "./db";
import { buildWebsiteHtml, ensureTestTables, extractSlots, redactSecrets, scrapeUrl } from "./test-console";
export { jarvisPage, APK_GROUPS, APK_SECTIONS } from "./web-jarvis-page";
import { checkWebsiteHtml, fixWebsiteHtml, isDue, nextRunAt, parseSchedule, safeTerminal, websitePlan } from "./web-project";
import { lookupPrepare, makePdf, MCP_TOOLS, openBrowserPage, recallSearch, safeCalc, skillExecutor, skillManaReason, summarizeText } from "./web-gap";

export const WEB_KINDS = [
  "goal", "tracking", "feed", "idea", "library", "memory", "people",
  "automation", "automation_run", "trained", "space", "creator",
  "cafe_case", "common_case", "triage",
  "browser_tab", "browser_history", "research",
  "project", "whiteboard", "file", "work_task", "vault_note",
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

export interface JarvisOpts {
  geminiKey?: string; geminiKeySource?: string;
  groqKey?: string; groqKeySource?: string;
  accountEmail?: string;
  fetchFn?: typeof fetch;
  /** 2.0.2 parity: per-leg + total LLM budget aur caller cancel.
   *  Bina timeout hung upstream web jawab ko hamesha atka deta tha. */
  llmLegTimeoutMs?: number;
  llmTotalTimeoutMs?: number;
  signal?: AbortSignal;
}

export const WEB_AI_CHAIN = [
  { provider: "Gemini", model: "gemini-3.5-flash-lite" },
  { provider: "Gemini", model: "gemini-3.1-flash-lite" },
  { provider: "Groq (backup)", model: "openai/gpt-oss-120b" },
] as const;

/** Kaun sa AI, key set hai ya nahi, kahan se — value kabhi nahi. */
export function modelStatus(opts: JarvisOpts) {
  const geminiSet = !!opts.geminiKey;
  const groqSet = !!opts.groqKey;
  return {
    chain: WEB_AI_CHAIN.map((c) => ({
      ...c,
      key_set: c.provider === "Gemini" ? geminiSet : groqSet,
      key_source: c.provider === "Gemini"
        ? (geminiSet ? (opts.geminiKeySource ?? "hub key") : "set nahi")
        : (groqSet ? (opts.groqKeySource ?? "hub key") : "set nahi"),
    })),
    chain_label: "Gemini gemini-3.5-flash-lite → gemini-3.1-flash-lite → Groq openai/gpt-oss-120b (backup)",
    gemini_key_set: geminiSet,
    gemini_key_source: geminiSet ? (opts.geminiKeySource ?? "hub key") : "set nahi",
    groq_key_set: groqSet,
    groq_key_source: groqSet ? (opts.groqKeySource ?? "hub key") : "set nahi",
    active_first: geminiSet
      ? "Gemini gemini-3.5-flash-lite"
      : groqSet
        ? "Groq openai/gpt-oss-120b (Gemini key set nahi — sirf backup chalega)"
        : "koi AI key set nahi — aam sawal par saaf mana, guess nahi",
    key_setup: "API key set karo: upar API Key section me apni key daalo (APK jaisa BYOK — live-validate hokar encrypted save hoti hai, dikhti kabhi nahi). Chat me key kabhi mat bhejo.",
    web_workflow: "deterministic engine (test-console) — quota-free, repeatable; workflow jawab par 'LLM nahi' label dikhta hai",
    apk: "BYOK Gemini gemini-3.5-flash-lite → gemini-3.1-flash-lite → Groq openai/gpt-oss-120b",
  };
}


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

export interface AskResult {
  ok: boolean; reply?: string; model?: string; provider?: string;
  key_source?: string; reason?: string; ms?: number; cancelled?: boolean;
  tried: Array<{ model: string; status: string }>;
}

const LLM_SYSTEM =
  "Tum Jarvis ho. Hinglish me natural human jaise jawab do. Sirf jawab/result bolo, process filler (ho raha hai, main soch raha hun) kabhi nahi. Paisa/OTP/captcha human ke haath \u2014 khud karne ka dawa kabhi nahi.";

/** 2.0.2 parity (point 1): har leg ka timeout + kul budget. APK par
 *  8s timeout par jawab atka tha; web par pehle timeout hi nahi tha
 *  (hung fetch = jawab hamesha atka). Leg 12s, kul 30s — timeout par
 *  agla model, budget khatam par saaf mana, cancel par chain wahi
 *  rukti hai (late/duplicate jawab nahi banta). */
export const WEB_LLM_LEG_TIMEOUT_MS = 12_000;
export const WEB_LLM_TOTAL_TIMEOUT_MS = 30_000;

interface LlmLeg {
  model: string; label: string; provider: string; keySource: string;
  run: (signal: AbortSignal) => Promise<string | null>;
  httpStatus: () => number;
}

/**
 * Aam sawal ka asal LLM jawab \u2014 APK jaisi chain: Gemini
 * gemini-3.5-flash-lite \u2192 gemini-3.1-flash-lite \u2192 Groq
 * openai/gpt-oss-120b backup. Key BYOK/founder hub key se aati hai
 * (hub.ts resolve karta hai); value kabhi return/log nahi hoti.
 * Har koshish tried[] me, jeetne wala model naam ke saath.
 */
export async function askLlm(text: string, opts: JarvisOpts): Promise<AskResult> {
  const fetchFn = opts.fetchFn ?? fetch;
  const tried: AskResult["tried"] = [];
  const prompt = clean(text, 2000);
  const started = Date.now();
  const legMs = opts.llmLegTimeoutMs ?? WEB_LLM_LEG_TIMEOUT_MS;
  const totalMs = opts.llmTotalTimeoutMs ?? WEB_LLM_TOTAL_TIMEOUT_MS;
  // tried[] hamesha chain order me — key-set-nahi wali entry bhi apni jagah par.
  const entries: Array<{ skip?: { model: string; status: string }; leg?: LlmLeg }> = [];

  if (opts.geminiKey) {
    for (const model of ["gemini-3.5-flash-lite", "gemini-3.1-flash-lite"]) {
      let status = 0;
      entries.push({ leg: {
        model, label: `Gemini ${model}`, provider: "Gemini",
        keySource: opts.geminiKeySource ?? "hub key",
        httpStatus: () => status,
        run: async (signal) => {
          const r = await fetchFn(
            `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
            {
              method: "POST", signal,
              headers: { "Content-Type": "application/json", "x-goog-api-key": opts.geminiKey as string },
              body: JSON.stringify({
                systemInstruction: { parts: [{ text: LLM_SYSTEM }] },
                contents: [{ role: "user", parts: [{ text: prompt }] }],
                generationConfig: { maxOutputTokens: 600 },
              }),
            },
          );
          status = r.status;
          if (!r.ok) return null;
          const d = (await r.json()) as {
            candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
          };
          return (d.candidates?.[0]?.content?.parts ?? [])
            .map((x) => x.text ?? "").join("").trim() || null;
        },
      } });
    }
  } else {
    entries.push({ skip: { model: "gemini-3.5-flash-lite", status: "Gemini key set nahi" } });
    entries.push({ skip: { model: "gemini-3.1-flash-lite", status: "Gemini key set nahi" } });
  }

  if (opts.groqKey) {
    let status = 0;
    entries.push({ leg: {
      model: "openai/gpt-oss-120b", label: "Groq openai/gpt-oss-120b (backup)",
      provider: "Groq", keySource: opts.groqKeySource ?? "hub key",
      httpStatus: () => status,
      run: async (signal) => {
        const r = await fetchFn("https://api.groq.com/openai/v1/chat/completions", {
          method: "POST", signal,
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${opts.groqKey}`,
            // Cloudflare edge bot-UA block (1010) guard \u2014 AGENTS.md rule.
            "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120.0 Safari/537.36",
          },
          body: JSON.stringify({
            model: "openai/gpt-oss-120b",
            messages: [
              { role: "system", content: LLM_SYSTEM },
              { role: "user", content: prompt },
            ],
            max_tokens: 600,
          }),
        });
        status = r.status;
        if (!r.ok) return null;
        const d = (await r.json()) as { choices?: Array<{ message?: { content?: string } }> };
        return d.choices?.[0]?.message?.content?.trim() || null;
      },
    } });
  } else {
    entries.push({ skip: { model: "openai/gpt-oss-120b", status: "Groq key set nahi" } });
  }

  for (const entry of entries) {
    if (entry.skip) { tried.push(entry.skip); continue; }
    const leg = entry.leg as LlmLeg;
    if (opts.signal?.aborted) {
      tried.push({ model: leg.model, status: "cancelled — chain roki, late jawab nahi" });
      return {
        ok: false, cancelled: true, tried, ms: Date.now() - started,
        reason: "Jawab rok diya gaya (cancel) \u2014 koi late ya duplicate jawab nahi aayega. Dobara bhejna ho to phir se bhejo.",
      };
    }
    const remaining = totalMs - (Date.now() - started);
    if (remaining <= 0) {
      tried.push({ model: leg.model, status: `samay budget (${totalMs}ms) khatam — koshish nahi ki` });
      continue;
    }
    const budget = Math.min(legMs, remaining);
    const ctrl = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; ctrl.abort(); }, budget);
    const onCallerAbort = () => ctrl.abort();
    opts.signal?.addEventListener("abort", onCallerAbort, { once: true });
    try {
      const reply = await leg.run(ctrl.signal);
      if (reply) {
        tried.push({ model: leg.model, status: leg.provider === "Groq" ? "jawab diya (backup)" : "jawab diya" });
        return {
          ok: true, reply: redactSecrets(reply).slice(0, 3000),
          model: leg.label, provider: leg.provider,
          key_source: leg.keySource, tried, ms: Date.now() - started,
        };
      }
      const st = leg.httpStatus();
      tried.push({ model: leg.model, status: st && (st < 200 || st >= 300) ? `HTTP ${st}` : "khali jawab" });
    } catch (e) {
      if (opts.signal?.aborted) {
        tried.push({ model: leg.model, status: "cancelled — chain roki, late jawab nahi" });
        return {
          ok: false, cancelled: true, tried, ms: Date.now() - started,
          reason: "Jawab rok diya gaya (cancel) \u2014 koi late ya duplicate jawab nahi aayega. Dobara bhejna ho to phir se bhejo.",
        };
      }
      tried.push({
        model: leg.model,
        status: timedOut
          ? `timeout ${budget}ms — agla model`
          : `network fail: ${e instanceof Error ? e.message : "unknown"}`,
      });
    } finally {
      clearTimeout(timer);
      opts.signal?.removeEventListener("abort", onCallerAbort);
    }
  }

  const noKey = !opts.geminiKey && !opts.groqKey;
  return {
    ok: false, tried, ms: Date.now() - started,
    reason: noKey
      ? "Koi AI key set nahi hai (Gemini bhi nahi, Groq bhi nahi) \u2014 pehle API Key section me apni key daalo (APK jaisa BYOK). Tab tak aam sawal ka jawab guess nahi karunga; workflow wale kaam (website preview, scraping, news, team, cafe, booking-gate) bina LLM chalte hain."
      : `AI chain se jawab nahi bana (${tried.map((t) => `${t.model}: ${t.status}`).join("; ")}) \u2014 guess nahi karunga. Thodi der me dobara bhejo.`,
  };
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
      account: {
        email: opts.accountEmail ?? "flipify.com@gmail.com",
        tenant: "owner tenant",
        note: "Web Jarvis isi account ka hai — APK wala Jarvis bhi isi owner tenant se juda hai. BYOK key isi account par encrypted save hoti hai.",
      },
      model: modelStatus(opts),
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
    const slots = extractSlots(String(body.details ?? ""));
    const known = [slots.from && `kahan se: ${slots.from}`, slots.to && `kahan tak: ${slots.to}`, slots.date && `tareekh: ${slots.date}`].filter(Boolean);
    const steps = [
      `Kaam: ${ty.name}`,
      `Details: ${clean(body.details, 500) || "(details chahiye — kahan se kahan, tareekh, kitne log)"}`,
      ...(known.length ? [`Slots samjhe: ${known.join(", ")} — dobara nahi poochha jayega`] : []),
      `Gate: ${ty.gate}`,
      "Asal booking/order site par human confirm karega; Jarvis taiyaari + gate tak le jata hai, fake booking kabhi nahi dikhata.",
    ];
    const prep = lookupPrepare(ty.id, String(body.details ?? ""));
    steps.push(...prep.checks, `Gate sach: ${prep.gate}`,
      ...prep.officialLinks.map((l) => `Official: ${l.name} — ${l.url}`));
    const item = await addItem(db, "common_case", ty.name, steps.join("\n"), "prepare");
    return json({ ok: true, type: ty, steps, slots, lookup: prep, item,
      alternative: prep.officialLinks[0] ? { label: prep.officialLinks[0].name, url: prep.officialLinks[0].url } : undefined });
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
    const sched = parseSchedule(String(auto.meta ?? ""), String(auto.body ?? ""));
    // Run-now owner ka khud ka action hai = confirm wahi hai. Trust
    // confirm schedule/tick par lagta hai (bina owner ke nahi chalega).
    if (sched.trust === "confirm" && body.source === "schedule" && body.confirm !== true) {
      const run = await addItem(db, "automation_run", `Run: ${String(auto.title)}`,
        `Trust mode: confirm — schedule se bina owner confirm ke nahi chalaya.`, "awaiting-confirm", id);
      return json({ ok: false, needs_confirm: true, trust: sched.trust, run, error: "Trust mode confirm hai — pehle confirm karo" });
    }
    const run = await addItem(db, "automation_run", `Run: ${String(auto.title)}`,
      `Trigger: ${String(auto.meta || "manual")} · Trust: ${sched.trust}${body.confirm === true ? " (owner confirm mila)" : ""}\nKaam: ${String(auto.body || "")}\nNatija: web run record ho gaya. Asal phone trigger (place/WiFi/battery/notification) phone par chalega — web me uska mock nahi.`, "done", id);
    await db.prepare("UPDATE web_items SET status = ?, updated_at = ? WHERE id = ?").bind("last-run-done", Date.now(), id).run();
    return json({ ok: true, run, trust: sched.trust });
  }
  // ---- WebFix C v79: automation schedule/tick/history (APK wala) ----
  if (path === "/api/jarvis/automation/schedule" && method === "GET") {
    const autos = await listItems(db, "automation");
    const runs = await listItems(db, "automation_run");
    const nowMs = Date.now();
    const list = autos.map((a) => {
      const sched = parseSchedule(String(a.meta ?? ""), String(a.body ?? ""));
      const last = runs.filter((r) => String(r.meta ?? "") === String(a.id) && r.status === "done")
        .reduce((m, r) => Math.max(m, Number(r.created_at ?? 0)), 0);
      const next = nextRunAt(sched, nowMs, last);
      return { id: a.id, title: a.title, status: a.status, schedule: sched,
        next_run_at: next ? new Date(next).toISOString() : null,
        last_run_at: last ? new Date(last).toISOString() : null,
        due: a.status !== "paused" && a.status !== "done" && isDue(sched, nowMs, last) };
    });
    return json({ ok: true, automations: list, history: runs.slice(0, 50),
      note: "Schedule IST aadhar. Place/WiFi/battery/notification trigger phone par 📱 — web tick skip karta hai, mock nahi." });
  }
  if (path === "/api/jarvis/automation/tick" && method === "POST") {
    const autos = await listItems(db, "automation");
    const runs = await listItems(db, "automation_run");
    const nowMs = typeof body.now_ms === "number" ? body.now_ms : Date.now();
    const results: Array<Record<string, unknown>> = [];
    for (const a of autos) {
      const sched = parseSchedule(String(a.meta ?? ""), String(a.body ?? ""));
      if (a.status === "paused" || a.status === "done") { results.push({ id: a.id, title: a.title, action: "paused-skip" }); continue; }
      if (sched.kind === "phone") { results.push({ id: a.id, title: a.title, action: "phone-only-skip", reason: sched.parseError }); continue; }
      if (sched.kind === "unknown") { results.push({ id: a.id, title: a.title, action: "parse-error", reason: sched.parseError }); continue; }
      const last = runs.filter((r) => String(r.meta ?? "") === String(a.id) && r.status === "done")
        .reduce((m, r) => Math.max(m, Number(r.created_at ?? 0)), 0);
      if (!isDue(sched, nowMs, last)) { results.push({ id: a.id, title: a.title, action: "not-due" }); continue; }
      if (sched.trust === "confirm") {
        const already = runs.some((r) => String(r.meta ?? "") === String(a.id)
          && r.status === "awaiting-confirm" && nowMs - Number(r.created_at ?? 0) < 3600_000);
        if (already) { results.push({ id: a.id, title: a.title, action: "awaiting-confirm-existing" }); continue; }
        await addItem(db, "automation_run", `Run: ${String(a.title)}`,
          "Due tha par trust mode confirm hai — owner confirm ke bina nahi chalaya, park hai.", "awaiting-confirm", String(a.id));
        results.push({ id: a.id, title: a.title, action: "awaiting-confirm" });
        continue;
      }
      const run = await addItem(db, "automation_run", `Run: ${String(a.title)}`,
        `Schedule tick se chala (${sched.kind}, trust=${sched.trust}). Kaam: ${String(a.body ?? "")}${sched.trust === "notify" ? "\nNotify: owner ko bataya jaye — ye record hi suchna hai." : ""}`, "done", String(a.id));
      await db.prepare("UPDATE web_items SET status = ?, updated_at = ? WHERE id = ?").bind("last-run-done", Date.now(), String(a.id)).run();
      results.push({ id: a.id, title: a.title, action: "ran", run_id: run.id });
    }
    return json({ ok: true, ticked_at: new Date(nowMs).toISOString(), results });
  }
  // ---- WebFix C v79: website check/fix + projects + terminal ----
  if ((path === "/api/jarvis/website/check" || path === "/api/jarvis/website/fix") && method === "POST") {
    await ensureTestTables(db);
    const siteIdIn = String(body.site_id ?? "");
    const row = siteIdIn
      ? await db.prepare("SELECT id, title, html FROM test_sites WHERE id = ?").bind(siteIdIn).first<{ id: string; title: string; html: string }>()
      : await db.prepare("SELECT id, title, html FROM test_sites ORDER BY created_at DESC LIMIT 1").bind().first<{ id: string; title: string; html: string }>();
    if (!row) return json({ ok: false, error: "koi website bani nahi hai — pehle Website section se banao" }, 404);
    if (path.endsWith("/check")) {
      const c = checkWebsiteHtml(row.html);
      return json({ ok: true, siteId: row.id, title: row.title, score: c.score, total: c.total, checks: c.checks, issues: c.issues });
    }
    const f = fixWebsiteHtml(row.html, row.title, row.title);
    if (f.fixed) await db.prepare("UPDATE test_sites SET html = ? WHERE id = ?").bind(f.html, row.id).run();
    return json({ ok: true, siteId: row.id, title: row.title, fixed: f.fixed, note: f.note,
      before: { score: f.before.score, total: f.before.total, issues: f.before.issues },
      after: { score: f.after.score, total: f.after.total, issues: f.after.issues },
      siteHtml: f.html, preview_url: `/api/test/site/${row.id}` });
  }
  if (path === "/api/jarvis/projects" && method === "GET") {
    await ensureTestTables(db);
    const r = await db.prepare("SELECT id, section_id, title, html, created_at FROM test_sites ORDER BY created_at DESC LIMIT 100").bind().all();
    const sites = ((r.results ?? []) as Array<Record<string, unknown>>).map((x) => {
      const c = checkWebsiteHtml(String(x.html ?? ""));
      return { id: x.id, section_id: x.section_id, title: x.title, created_at: x.created_at,
        preview_url: `/api/test/site/${String(x.id)}`, score: c.score, total: c.total, issues: c.issues };
    });
    return json({ ok: true, projects: sites, items: await listItems(db, "project") });
  }
  if (path === "/api/jarvis/terminal" && method === "POST") {
    const r = safeTerminal(String(body.cmd ?? ""));
    return json({ ok: r.ok, output: r.output });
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
    return json({
      ok: r.ok, reply: r.reply, spoken: r.reply, model: r.model, provider: r.provider,
      key_source: r.key_source, reason: r.reason, tried: r.tried, ms: r.ms, cancelled: r.cancelled ?? false,
      chain_label: modelStatus(opts).chain_label,
      // Point 9: model jawab live source nahi — label hamesha saaf.
      source: r.ok
        ? { kind: "model", label: `${r.model ?? "AI model"} ka jawab — live source/grounding nahi, taaza jaankari ke liye live-info route lagega` }
        : { kind: "none", label: "koi source nahi — AI chain se jawab nahi bana" },
    });
  }
  // Hub v78 preview fix: Website tab bina chat section chune bhi
  // preview banaye. Html saath jata hai (srcdoc) + owner-only link.
  if (path === "/api/jarvis/website" && method === "POST") {
    const brief = clean(body.brief, 300).trim();
    if (!brief) return json({ ok: false, error: "Kis ke liye website hai, ye likho — jaise: chai dukaan" }, 400);
    await ensureTestTables(db);
    const title = brief.replace(/^(website|site|page)\s*(banao|banado)?\s*(for|ke liye)?\s*/i, "").trim().slice(0, 60) || "Meri Website";
    // Builder workflow (user 2026-12-12 20:03 IST): pehle plan +
    // sawal, confirm/answers ke baad hi code. Seedha site nahi.
    if (body.confirm_plan !== true) {
      const wp = websitePlan(title);
      return json({
        ok: true, stage: "plan", siteTitle: title, plan: wp.plan, questions: wp.questions,
        reply: `Plan taiyaar hai "${title}" ke liye. Sawalon ke jawab likh kar dobara button dabaiye, ya plan theek hai to waisa hi dabaiye — tab poori website (pages + frontend/backend logic) banegi.`,
      });
    }
    const answers = clean(body.answers, 500).trim();
    const html = buildWebsiteHtml(title, answers ? `${brief} | User ke jawab: ${answers}` : brief);
    const siteId = uid("site");
    const sectionId = typeof body.section_id === "string" && body.section_id ? body.section_id : "web-jarvis";
    await db.prepare("INSERT INTO test_sites (id, section_id, title, html, created_at) VALUES (?, ?, ?, ?, ?)")
      .bind(siteId, sectionId, title, html, Date.now()).run();
    return json({
      ok: true, siteId, siteTitle: title, siteHtml: html,
      preview_url: `/api/test/site/${siteId}`,
      model: "Builder (deterministic template) — LLM nahi",
      stage: "built", reply: `Plan ke hisaab se website ban gayi: "${title}" — pages: Home, Menu/Seva, About, Cart, Order, Orders, Sawal-Jawab, Sampark. Preview neeche khul gaya hai. Publish main bina aapke confirm ke nahi karunga.`,
    });
  }
  // ---- v76 browser mechanism: tabs/history/click/type/login-context ----
  if (path === "/api/jarvis/browser/open" && method === "POST") {
    const urlIn = String(body.url ?? "");
    if (!urlIn.trim()) return json({ ok: false, error: "url chahiye" }, 400);
    const page = await openBrowserPage(urlIn, { fetchFn: opts.fetchFn, signal: opts.signal });
    const host = (() => { try { return new URL(page.url).hostname; } catch { return page.url; } })();
    const context = !page.ok ? `fail: ${page.error ?? "page nahi khula"}`
      : page.captcha ? "captcha — human solve karega (SL-4)"
      : page.loginPage ? "login page — password/OTP human, context yaad hai credential nahi"
      : "page khula";
    // 2.0.2 parity (point 2): fail par tab ka purana screen/state
    // overwrite nahi hota, naya khali tab bhi nahi banta. Screen
    // badla ya nahi — fingerprint saboot se, andaze se nahi.
    let tabId = String(body.tab_id ?? "");
    if (page.ok) {
      if (tabId) {
        await db.prepare("UPDATE web_items SET title = ?, body = ?, status = ?, meta = ?, updated_at = ? WHERE id = ?")
          .bind(clean(page.title || host, 300), clean(`${page.url}\n${context}`, 1000), "active", clean(page.url, 500), Date.now(), tabId).run();
      } else {
        const tab = await addItem(db, "browser_tab", page.title || host, `${page.url}\n${context}`, "active", page.url);
        tabId = tab.id;
      }
    }
    await addItem(db, "browser_history", page.title || host, page.url, page.ok ? "opened" : "failed", host);
    const prevFp = typeof body.prev_fingerprint === "string" ? body.prev_fingerprint : "";
    const changed = page.ok && prevFp ? page.fingerprint !== prevFp : undefined;
    return json({
      ok: page.ok, page, tab_id: tabId, context,
      ...(changed !== undefined ? {
        changed,
        verify_note: changed
          ? "Screen badla — saboot: final URL/title/text fingerprint alag hai."
          : "Screen nahi badla — wahi page hai. Dobara tap/click loop nahi chalega; dusra link chuno ya URL check karo.",
      } : {}),
      session_note: page.ok
        ? "Extract view me aapke cookies nahi jate (cookie naam hi, value discard). Iframe/naya tab aapke browser me khulta hai — login/session wahi rehta hai, yahi continuity hai."
        : (page.error ?? "Page nahi khula — purana screen waisa hi hai."),
      // Point 6: screen/tap fail ya gate par alternative route hamesha.
      alternative: { label: page.captcha ? "Captcha naye tab me khud solve karo (apna session)"
        : page.loginPage ? "Login naye tab me karo (apna session)"
        : "Page naye browser tab me kholo", url: page.url },
    });
  }
  if (path === "/api/jarvis/browser/form" && method === "POST") {
    const action = String(body.action ?? "");
    if (!action) return json({ ok: false, error: "form action chahiye" }, 400);
    const fields = (body.fields && typeof body.fields === "object" ? body.fields : {}) as Record<string, string>;
    const page = await openBrowserPage(action, { fetchFn: opts.fetchFn, signal: opts.signal },
      { method: String(body.method ?? "get"), fields, confirm: body.confirm === true });
    if (page.ok) await addItem(db, "browser_history", page.title || "form submit", page.url, "form", "");
    const prevFp = typeof body.prev_fingerprint === "string" ? body.prev_fingerprint : "";
    const changed = page.ok && prevFp ? page.fingerprint !== prevFp : undefined;
    return json({
      ok: page.ok, page,
      ...(changed !== undefined ? {
        changed,
        verify_note: changed
          ? "Form ke baad screen badla — fingerprint saboot hai."
          : "Form submit ke baad screen nahi badla — wahi page hai, dobara submit loop nahi chalega. Field/gate check karo.",
      } : {}),
      ...(page.ok ? {} : { error: page.error ?? "Form submit fail — purana screen waisa hi hai." }),
      alternative: { label: "Form wala page naye browser tab me kholo", url: page.url },
    });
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
    if (sources.length && (opts.geminiKey || opts.groqKey)) {
      const llm = await askLlm(
        `Topic: ${topic}\nSources:\n${sources.map((s, i) => `[${i + 1}] ${s.title}: ${s.excerpt}`).join("\n")}\nIn sources ke aadhar par Hinglish report likho: mukhya baatein, alag raay ho to woh, nishkarsh. Source number [1] jaise cite karo. Sources se bahar guess mat karo.`,
        opts);
      if (llm.ok) synthesis = `${llm.reply ?? ""}\n\n(Saar banaya: ${llm.model ?? "AI"} · key: ${llm.key_source ?? "hub key"})`;
    }
    const sourceLabel = sources.length
      ? "scraped pages/Wikipedia snippets par aadharit — AI Mode/grounded jawab nahi"
      : "koi source nahi mila — grounded dawa nahi";
    const report = [
      `# Deep Research: ${topic}`,
      `\nSource label: ${sourceLabel}.`,
      synthesis ? `\n## Saar (LLM synthesis, scraped sources par aadharit)\n${synthesis}` : "\n## Saar\nLLM synthesis nahi hua (key nahi ya fail) — neeche sources ke asal excerpt hain, guess nahi.",
      "\n## Sources",
      ...(sources.length ? sources.map((s, i) => `[${i + 1}] ${s.title} — ${s.url}\n${s.excerpt}`) : ["Koi source nahi mila — topic badal kar ya URL dekar dobara try karo."]),
      "\n## Seema\nReport inhi sources tak hai; paisa/OTP/captcha wala kaam isse nahi hota. AI Mode live search phone par hai, web me scraped route chala.",
    ].join("\n");
    const item = await addItem(db, "research", topic, report.slice(0, 4000), sources.length ? "done" : "no-source");
    return json({ ok: true, topic, sources: sources.map((s) => ({ url: s.url, title: s.title })), report, item,
      source: { kind: sources.length ? "scraped" : "none", label: sourceLabel, urls: sources.map((s) => s.url) } });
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

