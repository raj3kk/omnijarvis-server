/**
 * Skills catalog tests (GAP-FILL: skills library) — C-T1–C-T16.
 *
 * C-T1 every starter manifest validates (frozen schema) + carries
 * args + gate + origin catalog · C-T2 seed + tier-filtered list
 * (Free 45, Pro/Business 82) · C-T3 install happy path returns the
 * manifest · C-T4 Free=45 cap (all 45 free install; cap guard vs seed)
 * + Pro uncapped · C-T5 tier gate (Free cannot install a Pro skill)
 * + skill_not_found + idempotent re-install · C-T6 migration 0018 SQL
 * rows match STARTER_SKILLS exactly (single source of truth) · C-T7
 * migration 0019 SQL rows match STARTER_SKILLS[12..15] + the Wave 1
 * SKILL.md files match their manifests · C-T8
 * migration 0020 SQL rows match STARTER_SKILLS[16..41] + the 0020
 * SKILL.md files match their manifests · C-T9
 * migration 0027 SQL rows match STARTER_SKILLS[42..47] + the 0027
 * SKILL.md files match their manifests · C-T10
 * migration 0031 SQL rows match STARTER_SKILLS[48..49] + the 0031
 * SKILL.md files match their manifests + the cat-task-control
 * manifest UPDATE (0031 §c) · C-T12
 * migration 0036 SQL rows match STARTER_SKILLS[50..51] (P0 N1
 * weather-news + N2 music-media) + the SKILL.md files match their
 * manifests (steps excepted — see the test).
 * manifests (steps excepted — see the test) · C-T13
 * migration 0037 SQL rows match STARTER_SKILLS[52..55] + the 0037
 * SKILL.md files match their manifests + the cat-saved-routines
 * 1.1.0 manifest UPDATE (steps follow-skill-instructions -> ROUTINE).
 * manifests (steps excepted — see the test) · C-T14
 * migration 0039 SQL rows match STARTER_SKILLS[56..58] (P2 N8
 * expense-tracker + N9 data-analysis + N10 contacts-relationships)
 * + the SKILL.md files match their manifests (steps excepted —
 * see the test). Sequencing: hub v48 (migration 0037) + hub v49 (migration 0038)
 * merged first; indices 56..58, counts 56 -> 59 (Free 19 -> 22).
 * manifests (steps excepted — see the test) · C-T15
 * migration 0040 SQL rows match STARTER_SKILLS[59..60] (P3 N11
 * package-tracking + N12 podcasts-audiobooks) + the SKILL.md files
 * match their manifests (steps excepted — see the test).
 * Sequencing: hub v50 (migration 0039) merged first; indices
 * 59..60, counts 59 -> 61 (Free 22 -> 24) · C-T16
 * migration 0041 UPDATEs (hub v52 superpowers writing-skills):
 * the 12 x 0018 skills get trigger-only descriptions + 1.0.1 +
 * attached SKILL.md/args.json playbooks; the UPDATEs carry the
 * current STARTER_SKILLS manifests exactly.
 *
 * The handlers are tested directly (FakeD1, no hub.ts) — the hub
 * routes are the pages coordinator's piece (see BUILD_NOTES.md).
 */
import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
	CATALOG_SEED_EPOCH,
	STARTER_SKILLS,
	catalogTierRank,
	countInstalledCatalogSkills,
	getCatalogSkill,
	insertCatalogSkill,
	installAllCatalogSkills,
	installCatalogSkill,
	listCatalogSkills,
	parseCatalogManifest,
	seedCatalogSkills,
	seedCreatedAt,
	updateCatalogSkill,
	validateStarterSkills,
} from "../src/skills-catalog";
import { parseAnthropicSkillMd } from "../src/skills";
import { planLimits } from "../src/router";
import { FakeD1 } from "./fake-d1";

const FIXED_NOW = Date.UTC(2026, 10, 24, 1, 0, 0);

async function seedTenant(
	db: FakeD1,
	opts: { id: string; plan?: string },
): Promise<void> {
	await db
		.prepare(
			"INSERT INTO tenants (id, owner_email, plan_tier, billing_mode, gemini_key_enc, pii_consent, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
		)
		.bind(
			opts.id,
			`${opts.id}@example.com`,
			opts.plan ?? "pro",
			"byok",
			null,
			0,
			FIXED_NOW,
		)
		.run();
}


// Hub v58 (0047): remaining 59 descriptions/versions superseded;
// seed-row tests compare all other fields, 0047 asserted in hub-v58.
function stripDescVer(m: unknown): Record<string, unknown> {
	const o = { ...(m as Record<string, unknown>) };
	delete o.description; delete o.version; return o;
}

describe("C-T1 starter manifests are real (validate + args + gate)", () => {
	it("all 82 validate against the frozen manifest schema", () => {
		expect(STARTER_SKILLS).toHaveLength(82);
		expect(validateStarterSkills()).toEqual([]);
	});

	it("ids are unique cat-<name>, tiers are free/pro, gates are set", () => {
		const ids = STARTER_SKILLS.map((s) => s.id);
		expect(new Set(ids).size).toBe(82);
		for (const s of STARTER_SKILLS) {
			expect(s.id).toBe(`cat-${s.name}`);
			expect(["free", "pro", "business"]).toContain(s.tier);
			const m = s.manifest as Record<string, unknown>;
			expect(["none", "confirm", "approval"]).toContain(m.gate);
			expect(m.origin).toBe("catalog");
			expect(typeof m.args).toBe("object");
			expect(typeof m.instructions).toBe("string");
			expect((m.instructions as string).length).toBeGreaterThan(200);
			expect(Array.isArray(m.allowed_tools)).toBe(true);
		}
	});

	it("Free sees 45 starters, Pro sees the other 37", () => {
		expect(
			STARTER_SKILLS.filter((s) => s.tier === "free").map((s) => s.name),
		).toEqual([
			"email-management",
			"scheduling",
			"web-research",
			"reminders",
			"morning-briefing",
			"formmitra-tracker",
			"health-connect",
			"tutor",
			"saved-routines",
			"trained-memory",
			"voice-control",
			"phone-health",
			"task-control",
			"hub-setup",
			"chat-export",
			// 1.36.18 (P0): N1 weather-news + N2 music-media, both free.
			"weather-news",
			"music-media",
			"navigation",
			"translation",
			// 1.48.0 (P2): N8 expense-tracker + N9 data-analysis +
			// N10 contacts-relationships, all three free.
			"expense-tracker",
			"data-analysis",
			"contacts-relationships",
			// 1.49.0 (P3): N11 package-tracking + N12 podcasts-audiobooks, both free.
			"package-tracking",
			"podcasts-audiobooks",
			// Cafe 1: civic core, all free (C-D7 proposal).
			"cafe-intake",
			"cafe-tracker",
			"certificates-edistrict",
			"scholarship-apply",
			// Common-services top slice (migration 0044): the four
			// roz-marra skills, all free.
			"train-enquiry",
			"vehicle-details",
			"bills-recharge",
			"roz-marra-lookup",
			// Cafe 2 + common slice2 (migration 0053), both free.
			"cafe-central",
			"booking-prepare",
			// 1.95.0 scraping (migration 0054), free.
			"web-scraping",
			// 1.96.0 chat-surface + survival (migration 0055), free.
			"chat-surface-survival",
			// 1.97.0 shop/daily-money (migration 0056), both free.
			"shopping-compare",
			"daily-money",
			// 1.98.0 page/logs/project (migration 0057), all free.
			"page-state-recovery",
			"logs-pdf-export",
			"project-builder-quality",
			// 1.99.0 results/jobs/nearby + Cafe3 (migration 0058), all free.
			"exam-result",
			"job-search",
			"nearby-places",
			"cafe-passport-licence",
		]);
		expect(STARTER_SKILLS.filter((s) => s.tier === "pro")).toHaveLength(37);
	});

	it("unknown tiers rank as free", () => {
		expect(catalogTierRank("free")).toBe(0);
		expect(catalogTierRank("pro")).toBe(1);
		expect(catalogTierRank("business")).toBe(2);
		expect(catalogTierRank("nonsense")).toBe(0);
	});
});

describe("C-T2 seed + tier-filtered list", () => {
	it("seeds 82 rows and lists them tier-filtered with installed flags", async () => {
		const db = new FakeD1();
		await seedTenant(db, { id: "t-free", plan: "free" });
		await seedTenant(db, { id: "t-pro", plan: "pro" });
		expect(await seedCatalogSkills(db)).toEqual({ count: 82 });
		// Re-seed is a no-op (ON CONFLICT DO NOTHING).
		expect(await seedCatalogSkills(db)).toEqual({ count: 82 });

		const freeList = await listCatalogSkills(db, {
			tenantId: "t-free",
			planTier: "free",
		});
		expect(freeList.count).toBe(45);
		expect(freeList.plan_tier).toBe("free");
		expect(freeList.skills.map((s) => s.name)).toEqual([
			"email-management",
			"scheduling",
			"web-research",
			"reminders",
			"morning-briefing",
			"formmitra-tracker",
			"health-connect",
			"tutor",
			"saved-routines",
			"trained-memory",
			"voice-control",
			"phone-health",
			"task-control",
			"hub-setup",
			"chat-export",
			// 1.36.18 (P0): N1 weather-news + N2 music-media, both free.
			"weather-news",
			"music-media",
			"navigation",
			"translation",
			// 1.48.0 (P2): N8 expense-tracker + N9 data-analysis +
			// N10 contacts-relationships, all three free.
			"expense-tracker",
			"data-analysis",
			"contacts-relationships",
			// 1.49.0 (P3): N11 package-tracking + N12 podcasts-audiobooks, both free.
			"package-tracking",
			"podcasts-audiobooks",
			// Cafe 1: civic core, all free (C-D7 proposal).
			"cafe-intake",
			"cafe-tracker",
			"certificates-edistrict",
			"scholarship-apply",
			// Common-services top slice (migration 0044): the four
			// roz-marra skills, all free.
			"train-enquiry",
			"vehicle-details",
			"bills-recharge",
			"roz-marra-lookup",
			// Cafe 2 + common slice2 (migration 0053), both free.
			"cafe-central",
			"booking-prepare",
			// 1.95.0 scraping (migration 0054), free.
			"web-scraping",
			// 1.96.0 chat-surface + survival (migration 0055), free.
			"chat-surface-survival",
			// 1.97.0 shop/daily-money (migration 0056), both free.
			"shopping-compare",
			"daily-money",
			// 1.98.0 page/logs/project (migration 0057), all free.
			"page-state-recovery",
			"logs-pdf-export",
			"project-builder-quality",
			// 1.99.0 results/jobs/nearby + Cafe3 (migration 0058), all free.
			"exam-result",
			"job-search",
			"nearby-places",
			"cafe-passport-licence",
		]);
		expect(freeList.skills.every((s) => s.installed === false)).toBe(true);

		const proList = await listCatalogSkills(db, {
			tenantId: "t-pro",
			planTier: "pro",
		});
		expect(proList.count).toBe(82);
		expect(proList.skills.map((s) => s.name)).toEqual(
			STARTER_SKILLS.map((s) => s.name),
		);
		// Manifests come back parsed, in the same format the app parses.
		expect(proList.skills[0].manifest.name).toBe("email-management");
		expect(proList.skills[0].manifest.format).toBe("anthropic");
		expect(proList.skills[0].created_at).toBe(CATALOG_SEED_EPOCH);
	});

	it("list skips a corrupt manifest row (traced, never returned)", async () => {
		const db = new FakeD1();
		await seedCatalogSkills(db);
		await db
			.prepare(
				"INSERT INTO skill_catalog (id, name, description, manifest, category, tier, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
			)
			.bind(
				"cat-broken",
				"broken",
				"corrupt row",
				"not-json{",
				"research",
				"free",
				1,
			)
			.run();
		const list = await listCatalogSkills(db, {
			tenantId: "t-free",
			planTier: "free",
		});
		expect(list.skills.map((s) => s.id)).not.toContain("cat-broken");
		expect(list.count).toBe(45);
		const traces = await db
			.prepare("SELECT kind, detail FROM traces WHERE kind = ?")
			.bind("skill_catalog_skip")
			.all<{ kind: string; detail: string }>();
		expect(traces.results).toHaveLength(1);
		expect(traces.results[0].detail).toContain("cat-broken");
	});
});

