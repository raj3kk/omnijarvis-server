/**
 * admin.ts — R4.5 admin website v1 (hub-served pages, M-I-19).
 *
 * Auth is the licence-web passwordless email-code session (same cookie,
 * same 30-day HttpOnly session) PLUS an admin flag: only the owner
 * email is admin. The flag lives on licence_web_users.is_admin
 * (migration 0017 sets it for the owner); ensureOwnerAdmin() also sets
 * it at runtime on every /admin visit, so a user row created after the
 * migration still becomes admin. No password, no second login system.
 *
 * Sections (one page, JS-fetched): Dashboard (devices, jobs, usage,
 * health), Keys (status ONLY — key values are never displayed, logged,
 * or returned — Slice 6, hub v28: Groq set/replace added, mirroring
 * Gemini; the "Founder Gemini key" set-form label was already fixed in
 * Slice 1, verified again here), Training console (POST /api/admin/train, session-gated),
 * Training management (learned patterns list/edit/delete, trained docs
 * list/delete/re-sync, per-run report — Slice 4, hub v26; trained-doc
 * content is NEVER shown, only title/metadata), Payments (pending UPI
 * queue, approve/reject), Skills review queue (list + approve/reject),
 * Skills catalog (add/edit/enable/disable — Slice 2, hub v24),
 * Releases (list + publish + set-current — Slice 3, hub v25), Launch
 * gates, Backups, Billing settings, Telemetry, Jobs (Main Executor
 * runs — Slice 5, hub v27: pause/resume/cancel/retry/step + run +
 * FCM test-push), Diagnostics (hub health, tick, queues, failures —
 * Slice 5), Traces explorer (Slice 5), Admin audit log (Slice 5),
 * Users/licences (masked keys).
 * App deep link (Slice 6, hub v28): every section has an id;
 * /admin#<section> or /admin?section=<section> scrolls to it, so the
 * app can open a section directly in its Browser tab (DWebView). The
 * app has no custom URL scheme yet, so there is no "back to app" link
 * — that plus a one-tap "Admin console" entry ride a future app
 * release with a free slot (see work/admin-slice6/BUILD_NOTES.md).
 * Slice 1 (hub v23) session-gated the back-office routes the page
 * calls (x-admin-token still works for API callers). Every mutating
 * admin action writes an admin_audit row (migration 0021) and asks for
 * a JS dialog in the UI first.
 *
 * Keys honesty note: the owner tenant Gemini key CAN be set from this
 * page (it is a tenant BYOK key in D1, live-validated like
 * POST /api/tenants/:id/key). The admin GitHub token CANNOT be set from
 * inside the Worker — Worker secrets are set via the Cloudflare API
 * from outside; the page shows its set/not-set status and the exact
 * owner-side step. Nothing here fakes a token being set.
 */
import type { D1Like } from "./db";
import { maskLicenceKey } from "./licence-web";
import { esc, siteShell } from "./site";
import { capWarnings } from "./billing";
import { currentPeriod, getMonthUsage } from "./metering";
import { PLAN_LIMITS } from "./router";

/** The only admin: the owner. No other email can be admin. */
export const OWNER_ADMIN_EMAIL = "flipify.com@gmail.com";

export function isAdminEmail(email: string): boolean {
  return (email ?? "").trim().toLowerCase() === OWNER_ADMIN_EMAIL;
}

/** Idempotent: mark the owner admin whenever they visit /admin. */
export async function ensureOwnerAdmin(db: D1Like, email: string): Promise<void> {
  if (!isAdminEmail(email)) return;
  await db
    .prepare("UPDATE licence_web_users SET is_admin = ? WHERE email = ?")
    .bind(1, email.trim().toLowerCase())
    .run();
}

export async function isAdminUser(db: D1Like, email: string): Promise<boolean> {
  const row = await db
    .prepare("SELECT is_admin FROM licence_web_users WHERE email = ?")
    .bind(email.trim().toLowerCase())
    .first<{ is_admin: number }>();
  if (row?.is_admin === 1) return true;
  // Belt-and-braces: the owner email is admin even if the flag row
  // was never written (migration ran before the user row existed).
  return isAdminEmail(email);
}

export interface AdminOverview {
  version: string;
  devices: { count: number; recent: Array<{ device_id: string; tenant_id: string; last_seen: number; enabled: number }> };
  jobs: { count: number; recent: Array<{ id: string; status: string; ask: string; created_at: number }> };
  usage: { tenant_id: string | null; period: string; replies: number; replies_cap: number; warnings: string[] };
  licences: { count: number; recent: Array<{ key_masked: string; user_id: string; status: string; device_id: string | null }> };
  fcm: { tokens: number };
  health: { last_cron_tick_at: number | null };
}

export async function adminOverview(db: D1Like, version: string): Promise<AdminOverview> {
  // Hub v43: the 9 independent D1 queries run in parallel (was 8+
  // sequential awaits — one D1 round trip each). Only getMonthUsage
  // still waits, because it needs the tenant row.
  const [deviceCount, deviceRows, jobCount, jobRows, tenantRow, licenceCount, licenceRows, fcmCount, tickRow] =
    await Promise.all([
      db.prepare("SELECT COUNT(*) AS n FROM devices").bind().first<{ n: number }>(),
      db
        .prepare("SELECT device_id, tenant_id, last_seen, enabled FROM devices ORDER BY last_seen DESC LIMIT 10")
        .all<{ device_id: string; tenant_id: string; last_seen: number; enabled: number }>(),
      db.prepare("SELECT COUNT(*) AS n FROM main_jobs").bind().first<{ n: number }>(),
      db
        .prepare("SELECT id, status, ask, created_at FROM main_jobs ORDER BY created_at DESC LIMIT 10")
        .all<{ id: string; status: string; ask: string; created_at: number }>(),
      db
        .prepare("SELECT id, plan_tier FROM tenants WHERE owner_email = ? LIMIT 1")
        .bind(OWNER_ADMIN_EMAIL)
        .first<{ id: string; plan_tier: string }>(),
      db.prepare("SELECT COUNT(*) AS n FROM licences").bind().first<{ n: number }>(),
      db
        .prepare("SELECT key, user_id, device_id, status FROM licences ORDER BY created_at DESC LIMIT 10")
        .all<{ key: string; user_id: string; device_id: string | null; status: string }>(),
      db.prepare("SELECT COUNT(*) AS n FROM fcm_tokens").bind().first<{ n: number }>(),
      db
        .prepare("SELECT created_at FROM traces WHERE kind = ? ORDER BY created_at DESC LIMIT 1")
        .bind("cron_trigger")
        .first<{ created_at: number }>(),
    ]);
  const period = currentPeriod(Date.now());
  const usage = tenantRow ? await getMonthUsage(db, tenantRow.id, period) : { replies: 0, e2b_runs: 0, llm_calls: 0, input_tokens: 0, output_tokens: 0, cost_usd_micro: 0 };
  const repliesCap = tenantRow ? (PLAN_LIMITS[tenantRow.plan_tier] ?? PLAN_LIMITS.free).replies : 0;
  const warnings = tenantRow
    ? capWarnings({ replies: usage.replies, e2b_runs: usage.e2b_runs, cron_jobs: 0, devices: deviceCount?.n ?? 0 }, tenantRow.plan_tier)
    : [];
  return {
    version,
    devices: { count: deviceCount?.n ?? 0, recent: deviceRows.results ?? [] },
    jobs: { count: jobCount?.n ?? 0, recent: jobRows.results ?? [] },
    usage: { tenant_id: tenantRow?.id ?? null, period, replies: usage.replies, replies_cap: repliesCap, warnings },
    licences: {
      count: licenceCount?.n ?? 0,
      recent: (licenceRows.results ?? []).map((l) => ({
        key_masked: maskLicenceKey(l.key),
        user_id: l.user_id,
        status: l.status,
        device_id: l.device_id,
      })),
    },
    fcm: { tokens: fcmCount?.n ?? 0 },
    health: { last_cron_tick_at: tickRow?.created_at ?? null },
  };
}

// ---------------------------------------------------------------- HTML pages
// Same shell style as licence-web.ts (server-rendered, one inline
// <script>, same-origin fetch). No framework, no external assets.

function adminShell(title: string, body: string, narrow = false): string {
  // Shared professional shell (site.ts) — same element IDs, same inline
  // JS, same API calls. Only the look changes.
  // Hub v43: the Admin nav link renders ONLY here (owner dashboard);
  // siteShell hides it by default, so no visitor or non-owner ever sees it.
  return siteShell(title, body, { active: "admin", narrow, showAdmin: true, profileEmail: "flipify.com@gmail.com" });
}

// Hub v43: adminLoginPage() is DELETED. /admin no longer shows any admin
// login page (it named the console and the owner email to everyone): a
// signed-out visitor is 302'd to /licence/login, a signed-in non-owner
// gets a generic 404. The owner signs in on /licence/login and lands
// straight on the dashboard.

