/**
 * WebFix C (hub v79, user 2026-12-12 19:00 IST): FULL website project
 * (banao → Jarvis check → Jarvis theek), automation schedule/trust
 * engine (APK AutomationScreen/Scheduler/Trust ka web roop), safe
 * web terminal (APK TerminalScreen ka web roop — phone shell nahi).
 * Paisa/OTP/captcha human gate barkarar; order form payment nahi leta.
 */
import { safeCalc } from "./web-gap";

const esc = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

export interface SiteItem { name: string; desc: string; price: number }
export function siteItems(title: string): SiteItem[] {
  const t = title.toLowerCase();
  if (/(chai|tea|cafe|coffee)/.test(t)) return [
    { name: "Masala Chai", desc: "Adrak-elaichi wali kadak chai", price: 20 },
    { name: "Kulhad Chai", desc: "Mitti ke kulhad me special chai", price: 30 },
    { name: "Adrak Chai", desc: "Sardi ke liye adrak tez", price: 25 },
    { name: "Bun Maska", desc: "Chai ke saath garam bun maska", price: 40 },
    { name: "Samosa (2 pc)", desc: "Aloo samosa, imli chutney", price: 30 },
    { name: "Maggi Masala", desc: "Dukaan style masala maggi", price: 60 },
  ];
  if (/(kirana|store|dukaan|shop|general)/.test(t)) return [
    { name: "Aata 5kg", desc: "Roz ka gehun aata", price: 240 },
    { name: "Chawal 5kg", desc: "Basmati chawal", price: 320 },
    { name: "Dal Arhar 1kg", desc: "Saaf dhuli dal", price: 140 },
    { name: "Sarso Tel 1L", desc: "Kachi ghani sarso tel", price: 180 },
    { name: "Cheeni 1kg", desc: "Safed cheeni", price: 45 },
    { name: "Namak 1kg", desc: "Iodized namak", price: 28 },
  ];
  return [
    { name: "Basic Seva", desc: "Shuruaati package — sab zaroori cheezein", price: 499 },
    { name: "Standard Seva", desc: "Sabse zyada chalne wala package", price: 999 },
    { name: "Premium Seva", desc: "Pura package, priority support", price: 1999 },
    { name: "Salah (Consult)", desc: "30 minute salah call", price: 299 },
    { name: "Ghar Seva", desc: "Ghar aakar seva", price: 799 },
    { name: "Monthly Plan", desc: "Mahine bhar ki seva", price: 2499 },
  ];
}

/** Builder workflow (user 2026-12-12 20:03 IST): seedha site nahi —
 *  pehle PLAN, samjho, user se poochho kya-kya rakhna hai, jawab ke
 *  hisaab se code. Ye plan+sawal dono jagah (chat/Projects) ek hai. */
export function websitePlan(title: string): { plan: string[]; questions: string[] } {
  const t = title.toLowerCase();
  const kind = /(chai|tea|cafe|coffee)/.test(t) ? "chai store"
    : /(kirana|store|dukaan|shop|general)/.test(t) ? "dukaan/store" : "seva/business";
  return {
    plan: [
      `Samjha: ${kind} website — "${title}"`,
      "Pages: Home, Menu/Seva, About, Cart, Order, Orders (backend list), Sawal-Jawab, Sampark",
      "Frontend logic: search/filter, cart add/kam/kul hisaab, form jaanch",
      "Backend logic: order + sandesh save (browser storage), Orders page par list, confirmation number",
      "Paisa website nahi legi — delivery par owner ko (safety)",
      "Banane ke baad Jarvis khud check karega, preview dikhayega, publish aapke confirm par",
    ],
    questions: [
      "Dukaan ka asal naam kya rakhein?",
      "Menu/seva me kya-kya aur kis daam par rakhein?",
      "Order lena hai ya sirf jaankari dikhani hai?",
      "Sampark ke liye phone/WhatsApp number kya dein?",
      "Koi khaas rang ya baat jo zaroor ho?",
    ],
  };
}