describe("C-T3 install happy path", () => {
	it("installs and returns the manifest; list then flags it installed", async () => {
		const db = new FakeD1();
		await seedCatalogSkills(db);
		const res = await installCatalogSkill(db, {
			tenantId: "t-free",
			planTier: "free",
			skillId: "cat-email-management",
			deviceId: "dev-1",
			nowMs: FIXED_NOW,
		});
		expect(res.ok).toBe(true);
		if (!res.ok) return;
		expect(res.deduped).toBe(false);
		expect(res.skill.id).toBe("cat-email-management");
		expect(res.skill.manifest.name).toBe("email-management");
		expect(res.skill.installed).toBe(true);
		expect(await countInstalledCatalogSkills(db, "t-free")).toBe(1);
		const list = await listCatalogSkills(db, {
			tenantId: "t-free",
			planTier: "free",
		});
		expect(
			list.skills.find((s) => s.id === "cat-email-management")?.installed,
		).toBe(true);
		expect(list.skills.find((s) => s.id === "cat-scheduling")?.installed).toBe(
			false,
		);
	});
});

describe("C-T4 Free=41 cap (zero-install), Pro uncapped", () => {
	it("guard: free cap >= free-seed count (33rd free skill breaks CI, not users)", () => {
		const freeSeed = STARTER_SKILLS.filter((s) => s.tier === "free").length;
		expect(freeSeed).toBe(45);
		expect(planLimits("free").skills).toBeGreaterThanOrEqual(freeSeed);
		expect(planLimits("free").skills).toBe(45);
	});

	it("a Free tenant installs ALL 45 free skills one-by-one", async () => {
		const db = new FakeD1();
		await seedCatalogSkills(db);
		for (const s of STARTER_SKILLS.filter((x) => x.tier === "free")) {
			const res = await installCatalogSkill(db, {
				tenantId: "t-free",
				planTier: "free",
				skillId: s.id,
				nowMs: FIXED_NOW,
			});
			expect(res.ok).toBe(true);
		}
		expect(await countInstalledCatalogSkills(db, "t-free")).toBe(45);
	});

	it("install-all: Free gets 41, re-run idempotent, exclude_ids honoured", async () => {
		const db = new FakeD1();
		await seedCatalogSkills(db);
		const first = await installAllCatalogSkills(db, {
			tenantId: "t-free",
			planTier: "free",
			nowMs: FIXED_NOW,
		});
		expect(first.count).toBe(45);
		expect(first.newly_installed_ids).toHaveLength(45);
		expect(first.skipped_ids).toEqual([]);
		const again = await installAllCatalogSkills(db, {
			tenantId: "t-free",
			planTier: "free",
			nowMs: FIXED_NOW,
		});
		expect(again.count).toBe(45);
		expect(again.newly_installed_ids).toEqual([]);
		expect(again.installed_ids).toEqual(first.installed_ids);
		// exclude_ids on a fresh tenant: excluded skill is not installed.
		const partial = await installAllCatalogSkills(db, {
			tenantId: "t-free-2",
			planTier: "free",
			excludeIds: ["cat-scheduling", "cat-nope"],
			nowMs: FIXED_NOW,
		});
		expect(partial.count).toBe(44);
		expect(partial.installed_ids).not.toContain("cat-scheduling");
		expect(await countInstalledCatalogSkills(db, "t-free-2")).toBe(44);
	});

	it("install-all: Pro gets all 82; unknown tier fails closed to free 45", async () => {
		const db = new FakeD1();
		await seedCatalogSkills(db);
		const pro = await installAllCatalogSkills(db, {
			tenantId: "t-pro",
			planTier: "pro",
			nowMs: FIXED_NOW,
		});
		expect(pro.count).toBe(82);
		const unknown = await installAllCatalogSkills(db, {
			tenantId: "t-unknown",
			planTier: "gold",
			nowMs: FIXED_NOW,
		});
		expect(unknown.count).toBe(45);
	});

	it("downgrade with installs: rows kept, list shows 35 installed, new install capped", async () => {
		const db = new FakeD1();
		await seedCatalogSkills(db);
		await installAllCatalogSkills(db, {
			tenantId: "t-down",
			planTier: "pro",
			nowMs: FIXED_NOW,
		});
		expect(await countInstalledCatalogSkills(db, "t-down")).toBe(82);
		// Downgraded to free: pro rows hidden, free rows still installed.
		const list = await listCatalogSkills(db, {
			tenantId: "t-down",
			planTier: "free",
		});
		expect(list.count).toBe(45);
		expect(list.skills.every((s) => s.installed)).toBe(true);
		// install-all after downgrade is a no-op success (dedupe first).
		const bulk = await installAllCatalogSkills(db, {
			tenantId: "t-down",
			planTier: "free",
			nowMs: FIXED_NOW,
		});
		expect(bulk.count).toBe(45);
		expect(bulk.newly_installed_ids).toEqual([]);
		expect(await countInstalledCatalogSkills(db, "t-down")).toBe(82);
	});

	it("a Pro tenant installs the whole library", async () => {
		const db = new FakeD1();
		await seedCatalogSkills(db);
		for (const s of STARTER_SKILLS) {
			const res = await installCatalogSkill(db, {
				tenantId: "t-pro",
				planTier: "pro",
				skillId: s.id,
				nowMs: FIXED_NOW,
			});
			expect(res.ok).toBe(true);
		}
		expect(await countInstalledCatalogSkills(db, "t-pro")).toBe(82);
	});
});

describe("C-T5 tier gate, not-found, idempotency", () => {
	it("a Free tenant cannot install a Pro skill", async () => {
		const db = new FakeD1();
		await seedCatalogSkills(db);
		const res = await installCatalogSkill(db, {
			tenantId: "t-free",
			planTier: "free",
			skillId: "cat-shopping",
			nowMs: FIXED_NOW,
		});
		expect(res).toEqual({
			ok: false,
			error: "skill_tier_required",
			required_tier: "pro",
			plan_tier: "free",
		});
		expect(await countInstalledCatalogSkills(db, "t-free")).toBe(0);
	});

	it("unknown skill id is skill_not_found (and a corrupt manifest too)", async () => {
		const db = new FakeD1();
		await seedCatalogSkills(db);
		expect(
			await installCatalogSkill(db, {
				tenantId: "t-pro",
				planTier: "pro",
				skillId: "cat-nope",
				nowMs: FIXED_NOW,
			}),
		).toEqual({ ok: false, error: "skill_not_found" });
		await db
			.prepare(
				"INSERT INTO skill_catalog (id, name, description, manifest, category, tier, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
			)
			.bind(
				"cat-broken",
				"broken",
				"corrupt row",
				"not-json{",
				"research",
				"pro",
				1,
			)
			.run();
		expect(
			await installCatalogSkill(db, {
				tenantId: "t-pro",
				planTier: "pro",
				skillId: "cat-broken",
				nowMs: FIXED_NOW,
			}),
		).toEqual({ ok: false, error: "skill_not_found" });
	});

	it("re-install is idempotent and does not consume the cap", async () => {
		const db = new FakeD1();
		await seedCatalogSkills(db);
		const first = await installCatalogSkill(db, {
			tenantId: "t-free",
			planTier: "free",
			skillId: "cat-scheduling",
			nowMs: FIXED_NOW,
		});
		expect(first.ok).toBe(true);
		const again = await installCatalogSkill(db, {
			tenantId: "t-free",
			planTier: "free",
			skillId: "cat-scheduling",
			nowMs: FIXED_NOW,
		});
		expect(again.ok).toBe(true);
		if (!again.ok) return;
		expect(again.deduped).toBe(true);
		expect(await countInstalledCatalogSkills(db, "t-free")).toBe(1);
	});
});

