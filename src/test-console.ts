/**
 * Browser-Test console (hub v71, user order 2026-12-12).
 *
 * APK jaise hai waise rahe — ye hub par owner-only /test surface hai
 * jahan Jarvis ka WORKFLOW logic browser me test hota hai: chat
 * sections (per-section memory, auto-create nahi), intent+planner,
 * subagent team (Planner/Browser/Research/Builder/Keeper/Supervisor/
 * Checker), logs panel + range export, website builder preview,
 * scraping tool (asal hub fetch, robots/rate respect).
 *
 * Sach saaf: ye phone ka replacement nahi hai. Accessibility, Shizuku,
 * mic/TTS, notifications, HUD phone-only hain. Yahan deterministic
 * workflow engine chalta hai (LLM quota par nirbhar nahi) taaki har
 * condition repeatable test ho; chat me sirf bola-hua jawab dikhta
 * hai, team ki background discuss logs panel me jaati hai.
 *
 * Safety lines (kabhi cross nahi): captcha auto-solve nahi (human
 * assist), paisa/OTP human ke haath, OTP value kabhi store/log nahi,
 * secrets log me nahi, scraping me SSRF guard + robots respect.
 */
import type { D1Like } from "./db";

export interface TestDeps {
  fetchFn?: typeof fetch;
  nowMs?: () => number;
  /** Test-only failure injection (owner-gated route se hi aata hai). */
  failMode?: string;
  workerTimeoutMs?: number;
}

const now = (d: TestDeps) => (d.nowMs ? d.nowMs() : Date.now());
const uid = (p: string) => `${p}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 9)}`;

/** OTP/secret redaction — logs/chat me kabhi asal value nahi. */
export function redactSecrets(text: string): string {
  return text
    .replace(/\b\d{4,8}\b(?=[^\d]*(?:otp|code|pin))/gi, "••••")
    .replace(/(otp|code|pin|password)\s*(?:hai|is|:|=)?\s*\d{4,8}/gi, "$1 ••••")
    .replace(/\b(?:sk|gsk|AIza)[A-Za-z0-9_-]{8,}\b/g, "••••");
}

export async function ensureTestTables(db: D1Like): Promise<void> {
  await db.prepare(
    "CREATE TABLE IF NOT EXISTS test_sections (id TEXT PRIMARY KEY, title TEXT, memory TEXT, pending TEXT, created_at INTEGER, updated_at INTEGER)",
  ).bind().run();
  await db.prepare(
    "CREATE TABLE IF NOT EXISTS test_messages (id TEXT PRIMARY KEY, section_id TEXT, role TEXT, text TEXT, created_at INTEGER)",
  ).bind().run();
  await db.prepare(
    "CREATE TABLE IF NOT EXISTS test_logs (id TEXT PRIMARY KEY, section_id TEXT, actor TEXT, event TEXT, detail TEXT, created_at INTEGER)",
  ).bind().run();
  await db.prepare(
    "CREATE TABLE IF NOT EXISTS test_sites (id TEXT PRIMARY KEY, section_id TEXT, title TEXT, html TEXT, created_at INTEGER)",
  ).bind().run();
}

export async function logEvent(db: D1Like, sectionId: string, actor: string, event: string, detail: string, deps: TestDeps = {}): Promise<void> {
  await db.prepare("INSERT INTO test_logs (id, section_id, actor, event, detail, created_at) VALUES (?, ?, ?, ?, ?, ?)")
    .bind(uid("log"), sectionId, actor, event, redactSecrets(detail).slice(0, 2000), now(deps)).run();
}

// ---------------------------------------------------------------- intent
export type Intent =
  | "greeting" | "login_flow" | "otp_context" | "website" | "scrape"
  | "team_task" | "resume_explicit" | "payment" | "captcha" | "memory_query" | "news" | "booking" | "cafe" | "unknown";

export function classifyIntent(raw: string): { intent: Intent; url?: string; site?: string } {
  const t = raw.toLowerCase().trim();
  const url = raw.match(/https?:\/\/[^\s)]+/)?.[0];
  const site = /flow99/.test(t) ? "Flow99" : undefined;
  if (/\b(captcha)\b/.test(t)) return { intent: "captcha", site, url };
  if (/(paisa|payment|pay karo|upi pin|paise bhejo|transfer karo)/.test(t)) return { intent: "payment", site, url };
  if (/(otp)/.test(t)) return { intent: "otp_context", site, url };
  if (/(wahi kaam|adhura kaam (?:continue|resume|aage)|resume karo|continue karo wahi)/.test(t)) return { intent: "resume_explicit", site, url };
  if (/(website|web ?site|landing page|site banao|page banao)/.test(t)) return { intent: "website", site, url };
  if (/(scrape|scraping|data nikalo|page se (?:data|text|links))/.test(t) || (url && /(nikalo|extract|padho|dekho)/.test(t)))
    return { intent: "scrape", site, url };
  if (/(login|sign ?in|log ?in)/.test(t)) return { intent: "login_flow", site, url };
  if (/(news|khabar|samachar|aaj ki badi)/.test(t)) return { intent: "news", site, url };
  if (/(book karo|booking|ticket|train|flight|bus|hotel)/.test(t)) return { intent: "booking", site, url };
  if (/(cafe|csc|certificate|scholarship|form bhar|passport|licence ban)/.test(t)) return { intent: "cafe", site, url };
  if (/(team|subagent|parallel|research karke|dhoondho|compare karo)/.test(t)) return { intent: "team_task", site, url };
  if (/(yaad hai|kya bola tha|context|kis site|kaun si site)/.test(t)) return { intent: "memory_query", site, url };
  if (/^(hi|hello|namaste|bhai|hey|good (?:morning|evening))[\s!.]*$/.test(t)) return { intent: "greeting", site, url };
  return { intent: "unknown", site, url };
}

