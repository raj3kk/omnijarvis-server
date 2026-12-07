/**
 * pattern-sync.ts — Jarvis 1.34.0 (hub v34), design §5.2 + §6 part 8.
 *
 * Phone -> hub learned-pattern sync. The phone uploads NEW patterns since
 * its last sync watermark; the hub stores them unapproved (source='phone')
 * and the owner approves them in /admin -> Training -> learned patterns
 * before they flow back to any phone (via the existing /api/memory/list
 * pull, which serves approved patterns — see loadApprovedPatterns).
 *
 * Upload shape (the app side signs the frozen payload
 * `patterns-sync:<tenant_id>:<since>`, docs-style, or sends
 * x-internal-secret — same auth as /api/skills/sync):
 *   { tenant_id, since?, patterns: [{ template, use_count? }] }
 * `since` is the phone's last-sync watermark (ms). The hub does NOT
 * filter by it — dedup is by template hash, so a re-upload is safe
 * (counts as `updated`, never a duplicate). The response echoes `since`
 * and returns `server_time`: the phone's NEW watermark.
 *
 * Caps (mirroring the train route): 50 patterns per batch, template
 * 1..2000 chars. A bad item (empty / >2000 chars / non-string template /
 * non-integer use_count) is SKIPPED and counted — never stored, and it
 * never fails the rest of the batch. This is a deliberate deviation
 * from the train route's fail-fast: a sync batch that fails wholesale
 * on one bad template would retry forever. The phone drops skipped
 * items (they are malformed on its side too).
 *
 * Re-upload / collision semantics: an existing template hash updates
 * last_seen and use_count = max(existing, uploaded) — retry-safe and
 * monotonic. `approved` and `source` are NEVER touched on an existing
 * row: an admin pattern with the same template stays approved and
 * admin-sourced; an already-approved phone pattern stays approved.
 *
 * Audit (Slice 4's rule — counts ONLY, never template text): every
 * batch writes a `traces` row kind='pattern-sync' AND an `admin_audit`
 * row action='training_pattern_sync', both with detail
 * {patterns_received, patterns_added, patterns_updated,
 * patterns_skipped}. The runs table reads the traces kind, so the
 * owner sees what the phone taught the hub.
 *
 * Privacy hard rule (design §5.2, same as Slice 4): a pattern carries
 * a step TEMPLATE only — never page content, history, cookies,
 * credentials, or PII. Templates are F4-redacted on the phone before
 * upload. Nothing in this module ever logs or returns template text
 * beyond the stored row itself (the list API previews ≤120 chars;
 * the full template is drill-down only).
 *
 * No schema change: learned_patterns already has approved + use_count
 * + source (verified against live D1 at build time).
 */
import type { D1Like } from "./db";
import { insertAdminAudit, insertTrace } from "./db";
import { sha256Hex } from "./docs";
import { PATTERN_TEMPLATE_MAX_CHARS } from "./training";

/** Max patterns the phone may upload in one sync batch. */
export const PATTERN_SYNC_MAX_PATTERNS = 50;
/** Traces kind for a sync batch (the runs table reads this kind). */
export const PATTERN_SYNC_TRACE_KIND = "pattern-sync";
/** admin_audit action for a sync batch. */
export const PATTERN_SYNC_AUDIT_ACTION = "training_pattern_sync";

export interface PhonePatternInput {
  template: string;
  use_count?: number;
}

export interface PatternSyncCounts {
  patterns_received: number;
  patterns_added: number;
  patterns_updated: number;
  patterns_skipped: number;
}

export interface PatternSyncResult extends PatternSyncCounts {
  /** ids of added + updated patterns, in input order. */
  pattern_ids: string[];
  /** The phone's new sync watermark (ms since epoch). */
  server_time: number;
}

export type SyncPhonePatternsResult =
  | { ok: true; result: PatternSyncResult }
  | { ok: false; error: "bad_request" | "too_many_patterns" };

