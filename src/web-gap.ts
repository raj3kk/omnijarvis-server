/**
 * Web GAP band slices (hub v76, user order 2026-12-12 18:44 IST):
 * APK browser mechanism web me (tabs/history/click/type/login-context)
 * + parity GAP jo web me asal ho sakte hain (skill execute safe subset,
 * memory recall, logs PDF, deep research, MCP tool call, lookup gate).
 *
 * Sach seemayein: captcha auto-solve kabhi nahi (SL-4) — detect karke
 * human gate. Password/OTP/payment field kabhi bhara/bheja nahi jata
 * (vault auto-login design slot hai). Server extract me user ke
 * cookies nahi jate (cookie naam hi dikhta hai, value discard);
 * iframe mode me site user ke apne browser me khulti hai isliye
 * wahan login/session usi browser ka rehta hai — yahi continuity hai.
 */
import { redactSecrets, ssrfBlocked } from "./test-console";

const clean = (v: unknown, max = 2000) => redactSecrets(String(v ?? "")).slice(0, max);
const stripTags = (html: string) =>
  html.replace(/<script[\s\S]*?<\/script>/gi, " ").replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/\s+/g, " ").trim();

// ------------------------------------------------------------ browser
export interface BrowserFormField { name: string; type: string; label: string; blocked: boolean; blockReason?: string }
export interface BrowserForm { action: string; method: string; fields: BrowserFormField[] }
export interface BrowserPage {
  ok: boolean; url: string; requestedUrl?: string; fingerprint?: string;
  status?: number; title?: string;
  headings?: string[]; text?: string;
  links?: Array<{ text: string; href: string }>;
  forms?: BrowserForm[];
  frameable?: boolean; frameNote?: string;
  cookieNames?: string[]; captcha?: boolean; loginPage?: boolean;
  gate?: string; error?: string;
}

const BLOCKED_FIELD = /(pass(word)?|otp|pin|cvv|card|upi|secret|token)/i;

export function fieldBlocked(name: string, type: string): string | null {
  if (type === "password") return "password field — human khud bharega, Jarvis kabhi nahi (vault design slot)";
  if (BLOCKED_FIELD.test(name)) return "OTP/paisa/secret field — human gate, Jarvis kabhi nahi bharta";
  return null;
}

