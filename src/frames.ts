/**
 * frames.ts — Hub /api/frames (H2-1, hub v49).
 *
 * Screenshot evidence upload (Browser G8): the phone's browser job
 * captures a frame (WebView draw to bitmap, JPEG q70 / PNG, <=768 px
 * wide — BrowserVision limits) and uploads it here instead of failing
 * honestly with "no hub frames endpoint yet" (JarvisJobEngine
 * `screenshot upload:true`, app 1.15.0+). The hub stores the frame in
 * D1 (`hub_frames`, migration 0038) and serves it back — to the same
 * tenant's devices, to the /admin drill-down later, and to the
 * hub-side vision chain: POST /api/captcha/solve accepts a `frame_id`
 * and runs the vision chain on the stored image instead of a second
 * base64 upload.
 *
 * Storage: D1 is THE store on this Worker — there is NO R2 binding in
 * wrangler.toml (B2 in backup.ts is backup-only, not a frame store),
 * so frames live as base64 TEXT in D1. That is safe only because the
 * caps below match the caps the phone already enforces: a frame is at
 * most 200 KiB decoded (MAX_CAPTCHA_IMAGE_BYTES — the same gate the
 * captcha solver applies) and 273,000 base64 chars
 * (MAX_SCREENSHOT_B64_LENGTH — the WS screenshot cap in browser.ts).
 * A bigger upload is a 400, never a truncate.
 *
 * Retention: 100 frames per tenant, FIFO eviction of the oldest row
 * on insert (same pattern as storeMemory's 2000/tenant cap — a const,
 * not schema, so no migration to raise it). Frames are evidence, not
 * a photo library: no TTL column, no cross-tenant reads (every query
 * is `tenant_id = ?` scoped; a frame of another tenant is 404, never
 * a 403 that would confirm it exists).
 *
 * PII RULE (memory.ts header): image bytes are the user's screen —
 * they NEVER appear in traces/logs. Traces carry only
 * {frame_id, task_id, byte_size}. The list route never returns
 * image_b64 (metadata only); only GET /api/frames/:id returns the
 * bytes, to the owning tenant.
 */
import type { D1Like } from "./db";
import { MAX_SCREENSHOT_B64_LENGTH } from "./browser";
import {
  MAX_CAPTCHA_IMAGE_BYTES,
  decodedImageByteLength,
  isValidBase64,
} from "./captcha";

/** Hard cap: frames per tenant (FIFO eviction of the oldest row). */
export const FRAMES_CAP_PER_TENANT = 100;
/** Max base64 length of one uploaded frame — the WS screenshot cap. */
export const MAX_FRAME_B64_LENGTH = MAX_SCREENSHOT_B64_LENGTH;
/** Max decoded bytes of one frame — the captcha image gate. */
export const MAX_FRAME_BYTES = MAX_CAPTCHA_IMAGE_BYTES;
/** Max length of the optional task/job/url/label strings. */
export const MAX_FRAME_META_CHARS = 512;
export const MAX_FRAME_URL_CHARS = 2048;
/** List default + cap (same shape as /api/memory/list's limit). */
export const FRAMES_LIST_DEFAULT_LIMIT = 20;
export const FRAMES_LIST_MAX_LIMIT = 50;

/** Content types a frame may carry (what the phone produces). */
export const FRAME_CONTENT_TYPES = ["image/jpeg", "image/png"] as const;
export type FrameContentType = (typeof FRAME_CONTENT_TYPES)[number];

export interface FrameRow {
  id: string;
  tenant_id: string;
  device_id: string;
  task_id: string | null;
  job_id: string | null;
  url: string | null;
  label: string | null;
  content_type: string;
  image_b64: string;
  byte_size: number;
  created_at: number;
}

/** Frame metadata — what the list route returns (never image_b64). */
export interface FrameMeta {
  id: string;
  tenant_id: string;
  device_id: string;
  task_id: string | null;
  job_id: string | null;
  url: string | null;
  label: string | null;
  content_type: string;
  byte_size: number;
  created_at: number;
}