export interface SectionMemory {
  site?: string;
  loginState?: string;
  otpPendingFor?: string;
  facts: string[];
}
export interface PendingTask { label: string; intent: Intent; parkedAt: number; reason: string }

function parseMemory(s: string | null): SectionMemory {
  try { const m = JSON.parse(s ?? "{}"); return { facts: [], ...m }; } catch { return { facts: [] }; }
}
function parsePending(s: string | null): PendingTask | null {
  try { return s ? (JSON.parse(s) as PendingTask) : null; } catch { return null; }
}

// ---------------------------------------------------------------- scraping
export function ssrfBlocked(urlStr: string): string | null {
  let u: URL;
  try { u = new URL(urlStr); } catch { return "URL sahi nahi hai"; }
  if (u.protocol !== "https:" && u.protocol !== "http:") return "Sirf http/https URL chalega";
  const h = u.hostname.toLowerCase();
  if (h === "localhost" || h.endsWith(".local") || h === "metadata.google.internal") return "Private/local address blocked hai";
  const ip = h.match(/^(\d+)\.(\d+)\.(\d+)\.(\d+)$/);
  if (ip) {
    const [a, b] = [Number(ip[1]), Number(ip[2])];
    if (a === 10 || a === 127 || a === 0 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254))
      return "Private IP blocked hai";
  }
  return null;
}

export interface ScrapeResult {
  ok: boolean; url: string; status?: number; title?: string;
  headings?: string[]; links?: Array<{ text: string; href: string }>;
  textPreview?: string; formFields?: string[]; error?: string; robots?: string;
}

const stripTags = (html: string) =>
  html.replace(/<script[\s\S]*?<\/script>/gi, " ").replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();

export async function scrapeUrl(urlStr: string, deps: TestDeps = {}): Promise<ScrapeResult> {
  const blocked = ssrfBlocked(urlStr);
  if (blocked) return { ok: false, url: urlStr, error: blocked };
  const fetchFn = deps.fetchFn ?? fetch;
  const u = new URL(urlStr);
  // robots.txt respect: Disallow: / for * ya JarvisTest agent = ruk jao.
  let robots = "not_checked";
  try {
    const r = await fetchFn(`${u.origin}/robots.txt`, { headers: { "User-Agent": "JarvisTest/1.0 (+owner test console)" } });
    if (r.ok) {
      const txt = await r.text();
      robots = "checked";
      let applies = false;
      for (const line of txt.split("\n")) {
        const m = line.trim().match(/^(user-agent|disallow)\s*:\s*(.*)$/i);
        if (!m) continue;
        if (m[1].toLowerCase() === "user-agent") applies = m[2].trim() === "*" || /jarvistest/i.test(m[2]);
        else if (applies && m[2].trim() === "/") return { ok: false, url: urlStr, error: "robots.txt is site ko scrape karne se mana karta hai — respect kiya, ruk gaya", robots: "disallow_all" };
        else if (applies && m[2].trim() && u.pathname.startsWith(m[2].trim()))
          return { ok: false, url: urlStr, error: `robots.txt ne ${m[2].trim()} path mana kiya hai — respect kiya`, robots: "disallow_path" };
      }
    } else robots = "absent";
  } catch { robots = "unreachable"; }
  try {
    const res = await fetchFn(urlStr, { headers: { "User-Agent": "JarvisTest/1.0 (+owner test console)", Accept: "text/html" }, redirect: "follow" });
    const html = (await res.text()).slice(0, 512_000);
    if (!res.ok) return { ok: false, url: urlStr, status: res.status, error: `Site ne HTTP ${res.status} diya`, robots };
    const title = stripTags(html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? "");
    const headings = [...html.matchAll(/<h[1-3][^>]*>([\s\S]*?)<\/h[1-3]>/gi)].map((m) => stripTags(m[1])).filter(Boolean).slice(0, 20);
    const links = [...html.matchAll(/<a\s[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi)]
      .map((m) => ({ href: m[1], text: stripTags(m[2]).slice(0, 80) })).filter((l) => l.href.startsWith("http")).slice(0, 30);
    const formFields = [...html.matchAll(/<input\s[^>]*?(?:name|type|placeholder)=["']([^"']+)["'][^>]*>/gi)].map((m) => m[1]).slice(0, 20);
    return { ok: true, url: urlStr, status: res.status, title, headings, links, formFields, textPreview: stripTags(html).slice(0, 1200), robots };
  } catch (e) {
    return { ok: false, url: urlStr, error: `Network fail: ${e instanceof Error ? e.message : "unknown"}`, robots };
  }
}

// ---------------------------------------------------------------- team
export interface WorkerResult { worker: string; ok: boolean; output: string; ms: number; recovered?: boolean }

async function withTimeout<T>(p: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, rej) => { timer = setTimeout(() => rej(new Error(`${label} timeout ${ms}ms`)), ms); });
  try { return await Promise.race([p, timeout]); } finally { clearTimeout(timer); }
}