export function extractPage(html: string, baseUrl: string): Omit<BrowserPage, "ok" | "url"> {
  const title = stripTags(html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? "");
  const headings = [...html.matchAll(/<h[1-3][^>]*>([\s\S]*?)<\/h[1-3]>/gi)]
    .map((m) => stripTags(m[1])).filter(Boolean).slice(0, 20);
  const links: Array<{ text: string; href: string }> = [];
  for (const m of html.matchAll(/<a\s[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi)) {
    try {
      const href = new URL(m[1], baseUrl).toString();
      if (!/^https?:/.test(href)) continue;
      links.push({ text: stripTags(m[2]).slice(0, 80) || href, href });
    } catch { /* galat href skip */ }
    if (links.length >= 60) break;
  }
  const forms: BrowserForm[] = [];
  for (const fm of html.matchAll(/<form\b([^>]*)>([\s\S]*?)<\/form>/gi)) {
    const attrs = fm[1];
    const actionRaw = attrs.match(/action=["']([^"']*)["']/i)?.[1] ?? "";
    const method = (attrs.match(/method=["']([^"']*)["']/i)?.[1] ?? "get").toLowerCase();
    let action = baseUrl;
    try { action = new URL(actionRaw || baseUrl, baseUrl).toString(); } catch { /* base */ }
    const fields: BrowserFormField[] = [];
    for (const im of fm[2].matchAll(/<input\b([^>]*)>/gi)) {
      const a = im[1];
      const name = a.match(/name=["']([^"']+)["']/i)?.[1] ?? "";
      const type = (a.match(/type=["']([^"']+)["']/i)?.[1] ?? "text").toLowerCase();
      if (!name || ["hidden", "submit", "button", "image", "reset"].includes(type)) continue;
      const label = a.match(/placeholder=["']([^"']+)["']/i)?.[1] ?? name;
      const reason = fieldBlocked(name, type);
      fields.push({ name, type, label, blocked: !!reason, ...(reason ? { blockReason: reason } : {}) });
    }
    if (fields.length) forms.push({ action, method, fields: fields.slice(0, 20) });
    if (forms.length >= 10) break;
  }
  const captcha = /(captcha|recaptcha|hcaptcha|turnstile|i am not a robot|verify you are human)/i.test(html);
  const loginPage = forms.some((f) => f.fields.some((x) => x.type === "password"));
  return {
    title, headings, links, forms,
    text: clean(stripTags(html), 4000),
    captcha, loginPage,
    ...(captcha ? { gate: "Captcha dikha — auto-solve kabhi nahi (SL-4). Site iframe/naye tab me kholo aur khud solve karo; session wahi browser me rahega." } : {}),
    ...(!captcha && loginPage ? { gate: "Login page hai — password/OTP human khud bharega (iframe/naya tab, apna browser session). Jarvis context yaad rakhta hai, credential kabhi nahi." } : {}),
  };
}

export interface BrowserOpts { fetchFn?: typeof fetch; timeoutMs?: number; signal?: AbortSignal }

/** 2.0.2 parity (point 2): screen-change verify asal saboot se —
 *  final URL + title + text ka fingerprint. Same fingerprint matlab
 *  screen nahi badla; tab dobara tap/click loop nahi chalana. */
export function pageFingerprint(url: string, title: string, text: string): string {
  const raw = `${url}\n${title}\n${text.slice(0, 2000)}`;
  let h = 5381;
  for (let i = 0; i < raw.length; i++) h = ((h << 5) + h + raw.charCodeAt(i)) >>> 0;
  return `fp-${h.toString(16)}-${raw.length}`;
}
export const WEB_BROWSER_TIMEOUT_MS = 15_000;

export async function openBrowserPage(
  urlStr: string, opts: BrowserOpts = {},
  form?: { method: string; fields: Record<string, string>; confirm?: boolean },
): Promise<BrowserPage> {
  let target = urlStr.trim();
  if (target && !/^https?:\/\//i.test(target)) target = `https://${target}`;
  const blocked = ssrfBlocked(target);
  if (blocked) return { ok: false, url: target, error: blocked };
  if (form) {
    for (const [name, value] of Object.entries(form.fields)) {
      const reason = fieldBlocked(name, "");
      if (reason && value) return { ok: false, url: target, error: `Gate: ${name} — ${reason}`, gate: reason };
    }
    if (form.method.toLowerCase() === "post" && !form.confirm)
      return { ok: false, url: target, error: "POST submit se pehle confirm chahiye (site par asal badlav ho sakta hai)", gate: "confirm" };
  }
  const fetchFn = opts.fetchFn ?? fetch;
  const timeoutMs = opts.timeoutMs ?? WEB_BROWSER_TIMEOUT_MS;
  const ctrl = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; ctrl.abort(); }, timeoutMs);
  const onCallerAbort = () => ctrl.abort();
  opts.signal?.addEventListener("abort", onCallerAbort, { once: true });
  try {
    let res: Response;
    const headers = {
      "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120.0 Safari/537.36",
      Accept: "text/html",
    };
    if (form && form.method.toLowerCase() === "get") {
      const u = new URL(target);
      for (const [k, v] of Object.entries(form.fields)) if (v) u.searchParams.set(k, v);
      target = u.toString();
      res = await fetchFn(target, { headers, redirect: "follow", signal: ctrl.signal });
    } else if (form) {
      res = await fetchFn(target, {
        method: "POST", redirect: "follow",
        headers: { ...headers, "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams(form.fields).toString(),
        signal: ctrl.signal,
      });
    } else {
      res = await fetchFn(target, { headers, redirect: "follow", signal: ctrl.signal });
    }
    const html = (await res.text()).slice(0, 512_000);
    const xfo = (res.headers.get("x-frame-options") ?? "").toLowerCase();
    const csp = (res.headers.get("content-security-policy") ?? "").toLowerCase();
    const frameable = !xfo.includes("deny") && !xfo.includes("sameorigin") &&
      !(csp.includes("frame-ancestors") && !csp.includes("frame-ancestors *"));
    const setCookie = res.headers.get("set-cookie") ?? "";
    const cookieNames = setCookie
      ? [...setCookie.matchAll(/(?:^|,)\s*([A-Za-z0-9_\-]+)=/g)].map((m) => m[1]).slice(0, 20)
      : [];
    // Redirect ke baad asal final URL hi saboot hai, manga hua nahi.
    const finalUrl = res.url || target;
    const page = extractPage(html, finalUrl);
    return {
      ok: res.ok, url: finalUrl,
      ...(finalUrl !== target ? { requestedUrl: target } : {}),
      fingerprint: pageFingerprint(finalUrl, page.title ?? "", page.text ?? ""),
      status: res.status, ...page,
      frameable,
      frameNote: frameable
        ? "Site iframe allow karti hai — andar khulegi, login/session aapke browser ka rahega."
        : "Site iframe mana karti hai (X-Frame/CSP) — extract view dikh raha hai; asal login ke liye naya tab kholo, session wahi rahega.",
      cookieNames,
      ...(res.ok ? {} : { error: `Site ne HTTP ${res.status} diya` }),
    };
  } catch (e) {
    if (opts.signal?.aborted)
      return { ok: false, url: target, error: "Cancel ho gaya — page nahi khula, purana screen waisa hi hai." };
    if (timedOut)
      return { ok: false, url: target, error: `Timeout ${timeoutMs}ms — site ne jawab nahi diya. Purana screen waisa hi hai; dobara koshish karo, loop nahi chalega.` };
    return { ok: false, url: target, error: `Network fail: ${e instanceof Error ? e.message : "unknown"}` };
  } finally {
    clearTimeout(timer);
    opts.signal?.removeEventListener("abort", onCallerAbort);
  }
}

// ------------------------------------------------------- memory recall
const STOP = new Set(["hai", "hain", "kya", "ka", "ki", "ke", "me", "mein", "se", "ko", "aur", "ya", "the", "a", "an", "is", "of", "to", "mera", "meri", "mujhe", "batao", "yaad", "memory"]);
export function recallSearch<T extends { title?: unknown; body?: unknown }>(
  items: T[], query: string, limit = 5,
): Array<{ item: T; score: number; matched: string[] }> {
  const tokens = [...new Set(query.toLowerCase().split(/[^a-z0-9\u0900-\u097F]+/)
    .filter((t) => t.length >= 3 && !STOP.has(t)))];
  if (!tokens.length) return [];
  const scored = items.map((item) => {
    const hay = `${String(item.title ?? "")} ${String(item.body ?? "")}`.toLowerCase();
    const matched = tokens.filter((t) => hay.includes(t));
    // Title match zyada weight; pura phrase mile to bonus.
    const title = String(item.title ?? "").toLowerCase();
    let score = matched.length + matched.filter((t) => title.includes(t)).length;
    if (query.trim().length >= 6 && hay.includes(query.trim().toLowerCase())) score += 3;
    return { item, score, matched };
  }).filter((s) => s.score > 0);
  return scored.sort((a, b) => b.score - a.score).slice(0, limit);
}

// ------------------------------------------------------------- logs PDF
/** Asal minimal PDF (text pages) — koi library nahi, bytes valid. */
export function makePdf(title: string, lines: string[]): Uint8Array {
  const esc = (s: string) => s.replace(/[^\x20-\x7E]/g, "?").replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
  const wrap = (s: string) => {
    const out: string[] = [];
    let cur = s;
    while (cur.length > 95) { out.push(cur.slice(0, 95)); cur = cur.slice(95); }
    out.push(cur);
    return out;
  };
  const all = [title, "", ...lines.flatMap(wrap)].slice(0, 3000);
  const perPage = 48;
  const pages: string[][] = [];
  for (let i = 0; i < all.length; i += perPage) pages.push(all.slice(i, i + perPage));
  if (!pages.length) pages.push([title]);
  const objects: string[] = [];
  // 1 catalog, 2 pages, 3 font, phir har page: page obj + content obj
  const pageIds = pages.map((_, i) => 4 + i * 2);
  objects[1] = "<< /Type /Catalog /Pages 2 0 R >>";
  objects[2] = `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(" ")}] /Count ${pages.length} >>`;
  objects[3] = "<< /Type /Font /Subtype /Type1 /BaseFont /Courier >>";
  pages.forEach((pageLines, i) => {
    const contentId = 5 + i * 2;
    objects[pageIds[i]] = `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents ${contentId} 0 R /Resources << /Font << /F1 3 0 R >> >> >>`;
    const stream = ["BT /F1 10 Tf 40 800 Td 14 TL",
      ...pageLines.map((l) => `(${esc(l)}) Tj T*`), "ET"].join("\n");
    objects[contentId] = `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`;
  });
  let pdf = "%PDF-1.4\n";
  const offsets: number[] = [];
  const maxId = 3 + pages.length * 2;
  for (let id = 1; id <= maxId; id++) {
    offsets[id] = pdf.length;
    pdf += `${id} 0 obj\n${objects[id]}\nendobj\n`;
  }
  const xrefAt = pdf.length;
  pdf += `xref\n0 ${maxId + 1}\n0000000000 65535 f \n`;
  for (let id = 1; id <= maxId; id++) pdf += `${String(offsets[id]).padStart(10, "0")} 00000 n \n`;
  pdf += `trailer\n<< /Size ${maxId + 1} /Root 1 0 R >>\nstartxref\n${xrefAt}\n%%EOF`;
  return new TextEncoder().encode(pdf);
}

// ---------------------------------------------------------- skill run
export type SkillRunResult =
  | { ok: true; executor: string; output: string }
  | { ok: false; executor: "none"; output: string };

/** Safe subset mapping — jo yahan nahi, uska saaf mana wajah ke saath. */
export function skillExecutor(skill: { id?: unknown; name?: unknown; category?: unknown }): string | null {
  const hay = `${String(skill.id ?? "")} ${String(skill.name ?? "")} ${String(skill.category ?? "")}`.toLowerCase();
  if (/(caption|creator|hashtag|reel|shorts)/.test(hay)) return "caption";
  if (/(triage|notification|whatsapp.*sort|message.*sort)/.test(hay)) return "triage";
  if (/(cafe|certificate|scholarship|passport|licence|pan|voter|ration)/.test(hay)) return "cafe";
  if (/(booking|train|flight|bus|hotel|pnr|vehicle|shopping|result|job|nearby)/.test(hay)) return "common";
  if (/(scrap|web.*data|page.*read|browser|tab|history|cookie|download)/.test(hay)) return "browser";
  if (/(memory|recall|remember|yaad)/.test(hay)) return "memory";
  if (/(research|deep|report)/.test(hay)) return "research";
  if (/(log|export|pdf|chat-export)/.test(hay)) return "logs";
  if (/(website|site.*build|page.*build)/.test(hay)) return "website";
  if (/(calc|math|hisab|hisaab|budget|kharcha|daily-money|money)/.test(hay)) return "calc";
  if (/(summar|saar|note|text)/.test(hay)) return "summarize";
  return null;
}

export function skillManaReason(skill: { id?: unknown; name?: unknown }): string {
  const hay = `${String(skill.id ?? "")} ${String(skill.name ?? "")}`.toLowerCase();
  if (/(accessibility|shizuku|hud|overlay|call|mic|voice|swara|battery|notification.*read)/.test(hay))
    return "Ye skill phone ki asal taakat hai (Accessibility/Shizuku/mic/HUD) — web me mock nahi chalega, phone par chalegi.";
  if (/(pay|upi|otp|vault|login|password|captcha)/.test(hay))
    return "Paisa/OTP/vault/captcha human gate hai — web skill-runner ye kabhi khud nahi karega (SL-4).";
  if (/(gmail|drive|oauth|google)/.test(hay))
    return "Gmail/Drive asal OAuth data phone se juda hai — web me data ka jhootha dawa nahi.";
  return "Is skill ka web executor abhi safe subset me nahi hai — catalogue me hai, phone par chalegi; web me fake run nahi dikhayenge.";
}

/** Safe arithmetic: sirf ank + - * / ( ) . — eval nahi, chhota parser. */
export function safeCalc(expr: string): { ok: boolean; value?: number; error?: string } {
  const s = expr.replace(/,/g, "").replace(/₹|rs\.?/gi, "").trim();
  if (!/^[\d\s+\-*/().%]+$/.test(s) || !/\d/.test(s)) return { ok: false, error: "Sirf ank aur + - * / ( ) % wala hisaab chalega" };
  let i = 0;
  const peek = () => s[i];
  function parseExpr(): number {
    let v = parseTerm();
    while (peek() === "+" || peek() === "-") { const op = s[i++]; const r = parseTerm(); v = op === "+" ? v + r : v - r; }
    return v;
  }
  function parseTerm(): number {
    let v = parseFactor();
    while (peek() === "*" || peek() === "/" || peek() === "%") {
      const op = s[i++]; const r = parseFactor();
      if ((op === "/" || op === "%") && r === 0) throw new Error("zero se divide nahi hota");
      v = op === "*" ? v * r : op === "/" ? v / r : v % r;
    }
    return v;
  }
  function parseFactor(): number {
    while (peek() === " ") i++;
    if (peek() === "(") { i++; const v = parseExpr(); while (peek() === " ") i++; if (peek() === ")") i++; return v; }
    if (peek() === "-") { i++; return -parseFactor(); }
    if (peek() === "+") { i++; return parseFactor(); }
    let num = "";
    while (i < s.length && /[\d.]/.test(s[i])) num += s[i++];
    if (!num) throw new Error("hisaab samajh nahi aaya");
    return Number(num);
  }
  try {
    const value = parseExpr();
    if (!Number.isFinite(value)) return { ok: false, error: "Natija sahi nahi bana" };
    return { ok: true, value: Math.round(value * 100) / 100 };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "hisaab fail" };
  }
}

