/**
 * sandbox.ts — hub v62 (vc154, C18): sandboxed code transform.
 * Phone user-approved declarative ops bhejta hai; hub unhe
 * ek band sandbox me chalata hai. Arbitrary JS eval kabhi
 * nahi — escape surface hi nahi hai (no eval, no Function,
 * no network, no secrets, no env). Timeout/step budget +
 * size cap har run par; personal data (phone/email/Aadhaar/
 * PAN/card/OTP jaisa) server-side bhi reject; audit log me
 * sirf sizes/op-count, content kabhi nahi.
 */
import type { D1Like } from "./db";

export const MAX_CODE_CHARS = 8_000;
export const MAX_INPUT_CHARS = 20_000;
export const MAX_OUTPUT_CHARS = 20_000;
export const MAX_OPS = 20;
export const SANDBOX_TIMEOUT_MS = 2_000;

export const ALLOWED_OPS = new Set([
  "trim", "upper", "lower", "title", "replace", "split_join",
  "lines_sort", "lines_unique", "lines_count", "word_count",
  "sum_numbers", "extract_numbers", "mask_sensitive", "template",
]);

const BANNED = [
  "eval", "function", "fetch", "process", "require", "import",
  "globalthis", "constructor", "__proto__", "prototype", "deno", "bun",
];

const PHONE_RE = /(?<!\d)(?:\+?91[\s-]?)?[6-9]\d{9}(?!\d)/;
const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/;
const AADHAAR_RE = /(?<!\d)\d{4}[\s-]\d{4}[\s-]\d{4}(?!\d)/;
const PAN_RE = /\b[A-Z]{5}\d{4}[A-Z]\b/;
const CARD_RE = /(?<!\d)(?:\d[\s-]?){15}\d(?!\d)/;
const OTP_RE = /\b(otp|code|pin)\D{0,12}\d{4,8}\b/i;

export function containsPersonalData(text: string): boolean {
  return PHONE_RE.test(text) || EMAIL_RE.test(text) ||
    AADHAAR_RE.test(text) || PAN_RE.test(text) ||
    CARD_RE.test(text) || OTP_RE.test(text);
}

export function maskSensitive(text: string): string {
  return text
    .replace(/\b(otp|code|pin)\D{0,12}\d{4,8}\b/gi, "OTP ••••")
    .replace(PHONE_RE, "••••••••••")
    .replace(EMAIL_RE, "•••@•••")
    .replace(AADHAAR_RE, "•••• •••• ••••")
    .replace(PAN_RE, "••••••••••");
}

export interface TransformOp { op: string; arg1?: string; arg2?: string }

export type TransformResult =
  | { ok: true; output: string; ops_run: number }
  | { ok: false; error: string };

function applyOp(cur: string, op: TransformOp): string | null {
  const a1 = typeof op.arg1 === "string" ? op.arg1 : "";
  const a2 = typeof op.arg2 === "string" ? op.arg2 : "";
  switch (op.op) {
    case "trim": return cur.trim();
    case "upper": return cur.toUpperCase();
    case "lower": return cur.toLowerCase();
    case "title":
      return cur.split(/\s+/).map((w) =>
        w ? w[0].toUpperCase() + w.slice(1) : w).join(" ");
    case "replace": return a1 === "" ? cur : cur.split(a1).join(a2);
    case "split_join":
      return cur.split(a1 || ",").map((s) => s.trim())
        .filter(Boolean).join(a2 || ", ");
    case "lines_sort":
      return cur.split("\n").map((s) => s.trim()).filter(Boolean)
        .sort().join("\n");
    case "lines_unique":
      return [...new Set(cur.split("\n").map((s) => s.trim())
        .filter(Boolean))].join("\n");
    case "lines_count":
      return String(cur.split("\n").filter((s) => s.trim()).length);
    case "word_count":
      return String(cur.split(/\s+/).filter(Boolean).length);
    case "extract_numbers":
      return (cur.match(/-?\d+(?:\.\d+)?/g) ?? []).join(", ");
    case "sum_numbers": {
      const nums: string[] = cur.match(/-?\d+(?:\.\d+)?/g) ?? [];
      const sum = nums
        .reduce((acc, n) => acc + (Number(n) || 0), 0);
      return Number.isInteger(sum) ? String(Math.trunc(sum)) : String(sum);
    }
    case "mask_sensitive": return maskSensitive(cur);
    case "template":
      return a1.split("{input}").join(cur).slice(0, MAX_OUTPUT_CHARS);
    default: return null;
  }
}

/**
 * Gate + run. approved lazmi (user tap), personal data
 * reject, sirf allowed ops, escape koshish reject, size cap,
 * step budget = timeout ka deterministic roop (har op ke
 * baad elapsed check, 2000ms se zyada to fail-safe band).
 */
export function runSandboxTransform(
  input: unknown,
  opsRaw: unknown,
  approved: unknown,
  nowFn: () => number = Date.now,
): TransformResult {
  if (approved !== true) return { ok: false, error: "blocked_no_approval" };
  if (typeof input !== "string" || input.length === 0 ||
      !Array.isArray(opsRaw) || opsRaw.length === 0) {
    return { ok: false, error: "blocked_empty" };
  }
  if (input.length > MAX_INPUT_CHARS || opsRaw.length > MAX_OPS) {
    return { ok: false, error: "blocked_too_big" };
  }
  const ops: TransformOp[] = [];
  let codeChars = 0;
  for (const raw of opsRaw) {
    if (!raw || typeof raw !== "object") return { ok: false, error: "blocked_bad_op" };
    const o = raw as Record<string, unknown>;
    const op = typeof o.op === "string" ? o.op : "";
    const arg1 = typeof o.arg1 === "string" ? o.arg1 : "";
    const arg2 = typeof o.arg2 === "string" ? o.arg2 : "";
    codeChars += op.length + arg1.length + arg2.length;
    if (!ALLOWED_OPS.has(op)) return { ok: false, error: "blocked_bad_op" };
    const blob = (arg1 + " " + arg2).toLowerCase();
    if (BANNED.some((b) => blob.includes(b))) {
      return { ok: false, error: "blocked_bad_op" };
    }
    ops.push({ op, arg1, arg2 });
  }
  if (codeChars > MAX_CODE_CHARS) return { ok: false, error: "blocked_too_big" };
  if (containsPersonalData(input) ||
      ops.some((o) => containsPersonalData(o.arg1 ?? "") ||
        containsPersonalData(o.arg2 ?? ""))) {
    return { ok: false, error: "blocked_personal_data" };
  }
  const started = nowFn();
  let cur = input;
  for (const op of ops) {
    if (nowFn() - started > SANDBOX_TIMEOUT_MS) {
      return { ok: false, error: "sandbox_timeout" };
    }
    const next = applyOp(cur, op);
    if (next === null) return { ok: false, error: "blocked_bad_op" };
    cur = next;
    if (cur.length > MAX_OUTPUT_CHARS) {
      return { ok: false, error: "blocked_too_big" };
    }
  }
  return { ok: true, output: cur, ops_run: ops.length };
}

/** Audit: sizes/op-count hi, content kabhi nahi. */
export async function recordSandboxRun(
  db: D1Like,
  tenantId: string,
  inputChars: number,
  outputChars: number,
  opsRun: number,
  ok: boolean,
  nowMs = Date.now(),
): Promise<void> {
  const id = `sb_${nowMs.toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
  await db
    .prepare(
      `INSERT INTO sandbox_runs (id, tenant_id, input_chars, output_chars, ops_run, ok, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(id, tenantId, inputChars, outputChars, opsRun, ok ? 1 : 0, nowMs)
    .run();
}