export function frameMeta(row: FrameRow): FrameMeta {
  return {
    id: row.id,
    tenant_id: row.tenant_id,
    device_id: row.device_id,
    task_id: row.task_id,
    job_id: row.job_id,
    url: row.url,
    label: row.label,
    content_type: row.content_type,
    byte_size: row.byte_size,
    created_at: row.created_at,
  };
}

/** fr- + 16 hex (same shape as newBrowserTaskId / newSolveId). */
export function newFrameId(): string {
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  return "fr-" + Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

export interface ValidatedFrameUpload {
  image_b64: string;
  content_type: FrameContentType;
  task_id: string | null;
  job_id: string | null;
  url: string | null;
  label: string | null;
  byte_size: number;
}

export type FrameUploadError =
  | "image_b64_required"
  | "invalid_image"
  | "frame_too_large"
  | "unsupported_content_type"
  | "bad_request";

/**
 * Validate an upload body. Pure — no DB, covered by unit tests.
 * Error precedence: missing image -> bad base64 -> too large ->
 * bad content type -> bad meta strings. The route maps each error
 * to its own 400 code (not a bare bad_request) so the phone can tell
 * "image too big, downscale it" from "field missing".
 */
export function validateFrameUpload(
  body: Record<string, unknown>,
): { ok: true; value: ValidatedFrameUpload } | { ok: false; error: FrameUploadError } {
  const imageB64 = body.image_b64;
  if (typeof imageB64 !== "string" || !imageB64) {
    return { ok: false, error: "image_b64_required" };
  }
  if (!isValidBase64(imageB64)) return { ok: false, error: "invalid_image" };
  // Store the whitespace-stripped form (isValidBase64 tolerates
  // whitespace, but the stored bytes must decode cleanly).
  const cleanB64 = imageB64.replace(/\s/g, "");
  if (cleanB64.length > MAX_FRAME_B64_LENGTH) {
    return { ok: false, error: "frame_too_large" };
  }
  const byteSize = decodedImageByteLength(cleanB64);
  if (byteSize <= 0 || byteSize > MAX_FRAME_BYTES) {
    return { ok: false, error: "frame_too_large" };
  }
  const contentTypeRaw = body.content_type;
  const contentType: FrameContentType =
    contentTypeRaw === undefined || contentTypeRaw === null ? "image/jpeg" : (contentTypeRaw as FrameContentType);
  if (!(FRAME_CONTENT_TYPES as readonly string[]).includes(contentType)) {
    return { ok: false, error: "unsupported_content_type" };
  }
  const meta = (key: string, max: number): { ok: true; value: string | null } | { ok: false } => {
    const v = body[key];
    if (v === undefined || v === null) return { ok: true, value: null };
    if (typeof v !== "string" || v.length === 0 || v.length > max) return { ok: false };
    return { ok: true, value: v };
  };
  const taskId = meta("task_id", MAX_FRAME_META_CHARS);
  if (!taskId.ok) return { ok: false, error: "bad_request" };
  const jobId = meta("job_id", MAX_FRAME_META_CHARS);
  if (!jobId.ok) return { ok: false, error: "bad_request" };
  const url = meta("url", MAX_FRAME_URL_CHARS);
  if (!url.ok) return { ok: false, error: "bad_request" };
  const label = meta("label", MAX_FRAME_META_CHARS);
  if (!label.ok) return { ok: false, error: "bad_request" };
  return {
    ok: true,
    value: {
      image_b64: cleanB64,
      content_type: contentType,
      task_id: taskId.value,
      job_id: jobId.value,
      url: url.value,
      label: label.value,
      byte_size: byteSize,
    },
  };
}

export interface StoreFrameInput {
  tenantId: string;
  deviceId: string;
  image_b64: string;
  content_type: FrameContentType;
  task_id: string | null;
  job_id: string | null;
  url: string | null;
  label: string | null;
  byte_size: number;
  nowMs?: number;
}

/**
 * Store one frame. At the 100/tenant cap the OLDEST row is evicted
 * first (storeMemory pattern). Returns the new id + stored size.
 */
export async function storeFrame(
  db: D1Like,
  input: StoreFrameInput,
): Promise<{ id: string; byte_size: number; created_at: number }> {
  const nowMs = input.nowMs ?? Date.now();
  const countRow = await db
    .prepare("SELECT COUNT(*) AS n FROM hub_frames WHERE tenant_id = ?")
    .bind(input.tenantId)
    .first<{ n: number }>();
  if ((countRow?.n ?? 0) >= FRAMES_CAP_PER_TENANT) {
    const oldest = await db
      .prepare("SELECT id FROM hub_frames WHERE tenant_id = ? ORDER BY created_at ASC LIMIT 1")
      .bind(input.tenantId)
      .first<{ id: string }>();
    if (oldest) {
      await db.prepare("DELETE FROM hub_frames WHERE id = ?").bind(oldest.id).run();
    }
  }
  const id = newFrameId();
  await db
    .prepare(
      "INSERT INTO hub_frames (id, tenant_id, device_id, task_id, job_id, url, label, content_type, image_b64, byte_size, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(
      id,
      input.tenantId,
      input.deviceId,
      input.task_id,
      input.job_id,
      input.url,
      input.label,
      input.content_type,
      input.image_b64,
      input.byte_size,
      nowMs,
    )
    .run();
  return { id, byte_size: input.byte_size, created_at: nowMs };
}

/**
 * Get one frame WITH its image bytes, tenant-scoped. A frame of
 * another tenant (or a missing id) is null — the route answers 404
 * frame_not_found for both, no existence leak.
 */
export async function getFrame(db: D1Like, tenantId: string, frameId: string): Promise<FrameRow | null> {
  const row = await db
    .prepare(
      "SELECT id, tenant_id, device_id, task_id, job_id, url, label, content_type, image_b64, byte_size, created_at FROM hub_frames WHERE id = ? AND tenant_id = ?",
    )
    .bind(frameId, tenantId)
    .first<FrameRow>();
  return row ?? null;
}

/**
 * List a tenant's frames, newest first — metadata only, never the
 * image bytes (a list of 50 x 200 KB would be 10 MB). Optional
 * task_id filter (one browser task's frames).
 */
export async function listFrames(
  db: D1Like,
  tenantId: string,
  opts: { taskId?: string | null; limit?: number } = {},
): Promise<FrameMeta[]> {
  const limit = Math.min(
    FRAMES_LIST_MAX_LIMIT,
    Math.max(1, Math.floor(opts.limit ?? FRAMES_LIST_DEFAULT_LIMIT)),
  );
  const taskId = typeof opts.taskId === "string" && opts.taskId ? opts.taskId : null;
  const cols =
    "id, tenant_id, device_id, task_id, job_id, url, label, content_type, byte_size, created_at";
  const res = taskId
    ? await db
        .prepare(
          `SELECT ${cols} FROM hub_frames WHERE tenant_id = ? AND task_id = ? ORDER BY created_at DESC LIMIT ?`,
        )
        .bind(tenantId, taskId, limit)
        .all<FrameRow>()
    : await db
        .prepare(`SELECT ${cols} FROM hub_frames WHERE tenant_id = ? ORDER BY created_at DESC LIMIT ?`)
        .bind(tenantId, limit)
        .all<FrameRow>();
  return (res.results ?? []).map(frameMeta);
}

/**
 * Delete one frame, tenant-scoped. Missing / another tenant's id is
 * { deleted: false } — the route answers 404 frame_not_found.
 */
export async function deleteFrame(
  db: D1Like,
  tenantId: string,
  frameId: string,
): Promise<{ deleted: boolean }> {
  const row = await db
    .prepare("SELECT id FROM hub_frames WHERE id = ? AND tenant_id = ?")
    .bind(frameId, tenantId)
    .first<{ id: string }>();
  if (!row) return { deleted: false };
  await db.prepare("DELETE FROM hub_frames WHERE id = ? AND tenant_id = ?").bind(frameId, tenantId).run();
  return { deleted: true };
}