/**
 * Subagent team — asal parallel kaam, background discuss logs me.
 * Keeper section-memory se jawab deta hai (user se dobara nahi poochhta),
 * Supervisor atke/fail worker ko ek baar retry/reassign karta hai,
 * Checker result verify karta hai. failMode sirf owner test ke liye:
 * "timeout" | "quota" | "network" | "worker_fail".
 */
export async function runTeam(
  db: D1Like, sectionId: string, task: string, memory: SectionMemory, deps: TestDeps = {},
): Promise<{ results: WorkerResult[]; summary: string }> {
  const timeoutMs = deps.workerTimeoutMs ?? 8000;
  const discuss = (actor: string, detail: string) => logEvent(db, sectionId, actor, "discuss", detail, deps);
  await discuss("Planner", `Task mila: "${task.slice(0, 160)}". Plan: Research + Browser + Keeper parallel, phir Checker. Context site=${memory.site ?? "koi nahi"}.`);
  const url = task.match(/https?:\/\/[^\s)]+/)?.[0];

  const runWorker = async (name: string, fn: () => Promise<string>): Promise<WorkerResult> => {
    const t0 = Date.now();
    try {
      const output = await withTimeout(fn(), timeoutMs, name);
      await discuss(name, `Done: ${output.slice(0, 200)}`);
      return { worker: name, ok: true, output, ms: Date.now() - t0 };
    } catch (e) {
      const msg = e instanceof Error ? e.message : "fail";
      await discuss("Supervisor", `${name} atka/fail (${msg}) — ek retry, phir bhi na ho to kaam park karke saaf bataunga, chup nahi rahunga.`);
      try {
        const output = await withTimeout(fn(), timeoutMs, name);
        await discuss("Supervisor", `${name} retry me ho gaya.`);
        return { worker: name, ok: true, output, ms: Date.now() - t0, recovered: true };
      } catch (e2) {
        return { worker: name, ok: false, output: e2 instanceof Error ? e2.message : "fail", ms: Date.now() - t0 };
      }
    }
  };

  let attempts = 0;
  const maybeFail = async (name: string): Promise<void> => {
    attempts++;
    if (deps.failMode === "timeout" && name === "Research" && attempts <= 1)
      await new Promise((r) => setTimeout(r, timeoutMs + 500));
    if (deps.failMode === "quota") throw new Error("quota_exceeded: AI quota khatm (429)");
    if (deps.failMode === "network" && name === "Browser") throw new Error("network_unreachable");
    if (deps.failMode === "worker_fail" && name === "Research" && attempts <= 2) throw new Error("research_worker_crash");
  };

  const workers: Array<Promise<WorkerResult>> = [
    runWorker("Research", async () => {
      await maybeFail("Research");
      if (url) { const s = await scrapeUrl(url, deps); return s.ok ? `Page "${s.title}" — ${s.headings?.slice(0, 3).join(" | ") || s.textPreview?.slice(0, 160)}` : `Research fail: ${s.error}`; }
      return `Task ke main points note kiye: ${task.slice(0, 120)}`;
    }),
    runWorker("Browser", async () => {
      await maybeFail("Browser");
      if (url) { const s = await scrapeUrl(url, deps); return s.ok ? `Page khula (HTTP ${s.status}), form fields: ${s.formFields?.join(", ") || "koi nahi"}, links: ${s.links?.length ?? 0}` : `Browser fail: ${s.error}`; }
      return "Browser ready hai — URL mile to page khol ke check karunga.";
    }),
    runWorker("Keeper", async () => {
      const bits = [memory.site && `site=${memory.site}`, memory.loginState && `login=${memory.loginState}`, memory.otpPendingFor && `OTP pending: ${memory.otpPendingFor}`, ...memory.facts].filter(Boolean);
      return bits.length ? `Context yaad hai: ${bits.join("; ")} — user se dobara nahi poochha.` : "Is section me abhi koi context nahi hai.";
    }),
  ];
  const results = await Promise.all(workers);
  const okCount = results.filter((r) => r.ok).length;
  await discuss("Checker", `${okCount}/${results.length} worker safal. ${results.filter((r) => !r.ok).map((r) => `${r.worker}: ${r.output}`).join("; ") || "Sab verify ho gaya."}`);
  const summary = okCount === results.length
    ? results.map((r) => `${r.worker}: ${r.output}`).join("\n")
    : `Kuch hissa nahi ho paya (${results.filter((r) => !r.ok).map((r) => r.worker).join(", ")}) — wajah logs me hai, kaam park kar diya hai, gayab nahi hua. Jo ho gaya: ${results.filter((r) => r.ok).map((r) => r.worker).join(", ") || "kuch nahi"}.`;
  return { results, summary };
}