/** FULL functional website: nav, search/filter, cart+total, order form
 *  validation+confirmation, contact validation, FAQ, responsive. */
export function buildFullWebsiteHtml(title: string, brief: string): string {
  const items = siteItems(title);
  const cards = items.map((it, i) =>
    `<article class="card item" data-name="${esc(it.name.toLowerCase())}"><h3>${esc(it.name)}</h3><p>${esc(it.desc)}</p><p class="price">₹${it.price}</p><button type="button" data-add="${i}" aria-label="${esc(it.name)} cart me dalo">Cart me dalo</button></article>`).join("\n");
  const data = JSON.stringify(items);
  return `<!DOCTYPE html><html lang="hi"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title><style>
*{box-sizing:border-box}body{font-family:system-ui,sans-serif;margin:0;background:#fff8f0;color:#2b1608}
nav{position:sticky;top:0;background:#7a2e0e;padding:12px 16px;display:flex;gap:14px;flex-wrap:wrap}nav a{color:#fff;text-decoration:none;font-weight:600}
header{padding:48px 20px;text-align:center;background:#fde8d7}h1{font-size:2.2rem;margin:8px 0}
main{max-width:900px;margin:auto;padding:20px}.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:14px}
.card{background:#fff;border:1px solid #e8c9a8;border-radius:14px;padding:18px}.price{font-size:1.3rem;font-weight:700;color:#7a2e0e}
button{background:#a4133c;color:#fff;border:0;padding:11px 18px;border-radius:10px;cursor:pointer;font-size:1rem}
input,textarea{width:100%;padding:11px;border:1px solid #c99;border-radius:8px;margin:6px 0}
.err{color:#b00020;min-height:1.2em}.ok{color:#0a6b2d;font-weight:700}
.faq button{width:100%;text-align:left;background:#fde8d7;color:#2b1608;margin:6px 0}
footer{background:#7a2e0e;color:#fff;text-align:center;padding:24px}
.page{display:none}.page.on{display:block}
@media(max-width:480px){h1{font-size:1.6rem}header{padding:28px 12px}}
</style></head><body>
<nav aria-label="Mukhya"><a href="#home">Home</a><a href="#menu">Menu/Seva</a><a href="#about">About</a><a href="#cart">Cart</a><a href="#order">Order</a><a href="#orders">Orders</a><a href="#faq">Sawal-Jawab</a><a href="#contact">Sampark</a></nav>
<header id="home" class="page on"><h1>${esc(title)}</h1><p>${esc(brief)}</p><a href="#menu"><button type="button">Abhi dekho</button></a></header>
<main>
<section id="menu" class="page"><h2>Menu / Seva</h2>
<label for="search">Dhoondho</label><input id="search" type="search" placeholder="Naam likho… jaise chai">
<div class="grid" id="items">${cards}</div><p id="noItem" class="err"></p></section>
<section id="cart" class="page"><h2>Cart</h2><div id="cartList"><p>Cart khali hai.</p></div>
<p><strong>Kul: ₹<span id="cartTotal">0</span></strong></p>
<button type="button" id="clearCart">Cart saaf karo</button></section>
<section id="order" class="page"><h2>Order karo</h2>
<form id="orderForm" novalidate>
<label for="oName">Naam</label><input id="oName" required>
<label for="oMobile">Mobile (10 ank)</label><input id="oMobile" inputmode="numeric" required>
<label for="oAddr">Pata</label><textarea id="oAddr" required></textarea>
<p class="err" id="orderErr"></p><p class="ok" id="orderOk"></p>
<button type="submit">Order pakka karo (paisa delivery par)</button></form>
<p>Payment online nahi liya jata — paisa delivery/sampark par owner se.</p></section>
<section id="about" class="page"><h2>About</h2><p>${esc(brief)}</p><p>Ye page aapke jawab ke hisaab se bana hai — naam, menu aur sampark badalna ho to Jarvis ko bol dijiye, plan dobara banakar theek kar dega.</p></section>
<section id="orders" class="page"><h2>Orders (backend list)</h2><div id="ordersList"><p>Abhi koi order nahi aaya.</p></div><button type="button" id="clearOrders">Orders saaf karo</button></section>
<section id="faq" class="page"><h2>Sawal-Jawab</h2><div class="faq">
<button type="button" data-faq="0">Delivery kitni der me?</button><p id="faq0" hidden>Aam taur par 30-45 minute, bheed par nirbhar.</p>
<button type="button" data-faq="1">Paisa kaise dunga?</button><p id="faq1" hidden>Delivery par cash/UPI owner ko — website paisa nahi leti.</p>
<button type="button" data-faq="2">Order badalna hai to?</button><p id="faq2" hidden>Sampark section se phone/WhatsApp par bata dijiye.</p>
</div></section>
<section id="contact" class="page"><h2>Sampark</h2>
<form id="contactForm" novalidate>
<label for="cName">Naam</label><input id="cName" required>
<label for="cEmail">Email</label><input id="cEmail" type="email" required>
<label for="cMsg">Sandesh</label><textarea id="cMsg" required></textarea>
<p class="err" id="contactErr"></p><p class="ok" id="contactOk"></p>
<button type="submit">Sandesh bhejo</button></form></section>
</main><footer>${esc(title)} — Jarvis se bani website, publish owner confirm par.</footer>
<script>
var ITEMS=${data};var cart={};
function renderCart(){var list=document.getElementById('cartList');var total=0;var html='';
 Object.keys(cart).forEach(function(k){var it=ITEMS[k];var q=cart[k];total+=it.price*q;
  html+='<p>'+it.name+' x '+q+' = ₹'+(it.price*q)+' <button type="button" data-dec="'+k+'">-</button> <button type="button" data-inc="'+k+'">+</button> <button type="button" data-del="'+k+'">Hatao</button></p>'});
 list.innerHTML=html||'<p>Cart khali hai.</p>';document.getElementById('cartTotal').textContent=total;bindCart()}
function bindCart(){document.querySelectorAll('[data-inc]').forEach(function(b){b.onclick=function(){cart[b.dataset.inc]++;renderCart()}});
 document.querySelectorAll('[data-dec]').forEach(function(b){b.onclick=function(){var k=b.dataset.dec;cart[k]--;if(cart[k]<=0)delete cart[k];renderCart()}});
 document.querySelectorAll('[data-del]').forEach(function(b){b.onclick=function(){delete cart[b.dataset.del];renderCart()}})}
document.querySelectorAll('[data-add]').forEach(function(b){b.onclick=function(){var k=b.dataset.add;cart[k]=(cart[k]||0)+1;renderCart()}});
document.getElementById('clearCart').onclick=function(){cart={};renderCart()};
document.getElementById('search').oninput=function(e){var q=e.target.value.toLowerCase();var seen=0;
 document.querySelectorAll('.item').forEach(function(c){var show=c.dataset.name.indexOf(q)>=0;c.style.display=show?'':'none';if(show)seen++});
 document.getElementById('noItem').textContent=seen?'':'Kuch nahi mila — naam badal kar dekho.'};
document.querySelectorAll('[data-faq]').forEach(function(b){b.onclick=function(){var p=document.getElementById('faq'+b.dataset.faq);p.hidden=!p.hidden}});
document.getElementById('orderForm').onsubmit=function(e){e.preventDefault();
 var name=document.getElementById('oName').value.trim();var mob=document.getElementById('oMobile').value.trim();
 var addr=document.getElementById('oAddr').value.trim();var err=document.getElementById('orderErr');
 var total=document.getElementById('cartTotal').textContent;
 if(!name){err.textContent='Naam likho.';return}
 if(!/^[6-9][0-9]{9}$/.test(mob)){err.textContent='Sahi 10 ank ka mobile likho.';return}
 if(!addr){err.textContent='Pata likho.';return}
 if(total==='0'){err.textContent='Pehle cart me kuch dalo.';return}
 err.textContent='';var oid='ORD-'+Math.random().toString(36).slice(2,8).toUpperCase();saveRecord('jarvis_orders',{id:oid,name:name,mobile:mob,total:total,when:new Date().toLocaleString('hi-IN')});renderOrders();document.getElementById('orderOk').textContent='Order mil gaya, '+name+'! Kul ₹'+total+' (delivery par). Confirmation: '+oid};
document.getElementById('contactForm').onsubmit=function(e){e.preventDefault();
 var name=document.getElementById('cName').value.trim();var email=document.getElementById('cEmail').value.trim();
 var msg=document.getElementById('cMsg').value.trim();var err=document.getElementById('contactErr');
 if(!name||!msg){err.textContent='Naam aur sandesh likho.';return}
 if(!/^[^@\\s]+@[^@\\s]+\\.[^@\\s]+$/.test(email)){err.textContent='Sahi email likho.';return}
 err.textContent='';saveRecord('jarvis_messages',{name:name,email:email,msg:msg,when:new Date().toLocaleString('hi-IN')});document.getElementById('contactOk').textContent='Dhanyavaad '+name+' — sandesh mil gaya.'};
function showPage(){var h=(location.hash||'#home').slice(1);var found=false;
 document.querySelectorAll('.page').forEach(function(p){var on=p.id===h;p.classList.toggle('on',on);if(on)found=true});
 if(!found)document.getElementById('home').classList.add('on');window.scrollTo(0,0)}
window.addEventListener('hashchange',showPage);showPage();
function saveRecord(key,rec){try{var a=JSON.parse(localStorage.getItem(key)||'[]');a.push(rec);localStorage.setItem(key,JSON.stringify(a))}catch(e){}}
function renderOrders(){var a=[];try{a=JSON.parse(localStorage.getItem('jarvis_orders')||'[]')}catch(e){}
 document.getElementById('ordersList').innerHTML=a.length?a.map(function(o){return '<p><strong>'+o.id+'</strong> — '+o.name+', kul ₹'+o.total+', '+o.when+'</p>'}).join(''):'<p>Abhi koi order nahi aaya.</p>'}
document.getElementById('clearOrders').onclick=function(){try{localStorage.removeItem('jarvis_orders')}catch(e){}renderOrders()};
renderOrders();
renderCart();
</script></body></html>`;
}