describe("C-T6 migration 0018 SQL matches STARTER_SKILLS exactly", () => {
	const SQL18 = readFileSync(
		new URL("../d1/migrations/0018_skills_catalog.sql", import.meta.url),
		"utf8",
	);

	function parseSqlRows(): Array<Record<string, unknown>> {
		const rows: Array<Record<string, unknown>> = [];
		const re =
			/^INSERT INTO skill_catalog \(id, name, description, manifest, category, tier, created_at\) VALUES \('((?:[^']|'')*)', '((?:[^']|'')*)', '((?:[^']|'')*)', '((?:[^']|'')*)', '((?:[^']|'')*)', '((?:[^']|'')*)', (\d+)\) ON CONFLICT\(id\) DO NOTHING;$/;
		for (const line of SQL18.split("\n")) {
			const m = re.exec(line);
			if (!m) continue;
			const unesc = (s: string) => s.replaceAll("''", "'");
			rows.push({
				id: unesc(m[1]),
				name: unesc(m[2]),
				description: unesc(m[3]),
				manifest: JSON.parse(unesc(m[4])) as Record<string, unknown>,
				category: unesc(m[5]),
				tier: unesc(m[6]),
				created_at: Number(m[7]),
			});
		}
		return rows;
	}

	it("creates both tables + indexes and records itself in d1_migrations", () => {
		expect(SQL18).toContain("CREATE TABLE IF NOT EXISTS skill_catalog (");
		expect(SQL18).toContain("id TEXT PRIMARY KEY");
		expect(SQL18).toContain("manifest TEXT NOT NULL");
		expect(SQL18).toContain("CHECK (tier IN ('free', 'pro', 'business'))");
		expect(SQL18).toContain(
			"CREATE TABLE IF NOT EXISTS skill_catalog_installs (",
		);
		expect(SQL18).toContain("PRIMARY KEY (tenant_id, skill_id)");
		expect(SQL18).toContain("idx_skill_catalog_tier");
		expect(SQL18).toContain("idx_skill_catalog_installs_tenant");
		expect(SQL18).toContain(
			"INSERT OR IGNORE INTO d1_migrations (name, applied_at) VALUES ('0018_skills_catalog.sql'",
		);
	});

	it("is non-destructive: no DROP TABLE / TRUNCATE / DELETE FROM", () => {
		const code = SQL18.replace(/--[^\n]*/g, "");
		expect(code).not.toMatch(/DROP\s+TABLE/i);
		expect(code).not.toMatch(/TRUNCATE/i);
		expect(code).not.toMatch(/DELETE\s+FROM/i);
	});

	it("the 12 SQL seed rows are the 0018 ids (contents superseded by 0041)", () => {
		const rows = parseSqlRows();
		expect(rows).toHaveLength(12);
		expect(rows.map((r) => r.id)).toEqual(
			STARTER_SKILLS.slice(0, 12).map((s) => s.id),
		);
		// Hub v52 (superpowers writing-skills): all 12 rows are
		// superseded by the 0041 UPDATEs (trigger-only descriptions,
		// 1.0.1, playbooks attached) — the 0018 rows still carry the
		// 1.0.0 summary-led manifests, and C-T16 asserts the UPDATEs
		// carry the current ones. No field-for-field comparison here:
		// the seed SQL is frozen and the current manifests live in
		// 0041 (same precedent as saved-routines in C-T8/C-T13).
	});
});

describe("C-T7 migration 0019 SQL matches STARTER_SKILLS[12..15] + SKILL.md files match", () => {
	const SQL19 = readFileSync(
		new URL("../d1/migrations/0019_skills_wave1.sql", import.meta.url),
		"utf8",
	);
	const WAVE1 = [
		"whatsapp-messaging",
		"reminders",
		"morning-briefing",
		"device-control",
	] as const;

	function parseSqlRows(): Array<Record<string, unknown>> {
		const rows: Array<Record<string, unknown>> = [];
		const re =
			/^INSERT INTO skill_catalog \(id, name, description, manifest, category, tier, created_at\) VALUES \('((?:[^']|'')*)', '((?:[^']|'')*)', '((?:[^']|'')*)', '((?:[^']|'')*)', '((?:[^']|'')*)', '((?:[^']|'')*)', (\d+)\) ON CONFLICT\(id\) DO NOTHING;$/;
		for (const line of SQL19.split("\n")) {
			const m = re.exec(line);
			if (!m) continue;
			const unesc = (s: string) => s.replaceAll("''", "'");
			rows.push({
				id: unesc(m[1]),
				name: unesc(m[2]),
				description: unesc(m[3]),
				manifest: JSON.parse(unesc(m[4])) as Record<string, unknown>,
				category: unesc(m[5]),
				tier: unesc(m[6]),
				created_at: Number(m[7]),
			});
		}
		return rows;
	}

	it("adds only rows (no CREATE TABLE — the tables are 0018's job) + records itself", () => {
		expect(SQL19).not.toContain("CREATE TABLE");
		expect(SQL19.match(/INSERT INTO skill_catalog /g)).toHaveLength(4);
		expect(SQL19).toContain(
			"INSERT OR IGNORE INTO d1_migrations (name, applied_at) VALUES ('0019_skills_wave1.sql'",
		);
	});

	it("is non-destructive: no DROP TABLE / TRUNCATE / DELETE FROM", () => {
		const code = SQL19.replace(/--[^\n]*/g, "");
		expect(code).not.toMatch(/DROP\s+TABLE/i);
		expect(code).not.toMatch(/TRUNCATE/i);
		expect(code).not.toMatch(/DELETE\s+FROM/i);
	});

	it("the 4 SQL seed rows equal STARTER_SKILLS[12..15] field for field", () => {
		const rows = parseSqlRows();
		expect(rows).toHaveLength(4);
		expect(rows.map((r) => r.id)).toEqual(
			STARTER_SKILLS.slice(12, 16).map((s) => s.id),
		);
		rows.forEach((row, i) => {
			const s = STARTER_SKILLS[12 + i];
			expect(row.name).toBe(s.name);
			expect(s.description).toContain("NOT for"); // 0047 supersedes seed description
			expect(row.category).toBe(s.category);
			expect(row.tier).toBe(s.tier);
			expect(row.created_at).toBe(seedCreatedAt(12 + i));
			expect(stripDescVer(row.manifest)).toEqual(stripDescVer(s.manifest));
		});
	});

	it("each Wave 1 SKILL.md + args.json equals its STARTER_SKILLS manifest", () => {
		for (let i = 0; i < WAVE1.length; i++) {
			const name = WAVE1[i];
			const md = readFileSync(
				new URL(`../skills/${name}/SKILL.md`, import.meta.url),
				"utf8",
			);
			const parsed = parseAnthropicSkillMd(md);
			expect(parsed.ok).toBe(true);
			if (!parsed.ok) continue;
			const parsedManifest = parsed.manifest as Record<string, unknown>;
			const args = JSON.parse(
				readFileSync(
					new URL(`../skills/${name}/args.json`, import.meta.url),
					"utf8",
				),
			) as Record<string, unknown>;
			// category + tier are StarterSkill fields, not manifest fields:
			// compare only the manifest keys (+ the sidecar args).
			const manifestKeys = [
				"format",
				"name",
				"description",
				"version",
				"trigger",
				"steps",
				"allowed_tools",
				"instructions",
				"gate",
				"origin",
			];
			const fromFile: Record<string, unknown> = { args };
			for (const k of manifestKeys) fromFile[k] = parsedManifest[k];
			expect(fromFile).toEqual(
				JSON.parse(JSON.stringify(STARTER_SKILLS[12 + i].manifest)),
			);
		}
	});
});

describe("C-T8 migration 0020 SQL matches STARTER_SKILLS[16..41] + SKILL.md files match", () => {
	const SQL20 = readFileSync(
		new URL("../d1/migrations/0020_skills_full.sql", import.meta.url),
		"utf8",
	);
	const WAVE2 = [
		"flipify-store",
		"formmitra-tracker",
		"whopclip-helper",
		"health-connect",
		"price-watch",
		"upi-helper",
		"calls",
		"coding-builder",
		"tutor",
		"travel-search",
		"saved-routines",
		"browser-driving",
		"files-on-device",
		"terminal",
		"trained-memory",
		"voice-control",
		"notification-triage",
		"phone-health",
		"cron-jobs",
		"task-control",
		"whiteboard",
		"live-screen",
		"captcha-assist",
		"hub-setup",
		"supabase-tables",
		"learn-skill",
	] as const;

	function parseSqlRows(): Array<Record<string, unknown>> {
		const rows: Array<Record<string, unknown>> = [];
		const re =
			/^INSERT INTO skill_catalog \(id, name, description, manifest, category, tier, created_at\) VALUES \('((?:[^']|'')*)', '((?:[^']|'')*)', '((?:[^']|'')*)', '((?:[^']|'')*)', '((?:[^']|'')*)', '((?:[^']|'')*)', (\d+)\) ON CONFLICT\(id\) DO NOTHING;$/;
		for (const line of SQL20.split("\n")) {
			const m = re.exec(line);
			if (!m) continue;
			const unesc = (s: string) => s.replaceAll("''", "'");
			rows.push({
				id: unesc(m[1]),
				name: unesc(m[2]),
				description: unesc(m[3]),
				manifest: JSON.parse(unesc(m[4])) as Record<string, unknown>,
				category: unesc(m[5]),
				tier: unesc(m[6]),
				created_at: Number(m[7]),
			});
		}
		return rows;
	}

	it("adds only rows (no CREATE TABLE — the tables are 0018's job) + records itself", () => {
		expect(SQL20).not.toContain("CREATE TABLE");
		expect(SQL20.match(/INSERT INTO skill_catalog /g)).toHaveLength(26);
		expect(SQL20).toContain(
			"INSERT OR IGNORE INTO d1_migrations (name, applied_at) VALUES ('0020_skills_full.sql'",
		);
	});

	it("is non-destructive: no DROP TABLE / TRUNCATE / DELETE FROM", () => {
		const code = SQL20.replace(/--[^\n]*/g, "");
		expect(code).not.toMatch(/DROP\s+TABLE/i);
		expect(code).not.toMatch(/TRUNCATE/i);
		expect(code).not.toMatch(/DELETE\s+FROM/i);
	});

	it("the 26 SQL seed rows equal STARTER_SKILLS[16..41] field for field", () => {
		const rows = parseSqlRows();
		expect(rows).toHaveLength(26);
		expect(rows.map((r) => r.id)).toEqual(
			STARTER_SKILLS.slice(16, 42).map((s) => s.id),
		);
		rows.forEach((row, i) => {
			const s = STARTER_SKILLS[16 + i];
			// saved-routines is superseded by the 0037 UPDATE (1.1.0,
			// steps ROUTINE): the 0020 row still carries the 1.0.0
			// manifest, and C-T13 asserts the UPDATE carries the
			// current one. The id list above still pins it.
			if (s.id === "cat-saved-routines") return;
			expect(row.name).toBe(s.name);
			expect(s.description).toContain("NOT for"); // 0047 supersedes seed description
			expect(row.category).toBe(s.category);
			expect(row.tier).toBe(s.tier);
			expect(row.created_at).toBe(seedCreatedAt(16 + i));
			expect(stripDescVer(row.manifest)).toEqual(stripDescVer(s.manifest));
		});
	});

	it("each 0020 SKILL.md + args.json equals its STARTER_SKILLS manifest", () => {
		for (let i = 0; i < WAVE2.length; i++) {
			const name = WAVE2[i];
			// saved-routines is covered by C-T13 (1.1.0, steps ROUTINE
			// — the SKILL.md parser cannot express object steps).
			if (name === "saved-routines") continue;
			const md = readFileSync(
				new URL(`../skills/${name}/SKILL.md`, import.meta.url),
				"utf8",
			);
			const parsed = parseAnthropicSkillMd(md);
			expect(parsed.ok).toBe(true);
			if (!parsed.ok) continue;
			const parsedManifest = parsed.manifest as Record<string, unknown>;
			const args = JSON.parse(
				readFileSync(
					new URL(`../skills/${name}/args.json`, import.meta.url),
					"utf8",
				),
			) as Record<string, unknown>;
			// category + tier are StarterSkill fields, not manifest fields:
			// compare only the manifest keys (+ the sidecar args).
			const manifestKeys = [
				"format",
				"name",
				"description",
				"version",
				"trigger",
				"steps",
				"allowed_tools",
				"instructions",
				"gate",
				"origin",
			];
			const fromFile: Record<string, unknown> = { args };
			for (const k of manifestKeys) fromFile[k] = parsedManifest[k];
			expect(fromFile).toEqual(
				JSON.parse(JSON.stringify(STARTER_SKILLS[16 + i].manifest)),
			);
		}
	});
});

