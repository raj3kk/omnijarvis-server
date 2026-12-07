/**
 * training.ts — Admin Panel Slice 4 (hub v26): training management.
 *
 * The train console (POST /api/admin/train) only ADDS: instructions
 * become approved learned_patterns rows (source='admin') and document
 * chunks become kind 'admin_training' memories. This module is the
 * read/manage half the design's M5 names: list/edit/delete learned
 * patterns, list/delete/re-sync trained docs (memories), and the
 * per-run training report (traces kind 'admin_train').
 *
 * Privacy hard rule (design §3.3 + task brief): trained-doc CONTENT
 * is NEVER displayed, logged, or returned. The memories list carries
 * title/metadata/counts only. The title comes from the phone's own
 * explicit "[Doc: <title>]" prefix (already F4-redacted on the phone
 * in 1.31.0) for kind 'document'; kind 'admin_training' chunks have
 * no reliable title marker, so they get a generic label + date.
 * Content is read server-side ONLY to derive that prefix and the
 * char count — it never leaves this module.
 *
 * learned_patterns has NO tenant column (templates only, global) —
 * the patterns list is global. memories IS per-tenant; the admin
 * routes default to the owner tenant (same lookup as adminOverview).
 *
 * "Re-sync" of a trained doc = re-embed its stored (redacted)
 * content and update the embedding, so a row whose embedding is
 * missing/stale becomes searchable again. It never touches the
 * content and never touches the phone's on-device copy. Delete
 * removes the HUB copy only — the phone keeps its on-device copy
 * (the UI says so plainly).
 *
 * No schema change in this slice: learned_patterns, memories and
 * traces all exist (migrations 0002/0006/0001).
 */
import type { D1Like } from "./db";
import { sha256Hex } from "./docs";

/** Trained-doc kinds shown in the admin list. */
export const TRAINING_MEMORY_KINDS = ["document", "admin_training"] as const;
/** List preview cap for a pattern template (identification only). */
export const PATTERN_PREVIEW_CHARS = 120;
/** Max rows per admin list call. */
export const TRAINING_LIST_LIMIT = 100;
/** Max training runs shown. */
export const TRAINING_RUNS_LIMIT = 20;
/** Max template length on edit (same cap as the train route). */
export const PATTERN_TEMPLATE_MAX_CHARS = 2000;
/** Valid `source` values for learned_patterns (admin console filter). */
export const PATTERN_SOURCES = ["admin", "phone", "user"] as const;
export type PatternSource = (typeof PATTERN_SOURCES)[number];

// ---------------------------------------------------------------- patterns

/** One learned_patterns row, list shape (template truncated). */
export interface TrainingPatternItem {
  id: string;
  template_preview: string;
  source: string;
  use_count: number;
  first_seen: number;
  last_seen: number;
  approved: boolean;
}

/** One learned_patterns row, full — explicit drill-down only. */
export interface TrainingPatternFull {
  id: string;
  template: string;
  source: string;
  use_count: number;
  first_seen: number;
  last_seen: number;
  approved: boolean;
}

interface PatternRow {
  id: string;
  template_hash: string;
  template: string;
  source: string;
  use_count: number;
  first_seen: number;
  last_seen: number;
  approved: number;
}

const PATTERN_COLUMNS =
  "id, template_hash, template, source, use_count, first_seen, last_seen, approved";

/** Truncate a template for the list (identification only, never content). */
export function patternPreview(template: string): string {
  const t = (template ?? "").trim();
  return t.length <= PATTERN_PREVIEW_CHARS ? t : t.slice(0, PATTERN_PREVIEW_CHARS) + "…";
}

function toPatternItem(row: PatternRow): TrainingPatternItem {
  return {
    id: row.id,
    template_preview: patternPreview(row.template),
    source: row.source,
    use_count: row.use_count,
    first_seen: row.first_seen,
    last_seen: row.last_seen,
    approved: row.approved === 1,
  };
}

function toPatternFull(row: PatternRow): TrainingPatternFull {
  return {
    id: row.id,
    template: row.template,
    source: row.source,
    use_count: row.use_count,
    first_seen: row.first_seen,
    last_seen: row.last_seen,
    approved: row.approved === 1,
  };
}

/** All learned patterns, most recently seen first. `source` filters
 * to one source (1.34.0 admin filter: phone vs admin vs user); omit
 * for all. Callers validate the value against PATTERN_SOURCES. */