export interface SiteCheck { name: string; ok: boolean; detail: string }
export function checkWebsiteHtml(html: string): { score: number; total: number; checks: SiteCheck[]; issues: string[] } {
  const has = (re: RegExp) => re.test(html);
  const anchors = [...html.matchAll(/href="#([a-z-]+)"/g)].map((m) => m[1]);
  const deadAnchors = anchors.filter((a) => !html.includes(`id="${a}"`));
  const checks: SiteCheck[] = [
    { name: "title", ok: has(/<title>[^<]{2,}<\/title>/), detail: "Page title" },
    { name: "viewport-mobile", ok: has(/name="viewport"/) && has(/@media/), detail: "Mobile responsive" },
    { name: "nav", ok: has(/<nav/) && anchors.length >= 4, detail: "Nav links" },
    { name: "dead-links", ok: deadAnchors.length === 0 && !has(/href="#"/), detail: deadAnchors.length ? `Dead anchor: ${deadAnchors.join(",")}` : "Koi dead link nahi" },
    { name: "items-price", ok: (html.match(/₹\d+/g) ?? []).length >= 4, detail: "Menu/seva price ke saath" },
    { name: "search-filter", ok: has(/id="search"/) && has(/oninput/), detail: "Search/filter chale" },
    { name: "cart-total", ok: has(/cartTotal/) && has(/data-add/) && has(/data-del/), detail: "Cart add/hatao/kul" },
    { name: "order-validation", ok: has(/orderForm/) && has(/\[6-9\]\[0-9\]\{9\}/) && has(/Confirmation/), detail: "Order form jaanch+confirmation" },
    { name: "contact-validation", ok: has(/contactForm/) && has(/type="email"/), detail: "Contact form jaanch" },
    { name: "faq", ok: has(/data-faq/), detail: "FAQ khule-band ho" },
    { name: "a11y-labels", ok: (html.match(/<label/g) ?? []).length >= 4, detail: "Form labels" },
    { name: "no-payment-take", ok: !has(/(upi.*pin|card number|cvv)/i), detail: "Paisa/PIN website nahi leti" },
    { name: "script", ok: has(/<script>/) && has(/renderCart/), detail: "JS logic maujood" },
  ];
  const score = checks.filter((c) => c.ok).length;
  return { score, total: checks.length, checks, issues: checks.filter((c) => !c.ok).map((c) => `${c.name}: ${c.detail}`) };
}