describe("C-T9 migration 0027 SQL matches STARTER_SKILLS[42..47] + SKILL.md files match", () => {
	const SQL27 = readFileSync(
		new URL("../d1/migrations/0027_browser_skills.sql", import.meta.url),
		"utf8",
	);
	const WAVE3 = [
		"browser-clipboard",
		"browser-find",
		"browser-downloads",
		"browser-tabs",
		"browser-history",
		"browser-background",
	] as const;

	function parseSqlRows(): Array<Record<string, unknown>> {
		const rows: Array<Record<string, unknown>> = [];
		const re =
			/^INSERT INTO skill_catalog \(id, name, description, manifest, category, tier, created_at\) VALUES \('((?:[^']|'')*)', '((?:[^']|'')*)', '((?:[^']|'')*)', '((?:[^']|'')*)', '((?:[^']|'')*)', '((?:[^']|'')*)', (\d+)\) ON CONFLICT\(id\) DO NOTHING;$/;
		for (const line of SQL27.split("\n")) {
			const m = re.exec(line);
			if (!m) continue;
			const unesc = (s: string) => s.replaceAll("''", "'");
			rows.push({
				id: unesc(m[1]),
				name: unesc(m[2]),
				description: unesc(m[3]),
				manifest: JSON.parse(unesc(m[4])) as Record<string, unknown>,
				category: unesc(m[5]),
				tier: unesc(m[6]),
				created_at: Number(m[7]),
			});
		}
		return rows;
	}

	it("adds only rows (no CREATE TABLE — the tables are 0018's job) + records itself", () => {
		expect(SQL27).not.toContain("CREATE TABLE");
		expect(SQL27.match(/INSERT INTO skill_catalog /g)).toHaveLength(6);
		expect(SQL27).toContain(
			"INSERT OR IGNORE INTO d1_migrations (name, applied_at) VALUES ('0027_browser_skills.sql'",
		);
	});

	it("is non-destructive: no DROP TABLE / TRUNCATE / DELETE FROM", () => {
		const code = SQL27.replace(/--[^\n]*/g, "");
		expect(code).not.toMatch(/DROP\s+TABLE/i);
		expect(code).not.toMatch(/TRUNCATE/i);
		expect(code).not.toMatch(/DELETE\s+FROM/i);
	});

	it("the 6 SQL seed rows equal STARTER_SKILLS[42..47] field for field", () => {
		const rows = parseSqlRows();
		expect(rows).toHaveLength(6);
		expect(rows.map((r) => r.id)).toEqual(
			STARTER_SKILLS.slice(42, 48).map((s) => s.id),
		);
		rows.forEach((row, i) => {
			const s = STARTER_SKILLS[42 + i];
			expect(row.name).toBe(s.name);
			expect(s.description).toContain("NOT for"); // 0047 supersedes seed description
			expect(row.category).toBe(s.category);
			expect(row.tier).toBe(s.tier);
			expect(row.created_at).toBe(seedCreatedAt(42 + i));
			expect(stripDescVer(row.manifest)).toEqual(stripDescVer(s.manifest));
		});
	});

	it("each 0027 SKILL.md + args.json equals its STARTER_SKILLS manifest", () => {
		for (let i = 0; i < WAVE3.length; i++) {
			const name = WAVE3[i];
			const md = readFileSync(
				new URL(`../skills/${name}/SKILL.md`, import.meta.url),
				"utf8",
			);
			const parsed = parseAnthropicSkillMd(md);
			expect(parsed.ok).toBe(true);
			if (!parsed.ok) continue;
			const parsedManifest = parsed.manifest as Record<string, unknown>;
			const args = JSON.parse(
				readFileSync(
					new URL(`../skills/${name}/args.json`, import.meta.url),
					"utf8",
				),
			) as Record<string, unknown>;
			// category + tier are StarterSkill fields, not manifest fields:
			// compare only the manifest keys (+ the sidecar args).
			const manifestKeys = [
				"format",
				"name",
				"description",
				"version",
				"trigger",
				"steps",
				"allowed_tools",
				"instructions",
				"gate",
				"origin",
			];
			const fromFile: Record<string, unknown> = { args };
			for (const k of manifestKeys) fromFile[k] = parsedManifest[k];
			expect(fromFile).toEqual(
				JSON.parse(JSON.stringify(STARTER_SKILLS[42 + i].manifest)),
			);
		}
	});
});

describe("C-T10 migration 0031 SQL matches STARTER_SKILLS[48..49] + SKILL.md files match + task-control UPDATE", () => {
	const SQL31 = readFileSync(
		new URL("../d1/migrations/0031_13610_release.sql", import.meta.url),
		"utf8",
	);
	const WAVE4 = ["browser-cookies", "chat-export"] as const;

	function parseSqlRows(): Array<Record<string, unknown>> {
		const rows: Array<Record<string, unknown>> = [];
		const re =
			/^INSERT INTO skill_catalog \(id, name, description, manifest, category, tier, created_at\) VALUES \('((?:[^']|'')*)', '((?:[^']|'')*)', '((?:[^']|'')*)', '((?:[^']|'')*)', '((?:[^']|'')*)', '((?:[^']|'')*)', (\d+)\) ON CONFLICT\(id\) DO NOTHING;$/;
		for (const line of SQL31.split("\n")) {
			const m = re.exec(line);
			if (!m) continue;
			const unesc = (s: string) => s.replaceAll("''", "'");
			rows.push({
				id: unesc(m[1]),
				name: unesc(m[2]),
				description: unesc(m[3]),
				manifest: JSON.parse(unesc(m[4])) as Record<string, unknown>,
				category: unesc(m[5]),
				tier: unesc(m[6]),
				created_at: Number(m[7]),
			});
		}
		return rows;
	}

	it("adds the 1.36.10 release row + 2 catalog rows + the task-control UPDATE, and records itself", () => {
		expect(SQL31).not.toContain("CREATE TABLE");
		expect(SQL31.match(/INSERT INTO skill_catalog /g)).toHaveLength(2);
		expect(SQL31).toContain(
			"INSERT OR IGNORE INTO d1_migrations (name, applied_at) VALUES ('0031_13610_release.sql'",
		);
		expect(SQL31).toContain("UPDATE releases SET is_current = 0 WHERE is_current = 1;");
		expect(SQL31).toContain("INSERT INTO releases (id, version, version_name, version_code, size_bytes, size_label, sha256, drive_file_id, changelog, is_current, created_at, published_by) VALUES ('rel-1.36.10', '1.36.10', '1.36.10-PRO', 92, 17959862, '17.13 MiB'");
		expect(SQL31).toContain("UPDATE skill_catalog SET description = ");
		expect(SQL31).toContain("WHERE id = 'cat-task-control';");
	});

	it("is non-destructive: no DROP TABLE / TRUNCATE / DELETE FROM", () => {
		const code = SQL31.replace(/--[^\n]*/g, "");
		expect(code).not.toMatch(/DROP\s+TABLE/i);
		expect(code).not.toMatch(/TRUNCATE/i);
		expect(code).not.toMatch(/DELETE\s+FROM/i);
	});

	it("the 2 SQL seed rows equal STARTER_SKILLS[48..49] field for field", () => {
		const rows = parseSqlRows();
		expect(rows).toHaveLength(2);
		expect(rows.map((r) => r.id)).toEqual(
			STARTER_SKILLS.slice(48, 50).map((s) => s.id),
		);
		rows.forEach((row, i) => {
			const s = STARTER_SKILLS[48 + i];
			expect(row.name).toBe(s.name);
			expect(s.description).toContain("NOT for"); // 0047 supersedes seed description
			expect(row.category).toBe(s.category);
			expect(row.tier).toBe(s.tier);
			expect(row.created_at).toBe(seedCreatedAt(48 + i));
			expect(stripDescVer(row.manifest)).toEqual(stripDescVer(s.manifest));
		});
	});

	it("each 0031 SKILL.md + args.json equals its STARTER_SKILLS manifest", () => {
		for (let i = 0; i < WAVE4.length; i++) {
			const name = WAVE4[i];
			const md = readFileSync(
				new URL(`../skills/${name}/SKILL.md`, import.meta.url),
				"utf8",
			);
			const parsed = parseAnthropicSkillMd(md);
			expect(parsed.ok).toBe(true);
			if (!parsed.ok) continue;
			const parsedManifest = parsed.manifest as Record<string, unknown>;
			const args = JSON.parse(
				readFileSync(
					new URL(`../skills/${name}/args.json`, import.meta.url),
					"utf8",
				),
			) as Record<string, unknown>;
			// category + tier are StarterSkill fields, not manifest fields:
			// compare only the manifest keys (+ the sidecar args).
			const manifestKeys = [
				"format",
				"name",
				"description",
				"version",
				"trigger",
				"steps",
				"allowed_tools",
				"instructions",
				"gate",
				"origin",
			];
			const fromFile: Record<string, unknown> = { args };
			for (const k of manifestKeys) fromFile[k] = parsedManifest[k];
			expect(fromFile).toEqual(
				JSON.parse(JSON.stringify(STARTER_SKILLS[48 + i].manifest)),
			);
		}
	});

	it("the cat-task-control UPDATE carries the corrected STARTER_SKILLS manifest", () => {
		const re =
			/^UPDATE skill_catalog SET description = '((?:[^']|'')*)', manifest = '((?:[^']|'')*)' WHERE id = 'cat-task-control';$/;
		const line = SQL31.split("\n").find((l) => l.startsWith("UPDATE skill_catalog SET"));
		expect(line).toBeDefined();
		const m = re.exec(line!);
		expect(m).not.toBeNull();
		const unesc = (s: string) => s.replaceAll("''", "'");
		const tc = STARTER_SKILLS.find((s) => s.id === "cat-task-control")!;
		expect(tc.description).toContain("NOT for");
		expect(stripDescVer(JSON.parse(unesc(m![2])))).toEqual(stripDescVer(tc.manifest));
		// The stale claim is gone from the corrected manifest.
		expect(JSON.stringify(tc.manifest)).not.toContain("do not survive");
		expect(JSON.stringify(tc.manifest)).toContain("RESUME_TASK");
	});
});

