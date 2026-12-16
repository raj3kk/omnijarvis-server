/**
 * licence-web.ts — M-I-28: self-serve licence web UI (hub-served).
 *
 * Pure helpers + HTML pages. No fetch, no D1 in this module (the hub
 * routes own I/O) so everything here is unit-testable without mocks.
 *
 * Identity is PASSWORDLESS (design decision): signup and login are both
 * "email -> 6-digit code -> session". No passwords are stored anywhere.
 * Codes are SHA-256 hashed at rest, 10-min expiry, max 5 attempts,
 * single-use. Sessions are random 256-bit tokens, SHA-256 hashed in
 * D1, raw token in an HttpOnly cookie only.
 *
 * Licence issuance is NOT re-implemented here: the hub calls the
 * existing licence Worker's /api/licence/generate with
 * LICENCE_ADMIN_TOKEN (one issuance path; 403 licence_revoked and
 * existing:true are preserved by construction). Licence keys are NEVER
 * logged or traced — only the generate response to the verified owner
 * carries the full key, once.
 */
import { DISPOSABLE_EMAIL_DOMAINS } from "./billing";
import { sha256Hex } from "./docs";
import { esc, siteShell } from "./site";

export const LICENCE_CODE_TTL_MS = 10 * 60_000;
export const LICENCE_CODE_MAX_ATTEMPTS = 5;
export const LICENCE_SESSION_TTL_MS = 30 * 24 * 60 * 60_000;
export const LICENCE_WORKER_URL_DEFAULT = "https://jarvis-licence.rajraj3kk.workers.dev";
export const LICENCE_SESSION_COOKIE = "lic_session";

export function normalizeEmail(email: string): string {
  return (email ?? "").trim().toLowerCase();
}

/** Format check + disposable-domain block (same list as billing). */
export function isValidEmail(email: string): { ok: boolean; error?: string } {
  const e = normalizeEmail(email);
  if (!e || e.length > 254) return { ok: false, error: "invalid_email" };
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(e)) return { ok: false, error: "invalid_email" };
  const domain = e.split("@")[1];
  if ((DISPOSABLE_EMAIL_DOMAINS as readonly string[]).includes(domain)) return { ok: false, error: "disposable_email" };
  return { ok: true };
}

/** 6-digit code (100000-999999) + its SHA-256 hash for storage. */
export async function newEmailCode(): Promise<{ code: string; codeHash: string }> {
  const bytes = new Uint8Array(4);
  crypto.getRandomValues(bytes);
  const n = 100000 + (new DataView(bytes.buffer).getUint32(0) % 900000);
  const code = String(n);
  return { code, codeHash: await sha256Hex(code) };
}

/** Async because sha256Hex is async (WebCrypto). */
export async function hashEmailCode(code: string): Promise<string> {
  return sha256Hex(code.trim());
}

export async function verifyEmailCode(code: string, codeHash: string): Promise<boolean> {
  if (!/^\d{6}$/.test((code ?? "").trim())) return false;
  return (await hashEmailCode(code)) === codeHash;
}

/** 256-bit session token (base64url) + its SHA-256 hash for storage. */
export async function newSessionToken(): Promise<{ token: string; tokenHash: string }> {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  const token = btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  return { token, tokenHash: await sha256Hex(token) };
}

export async function hashSessionToken(token: string): Promise<string> {
  return sha256Hex(token);
}

/** "JARVIS-AB12-CD34-EF56-GH78" -> "JARVIS-AB12-••••-••••-GH78". */
export function maskLicenceKey(key: string): string {
  const parts = (key ?? "").split("-");
  if (parts.length !== 5) return "••••";
  return `${parts[0]}-${parts[1]}-••••-••••-${parts[4]}`;
}

export function sessionCookie(token: string, maxAgeSec: number): string {
  return `${LICENCE_SESSION_COOKIE}=${token}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=${maxAgeSec}`;
}

/** Code email (Resend): subject + plain HTML/text. No links — the code
 * is typed into the hub page, so there is no token-in-URL to leak. */