export function adminDashboardPage(email: string): string {
  return adminShell(
    "Admin console",
    `<h1>Admin Dashboard</h1>
<p>Signed in as <strong>${esc(email)}</strong> (owner) — <a href="/licence/dashboard">licence dashboard</a></p>
<div id="msg" class="msg"></div>
<style>
.tabbar{display:flex;gap:6px;overflow-x:auto;padding:6px 0}
.tabbar .tabbtn{flex:0 0 auto;margin:0 2px;padding:8px 12px;border-radius:999px}
.tabbar .tabbtn.active{background:#111;color:#fff}
.tabpane{display:none}
.tabpane.active{display:block}
</style>
<div class="tabbar" role="tablist">
<button class="tabbtn active" data-tab="overview" role="tab" style="width:auto">Dashboard</button>
<button class="tabbtn" data-tab="profile" role="tab" style="width:auto">Profile</button>
<button class="tabbtn" data-tab="training" role="tab" style="width:auto">Training</button>
<button class="tabbtn" data-tab="skills" role="tab" style="width:auto">Skills</button>
<button class="tabbtn" data-tab="releases" role="tab" style="width:auto">Releases</button>
<button class="tabbtn" data-tab="billing" role="tab" style="width:auto">Billing</button>
<button class="tabbtn" data-tab="jobs" role="tab" style="width:auto">Jobs</button>
<button class="tabbtn" data-tab="keys" role="tab" style="width:auto">Keys</button>
<button class="tabbtn" data-tab="system" role="tab" style="width:auto">System</button>
<button class="tabbtn" data-tab="users" role="tab" style="width:auto">Users</button>
<button class="tabbtn" data-tab="support" role="tab" style="width:auto">Support</button>
</div>
<div id="toast" style="display:none;position:fixed;left:50%;bottom:18px;transform:translateX(-50%);z-index:110;max-width:92vw;padding:10px 16px;border-radius:8px;font-size:14px;box-shadow:0 4px 16px rgba(0,0,0,.3)"></div>
<div id="confirmModal" style="display:none;position:fixed;inset:0;background:rgba(0,0,0,.55);z-index:100;align-items:center;justify-content:center;padding:16px">
<div style="background:#fff;color:#111;border-radius:12px;max-width:480px;width:100%;padding:20px;box-shadow:0 8px 32px rgba(0,0,0,.3)">
<h3 id="confirmTitle" style="margin:0 0 8px"></h3>
<p id="confirmBody" style="margin:0 0 12px"></p>
<input id="confirmReason" style="display:none;width:100%;box-sizing:border-box" placeholder="Reason (required)">
<div style="display:flex;gap:8px;justify-content:flex-end;margin-top:16px">
<button id="confirmCancel" class="secondary" type="button">Cancel</button>
<button id="confirmOk" type="button">Confirm</button>
</div></div></div>
<section class="tabpane active" id="tab-overview">
<h2 id="sec-applink">App deep link</h2>
<p style="font-size:14px">Jarvis app ke Browser tab se ye console khulta hai — is page ka link: <code id="deepLinkUrl"></code> <button id="copyLinkBtn">Copy link</button>. Kisi section ka direct link: <a href="#sec-keys">Keys</a> · <a href="#sec-jobs">Jobs</a> · <a href="#sec-releases">Releases</a> · <a href="#sec-catalog">Skills catalog</a> · <a href="#sec-payments">Payments</a> · <a href="#sec-diagnostics">Diagnostics</a>. App me one-tap “Admin console” entry aur wapas-app link agle app release (free slot milne par) me aayenge — app me abhi koi deep-link scheme nahi hai.</p>
<h2 id="sec-dashboard">Dashboard</h2><div id="overview"><div class="skel tall"></div><div class="skel"></div><div class="skel"></div></div>
</section>
<section class="tabpane" id="tab-profile">
<h2 id="sec-profile">Profile</h2>
<p style="font-size:14px">Owner account — email, licence, tenant, paired devices aur session.</p>
<div id="profile"><div class="skel tall"></div></div>
<p><button id="signOutBtn" class="secondary" style="width:auto">Sign out</button></p>
</section>
<section class="tabpane" id="tab-keys">
<h2 id="sec-keys">Keys</h2><div id="keys"><div class="skel tall"></div></div>
<p style="font-size:14px">Owner tenant Gemini + Groq keys (BYOK) yahin se set hoti hain (live-validated, encrypted). Admin GitHub token yahan se set NAHI ho sakta — Worker secrets Cloudflare API se bahar se set hote hain; neeche status + step dekho.</p>
</section>
<section class="tabpane" id="tab-training">
<h2 id="sec-training">Training console</h2>
<p style="font-size:14px">Jarvis ko train karo — ek instruction per line (max 50). Admin instructions jeet-ti hain (source=admin).</p>
<textarea id="trainText" rows="4" placeholder="Hamesha Hinglish me jawab do&#10;Har subah 8 baje Purnea ka mausam batao"></textarea>
<button id="trainBtn">Train Jarvis</button><span id="trainOut"></span>
<h2 id="sec-patterns">Training — learned patterns</h2>
<p style="font-size:14px">Phone se sync hue patterns (source=phone) tabhi phone par wapas jayenge jab yahan approve ho jayein — bina approve ke kuch bhi wapas nahi jata. Admin patterns pehle se approved hote hain.</p>
<label>Source filter <select id="patSourceFilter"><option value="">All sources</option><option value="phone">phone</option><option value="admin">admin</option><option value="user">user</option></select></label>
<div id="trainPatterns"><div class="skel"></div></div>
<h3>Edit pattern</h3>
<p style="font-size:14px">Pattern edit karne ke liye list me Edit dabao — poora template yahin dikhega. Save karte hi naya template hash ban jata hai; jo pattern pehle se hai usi text par save karoge to 409 aayega.</p>
<input type="hidden" id="patEditId">
<label>Template<textarea id="patTemplate" rows="3" placeholder="Pattern text"></textarea></label>
<label><input id="patApproved" type="checkbox"> Approved (recall me use hoga)</label>
<button id="patSaveBtn">Save pattern</button><button id="patCancelBtn" style="display:none">Cancel edit</button><span id="patOut"></span>
<h2 id="sec-docs">Training — trained docs</h2>
<p style="font-size:14px">Phone ke Trained tab se sync hue docs aur /admin train console se bane docs — sirf title/metadata dikhta hai, content kabhi nahi. Delete sirf HUB wali copy hatata hai — phone par saved copy rehti hai. Re-sync doc ko phir se embed karta hai (searchable banane ke liye).</p>
<div id="trainDocs"><div class="skel"></div></div>
<h2 id="sec-runs">Training — runs</h2><div id="trainRuns"><div class="skel"></div></div>
</section>
<section class="tabpane" id="tab-skills">
<h2 id="sec-skills-queue">Skills — review queue</h2><div id="skillsQueue"><div class="skel"></div></div>
<h2 id="sec-catalog">Skills — catalog</h2><div id="skillsCatalog"><div class="skel"></div></div>
<h3>Add / edit catalog skill</h3>
<p style="font-size:14px">Catalog skill yahin se banta hai — code PR nahi chahiye. Name slug hona chahiye (lowercase, hyphen); id <code>cat-&lt;name&gt;</code> banega aur kabhi nahi badlega. Manifest v1 JSON ya Anthropic SKILL.md ho sakta hai (gate + args zaroori hain). Disable karne se skill phone catalog se gayab ho jata hai — purane installs rehte hain.</p>
<input type="hidden" id="catEditId">
<label>Name (slug)<input id="catName" placeholder="my-skill"></label>
<label>Description<input id="catDesc" placeholder="What this skill does"></label>
<label>Category<input id="catCategory" placeholder="productivity"></label>
<label>Tier<select id="catTier"><option value="free">free</option><option value="pro" selected>pro</option><option value="business">business</option></select></label>
<label>Manifest (JSON ya SKILL.md)<textarea id="catManifest" rows="6" placeholder='{"name":"my-skill","description":"…","version":"1.0.0","trigger":"…","steps":[{"action":"follow-skill-instructions"}],"gate":"confirm","args":{"type":"object","properties":{}}}'></textarea></label>
<button id="catSaveBtn">Add skill</button><button id="catCancelBtn" style="display:none">Cancel edit</button><span id="catOut"></span>
</section>
<section class="tabpane" id="tab-releases">
<h2 id="sec-releases">Releases</h2><div id="releases"><div class="skel"></div></div>
<h3>Publish a release</h3>
<p style="font-size:14px">Naya app version yahin se publish hota hai — /download aur home-page chip isi registry se padhte hain, code edit nahi chahiye. Add karne ke baad “Set current” dabao — tabhi /download par naya version dikhega. Current release ek hi hoti hai; purani rows history me rehti hain.</p>
<label>Version<input id="relVersion" placeholder="1.32.0"></label>
<label>Version name<input id="relVersionName" placeholder="1.32.0-PRO"></label>
<label>Version code<input id="relVersionCode" type="number" placeholder="75"></label>
<label>Size (bytes)<input id="relSizeBytes" type="number" placeholder="17090648"></label>
<label>Size label<input id="relSizeLabel" placeholder="16.30 MiB"></label>
<label>SHA-256<input id="relSha" placeholder="2b94… (64 lowercase hex chars)"></label>
<label>Drive file ID<input id="relDriveId" placeholder="1csNzPDCHrdd1WlIE-KrEAG-k3NalyLvy"></label>
<label>What changed (ek bullet per line)<textarea id="relChangelog" rows="5" placeholder="Skills update — …&#10;Browser camera — …"></textarea></label>
<button id="relSaveBtn">Add release</button><span id="relOut"></span>
</section>
<section class="tabpane" id="tab-billing">
<h2 id="sec-payments">Payments — pending UPI</h2><div id="payments"><div class="skel"></div></div>
<h2 id="sec-gates">Launch gates</h2><div id="gates"><div class="skel"></div></div>
<h2 id="sec-billing">Billing settings</h2><div id="billingSettings"><div class="skel tall"></div></div>
<h2 id="sec-telemetry">Telemetry</h2><div id="telemetry"><div class="skel"></div><div class="skel"></div></div>
</section>
<section class="tabpane" id="tab-jobs">
<h2 id="sec-jobs">Jobs — Main Executor</h2>
<p style="font-size:14px">Main Executor jobs — pause, resume, retry, cancel ya ek step chalao. Cancelled job kabhi merge nahi hota; paused job ko cron tick skip karta hai. Detail dekhne ke liye job id par click karo.</p>
<div id="jobs"><div class="skel"></div><div class="skel"></div></div>
<div id="jobDetail"></div>
<h3>Run a job</h3>
<p style="font-size:14px">Naya Main job chalao — owner tenant par. Pehle 3 steps abhi chalenge, baaki cron tick aage badhayega.</p>
<label>Ask<input id="jobAsk" placeholder="Fix the login crash on Android 15"></label>
<label>Repo (owner/name)<input id="jobRepo" placeholder="raj3kk/jarvis-agent-app"></label>
<button id="jobRunBtn">Run job</button><span id="jobRunOut"></span>
<h3>Send test push</h3>
<p style="font-size:14px">Owner ke paired phone par real test push bhejta hai — phone par notification dikhni chahiye, tabhi FCM live proof poora hoga.</p>
<button id="fcmTestBtn">Send test push to my phone</button><span id="fcmTestOut"></span>
</section>
<section class="tabpane" id="tab-system">
<h2 id="sec-diagnostics">Diagnostics</h2><div id="diagnostics"><div class="skel tall"></div></div>
<h2 id="sec-traces">Traces</h2>
<p style="font-size:14px">Hub traces — newest first. Kind filter khali chhodo to sab dikhenge.</p>
<label>Kind filter (optional)<input id="traceKind" placeholder="main_step_failed"></label>
<button id="traceLoadBtn">Load traces</button>
<div id="traces"><div class="skel"></div></div>
<h2 id="sec-audit">Admin audit log</h2><div id="auditLog"><div class="skel"></div></div>
<h2 id="sec-backups">Backups</h2><div id="backups"><div class="skel"></div></div>
<button id="backupNowBtn">Run backup now (owner tenant)</button><span id="backupOut"></span>
<h2 id="sec-deploys">Hub deploys</h2><div id="deploys"><div class="skel"></div></div>
</section>
<section class="tabpane" id="tab-users">
<h2 id="sec-licences">Users / licences</h2><div id="licences"><div class="skel"></div><div class="skel"></div></div>
<h2 id="sec-accounts">Accounts (signup / plan)</h2><div id="accounts"><div class="skel"></div></div>
</section>
<section class="tabpane" id="tab-support">
<h2 id="sec-support">Support tickets</h2><p style="font-size:14px">User ke ticket — jawab likh kar Resolve karo. Ticket me secret aaya ho to jawab me use kabhi dohrao mat.</p><div id="supportList"><div class="skel"></div></div>
</section>
<script>
const $=id=>document.getElementById(id);
function show(msg,ok){const m=$("msg");m.style.display="block";m.className="msg "+(ok?"ok":"err");m.textContent=msg;toast(msg,ok);}
function toast(msg,ok){const t=$("toast");t.style.display="block";t.style.background=ok?"#137333":"#b3261e";t.style.color="#fff";t.textContent=msg;clearTimeout(window.__toastTimer);window.__toastTimer=setTimeout(()=>{t.style.display="none";},4000);}
// Hub v43: in-page confirm modal — the Jarvis WebView silently denies
// JS dialogs, so every guarded admin action uses this instead.
// Resolves true (confirmed) / false (cancelled); with {reason:true} it
// resolves the reason string (may be "") or false when cancelled.
let __confirmResolve=null;
function askConfirm(title,body,opts={}){
return new Promise((resolve)=>{
$("confirmTitle").textContent=title;
$("confirmBody").textContent=body;
const ri=$("confirmReason");
ri.style.display=opts.reason?"block":"none";
ri.value="";
$("confirmOk").textContent=opts.confirmLabel||"Confirm";
$("confirmModal").style.display="flex";
__confirmResolve=(ok)=>{
$("confirmModal").style.display="none";
if(!ok){resolve(false);return;}
if(opts.reason){resolve(ri.value.trim());return;}
resolve(true);
};
});
}
$("confirmOk").onclick=()=>{if(__confirmResolve)__confirmResolve(true);};
$("confirmCancel").onclick=()=>{if(__confirmResolve)__confirmResolve(false);};
async function get(path){try{const r=await fetch(path);return {status:r.status,body:await r.json().catch(()=>({}))};}catch(e){return {status:0,body:{error:"network — dobara try karo"}};}}
async function post(path,body){try{const r=await fetch(path,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});return {status:r.status,body:await r.json().catch(()=>({}))};}catch(e){return {status:0,body:{error:"network — dobara try karo"}};}}
function esc(s){return String(s??"").replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;");}
// Hub v43: overview is cached — Train / Run-job / Backup-now wait on
// ensureOverview() instead of failing with "Tenant id load nahi hua"
// when the Overview tab has not loaded yet.
let __overviewPromise=null;
function ensureOverview(){
if(!__overviewPromise){__overviewPromise=loadOverview().then(d=>{if(!d)__overviewPromise=null;return d;}).catch(()=>{__overviewPromise=null;return null;});}
return __overviewPromise;
}
async function loadOverview(){
const o=await get("/api/admin/overview");
if(o.status!==200||!o.body.usage){$("overview").textContent="Overview load nahi hua: "+(o.body.error||o.status)+" — tab dobara dabao, retry hoga.";$("licences").textContent="Licences load nahi hue — retry karo.";return null;}
const d=o.body;
window.__tenantId=d.usage.tenant_id;
$("overview").innerHTML="<table><tr><th>Hub version</th><td>"+esc(d.version)+"</td></tr><tr><th>Devices paired</th><td>"+d.devices.count+"</td></tr><tr><th>Main jobs</th><td>"+d.jobs.count+"</td></tr><tr><th>AI replies ("+esc(d.usage.period)+")</th><td>"+d.usage.replies+" / "+d.usage.replies_cap+(d.usage.warnings.length?" — WARNING: "+esc(d.usage.warnings.join(", ")):"")+"</td></tr><tr><th>Licences</th><td>"+d.licences.count+"</td></tr><tr><th>FCM tokens</th><td>"+d.fcm.tokens+"</td></tr><tr><th>Last cron tick</th><td>"+(d.health.last_cron_tick_at?new Date(d.health.last_cron_tick_at).toISOString():"never")+"</td></tr></table>";
$("licences").innerHTML=d.licences.recent.length?("<table><tr><th>Licence</th><th>User</th><th>Status</th><th>Device</th></tr>"+d.licences.recent.map(l=>"<tr><td><code>"+esc(l.key_masked)+"</code></td><td>"+esc(l.user_id)+"</td><td>"+esc(l.status)+"</td><td>"+esc(l.device_id||"—")+"</td></tr>").join("")+"</table>"):"<p>No licences yet.</p>";
return d;
}
async function loadProfile(){
const p=await get("/api/admin/profile");
if(p.status!==200){$("profile").textContent="Profile load nahi hua: "+(p.body.error||p.status);return;}
const d=p.body;
$("profile").innerHTML="<table><tr><th>Email</th><td>"+esc(d.email)+"</td></tr><tr><th>Admin</th><td>"+(d.is_admin?"yes — owner":"no")+"</td></tr><tr><th>Tenant</th><td>"+(d.tenant?esc(d.tenant.id)+" ("+esc(d.tenant.plan_tier)+")":"—")+"</td></tr><tr><th>Licence</th><td>"+(d.licence?esc(d.licence.key_masked)+" — "+esc(d.licence.status):"—")+"</td></tr><tr><th>Devices paired</th><td>"+d.devices.count+"</td></tr><tr><th>Session expires</th><td>"+esc(fmtDate(d.session.expires_at))+"</td></tr></table>"
+(d.devices.recent&&d.devices.recent.length?("<h3>Recent devices</h3><table><tr><th>Device</th><th>Last seen</th><th>Enabled</th></tr>"+d.devices.recent.map(x=>"<tr><td><code>"+esc(x.device_id)+"</code></td><td>"+esc(fmtDate(x.last_seen))+"</td><td>"+(x.enabled?"yes":"no")+"</td></tr>").join("")+"</table>"):"");
}
$("signOutBtn").onclick=async()=>{await post("/api/licence-web/logout",{});location.href="/licence/login";};
async function loadKeys(){
const k=await get("/api/admin/keys");
if(k.status!==200){$("keys").textContent="Keys status load nahi hua: "+(k.body.error||k.status);return;}
const d=k.body;
$("keys").innerHTML="<table><tr><th>Tenant Gemini key (BYOK)</th><td>"+(d.has_gemini_key?"set":"not set")+"</td></tr><tr><th>Tenant Groq key (BYOK)</th><td>"+(d.has_groq_key?"set":"not set")+"</td></tr><tr><th>Founder Gemini key (Worker secret)</th><td>"+(d.founder_gemini_key_set?"set":"not set")+"</td></tr><tr><th>Founder Groq key (Worker secret)</th><td>"+(d.founder_groq_key_set?"set":"not set")+"</td></tr><tr><th>Admin GitHub token (Worker secret)</th><td>"+(d.github_admin_token_set?"set":"not set — set it with the Cloudflare API (wrangler secret put GITHUB_ADMIN_TOKEN) — Main Executor ka live PR flow iske bina propose-only rehta hai")+"</td></tr></table>"
+"<label>Owner tenant Gemini key (BYOK) (set/replace — live-validated)<input id='gemKey' type='password' placeholder='AIza…' autocomplete='off'></label><button id='gemBtn'>Set Gemini key</button><span id='gemOut'></span>"
+"<label>Owner tenant Groq key (BYOK) (set/replace — live-validated)<input id='groqKey' type='password' placeholder='gsk…' autocomplete='off'></label><button id='groqBtn'>Set Groq key</button><span id='groqOut'></span>";
$("gemBtn").onclick=async()=>{const v=$("gemKey").value.trim();if(!v)return show("Key likho.",false);
const r=await post("/api/admin/keys/gemini",{gemini_key:v});
if(r.status===200){show("Gemini key set — live-validated + encrypted.",true);$("gemKey").value="";}
else show("Error: "+(r.body.error||r.status),false);};
$("groqBtn").onclick=async()=>{const v=$("groqKey").value.trim();if(!v)return show("Key likho.",false);
const r=await post("/api/admin/keys/groq",{groq_key:v});
if(r.status===200){show("Groq key set — live-validated + encrypted.",true);$("groqKey").value="";}
else show("Error: "+(r.body.error||r.status),false);};
}
function fmtDate(v){if(v===null||v===undefined)return "—";const d=new Date(v);return isNaN(d.getTime())?String(v):d.toLocaleString();}
function escAttr(s){return esc(s).replace(/"/g,"&quot;");}
async function loadPayments(){
const p=await get("/api/billing/admin/pending");
if(p.status!==200){$("payments").textContent="Payments load nahi hua: "+(p.body.error||p.status);return;}
const rows=p.body.pending||[];
$("payments").innerHTML=rows.length?("<table><tr><th>UTR</th><th>Amount</th><th>Owner</th><th>Created</th><th></th></tr>"+rows.map(r=>"<tr><td><code>"+esc(r.utr||"—")+"</code></td><td>₹"+((r.amount_paise||0)/100).toFixed(2)+"</td><td>"+esc(r.owner_email||r.tenant_id||"—")+"</td><td>"+esc(fmtDate(r.created_at))+"</td><td><button data-act='approve' data-id='"+escAttr(r.payment_id)+"'>Approve</button> <button data-act='reject' data-id='"+escAttr(r.payment_id)+"'>Reject</button></td></tr>").join("")+"</table>"):"<p>No pending payments.</p>";
$("payments").querySelectorAll("button[data-act]").forEach(b=>{b.onclick=async()=>{
const id=b.getAttribute("data-id");const act=b.getAttribute("data-act");
if(act==="approve"){
if(!(await askConfirm("Approve payment?","Approve payment "+id+"? Subscription ACTIVE ho jayegi.")))return;
const r=await post("/api/billing/admin/approve",{payment_id:id});
if(r.status===200){show("Payment approved — subscription ACTIVE.",true);loadPayments();}
else show("Error: "+(r.body.error||r.status),false);
}else{
const reason=await askConfirm("Reject payment?","Reject payment "+id+"? Reason zaroori hai.",{reason:true});
if(reason===false)return;
if(!reason)return show("Reason likho — bina reason reject nahi hoga.",false);
const r=await post("/api/billing/admin/reject",{payment_id:id,reason:reason.trim()});
if(r.status===200){show("Payment rejected.",true);loadPayments();}
else show("Error: "+(r.body.error||r.status),false);
}
};});
}
async function loadSkillsQueue(){
const q=await get("/api/admin/skills/pending");
if(q.status!==200){$("skillsQueue").textContent="Skills queue load nahi hua: "+(q.body.error||q.status);return;}
const rows=q.body.pending||[];
$("skillsQueue").innerHTML=rows.length?("<table><tr><th>Skill</th><th>Submitted by</th><th>User approved</th><th>Created</th><th></th></tr>"+rows.map(r=>"<tr><td><strong>"+esc(r.name||r.skill_id)+"</strong><br><span style='font-size:13px'>"+esc((r.description||"").slice(0,120))+"</span></td><td>"+esc(r.submitted_by||"—")+"</td><td>"+(r.user_approved?"yes":"no")+"</td><td>"+esc(fmtDate(r.created_at))+"</td><td><button data-act='approve' data-id='"+escAttr(r.skill_id)+"'>Approve</button> <button data-act='reject' data-id='"+escAttr(r.skill_id)+"'>Reject</button></td></tr>").join("")+"</table>"):"<p>No skills waiting for review.</p>";
$("skillsQueue").querySelectorAll("button[data-act]").forEach(b=>{b.onclick=async()=>{
const id=b.getAttribute("data-id");const act=b.getAttribute("data-act");
if(act==="approve"){
if(!(await askConfirm("Approve skill?","Approve skill "+id+"? Clean Render scan zaroori hai — scan me findings hui to approve block hoga.")))return;
const r=await post("/api/skills/review",{skill_id:id,decision:"approved"});
if(r.status===200){show("Skill approved.",true);loadSkillsQueue();}
else if(r.status===409&&r.body.error==="scan_findings")show("Scan findings: "+((r.body.findings||[]).length)+" — approve blocked, skill quarantined hi rahegi.",false);
else if(r.status===503)show("Scan unavailable — Render scan nahi chala, baad me try karo.",false);
else show("Error: "+(r.body.error||r.status),false);
}else{
const reason=await askConfirm("Reject skill?","Reject skill "+id+"? Reason zaroori hai.",{reason:true});
if(reason===false)return;
if(!reason)return show("Reason likho — bina reason reject nahi hoga.",false);
const r=await post("/api/skills/review",{skill_id:id,decision:"rejected",reason:reason.trim()});
if(r.status===200){show("Skill rejected.",true);loadSkillsQueue();}
else show("Error: "+(r.body.error||r.status),false);
}
};});
}
async function loadCatalog(){
const l=await get("/api/admin/skills/list");
if(l.status!==200){$("skillsCatalog").textContent="Catalog load nahi hua: "+(l.body.error||l.status);return;}
const rows=l.body.skills||[];
$("skillsCatalog").innerHTML=rows.length?("<table><tr><th>Skill</th><th>Category</th><th>Tier</th><th>Source</th><th>Enabled</th><th>Installs</th><th></th></tr>"+rows.map(r=>"<tr><td><strong>"+esc(r.name)+"</strong><br><span style='font-size:13px'>"+esc((r.description||"").slice(0,120))+"</span></td><td>"+esc(r.category)+"</td><td>"+esc(r.tier)+"</td><td>"+esc(r.source)+"</td><td>"+(r.enabled?"yes":"no")+"</td><td>"+(r.installs||0)+"</td><td><button data-act='edit' data-id='"+escAttr(r.id)+"'>Edit</button> <button data-act='"+(r.enabled?"disable":"enable")+"' data-id='"+escAttr(r.id)+"'>"+(r.enabled?"Disable":"Enable")+"</button></td></tr>").join("")+"</table>"):"<p>No catalog skills yet.</p>";
$("skillsCatalog").querySelectorAll("button[data-act]").forEach(b=>{b.onclick=async()=>{
const id=b.getAttribute("data-id");const act=b.getAttribute("data-act");
if(act==="edit"){
const g=await get("/api/admin/skills/catalog/"+encodeURIComponent(id));
if(g.status!==200)return show("Skill load nahi hua: "+(g.body.error||g.status),false);
const s=g.body.skill;
$("catEditId").value=s.id;$("catName").value=s.name;$("catDesc").value=s.description;$("catCategory").value=s.category;$("catTier").value=s.tier;
$("catManifest").value=JSON.stringify(g.body.manifest,null,2);
$("catSaveBtn").textContent="Save changes";$("catCancelBtn").style.display="";$("catOut").textContent="";
return;
}
const on=act==="enable";
if(!(await askConfirm((on?"Enable skill?":"Disable skill?"),(on?"Enable":"Disable")+" skill "+id+(on?"? Phone catalog me phir dikhega.":"? Phone catalog se gayab ho jayega aur naye installs ruk jayenge."))))return;
const r=await post("/api/admin/skills/catalog/"+encodeURIComponent(id)+"/"+act,{});
if(r.status===200){show("Skill "+(on?"enabled.":"disabled."),true);loadCatalog();}
else show("Error: "+(r.body.error||r.status),false);
};});
}
function resetCatForm(){$("catEditId").value="";$("catName").value="";$("catDesc").value="";$("catCategory").value="";$("catManifest").value="";$("catSaveBtn").textContent="Add skill";$("catCancelBtn").style.display="none";}
async function loadReleases(){
const l=await get("/api/admin/releases/list");
if(l.status!==200){$("releases").textContent="Releases load nahi hua: "+(l.body.error||l.status);return;}
const rows=l.body.releases||[];
$("releases").innerHTML=rows.length?("<table><tr><th>Version</th><th>Code</th><th>Size</th><th>SHA-256</th><th>Current</th><th>Created</th><th></th></tr>"+rows.map(r=>"<tr><td><strong>"+esc(r.version)+"</strong><br><span style='font-size:13px'>"+esc(r.version_name||"")+"</span></td><td>"+r.version_code+"</td><td>"+esc(r.size_label||"")+"</td><td><code>"+esc((r.sha256||"").slice(0,12))+"…</code></td><td>"+(r.is_current?"yes":"no")+"</td><td>"+esc(fmtDate(r.created_at))+"</td><td>"+(r.is_current?"":"<button data-act='set-current' data-id='"+escAttr(r.id)+"'>Set current</button>")+"</td></tr>").join("")+"</table>"):"<p>No releases yet.</p>";
$("releases").querySelectorAll("button[data-act='set-current']").forEach(b=>{b.onclick=async()=>{
const id=b.getAttribute("data-id");
if(!(await askConfirm("Set current release?","Set "+id+" as the current release? /download par yahi version dikhega.")))return;
const r=await post("/api/admin/releases/"+encodeURIComponent(id)+"/set-current",{});
if(r.status===200){show("Current release: "+r.body.release.version+".",true);loadReleases();}
else show("Error: "+(r.body.error||r.status),false);
};});
}
async function loadTrainPatterns(){
const srcEl=$("patSourceFilter");const src=srcEl?srcEl.value:"";
const p=await get("/api/admin/training/patterns"+(src?"?source="+encodeURIComponent(src):""));
if(p.status!==200){$("trainPatterns").textContent="Patterns load nahi hua: "+(p.body.error||p.status);return;}
const rows=p.body.patterns||[];
$("trainPatterns").innerHTML=rows.length?("<table><tr><th>Pattern</th><th>Source</th><th>Uses</th><th>Last seen</th><th>Approved</th><th></th></tr>"+rows.map(r=>"<tr><td>"+esc(r.template_preview)+"</td><td>"+esc(r.source)+"</td><td>"+r.use_count+"</td><td>"+esc(fmtDate(r.last_seen))+"</td><td>"+(r.approved?"yes":"no")+"</td><td>"+(r.source==="phone"?"<button data-act='"+(r.approved?"unapprove":"approve")+"' data-id='"+escAttr(r.id)+"'>"+(r.approved?"Unapprove":"Approve")+"</button> ":"")+"<button data-act='edit' data-id='"+escAttr(r.id)+"'>Edit</button> <button data-act='delete' data-id='"+escAttr(r.id)+"'>Delete</button></td></tr>").join("")+"</table>"):"<p>No learned patterns yet.</p>";
$("trainPatterns").querySelectorAll("button[data-act]").forEach(b=>{b.onclick=async()=>{
const id=b.getAttribute("data-id");const act=b.getAttribute("data-act");
if(act==="approve"||act==="unapprove"){
const on=act==="approve";
if(!(await askConfirm((on?"Approve pattern?":"Unapprove pattern?"),(on?"Approve":"Unapprove")+" pattern "+id+(on?"? Ye phone par wapas jayega (approved patterns pull me).":"? Ye phone ke approved pull se hat jayega."))))return;
const r=await post("/api/admin/training/patterns/"+encodeURIComponent(id),{approved:on});
if(r.status===200){show("Pattern "+(on?"approved — ab phone par wapas jayega.":"unapproved."),true);loadTrainPatterns();}
else show("Error: "+(r.body.error||r.status),false);
return;
}
if(act==="edit"){
const g=await get("/api/admin/training/patterns/"+encodeURIComponent(id));
if(g.status!==200)return show("Pattern load nahi hua: "+(g.body.error||g.status),false);
const s=g.body.pattern;
$("patEditId").value=s.id;$("patTemplate").value=s.template;$("patApproved").checked=!!s.approved;
$("patSaveBtn").textContent="Save pattern";$("patCancelBtn").style.display="";$("patOut").textContent="";
return;
}
if(!(await askConfirm("Delete pattern?","Delete pattern "+id+"? Ye wapas nahi aayega.")))return;
const r=await post("/api/admin/training/patterns/"+encodeURIComponent(id)+"/delete",{});
if(r.status===200){show("Pattern deleted.",true);loadTrainPatterns();}
else show("Error: "+(r.body.error||r.status),false);
};});
}
async function loadTrainDocs(){
const d=await get("/api/admin/training/memories");
if(d.status!==200){$("trainDocs").textContent="Trained docs load nahi hua: "+(d.body.error||d.status);return;}
const rows=d.body.memories||[];
$("trainDocs").innerHTML=rows.length?("<table><tr><th>Title</th><th>Source</th><th>Kind</th><th>Chars</th><th>Date</th><th>Searchable</th><th></th></tr>"+rows.map(r=>"<tr><td><strong>"+esc(r.title)+"</strong></td><td>"+esc(r.source)+"</td><td>"+esc(r.kind)+"</td><td>"+r.chars+"</td><td>"+esc(fmtDate(r.created_at))+"</td><td>"+(r.searchable?"yes":"no")+"</td><td><button data-act='resync' data-id='"+r.id+"'>Re-sync</button> <button data-act='delete' data-id='"+r.id+"'>Delete</button></td></tr>").join("")+"</table>"):"<p>No trained docs on the hub yet.</p>";
$("trainDocs").querySelectorAll("button[data-act]").forEach(b=>{b.onclick=async()=>{
const id=b.getAttribute("data-id");const act=b.getAttribute("data-act");
if(act==="resync"){
if(!(await askConfirm("Re-sync doc?","Re-sync doc "+id+"? Iska content phir se embed hoga (searchable banane ke liye).")))return;
const r=await post("/api/admin/training/memories/"+id+"/resync",{});
if(r.status===200){show("Doc re-synced — searchable again.",true);loadTrainDocs();}
else if(r.status===402)show("Re-sync nahi hua — AI key chahiye (BYOK). Owner tenant key /admin Keys section me set karo.",false);
else show("Error: "+(r.body.error||r.status),false);
return;
}
if(!(await askConfirm("Delete doc?","Delete doc "+id+" from the hub? Phone par saved copy rehti hai — sirf hub wali copy jayegi.")))return;
const r=await post("/api/admin/training/memories/"+id+"/delete",{});
if(r.status===200){show("Doc deleted from the hub.",true);loadTrainDocs();}
else show("Error: "+(r.body.error||r.status),false);
};});
}
async function loadTrainRuns(){
const r=await get("/api/admin/training/runs");
if(r.status!==200){$("trainRuns").textContent="Training runs load nahi hua: "+(r.body.error||r.status);return;}
const rows=r.body.runs||[];
$("trainRuns").innerHTML=rows.length?("<table><tr><th>Date</th><th>Kind</th><th>Memories added</th><th>Patterns added</th></tr>"+rows.map(x=>"<tr><td>"+esc(fmtDate(x.created_at))+"</td><td>"+esc(x.kind||"admin_train")+"</td><td>"+x.memories_added+"</td><td>"+x.patterns_added+"</td></tr>").join("")+"</table>"):"<p>No training runs yet.</p>";
}
async function loadGates(){
const g=await get("/api/billing/admin/launch-gates");
if(g.status!==200){$("gates").textContent="Launch gates load nahi hua: "+(g.body.error||g.status);return;}
const rows=g.body.gates||[];
$("gates").innerHTML=rows.length?("<table><tr><th>Gate</th><th>Status</th><th>Note</th></tr>"+rows.map(r=>"<tr><td><code>"+esc(r.gate)+"</code></td><td>"+esc(r.status)+"</td><td>"+esc(r.note||"")+"</td></tr>").join("")+"</table>"):"<p>No gates.</p>";
}
async function loadBackups(){
const b=await get("/api/billing/admin/backups");
if(b.status!==200){$("backups").textContent="Backups load nahi hua: "+(b.body.error||b.status);return;}
const rows=b.body.backups||[];
$("backups").innerHTML=rows.length?("<table><tr><th>Backup</th><th>Tenant</th><th>Kind</th><th>Size</th><th>Created</th><th></th></tr>"+rows.map(r=>"<tr><td><code>"+esc(r.id)+"</code></td><td>"+esc(r.tenant_id||"—")+"</td><td>"+esc(r.kind||"—")+"</td><td>"+(r.size_bytes||0)+" B</td><td>"+esc(fmtDate(r.created_at))+"</td><td><button data-act='restore-test' data-id='"+escAttr(r.id)+"'>Restore test</button></td></tr>").join("")+"</table>"):"<p>No backups yet.</p>";
$("backups").querySelectorAll("button[data-act='restore-test']").forEach(btn=>{btn.onclick=async()=>{
const id=btn.getAttribute("data-id");
if(!(await askConfirm("Restore test?","Restore test (dry-run) for backup "+id+"?")))return;
const r=await post("/api/billing/admin/backup/restore-test",{backup_id:id});
$("backupOut").textContent=r.status===200?(" Restore test OK: "+r.body.tables+" tables, "+r.body.size_bytes+" B."):(" Error: "+(r.body.error||r.status));
};});
}
async function loadBillingSettings(){
const s=await get("/api/billing/admin/settings");
if(s.status!==200){$("billingSettings").textContent="Billing settings load nahi hua: "+(s.body.error||s.status);return;}
const d=s.body.settings||{};
$("billingSettings").innerHTML="<label>UPI VPA<input id='bsVpa' value='"+escAttr(d.upi_vpa||"")+"' placeholder='admin@okhdfc'></label>"
+"<label>Grievance officer name<input id='bsGName' value='"+escAttr(d.grievance_officer_name||"")+"'></label>"
+"<label>Grievance officer designation<input id='bsGDesig' value='"+escAttr(d.grievance_officer_designation||"")+"'></label>"
+"<label>Grievance officer email<input id='bsGEmail' type='email' value='"+escAttr(d.grievance_officer_email||"")+"'></label>"
+"<label><input id='bsCard' type='checkbox' "+(d.e2b_card_on_file==="1"?"checked":"")+"> E2B card on file</label>"
+"<label><input id='bsHobby' type='checkbox' "+(d.e2b_hobby_exhausted==="1"?"checked":"")+"> E2B hobby exhausted</label>"
+"<button id='bsSave'>Save billing settings</button><span id='bsOut'></span>";
$("bsSave").onclick=async()=>{
const body={};
const vpa=$("bsVpa").value.trim();if(vpa)body.upi_vpa=vpa;
const gn=$("bsGName").value.trim();if(gn)body.grievance_officer_name=gn;
const gd=$("bsGDesig").value.trim();if(gd)body.grievance_officer_designation=gd;
const ge=$("bsGEmail").value.trim();if(ge)body.grievance_officer_email=ge;
body.e2b_card_on_file=$("bsCard").checked?"1":"0";
body.e2b_hobby_exhausted=$("bsHobby").checked?"1":"0";
if(!(await askConfirm("Save billing settings?","Billing settings save karein?")))return;
const r=await post("/api/billing/admin/settings",body);
$("bsOut").textContent=r.status===200?" Saved.":" Error: "+(r.body.error||r.status);
};
}
async function loadTelemetry(){
const t=await get("/api/billing/admin/telemetry");
if(t.status!==200){$("telemetry").textContent="Telemetry load nahi hua: "+(t.body.error||t.status);return;}
const rows=t.body.tenants||[];
$("telemetry").innerHTML=rows.length?("<table><tr><th>Tenant</th><th>Owner</th><th>Plan</th><th>Replies</th><th>LLM calls</th><th>Cost</th></tr>"+rows.map(r=>"<tr><td><code>"+esc(r.tenant_id)+"</code></td><td>"+esc(r.owner_email||"—")+"</td><td>"+esc(r.plan_tier||"—")+"</td><td>"+(r.usage?r.usage.replies:0)+"</td><td>"+(r.usage?r.usage.llm_calls:0)+"</td><td>$"+(((r.usage?r.usage.cost_usd_micro:0)||0)/1000000).toFixed(4)+"</td></tr>").join("")+"</table>"):"<p>No tenants.</p>";
}
const JOB_STEPPABLE=["received","planned","editing","validating","blocked_token"];
const JOB_CANCELLABLE=["received","planned","editing","validating","blocked_token","parked","partial","paused"];
const JOB_PAUSABLE=["received","planned","editing","validating","blocked_token"];
async function loadJobs(){
const l=await get("/api/admin/jobs/list");
if(l.status!==200){$("jobs").textContent="Jobs load nahi hua: "+(l.body.error||l.status);return;}
const rows=l.body.jobs||[];
$("jobs").innerHTML=rows.length?("<table><tr><th>Job</th><th>Status</th><th>Ask</th><th>Repo</th><th>Updated</th><th></th></tr>"+rows.map(j=>{
let acts="<button data-act='detail' data-id='"+escAttr(j.id)+"'>Detail</button>";
if(JOB_CANCELLABLE.includes(j.status))acts+=" <button data-act='cancel' data-id='"+escAttr(j.id)+"'>Cancel</button>";
if(JOB_PAUSABLE.includes(j.status))acts+=" <button data-act='pause' data-id='"+escAttr(j.id)+"'>Pause</button>";
if(j.status==="paused")acts+=" <button data-act='resume' data-id='"+escAttr(j.id)+"'>Resume</button>";
if(j.status==="failed")acts+=" <button data-act='retry' data-id='"+escAttr(j.id)+"'>Retry</button>";
if(JOB_STEPPABLE.includes(j.status)||j.status==="partial")acts+=" <button data-act='step' data-id='"+escAttr(j.id)+"' data-partial='"+(j.status==="partial"?"1":"")+"'>Step</button>";
return "<tr><td><code>"+esc(j.id)+"</code></td><td>"+esc(j.status)+"</td><td>"+esc(j.ask||"")+"</td><td>"+esc(j.repo||"")+"</td><td>"+esc(fmtDate(j.updated_at))+"</td><td>"+acts+"</td></tr>";}).join("")+"</table>"):"<p>No Main jobs yet.</p>";
$("jobs").querySelectorAll("button[data-act]").forEach(b=>{b.onclick=async()=>{
const id=b.getAttribute("data-id");const act=b.getAttribute("data-act");
if(act==="detail"){loadJobDetail(id);return;}
if(act==="step"){
const resume=b.getAttribute("data-partial")==="1";
if(!(await askConfirm("Run one step?","Job "+id+" ka ek step chalana hai?"+(resume?" (partial job — resume:true ke saath chalega.)":""))))return;
const r=await post("/api/admin/jobs/"+encodeURIComponent(id)+"/step",{resume});
if(r.status===200){show("Step chala — status: "+r.body.status+".",true);loadJobs();loadJobDetail(id);}
else show("Error: "+(r.body.error||r.status)+(r.body.detail?" — "+r.body.detail:""),false);
return;
}
const verb={cancel:"Cancel",pause:"Pause",resume:"Resume",retry:"Retry"}[act];
if(!(await askConfirm(verb+" job?",verb+" job "+id+"?"+(act==="cancel"?" Cancelled job kabhi merge nahi hota.":""))))return;
const r=await post("/api/admin/jobs/"+encodeURIComponent(id)+"/"+act,{});
if(r.status===200){show("Job "+act+" ho gaya — status: "+r.body.job.status+".",true);loadJobs();loadJobDetail(id);}
else show("Error: "+(r.body.error||r.status)+(r.body.detail?" — "+r.body.detail:""),false);
};});
}
async function loadJobDetail(id){
const g=await get("/api/admin/jobs/"+encodeURIComponent(id));
if(g.status!==200){$("jobDetail").innerHTML="<p>Job load nahi hua: "+esc(g.body.error||g.status)+"</p>";return;}
const j=g.body.job;
const plan=j.plan&&j.plan.steps?("<p><strong>Plan steps:</strong> "+j.plan.steps.map(s=>esc(s.id+" — "+s.title)).join(" | ")+"</p>"):"";
const tr=(j.transcript||[]).slice(-10).map(e=>"<tr><td>"+esc(fmtDate(e.at))+"</td><td>"+esc(e.phase)+"</td><td>"+esc((e.note||"").slice(0,200))+"</td></tr>").join("");
$("jobDetail").innerHTML="<h3>Job "+esc(j.id)+"</h3><table><tr><th>Status</th><td>"+esc(j.status)+"</td></tr><tr><th>Ask</th><td>"+esc(j.ask||"")+"</td></tr><tr><th>Repo</th><td>"+esc(j.repo||"")+"</td></tr><tr><th>Branch</th><td>"+esc(j.branch||"—")+"</td></tr><tr><th>PR</th><td>"+(j.pr_url?"<a href='"+escAttr(j.pr_url)+"'>"+esc(j.pr_url)+"</a>":"—")+"</td></tr><tr><th>Error</th><td>"+esc(j.error||"—")+"</td></tr><tr><th>Steps / retries</th><td>"+j.steps_used+" / "+j.retries_used+"</td></tr></table>"+plan+(tr?"<table><tr><th>Time</th><th>Phase</th><th>Note</th></tr>"+tr+"</table>":"<p>No transcript yet.</p>");
}
async function loadDiagnostics(){
const d=await get("/api/admin/diagnostics");
if(d.status!==200){$("diagnostics").textContent="Diagnostics load nahi hua: "+(d.body.error||d.status);return;}
const g=d.body.diagnostics;
const byStatus=Object.entries(g.jobs.by_status).map(([s,n])=>esc(s)+": "+n).join(", ")||"—";
const failed=g.jobs.failed.map(j=>"<tr><td><code>"+esc(j.id)+"</code></td><td>"+esc(j.ask||"")+"</td><td>"+esc(j.error||"—")+"</td></tr>").join("");
const sends=g.fcm.recent_sends.map(s=>"<tr><td>"+esc(s.kind)+"</td><td>"+esc(s.status)+"</td><td>"+esc(fmtDate(s.created_at))+"</td></tr>").join("");
const fails=g.failures.step_failures.map(f=>"<tr><td>"+esc(fmtDate(f.created_at))+"</td><td><code>"+esc(f.job_id||"—")+"</code></td><td>"+esc(f.error||"—")+"</td></tr>").join("");
$("diagnostics").innerHTML="<table>"
+"<tr><th>Hub version</th><td>"+esc(g.version)+"</td></tr>"
+"<tr><th>Last cron tick</th><td>"+(g.cron.last_tick_at?fmtDate(g.cron.last_tick_at)+" ("+esc(g.cron.last_tick_source||"")+", cadence "+(g.cron.cadence_s??"—")+"s, "+g.cron.ticks_last_hour+" ticks last hour)":"never")+"</td></tr>"
+"<tr><th>Main jobs</th><td>"+g.jobs.total+" ("+byStatus+")</td></tr>"
+"<tr><th>Scheduled jobs</th><td>"+g.scheduled_jobs.total+" total, "+g.scheduled_jobs.enabled+" enabled, "+g.scheduled_jobs.due+" due</td></tr>"
+"<tr><th>FCM tokens</th><td>"+g.fcm.tokens+"</td></tr>"
+"<tr><th>Observability</th><td>Langfuse: "+(g.observability.langfuse.configured?"configured":"not configured")+", Sentry: "+(g.observability.sentry.configured?"configured":"not configured")+", Upstash: "+(g.observability.upstash.configured?"configured":"not configured")+"</td></tr>"
+"</table>"
+(failed?"<h3>Recent failed jobs</h3><table><tr><th>Job</th><th>Ask</th><th>Error</th></tr>"+failed+"</table>":"")
+(sends?"<h3>Recent FCM sends</h3><table><tr><th>Kind</th><th>Status</th><th>When</th></tr>"+sends+"</table>":"")
+(fails?"<h3>Recent step failures</h3><table><tr><th>When</th><th>Job</th><th>Error</th></tr>"+fails+"</table>":"");
}
async function loadTraces(){
const kind=$("traceKind").value.trim();
const t=await get("/api/admin/traces?limit=50"+(kind?"&kind="+encodeURIComponent(kind):""));
if(t.status!==200){$("traces").textContent="Traces load nahi hua: "+(t.body.error||t.status);return;}
const rows=t.body.traces||[];
$("traces").innerHTML=rows.length?("<table><tr><th>When</th><th>Tenant</th><th>Kind</th><th>Detail</th></tr>"+rows.map(r=>"<tr><td>"+esc(fmtDate(r.created_at))+"</td><td>"+esc(r.tenant_id)+"</td><td>"+esc(r.kind)+"</td><td>"+esc(r.detail)+"</td></tr>").join("")+"</table>"):"<p>No traces yet.</p>";
}
async function loadAudit(){
const a=await get("/api/admin/audit");
if(a.status!==200){$("auditLog").textContent="Audit log load nahi hua: "+(a.body.error||a.status);return;}
const rows=a.body.audit||[];
$("auditLog").innerHTML=rows.length?("<table><tr><th>When</th><th>Actor</th><th>Action</th><th>Target</th><th>Detail</th></tr>"+rows.map(r=>"<tr><td>"+esc(fmtDate(r.created_at))+"</td><td>"+esc(r.actor)+"</td><td><code>"+esc(r.action)+"</code></td><td>"+esc(r.target||"—")+"</td><td>"+esc(r.detail?JSON.stringify(r.detail):"—")+"</td></tr>").join("")+"</table>"):"<p>No admin actions yet.</p>";
}
$("patSourceFilter").onchange=()=>{loadTrainPatterns();};
$("catSaveBtn").onclick=async()=>{
const editId=$("catEditId").value.trim();
const name=$("catName").value.trim();const desc=$("catDesc").value.trim();const cat=$("catCategory").value.trim();const tier=$("catTier").value;
const raw=$("catManifest").value.trim();
if(!name||!desc||!cat||!raw)return show("Name, description, category aur manifest — sab likho.",false);
let manifest;try{manifest=JSON.parse(raw);}catch(e){manifest=raw;}
if(!(await askConfirm("Save catalog skill?",editId?("Save changes to "+editId+"?"):("Add catalog skill cat-"+name+"?"))))return;
const r=editId
?await post("/api/admin/skills/catalog/"+encodeURIComponent(editId),{name,description:desc,category:cat,tier,manifest})
:await post("/api/admin/skills/catalog",{name,description:desc,category:cat,tier,manifest});
if(r.status===200){show(editId?("Skill updated — version "+(r.body.version||"?")+(r.body.version_bumped?" (auto-bumped — installed users will see Update available).":".")):"Skill added.",true);resetCatForm();loadCatalog();}
else show("Error: "+(r.body.error||r.status)+(r.body.detail?" — "+r.body.detail:""),false);
};
$("catCancelBtn").onclick=()=>{resetCatForm();};
$("relSaveBtn").onclick=async()=>{
const version=$("relVersion").value.trim();const versionName=$("relVersionName").value.trim();
const versionCode=Number($("relVersionCode").value);const sizeBytes=Number($("relSizeBytes").value);
const sizeLabel=$("relSizeLabel").value.trim();const sha=$("relSha").value.trim();const driveId=$("relDriveId").value.trim();
const changelog=$("relChangelog").value.split("\\n").map(s=>s.trim()).filter(Boolean);
if(!version||!versionName||!versionCode||!sizeBytes||!sizeLabel||!sha||!driveId||!changelog.length)return show("Version, version name, code, size, SHA-256, Drive file ID aur changelog — sab likho.",false);
if(!(await askConfirm("Add release?","Add release "+version+"? Ye current NAHI banega — add ke baad 'Set current' dabana hoga.")))return;
const r=await post("/api/admin/releases",{version,version_name:versionName,version_code:versionCode,size_bytes:sizeBytes,size_label:sizeLabel,sha256:sha,drive_file_id:driveId,changelog});
if(r.status===200){show("Release "+version+" added — ab 'Set current' dabao to publish hoga.",true);
$("relVersion").value="";$("relVersionName").value="";$("relVersionCode").value="";$("relSizeBytes").value="";$("relSizeLabel").value="";$("relSha").value="";$("relDriveId").value="";$("relChangelog").value="";loadReleases();}
else show("Error: "+(r.body.error||r.status)+(r.body.detail?" — "+r.body.detail:""),false);
};
$("backupNowBtn").onclick=async()=>{
const ov=await ensureOverview();
if(!ov||!ov.usage.tenant_id)return show("Tenant id load nahi hua — page reload karo.",false);
if(!(await askConfirm("Run backup now?","Owner tenant ka backup abhi chalana hai?")))return;
const r=await post("/api/billing/admin/backup",{tenant_id:ov.usage.tenant_id});
$("backupOut").textContent=r.status===200?(" Backup OK: "+r.body.backup_id+" ("+r.body.size_bytes+" B)."):(" Error: "+(r.body.error||r.status));
if(r.status===200)loadBackups();
};
$("trainBtn").onclick=async()=>{const lines=$("trainText").value.split("\\n").map(s=>s.trim()).filter(Boolean);
if(!lines.length)return show("Ek instruction likho.",false);
const ov=await ensureOverview();
if(!ov||!ov.usage.tenant_id)return show("Tenant id load nahi hua — page reload karo.",false);
const r=await post("/api/admin/train",{tenant_id:ov.usage.tenant_id,instructions:lines.map(t=>({text:t}))});
$("trainOut").textContent=r.status===200?(" Trained: "+r.body.patterns_added+" patterns, "+r.body.memories_added+" memories."):(" Error: "+(r.body.error||r.status));
if(r.status===200){loadTrainPatterns();loadTrainDocs();loadTrainRuns();}
};
$("patSaveBtn").onclick=async()=>{
const id=$("patEditId").value.trim();
if(!id)return show("Pehle list me Edit dabao.",false);
const template=$("patTemplate").value.trim();
if(!template)return show("Template likho.",false);
if(!(await askConfirm("Save pattern?","Save pattern "+id+"?")))return;
const r=await post("/api/admin/training/patterns/"+encodeURIComponent(id),{template,approved:$("patApproved").checked});
if(r.status===200){show("Pattern saved.",true);$("patEditId").value="";$("patTemplate").value="";$("patApproved").checked=false;$("patCancelBtn").style.display="none";loadTrainPatterns();}
else if(r.status===409)show("Ye pattern pehle se hai — duplicate template save nahi hoga.",false);
else show("Error: "+(r.body.error||r.status),false);
};
$("patCancelBtn").onclick=()=>{$("patEditId").value="";$("patTemplate").value="";$("patApproved").checked=false;$("patCancelBtn").style.display="none";};
$("jobRunBtn").onclick=async()=>{
const ov=await ensureOverview();
if(!ov||!ov.usage.tenant_id)return show("Tenant id load nahi hua — page reload karo.",false);
const ask=$("jobAsk").value.trim();const repo=$("jobRepo").value.trim();
if(!ask||!repo)return show("Ask aur repo dono likho.",false);
if(!(await askConfirm("Run Main job?","Run Main job on "+repo+"? Pehle 3 steps abhi chalenge.")))return;
const r=await post("/api/main/run",{tenant_id:ov.usage.tenant_id,ask,repo});
if(r.status===200){show("Job "+r.body.job_id+" — status: "+r.body.status+".",true);$("jobAsk").value="";$("jobRepo").value="";loadJobs();}
else show("Error: "+(r.body.error||r.status)+(r.body.detail?" — "+r.body.detail:""),false);
};
$("fcmTestBtn").onclick=async()=>{
if(!(await askConfirm("Send test push?","Owner ke phone par test push bhejna hai?")))return;
const r=await post("/api/admin/fcm/test",{});
if(r.status===200&&r.body.ok){show("Push bhej diya ("+r.body.message_id+") — phone par notification check karo.",true);}
else if(r.body.error==="not_configured")show("FCM configure nahi hai (service account secret) — deploy script se set karna hoga.",false);
else if(r.body.error==="no_token")show("Phone ne abhi tak FCM token register nahi kiya — Jarvis kholo aur dobara try karo.",false);
else if(r.body.error==="no_device")show("Owner tenant ka koi paired device nahi — phone pair karo pehle.",false);
else show("Error: "+(r.body.error||r.status),false);
};
async function loadDeploys(){
const d=await get("/api/admin/deploys?limit=50");
if(d.status!==200){$("deploys").textContent="Deploys load nahi hua: "+(d.body.error||d.status);return;}
const rows=d.body.deploys||[];
$("deploys").innerHTML=rows.length?("<table><tr><th>Hub version</th><th>Git SHA</th><th>Deployed</th><th>Bundle</th><th>Status</th></tr>"+rows.map(r=>"<tr><td>"+esc(r.hub_version)+"</td><td><code>"+esc(String(r.git_sha||"").slice(0,8))+"</code></td><td>"+esc(fmtDate(r.deployed_at))+"</td><td>"+esc(r.bundle_bytes?((r.bundle_bytes/1024).toFixed(0)+" KB"):"—")+"</td><td>"+esc(r.status)+"</td></tr>").join("")+"</table>"):"<p>No deploys recorded yet — the deploy script records each deploy from v44 on.</p>";
}
$("traceLoadBtn").onclick=()=>{loadTraces();};
// Hub v43: tabs — lazy per-tab loading. Only the active tab loads on
async function loadAccounts(){
const r=await get("/api/admin/users");
if(r.status!==200){$("accounts").textContent="Accounts load nahi hua: "+(r.body.error||r.status);return;}
const rows=r.body.users||[];
$("accounts").innerHTML=rows.length?("<table><tr><th>Email</th><th>Verified</th><th>Plan</th><th>Licence</th><th>Signup</th></tr>"+rows.map(u=>"<tr><td>"+esc(u.email)+"</td><td>"+(u.email_verified?"haan":"nahi")+"</td><td>"+esc(u.plan_tier||"—")+"</td><td><code>"+esc(u.licence_masked||"—")+"</code></td><td>"+esc(u.created_at||"")+"</td></tr>").join("")+"</table>"):"<p>No accounts yet.</p>";
}
async function loadSupport(){
const r=await get("/api/admin/support");
if(r.status!==200){$("supportList").textContent="Support load nahi hua: "+(r.body.error||r.status);return;}
const rows=r.body.tickets||[];
if(!rows.length){$("supportList").innerHTML="<p>Koi ticket nahi hai.</p>";return;}
$("supportList").innerHTML=rows.map(t=>"<div class='card' style='margin:10px 0'><p><strong>"+esc(t.category)+"</strong> · "+esc(t.status)+" · "+esc(t.email)+"</p><p>"+esc(t.message)+"</p>"+(t.admin_note?"<p class='muted'>Jawab: "+esc(t.admin_note)+"</p>":"")+"<input id='note-"+esc(t.id)+"' placeholder='Jawab likho' style='width:100%'><button data-sup='"+esc(t.id)+"' data-st='resolved'>Resolve + jawab</button> <button data-sup='"+esc(t.id)+"' data-st='open' class='secondary'>Dobara kholo</button></div>").join("");
document.querySelectorAll("[data-sup]").forEach(b=>{b.onclick=async()=>{const note=($("note-"+b.dataset.sup)||{}).value||"";const rr=await post("/api/admin/support/decide",{ticket_id:b.dataset.sup,status:b.dataset.st,admin_note:note});if(rr.status===200){show("Ticket update ho gaya.",true);loadSupport();}else show("Ticket update fail: "+(rr.body.error||rr.status),false);};});
}
// page load (Overview first); every other tab loads on first activation.
// The old page fired 16 fetches at once; now it fires 1-2.
const TABS=["overview","profile","training","skills","releases","billing","jobs","keys","system","users","support"];
const TAB_LOADERS={
overview:()=>{ensureOverview();},
profile:loadProfile,
training:()=>{loadTrainPatterns();loadTrainDocs();loadTrainRuns();},
skills:()=>{loadSkillsQueue();loadCatalog();},
releases:loadReleases,
billing:()=>{loadPayments();loadGates();loadBillingSettings();loadTelemetry();},
jobs:loadJobs,
keys:loadKeys,
system:()=>{loadDiagnostics();loadTraces();loadAudit();loadBackups();loadDeploys();},
users:()=>{ensureOverview();loadAccounts();},
support:loadSupport,
};
const loadedTabs=new Set();
function showTab(name){
for(const t of TABS){
const btn=document.querySelector('.tabbtn[data-tab="'+t+'"]');
const pane=$("tab-"+t);
if(btn)btn.classList.toggle("active",t===name);
if(pane)pane.classList.toggle("active",t===name);
}
if(!loadedTabs.has(name)){loadedTabs.add(name);const fn=TAB_LOADERS[name];if(fn){try{const r=fn();if(r&&r.catch)r.catch(()=>loadedTabs.delete(name));}catch(e){loadedTabs.delete(name);}}}
try{history.replaceState(null,"","#tab-"+name);}catch(e){}
}
document.querySelectorAll(".tabbtn").forEach(b=>{b.onclick=()=>{showTab(b.getAttribute("data-tab"));};});
// Slice 6 (hub v28): app deep link — every section has an id; open
// /admin#<section> or /admin?section=<section> to land on it. The app
// opens this URL in its Browser tab (DWebView); there is no custom app
// scheme yet, so no "back to app" link exists.
// Hub v43: the deep link first activates the tab that holds the section,
// then scrolls to it. A #tab-<name> hash selects the tab directly.
const SEC_TO_TAB={"sec-applink":"overview","sec-dashboard":"overview","sec-profile":"profile","sec-training":"training","sec-patterns":"training","sec-docs":"training","sec-runs":"training","sec-skills-queue":"skills","sec-catalog":"skills","sec-releases":"releases","sec-payments":"billing","sec-gates":"billing","sec-billing":"billing","sec-telemetry":"billing","sec-jobs":"jobs","sec-keys":"keys","sec-diagnostics":"system","sec-traces":"system","sec-audit":"system","sec-backups":"system","sec-deploys":"system","sec-licences":"users","sec-accounts":"users","sec-support":"support"};
function scrollToSection(){
const fromHash=(location.hash||"").replace(/^#/,"");
const fromQuery=new URLSearchParams(location.search).get("section")||"";
const id=fromHash||fromQuery;
if(!id)return;
if(id.startsWith("tab-")&&TABS.includes(id.slice(4))){showTab(id.slice(4));return;}
const tab=SEC_TO_TAB[id];
if(tab)showTab(tab);
const el=document.getElementById(id);
if(el)el.scrollIntoView();
}
scrollToSection();
window.addEventListener("hashchange",scrollToSection);
$("deepLinkUrl").textContent=location.origin+"/admin";
$("copyLinkBtn").onclick=async()=>{try{await navigator.clipboard.writeText(location.origin+"/admin");show("Link copied.",true);}catch(e){show("Copy nahi hua — link upar se copy karo.",false);}};
// Default tab: if no deep link selected one, load Overview.
if(!loadedTabs.size){showTab("overview");}
</script>`,
  );
}