describe("C-T12 migration 0036 SQL matches STARTER_SKILLS[50..51] + SKILL.md files match", () => {
	const SQL36 = readFileSync(
		new URL("../d1/migrations/0036_skills_n1_n2.sql", import.meta.url),
		"utf8",
	);
	const P0 = ["weather-news", "music-media"] as const;

	function parseSqlRows(): Array<Record<string, unknown>> {
		const rows: Array<Record<string, unknown>> = [];
		const re =
			/^INSERT INTO skill_catalog \(id, name, description, manifest, category, tier, created_at\) VALUES \('((?:[^']|'')*)', '((?:[^']|'')*)', '((?:[^']|'')*)', '((?:[^']|'')*)', '((?:[^']|'')*)', '((?:[^']|'')*)', (\d+)\) ON CONFLICT\(id\) DO NOTHING;$/;
		for (const line of SQL36.split("\n")) {
			const m = re.exec(line);
			if (!m) continue;
			const unesc = (s: string) => s.replaceAll("''", "'");
			rows.push({
				id: unesc(m[1]),
				name: unesc(m[2]),
				description: unesc(m[3]),
				manifest: JSON.parse(unesc(m[4])) as Record<string, unknown>,
				category: unesc(m[5]),
				tier: unesc(m[6]),
				created_at: Number(m[7]),
			});
		}
		return rows;
	}

	it("adds only rows (no CREATE TABLE — the tables are 0018's job) + records itself", () => {
		expect(SQL36).not.toContain("CREATE TABLE");
		expect(SQL36.match(/INSERT INTO skill_catalog /g)).toHaveLength(2);
		expect(SQL36).toContain(
			"INSERT OR IGNORE INTO d1_migrations (name, applied_at) VALUES ('0036_skills_n1_n2.sql'",
		);
	});

	it("is non-destructive: no DROP TABLE / TRUNCATE / DELETE FROM", () => {
		const code = SQL36.replace(/--[^\n]*/g, "");
		expect(code).not.toMatch(/DROP\s+TABLE/i);
		expect(code).not.toMatch(/TRUNCATE/i);
		expect(code).not.toMatch(/DELETE\s+FROM/i);
	});

	it("the 2 SQL seed rows equal STARTER_SKILLS[50..51] field for field", () => {
		const rows = parseSqlRows();
		expect(rows).toHaveLength(2);
		expect(rows.map((r) => r.id)).toEqual(
			STARTER_SKILLS.slice(50, 52).map((s) => s.id),
		);
		rows.forEach((row, i) => {
			const s = STARTER_SKILLS[50 + i];
			expect(row.name).toBe(s.name);
			expect(s.description).toContain("NOT for"); // 0047 supersedes seed description
			expect(row.category).toBe(s.category);
			expect(row.tier).toBe(s.tier);
			expect(row.created_at).toBe(seedCreatedAt(50 + i));
			expect(stripDescVer(row.manifest)).toEqual(stripDescVer(s.manifest));
		});
	});

	it("both P0 skills are free with gate none (seedable on Free)", () => {
		for (const s of STARTER_SKILLS.slice(50, 52)) {
			expect(s.tier).toBe("free");
			expect(s.manifest.gate).toBe("none");
		}
		expect(STARTER_SKILLS[50].manifest.steps).toEqual([
			{ action: "WEATHER_NEWS" },
		]);
		expect(STARTER_SKILLS[51].manifest.steps).toEqual([
			{ action: "MEDIA_CONTROL" },
		]);
	});

	it("each P0 SKILL.md + args.json equals its STARTER_SKILLS manifest (steps excepted)", () => {
		for (let i = 0; i < P0.length; i++) {
			const name = P0[i];
			const md = readFileSync(
				new URL(`../skills/${name}/SKILL.md`, import.meta.url),
				"utf8",
			);
			const parsed = parseAnthropicSkillMd(md);
			expect(parsed.ok).toBe(true);
			if (!parsed.ok) continue;
			const parsedManifest = parsed.manifest as Record<string, unknown>;
			const args = JSON.parse(
				readFileSync(
					new URL(`../skills/${name}/args.json`, import.meta.url),
					"utf8",
				),
			) as Record<string, unknown>;
			// category + tier are StarterSkill fields, not manifest fields:
			// compare only the manifest keys (+ the sidecar args).
			const manifestKeys = [
				"format",
				"name",
				"description",
				"version",
				"trigger",
				"steps",
				"allowed_tools",
				"instructions",
				"gate",
				"origin",
			];
			const fromFile: Record<string, unknown> = { args };
			for (const k of manifestKeys) fromFile[k] = parsedManifest[k];
			// Frontmatter cannot express object steps (the parser
			// only reads string values / string lists): the parsed
			// manifest defaults steps to follow-skill-instructions,
			// while the TS manifest names the real planner action
			// (WEATHER_NEWS / MEDIA_CONTROL). Compare everything
			// else from the file, and assert the real steps from
			// the TS manifest directly (previous test).
			fromFile.steps = STARTER_SKILLS[50 + i].manifest.steps;
			expect(fromFile).toEqual(
				JSON.parse(JSON.stringify(STARTER_SKILLS[50 + i].manifest)),
			);
		}
	});
});