export function licenceCodeEmailContent(code: string, purpose: "signup" | "login"): { subject: string; html: string; text: string } {
  const subject = `Your OmniJarvis ${purpose === "signup" ? "signup" : "login"} code: ${code}`;
  const text = `Your OmniJarvis verification code is ${code}. It expires in 10 minutes. If you did not ask for this, ignore this email.`;
  const html = `<p>Your OmniJarvis verification code is:</p><p style="font-size:28px;letter-spacing:4px"><strong>${code}</strong></p><p>It expires in 10 minutes. If you did not ask for this, ignore this email.</p>`;
  return { subject, html, text };
}

export function clearSessionCookie(): string {
  return `${LICENCE_SESSION_COOKIE}=; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=0`;
}

// ---------------------------------------------------------------- HTML pages
// Small server-rendered pages, one inline <script> each (same-origin
// fetch to the JSON API). No framework, no external assets.

function pageShell(title: string, body: string, profileEmail?: string): string {
  // Shared professional shell (site.ts) — same element IDs, same inline
  // JS, same API calls. Only the look changes.
  return siteShell(title, body, { active: "licence", narrow: true, profileEmail, showAdmin: profileEmail === "flipify.com@gmail.com" });
}

// Hub v44 (H2-5): in-page confirm modal — the Jarvis WebView silently
// denies native JS dialogs, so the two guarded licence actions
// (release-device, licence-admin revoke) use this instead.
// Same pattern as admin.ts (PR #41): askConfirm(title,
// body) resolves true (confirmed) / false (cancelled).
function confirmModalHtml(): string {
  return `<div id="confirmModal" style="display:none;position:fixed;inset:0;background:rgba(0,0,0,.55);z-index:100;align-items:center;justify-content:center;padding:16px">
<div style="background:#fff;color:#111;border-radius:12px;max-width:480px;width:100%;padding:20px;box-shadow:0 8px 32px rgba(0,0,0,.3)">
<h3 id="confirmTitle" style="margin:0 0 8px"></h3>
<p id="confirmBody" style="margin:0 0 12px"></p>
<div style="display:flex;gap:8px;justify-content:flex-end;margin-top:16px">
<button id="confirmCancel" class="secondary" type="button">Cancel</button>
<button id="confirmOk" type="button">Confirm</button>
</div></div></div>`;
}

function askConfirmScript(): string {
  return `let __confirmResolve=null;
function askConfirm(title,body){return new Promise((resolve)=>{$("confirmTitle").textContent=title;$("confirmBody").textContent=body;$("confirmModal").style.display="flex";__confirmResolve=(ok)=>{$("confirmModal").style.display="none";resolve(!!ok);};});}
$("confirmOk").onclick=()=>{if(__confirmResolve)__confirmResolve(true);};
$("confirmCancel").onclick=()=>{if(__confirmResolve)__confirmResolve(false);};`;
}

function codeFormScript(purpose: "signup" | "login"): string {
  return `<script>
const $=id=>document.getElementById(id);
const escHtml=v=>String(v??"").replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;").replace(/'/g,"&#39;");
async function post(path,body){const r=await fetch(path,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});return {status:r.status,body:await r.json().catch(()=>({}))};}
function show(msg,ok){const m=$("msg");m.style.display="block";m.className="msg "+(ok?"ok":"err");m.textContent=msg;}
$("send").onclick=async()=>{const email=$("email").value.trim();if(!email)return show("Email likho.",false);
const r=await post("/api/licence-web/${purpose}",{email});
if(r.status===200){show("Code bhej diya — apna inbox check karo (10 minute me expire hoga).",true);$("codeBox").style.display="block";}
else show("Error: "+(r.body.error||r.status),false);};
$("verify").onclick=async()=>{const email=$("email").value.trim();const code=$("code").value.trim();
const r=await post("/api/licence-web/verify",{email,code,purpose:"${purpose}"});
if(r.status===200){show("Verified! Dashboard khul raha hai…",true);location.href=(["/admin","/licence/dashboard"].includes(new URLSearchParams(location.search).get("next")||"")?new URLSearchParams(location.search).get("next"):"/licence/dashboard");}
else show("Error: "+(r.body.error||r.status)+" — "+(r.body.detail||"dobara try karo"),false);};
</script>`;
}