export async function listPatterns(db: D1Like, source?: string): Promise<TrainingPatternItem[]> {
  if (source) {
    const res = await db
      .prepare(
        `SELECT ${PATTERN_COLUMNS} FROM learned_patterns WHERE source = ? ORDER BY last_seen DESC LIMIT ?`,
      )
      .bind(source, TRAINING_LIST_LIMIT)
      .all<PatternRow>();
    return (res.results ?? []).map(toPatternItem);
  }
  const res = await db
    .prepare(
      `SELECT ${PATTERN_COLUMNS} FROM learned_patterns ORDER BY last_seen DESC LIMIT ?`,
    )
    .bind(TRAINING_LIST_LIMIT)
    .all<PatternRow>();
  return (res.results ?? []).map(toPatternItem);
}

/** One pattern, full template — explicit drill-down only (edit form). */
export async function getPattern(db: D1Like, id: string): Promise<TrainingPatternFull | null> {
  const row = await db
    .prepare(`SELECT ${PATTERN_COLUMNS} FROM learned_patterns WHERE id = ?`)
    .bind(id)
    .first<PatternRow>();
  return row ? toPatternFull(row) : null;
}

export type UpdatePatternResult =
  | { ok: true; pattern: TrainingPatternFull }
  | { ok: false; error: "pattern_not_found" }
  | { ok: false; error: "pattern_exists" }
  | { ok: false; error: "invalid_template" }
  | { ok: false; error: "invalid_approved" };

/**
 * Edit a pattern. A new template is re-hashed (same sha256Hex the
 * train route uses) so the dedup key stays true; a hash that already
 * belongs to ANOTHER pattern is a 409 (merge, don't silently
 * duplicate). approved toggles independently. Returns the updated row.
 */
export async function updatePattern(
  db: D1Like,
  id: string,
  input: { template?: string; approved?: boolean },
): Promise<UpdatePatternResult> {
  const current = await db
    .prepare(`SELECT ${PATTERN_COLUMNS} FROM learned_patterns WHERE id = ?`)
    .bind(id)
    .first<PatternRow>();
  if (!current) return { ok: false, error: "pattern_not_found" };
  let template = current.template;
  let hash = current.template_hash;
  let approved = current.approved === 1;
  if (input.template !== undefined) {
    const t = input.template.trim();
    if (!t || t.length > PATTERN_TEMPLATE_MAX_CHARS) return { ok: false, error: "invalid_template" };
    template = t;
    hash = await sha256Hex(t);
    const clash = await db
      .prepare("SELECT id FROM learned_patterns WHERE template_hash = ?")
      .bind(hash)
      .first<{ id: string }>();
    if (clash && clash.id !== id) return { ok: false, error: "pattern_exists" };
  }
  if (input.approved !== undefined) {
    if (typeof input.approved !== "boolean") return { ok: false, error: "invalid_approved" };
    approved = input.approved;
  }
  await db
    .prepare(
      "UPDATE learned_patterns SET template = ?, template_hash = ?, approved = ?, last_seen = ? WHERE id = ?",
    )
    .bind(template, hash, approved ? 1 : 0, Date.now(), id)
    .run();
  const updated = await getPattern(db, id);
  if (!updated) return { ok: false, error: "pattern_not_found" };
  return { ok: true, pattern: updated };
}

/** Delete a pattern. Returns false when the id does not exist. */
export async function deletePattern(db: D1Like, id: string): Promise<boolean> {
  const row = await db
    .prepare("SELECT id FROM learned_patterns WHERE id = ?")
    .bind(id)
    .first<{ id: string }>();
  if (!row) return false;
  await db.prepare("DELETE FROM learned_patterns WHERE id = ?").bind(id).run();
  return true;
}

// ---------------------------------------------------------------- memories

/** One trained doc, metadata only — content is NEVER in this shape. */
export interface TrainingMemoryItem {
  id: number;
  title: string;
  source: "phone" | "admin";
  kind: string;
  chars: number;
  searchable: boolean;
  created_at: number;
}

/**
 * Derive the display title. kind 'document' rows start with the
 * phone's explicit "[Doc: <title>]" prefix (F4-redacted on the phone
 * in 1.31.0) — that IS the title. Anything without the prefix gets
 * a generic label: no content line is ever shown as a title.
 */
export function memoryTitle(kind: string, content: string): string {
  if (kind === "document") {
    const m = (content ?? "").match(/^\[Doc: ([^\]\n]{1,200})\]/);
    if (m) return m[1].trim();
    return "Trained document";
  }
  return "Admin training";
}

export function memorySource(kind: string): "phone" | "admin" {
  return kind === "admin_training" ? "admin" : "phone";
}

/**
 * Trained docs for one tenant, newest first. Content is SELECTed
 * only to derive the [Doc: title] prefix + char count — it is
 * stripped here and never reaches the API response.
 */