describe("C-T13 migration 0037 SQL matches STARTER_SKILLS[52..55] + SKILL.md files match + saved-routines 1.1.0 UPDATE", () => {
	const SQL37 = readFileSync(
		new URL("../d1/migrations/0037_skills_p1.sql", import.meta.url),
		"utf8",
	);
	const WAVE5 = [
		"navigation",
		"image-generation",
		"translation",
		"smart-home",
	] as const;
	const REAL_STEPS: Record<string, string> = {
		navigation: "NAVIGATE_MAPS",
		"image-generation": "GENERATE_IMAGE",
		translation: "TRANSLATE",
		"smart-home": "SMART_HOME",
	};

	function parseSqlRows(): Array<Record<string, unknown>> {
		const rows: Array<Record<string, unknown>> = [];
		const re =
			/^INSERT INTO skill_catalog \(id, name, description, manifest, category, tier, created_at\) VALUES \('((?:[^']|'')*)', '((?:[^']|'')*)', '((?:[^']|'')*)', '((?:[^']|'')*)', '((?:[^']|'')*)', '((?:[^']|'')*)', (\d+)\) ON CONFLICT\(id\) DO NOTHING;$/;
		for (const line of SQL37.split("\n")) {
			const m = re.exec(line);
			if (!m) continue;
			const unesc = (s: string) => s.replaceAll("''", "'");
			rows.push({
				id: unesc(m[1]),
				name: unesc(m[2]),
				description: unesc(m[3]),
				manifest: JSON.parse(unesc(m[4])) as Record<string, unknown>,
				category: unesc(m[5]),
				tier: unesc(m[6]),
				created_at: Number(m[7]),
			});
		}
		return rows;
	}

	// The SKILL.md frontmatter parser only reads string values / string
	// lists, so it cannot express object steps. The parsed SKILL.md
	// manifest therefore defaults steps to follow-skill-instructions,
	// while the TS manifest names the real action. Compare every other
	// manifest key from the file and assert the real steps from the TS
	// manifest directly. The phone installs from the D1 row (migration
	// SQL manifest), not from SKILL.md, so this affects nothing at runtime.
	function expectSkillMdMatches(
		name: string,
		starterIndex: number,
		realStep: string,
	) {
		const md = readFileSync(
			new URL(`../skills/${name}/SKILL.md`, import.meta.url),
			"utf8",
		);
		const parsed = parseAnthropicSkillMd(md);
		expect(parsed.ok).toBe(true);
		if (!parsed.ok) return;
		const parsedManifest = parsed.manifest as Record<string, unknown>;
		const args = JSON.parse(
			readFileSync(
				new URL(`../skills/${name}/args.json`, import.meta.url),
				"utf8",
			),
		) as Record<string, unknown>;
		const manifestKeys = [
			"format",
			"name",
			"description",
			"version",
			"trigger",
			"allowed_tools",
			"instructions",
			"gate",
			"origin",
		];
		const fromFile: Record<string, unknown> = { args };
		for (const k of manifestKeys) fromFile[k] = parsedManifest[k];
		const tsManifest = JSON.parse(
			JSON.stringify(STARTER_SKILLS[starterIndex].manifest),
		) as Record<string, unknown>;
		const { steps: _tsSteps, ...tsWithoutSteps } = tsManifest;
		expect(fromFile).toEqual(tsWithoutSteps);
		expect(tsManifest.steps).toEqual([{ action: realStep }]);
	}

	it("adds only rows (no CREATE TABLE) + the saved-routines UPDATE, and records itself", () => {
		expect(SQL37).not.toContain("CREATE TABLE");
		expect(SQL37.match(/INSERT INTO skill_catalog /g)).toHaveLength(4);
		expect(SQL37).toContain(
			"INSERT OR IGNORE INTO d1_migrations (name, applied_at) VALUES ('0037_skills_p1.sql'",
		);
		expect(SQL37).toContain("UPDATE skill_catalog SET description = ");
		expect(SQL37).toContain("WHERE id = 'cat-saved-routines';");
	});

	it("is non-destructive: no DROP TABLE / TRUNCATE / DELETE FROM", () => {
		const code = SQL37.replace(/--[^\n]*/g, "");
		expect(code).not.toMatch(/DROP\s+TABLE/i);
		expect(code).not.toMatch(/TRUNCATE/i);
		expect(code).not.toMatch(/DELETE\s+FROM/i);
	});

	it("the 4 SQL seed rows equal STARTER_SKILLS[52..55] field for field", () => {
		const rows = parseSqlRows();
		expect(rows).toHaveLength(4);
		expect(rows.map((r) => r.id)).toEqual(
			STARTER_SKILLS.slice(52, 56).map((s) => s.id),
		);
		rows.forEach((row, i) => {
			const s = STARTER_SKILLS[52 + i];
			expect(row.name).toBe(s.name);
			expect(s.description).toContain("NOT for"); // 0047 supersedes seed description
			expect(row.category).toBe(s.category);
			expect(row.tier).toBe(s.tier);
			expect(row.created_at).toBe(seedCreatedAt(52 + i));
			expect(stripDescVer(row.manifest)).toEqual(stripDescVer(s.manifest));
		});
	});

	it("each 0037 SKILL.md + args.json equals its STARTER_SKILLS manifest (except steps)", () => {
		for (let i = 0; i < WAVE5.length; i++) {
			expectSkillMdMatches(WAVE5[i], 52 + i, REAL_STEPS[WAVE5[i]]);
		}
	});

	it("the saved-routines SKILL.md + args.json equals its STARTER_SKILLS manifest (except steps)", () => {
		const srIndex = STARTER_SKILLS.findIndex(
			(s) => s.id === "cat-saved-routines",
		);
		expect(srIndex).toBeGreaterThanOrEqual(0);
		expectSkillMdMatches("saved-routines", srIndex, "ROUTINE");
	});

	it("the cat-saved-routines UPDATE carries the 1.1.0 STARTER_SKILLS manifest", () => {
		const re =
			/^UPDATE skill_catalog SET description = '((?:[^']|'')*)', manifest = '((?:[^']|'')*)' WHERE id = 'cat-saved-routines';$/;
		const line = SQL37.split("\n").find((l) =>
			l.startsWith("UPDATE skill_catalog SET"),
		);
		expect(line).toBeDefined();
		const m = re.exec(line!);
		expect(m).not.toBeNull();
		const unesc = (s: string) => s.replaceAll("''", "'");
		const sr = STARTER_SKILLS.find((s) => s.id === "cat-saved-routines")!;
		expect(sr.description).toContain("NOT for");
		expect(stripDescVer(JSON.parse(unesc(m![2])))).toEqual(stripDescVer(sr.manifest));
		// The 1.1.0 upgrade: real ROUTINE executor, time/location/event
		// triggers, exact-time alarms — the old playbook-only claims are gone.
		const manifest = sr.manifest as Record<string, unknown>;
		expect(manifest.version).toBe("1.1.1"); // 0047 bump
		expect(manifest.steps).toEqual([{ action: "ROUTINE" }]);
		expect(JSON.stringify(manifest)).toContain("exact alarms");
		expect(JSON.stringify(manifest)).not.toContain(
			"not exact-time alarms on their own",
		);
	});
});
describe("C-T14 migration 0039 SQL matches STARTER_SKILLS[56..58] + SKILL.md files match", () => {
	const SQL39 = readFileSync(
		new URL("../d1/migrations/0039_skills_n8_n9_n10.sql", import.meta.url),
		"utf8",
	);
	const P2 = ["expense-tracker", "data-analysis", "contacts-relationships"] as const;

	function parseSqlRows(): Array<Record<string, unknown>> {
		const rows: Array<Record<string, unknown>> = [];
		const re =
			/^INSERT INTO skill_catalog \(id, name, description, manifest, category, tier, created_at\) VALUES \('((?:[^']|'')*)', '((?:[^']|'')*)', '((?:[^']|'')*)', '((?:[^']|'')*)', '((?:[^']|'')*)', '((?:[^']|'')*)', (\d+)\) ON CONFLICT\(id\) DO NOTHING;$/;
		for (const line of SQL39.split("\n")) {
			const m = re.exec(line);
			if (!m) continue;
			const unesc = (s: string) => s.replaceAll("''", "'");
			rows.push({
				id: unesc(m[1]),
				name: unesc(m[2]),
				description: unesc(m[3]),
				manifest: JSON.parse(unesc(m[4])) as Record<string, unknown>,
				category: unesc(m[5]),
				tier: unesc(m[6]),
				created_at: Number(m[7]),
			});
		}
		return rows;
	}

	it("adds only rows (no CREATE TABLE — the tables are 0018's job) + records itself", () => {
		expect(SQL39).not.toContain("CREATE TABLE");
		expect(SQL39.match(/INSERT INTO skill_catalog /g)).toHaveLength(3);
		expect(SQL39).toContain(
			"INSERT OR IGNORE INTO d1_migrations (name, applied_at) VALUES ('0039_skills_n8_n9_n10.sql'",
		);
	});

	it("is non-destructive: no DROP TABLE / TRUNCATE / DELETE FROM", () => {
		const code = SQL39.replace(/--[^\n]*/g, "");
		expect(code).not.toMatch(/DROP\s+TABLE/i);
		expect(code).not.toMatch(/TRUNCATE/i);
		expect(code).not.toMatch(/DELETE\s+FROM/i);
	});

	it("the 3 SQL seed rows equal STARTER_SKILLS[56..58] field for field", () => {
		const rows = parseSqlRows();
		expect(rows).toHaveLength(3);
		expect(rows.map((r) => r.id)).toEqual(
			STARTER_SKILLS.slice(56, 59).map((s) => s.id),
		);
		rows.forEach((row, i) => {
			const s = STARTER_SKILLS[56 + i];
			expect(row.name).toBe(s.name);
			expect(s.description).toContain("NOT for"); // 0047 supersedes seed description
			expect(row.category).toBe(s.category);
			expect(row.tier).toBe(s.tier);
			expect(row.created_at).toBe(seedCreatedAt(56 + i));
			expect(stripDescVer(row.manifest)).toEqual(stripDescVer(s.manifest));
		});
	});

	it("all three P2 skills are free with gate none (seedable on Free)", () => {
		for (const s of STARTER_SKILLS.slice(56, 59)) {
			expect(s.tier).toBe("free");
			expect(s.manifest.gate).toBe("none");
		}
		expect(STARTER_SKILLS[56].manifest.steps).toEqual([
			{ action: "EXPENSE_TRACKER" },
		]);
		expect(STARTER_SKILLS[57].manifest.steps).toEqual([
			{ action: "ANALYSE_DATA" },
		]);
		expect(STARTER_SKILLS[58].manifest.steps).toEqual([
			{ action: "CONTACTS" },
		]);
	});

	it("each P2 SKILL.md + args.json equals its STARTER_SKILLS manifest (steps excepted)", () => {
		for (let i = 0; i < P2.length; i++) {
			const name = P2[i];
			const md = readFileSync(
				new URL(`../skills/${name}/SKILL.md`, import.meta.url),
				"utf8",
			);
			const parsed = parseAnthropicSkillMd(md);
			expect(parsed.ok).toBe(true);
			if (!parsed.ok) continue;
			const parsedManifest = parsed.manifest as Record<string, unknown>;
			const args = JSON.parse(
				readFileSync(
					new URL(`../skills/${name}/args.json`, import.meta.url),
					"utf8",
				),
			) as Record<string, unknown>;
			// category + tier are StarterSkill fields, not manifest fields:
			// compare only the manifest keys (+ the sidecar args).
			const manifestKeys = [
				"format",
				"name",
				"description",
				"version",
				"trigger",
				"steps",
				"allowed_tools",
				"instructions",
				"gate",
				"origin",
			];
			const fromFile: Record<string, unknown> = { args };
			for (const k of manifestKeys) fromFile[k] = parsedManifest[k];
			// Frontmatter cannot express object steps (the parser
			// only reads string values / string lists): the parsed
			// manifest defaults steps to follow-skill-instructions,
			// while the TS manifest names the real planner action
			// (EXPENSE_TRACKER / ANALYSE_DATA / CONTACTS). Compare everything
			// else from the file, and assert the real steps from
			// the TS manifest directly (previous test).
			fromFile.steps = STARTER_SKILLS[56 + i].manifest.steps;
			expect(fromFile).toEqual(
				JSON.parse(JSON.stringify(STARTER_SKILLS[56 + i].manifest)),
			);
		}
	});
});
describe("C-T15 migration 0040 SQL matches STARTER_SKILLS[59..60] + SKILL.md files match", () => {
	const SQL40 = readFileSync(
		new URL("../d1/migrations/0040_skills_n11_n12.sql", import.meta.url),
		"utf8",
	);
	const P3 = ["package-tracking", "podcasts-audiobooks"] as const;

	function parseSqlRows(): Array<Record<string, unknown>> {
		const rows: Array<Record<string, unknown>> = [];
		const re =
			/^INSERT INTO skill_catalog \(id, name, description, manifest, category, tier, created_at\) VALUES \('((?:[^']|'')*)', '((?:[^']|'')*)', '((?:[^']|'')*)', '((?:[^']|'')*)', '((?:[^']|'')*)', '((?:[^']|'')*)', (\d+)\) ON CONFLICT\(id\) DO NOTHING;$/;
		for (const line of SQL40.split("\n")) {
			const m = re.exec(line);
			if (!m) continue;
			const unesc = (s: string) => s.replaceAll("''", "'");
			rows.push({
				id: unesc(m[1]),
				name: unesc(m[2]),
				description: unesc(m[3]),
				manifest: JSON.parse(unesc(m[4])) as Record<string, unknown>,
				category: unesc(m[5]),
				tier: unesc(m[6]),
				created_at: Number(m[7]),
			});
		}
		return rows;
	}

	it("adds only rows (no CREATE TABLE — the tables are 0018's job) + records itself", () => {
		expect(SQL40).not.toContain("CREATE TABLE");
		expect(SQL40.match(/INSERT INTO skill_catalog /g)).toHaveLength(2);
		expect(SQL40).toContain(
			"INSERT OR IGNORE INTO d1_migrations (name, applied_at) VALUES ('0040_skills_n11_n12.sql'",
		);
	});

	it("is non-destructive: no DROP TABLE / TRUNCATE / DELETE FROM", () => {
		const code = SQL40.replace(/--[^\n]*/g, "");
		expect(code).not.toMatch(/DROP\s+TABLE/i);
		expect(code).not.toMatch(/TRUNCATE/i);
		expect(code).not.toMatch(/DELETE\s+FROM/i);
	});

	it("the 2 SQL seed rows equal STARTER_SKILLS[59..60] field for field", () => {
		const rows = parseSqlRows();
		expect(rows).toHaveLength(2);
		expect(rows.map((r) => r.id)).toEqual(
			STARTER_SKILLS.slice(59, 61).map((s) => s.id),
		);
		rows.forEach((row, i) => {
			const s = STARTER_SKILLS[59 + i];
			expect(row.name).toBe(s.name);
			expect(s.description).toContain("NOT for"); // 0047 supersedes seed description
			expect(row.category).toBe(s.category);
			expect(row.tier).toBe(s.tier);
			expect(row.created_at).toBe(seedCreatedAt(59 + i));
			expect(stripDescVer(row.manifest)).toEqual(stripDescVer(s.manifest));
		});
	});

	it("both P3 skills are free with gate none (seedable on Free)", () => {
		for (const s of STARTER_SKILLS.slice(59, 61)) {
			expect(s.tier).toBe("free");
			expect(s.manifest.gate).toBe("none");
		}
		expect(STARTER_SKILLS[59].manifest.steps).toEqual([
			{ action: "PACKAGE_TRACKING" },
		]);
		expect(STARTER_SKILLS[60].manifest.steps).toEqual([
			{ action: "PODCAST_PLAY" },
		]);
	});

	it("each P3 SKILL.md + args.json equals its STARTER_SKILLS manifest (steps excepted)", () => {
		for (let i = 0; i < P3.length; i++) {
			const name = P3[i];
			const md = readFileSync(
				new URL(`../skills/${name}/SKILL.md`, import.meta.url),
				"utf8",
			);
			const parsed = parseAnthropicSkillMd(md);
			expect(parsed.ok).toBe(true);
			if (!parsed.ok) continue;
			const parsedManifest = parsed.manifest as Record<string, unknown>;
			const args = JSON.parse(
				readFileSync(
					new URL(`../skills/${name}/args.json`, import.meta.url),
					"utf8",
				),
			) as Record<string, unknown>;
			// category + tier are StarterSkill fields, not manifest fields:
			// compare only the manifest keys (+ the sidecar args).
			const manifestKeys = [
				"format",
				"name",
				"description",
				"version",
				"trigger",
				"steps",
				"allowed_tools",
				"instructions",
				"gate",
				"origin",
			];
			const fromFile: Record<string, unknown> = { args };
			for (const k of manifestKeys) fromFile[k] = parsedManifest[k];
			// Frontmatter cannot express object steps (the parser
			// only reads string values / string lists): the parsed
			// manifest defaults steps to follow-skill-instructions,
			// while the TS manifest names the real planner action
			// (PACKAGE_TRACKING / PODCAST_PLAY). Compare everything
			// else from the file, and assert the real steps from
			// the TS manifest directly (previous test).
			fromFile.steps = STARTER_SKILLS[59 + i].manifest.steps;
			expect(fromFile).toEqual(
				JSON.parse(JSON.stringify(STARTER_SKILLS[59 + i].manifest)),
			);
		}
	});
});
describe("C-T16 migration 0041 (hub v52 superpowers writing-skills): 12 x 0018 UPDATEs + playbooks", () => {
	const SQL41 = readFileSync(
		new URL("../d1/migrations/0041_superpowers_hub52.sql", import.meta.url),
		"utf8",
	);
	const V52 = STARTER_SKILLS.slice(0, 12);

	function parseUpdates(): Array<{
		id: string;
		description: string;
		manifest: Record<string, unknown>;
	}> {
		const rows: Array<{
			id: string;
			description: string;
			manifest: Record<string, unknown>;
		}> = [];
		const re =
			/^UPDATE skill_catalog SET description = '((?:[^']|'')*)', manifest = '((?:[^']|'')*)' WHERE id = '(cat-[a-z0-9-]+)';$/;
		const unesc = (s: string) => s.replaceAll("''", "'");
		for (const line of SQL41.split("\n")) {
			const m = re.exec(line);
			if (!m) continue;
			rows.push({
				description: unesc(m[1]),
				manifest: JSON.parse(unesc(m[2])) as Record<string, unknown>,
				id: m[3],
			});
		}
		return rows;
	}

	it("updates only rows (no CREATE TABLE / INSERT) + records itself", () => {
		expect(SQL41).not.toContain("CREATE TABLE");
		expect(SQL41).not.toMatch(/INSERT INTO skill_catalog /);
		expect(SQL41.match(/^UPDATE skill_catalog SET/gm)).toHaveLength(12);
		expect(SQL41).toContain(
			"INSERT OR IGNORE INTO d1_migrations (name, applied_at) VALUES ('0041_superpowers_hub52.sql'",
		);
	});

	it("is non-destructive: no DROP TABLE / TRUNCATE / DELETE FROM", () => {
		const code = SQL41.replace(/--[^\n]*/g, "");
		expect(code).not.toMatch(/DROP\s+TABLE/i);
		expect(code).not.toMatch(/TRUNCATE/i);
		expect(code).not.toMatch(/DELETE\s+FROM/i);
	});

	it("the 12 UPDATEs are the 0041 ids (top-10 contents superseded by 0045)", () => {
		const rows = parseUpdates();
		expect(rows).toHaveLength(12);
		expect(rows.map((r) => r.id)).toEqual(V52.map((s) => s.id));
		// Hub v56: STARTER_SKILLS[0..9] carry Hinglish trigger +
		// NOT-for descriptions at 1.0.2 (migration 0045, asserted
		// in hub-v56.test.ts); [10..11] still match 0041 exactly.
		rows.slice(10).forEach((row, i) => {
			const s = V52[10 + i];
			expect(s.description).toContain("NOT for"); // 0047 supersedes seed description
expect(stripDescVer(row.manifest)).toEqual(stripDescVer(s.manifest));
		});
	});

	it("every edited skill is version 1.0.1 (visible to installed users)", () => {
		const rows = parseUpdates();
		for (const row of rows) {
			expect(row.manifest.version).toBe("1.0.1");
		}
		V52.slice(0, 10).forEach((s) => {
			expect(s.manifest.version).toBe("1.0.2");
		});
		V52.slice(10).forEach((s) => {
			expect(s.manifest.version).toBe("1.0.2"); // 0047 bump
		});
	});

	it("every edited description is trigger-only (Use when…, no summary lead)", () => {
		for (const s of V52) {
			const d = s.description;
			// Trigger-only: the description starts with the trigger and
			// no sentence precedes the first "Use when"/"Use after".
			expect(d.startsWith("Use when") || d.startsWith("Use after")).toBe(
				true,
			);
			// No workflow summary before the trigger: the text before
			// "Use when"/"Use after" must be empty.
			const before = d.split(/Use (?:when|after)/)[0];
			expect(before).toBe("");
			// The row description and the manifest description agree.
			expect(s.manifest.description).toBe(d);
		}
	});

	it("each 0041 SKILL.md + args.json equals its STARTER_SKILLS manifest", () => {
		for (let i = 0; i < V52.length; i++) {
			const name = V52[i].name;
			const md = readFileSync(
				new URL(`../skills/${name}/SKILL.md`, import.meta.url),
				"utf8",
			);
			const parsed = parseAnthropicSkillMd(md);
			expect(parsed.ok).toBe(true);
			if (!parsed.ok) continue;
			const parsedManifest = parsed.manifest as Record<string, unknown>;
			const args = JSON.parse(
				readFileSync(
					new URL(`../skills/${name}/args.json`, import.meta.url),
					"utf8",
				),
			) as Record<string, unknown>;
			// category + tier are StarterSkill fields, not manifest fields:
			// compare only the manifest keys (+ the sidecar args). The
			// 0041 files carry version + trigger in frontmatter (the
			// parser keeps unknown keys), so unlike C-T13 no key is
			// excepted here — steps default to the
			// follow-skill-instructions pointer, which is what the
			// TS manifest has for all 12.
			const manifestKeys = [
				"format",
				"name",
				"description",
				"version",
				"trigger",
				"steps",
				"allowed_tools",
				"instructions",
				"gate",
				"origin",
			];
			const fromFile: Record<string, unknown> = { args };
			for (const k of manifestKeys) fromFile[k] = parsedManifest[k];
			expect(fromFile).toEqual(
				JSON.parse(JSON.stringify(V52[i].manifest)),
			);
		}
	});

	it("no catalogue skill is manifest-only anymore: all 72 have SKILL.md + args.json", () => {
		for (const s of STARTER_SKILLS) {
			expect(
				existsSync(
					new URL(`../skills/${s.name}/SKILL.md`, import.meta.url),
				),
			).toBe(true);
			expect(
				existsSync(
					new URL(`../skills/${s.name}/args.json`, import.meta.url),
				),
			).toBe(true);
		}
	});

	it("auto-bump verdict: admin edit fires it, the seed path never does", async () => {
		// Hub v44 auto-bump, re-verified on a v52 skill (S3-3 covers
		// the cases in hub-v44.test.ts; this pins the v52 behaviour
		// and the seed-path gap that makes the explicit 1.0.1 in
		// migration 0041 necessary).
		const db = new FakeD1();
		await seedTenant(db, { id: "t-pro", plan: "pro" });
		await seedCatalogSkills(db);
		const stored = await getCatalogSkill(db, "cat-email-management");
		expect(stored).not.toBeNull();
		expect(parseCatalogManifest(stored!)?.version).toBe("1.0.2");
		// (a) Admin edit, same version + changed content -> bump fires.
		const edited = {
			...parseCatalogManifest(stored!)!,
			description: "Use when the user asks about an email (edited).",
		};
		const res = await updateCatalogSkill(db, {
			skillId: "cat-email-management",
			manifest: edited,
		});
		expect(res.ok).toBe(true);
		if (!res.ok) return;
		expect(res.version).toBe("1.0.3");
		expect(res.version_bumped).toBe(true);
		// (b) Seed re-insert with a different manifest is a no-op
		// (ON CONFLICT DO NOTHING): the seed path never bumps, so a
		// catalogue edit shipped by migration must carry its version
		// in the SQL — which is exactly what 0041 does (1.0.1).
		await insertCatalogSkill(db, {
			id: "cat-email-management",
			name: "email-management",
			description: "Seed-path description that must NOT land.",
			manifest: JSON.stringify({
				...parseCatalogManifest(stored!)!,
				version: "9.9.9",
			}),
			category: "communication",
			tier: "free",
			created_at: seedCreatedAt(0),
		});
		const after = await getCatalogSkill(db, "cat-email-management");
		expect(parseCatalogManifest(after!)?.version).toBe("1.0.3");
		expect(after!.description).not.toBe(
			"Seed-path description that must NOT land.",
		);
	});
});
describe("C-T17 migration 0043 Cafe 1 SQL matches STARTER_SKILLS[61..64] + playbooks", () => {
	const SQL43 = readFileSync(
		new URL("../d1/migrations/0043_cafe1_skills.sql", import.meta.url),
		"utf8",
	);
	const CAFE = [
		"cafe-intake",
		"cafe-tracker",
		"certificates-edistrict",
		"scholarship-apply",
	] as const;

	it("adds only rows + records itself, non-destructive", () => {
		expect(SQL43).not.toContain("CREATE TABLE");
		expect(SQL43.match(/INSERT INTO skill_catalog /g)).toHaveLength(4);
		expect(SQL43).toContain(
			"INSERT OR IGNORE INTO d1_migrations (name, applied_at) VALUES ('0043_cafe1_skills.sql'",
		);
		const code = SQL43.replace(/--[^\n]*/g, "");
		expect(code).not.toMatch(/DROP\s+TABLE/i);
		expect(code).not.toMatch(/DELETE\s+FROM/i);
	});

	it("the 4 SQL rows equal STARTER_SKILLS[61..64], all free civic core", () => {
		const re =
			/^INSERT INTO skill_catalog \(id, name, description, manifest, category, tier, created_at\) VALUES \('((?:[^']|'')*)', '((?:[^']|'')*)', '((?:[^']|'')*)', '((?:[^']|'')*)', '((?:[^']|'')*)', '((?:[^']|'')*)', (\d+)\) ON CONFLICT\(id\) DO NOTHING;$/;
		const rows = SQL43.split("\n")
			.map((line) => re.exec(line))
			.filter((m) => m !== null)
			.map((m) => {
				const unesc = (s: string) => s.replaceAll("''", "'");
				return {
					id: unesc(m![1]),
					name: unesc(m![2]),
					description: unesc(m![3]),
					manifest: JSON.parse(unesc(m![4])),
					category: unesc(m![5]),
					tier: unesc(m![6]),
					created_at: Number(m![7]),
				};
			});
		expect(rows).toHaveLength(4);
		rows.forEach((row, i) => {
			const s = STARTER_SKILLS[61 + i];
			expect(row.id).toBe(s.id);
			expect(row.name).toBe(s.name);
			expect(s.description).toContain("NOT for"); // 0047 supersedes seed description
			expect(row.category).toBe("civic");
			expect(row.tier).toBe("free");
			expect(row.created_at).toBe(seedCreatedAt(61 + i));
			expect(stripDescVer(row.manifest)).toEqual(stripDescVer(s.manifest));
			expect(s.manifest.steps).toEqual([{ action: "CAFE" }]);
		});
		expect(STARTER_SKILLS[61].manifest.gate).toBe("approval");
		expect(STARTER_SKILLS[62].manifest.gate).toBe("confirm");
	});

	it("each Cafe SKILL.md + args.json equals its manifest (steps excepted)", () => {
		for (let i = 0; i < CAFE.length; i++) {
			const name = CAFE[i];
			const md = readFileSync(
				new URL(`../skills/${name}/SKILL.md`, import.meta.url),
				"utf8",
			);
			const parsed = parseAnthropicSkillMd(md);
			expect(parsed.ok).toBe(true);
			if (!parsed.ok) continue;
			const parsedManifest = parsed.manifest as Record<string, unknown>;
			const args = JSON.parse(
				readFileSync(
					new URL(`../skills/${name}/args.json`, import.meta.url),
					"utf8",
				),
			) as Record<string, unknown>;
			const manifestKeys = [
				"format", "name", "description", "version", "trigger",
				"steps", "allowed_tools", "instructions", "gate", "origin",
			];
			const fromFile: Record<string, unknown> = { args };
			for (const k of manifestKeys) fromFile[k] = parsedManifest[k];
			fromFile.steps = STARTER_SKILLS[61 + i].manifest.steps;
			expect(fromFile).toEqual(
				JSON.parse(JSON.stringify(STARTER_SKILLS[61 + i].manifest)),
			);
		}
	});
});