/** Theek karo: check fail ho to full site dobara bana kar do (title/brief
 *  wahi), pehle/baad score saboot. Pass ho to haath nahi lagata. */
export function fixWebsiteHtml(html: string, title: string, brief: string) {
  const before = checkWebsiteHtml(html);
  if (before.score === before.total)
    return { fixed: false, html, before, after: before, note: "Site pehle se sahi hai — badlav nahi kiya." };
  const newHtml = buildFullWebsiteHtml(title || "Meri Website", brief || title || "Meri Website");
  const after = checkWebsiteHtml(newHtml);
  return { fixed: true, html: newHtml, before, after, note: `Jarvis ne theek kiya: ${before.score}/${before.total} → ${after.score}/${after.total}. Issues the: ${before.issues.join("; ")}` };
}

// ---------------------------------------------------------- automation
export type TrustMode = "auto" | "confirm" | "notify";
export interface Schedule {
  kind: "daily" | "weekly" | "interval" | "manual" | "webhook" | "phone" | "unknown";
  hour?: number; minute?: number; weekday?: number; everyMinutes?: number;
  trust: TrustMode; raw: string; parseError?: string;
}
const DAYS: Record<string, number> = { sun: 0, sunday: 0, mon: 1, monday: 1, somvar: 1, tue: 2, tuesday: 2, mangalvar: 2, wed: 3, wednesday: 3, budhvar: 3, thu: 4, thursday: 4, guruvar: 4, fri: 5, friday: 5, shukravar: 5, sat: 6, saturday: 6, shanivar: 6 };
export function parseSchedule(meta: string, body = ""): Schedule {
  const raw = `${meta} ${body}`.trim();
  const t = raw.toLowerCase();
  const trust: TrustMode = /trust\s*[:=]\s*auto/.test(t) ? "auto"
    : /trust\s*[:=]\s*notify/.test(t) ? "notify" : "confirm";
  if (/(place|location|wifi|wi-fi|battery|notification|geofence)/.test(t))
    return { kind: "phone", trust, raw, parseError: "Ye trigger phone par chalta hai 📱 — web tick ise nahi chalayega, mock nahi." };
  if (/webhook/.test(t)) return { kind: "webhook", trust, raw };
  const interval = t.match(/(?:every|har)\s*(\d+)\s*(min|minute|ghante|hour)/);
  if (interval) {
    const n = Number(interval[1]);
    return { kind: "interval", everyMinutes: /ghante|hour/.test(interval[2]) ? n * 60 : n, trust, raw };
  }
  const time = t.match(/(\d{1,2})[:.](\d{2})/) ?? t.match(/(\d{1,2})\s*baje/);
  const dayName = Object.keys(DAYS).find((d) => new RegExp(`\\b${d}\\b`).test(t));
  if (/(weekly|har hafte)/.test(t) || dayName) {
    if (!time) return { kind: "unknown", trust, raw, parseError: "Weekly schedule me samay chahiye — jaise weekly mon 09:00" };
    return { kind: "weekly", weekday: dayName ? DAYS[dayName] : 1, hour: Number(time[1]), minute: time[2] ? Number(time[2]) : 0, trust, raw };
  }
  if (/(daily|har roz|roz)/.test(t) || time) {
    if (!time) return { kind: "unknown", trust, raw, parseError: "Daily schedule me samay chahiye — jaise daily 08:00" };
    return { kind: "daily", hour: Number(time[1]), minute: time[2] ? Number(time[2]) : 0, trust, raw };
  }
  if (!t || /manual/.test(t)) return { kind: "manual", trust, raw };
  return { kind: "unknown", trust, raw, parseError: `Schedule samajh nahi aaya: "${raw.slice(0, 80)}" — daily 08:00 / weekly mon 09:00 / every 30 min / manual likho. Guess nahi kiya.` };
}

