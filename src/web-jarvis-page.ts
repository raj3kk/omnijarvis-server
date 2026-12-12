/**
 * Web Jarvis page — APK ka hi structure web me (user PIVOT
 * 2026-12-12 19:02 IST: purana alag console hatao, APK hamburger
 * drawer jaisa same). Source: jarvis-2000 AppNavigation.kt
 * APP_SECTIONS (index 0-29) + APP_SECTION_GROUPS exact order/labels,
 * profile header → Licence, pinned version footer. Har section ka
 * kaam APK screen jaisa; phone-only saaf 📱 label, mock nahi.
 * Note: APK groups me 28 Subagent Team chhoota hai — web me Kaam
 * group me 27 ke baad rakha hai (sara section dikhe).
 */
export const APK_GROUPS: Array<[string, number[]]> = [
  ["Baat", [0, 17]],
  ["Kaam", [13, 15, 4, 18, 19, 21, 22, 23, 24, 25, 26, 27, 28]],
  ["Browser & Live", [5, 14]],
  ["Seekhna & Yaad", [3, 9, 10, 20]],
  ["Phone", [12, 16, 11]],
  ["System", [1, 2, 6, 7, 8, 29]],
];
export const APK_SECTIONS: Record<number, string> = {
  0: "Command", 1: "Permissions", 2: "AI Brain", 3: "Memory & Logs",
  4: "Projects", 5: "Browser", 6: "Licence", 7: "Whiteboard",
  8: "Terminal", 9: "Trained", 10: "Skills", 11: "Files",
  12: "Calls", 13: "Work", 14: "Live", 15: "Automation",
  16: "Phone Control", 17: "Jarvis Home", 18: "Cafe",
  19: "Goals & Watch", 20: "Meri Yaad", 21: "Triage & Trust",
  22: "Share & Surface", 23: "Voice & Research", 24: "Lite & People",
  25: "Creator & MCP", 26: "Spaces & Connectors",
  27: "Gmail, Drive & Activity", 28: "Subagent Team", 29: "Logs",
};