export function summarizeText(text: string): string {
  const t = clean(text, 4000);
  const sentences = t.split(/(?<=[.!?।])\s+/).filter((x) => x.trim().length > 10);
  const words = t.split(/\s+/).filter(Boolean).length;
  const head = sentences.slice(0, 3).join(" ") || t.slice(0, 300);
  return `Saar (${words} shabd, ${sentences.length} vaakya): ${head}`;
}

// ------------------------------------------------------- lookup gate
export interface LookupPrep { ok: boolean; checks: string[]; officialLinks: Array<{ name: string; url: string }>; gate: string }
export function lookupPrepare(type: string, details: string): LookupPrep {
  const d = clean(details, 500);
  const checks: string[] = [];
  const links: Array<{ name: string; url: string }> = [];
  if (type === "train") {
    const pnr = d.match(/\b(\d{10})\b/)?.[1];
    const trainNo = d.match(/\b(\d{5})\b/)?.[1];
    checks.push(pnr ? `PNR format sahi hai (10 ank): ${pnr.slice(0, 3)}******* (pura yahan nahi dikhaya)` : "PNR 10 ank ka hota hai — details me sahi PNR do to format check hoga");
    if (trainNo) checks.push(`Train number format sahi: ${trainNo}`);
    links.push({ name: "NTES (asal train status, sarkari)", url: "https://enquiry.indianrail.gov.in/" });
    links.push({ name: "IRCTC (booking, login+payment human)", url: "https://www.irctc.co.in/" });
    return { ok: true, checks, officialLinks: links, gate: "Asal PNR data free official API se nahi milta — upar sarkari site Browser tab me kholo, wahi asal status milega. Booking/payment human." };
  }
  if (type === "vehicle") {
    const reg = d.toUpperCase().match(/\b([A-Z]{2}\d{1,2}[A-Z]{0,3}\d{4})\b/)?.[1];
    checks.push(reg ? `Vehicle number format sahi: ${reg.slice(0, 4)}****${reg.slice(-2)} (masked, pura personal data nahi)` : "Vehicle number format: BR01AB1234 jaisa — sahi number do");
    links.push({ name: "Parivahan Vahan (sarkari, captcha human)", url: "https://vahan.parivahan.gov.in/" });
    return { ok: true, checks, officialLinks: links, gate: "Owner ka pura personal data Jarvis nahi deta — sirf masked. Asal detail sarkari site par captcha khud solve karke dekho (auto-solve kabhi nahi)." };
  }
  if (type === "flight") links.push({ name: "Airline/DGCA jaankari", url: "https://www.dgca.gov.in/" });
  if (type === "result") links.push({ name: "Results (sarkari portal)", url: "https://results.gov.in/" });
  if (type === "jobs") links.push({ name: "NCS Jobs (sarkari)", url: "https://www.ncs.gov.in/" });
  checks.push(d ? `Details mile: ${d}` : "Details chahiye — kahan se kahan, tareekh, kitne log");
  return {
    ok: true, checks, officialLinks: links,
    gate: "Asal booking/order/apply site par human confirm karega; Jarvis taiyaari + gate tak, fake booking/result kabhi nahi.",
  };
}