/** Agla run samay (ms). IST aadhar: UTC+5:30 hisaab se. */
export function nextRunAt(s: Schedule, fromMs: number, lastRunMs = 0): number | null {
  const IST = 5.5 * 3600_000;
  if (s.kind === "interval") return Math.max(fromMs, (lastRunMs || fromMs) + (s.everyMinutes ?? 60) * 60_000);
  if (s.kind !== "daily" && s.kind !== "weekly") return null;
  const ist = new Date(fromMs + IST);
  const cand = new Date(Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate(), s.hour ?? 8, s.minute ?? 0));
  let candMs = cand.getTime() - IST;
  if (s.kind === "daily") { if (candMs <= fromMs) candMs += 86400_000; return candMs; }
  const target = s.weekday ?? 1;
  let add = (target - ist.getUTCDay() + 7) % 7;
  if (add === 0 && candMs <= fromMs) add = 7;
  return candMs + add * 86400_000;
}
export function isDue(s: Schedule, nowMs: number, lastRunMs = 0): boolean {
  if (s.kind === "interval") return lastRunMs > 0 ? nowMs - lastRunMs >= (s.everyMinutes ?? 60) * 60_000 : true;
  if (s.kind === "daily" || s.kind === "weekly") {
    // Pichhla scheduled samay nikal gaya aur uske baad run nahi hua.
    const next = nextRunAt(s, nowMs, lastRunMs);
    if (!next) return false;
    const period = s.kind === "daily" ? 86400_000 : 7 * 86400_000;
    const prev = next - period;
    return prev <= nowMs && lastRunMs < prev;
  }
  return false;
}