export function jarvisPage(email: string): string {
  const drawer = APK_GROUPS.map(([g, idxs]) =>
    `<div class="dgroup">${g}</div>` + idxs.map((i) =>
      `<button class="ditem" data-tab="${i}">${APK_SECTIONS[i]}${[12, 14, 16].includes(i) ? " 📱" : ""}</button>`).join(""),
  ).join("");
  const crud = (kind: string, title: string, extra = "") =>
    `<div class="card"><h3>${title}</h3><input id="t-${kind}" placeholder="Title">` +
    `<textarea id="b-${kind}" placeholder="Details"></textarea>${extra}` +
    `<button class="act" data-add="${kind}">Add karo</button></div><div data-kind="${kind}"></div>`;
  return `<!DOCTYPE html><html lang="hi"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Jarvis</title><style>
*{box-sizing:border-box}body{margin:0;font-family:system-ui,sans-serif;background:#fdf6ec;color:#2b1608}
#topbar{position:sticky;top:0;background:#7a2e0e;color:#fff;display:flex;gap:12px;align-items:center;padding:12px 16px;z-index:20}
#burger{background:none;border:0;color:#fff;font-size:24px;cursor:pointer}
#topTitle{font-size:19px;font-weight:700;max-width:45vw;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#curTitle{font-size:17px;line-height:1.35;margin:10px 0 6px;max-height:46px;overflow:hidden;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;word-break:break-word}
#sections{display:flex;gap:6px;overflow-x:auto;padding:4px 0}
#sections button{flex:0 0 auto;max-width:180px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
h3{font-size:17px;line-height:1.35;word-break:break-word}.note{color:#8a6a55;font-size:13px}
#drawer{position:fixed;left:0;top:0;bottom:0;width:300px;max-width:85vw;background:#fff8f0;z-index:40;
 transform:translateX(-105%);transition:transform .25s;display:flex;flex-direction:column;box-shadow:4px 0 24px #0004}
#drawer.open{transform:none}
#dhead{background:#fde8d7;padding:18px;cursor:pointer}
#dhead .avatar{font-size:44px}#dhead b{font-size:20px;display:block}
#dlist{flex:1;overflow-y:auto;padding:6px}
.dgroup{font-size:11px;font-weight:700;color:#a4133c;padding:14px 14px 4px;text-transform:uppercase}
.ditem{display:block;width:100%;text-align:left;background:none;border:0;padding:11px 14px;border-radius:24px;cursor:pointer;font-size:15px;min-height:48px}
#errBanner{position:fixed;top:60px;left:8px;right:8px;z-index:60;display:none;background:#a4133c;color:#fff;padding:10px 14px;border-radius:10px;font-size:14px}
.ditem.on{background:#f6c9d4;font-weight:700}
#dfoot{padding:14px;color:#8a6a55;font-size:12px;border-top:1px solid #e8c9a8}
#scrim{position:fixed;inset:0;background:#0008;z-index:30;display:none}#scrim.on{display:block}
main{padding:16px;max-width:1000px;margin:auto}
section{display:none}section.on{display:block}
.card{background:#fff;border:1px solid #e8c9a8;border-radius:14px;padding:14px;margin:12px 0}
input,textarea,select{width:100%;padding:10px;border:1px solid #d8b48f;border-radius:8px;margin:4px 0;background:#fff}
button.act{background:#a4133c;color:#fff;border:0;border-radius:9px;padding:10px 16px;cursor:pointer;margin:4px 4px 4px 0}
button.ghost{background:#fff;color:#7a2e0e;border:1px solid #d8b48f;border-radius:9px;padding:9px 13px;cursor:pointer;margin:4px}
.msg{padding:9px 12px;border-radius:14px;margin:6px 0;max-width:85%;white-space:pre-wrap}
.msg.user{background:#f6c9d4;margin-left:auto}.msg.jarvis{background:#fff;border:1px solid #e8c9a8}
.item{border:1px solid #e8c9a8;border-radius:10px;padding:10px;margin:8px 0;white-space:pre-wrap;background:#fff}
.tag{font-size:11px;background:#fde8d7;border-radius:10px;padding:2px 8px}
pre{white-space:pre-wrap;background:#fff8f0;padding:10px;border-radius:8px;max-height:340px;overflow:auto}
.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(140px,1fr));gap:10px}
.stat{background:#fde8d7;border-radius:12px;padding:12px;text-align:center}.stat b{font-size:24px;display:block}
iframe.preview{width:100%;height:400px;border:1px solid #d8b48f;border-radius:12px;background:#fff}
a{color:#a4133c}body.lite .litehide{display:none}
#hud{position:fixed;right:18px;bottom:18px;width:56px;height:56px;border-radius:50%;background:#a4133c;color:#fff;
 display:flex;align-items:center;justify-content:center;cursor:pointer;z-index:50;font-weight:700;box-shadow:0 4px 18px #0006}
#hud.open{width:300px;height:auto;border-radius:16px;padding:14px;display:block;cursor:default;background:#fff;color:#2b1608}
</style></head><body>
<header id="topbar"><button id="burger" aria-label="Menu kholo">☰</button>
<span id="topTitle">Command</span><span style="flex:1"></span>
<label style="font-size:13px"><input type="checkbox" id="speakToggle" checked style="width:auto"> Bolna</label>
<button class="ghost" id="stopSpeak">Awaaz roko</button></header>
<div id="scrim"></div><div id="errBanner" role="alert"></div>
<noscript><p style="padding:16px">Jarvis web ke liye JavaScript chahiye — browser settings me JavaScript ON karo, phir page refresh karo.</p></noscript>
<nav id="drawer" aria-label="Jarvis sections">
<div id="dhead" title="Licence kholo"><span class="avatar">👤</span><b>Jarvis</b>
<span class="note">${email.replace(/</g, "&lt;")}</span><br>
<span class="note" id="licenceState">Licence — kholne ke liye tap karo</span></div>
<div id="dlist">${drawer}</div>
<div id="dfoot">Jarvis Web (APK 2.0.2 structure) · Hub v86</div></nav>
<main>
<section id="tab-0" class="on"><div class="card">
<input id="newTitle" placeholder="Naye chat section ka naam (auto-create nahi hota)">
<button class="act" id="newSec">Section banao</button><div id="sections"></div>
<h3 id="curTitle">Section chuno</h3><div id="chat"></div>
<textarea id="text" rows="2" placeholder="Jarvis ko bolo… website banao chai dukaan / website check karo / aaj ki badi news / Flow99 login karo"></textarea>
<button class="act" id="send">Bhejo</button>
<button class="ghost" id="micBtn">🎙 Mic se bolo</button>
<span class="note" id="micNote">Mic manual hai, auto-start kabhi nahi. Browser TTS Swara nahi hai 📱.</span><span class="note" id="voiceNote" role="status"></span>
<p class="note" id="plan"></p></div>
<div class="card" id="cmdPreviewCard" style="display:none"><h3>Website preview</h3>
<iframe id="cmdPreview" class="preview" title="website preview"></iframe><p class="note" id="cmdSiteLink"></p></div>
<div class="card litehide"><h3>Backend Live View</h3><pre id="liveOut">—</pre></div></section>

<section id="tab-17"><div class="grid" id="stats"></div>
<div class="card"><h3>AI / Awaaz — sach</h3><div id="aiBanner"></div><pre id="statusOut"></pre></div>
<div class="card"><h3>Phone-only 📱 (web me mock nahi)</h3><p class="note" id="phoneOnly"></p></div>
<div class="card"><h3>First-run / Update</h3>
<input id="obName" placeholder="Aapka naam"><input id="obGoal" placeholder="Pehla goal">
<button class="act" id="obBtn">Save karo</button> <span class="note" id="obNote"></span>
<button class="ghost" id="updateBtn">APK update check</button><pre id="updateOut"></pre>
<p><a href="/download">APK Download</a> · <a href="/pricing">Pricing</a> · <a href="/support">Support</a></p></div></section>

<section id="tab-13"><div class="card"><h3>Kaam / Task Center</h3>
<button class="act" id="tickBtn">Automation tick (due wale chalao)</button>
<button class="ghost" id="schedBtn">Schedule + run history</button><pre id="workOut"></pre></div>
${crud("work_task", "Work task")}<h3>Automation run history</h3><div data-kind="automation_run"></div></section>

<section id="tab-15"><p class="note">Set once, runs daily. Schedule: daily 08:00 trust:auto · weekly mon 09:00 trust:confirm · every 30 min trust:notify · manual · webhook. Place/WiFi/battery/notification trigger phone par 📱.</p>
${crud("automation", "Automation", `<input id="m-automation" placeholder="Schedule + trust — jaise daily 08:00 trust:auto">`)}</section>

<section id="tab-4"><div class="card"><h3>Website project — banao, check, theek</h3>
<input id="siteBrief" placeholder="Kis ke liye website? jaise chai dukaan"><textarea id="siteAnswers" placeholder="Plan ke sawalon ke jawab yahan likho (naam, menu+daam, order lena hai ya nahi, phone/WhatsApp, khaas baat)"></textarea>
<button class="act" id="siteBtn">1. Plan banao (pehle samjho)</button>
<button class="ghost" id="siteCheckBtn">Jarvis se check karwao</button>
<button class="ghost" id="siteFixBtn">Jarvis se theek karwao</button>
<pre id="siteReport"></pre><p class="note" id="siteLink"></p>
<iframe id="preview" class="preview" title="website preview"></iframe></div>
<div class="card"><button class="act" id="projBtn">Saare projects + score</button><pre id="projOut"></pre></div>
${crud("project", "Project note")}</section>

<section id="tab-18"><div class="card"><select id="cafeSvc"></select>
<textarea id="cafeDetails" placeholder="Details (naam, state) — OTP/password kabhi mat likho"></textarea>
<button class="act" id="cafeBtn">Case banao + checklist</button><pre id="cafeOut"></pre></div>
<div data-kind="cafe_case"></div></section>

<section id="tab-19">${crud("goal", "Goals")}${crud("tracking", "Tracking / Watch")}${crud("feed", "Daily Brief / Feed")}</section>

<section id="tab-21"><div class="card"><h3>Triage</h3>
<p class="note">Asal notification phone par 📱 — text paste karke classify karo. OTP value store nahi hoti. Trust modes Automation me hain (auto/confirm/notify).</p>
<textarea id="triageText" placeholder="Notification/WhatsApp text paste karo"></textarea>
<button class="act" id="triageBtn">Triage karo</button><pre id="triageOut"></pre></div>
<div data-kind="triage"></div>${crud("idea", "Ideas")}</section>

<section id="tab-22"><div class="card"><h3>Share / Backup (import-export)</h3>
<p class="note">Website preview link owner-only hai; public publish hosting+owner confirm gate par.</p>
<button class="act" id="backupBtn">Web data export (JSON)</button>
<textarea id="backupText" rows="6" placeholder="Export yahan / import JSON paste karo"></textarea>
<button class="ghost" id="importBtn">Import karo</button><p class="note" id="backupNote"></p></div>
${crud("library", "Library")}</section>

<section id="tab-23"><div class="card"><h3>Deep Research (sources+citations)</h3>
<input id="resTopic" placeholder="Topic"><textarea id="resUrls" rows="2" placeholder="Source URL (optional)"></textarea>
<button class="act" id="resBtn">Report banao</button><pre id="resOut"></pre>
<p class="note">Voice: bolna browser TTS (Swara 📱 nahi), sunna browser mic manual. Command me mic hai.</p></div>
<div data-kind="research"></div></section>

<section id="tab-24"><div class="card"><button class="act" id="liteToggle">Lite mode on/off</button>
<p class="note">Lite = halka UI, kam panel. People neeche — sirf pakki baatein.</p></div>
${crud("people", "People")}</section>

<section id="tab-25"><div class="card"><h3>Creator caption</h3>
<input id="creatorTopic" placeholder="Video/post topic">
<select id="creatorPlatform"><option value="instagram">Instagram Reel</option><option value="youtube">YouTube Shorts</option></select>
<button class="act" id="creatorBtn">Caption banao</button><pre id="creatorOut"></pre></div>
<div data-kind="creator"></div>
<div class="card"><h3>MCP tools (hub, JSON-RPC)</h3><pre id="mcpOut"></pre>
<select id="mcpTool"></select><textarea id="mcpArgs" rows="2" placeholder='{"expr":"1200*3"}'></textarea>
<button class="act" id="mcpCall">Tool call karo</button><pre id="mcpResult"></pre></div></section>

<section id="tab-26"><p class="note">Spaces/connectors — Gmail/Drive asal OAuth phone se 📱, status sach, fake data nahi.</p>
${crud("space", "Space")}</section>

<section id="tab-27"><div class="card"><p class="note">Gmail/Drive asal data OAuth se juda hai — phone APK par connect hota hai 📱. Web me fake mail/file nahi dikhega. Activity: Logs + Work history me asal record hai.</p>
<button class="act" onclick="showTab(29)">Logs kholo</button></div></section>

<section id="tab-28"><div class="card">
<p class="note">Planner · Browser · Research · Builder · Keeper · Supervisor · Checker. Discuss Logs me, chat me sirf final.</p>
<input id="teamTask" placeholder="Team ko kaam do…"><button class="act" id="teamBtn">Team chalao</button>
<pre id="teamOut"></pre><h3>Backend Live View (agents + logs)</h3><pre id="teamLive">—</pre></div></section>

<section id="tab-5"><div class="card"><div id="tabBar"></div>
<input id="addr" placeholder="URL — example.com">
<button class="act" id="goBtn">Kholo</button><button class="ghost" id="newTabBtn">+ Naya tab</button>
<button class="ghost" id="extBtn">Naye browser tab me (login/session wahi)</button>
<p class="note" id="browserNote">Tabs/history save rehte hain. Password/OTP/captcha human — auto-solve kabhi nahi.</p>
<iframe id="frame" class="preview" style="display:none"></iframe><div id="pageView"></div></div>
<div class="card"><h3>Scraping (robots respect)</h3>
<input id="scrapeUrl" placeholder="https://example.com"><button class="act" id="scrapeBtn">Data nikalo</button>
<pre id="scrapeOut"></pre></div>
<div class="card"><h3>History</h3><div id="histList"></div></div></section>

<section id="tab-14"><div class="card"><p>Live stream phone camera/mic se jata hai 📱 — web me fake live nahi. Stream key kabhi chat me mat bhejo.</p></div></section>

<section id="tab-3"><div class="card"><h3>Memory search (recall)</h3>
<input id="memQ" placeholder="Kya yaad karna hai?"><button class="act" id="memBtn">Dhoondho</button>
<pre id="memOut"></pre><p class="note">Web recall token-rank hai; asal semantic Qdrant hub/phone memory me hai.</p></div>
<div class="card"><h3>Logs</h3><button class="act" onclick="showTab(29)">Logs section kholo</button></div></section>

<section id="tab-9">${crud("trained", "Trained pattern/doc (personal details nahi)")}</section>

<section id="tab-10"><div class="card"><h3>Skills catalogue (zero-install)</h3>
<input id="skillQ" placeholder="Skill dhoondho…"><button class="act" id="skillBtn">Dhoondho</button>
<input id="skillInput" placeholder="Skill input (topic/text/URL/hisaab)">
<p class="note" id="skillCount"></p><pre id="skillOut"></pre><div id="skillList"></div></div>
<div class="card"><h3>Common services (APK me skills ke andar)</h3>
<select id="commonType"></select><textarea id="commonDetails" placeholder="Details: kahan se kahan, tareekh…"></textarea>
<button class="act" id="commonBtn">Taiyaari karo (payment-gate tak)</button><pre id="commonOut"></pre></div>
<div data-kind="common_case"></div></section>

<section id="tab-20"><p class="note">Kya yaad hai aur kyun — edit/delete yahi se.</p>
${crud("memory", "Meri Yaad (kya + kyun)")}</section>

<section id="tab-12"><div class="card"><p>Call karna/uthana phone par asal hai 📱 — web me nakli call nahi. Jarvis generic announce karta hai: "Bhai, call aa rahi hai."</p></div></section>

<section id="tab-16"><div class="card"><p>Accessibility, Shizuku, battery/keep-alive, HUD overlay — phone par asal 📱.</p>
<pre>Self-check (phone par): Accessibility ON? · Shizuku paired? · Battery unrestricted? · Auto-start ON? · Mic permission? · Overlay permission?</pre></div></section>

<section id="tab-11"><p class="note">Asal phone files 📱. Yahan file note/link rakho — secret file mat dalo.</p>
${crud("file", "File note/link")}</section>

<section id="tab-1"><div class="card">
<button class="act" id="permBtn">Browser permission sach dekho</button><pre id="permOut"></pre>
<p class="note">Phone permissions (Accessibility/mic/overlay/notification) 📱 phone settings me asal. Web me nakli Allow-all-time button nahi.</p></div></section>

<section id="tab-2"><div class="card"><h3>AI chain</h3><pre id="brainOut"></pre>
<p class="note">Gemini gemini-3.5-flash-lite → gemini-3.1-flash-lite → Groq openai/gpt-oss-120b backup. Account: <span id="keyAccount">${email.replace(/</g, "&lt;")}</span> (owner tenant). Key value kabhi dikhti nahi, chat me key mat bhejo.</p>
<p class="note" id="keyStatus"></p>
<label>Gemini API key (secure entry)<input id="geminiKeyIn" type="password" autocomplete="off"></label>
<button class="act" id="geminiKeyBtn">Gemini key set karo</button>
<button class="ghost" id="geminiKeyRemove">Remove</button>
<label>Groq API key (secure entry)<input id="groqKeyIn" type="password" autocomplete="off"></label>
<button class="act" id="groqKeyBtn">Groq key set karo</button>
<button class="ghost" id="groqKeyRemove">Remove</button>
<p class="note" id="keyNote"></p></div>
<div class="card"><h3>Credential Vault note</h3>
<p class="note">Sirf site/naam note — password/OTP/key KABHI mat likho. Asal vault+auto-login phone par 📱.</p></div>
${crud("vault_note", "Vault note (secret nahi)")}</section>

<section id="tab-6"><div class="card">
<p><a href="/licence/dashboard">Licence dashboard</a> · <a href="/admin">Admin (owner)</a> · <a href="/pricing">Pricing</a> · <a href="/support">Support</a></p>
<p class="note">Signup/licence OTP email par jata hai — code Jarvis nahi mangta, value store nahi hoti. Refund 7 din policy.</p></div></section>

<section id="tab-7"><div class="card">
<canvas id="wbCanvas" width="800" height="320" style="width:100%;background:#fff;border:1px solid #d8b48f;border-radius:10px;touch-action:none"></canvas>
<button class="ghost" id="wbClear">Saaf karo</button>
<input id="wbTitle" placeholder="Note title"><button class="act" id="wbSave">Save karo</button>
<p class="note" id="wbNote"></p></div><div data-kind="whiteboard"></div></section>

<section id="tab-8"><div class="card">
<p class="note">Safe web terminal: help, calc, date, echo, whoami, sections. Asal phone shell (Shizuku) 📱 — mock nahi.</p>
<input id="termCmd" placeholder="help"><button class="act" id="termBtn">Chalao</button><pre id="termOut"></pre></div></section>

<section id="tab-29"><div class="card">
<input id="logQ" placeholder="Search/filter…"><button class="act" id="logBtn">Logs dekho</button>
<button class="ghost" id="logExp">Export .txt</button><button class="ghost" id="logPdf">Export PDF</button>
<pre id="logs"></pre></div></section>
</main>
<div id="hud" title="HUD">J</div>
<script>
/* Navigation FIRST, alag chhota script (user report 2026-12-12
   19:44 IST: koi section nahi khulta). Bade script me kahin bhi
   gadbad ho, drawer/section navigation phir bhi chale. Section
   badalte hi scroll top — warna viewport khali jagah par reh
   jata hai aur lagta hai section khula hi nahi. */
var LABELS=${JSON.stringify(APK_SECTIONS)};
function showTab(i){if(!LABELS[i])i=0;document.querySelectorAll('main section').forEach(function(s){s.classList.toggle('on',s.id==='tab-'+i)});
 document.querySelectorAll('.ditem').forEach(function(b){b.classList.toggle('on',Number(b.dataset.tab)===i)});
 document.getElementById('topTitle').textContent=LABELS[i]||'Jarvis';closeDrawer();
 window.scrollTo(0,0);
 try{history.replaceState(null,'','#tab-'+i)}catch(e){}
 try{if((i===17||i===2)&&typeof loadStatus==='function')loadStatus();
  if(i===10&&typeof loadSkills==='function')loadSkills('');
  if(i===25&&typeof loadMcp==='function')loadMcp()}catch(e){}}
function openDrawer(){document.getElementById('drawer').classList.add('open');document.getElementById('scrim').classList.add('on')}
function closeDrawer(){document.getElementById('drawer').classList.remove('open');document.getElementById('scrim').classList.remove('on')}
window.addEventListener('error',function(e){var b=document.getElementById('errBanner');
 if(b){b.style.display='block';b.textContent='Kuch gadbad hui: '+(e.message||'script error')+' — page refresh karke dekho.'}});
document.getElementById('burger').onclick=openDrawer;
document.getElementById('scrim').onclick=closeDrawer;
document.getElementById('dhead').onclick=function(){showTab(6)};
document.getElementById('dlist').addEventListener('click',function(e){
 var b=e.target&&e.target.closest?e.target.closest('.ditem'):null;
 if(b)showTab(Number(b.dataset.tab))});
(function(){var m=String(location.hash||'').match(/tab-(\\d+)/);if(m)showTab(Number(m[1]))})();
</script>
<script>
var $=function(id){return document.getElementById(id)};
function esc(s){return String(s==null?'':s).replace(/&/g,'&amp;').replace(/</g,'&lt;')}
async function api(p,m,b,extSignal){var ctrl=(window.AbortController?new AbortController():null);
 var timer=ctrl?setTimeout(function(){ctrl.abort()},45000):null;
 var onExt=function(){if(ctrl)ctrl.abort()};
 if(extSignal&&ctrl){if(extSignal.aborted)ctrl.abort();else extSignal.addEventListener('abort',onExt,{once:true})}
 try{var r=await fetch(p,{method:m||'GET',headers:{'Content-Type':'application/json'},
  body:b?JSON.stringify(b):undefined,signal:ctrl?ctrl.signal:undefined});
  var d=await r.json().catch(function(){return null});
  return d||{ok:false,error:'Server se sahi jawab nahi aaya (HTTP '+r.status+') — dobara bhejo.'}}
 catch(e){return{ok:false,aborted:!!(extSignal&&extSignal.aborted),error:(extSignal&&extSignal.aborted)
  ?'Purana kaam park — naya kaam upar hai.'
  :(e&&e.name==='AbortError')
  ?'Jawab me bahut der ho gayi (45s timeout) — kaam atka nahi hai, dobara bhejo.'
  :'Network fail — connection check karke dobara bhejo.'}}
 finally{if(timer)clearTimeout(timer);if(extSignal)extSignal.removeEventListener('abort',onExt)}}
var speakSeq=0;
/* Point 7 shown==spoken: pura jawab bola jata hai, chup truncation
   nahi. Lambe jawab vaakya chunks me queue hote hain; ek chunk fail
   ho to bounded ek retry, phir visible note — jawab chat me rehta hai. */
function speak(t){var text=String(t||'').trim();if(!text)return;
 if(!$('speakToggle').checked)return;
 if(!window.speechSynthesis){$('voiceNote').textContent=' Bolna is browser me nahi hai — jawab chat me hai.';return}
 var seq=++speakSeq;
 var chunks=text.match(/[^.!?।\\n]+[.!?।]?/g)||[text];
 chunks=chunks.map(function(c){return c.trim()}).filter(Boolean);
 try{speechSynthesis.cancel();
  var voice=speechSynthesis.getVoices().filter(function(x){return x.lang&&x.lang.indexOf('hi')===0})[0];
  chunks.forEach(function(chunk,idx){
   var retried=false;
   var say=function(){if(seq!==speakSeq)return;
    var u=new SpeechSynthesisUtterance(chunk);u.lang='hi-IN';if(voice)u.voice=voice;
    u.onstart=function(){if(seq===speakSeq)$('voiceNote').textContent=''};
    u.onerror=function(e){if(seq!==speakSeq)return;
     var err=(e&&e.error)||'unknown';
     if(err==='interrupted'||err==='canceled')return;
     if(!retried){retried=true;say();return}
     $('voiceNote').textContent=' Bolna fail ('+err+') — jawab chat me upar hai, padh lo.'};
    speechSynthesis.speak(u)};
   say()})}
 catch(e){$('voiceNote').textContent=' Bolna fail — jawab chat me upar hai, padh lo.'}}
if(window.speechSynthesis&&speechSynthesis.onvoiceschanged!==undefined)
 speechSynthesis.onvoiceschanged=function(){speechSynthesis.getVoices()};
$('stopSpeak').onclick=function(){speakSeq++;if(window.speechSynthesis)speechSynthesis.cancel()};
/* Mic rule (point 4): sirf button dabane par shuru, kabhi auto-start
   ya restore nahi. Ek hi instance, dobara dabane par band, page
   background/hide hote hi band — bina bole sunna kabhi nahi. */
var micRec=null;
function stopMic(note){if(micRec){try{micRec.stop()}catch(e){}micRec=null}
 $('micBtn').textContent='🎙 Mic se bolo';
 if(note)$('micNote').textContent=note}
$('micBtn').onclick=function(){if(micRec){stopMic('Mic band. Manual hai, auto-start kabhi nahi.');return}
 var SR=window.SpeechRecognition||window.webkitSpeechRecognition;
 if(!SR){$('micNote').textContent='Is browser me SpeechRecognition nahi — Chrome/Edge me chalega.';return}
 var rec=new SR();rec.lang='hi-IN';rec.interimResults=false;
 rec.onresult=function(e){$('text').value=e.results[0][0].transcript};
 rec.onerror=function(e){micRec=null;$('micBtn').textContent='🎙 Mic se bolo';
  $('micNote').textContent=(e.error==='not-allowed'||e.error==='service-not-allowed')
   ?'Mic permission band hai — browser site settings me mic Allow karo, phir button dabao.'
   :'Mic error: '+e.error+' — button dabakar dobara koshish karo.'};
 rec.onend=function(){if(micRec===rec){micRec=null;$('micBtn').textContent='🎙 Mic se bolo';
  if($('micNote').textContent.indexOf('Sun raha')===0)$('micNote').textContent='Mic band. Manual hai, auto-start kabhi nahi.'}};
 try{rec.start();micRec=rec;$('micBtn').textContent='⏹ Mic roko';
  $('micNote').textContent='Sun raha hoon… bolo (dobara dabane par band)'}
 catch(e){micRec=null;$('micNote').textContent='Mic shuru nahi hua — dobara button dabao.'}};
document.addEventListener('visibilitychange',function(){if(document.hidden)stopMic()});
window.addEventListener('pagehide',function(){stopMic()});
async function loadKind(kind){var d=await api('/api/jarvis/items?kind='+kind);
 document.querySelectorAll('[data-kind="'+kind+'"]').forEach(function(box){
  box.innerHTML=(d.items||[]).map(function(it){return '<div class="item"><b>'+esc(it.title)+'</b> <span class="tag">'+esc(it.status)+'</span>'
   +(it.meta?' <span class="tag">'+esc(it.meta)+'</span>':'')+'<div>'+esc(it.body)+'</div>'
   +(kind==='automation'?'<button class="ghost" data-run="'+it.id+'">Run now</button>':'')
   +'<button class="ghost" data-done="'+it.id+'" data-kind2="'+kind+'">Done</button>'
   +'<button class="ghost" data-del="'+it.id+'" data-kind2="'+kind+'">Delete</button></div>'}).join('')||'<p class="note">Khali hai.</p>'});
 bindItems()}
function bindItems(){
 document.querySelectorAll('[data-del]').forEach(function(b){b.onclick=async function(){
  await api('/api/jarvis/items/delete','POST',{id:b.dataset.del});loadKind(b.dataset.kind2)}});
 document.querySelectorAll('[data-done]').forEach(function(b){b.onclick=async function(){
  var d=await api('/api/jarvis/items?kind='+b.dataset.kind2);
  var it=(d.items||[]).filter(function(x){return x.id===b.dataset.done})[0];
  if(it)await api('/api/jarvis/items/update','POST',{id:it.id,title:it.title,body:it.body,status:'done'});
  loadKind(b.dataset.kind2)}});
 document.querySelectorAll('[data-run]').forEach(function(b){b.onclick=async function(){
  var d=await api('/api/jarvis/automation/run','POST',{id:b.dataset.run});
  if(d.needs_confirm&&confirm('Trust mode confirm hai — chalau?')){
   var d2=await api('/api/jarvis/automation/run','POST',{id:b.dataset.run,confirm:true});
   alert(d2.ok?'Confirm ke baad run ho gaya':'Run fail')}
  else alert(d.ok?'Automation run record ho gaya':'Run ruka: '+(d.error||'fail'));
  loadKind('automation');loadKind('automation_run')}})}
document.querySelectorAll('[data-add]').forEach(function(b){b.onclick=async function(){var k=b.dataset.add;
 var meta=k==='automation'?$('m-automation').value:'';
 var d=await api('/api/jarvis/items','POST',{kind:k,title:$('t-'+k).value,body:$('b-'+k).value,meta:meta});
 if(d.ok){$('t-'+k).value='';$('b-'+k).value='';loadKind(k)}else alert(d.error)}});
async function loadStatus(){var d=await api('/api/jarvis/status');var m=d.model||{};
 $('aiBanner').innerHTML='<b>AI chain:</b> '+esc(m.chain_label||'—')+'<br><b>Pehle:</b> '+esc(m.active_first||'—');
 $('brainOut').textContent=JSON.stringify(m,null,2);
 $('statusOut').textContent=JSON.stringify({voice:d.voice},null,2);
 $('phoneOnly').textContent=(d.phone_only||[]).join(' · ');
 var c=d.counts||{};$('stats').innerHTML=Object.keys(c).map(function(k){
  return '<div class="stat"><b>'+c[k]+'</b>'+k+'</div>'}).join('')
  +'<div class="stat"><b>'+d.skills+'</b>skills</div>'}
var cur=null,lastSiteId=null;
async function loadSections(){var d=await api('/api/test/sections');
 var saved=null;try{saved=localStorage.getItem('jarvis-cur-sec')}catch(e){}
 if(saved&&!cur&&(d.sections||[]).some(function(x){return x.id===saved}))openSec(saved);
 $('sections').innerHTML=(d.sections||[]).map(function(s){
  return '<button class="ghost" data-sec="'+s.id+'">'+esc(s.title)+'</button>'}).join('')||'<p class="note">Koi section nahi — pehle banao.</p>';
 document.querySelectorAll('[data-sec]').forEach(function(b){b.onclick=function(){openSec(b.dataset.sec)}})}
async function openSec(id){cur=id;try{localStorage.setItem('jarvis-cur-sec',id)}catch(e){}var d=await api('/api/test/sections/'+id);
 $('curTitle').textContent=String(d.section.title||'').slice(0,120);$('curTitle').title=d.section.title||'';
 $('chat').innerHTML=(d.messages||[]).map(function(m){return '<div class="msg '+m.role+'">'+esc(m.text)+'</div>'}).join('');pollLive()}
$('newSec').onclick=async function(){var d=await api('/api/test/sections','POST',{title:$('newTitle').value});
 $('newTitle').value='';await loadSections();if(d.section)openSec(d.section.id)};
function showPreview(d){if(!d||!d.siteId)return false;lastSiteId=d.siteId;
 [['preview','siteLink'],['cmdPreview','cmdSiteLink']].forEach(function(pair){
  var f=$(pair[0]);if(d.siteHtml){f.removeAttribute('src');f.srcdoc=d.siteHtml}
  else{f.removeAttribute('srcdoc');f.src='/api/test/site/'+d.siteId}
  $(pair[1]).innerHTML='Preview: <a href="/api/test/site/'+d.siteId+'" target="_blank" rel="noopener">naye tab me (owner-only)</a>'});
 $('cmdPreviewCard').style.display='block';return true}
/* Point 8: naya kaam purane atke se upar. Send kabhi block nahi —
   wahi text dobara ho to duplicate reaction, alag text ho to purana
   abort+park chup, naya turant chat me dikhe aur jawab de. */
var sendSeq=0,sendCtrl=null,sendText='';
$('send').onclick=async function(){
 if(!cur){alert('Pehle section chuno ya banao');return}
 var text=$('text').value.trim();if(!text){$('plan').textContent='Pehle kuch likho, phir bhejo.';return}
 if(sendCtrl&&sendText===text.toLowerCase()){$('plan').textContent='Wahi kaam chal raha hai — duplicate nahi chalega.';return}
 var sec=cur;var seq=++sendSeq;
 if(sendCtrl)sendCtrl.abort();
 sendCtrl=window.AbortController?new AbortController():null;sendText=text.toLowerCase();
 var signal=sendCtrl?sendCtrl.signal:undefined;
 $('send').textContent='Bhejo (naya kaam upar rahega)';
 $('text').value='';
 $('chat').innerHTML+='<div class="msg user">'+esc(text)+'</div>';
 $('plan').textContent='Kaam mil gaya — jawab yahi aayega.';
 pollLive();
 try{
  var d=await api('/api/test/chat','POST',{section_id:sec,text:text},signal);
  if(seq!==sendSeq||d.aborted||d.superseded)return;
  var reply=d.spoken||d.reply||d.error||'';var tag=d.source?('Source: '+d.source.label):'Workflow engine — LLM nahi';
  if(d.intent==='unknown'){var a=await api('/api/jarvis/ask','POST',{text:text},signal);
   if(seq!==sendSeq||a.aborted)return;
   if(a.ok){reply=a.spoken||a.reply;tag='Source: '+((a.source&&a.source.label)||('AI: '+a.model))}
   else{reply=(reply?reply+' ':'')+(a.reason||a.error||'AI jawab nahi bana');tag='Source: koi nahi — AI jawab nahi bana'}
   await api('/api/test/chat/finalize','POST',{section_id:sec,reply:reply})}
  if(seq!==sendSeq)return;
  if(cur!==sec){$('plan').textContent='Jawab aa gaya tha, lekin section badal gaya — purane section me kholo.';return}
  var alt=d.alternative?'<div><a href="'+esc(d.alternative.url)+'" target="_blank" rel="noopener">'+esc(d.alternative.label)+'</a></div>':'';
  $('chat').innerHTML+='<div class="msg jarvis">'+esc(reply)+alt+'<div class="note">'+esc(tag)+'</div></div>';
  /* Plan/process chat me nahi — Backend Live View/logs me hai. */
  $('plan').textContent='';
  speak(reply);pollLive();showPreview(d);
 }finally{if(seq===sendSeq){sendCtrl=null;sendText='';$('send').textContent='Bhejo'}}};
function renderLive(d){if(!d||!d.ok)return;
 var lines=[];
 if(d.current)lines.push('Current: '+d.current.task+' ['+d.current.state+'] '+d.current.detail);
 (d.agents||[]).forEach(function(a){lines.push(a.agent+': '+a.status+' — '+a.detail)});
 if(d.pending)lines.push('Park: '+d.pending.label+' ('+d.pending.reason+')');
 (d.parked||[]).forEach(function(p){lines.push('Park queue: '+p.label+' ('+p.reason+')')});
 lines.push('--- backend logs ---');
 (d.logs||[]).slice(-40).forEach(function(l){lines.push('['+l.actor+'] '+l.event+': '+l.detail)});
 var txt=lines.join('\\n');
 $('liveOut').textContent=txt;
 var teamLive=$('teamLive');if(teamLive)teamLive.textContent=txt}
async function pollLive(){if(!cur)return;var d=await api('/api/test/live?section_id='+cur);renderLive(d)}
setInterval(function(){if(!document.hidden&&($('tab-0').classList.contains('on')||$('tab-28').classList.contains('on')))pollLive()},2000);
$('teamBtn').onclick=async function(){if(!cur){alert('Pehle Command me section chuno');showTab(0);return}
 var task=$('teamTask').value.trim();if(!task){$('teamOut').textContent='Pehle team ko kaam likho.';return}
 $('teamOut').textContent='Team kaam baant kar parallel chal rahi hai — live view neeche hai.';
 pollLive();
 var d=await api('/api/test/team','POST',{section_id:cur,task:task});
 /* Shown==spoken: teamOut me wahi summary jo bola jayega; subtask/
    checker/parallel saboot live view+logs me. */
 $('teamOut').textContent=d.summary||d.error||'Team jawab nahi bana';
 speak(d.summary||'');pollLive()};
var sitePlanReady=false;
$('siteBtn').onclick=async function(){var brief=$('siteBrief').value.trim();
 if(!brief){$('siteLink').textContent='Pehle likho kis ke liye website hai.';return}
 if(!sitePlanReady){var d=await api('/api/jarvis/website','POST',{brief:brief,section_id:cur||undefined});
  if(d.ok&&d.stage==='plan'){sitePlanReady=true;$('siteBtn').textContent='2. Jawab ke hisaab se website banao';
   $('siteReport').textContent='Plan:\\n'+d.plan.map(function(x,i){return (i+1)+'. '+x}).join('\\n')+'\\n\\nBata dijiye:\\n'+d.questions.map(function(q,i){return (i+1)+'. '+q}).join('\\n');
   $('siteLink').textContent=d.reply;speak(d.reply)}
  else $('siteLink').textContent='Plan nahi bana: '+(d.error||'');return}
 var d2=await api('/api/jarvis/website','POST',{brief:brief,answers:$('siteAnswers').value,confirm_plan:true,section_id:cur||undefined});
 if(d2.ok){showPreview(d2);$('siteLink').textContent=d2.reply||'';speak(d2.reply||'');sitePlanReady=false;$('siteBtn').textContent='1. Plan banao (pehle samjho)'}
 else $('siteLink').textContent='Nahi bana: '+(d2.error||'')};
$('siteCheckBtn').onclick=async function(){var d=await api('/api/jarvis/website/check','POST',{site_id:lastSiteId||undefined});
 $('siteReport').textContent=d.ok?('Jarvis check: '+d.score+'/'+d.total+' pass\\n'+d.checks.map(function(c){return (c.ok?'✓ ':'✗ ')+c.name+' — '+c.detail}).join('\\n')):d.error;
 if(d.siteId)lastSiteId=d.siteId};
$('siteFixBtn').onclick=async function(){var d=await api('/api/jarvis/website/fix','POST',{site_id:lastSiteId||undefined});
 if(d.ok){$('siteReport').textContent=d.note;showPreview({siteId:d.siteId,siteHtml:d.siteHtml});speak(d.note)}
 else $('siteReport').textContent=d.error};
$('projBtn').onclick=async function(){var d=await api('/api/jarvis/projects');
 $('projOut').textContent=(d.projects||[]).map(function(x){return x.title+' · '+x.score+'/'+x.total+' · '+x.preview_url}).join('\\n')||'Koi project nahi.'};
$('tickBtn').onclick=async function(){var d=await api('/api/jarvis/automation/tick','POST',{});
 $('workOut').textContent=JSON.stringify(d,null,2);loadKind('automation_run')};
$('schedBtn').onclick=async function(){var d=await api('/api/jarvis/automation/schedule');
 $('workOut').textContent=(d.automations||[]).map(function(a){return a.title+' · '+a.schedule.kind+' trust='+a.schedule.trust+' next='+(a.next_run_at||'—')+' due='+a.due}).join('\\n')
  +'\\n--- history ---\\n'+(d.history||[]).slice(0,20).map(function(r){return r.title+' ['+r.status+']'}).join('\\n')+'\\n'+(d.note||'')};
$('scrapeBtn').onclick=async function(){var d=await api('/api/test/scrape','POST',{url:$('scrapeUrl').value,section_id:cur||'console'});
 $('scrapeOut').textContent=JSON.stringify(d.scrape,null,2)};
async function loadCatalogues(){var c=await api('/api/jarvis/cafe');
 $('cafeSvc').innerHTML=(c.services||[]).map(function(s){return '<option value="'+s.id+'">'+esc(s.name)+'</option>'}).join('');
 var t=await api('/api/jarvis/common');
 $('commonType').innerHTML=(t.types||[]).map(function(s){return '<option value="'+s.id+'">'+esc(s.name)+'</option>'}).join('')}
$('cafeBtn').onclick=async function(){var d=await api('/api/jarvis/cafe/case','POST',{service:$('cafeSvc').value,details:$('cafeDetails').value});
 $('cafeOut').textContent=d.ok?(d.checklist||[]).join('\\n'):d.error;loadKind('cafe_case')};
$('commonBtn').onclick=async function(){var d=await api('/api/jarvis/common/case','POST',{type:$('commonType').value,details:$('commonDetails').value});
 $('commonOut').textContent=d.ok?(d.steps||[]).join('\\n'):d.error;loadKind('common_case')};
$('triageBtn').onclick=async function(){var d=await api('/api/jarvis/triage','POST',{text:$('triageText').value});
 $('triageOut').textContent=d.ok?JSON.stringify(d.triage,null,2):d.error;loadKind('triage')};
$('creatorBtn').onclick=async function(){var d=await api('/api/jarvis/creator','POST',{topic:$('creatorTopic').value,platform:$('creatorPlatform').value});
 $('creatorOut').textContent=d.ok?(d.caption+'\\n'+d.hashtags.join(' ')):d.error;loadKind('creator')};
async function loadSkills(q){var d=await api('/api/jarvis/skills?q='+encodeURIComponent(q));
 $('skillCount').textContent='Catalogue: '+d.total+' · dikh rahe: '+d.count;
 $('skillList').innerHTML=(d.skills||[]).slice(0,100).map(function(s){
  return '<div class="item"><b>'+esc(s.name)+'</b> <span class="tag">'+esc(s.tier)+'</span><div>'+esc(s.description)+'</div><button class="ghost" data-skillrun="'+esc(s.id)+'">Run karo</button></div>'}).join('')}
$('skillBtn').onclick=function(){loadSkills($('skillQ').value)};
document.addEventListener('click',async function(e){var b=e.target.closest?e.target.closest('[data-skillrun]'):null;if(!b)return;
 var d=await api('/api/jarvis/skills/run','POST',{skill_id:b.dataset.skillrun,input:$('skillInput').value});
 $('skillOut').textContent=d.ok?('Executor: '+d.executor+'\\n'+d.output):('Nahi chala: '+(d.reason||d.error))});
$('logBtn').onclick=async function(){var d=await api('/api/test/logs?from=0&to='+Date.now()+(cur?'&section_id='+cur:''));
 var q=$('logQ').value.toLowerCase();
 $('logs').textContent=(d.logs||[]).map(function(l){return new Date(l.created_at).toLocaleTimeString()+' ['+l.actor+'] '+l.event+': '+l.detail})
  .filter(function(x){return !q||x.toLowerCase().indexOf(q)>=0}).join('\\n')||'(khali)'};
$('logExp').onclick=function(){window.location='/api/test/logs?format=text&from=0&to='+Date.now()};
$('logPdf').onclick=function(){window.location='/api/jarvis/logs.pdf'+(cur?'?section_id='+cur:'')};
$('backupBtn').onclick=async function(){var d=await api('/api/jarvis/backup');
 $('backupText').value=JSON.stringify(d,null,2);$('backupNote').textContent=d.count+' items export.'};
$('importBtn').onclick=async function(){try{var d=JSON.parse($('backupText').value);
 var r=await api('/api/jarvis/backup/import','POST',{items:d.items||[]});
 $('backupNote').textContent=r.imported+' items import.'}catch(e){$('backupNote').textContent='JSON sahi nahi.'}};
$('updateBtn').onclick=async function(){var d=await api('/api/app/update?version_code=165');
 $('updateOut').textContent=JSON.stringify(d,null,2)};
$('obBtn').onclick=function(){localStorage.setItem('jarvis-ob',JSON.stringify({name:$('obName').value,goal:$('obGoal').value}));
 $('obNote').textContent='Save ho gaya.'};
$('liteToggle').onclick=function(){document.body.classList.toggle('lite')};
$('memBtn').onclick=async function(){var d=await api('/api/jarvis/memory/search','POST',{query:$('memQ').value});
 $('memOut').textContent=(d.hits||[]).map(function(h){return '• '+h.title+': '+h.body}).join('\\n')||'Kuch nahi mila.'};
$('termBtn').onclick=async function(){var d=await api('/api/jarvis/terminal','POST',{cmd:$('termCmd').value});
 $('termOut').textContent=d.output};
$('permBtn').onclick=function(){$('permOut').textContent=[
 'Mic API: '+(navigator.mediaDevices?'hai':'nahi'),
 'Notifications: '+(window.Notification?Notification.permission:'API nahi'),
 'SpeechRecognition: '+((window.SpeechRecognition||window.webkitSpeechRecognition)?'hai (manual)':'nahi'),
 'TTS: '+(window.speechSynthesis?'hai (browser, Swara nahi)':'nahi')].join('\\n')};
$('resBtn').onclick=async function(){$('resOut').textContent='Sources padh raha hoon…';
 var urls=$('resUrls').value.split('\\n').map(function(x){return x.trim()}).filter(Boolean);
 var d=await api('/api/jarvis/research','POST',{topic:$('resTopic').value,urls:urls});
 $('resOut').textContent=d.ok?d.report:d.error;loadKind('research')};
function loadMcp(){$('mcpOut').textContent='Hub tools asal chalte hain (JSON-RPC). Phone MCP 📱.';loadMcpTools()}
async function loadMcpTools(){var d=await api('/api/jarvis/mcp','POST',{jsonrpc:'2.0',id:1,method:'tools/list'});
 var tools=(d.result&&d.result.tools)||[];
 $('mcpTool').innerHTML=tools.map(function(t){return '<option value="'+t.name+'">'+t.name+'</option>'}).join('')}
$('mcpCall').onclick=async function(){var args={};try{args=JSON.parse($('mcpArgs').value||'{}')}catch(e){$('mcpResult').textContent='JSON sahi nahi.';return}
 var d=await api('/api/jarvis/mcp','POST',{jsonrpc:'2.0',id:2,method:'tools/call',params:{name:$('mcpTool').value,arguments:args}});
 $('mcpResult').textContent=JSON.stringify(d,null,2)};
async function loadKeyStatus(){try{var d=await api('/api/admin/keys');
 $('keyStatus').textContent='Gemini BYOK: '+(d.has_gemini_key?'SET (encrypted)':'set nahi')+' · Groq BYOK: '+(d.has_groq_key?'SET (encrypted)':'set nahi');
 }catch(e){$('keyStatus').textContent='Key status load nahi hua.'}}
async function setKey(kind,inputId){var v=$(inputId).value.trim();if(!v){$('keyNote').textContent='Pehle key daalo.';return}
 var body={};body[kind+'_key']=v;var d=await api('/api/admin/keys/'+kind,'POST',body);$(inputId).value='';
 $('keyNote').textContent=d.ok?'Key set ho gayi (encrypted).':'Key set nahi hui: '+(d.error||'');loadKeyStatus()}
async function removeKey(kind){var d=await api('/api/admin/keys/'+kind+'/remove','POST',{});
 $('keyNote').textContent=d.ok?'Key remove ho gayi.':'Remove nahi hua.';loadKeyStatus()}
$('geminiKeyBtn').onclick=function(){setKey('gemini','geminiKeyIn')};
$('groqKeyBtn').onclick=function(){setKey('groq','groqKeyIn')};
$('geminiKeyRemove').onclick=function(){removeKey('gemini')};
$('groqKeyRemove').onclick=function(){removeKey('groq')};
var curTab=null,curUrl='',curFingerprint='',opening=false;
async function loadTabs(){var d=await api('/api/jarvis/browser/tabs');
 $('tabBar').innerHTML=(d.tabs||[]).map(function(t){
  return '<button class="ghost" data-btab="'+t.id+'" data-url="'+esc(t.meta)+'">'+esc(String(t.title).slice(0,28))+'</button><button class="ghost" data-closetab="'+t.id+'">×</button>'}).join('')||'<span class="note">Koi tab nahi.</span>';
 $('histList').innerHTML=(d.history||[]).slice(0,20).map(function(h){
  return '<div class="item"><b>'+esc(h.title)+'</b><div><a href="#" data-hist="'+esc(h.body)+'">'+esc(h.body)+'</a></div></div>'}).join('')||'<p class="note">History khali.</p>';
 document.querySelectorAll('#tabBar [data-btab]').forEach(function(b){b.onclick=function(){curTab=b.dataset.btab;$('addr').value=b.dataset.url;openUrl(b.dataset.url)}});
 document.querySelectorAll('#tabBar [data-closetab]').forEach(function(b){b.onclick=async function(){
  await api('/api/jarvis/items/delete','POST',{id:b.dataset.closetab});loadTabs()}});
 if(!curTab&&(d.tabs||[]).length){var t0=d.tabs[0];curTab=t0.id;curUrl=t0.meta||'';
  if(curUrl&&!$('addr').value)$('addr').value=curUrl}
 document.querySelectorAll('#histList [data-hist]').forEach(function(a){a.onclick=function(e){e.preventDefault();openUrl(a.dataset.hist)}})}
function renderPage(d){var pg=d.page||{};curUrl=pg.url||curUrl;curFingerprint=pg.fingerprint||curFingerprint;if(pg.url)$('addr').value=pg.url;
 if(pg.frameable){$('frame').style.display='block';$('frame').src=pg.url}else{$('frame').style.display='none'}
 var links=(pg.links||[]).map(function(l){return '<div><a href="#" data-link="'+esc(l.href)+'">'+esc(l.text)+'</a></div>'}).join('');
 var forms=(pg.forms||[]).map(function(f,fi){
  return '<div class="item"><b>Form ('+esc(f.method.toUpperCase())+')</b> '+esc(f.action)
   +f.fields.map(function(x){return '<label class="note">'+esc(x.label)+(x.blocked?' — 🔒 '+esc(x.blockReason):'')
     +'<input data-form="'+fi+'" data-field="'+esc(x.name)+'" '+(x.blocked?'disabled':'')+'></label>'}).join('')
   +'<button class="act" data-submitform="'+fi+'">Submit</button>'
   +(f.method==='post'?'<label class="note"><input type="checkbox" data-confirm="'+fi+'" style="width:auto"> POST confirm</label>':'')+'</div>'}).join('');
 $('pageView').innerHTML='<h3>'+esc(pg.title||pg.url)+'</h3>'+(pg.gate?'<p class="note">⚠ '+esc(pg.gate)+'</p>':'')
  +'<pre>'+esc(pg.text||'')+'</pre><h4>Links</h4>'+(links||'<p class="note">Link nahi.</p>')+forms;
 document.querySelectorAll('[data-link]').forEach(function(a){a.onclick=function(e){e.preventDefault();openUrl(a.dataset.link)}});
 document.querySelectorAll('[data-submitform]').forEach(function(b){b.onclick=async function(){
  var fi=b.dataset.submitform,f=(pg.forms||[])[fi];var fields={};
  document.querySelectorAll('[data-form="'+fi+'"]').forEach(function(inp){if(!inp.disabled)fields[inp.dataset.field]=inp.value});
  var conf=document.querySelector('[data-confirm="'+fi+'"]');
  if(opening)return;opening=true;
  try{var r=await api('/api/jarvis/browser/form','POST',{action:f.action,method:f.method,fields:fields,
    confirm:conf?conf.checked:false,prev_fingerprint:curFingerprint||undefined});
   if(!r.ok||!r.page||!r.page.ok){
    $('browserNote').textContent='Form nahi gaya: '+((r.page&&r.page.error)||r.error||'fail')
     +' — purana screen waisa hi hai, dobara submit loop nahi chalega.';return}
   $('browserNote').textContent=r.verify_note||'Form ke baad page khul gaya.';
   renderPage(r);loadTabs()}
  finally{opening=false}}})}
var openSeq=0,openCtrl=null;
async function openUrl(u){if(!String(u||'').trim())return;
 /* Naya URL purane atke open se upar — purana abort, late screen nahi. */
 var seq=++openSeq;if(openCtrl)openCtrl.abort();
 openCtrl=window.AbortController?new AbortController():null;
 opening=true;
 try{var d=await api('/api/jarvis/browser/open','POST',
   {url:u,tab_id:curTab||undefined,prev_fingerprint:curFingerprint||undefined},
   openCtrl?openCtrl.signal:undefined);
  if(seq!==openSeq||d.aborted)return;
  var alt=d.alternative?' <a href="'+esc(d.alternative.url)+'" target="_blank" rel="noopener">'+esc(d.alternative.label)+'</a>':'';
  if(!d.ok||!d.page||!d.page.ok){
   $('browserNote').innerHTML=esc('Nahi khula: '+((d.page&&d.page.error)||d.error||'fail')
    +' — purana screen waisa hi hai, dobara tap loop nahi chalega. Alternative route:')+alt;return}
  if(d.tab_id)curTab=d.tab_id;
  $('browserNote').innerHTML=esc((d.verify_note?d.verify_note+' ':'')+(d.session_note||''))+alt;
  renderPage(d);loadTabs()}
 finally{if(seq===openSeq){opening=false;openCtrl=null}}}
$('goBtn').onclick=function(){openUrl($('addr').value)};
$('newTabBtn').onclick=function(){curTab=null;curUrl='';curFingerprint='';$('addr').value='';$('pageView').innerHTML=''};
$('extBtn').onclick=function(){var u=$('addr').value||curUrl;if(u)window.open(/^https?:/.test(u)?u:'https://'+u,'_blank')};
(function(){var c=$('wbCanvas');if(!c)return;var ctx=c.getContext('2d');var draw=false;
 ctx.lineWidth=3;ctx.strokeStyle='#a4133c';
 function pos(e){var r=c.getBoundingClientRect();return [(e.clientX-r.left)*c.width/r.width,(e.clientY-r.top)*c.height/r.height]}
 c.onpointerdown=function(e){draw=true;var p=pos(e);ctx.beginPath();ctx.moveTo(p[0],p[1])};
 c.onpointermove=function(e){if(!draw)return;var p=pos(e);ctx.lineTo(p[0],p[1]);ctx.stroke()};
 c.onpointerup=function(){draw=false};
 $('wbClear').onclick=function(){ctx.clearRect(0,0,c.width,c.height)};
 $('wbSave').onclick=async function(){var d=await api('/api/jarvis/items','POST',{kind:'whiteboard',
  title:$('wbTitle').value||'Whiteboard note',body:'Whiteboard drawing note.'});
  $('wbNote').textContent=d.ok?'Save ho gaya.':'Save fail.';loadKind('whiteboard')}})();
var hud=$('hud');
hud.onclick=function(){if(hud.classList.contains('open'))return;hud.classList.add('open');
 hud.innerHTML='<b>Jarvis HUD (web panel)</b><p class="note">Asal overlay phone par 📱. Nakli permission button nahi.</p>'
 +'<input type="range" min="40" max="100" value="100" id="hudOp"><button class="act" id="hudClose">Band karo</button>';
 $('hudOp').oninput=function(){hud.style.opacity=$('hudOp').value/100};
 $('hudClose').onclick=function(e){e.stopPropagation();hud.classList.remove('open');hud.textContent='J';hud.style.opacity=1}};
loadSections();loadCatalogues();loadStatus();loadKeyStatus();loadTabs();
['goal','tracking','feed','idea','library','memory','people','automation','trained','space','project','file','work_task','vault_note','cafe_case','common_case','triage','creator','research','whiteboard','automation_run'].forEach(loadKind);
if(!location.hash)showTab(0);
</script></body></html>`;
}