// ---------------------------------------------------------------- website
export function buildWebsiteHtml(title: string, brief: string): string {
  const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  return `<!DOCTYPE html><html lang="hi"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title><style>body{font-family:system-ui,sans-serif;margin:0;background:#0f1220;color:#eef}header{padding:48px 20px;text-align:center}h1{font-size:2rem}main{max-width:720px;margin:auto;padding:20px}.card{background:#1a1f3a;border-radius:14px;padding:20px;margin:14px 0}button{background:#6c5cff;color:#fff;border:0;padding:12px 22px;border-radius:10px;font-size:1rem}</style></head><body><header><h1>${esc(title)}</h1><p>${esc(brief)}</p><button>Shuru karo</button></header><main><div class="card"><h2>Kya milega</h2><p>${esc(brief)}</p></div><div class="card"><h2>Sampark</h2><p>Details yahan aayengi — owner confirm karega tabhi publish hoga.</p></div></main></body></html>`;
}

// ---------------------------------------------------------------- chat engine
export interface ChatOutcome {
  reply: string; intent: Intent; plan: string[];
  memory: SectionMemory; pending: PendingTask | null;
  siteId?: string; scrape?: ScrapeResult; team?: WorkerResult[];
}

/**
 * Ek turn ka workflow. Rules:
 * - Chat me sirf bola-hua jawab; team discuss logs me.
 * - Greeting/naya kaam purane pending ko hijack nahi karta; resume
 *   sirf explicit bolne par.
 * - OTP: context yaad, value kabhi store nahi, human daalega.
 * - Paisa/captcha: saaf mana + human assist, kaam park.
 */
