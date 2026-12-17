/**
 * site.test.ts — OmniJarvis public website (hub-served HTML).
 *
 * The site is server-rendered HTML, so these tests assert the pages
 * contain the locked content (pricing numbers, UPI-only flow, APK
 * version/size, DPDP wipe, grievance placeholder) and that the
 * licence/admin pages kept their element IDs + API paths after the
 * redesign (the shell changed, the flows did not).
 */
import { describe, expect, it } from "vitest";
import {
  docsPage,
  downloadPage,
  landingPage,
  pricingPage,
  privacyPage,
  refundPage,
  termsPage,
} from "../src/site";
import { adminDashboardPage } from "../src/admin";
import type { ReleaseItem } from "../src/releases";
import { licenceLandingPage, licenceLoginPage } from "../src/licence-web";

describe("public site pages (site.ts)", () => {
  it("landing: hero + features + pricing preview + FAQ + footer", () => {
    const html = landingPage();
    expect(html).toContain("Your phone, your AI assistant");
    expect(html).toContain("Talker talks");
    expect(html).toContain("Executor works");
    expect(html).toContain("₹999");
    expect(html).toContain("/download");
    expect(html).toContain("/licence");
    expect(html).toContain("Privacy Policy");
    expect(html).toContain("Trained Jarvis");
  });

  it("pricing: locked tiers + annual 11x + UPI-only", () => {
    const html = pricingPage();
    expect(html).toContain("₹0");
    expect(html).toContain("₹999");
    expect(html).toContain("₹2,999");
    expect(html).toContain("₹10,989");
    expect(html).toContain("₹32,989");
    expect(html).toContain("2,500 AI replies");
    expect(html).toContain("7,500 AI replies");
    expect(html).toContain("100 AI replies");
    expect(html).toContain("UPI");
    expect(html).toContain("No card");
  });

  it("download: APK version + size + install-over rule", () => {
    const html = downloadPage();
    expect(html).toContain("2.0.4");
    expect(html).toContain("93.76 MiB");
    expect(html).toContain("1btaYn_SqH5hS39nhLVa7B2tudpZu9Ueh");
    expect(html).toContain("samajh kar khud pura karega");
    expect(html).toContain("7a52641ac9fbc3150c628f63ffcc809258f7f6f5bc75be66132e2c94b91812a3");
    expect(html).toContain("Never uninstall");
    expect(html).toContain("drive.google.com");
  });

  it("landing: skills library + chat sections on the home page", () => {
    const html = landingPage();
    expect(html).toContain("Skills library");
    expect(html).toContain("84 skills");
    expect(html).toContain("Chat sections");
    expect(html).toContain("5 live tabs");
    expect(html).toContain("full skill library (84 skills, automatic)");
  });

  it("docs: skills + chat sections + browser tabs/cookies + troubleshooting", () => {
    const html = docsPage();
    expect(html).toContain("Skills");
    expect(html).toContain("84 skills");
    expect(html).toContain("Chat sections");
    expect(html).toContain("5 live tabs");
    expect(html).toContain("Cookies button");
    expect(html).toContain("Skills don’t show");
    expect(html).toContain("replies to its own voice");
    expect(html).toContain("about 17.1 MB");
  });

  it("pricing: buy buttons + full skill library on the Pro card", () => {
    const html = pricingPage();
    expect(html).toContain("Buy Pro");
    expect(html).toContain("Buy Business");
    expect(html).toContain("full skill library (84 skills, automatic)");
    // Hub v94 (D166): saaf Free/Pro farak-table + bina-code daava nahi.
    expect(html).toContain("Free me kya, Pro me kya — saaf farak");
    expect(html).toContain("45 skills");
    expect(html).toContain("Saari 84 skills");
    expect(html).toContain("data nahi udta");
    expect(html).not.toContain("team seats");
    expect(html).not.toContain("Priority support");
  });

  it("legal: privacy (DPDP wipe + grievance placeholder) / terms / refund (UPI)", () => {
    const privacy = privacyPage();
    expect(privacy).toContain("DPDP");
    expect(privacy).toContain("Not yet appointed");
    expect(privacy).toContain("[REDACTED]");
    expect(termsPage()).toContain("BYOK");
    expect(termsPage()).toContain("One licence per user");
    const refund = refundPage();
    expect(refund).toContain("UPI");
    expect(refund).toContain("7 working days");
    expect(refund).toContain("Full refund");
  });

  it("licence pages kept their contracts after the redesign", () => {
    expect(licenceLandingPage()).toContain("Get your free licence");
    expect(licenceLandingPage()).toContain('id="email"');
    expect(licenceLandingPage()).toContain("/api/licence-web/signup");
    expect(licenceLoginPage()).toContain("/api/licence-web/login");
  });

  it("admin pages kept their contracts after the redesign", () => {
    // Hub v44: adminLoginPage() is deleted — /admin no longer shows any
    // admin login page (no-session 302s to /licence/login, non-owner
    // gets a generic 404). The dashboard keeps its contracts and gains
    // tabs + the Profile tab + the in-page confirm modal.
    const dash = adminDashboardPage("flipify.com@gmail.com");
    expect(dash).toContain("flipify.com@gmail.com");
    expect(dash).toContain('id="overview"');
    expect(dash).toContain('id="keys"');
    expect(dash).toContain('id="trainText"');
    expect(dash).toContain('id="jobs"');
    expect(dash).toContain('id="licences"');
    expect(dash).toContain("/api/admin/overview");
    expect(dash).toContain("/api/admin/keys");
    expect(dash).toContain("/api/admin/train");
    expect(dash).toContain('id="profile"');
    expect(dash).toContain("/api/admin/profile");
    expect(dash).toContain('id="confirmModal"');
    expect(dash).toContain("askConfirm");
    expect(dash).not.toContain("confirm(");
    expect(dash).not.toContain("prompt(");
    expect(dash).not.toContain("Loading…");
  });
});

