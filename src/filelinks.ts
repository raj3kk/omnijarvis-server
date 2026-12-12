/**
 * filelinks.ts — hub v61 (vc151, C19): file hosting expiring
 * links + revoke. Phone creates a link (device-signed), hub
 * stores the small text content + token HASH only (token shown
 * once to the owner), anyone with the link can read until it
 * expires (default 7 days, max 30) or the owner revokes it.
 * Expired / revoked / wrong token / unknown id all return the
 * same generic not_found — nothing leaks to a scanner.
 */
import type { D1Like } from "./db";
import { constantTimeEqualHex, sha256Hex } from "./webhook";

export const DEFAULT_LINK_DAYS = 7;
export const MAX_LINK_DAYS = 30;
export const MAX_CONTENT_CHARS = 200_000;
export const LINK_WARNING =
  "Jiske paas link hoga wo file dekh sakega. Link sirf bharose wale ko bhejo; kaam ho jaye to revoke kar do.";

export interface FileLinkRow {
  id: string;
  tenant_id: string;
  token_hash: string;
  file_name: string;
  content_text: string;
  created_at: number;
  expires_at: number;
  revoked_at: number | null;
  download_count: number;
}

export function clampLinkDays(days: unknown): number {
  const n = typeof days === "number" && Number.isFinite(days) ? Math.floor(days) : DEFAULT_LINK_DAYS;
  return Math.min(Math.max(n, 1), MAX_LINK_DAYS);
}

export function generateLinkToken(): string {
  const bytes = new Uint8Array(24);
  crypto.getRandomValues(bytes);
  return "jfl_" + [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export async function createFileLink(
  db: D1Like,
  tenantId: string,
  input: { file_name: unknown; content_text: unknown; expiry_days?: unknown },
  nowMs = Date.now(),
): Promise<{ ok: boolean; error?: string; id?: string; token?: string; expires_at?: number; warning?: string }> {
  const fileName = typeof input.file_name === "string" ? input.file_name.trim().slice(0, 160) : "";
  const content = typeof input.content_text === "string" ? input.content_text : "";
  if (!fileName) return { ok: false, error: "bad_file_name" };
  if (!content || content.length > MAX_CONTENT_CHARS) return { ok: false, error: "bad_content" };
  const days = clampLinkDays(input.expiry_days);
  const id = `fl_${nowMs.toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
  const token = generateLinkToken();
  const tokenHash = await sha256Hex(token);
  const expiresAt = nowMs + days * 24 * 60 * 60 * 1000;
  await db
    .prepare(
      `INSERT INTO file_links (id, tenant_id, token_hash, file_name, content_text, created_at, expires_at, revoked_at, download_count)
       VALUES (?, ?, ?, ?, ?, ?, ?, NULL, 0)`,
    )
    .bind(id, tenantId, tokenHash, fileName, content, nowMs, expiresAt)
    .run();
  return { ok: true, id, token, expires_at: expiresAt, warning: LINK_WARNING };
}

export async function serveFileLink(
  db: D1Like,
  id: string,
  presentedToken: string,
  nowMs = Date.now(),
): Promise<{ ok: boolean; file_name?: string; content_text?: string }> {
  if (!id || !presentedToken) return { ok: false };
  const row = await db
    .prepare(
      "SELECT id, tenant_id, token_hash, file_name, content_text, created_at, expires_at, revoked_at, download_count FROM file_links WHERE id = ?",
    )
    .bind(id)
    .first<FileLinkRow>();
  if (!row || row.revoked_at !== null || nowMs >= row.expires_at) return { ok: false };
  const presentedHash = await sha256Hex(presentedToken);
  if (!constantTimeEqualHex(presentedHash, row.token_hash)) return { ok: false };
  await db
    .prepare("UPDATE file_links SET download_count = download_count + 1 WHERE id = ?")
    .bind(id)
    .run();
  return { ok: true, file_name: row.file_name, content_text: row.content_text };
}

export async function revokeFileLink(
  db: D1Like,
  tenantId: string,
  id: string,
  nowMs = Date.now(),
): Promise<{ ok: boolean }> {
  const res = await db
    .prepare("UPDATE file_links SET revoked_at = ? WHERE id = ? AND tenant_id = ? AND revoked_at IS NULL")
    .bind(nowMs, id, tenantId)
    .run();
  const changes = (res as { meta?: { changes?: number } })?.meta?.changes ?? 0;
  return { ok: changes > 0 };
}

export async function listFileLinks(db: D1Like, tenantId: string, nowMs = Date.now()) {
  const res = await db
    .prepare(
      `SELECT id, file_name, created_at, expires_at, revoked_at, download_count
       FROM file_links WHERE tenant_id = ? ORDER BY created_at DESC LIMIT 50`,
    )
    .bind(tenantId)
    .all<Omit<FileLinkRow, "tenant_id" | "token_hash" | "content_text">>();
  return (res.results ?? []).map((r) => ({
    ...r,
    state: r.revoked_at !== null ? "revoked" : nowMs >= r.expires_at ? "expired" : "active",
  }));
}