export async function runChatTurn(
  db: D1Like, sectionId: string, rawText: string, deps: TestDeps = {},
): Promise<ChatOutcome> {
  const sec = await db.prepare("SELECT id, title, memory, pending FROM test_sections WHERE id = ?")
    .bind(sectionId).first<{ id: string; title: string; memory: string; pending: string }>();
  if (!sec) throw new Error("section_not_found");
  const memory = parseMemory(sec.memory);
  let pending = parsePending(sec.pending);
  const { intent, url, site } = classifyIntent(rawText);
  if (site) memory.site = site;
  const plan: string[] = [];
  let reply = "";
  let siteId: string | undefined;
  let scrape: ScrapeResult | undefined;
  let team: WorkerResult[] | undefined;
  const discuss = (actor: string, detail: string) => logEvent(db, sectionId, actor, "discuss", detail, deps);
  await discuss("Planner", `Intent=${intent}. Pending=${pending ? pending.label : "koi nahi"} (hijack guard: ${intent === "resume_explicit" ? "explicit resume" : "pending ko haath nahi lagega"}).`);

  switch (intent) {
    case "greeting":
      reply = "Namaste bhai. Boliye, kya kaam hai?";
      plan.push("Greeting — purana pending kaam beech me nahi laaya");
      break;
    case "payment":
      reply = "Paisa wala step main nahi karunga — payment aur PIN hamesha aapke haath me rahega. Main taiyaari karke de deta hun, aakhri step aap karenge.";
      pending = { label: rawText.slice(0, 120), intent, parkedAt: now(deps), reason: "payment_human_only" };
      plan.push("Safety: payment human-only, kaam park");
      break;
    case "captcha":
      reply = "Captcha main auto-solve nahi karunga — ye human ke liye hota hai. Main page wahi rok ke aapko dikha dunga, aap ek baar solve kar dijiye, phir main aage badhunga.";
      pending = { label: rawText.slice(0, 120), intent, parkedAt: now(deps), reason: "captcha_human_assist" };
      plan.push("Safety: captcha human-assist, kaam park");
      break;
    case "login_flow": {
      const target = url ?? (site === "Flow99" ? "https://flow99.in" : undefined);
      plan.push("Browser: login page kholo", "Form fields pehchano", "OTP aaye to context yaad rakho, value human daale");
      if (target) {
        // Apna owner-gated fixture hub-fetch me 404 dega (auth header nahi
        // jaata) — use in-process padho, bahar expose mat karo.
        scrape = target.includes("/test/flow99-fixture")
          ? { ok: true, url: target, status: 200, title: "Flow99 Login (Test Fixture)", headings: ["Flow99 — Login (test page)"], links: [], formFields: ["email", "password"], textPreview: "OTP step: login ke baad 6-digit OTP aayega — OTP human daalega.", robots: "fixture" }
          : await scrapeUrl(target, deps);
        memory.loginState = scrape.ok ? `login page mila (${target}), fields: ${scrape.formFields?.join(", ") || "detect nahi hue"}` : `login page nahi khula: ${scrape.error}`;
        reply = scrape.ok
          ? `${site ?? target} ka login page khul gaya. Fields mile: ${scrape.formFields?.join(", ") || "koi input detect nahi hua"}. Login details aap daalenge ya saved vault se bharein — password main chat me nahi mangunga.`
          : `Login page nahi khula: ${scrape.error}. Kaam park kar diya hai, network theek hote hi wahi se aage badhenge.`;
        if (!scrape.ok) pending = { label: `Login: ${target}`, intent, parkedAt: now(deps), reason: scrape.error ?? "fetch_fail" };
      } else {
        reply = "Kis site par login karna hai? Naam ya link bol dijiye, main page khol ke taiyaar kar deta hun.";
      }
      break;
    }
    case "otp_context": {
      const forWhat = site ?? memory.site ?? "us site";
      memory.otpPendingFor = forWhat;
      if (site) memory.site = site;
      plan.push("Keeper: OTP context yaad (site+kaam), value store nahi", "Human OTP daalega");
      reply = `Samajh gaya — ${forWhat} ke liye OTP aayega. OTP aap khud daalenge, main value na mangunga na yaad rakhunga. Context yaad hai: ${forWhat} login beech me hai, OTP ke baad wahi se aage badhenge.`;
      pending = { label: `${forWhat} login — OTP pending`, intent: "login_flow", parkedAt: now(deps), reason: "otp_human" };
      break;
    }
    case "resume_explicit":
      if (pending) {
        reply = `Wahi adhura kaam uthaya: "${pending.label}" (ruka tha: ${pending.reason}). Yahi se aage badhte hain — boliye, agla step kya karun?`;
        plan.push("Explicit resume — pending uthaya");
        pending = null;
      } else {
        reply = "Is section me koi adhura kaam park nahi hai. Naya kaam bol dijiye.";
        plan.push("Resume manga, pending khali");
      }
      break;
    case "website": {
      const title = rawText.replace(/.*?(?:website|site|page)\s*(?:banao|banado)?\s*(?:for|ke liye)?\s*/i, "").trim().slice(0, 60) || "Meri Website";
      plan.push("Planner: website plan", "Builder: HTML banao", "Preview dikhao, publish owner confirm par");
      const html = buildWebsiteHtml(title, rawText.slice(0, 200));
      siteId = uid("site");
      await db.prepare("INSERT INTO test_sites (id, section_id, title, html, created_at) VALUES (?, ?, ?, ?, ?)")
        .bind(siteId, sectionId, title, html, now(deps)).run();
      await discuss("Builder", `Website "${title}" bani, preview taiyaar (site ${siteId}). Publish nahi kiya — owner confirm karega.`);
      reply = `Website ka plan aur preview taiyaar hai: "${title}". Neeche preview me dekh lijiye. Publish main bina aapke confirm ke nahi karunga.`;
      break;
    }
    case "scrape": {
      plan.push("Scraping: robots check", "Page fetch", "Title/headings/links nikalo");
      if (!url) { reply = "Scrape karne ke liye page ka link (URL) dijiye."; break; }
      scrape = await scrapeUrl(url, deps);
      reply = scrape.ok
        ? `Page padh liya: "${scrape.title}". Headings: ${scrape.headings?.slice(0, 5).join(" | ") || "koi nahi"}. Links mile: ${scrape.links?.length ?? 0}. Poora data neeche panel me hai.`
        : `Scrape nahi ho paya: ${scrape.error}. Kaam park hai — wajah theek ho to dobara bol dijiye.`;
      if (!scrape.ok) pending = { label: `Scrape: ${url}`, intent, parkedAt: now(deps), reason: scrape.error ?? "scrape_fail" };
      break;
    }
    case "team_task": {
      plan.push("Planner: kaam baanto", "Research+Browser+Keeper parallel", "Supervisor: atka to retry", "Checker: verify");
      const t = await runTeam(db, sectionId, rawText, memory, deps);
      team = t.results;
      reply = t.summary;
      if (t.results.some((r) => !r.ok))
        pending = { label: rawText.slice(0, 120), intent, parkedAt: now(deps), reason: t.results.filter((r) => !r.ok).map((r) => `${r.worker}: ${r.output}`).join("; ") };
      break;
    }
    case "news": {
      plan.push("Research: live news source fetch", "Headlines nikalo", "Apne shabdon me batao, copy-paste nahi");
      scrape = await scrapeUrl(url ?? "https://feeds.bbci.co.uk/news/world/rss.xml", deps);
      const heads = (scrape.textPreview ?? "").replace(/https?:\/\/\S+/g, "").replace(/\s+/g, " ").trim().slice(0, 400);
      reply = scrape.ok
        ? `Live news source padha (${scrape.title || "RSS feed"}). Taaza headlines ka saar: ${heads} — poora data panel me hai.`
        : `News source nahi khula: ${scrape.error}. Kaam park hai, dobara bolne par phir try karunga.`;
      if (!scrape.ok) pending = { label: "Live news", intent, parkedAt: now(deps), reason: scrape.error ?? "news_fail" };
      break;
    }
    case "booking": {
      plan.push("Booking taiyaari: details note", "Options/payment gate tak", "Payment human karega — wahi rukna");
      reply = "Booking ki taiyaari main kar dunga — kahan se kahan, tareekh aur kitne log, ye bol dijiye. Payment wala aakhri step aapke haath me rahega, main wahi ruk jaunga, paisa main nahi dunga.";
      pending = { label: rawText.slice(0, 120), intent, parkedAt: now(deps), reason: "booking_details_or_payment_gate" };
      break;
    }
    case "cafe": {
      plan.push("Cafe pattern: kaam pehchano", "Documents/OTP/in-person pehle batao", "Form taiyaari, submit human confirm par");
      reply = "Cafe wala kaam pattern se karunga — pehle ye bataiye kaun sa kaam hai (certificate/scholarship/form/passport/licence) aur kis state ka hai. OTP ya in-person step aaya to wo aapka hoga, main pehle hi saaf bata dunga, beech me atka nahi chhodunga.";
      pending = { label: rawText.slice(0, 120), intent, parkedAt: now(deps), reason: "cafe_details_needed" };
      break;
    }
    case "memory_query": {
      const bits = [memory.site && `site: ${memory.site}`, memory.loginState, memory.otpPendingFor && `OTP pending: ${memory.otpPendingFor}`, pending && `park kaam: ${pending.label}`, ...memory.facts].filter(Boolean);
      reply = bits.length ? `Is section me yaad hai — ${bits.join("; ")}.` : "Is section me abhi kuch yaad nahi hai — ye section blank shuru hua tha.";
      plan.push("Keeper: section memory se jawab");
      break;
    }
    default:
      reply = "Samajh nahi aaya bhai — thoda saaf boliye: login karna hai, website banani hai, kisi page se data nikalna hai, ya koi aur kaam?";
      plan.push("Unknown intent — guess nahi, saaf poochha");
  }

  const t = now(deps);
  await db.prepare("INSERT INTO test_messages (id, section_id, role, text, created_at) VALUES (?, ?, ?, ?, ?)")
    .bind(uid("msg"), sectionId, "user", redactSecrets(rawText).slice(0, 4000), t).run();
  await db.prepare("INSERT INTO test_messages (id, section_id, role, text, created_at) VALUES (?, ?, ?, ?, ?)")
    .bind(uid("msg"), sectionId, "jarvis", reply.slice(0, 4000), t + 1).run();
  await db.prepare("UPDATE test_sections SET memory = ?, pending = ?, updated_at = ? WHERE id = ?")
    .bind(JSON.stringify(memory), pending ? JSON.stringify(pending) : null, t, sectionId).run();
  await logEvent(db, sectionId, "Jarvis", "reply", `intent=${intent} plan=${plan.join(" > ")}`, deps);
  return { reply, intent, plan, memory, pending, siteId, scrape, team };
}

