import { describe, expect, it } from "vitest";
import { adminDashboardPage } from "../src/admin";
import { licenceDashboardPage, licenceLoginPage } from "../src/licence-web";

// Regression: admin.ts:652 single-backslash \n inside template literal
// rendered as a real newline -> SyntaxError -> whole admin script dead,
// no tab opened, skeletons forever. Every page's inline JS must parse.
describe("inline scripts parse", () => {
  const pages: Array<[string, string]> = [
    ["admin", adminDashboardPage("flipify.com@gmail.com")],
    ["licence-login", licenceLoginPage()],
    ["licence-dashboard", licenceDashboardPage("flipify.com@gmail.com", null, true)],
  ];
  for (const [name, html] of pages) {
    it(name, () => {
      const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
      expect(scripts.length).toBeGreaterThan(0);
      for (const js of scripts) expect(() => new Function(js)).not.toThrow();
    });
  }
  it("admin has Dashboard tab + hamburger", () => {
    const html = adminDashboardPage("flipify.com@gmail.com");
    expect(html).toContain("Admin Dashboard");
    expect(html).toContain('id="hamBtn"');
    expect(html).toContain('data-tab="support"');
  });
  it("user dashboard has profile + logout", () => {
    const html = licenceDashboardPage("user@example.com", null, false);
    expect(html).toContain("Profile");
    expect(html).toContain("Log out");
    expect(html).toContain('id="hamBtn"');
  });
});
