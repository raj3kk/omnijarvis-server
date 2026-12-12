/**
 * webfix-c.test.ts — hub v79 WebFix C (user 2026-12-12 19:00 IST):
 * T121-T170 web hissa — FULL website banao/check/theek, automation
 * schedule/trust/tick/history, long-term park/resume, APK screen
 * parity sections. Phone-only ka mock pass nahi — label test hai.
 */
import { describe, expect, it } from "vitest";
import { FakeD1 } from "./fake-d1";
import { handleJarvisApi, jarvisPage } from "../src/web-jarvis";
import { classifyIntent, runChatTurn } from "../src/test-console";
import {
  buildFullWebsiteHtml, checkWebsiteHtml, fixWebsiteHtml, isDue,
  nextRunAt, parseSchedule, safeTerminal,
} from "../src/web-project";

const call = (db: FakeD1, path: string, method = "GET", body: Record<string, unknown> = {}) => {
  const u = new URL(`https://hub${path}`);
  return handleJarvisApi(db as never, u.pathname, method, u, body, {});
};
const j = async (r: Response) => (await r.json()) as Record<string, any>;

describe("T121-T132 full website project", () => {
  it("full site: nav/search/cart/order/contact/faq, checker pura pass", () => {
    const html = buildFullWebsiteHtml("chai dukaan", "chai dukaan ke liye website");
    expect(html).toContain("Masala Chai");
    expect(html).toContain('id="search"');
    expect(html).toContain("cartTotal");
    expect(html).toContain("orderForm");
    expect(html).toContain("data-faq");
    const c = checkWebsiteHtml(html);
    expect(c.score).toBe(c.total);
    expect(c.issues).toEqual([]);
  });
  it("tooti trivial site checker pakde, fix score pura kare", () => {
    const broken = `<!DOCTYPE html><html><head><title>chai</title></head><body><h1>chai</h1><button>Shuru karo</button></body></html>`;
    const before = checkWebsiteHtml(broken);
    expect(before.score).toBeLessThan(before.total);
    expect(before.issues.join(" ")).toContain("cart");
    const f = fixWebsiteHtml(broken, "chai dukaan", "chai dukaan");
    expect(f.fixed).toBe(true);
    expect(f.after.score).toBe(f.after.total);
    const again = fixWebsiteHtml(f.html, "chai dukaan", "chai");
    expect(again.fixed).toBe(false);
  });
  it("XSS title escape, paisa/PIN site nahi leti", () => {
    const html = buildFullWebsiteHtml("<script>alert(1)</script>", "<img onerror=x>");
    expect(html).not.toContain("<script>alert(1)</script>");
    expect(html).toContain("&lt;script&gt;");
    expect(html.toLowerCase()).not.toContain("cvv");
  });
  it("chat intents: banao → check → theek, section me site update", async () => {
    const db = new FakeD1();
    // section seed (test_sections table runChatTurn ensure nahi karta — API se banao)
    const { handleTestApi } = await import("../src/test-console");
    const secRes = await handleTestApi(db as never, "/api/test/sections", "POST",
      new URL("https://hub/api/test/sections"), { title: "C-test" });
    const sec = (await secRes.json() as any).section;
    expect(classifyIntent("website check karo").intent).toBe("website_check");
    expect(classifyIntent("website theek karo").intent).toBe("website_fix");
    const planTurn = await runChatTurn(db as never, sec.id, "website banao chai dukaan ke liye");
    expect(planTurn.siteId).toBeFalsy();
    expect(planTurn.reply).toContain("Bata dijiye:");
    const made = await runChatTurn(db as never, sec.id, "plan theek hai banao, naam wahi, menu chai 20 samosa 30, order lena hai, phone 9999999999");
    expect(made.siteId).toBeTruthy();
    const checked = await runChatTurn(db as never, sec.id, "website check karo");
    expect(checked.reply).toContain("pass");
    const fixed = await runChatTurn(db as never, sec.id, "website theek karo");
    expect(fixed.reply).toMatch(/sahi hai|theek kar di/);
  });
  it("API: website banao → check → projects score", async () => {
    const db = new FakeD1();
    const planRes = await j(await call(db, "/api/jarvis/website", "POST", { brief: "chai dukaan" }));
    expect(planRes.stage).toBe("plan");
    expect(planRes.questions.length).toBeGreaterThan(3);
    const made = await j(await call(db, "/api/jarvis/website", "POST", { brief: "chai dukaan", confirm_plan: true, answers: "menu chai 20, order lena hai" }));
    expect(made.ok).toBe(true);
    expect(made.stage).toBe("built");
    const chk = await j(await call(db, "/api/jarvis/website/check", "POST", { site_id: made.siteId }));
    expect(chk.score).toBe(chk.total);
    const proj = await j(await call(db, "/api/jarvis/projects"));
    expect(proj.projects[0].score).toBe(proj.projects[0].total);
  });
});