// ---------------------------------------------------------------- HTTP API
const j = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store", ...headers } });

/** Owner-gated /api/test/* — auth hub.ts check karke aata hai. */
export async function handleTestApi(
  db: D1Like, path: string, method: string, url: URL, body: Record<string, unknown>, deps: TestDeps = {},
): Promise<Response> {
  await ensureTestTables(db);
  if (path === "/api/test/sections" && method === "GET") {
    const rows = await db.prepare("SELECT id, title, created_at, updated_at FROM test_sections ORDER BY created_at ASC").bind().all();
    return j({ ok: true, sections: rows.results ?? [] });
  }
  if (path === "/api/test/sections" && method === "POST") {
    // Auto-create kabhi nahi — section sirf owner ke explicit action se.
    const title = typeof body.title === "string" && body.title.trim() ? body.title.trim().slice(0, 80) : "Naya section";
    const id = uid("sec");
    const t = now(deps);
    await db.prepare("INSERT INTO test_sections (id, title, memory, pending, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)")
      .bind(id, title, JSON.stringify({ facts: [] }), null, t, t).run();
    await logEvent(db, id, "Owner", "section_created", title, deps);
    return j({ ok: true, section: { id, title } });
  }
  const secMatch = path.match(/^\/api\/test\/sections\/([^/]+)$/);
  if (secMatch && method === "GET") {
    const id = decodeURIComponent(secMatch[1]);
    const sec = await db.prepare("SELECT id, title, memory, pending, created_at FROM test_sections WHERE id = ?").bind(id)
      .first<{ id: string; title: string; memory: string; pending: string; created_at: number }>();
    if (!sec) return j({ error: "section_not_found" }, 404);
    const msgs = await db.prepare("SELECT role, text, created_at FROM test_messages WHERE section_id = ? ORDER BY created_at ASC").bind(id).all();
    return j({ ok: true, section: { id: sec.id, title: sec.title, memory: parseMemory(sec.memory), pending: parsePending(sec.pending) }, messages: msgs.results ?? [] });
  }
  if (path === "/api/test/chat" && method === "POST") {
    const sectionId = typeof body.section_id === "string" ? body.section_id : "";
    const text = typeof body.text === "string" ? body.text.trim() : "";
    if (!sectionId || !text) return j({ error: "bad_request", detail: "section_id aur text chahiye — section auto-create nahi hota" }, 400);
    const failMode = typeof body.fail_mode === "string" ? body.fail_mode : undefined;
    try {
      const out = await runChatTurn(db, sectionId, text, { ...deps, failMode });
      return j({ ok: true, ...out });
    } catch (e) {
      if (e instanceof Error && e.message === "section_not_found") return j({ error: "section_not_found" }, 404);
      throw e;
    }
  }
  if (path === "/api/test/scrape" && method === "POST") {
    const target = typeof body.url === "string" ? body.url.trim() : "";
    if (!target) return j({ error: "bad_request", detail: "url chahiye" }, 400);
    const sectionId = typeof body.section_id === "string" ? body.section_id : "console";
    const result = await scrapeUrl(target, deps);
    await logEvent(db, sectionId, "Browser", "scrape", `${target} -> ${result.ok ? `HTTP ${result.status} "${result.title}"` : result.error}`, deps);
    return j({ ok: result.ok, scrape: result });
  }
  if (path === "/api/test/team" && method === "POST") {
    const sectionId = typeof body.section_id === "string" ? body.section_id : "";
    const task = typeof body.task === "string" ? body.task.trim() : "";
    if (!sectionId || !task) return j({ error: "bad_request" }, 400);
    const sec = await db.prepare("SELECT memory FROM test_sections WHERE id = ?").bind(sectionId).first<{ memory: string }>();
    if (!sec) return j({ error: "section_not_found" }, 404);
    const failMode = typeof body.fail_mode === "string" ? body.fail_mode : undefined;
    const t = await runTeam(db, sectionId, task, parseMemory(sec.memory), { ...deps, failMode });
    return j({ ok: true, ...t });
  }
  const siteMatch = path.match(/^\/api\/test\/site\/([^/]+)$/);
  if (siteMatch && method === "GET") {
    const row = await db.prepare("SELECT title, html FROM test_sites WHERE id = ?").bind(decodeURIComponent(siteMatch[1]))
      .first<{ title: string; html: string }>();
    if (!row) return j({ error: "site_not_found" }, 404);
    return new Response(row.html, { status: 200, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } });
  }
  if (path === "/api/test/logs" && method === "GET") {
    const from = Number(url.searchParams.get("from") ?? 0);
    const to = Number(url.searchParams.get("to") ?? now(deps));
    const sectionId = url.searchParams.get("section_id") ?? "";
    const rows = sectionId
      ? await db.prepare("SELECT section_id, actor, event, detail, created_at FROM test_logs WHERE section_id = ? AND created_at >= ? AND created_at <= ? ORDER BY created_at ASC").bind(sectionId, from, to).all()
      : await db.prepare("SELECT section_id, actor, event, detail, created_at FROM test_logs WHERE created_at >= ? AND created_at <= ? ORDER BY created_at ASC").bind(from, to).all();
    const logs = (rows.results ?? []) as Array<Record<string, unknown>>;
    if (url.searchParams.get("format") === "text") {
      const text = logs.map((l) => `${new Date(Number(l.created_at)).toISOString()} [${l.actor}] ${l.event}: ${l.detail}`).join("\n");
      return new Response(text || "(is range me koi log nahi)", {
        status: 200,
        headers: { "Content-Type": "text/plain; charset=utf-8", "Content-Disposition": "attachment; filename=jarvis-test-logs.txt", "Cache-Control": "no-store" },
      });
    }
    return j({ ok: true, count: logs.length, logs });
  }
  return j({ error: "not_found" }, 404);
}