export function licenceLandingPage(): string {
  return pageShell(
    "Get your free licence",
    `<h1>Get your free licence</h1>
<p>One licence per user, bound to one device. No payment anywhere. Sign up with your email — we send a 6-digit code, you verify, and your licence key is issued.</p>
<p class="note">Free plan included: 100 AI replies a month, 1 device, 45 skills installed automatically (Pro: all 84). Need more? See <a href="/pricing">Pricing</a>.</p>
<label>Email<input id="email" type="email" placeholder="you@example.com" autocomplete="email"></label>
<button id="send">Send verification code</button>
<div id="codeBox" style="display:none"><label>6-digit code<input id="code" inputmode="numeric" maxlength="6" placeholder="123456"></label>
<button id="verify">Verify &amp; continue</button></div>
<div id="msg" class="msg"></div>
<p><a href="/licence/login">Already signed up? Log in</a></p>
${codeFormScript("signup")}`,
  );
}

export function licenceLoginPage(): string {
  return pageShell(
    "Log in",
    `<h1>Log in</h1>
<p>We send a 6-digit code to your email — no password to remember.</p>
<label>Email<input id="email" type="email" placeholder="you@example.com" autocomplete="email"></label>
<button id="send">Send login code</button>
<div id="codeBox" style="display:none"><label>6-digit code<input id="code" inputmode="numeric" maxlength="6" placeholder="123456"></label>
<button id="verify">Verify &amp; log in</button></div>
<div id="msg" class="msg"></div>
<p><a href="/licence">New here? Sign up</a></p>
${codeFormScript("login")}`,
  );
}

export interface DashboardLicence {
  key_masked: string;
  status: string;
  device_id: string | null;
  created_at: string | null;
}