function newPhonePatternId(): string {
  const rand = new Uint8Array(4);
  crypto.getRandomValues(rand);
  return `pat-${Date.now().toString(36)}-${[...rand].map((b) => b.toString(16).padStart(2, "0")).join("")}`;
}

/**
 * Validate one uploaded item. Returns the cleaned {template, useCount}
 * or null when the item must be skipped (counted, never stored).
 */
export function cleanPhonePattern(input: unknown): { template: string; useCount: number } | null {
  if (!input || typeof input !== "object") return null;
  const rec = input as Record<string, unknown>;
  if (typeof rec.template !== "string") return null;
  const template = rec.template.trim();
  if (!template || template.length > PATTERN_TEMPLATE_MAX_CHARS) return null;
  let useCount = 1;
  if (rec.use_count !== undefined) {
    if (typeof rec.use_count !== "number" || !Number.isInteger(rec.use_count) || rec.use_count < 1) {
      return null;
    }
    useCount = rec.use_count;
  }
  return { template, useCount };
}

/**
 * Upsert one sync batch. `patterns` must already be an array (the
 * route rejects a non-array body first). Every batch — including an
 * empty one — writes its counts-only audit rows.
 */
export async function syncPhonePatterns(
  db: D1Like,
  opts: { tenantId: string; deviceId: string; patterns: unknown },
): Promise<SyncPhonePatternsResult> {
  const { tenantId, deviceId } = opts;
  if (!Array.isArray(opts.patterns)) return { ok: false, error: "bad_request" };
  if (opts.patterns.length > PATTERN_SYNC_MAX_PATTERNS) {
    return { ok: false, error: "too_many_patterns" };
  }
  const nowMs = Date.now();
  const counts: PatternSyncCounts = {
    patterns_received: opts.patterns.length,
    patterns_added: 0,
    patterns_updated: 0,
    patterns_skipped: 0,
  };
  const patternIds: string[] = [];
  for (const raw of opts.patterns) {
    const clean = cleanPhonePattern(raw);
    if (!clean) {
      counts.patterns_skipped += 1;
      continue;
    }
    const hash = await sha256Hex(clean.template);
    const existing = await db
      .prepare("SELECT id, use_count, approved, source FROM learned_patterns WHERE template_hash = ?")
      .bind(hash)
      .first<{ id: string; use_count: number; approved: number; source: string }>();
    if (existing) {
      // Re-upload / collision: bump last_seen + use_count (max wins,
      // retry-safe). approved + source are NEVER touched here.
      const mergedUseCount = Math.max(existing.use_count ?? 1, clean.useCount);
      await db
        .prepare("UPDATE learned_patterns SET use_count = ?, last_seen = ? WHERE id = ?")
        .bind(mergedUseCount, nowMs, existing.id)
        .run();
      counts.patterns_updated += 1;
      patternIds.push(existing.id);
    } else {
      const id = newPhonePatternId();
      await db
        .prepare(
          "INSERT INTO learned_patterns (id, template_hash, template, use_count, first_seen, last_seen, approved, source) VALUES (?, ?, ?, ?, ?, ?, 0, 'phone')",
        )
        .bind(id, hash, clean.template, clean.useCount, nowMs, nowMs)
        .run();
      counts.patterns_added += 1;
      patternIds.push(id);
    }
  }
  // Audit: counts ONLY, never template text (Slice 4's rule).
  await insertTrace(db, tenantId, deviceId, PATTERN_SYNC_TRACE_KIND, { ...counts });
  try {
    await insertAdminAudit(db, {
      actor: `phone:${tenantId}`,
      action: PATTERN_SYNC_AUDIT_ACTION,
      target: tenantId,
      detail: { ...counts },
    });
  } catch {
    /* best-effort only — the sync already succeeded (auditAdminAction precedent). */
  }
  return {
    ok: true,
    result: { ...counts, pattern_ids: patternIds, server_time: nowMs },
  };
}