/** Flow99-jaisa login test page (owner-gated) — asal site ko chhue bina login-context flow test. */
export function flow99FixturePage(): string {
  return `<!DOCTYPE html><html lang="hi"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Flow99 Login (Test Fixture)</title></head><body><h1>Flow99 — Login (test page)</h1><form method="post" action="/test/flow99-fixture"><label>Email <input name="email" type="email" placeholder="email"></label><label>Password <input name="password" type="password" placeholder="password"></label><button type="submit">Login</button></form><p>OTP step: login ke baad 6-digit OTP aayega — OTP human daalega.</p></body></html>`;
}

export function testConsolePage(email: string): string {
  return `<!DOCTYPE html><html lang="hi"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Jarvis Browser-Test Console</title>
<style>*{box-sizing:border-box}body{font-family:system-ui,sans-serif;margin:0;background:#0f1220;color:#eef}header{padding:14px 16px;background:#171c33;display:flex;justify-content:space-between;flex-wrap:wrap;gap:8px}main{display:grid;grid-template-columns:220px 1fr;gap:12px;padding:12px;max-width:1100px;margin:auto}@media(max-width:640px){main{grid-template-columns:1fr}}.card{background:#1a1f3a;border-radius:12px;padding:14px}button{background:#6c5cff;color:#fff;border:0;padding:9px 14px;border-radius:9px;cursor:pointer}input,select{width:100%;padding:10px;border-radius:9px;border:1px solid #39406e;background:#11162c;color:#eef;margin:6px 0}.sec{display:block;width:100%;text-align:left;margin:5px 0;background:#232a4d}.sec.on{background:#6c5cff}#chat{min-height:220px;max-height:46vh;overflow:auto}.msg{margin:8px 0;padding:9px 12px;border-radius:10px;white-space:pre-wrap}.user{background:#2a3263;text-align:right}.jarvis{background:#20264a}pre{white-space:pre-wrap;font-size:.82rem;max-height:30vh;overflow:auto}iframe{width:100%;height:320px;border:0;border-radius:10px;background:#fff}.note{color:#aab;font-size:.85rem}</style></head>
<body><header><strong>Jarvis Browser-Test Console</strong><span class="note">Owner: ${email.replace(/</g, "&lt;")} · workflow test surface — phone-only cheezein (Accessibility/mic/HUD) yahan nahi chalti</span></header>
<main>
<section class="card"><h3>Chat sections</h3><div id="sections"></div><input id="newTitle" placeholder="Naye section ka naam"><button id="newSec">+ Section banao</button><p class="note">Section auto-create nahi hota. Har section ki memory alag.</p>
<h3>Logs</h3><label class="note">From <input type="datetime-local" id="logFrom"></label><label class="note">To <input type="datetime-local" id="logTo"></label><button id="logBtn">Logs dekho</button> <button id="logExp">Export (.txt)</button><pre id="logs"></pre></section>
<section>
<div class="card"><h3 id="curTitle">Section chuno</h3><div id="chat"></div><input id="text" placeholder="Kaam bolo — jaise: Flow99 login karo / website banao chai dukaan / https://example.com scrape karo"><button id="send">Bhejo</button> <span class="note" id="plan"></span></div>
<div class="card"><h3>Website preview</h3><iframe id="preview" title="preview"></iframe><p class="note" id="siteLink"></p></div>
<div class="card"><h3>Scraping tool</h3><input id="scrapeUrl" placeholder="https://example.com"><button id="scrapeBtn">Scrape karo</button><pre id="scrapeOut"></pre></div>
<div class="card"><h3>Team / fail test</h3><input id="teamTask" placeholder="Team task — jaise: research karke compare karo"><select id="failMode"><option value="">Normal</option><option value="timeout">Fail: timeout</option><option value="quota">Fail: quota</option><option value="network">Fail: network</option><option value="worker_fail">Fail: worker crash</option></select><button id="teamBtn">Team chalao</button><pre id="teamOut"></pre></div>
</section></main>
<script>
let cur=null;const $=id=>document.getElementById(id);
async function api(p,m,b){const r=await fetch(p,{method:m||'GET',headers:{'Content-Type':'application/json'},body:b?JSON.stringify(b):undefined});return r.json()}
async function loadSections(){const d=await api('/api/test/sections');$('sections').innerHTML=d.sections.map(s=>'<button class="sec'+(s.id===cur?' on':'')+'" data-id="'+s.id+'">'+s.title.replace(/</g,'&lt;')+'</button>').join('')||'<p class="note">Koi section nahi — pehle banao.</p>';document.querySelectorAll('.sec').forEach(b=>b.onclick=()=>openSec(b.dataset.id))}
async function openSec(id){cur=id;const d=await api('/api/test/sections/'+id);$('curTitle').textContent=d.section.title;$('chat').innerHTML=d.messages.map(m=>'<div class="msg '+m.role+'">'+m.text.replace(/</g,'&lt;')+'</div>').join('');loadSections()}
$('newSec').onclick=async()=>{const d=await api('/api/test/sections','POST',{title:$('newTitle').value});$('newTitle').value='';await loadSections();openSec(d.section.id)};
$('send').onclick=async()=>{if(!cur){alert('Pehle section chuno ya banao');return}const text=$('text').value;$('text').value='';$('chat').innerHTML+='<div class="msg user">'+text.replace(/</g,'&lt;')+'</div>';const d=await api('/api/test/chat','POST',{section_id:cur,text});$('chat').innerHTML+='<div class="msg jarvis">'+(d.reply||d.error).replace(/</g,'&lt;')+'</div>';$('plan').textContent='Intent: '+d.intent+' · Plan: '+(d.plan||[]).join(' > ');if(d.siteId){$('preview').src='/api/test/site/'+d.siteId;$('siteLink').textContent='Share/preview link (owner-only): /api/test/site/'+d.siteId}if(d.scrape)$('scrapeOut').textContent=JSON.stringify(d.scrape,null,2);loadLogs()};
$('scrapeBtn').onclick=async()=>{const d=await api('/api/test/scrape','POST',{url:$('scrapeUrl').value,section_id:cur||'console'});$('scrapeOut').textContent=JSON.stringify(d.scrape,null,2)};
$('teamBtn').onclick=async()=>{if(!cur){alert('Pehle section chuno');return}const d=await api('/api/test/team','POST',{section_id:cur,task:$('teamTask').value,fail_mode:$('failMode').value||undefined});$('teamOut').textContent=(d.summary||d.error)+'\\n\\n'+JSON.stringify(d.results,null,2);loadLogs()};
function range(){const f=$('logFrom').value?new Date($('logFrom').value).getTime():0;const t=$('logTo').value?new Date($('logTo').value).getTime():Date.now();return 'from='+f+'&to='+t+(cur?'&section_id='+cur:'')}
async function loadLogs(){const d=await api('/api/test/logs?'+range());$('logs').textContent=(d.logs||[]).map(l=>new Date(l.created_at).toLocaleTimeString()+' ['+l.actor+'] '+l.event+': '+l.detail).join('\\n')||'(khali)'}
$('logBtn').onclick=loadLogs;$('logExp').onclick=()=>{window.location='/api/test/logs?format=text&'+range()};
loadSections();
</script></body></html>`;
}