describe("download + landing read the releases registry (Slice 3)", () => {
  it("downloadPage(release) shows the registry release; landingPage(release) chip follows it", () => {
    const release: ReleaseItem = {
      id: "rel-1.31.0",
      version: "1.31.0",
      version_name: "1.31.0-PRO",
      version_code: 74,
      size_bytes: 17090648,
      size_label: "16.30 MiB",
      sha256: "2b941e31a870d80ab76dce1ba40a41b8bb2f6d5637b6ed7eaedfef2f0686e124",
      drive_file_id: "1csNzPDCHrdd1WlIE-KrEAG-k3NalyLvy",
      download_url: "https://drive.google.com/uc?export=download&id=1csNzPDCHrdd1WlIE-KrEAG-k3NalyLvy",
      changelog: ["Browser camera — a photo upload in the browser offers Camera"],
      is_current: true,
      created_at: 1796434980000,
      published_by: "admin",
      min_version_code: 0,
      update_blocked: false,
      rollback_note: "",
    };
    const html = downloadPage(release, "25");
    expect(html).toContain("1.31.0");
    expect(html).toContain("16.30 MiB");
    expect(html).toContain("1csNzPDCHrdd1WlIE-KrEAG-k3NalyLvy");
    expect(html).toContain("Browser camera");
    expect(html).toContain("What changed in v1.31.0");
    expect(html).toContain("The current hub version is v25.");
    expect(html).not.toContain("16.22 MiB");
    expect(landingPage(release)).toContain("App v1.31.0 · 16.30 MiB");
  });

  it("downloadPage() with no release still falls back to the 2.0.4 constants", () => {
    const html = downloadPage();
    expect(html).toContain("2.0.4");
    expect(html).toContain("93.76 MiB");
    expect(html).toContain("The current hub version is v94.");
    expect(landingPage()).toContain("App v2.0.4 · 93.76 MiB");
  });
});