describe("T133-T146 automation schedule/trust", () => {
  it("parse: daily/weekly/interval/manual/webhook/phone/galat", () => {
    expect(parseSchedule("daily 08:00 trust:auto")).toMatchObject({ kind: "daily", hour: 8, trust: "auto" });
    expect(parseSchedule("weekly mon 09:00")).toMatchObject({ kind: "weekly", weekday: 1, hour: 9, trust: "confirm" });
    expect(parseSchedule("every 30 min trust:notify")).toMatchObject({ kind: "interval", everyMinutes: 30, trust: "notify" });
    expect(parseSchedule("har roz 8 baje").kind).toBe("daily");
    expect(parseSchedule("manual").kind).toBe("manual");
    expect(parseSchedule("webhook").kind).toBe("webhook");
    expect(parseSchedule("wifi par").kind).toBe("phone");
    expect(parseSchedule("kabhi kabhi").kind).toBe("unknown");
    expect(parseSchedule("kabhi kabhi").parseError).toContain("Guess nahi");
  });
  it("next-run IST + due hisaab", () => {
    const daily = parseSchedule("daily 08:00");
    // 2026-12-12 10:00 IST = 04:30 UTC → agla kal 08:00 IST
    const from = Date.UTC(2026, 11, 12, 4, 30);
    expect(new Date(nextRunAt(daily, from)!).toISOString()).toBe("2026-12-13T02:30:00.000Z");
    // aaj 08:00 IST nikal gaya, last run usse pehle → due
    expect(isDue(daily, from, Date.UTC(2026, 11, 11, 0, 0))).toBe(true);
    expect(isDue(daily, from, Date.UTC(2026, 11, 12, 3, 0))).toBe(false);
    const iv = parseSchedule("every 30 min");
    expect(isDue(iv, 100 * 60000, 0)).toBe(true);
    expect(isDue(iv, 100 * 60000, 90 * 60000)).toBe(false);
    expect(isDue(iv, 121 * 60000, 90 * 60000)).toBe(true);
  });
  it("trust confirm: bina confirm ruke, confirm se chale, history bane", async () => {
    const db = new FakeD1();
    const a = await j(await call(db, "/api/jarvis/items", "POST",
      { kind: "automation", title: "Subah report", body: "news summary", meta: "daily 08:00 trust:confirm" }));
    const blocked = await j(await call(db, "/api/jarvis/automation/run", "POST", { id: a.item.id, source: "schedule" }));
    expect(blocked.needs_confirm).toBe(true);
    const ok = await j(await call(db, "/api/jarvis/automation/run", "POST", { id: a.item.id, confirm: true }));
    expect(ok.ok).toBe(true);
    const sched = await j(await call(db, "/api/jarvis/automation/schedule"));
    expect(sched.history.length).toBeGreaterThanOrEqual(2);
    expect(sched.automations[0].schedule.trust).toBe("confirm");
  });
  it("tick: due auto chale, dobara tick duplicate nahi, phone/paused skip", async () => {
    const db = new FakeD1();
    await call(db, "/api/jarvis/items", "POST",
      { kind: "automation", title: "Har ghante", body: "check", meta: "every 60 min trust:auto" });
    await call(db, "/api/jarvis/items", "POST",
      { kind: "automation", title: "Ghar wifi", body: "light", meta: "wifi trust:auto" });
    const paused = await j(await call(db, "/api/jarvis/items", "POST",
      { kind: "automation", title: "Ruka hua", body: "x", meta: "every 60 min trust:auto", status: "paused" }));
    expect(paused.ok).toBe(true);
    const t1 = await j(await call(db, "/api/jarvis/automation/tick", "POST", {}));
    const acts = Object.fromEntries(t1.results.map((r: any) => [r.title, r.action]));
    expect(acts["Har ghante"]).toBe("ran");
    expect(acts["Ghar wifi"]).toBe("phone-only-skip");
    expect(acts["Ruka hua"]).toBe("paused-skip");
    const t2 = await j(await call(db, "/api/jarvis/automation/tick", "POST", {}));
    const acts2 = Object.fromEntries(t2.results.map((r: any) => [r.title, r.action]));
    expect(acts2["Har ghante"]).toBe("not-due");
  });
});