describe("C-T18 migration 0044 SQL matches STARTER_SKILLS[65..68] + SKILL.md files match", () => {
	const SQL44 = readFileSync(
		new URL("../d1/migrations/0044_common_services_skills.sql", import.meta.url),
		"utf8",
	);
	const CS = [
		"train-enquiry",
		"vehicle-details",
		"bills-recharge",
		"roz-marra-lookup",
	] as const;

	function parseSqlRows(): Array<Record<string, unknown>> {
		const rows: Array<Record<string, unknown>> = [];
		const re =
			/^INSERT INTO skill_catalog \(id, name, description, manifest, category, tier, created_at\) VALUES \('((?:[^']|'')*)', '((?:[^']|'')*)', '((?:[^']|'')*)', '((?:[^']|'')*)', '((?:[^']|'')*)', '((?:[^']|'')*)', (\d+)\) ON CONFLICT\(id\) DO NOTHING;$/;
		for (const line of SQL44.split("\n")) {
			const m = re.exec(line);
			if (!m) continue;
			const unesc = (s: string) => s.replaceAll("''", "'");
			rows.push({
				id: unesc(m[1]),
				name: unesc(m[2]),
				description: unesc(m[3]),
				manifest: JSON.parse(unesc(m[4])) as Record<string, unknown>,
				category: unesc(m[5]),
				tier: unesc(m[6]),
				created_at: Number(m[7]),
			});
		}
		return rows;
	}

	it("adds only rows (no CREATE TABLE) + records itself", () => {
		expect(SQL44).not.toContain("CREATE TABLE");
		expect(SQL44.match(/INSERT INTO skill_catalog /g)).toHaveLength(4);
		expect(SQL44).toContain(
			"INSERT OR IGNORE INTO d1_migrations (name, applied_at) VALUES ('0044_common_services_skills.sql'",
		);
	});

	it("is non-destructive: no DROP TABLE / TRUNCATE / DELETE FROM", () => {
		const code = SQL44.replace(/--[^\n]*/g, "");
		expect(code).not.toMatch(/DROP\s+TABLE/i);
		expect(code).not.toMatch(/TRUNCATE/i);
		expect(code).not.toMatch(/DELETE\s+FROM/i);
	});

	it("the 4 SQL seed rows equal STARTER_SKILLS[65..68] field for field", () => {
		const rows = parseSqlRows();
		expect(rows).toHaveLength(4);
		expect(rows.map((r) => r.id)).toEqual(
			STARTER_SKILLS.slice(65, 69).map((s) => s.id),
		);
		rows.forEach((row, i) => {
			const s = STARTER_SKILLS[65 + i];
			expect(row.name).toBe(s.name);
			expect(s.description).toContain("NOT for"); // 0047 supersedes seed description
			expect(row.category).toBe(s.category);
			expect(row.tier).toBe(s.tier);
			expect(row.created_at).toBe(seedCreatedAt(65 + i));
			expect(stripDescVer(row.manifest)).toEqual(stripDescVer(s.manifest));
		});
	});

	it("all four common-services skills are free, gate none, COMMON_SERVICE steps", () => {
		for (const s of STARTER_SKILLS.slice(65, 69)) {
			expect(s.tier).toBe("free");
			expect(s.manifest.gate).toBe("none");
			expect(s.manifest.steps).toEqual([{ action: "COMMON_SERVICE" }]);
			expect(s.manifest.allowed_tools).toEqual(["COMMON_SERVICE"]);
		}
	});

	it("each SKILL.md + args.json equals its STARTER_SKILLS manifest (steps excepted)", () => {
		for (let i = 0; i < CS.length; i++) {
			const name = CS[i];
			const md = readFileSync(
				new URL(`../skills/${name}/SKILL.md`, import.meta.url),
				"utf8",
			);
			const parsed = parseAnthropicSkillMd(md);
			expect(parsed.ok).toBe(true);
			if (!parsed.ok) continue;
			const parsedManifest = parsed.manifest as Record<string, unknown>;
			const args = JSON.parse(
				readFileSync(
					new URL(`../skills/${name}/args.json`, import.meta.url),
					"utf8",
				),
			) as Record<string, unknown>;
			const manifestKeys = [
				"format",
				"name",
				"description",
				"version",
				"trigger",
				"steps",
				"allowed_tools",
				"instructions",
				"gate",
				"origin",
			];
			const fromFile: Record<string, unknown> = { args };
			for (const k of manifestKeys) fromFile[k] = parsedManifest[k];
			fromFile.steps = STARTER_SKILLS[65 + i].manifest.steps;
			expect(fromFile).toEqual(
				JSON.parse(JSON.stringify(STARTER_SKILLS[65 + i].manifest)),
			);
		}
	});
});