// ------------------------------------------------------------ MCP
export const MCP_TOOLS = [
  { name: "jarvis.browser_open", description: "URL kholo (SSRF guard, extract+links+forms, captcha/password gate)", inputSchema: { type: "object", properties: { url: { type: "string" } }, required: ["url"] } },
  { name: "jarvis.memory_search", description: "Memory recall search (ranked)", inputSchema: { type: "object", properties: { query: { type: "string" } }, required: ["query"] } },
  { name: "jarvis.skill_run", description: "Skill safe-subset execute", inputSchema: { type: "object", properties: { skill_id: { type: "string" }, input: { type: "string" } }, required: ["skill_id"] } },
  { name: "jarvis.triage", description: "Notification text triage (OTP redact)", inputSchema: { type: "object", properties: { text: { type: "string" } }, required: ["text"] } },
  { name: "jarvis.caption", description: "Creator caption+hashtags", inputSchema: { type: "object", properties: { topic: { type: "string" } }, required: ["topic"] } },
  { name: "jarvis.cafe_case", description: "Cafe service checklist case", inputSchema: { type: "object", properties: { service: { type: "string" }, details: { type: "string" } }, required: ["service"] } },
  { name: "jarvis.lookup_prepare", description: "Common lookup taiyaari+gate+official links", inputSchema: { type: "object", properties: { type: { type: "string" }, details: { type: "string" } }, required: ["type"] } },
  { name: "jarvis.research", description: "Deep research report (sources+citations)", inputSchema: { type: "object", properties: { topic: { type: "string" } }, required: ["topic"] } },
  { name: "jarvis.calc", description: "Safe hisaab", inputSchema: { type: "object", properties: { expr: { type: "string" } }, required: ["expr"] } },
] as const;