export function licenceDashboardPage(email: string, licence: DashboardLicence | null, justIssuedKeyOrIsAdmin?: string | boolean): string {
  // Hub v43: the 3rd arg is either the just-issued key (string, old
  // callers) or isAdmin (boolean, hub /licence/dashboard route). The
  // "Admin console" link renders ONLY for the owner.
  const justIssuedKey = typeof justIssuedKeyOrIsAdmin === "string" ? justIssuedKeyOrIsAdmin : undefined;
  const isAdmin = typeof justIssuedKeyOrIsAdmin === "boolean" ? justIssuedKeyOrIsAdmin : false;
  const licBlock = justIssuedKey
    ? `<p>Your licence key (shown ONCE — copy it now, it will be masked afterwards):</p><p class="key"><code>${justIssuedKey}</code></p>`
    : licence
      ? `<p>Licence: <code>${licence.key_masked}</code> — ${licence.status}${licence.device_id ? ` — bound to device <code>${licence.device_id}</code>` : " — not bound to a device yet"}</p>`
      : `<p>No licence yet — generate one below (one per verified email).</p>`;
  return pageShell(
    "Dashboard",
    `<h1>Dashboard</h1>
<div style="display:flex;gap:14px;align-items:center;border:1px solid var(--line);border-radius:14px;padding:16px;margin-bottom:18px;background:var(--card)">
<div style="flex:0 0 auto;width:56px;height:56px;border-radius:50%;background:var(--ink);color:var(--bg);display:flex;align-items:center;justify-content:center;font-size:24px;font-weight:800">${esc(email.trim().charAt(0).toUpperCase() || "P")}</div>
<div><h2 style="margin:0">Profile</h2><p style="margin:2px 0"><strong>${esc(email)}</strong></p><p class="muted" style="margin:0">${isAdmin ? "Owner / Admin" : "Jarvis user"}${isAdmin ? ' · <a href="/admin">Admin Dashboard</a>' : ""}</p></div>
<button id="outTop" class="secondary" style="margin-left:auto">Log out</button></div>
${isAdmin ? `<p><a href="/admin">Admin console</a></p>` : ""}
${licBlock}
<button id="gen">Generate my licence</button>
<button id="rel" class="secondary">Release device</button>
<button id="out" class="secondary">Log out</button>
<div id="keyBox"></div>
<div id="msg" class="msg"></div>
<h2>Plan aur trial</h2>
<div id="planBox"><p class="muted">Plan ki jaankari aa rahi hai…</p></div>
<button id="trial" style="display:none">7-din Pro trial shuru karo — card nahi chahiye</button>
<p><a href="/pricing">Plans dekho</a> · <a href="/support">Support ticket</a> · <a href="/download">App download</a> · <a href="/install">Install guide</a></p>
<h2>Meri receipts</h2>
<div id="receiptBox"><p class="muted">Receipts aa rahi hain…</p></div>
${confirmModalHtml()}
<h2>How to use it</h2>
<p>Paste the key in the OmniJarvis app when it asks for a licence, then pair your device. The key binds to the first device that verifies it — releasing frees it for another device.</p>
<script>
const $=id=>document.getElementById(id);
async function post(path,body){const r=await fetch(path,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body||{})});return {status:r.status,body:await r.json().catch(()=>({}))};}
function show(msg,ok){const m=$("msg");m.style.display="block";m.className="msg "+(ok?"ok":"err");m.textContent=msg;}
${askConfirmScript()}
$("gen").onclick=async()=>{const r=await post("/api/licence-web/generate");
if(r.status===200){if(r.body.licence&&r.body.licence.key){$("keyBox").innerHTML="<p>Your licence key (shown ONCE — copy it now):</p><p class='key'><code>"+escHtml(r.body.licence.key)+"</code></p>";show("Licence issued — copy the key above now. It will be masked on your next visit.",true);}
else show("You already have a licence — it is shown above (masked).",true);}
else show("Error: "+(r.body.error||r.status),false);};
$("rel").onclick=async()=>{if(!(await askConfirm("Release device?","Release the bound device? The licence stays yours and can bind again.")))return;const r=await post("/api/licence-web/release");show(r.status===200?"Device released.":("Error: "+(r.body.error||r.status)),r.status===200);if(r.status===200)setTimeout(()=>location.reload(),800);};
$("out").onclick=async()=>{await post("/api/licence-web/logout");location.href="/licence/login";};
$("outTop").onclick=$("out").onclick;
async function loadPlan(){const r=await fetch("/api/billing/web/state");const d=await r.json().catch(()=>({}));
if(r.status!==200||!d.ok){$("planBox").innerHTML="<p>Plan ki jaankari abhi nahi mili — page dobara kholo.</p>";return;}
const st=d.plan;let line="";
if(st.state==="trial")line="7-din Pro trial chalu hai — "+(st.expires_at||"")+" tak. Khatam hone par Free plan apne aap lagega, paisa nahi katega.";
else if(st.state==="active")line="Paid "+st.plan_tier+" plan chalu hai — "+(st.expires_at||"")+" tak.";
else if(st.state==="grace")line="Plan khatam ho gaya hai, grace me ho — "+(st.grace_until||"")+" tak renew kar lo warna Free plan lagega.";
else line="Abhi Free plan par ho (100 AI replies/mahina, 45 skills).";
$("planBox").innerHTML="<p>"+escHtml(line)+"</p><p class='muted'>"+escHtml(st.payment_detail)+"</p>";
if(st.trial_eligible)$("trial").style.display="inline-block";}
$("trial").onclick=async()=>{const r=await post("/api/billing/web/trial");
if(r.status===200&&r.body.ok){show("Trial chalu ho gaya — 7 din Pro muft, card nahi laga.",true);$("trial").style.display="none";loadPlan();}
else if(r.body.error==="trial_already_used")show("Is email par trial pehle ho chuka hai — ek email, ek trial.",false);
else show("Trial shuru nahi hua: "+(r.body.error||r.status),false);};
loadPlan();
async function loadReceipts(){const r=await fetch("/api/billing/web/receipts");const d=await r.json().catch(()=>({}));
if(r.status!==200||!d.ok||!d.receipts||!d.receipts.length){$("receiptBox").innerHTML="<p class='muted'>Abhi koi approved payment nahi hai — plan approve hote hi receipt yahan milegi.</p>";return;}
$("receiptBox").innerHTML=d.receipts.map(function(x){return "<p><a href='/licence/receipt?id="+encodeURIComponent(x.payment_id)+"'>Receipt "+escHtml(x.receipt_no)+"</a> — "+escHtml(x.plan_tier)+" "+escHtml(x.billing_period)+", ₹"+escHtml(x.amount_rupees)+", UTR "+escHtml(x.utr)+"</p>";}).join("");}
loadReceipts();
${licence ? "" : `$("gen").click();`}
</script>`,
    email,
  );
}