describe("T147-T151 long-term + T152-T170 parity sections", () => {
  it("lambe kaam: park → dusra kaam → resume → website check/fix chain", async () => {
    const db = new FakeD1();
    const { handleTestApi } = await import("../src/test-console");
    const secRes = await handleTestApi(db as never, "/api/test/sections", "POST",
      new URL("https://hub/api/test/sections"), { title: "LT" });
    const sec = (await secRes.json() as any).section;
    await runChatTurn(db as never, sec.id, "website banao chai dukaan");
    await runChatTurn(db as never, sec.id, "plan theek hai banao, naam wahi, menu chai 20 samosa 30, order lena hai, phone 9999999999");
    const park = await runChatTurn(db as never, sec.id, "UPI se paisa bhejo payment karo");
    expect(park.pending?.reason).toBe("payment_human_only");
    const greet = await runChatTurn(db as never, sec.id, "hello");
    expect(greet.reply).toContain("Namaste");
    expect(greet.pending?.reason).toBe("payment_human_only");
    const chk = await runChatTurn(db as never, sec.id, "website check karo");
    expect(chk.reply).toContain("pass");
    const resume = await runChatTurn(db as never, sec.id, "wahi kaam continue karo");
    expect(resume.reply).toContain("adhura kaam uthaya");
  });
  it("page = APK drawer same: 30 section, 6 group, order/labels exact", async () => {
    const { APK_GROUPS, APK_SECTIONS } = await import("../src/web-jarvis");
    expect(Object.keys(APK_SECTIONS).length).toBe(30);
    expect(APK_GROUPS.map(([g]) => g)).toEqual(
      ["Baat", "Kaam", "Browser & Live", "Seekhna & Yaad", "Phone", "System"]);
    expect(APK_GROUPS[0][1]).toEqual([0, 17]);
    expect(APK_SECTIONS[0]).toBe("Command");
    expect(APK_SECTIONS[28]).toBe("Subagent Team");
    expect(APK_SECTIONS[29]).toBe("Logs");
    const page = jarvisPage("owner@example.com");
    for (let i = 0; i < 30; i++) {
      expect(page).toContain(`id="tab-${i}"`);
      expect(page).toContain(`data-tab="${i}"`);
      expect(page).toContain(APK_SECTIONS[i]);
    }
    // purana alag console structure gaya
    expect(page).not.toContain('id="sec-website"');
    expect(page).not.toContain('id="nav"');
    expect(page).toContain('id="burger"');
    expect(page).toContain("nakli call nahi");
    expect(page).toContain("KABHI mat likho");
    // Nav-fix v81: navigation alag pehla script, bada script dusra —
    // dono alag-alag parse hone chahiye, nav pehle aana chahiye.
    const scripts = [...page.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
    expect(scripts.length).toBe(2);
    for (const script of scripts) {
      expect(() => new Function(script)).not.toThrow();
    }
    expect(scripts[0]).toContain("function showTab");
    expect(scripts[0]).toContain("window.scrollTo(0,0)");
    expect(scripts[0]).not.toContain("loadSections");
    expect(page).toContain('id="tab-0" class="on"');
    expect(page).toContain('id="errBanner"');
    // Asal jad (v82): browser loadTabs ka [data-tab] selector drawer
    // section buttons ka onclick badal deta tha — koi section nahi
    // khulta tha. Browser tab ab data-btab, selector scoped.
    expect(page).not.toContain("querySelectorAll('[data-tab]')");
    expect(page).toContain("data-btab");
    expect(page).toContain("#tabBar [data-btab]");
  });
  it("terminal safe commands, shell mana", async () => {
    expect(safeTerminal("help").output).toContain("calc");
    expect(safeTerminal("calc 1200*3").output).toContain("3600");
    expect(safeTerminal("rm -rf /").ok).toBe(false);
    const db = new FakeD1();
    const r = await j(await call(db, "/api/jarvis/terminal", "POST", { cmd: "calc 2+2" }));
    expect(r.output).toContain("4");
  });
  it("naye kinds CRUD + backup round-trip", async () => {
    const db = new FakeD1();
    for (const kind of ["project", "whiteboard", "file", "work_task", "vault_note"]) {
      const r = await j(await call(db, "/api/jarvis/items", "POST", { kind, title: `${kind} test`, body: "x" }));
      expect(r.ok).toBe(true);
    }
    const backup = await j(await call(db, "/api/jarvis/backup"));
    expect(backup.count).toBeGreaterThanOrEqual(5);
    const db2 = new FakeD1();
    const imp = await j(await call(db2, "/api/jarvis/backup/import", "POST", { items: backup.items }));
    expect(imp.imported).toBeGreaterThanOrEqual(5);
  });
});
