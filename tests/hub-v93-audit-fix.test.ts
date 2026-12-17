/**
 * Hub v93 — pura-audit backend fix batch (2026-12-16).
 * Security headers har response par, HEAD sahi, innerHTML escape,
 * captcha silent auto-solve BAND, catalogue FLOW_VIDEO/POST_SOCIAL.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { FakeD1 } from "./fake-d1";
import { handleRequest, type Env } from "../src/hub";
import { resetRateLimitFallback } from "../src/ratelimit";
import { licenceAdminPage, licenceDashboardPage } from "../src/licence-web";
import { supportPage } from "../src/site";
import { solveCaptcha } from "../src/captcha";
import { STARTER_SKILLS } from "../src/skills-catalog";

beforeEach(() => {
  resetRateLimitFallback();
  vi.unstubAllGlobals();
});

function fakeEnv(db: FakeD1): Env {
  return { DB: db as unknown as Env["DB"] } as Env;
}

describe("hub v93 security headers + HEAD", () => {
  it("GET / par security headers hain", async () => {
    const res = await handleRequest(new Request("https://hub.test/"), fakeEnv(new FakeD1()));
    expect(res.status).toBe(200);
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("x-frame-options")).toBe("DENY");
    expect(res.headers.get("strict-transport-security")).toContain("max-age=");
    expect(res.headers.get("referrer-policy")).toBe("same-origin");
    const csp = res.headers.get("content-security-policy") ?? "";
    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("object-src 'none'");
  });

  it("GET /health aur 404 par bhi headers hain", async () => {
    const env = fakeEnv(new FakeD1());
    const health = await handleRequest(new Request("https://hub.test/health"), env);
    expect(health.headers.get("x-content-type-options")).toBe("nosniff");
    expect(((await health.json()) as Record<string, unknown>).version).toBe("94");
    const nf = await handleRequest(new Request("https://hub.test/nope"), env);
    expect(nf.status).toBe(404);
    expect(nf.headers.get("x-frame-options")).toBe("DENY");
  });

  it("HEAD / -> 200, body khaali, headers GET jaise", async () => {
    const env = fakeEnv(new FakeD1());
    const head = await handleRequest(new Request("https://hub.test/", { method: "HEAD" }), env);
    expect(head.status).toBe(200);
    expect(await head.text()).toBe("");
    expect(head.headers.get("content-type")).toContain("text/html");
    expect(head.headers.get("x-content-type-options")).toBe("nosniff");
    const headHealth = await handleRequest(
      new Request("https://hub.test/health", { method: "HEAD" }),
      env,
    );
    expect(headHealth.status).toBe(200);
    expect(await headHealth.text()).toBe("");
  });
});

describe("hub v93 innerHTML escape", () => {
  it("licence-web admin list + keyBox + planBox escape karte hain", () => {
    const admin = licenceAdminPage();
    expect(admin).not.toContain('"+l.key+"');
    expect(admin).not.toContain('"+l.user_id+"');
    expect(admin).toContain("escHtml(l.key)");
    expect(admin).toContain("escHtml(l.user_id)");
    const dash = licenceDashboardPage("a@example.com", null, false);
    expect(dash).not.toContain('"+r.body.licence.key+"');
    expect(dash).toContain("escHtml(r.body.licence.key)");
    expect(dash).not.toContain('"+st.payment_detail+"');
  });

  it("site support ticket category/status/message/admin_note escape", () => {
    const html = supportPage();
    expect(html).not.toContain("'+t.category+'");
    expect(html).not.toContain("'+t.status+'");
    expect(html).toContain("escHtml(t.category)");
    expect(html).toContain("escHtml(t.status)");
    expect(html).toContain("escHtml(t.message)");
    expect(html).toContain("escHtml(t.admin_note)");
  });
});

describe("hub v93 captcha silent auto-solve BAND", () => {
  it("default (production) solveCaptcha human_assist deta hai, vision call nahi", async () => {
    const db = new FakeD1();
    let fetchCalls = 0;
    const res = await solveCaptcha(
      {
        db: db as never,
        fetchFn: (async () => {
          fetchCalls++;
          return new Response("{}", { status: 200 });
        }) as typeof fetch,
      },
      {
        tenant_id: "t1",
        device_id: "dev-1",
        task_id: "task-1",
        site: "example.com",
        challenge_type: "recaptcha_grid",
        image_b64: Buffer.from("fake-png").toString("base64"),
      },
    );
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.error).toBe("not_allowed");
      expect(res.fallback).toBe("human_assist");
      expect(res.attempts).toBe(0);
    }
    expect(fetchCalls).toBe(0);
  });

  it("hub route solver enable nahi karta (source jaanch)", () => {
    const hub = readFileSync("src/hub.ts", "utf8");
    expect(hub).not.toContain("autoSolveEnabled: true");
    const captcha = readFileSync("src/captcha.ts", "utf8");
    expect(captcha).toContain("autoSolveEnabled");
  });
});

describe("hub v93 catalogue FLOW_VIDEO / POST_SOCIAL", () => {
  it("cat-flow-video + cat-social-post catalogue me hain, kul 84, Free 45", () => {
    expect(STARTER_SKILLS).toHaveLength(84);
    expect(STARTER_SKILLS.filter((s) => s.tier === "free")).toHaveLength(45);
    const flow = STARTER_SKILLS.find((s) => s.id === "cat-flow-video");
    expect(flow).toBeTruthy();
    expect(flow?.tier).toBe("pro");
    expect(JSON.stringify(flow?.manifest)).toContain("FLOW_VIDEO");
    const social = STARTER_SKILLS.find((s) => s.id === "cat-social-post");
    expect(social).toBeTruthy();
    expect(social?.tier).toBe("pro");
    expect(JSON.stringify(social?.manifest)).toContain("POST_SOCIAL");
    // POST_SOCIAL bahar publish karta hai — approval gate lazmi.
    expect((social?.manifest as unknown as Record<string, unknown>).gate).toBe("approval");
  });

  it("migration 0067 dono skill seed karta hai", () => {
    const sql = readFileSync("d1/migrations/0067_flow_social_skills.sql", "utf8");
    expect(sql).toContain("cat-flow-video");
    expect(sql).toContain("cat-social-post");
    expect(sql).toContain("'0067_flow_social_skills.sql'");
    expect(sql).not.toContain("DROP");
  });
});