export interface ReceiptView {
  receipt_no: string;
  plan_tier: string;
  billing_period: string;
  amount_rupees: string;
  method: string;
  utr: string;
  approved_at: string | null;
  starts_at: string | null;
  expires_at: string | null;
}

/** Hub v90: printable receipt — sirf apne approved payment ki (hub route
 * session + tenant scope pakka karke hi ye page deta hai). */
export function licenceReceiptPage(email: string, r: ReceiptView): string {
  const plan = r.plan_tier === "business" ? "Business" : "Pro";
  const period = r.billing_period === "annual" ? "Annual (12 mahine)" : "Monthly (1 mahina)";
  return pageShell(
    "Receipt",
    `<h1>Payment receipt</h1>
<p class="muted">OmniJarvis · P.R. Digital Enterprises, India</p>
<div class="card">
<p><strong>Receipt no:</strong> <code>${esc(r.receipt_no)}</code></p>
<p><strong>Email:</strong> ${esc(email)}</p>
<p><strong>Plan:</strong> ${plan} — ${period}</p>
<p><strong>Amount paid:</strong> ₹${esc(r.amount_rupees)} (${esc(r.method.toUpperCase())})</p>
<p><strong>UTR:</strong> <code>${esc(r.utr)}</code></p>
<p><strong>Approved:</strong> ${esc(r.approved_at ?? "-")}</p>
<p><strong>Plan chalu:</strong> ${esc(r.starts_at ?? "-")} se ${esc(r.expires_at ?? "-")} tak</p>
</div>
<p class="note">Ye receipt approved UPI payment ka saboot hai. Refund chahiye to payment ke 7 din ke andar <a href="/support">support ticket</a> banao aur ye receipt no + UTR likho. <a href="/refund">Refund Policy</a></p>
<button onclick="window.print()">Print / PDF save karo</button>
<p><a href="/licence/dashboard">Dashboard par wapas</a></p>`,
    email,
  );
}

export function licenceAdminPage(): string {
  return pageShell(
    "Owner — licences",
    `<h1>Owner — licences</h1>
<p>Admin token (owner only) — it is sent as a header, never stored in a cookie.</p>
<label>Admin token<input id="token" type="password" placeholder="LLM admin token"></label>
<button id="load">Load licences</button>
<div id="list"></div>
<div id="msg" class="msg"></div>
${confirmModalHtml()}
<script>
const $=id=>document.getElementById(id);
const escHtml=v=>String(v??"").replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;").replace(/'/g,"&#39;");
function show(msg,ok){const m=$("msg");m.style.display="block";m.className="msg "+(ok?"ok":"err");m.textContent=msg;}
${askConfirmScript()}
$("load").onclick=async()=>{const t=$("token").value.trim();if(!t)return show("Token chahiye.",false);
const r=await fetch("/api/licence-web/admin/licences",{headers:{"x-admin-token":t}});
const b=await r.json().catch(()=>({}));if(r.status!==200)return show("Error: "+(b.error||r.status),false);
$("list").innerHTML=b.licences.map(l=>"<p><code>"+escHtml(l.key)+"</code> — "+escHtml(l.user_id)+" — "+escHtml(l.status)+" — device "+escHtml(l.device_id||"—")+" <button data-k='"+escHtml(l.key)+"' class='rev'>Revoke</button></p>").join("")||"<p>No licences.</p>";
document.querySelectorAll(".rev").forEach(btn=>btn.onclick=async()=>{if(!(await askConfirm("Revoke licence?","Revoke "+btn.dataset.k+"? The user can never generate again.")))return;
const rr=await fetch("/api/licence-web/admin/revoke",{method:"POST",headers:{"Content-Type":"application/json","x-admin-token":t},body:JSON.stringify({key:btn.dataset.k})});
show(rr.status===200?"Revoked.":"Error: "+rr.status,rr.status===200);if(rr.status===200)$("load").click();});};
</script>`,
  );
}