export async function listTrainingMemories(
  db: D1Like,
  tenantId: string,
  limit = TRAINING_LIST_LIMIT,
): Promise<TrainingMemoryItem[]> {
  const res = await db
    .prepare(
      "SELECT id, content, embedding, kind, created_at FROM memories WHERE tenant_id = ? AND kind IN (?, ?) ORDER BY created_at DESC LIMIT ?",
    )
    .bind(tenantId, "document", "admin_training", Math.max(1, Math.floor(limit)))
    .all<{ id: number; content: string; embedding: string | null; kind: string; created_at: number }>();
  return (res.results ?? []).map((r) => ({
    id: r.id,
    title: memoryTitle(r.kind, r.content ?? ""),
    source: memorySource(r.kind),
    kind: r.kind,
    chars: (r.content ?? "").length,
    searchable: !!r.embedding,
    created_at: r.created_at,
  }));
}

export type DeleteMemoryResult = { ok: true; kind: string } | { ok: false };

/** Delete the HUB copy of one trained doc (tenant-scoped). */
export async function deleteTrainingMemory(
  db: D1Like,
  id: number,
  tenantId: string,
): Promise<DeleteMemoryResult> {
  const row = await db
    .prepare("SELECT id, kind FROM memories WHERE id = ? AND tenant_id = ?")
    .bind(id, tenantId)
    .first<{ id: number; kind: string }>();
  if (!row) return { ok: false };
  await db
    .prepare("DELETE FROM memories WHERE id = ? AND tenant_id = ?")
    .bind(id, tenantId)
    .run();
  return { ok: true, kind: row.kind };
}

/** Embed function injected by the route (real embedText) or tests (stub). */
export type EmbedFn = (
  text: string,
) => Promise<
  | { ok: true; embedding: number[] }
  | { ok: false; error: string; error_code: string }
>;

export type ResyncMemoryResult =
  | { ok: true; id: number; kind: string }
  | { ok: false; error: string };

/**
 * Re-sync one trained doc: re-embed its stored (already redacted)
 * content and update the embedding, so a row with a missing/stale
 * embedding becomes searchable again. Content is never changed,
 * never returned. An embed failure passes its error code through
 * (e.g. byok_required -> the route maps it to 402 like the train
 * route does).
 */
export async function resyncTrainingMemory(
  db: D1Like,
  id: number,
  tenantId: string,
  embed: EmbedFn,
): Promise<ResyncMemoryResult> {
  const row = await db
    .prepare("SELECT id, content, kind FROM memories WHERE id = ? AND tenant_id = ?")
    .bind(id, tenantId)
    .first<{ id: number; content: string; kind: string }>();
  if (!row) return { ok: false, error: "memory_not_found" };
  const emb = await embed(row.content);
  if (!emb.ok) return { ok: false, error: emb.error_code };
  await db
    .prepare("UPDATE memories SET embedding = ? WHERE id = ? AND tenant_id = ?")
    .bind(JSON.stringify(emb.embedding), id, tenantId)
    .run();
  return { ok: true, id: row.id, kind: row.kind };
}

// ---------------------------------------------------------------- runs

/** One train/sync run, from the traces kinds the training flows write. */
export interface TrainingRunItem {
  id: number;
  kind: "admin_train" | "pattern-sync";
  created_at: number;
  memories_added: number;
  patterns_added: number;
}

/**
 * Per-run training report, newest first (corrupt detail -> zeros, never throws).
 * Covers both the admin train console (kind 'admin_train') and phone pattern
 * sync batches (kind 'pattern-sync', 1.34.0) — a pattern-sync row carries
 * patterns_added (+ received/updated/skipped in its detail, counts only)
 * and zero memories_added.
 */
export async function listTrainingRuns(
  db: D1Like,
  tenantId: string,
  limit = TRAINING_RUNS_LIMIT,
): Promise<TrainingRunItem[]> {
  const res = await db
    .prepare(
      "SELECT id, kind, detail, created_at FROM traces WHERE tenant_id = ? AND kind IN (?, ?) ORDER BY created_at DESC LIMIT ?",
    )
    .bind(tenantId, "admin_train", "pattern-sync", Math.max(1, Math.floor(limit)))
    .all<{ id: number; kind: string; detail: string; created_at: number }>();
  return (res.results ?? []).map((r) => {
    let memoriesAdded = 0;
    let patternsAdded = 0;
    try {
      const d = JSON.parse(r.detail ?? "{}") as Record<string, unknown>;
      memoriesAdded = typeof d.memories_added === "number" ? d.memories_added : 0;
      patternsAdded = typeof d.patterns_added === "number" ? d.patterns_added : 0;
    } catch {
      memoriesAdded = 0;
      patternsAdded = 0;
    }
    return {
      id: r.id,
      kind: r.kind === "pattern-sync" ? "pattern-sync" : "admin_train",
      created_at: r.created_at,
      memories_added: memoriesAdded,
      patterns_added: patternsAdded,
    };
  });
}