// ---------------------------------------------------------- terminal
export function safeTerminal(cmdRaw: string): { ok: boolean; output: string } {
  const cmd = cmdRaw.trim();
  const [head, ...rest] = cmd.split(/\s+/);
  const arg = rest.join(" ");
  switch ((head ?? "").toLowerCase()) {
    case "help": return { ok: true, output: "Commands: help, calc <hisaab>, date, echo <text>, whoami, sections. Ye safe web terminal hai — phone shell (Shizuku) 📱 phone par chalta hai, yahan uska mock nahi." };
    case "calc": { const c = safeCalc(arg); return c.ok ? { ok: true, output: `${arg} = ${c.value}` } : { ok: false, output: `calc fail: ${c.error}` }; }
    case "date": return { ok: true, output: new Date().toISOString() };
    case "echo": return { ok: true, output: arg.slice(0, 500) };
    case "whoami": return { ok: true, output: "Jarvis Web (owner) — APK ka web roop" };
    case "sections": return { ok: true, output: "Home Command Team Cafe Common Website Browser Research Scraping Triage Creator Skills Logs Backup Update MCP Goals Tracking Feed Ideas Library Memory People Automation Trained Projects Files Whiteboard Work Terminal VoiceResearch GmailDrive Vault Calls PhoneControl Live Share Legal Licence Permissions AIBrain" };
    default: return { ok: false, output: `Command nahi hai: ${head || "(khali)"} — help likho. Asal shell command web me nahi chalta (suraksha), phone terminal 📱.` };
  }
}