describe("C-T19 migration 0053 Cafe2+booking SQL matches STARTER_SKILLS[69..70] + playbooks", () => {
	const SQL53 = readFileSync(
		new URL("../d1/migrations/0053_cafe2_booking_skills.sql", import.meta.url),
		"utf8",
	);
	const NAMES = ["cafe-central", "booking-prepare"] as const;

	it("adds only 2 rows, records itself, non-destructive", () => {
		expect(SQL53).not.toContain("CREATE TABLE");
		expect(SQL53.match(/INSERT INTO skill_catalog /g)).toHaveLength(2);
		expect(SQL53).toContain(
			"INSERT OR IGNORE INTO d1_migrations (name, applied_at) VALUES ('0053_cafe2_booking_skills.sql'",
		);
		const code = SQL53.replace(/--[^\n]*/g, "");
		expect(code).not.toMatch(/DROP\s+TABLE|TRUNCATE|DELETE\s+FROM/i);
	});

	it("both free; cafe-central CAFE approval, booking-prepare COMMON_SERVICE none", () => {
		const [cafe, booking] = STARTER_SKILLS.slice(69, 72);
		expect(cafe.id).toBe("cat-cafe-central");
		expect(booking.id).toBe("cat-booking-prepare");
		for (const s of [cafe, booking]) expect(s.tier).toBe("free");
		expect(cafe.manifest.steps).toEqual([{ action: "CAFE" }]);
		expect(cafe.manifest.gate).toBe("approval");
		expect(booking.manifest.steps).toEqual([{ action: "COMMON_SERVICE" }]);
		expect(booking.manifest.gate).toBe("none");
	});

	it("SKILL.md + args.json equal manifests (steps excepted)", () => {
		for (let i = 0; i < NAMES.length; i++) {
			const name = NAMES[i];
			const md = readFileSync(
				new URL(`../skills/${name}/SKILL.md`, import.meta.url), "utf8");
			const parsed = parseAnthropicSkillMd(md);
			expect(parsed.ok).toBe(true);
			if (!parsed.ok) continue;
			const parsedManifest = parsed.manifest as Record<string, unknown>;
			const args = JSON.parse(readFileSync(
				new URL(`../skills/${name}/args.json`, import.meta.url), "utf8"));
			const fromFile: Record<string, unknown> = { args };
			for (const k of ["format","name","description","version","trigger",
				"steps","allowed_tools","instructions","gate","origin"]) {
				fromFile[k] = parsedManifest[k];
			}
			fromFile.steps = STARTER_SKILLS[69 + i].manifest.steps;
			expect(fromFile).toEqual(
				JSON.parse(JSON.stringify(STARTER_SKILLS[69 + i].manifest)));
		}
	});
});
