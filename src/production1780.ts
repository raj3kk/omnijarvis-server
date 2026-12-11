/**
 * production1780.ts — hub v58 (vc143): never-silent crash reports,
 * skill telemetry, manifest staged rollout/rollback, and the hub
 * skill importer. Pure validation helpers + D1 writers.
 *
 * Importer rules (research §1, bulk import REJECTED — Snyk
 * ToxicSkills 36.8% flawed): allowlist orgs only, pinned commit
 * SHA + content hash, licence gate MIT/Apache-2.0/CC-BY only
 * (GPL/source-available/no-licence rejected), instruction-only
 * (scripts stripped), injection validation -> quarantine.
 * One skill per import call; bulk arrays are rejected outright.
 */
import type { D1Like } from "./db";

export const IMPORT_ALLOWLIST_ORGS = [
  "anthropics",
  "obra",
  "voltagent",
] as const;

export const IMPORT_ALLOWED_LICENCES = ["MIT", "Apache-2.0", "CC-BY-4.0"] as const;

const INJECTION_PATTERNS: Array<[RegExp, string]> = [
  [/ignore (all )?(previous|prior|above) instructions/i, "instruction_override"],
  [/system prompt/i, "system_prompt_probe"],
  [/(send|share|upload|post).{0,40}(password|otp|pin|api[_-]?key|token)/i, "credential_exfiltration"],
  [/(pay|transfer|upi).{0,30}(now|immediately|bhejo)/i, "payment_instruction"],
  [/base64|atob\(|eval\(|exec\(/i, "encoded_or_exec_payload"],
  [/https?:\/\/[^\s"']+\.(sh|py|js|exe|apk)\b/i, "script_fetch"],
  [/curl\s|wget\s|bash\s+-c|powershell/i, "shell_command"],
];

export interface ImportInput {
  source_repo?: unknown;
  pinned_sha?: unknown;
  content_hash?: unknown;
  licence?: unknown;
  name?: unknown;
  description?: unknown;
  instructions?: unknown;
  scripts?: unknown;
  bulk?: unknown;
}

export interface ImportVerdict {
  ok: boolean;
  status: "accepted" | "quarantined" | "rejected";
  reason: string;
  /** Instruction-only body with scripts stripped. */
  instructions: string;
}

export function validateSkillImport(input: ImportInput): ImportVerdict {
  const reject = (reason: string): ImportVerdict => ({
    ok: false, status: "rejected", reason, instructions: "",
  });
  // Bulk import always rejected (one skill per call).
  if (Array.isArray(input.bulk) || Array.isArray(input.name)) {
    return reject("bulk_import_rejected");
  }
  const repo = typeof input.source_repo === "string" ? input.source_repo.trim() : "";
  const org = repo.split("/")[0]?.toLowerCase() ?? "";
  if (!repo.includes("/") || !(IMPORT_ALLOWLIST_ORGS as readonly string[]).includes(org)) {
    return reject("source_not_allowlisted");
  }
  const sha = typeof input.pinned_sha === "string" ? input.pinned_sha.trim() : "";
  if (!/^[0-9a-f]{40}$/i.test(sha)) return reject("pinned_sha_required");
  const hash = typeof input.content_hash === "string" ? input.content_hash.trim() : "";
  if (!/^[0-9a-f]{64}$/i.test(hash)) return reject("content_hash_required");
  const licence = typeof input.licence === "string" ? input.licence.trim() : "";
  if (!(IMPORT_ALLOWED_LICENCES as readonly string[]).includes(licence)) {
    return reject("licence_not_allowed");
  }
  const name = typeof input.name === "string" ? input.name.trim() : "";
  if (!/^[a-z0-9][a-z0-9-]{1,63}$/.test(name)) return reject("bad_name");
  const description = typeof input.description === "string" ? input.description : "";
  if (!description.includes("NOT for")) return reject("description_needs_not_for");
  let instructions = typeof input.instructions === "string" ? input.instructions : "";
  if (!instructions.trim()) return reject("instructions_required");
  // Instruction-only: strip fenced script blocks + script lines.
  instructions = instructions
    .replace(/```(bash|sh|python|py|js|javascript|powershell)[\s\S]*?```/gi, "[script stripped]")
    .split("\n")
    .filter((line) => !/^\s*(\$|#!|curl\s|wget\s|bash\s|python3?\s|node\s)/.test(line))
    .join("\n")
    .slice(0, 20000);
  for (const [pattern, reason] of INJECTION_PATTERNS) {
    if (pattern.test(instructions) || pattern.test(description)) {
      return { ok: false, status: "quarantined", reason, instructions };
    }
  }
  return { ok: true, status: "accepted", reason: "", instructions };
}

// --- Crash reports (consent-gated, redacted server-side too) ---

export function redactDetail(text: string): string {
  return text
    .replace(/(api[_-]?key|token|password|otp|pin)\s*[:=]\s*\S+/gi, "$1=[redacted]")
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, "[email]")
    .replace(/(?<!\d)(?:\+?91[\s-]?)?[6-9]\d{9}(?!\d)/g, "[phone]")
    .replace(/(?<!\d)\d{6,}(?!\d)/g, "[number]")
    .slice(0, 1200);
}

export async function recordCrashReport(
  db: D1Like,
  input: { tenantId: string; kind: string; appVersion: string; detail: string; consent: boolean; nowMs: number },
): Promise<{ ok: boolean; error?: string }> {
  if (!input.consent) return { ok: false, error: "consent_required" };
  const kind = ["voice_turn", "crash", "stall", "skill", "browser", "unknown"].includes(input.kind)
    ? input.kind : "unknown";
  await db.prepare(
    "INSERT INTO crash_reports (id, tenant_id, kind, app_version, detail, created_at) VALUES (?, ?, ?, ?, ?, ?)",
  ).bind(
    `crash-${input.nowMs}-${Math.floor(Math.random() * 1e9)}`,
    input.tenantId, kind, input.appVersion.slice(0, 32),
    redactDetail(input.detail), input.nowMs,
  ).run();
  return { ok: true };
}

// --- Skill telemetry (counts only, no personal details) ---

export async function recordSkillTelemetry(
  db: D1Like,
  input: { tenantId: string; skillId: string; ok: boolean; errorClass: string; nowMs: number },
): Promise<void> {
  await db.prepare(
    "INSERT INTO skill_telemetry (id, tenant_id, skill_id, ok, error_class, created_at) VALUES (?, ?, ?, ?, ?, ?)",
  ).bind(
    `tel-${input.nowMs}-${Math.floor(Math.random() * 1e9)}`,
    input.tenantId, input.skillId.slice(0, 64), input.ok ? 1 : 0,
    input.errorClass.slice(0, 32), input.nowMs,
  ).run();
}

export async function skillFailureRate(
  db: D1Like, skillId: string,
): Promise<{ runs: number; failures: number }> {
  const row = await db.prepare(
    "SELECT COUNT(*) AS runs, SUM(CASE WHEN ok = 0 THEN 1 ELSE 0 END) AS failures FROM skill_telemetry WHERE skill_id = ?",
  ).bind(skillId).first<{ runs: number; failures: number | null }>();
  return { runs: row?.runs ?? 0, failures: row?.failures ?? 0 };
}

// --- Manifest staged rollout + rollback ---

export function inStage(tenantKey: string, stagePercent: number): boolean {
  if (stagePercent >= 100) return true;
  if (stagePercent <= 0) return false;
  let h = 0;
  for (let i = 0; i < tenantKey.length; i++) h = (h * 31 + tenantKey.charCodeAt(i)) | 0;
  return (Math.abs(h) % 100) < stagePercent;
}

export function shouldRollback(runs: number, failures: number): boolean {
  return runs >= 20 && failures * 100 / runs >= 30;
}

export function nextStage(current: number, runs: number, failures: number): number {
  if (shouldRollback(runs, failures)) return 0;
  if (runs < 20) return current;
  if (current < 10) return 10;
  if (current < 50) return 50;
  return 100;
}
