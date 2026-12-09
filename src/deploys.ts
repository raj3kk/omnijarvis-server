/**
 * deploys.ts — Hub deploy history (hub v44, H2-7).
 *
 * The hub never knew its own deploy history: the only record lived in
 * the per-release DEPLOY_NOTES.md files on the agent VM. The
 * `hub_deploys` D1 table (migration 0033) is the durable record — one
 * upload. The deploy script records each deploy via
 * POST /api/admin/deploys/record (x-internal-secret) right after a
 * successful upload; GET /api/admin/deploys (owner session) lists the
 * history for the System tab in /admin.
 *
 * Rows carry public identifiers only (hub version, git SHA, bundle
 * size) — no secrets. A re-run deploy is idempotent: the same
 * (hub_version, git_sha) returns the existing row with
 * `duplicate: true` instead of a second row.
 */
import type { D1Like } from "./db";

export interface HubDeployRow {
  id: string;
  hub_version: string;
  git_sha: string;
  deployed_at: number;
  bundle_bytes: number;
  status: "live" | "failed";
  note: string | null;
  created_at: number;
}

export type RecordDeployResult =
  | { ok: true; deploy: HubDeployRow; duplicate: boolean }
  | { ok: false; error: "invalid_hub_version" | "invalid_git_sha" | "invalid_status" | "record_failed" };

function isValidGitSha(sha: string): boolean {
  return /^[0-9a-f]{40}$/i.test(sha);
}

/**
 * Record one deploy. `hub_version` + `git_sha` are required;
 * `bundle_bytes` defaults to 0 (unknown); `status` is "live" or
 * "failed". Idempotent on (hub_version, git_sha) — a re-run deploy
 * returns the existing row instead of double-recording.
 */
export async function recordDeploy(
  db: D1Like,
  opts: {
    hubVersion: string;
    gitSha: string;
    bundleBytes?: number;
    status?: string;
    note?: string;
    nowMs?: number;
  },
): Promise<RecordDeployResult> {
  const hubVersion = (opts.hubVersion ?? "").trim();
  if (!hubVersion || hubVersion.length > 32) return { ok: false, error: "invalid_hub_version" };
  const gitSha = (opts.gitSha ?? "").trim().toLowerCase();
  if (!isValidGitSha(gitSha)) return { ok: false, error: "invalid_git_sha" };
  const status = opts.status ?? "live";
  if (status !== "live" && status !== "failed") return { ok: false, error: "invalid_status" };
  const bundleBytes =
    typeof opts.bundleBytes === "number" && Number.isFinite(opts.bundleBytes) && opts.bundleBytes >= 0
      ? Math.floor(opts.bundleBytes)
      : 0;
  const note = typeof opts.note === "string" && opts.note.trim() ? opts.note.trim().slice(0, 500) : null;
  const nowMs = opts.nowMs ?? Date.now();

  const existing = await db
    .prepare("SELECT id, hub_version, git_sha, deployed_at, bundle_bytes, status, note, created_at FROM hub_deploys WHERE hub_version = ? AND git_sha = ?")
    .bind(hubVersion, gitSha)
    .first<HubDeployRow>();
  if (existing) return { ok: true, deploy: existing, duplicate: true };

  const id = `dep-${hubVersion}-${nowMs}`;
  await db
    .prepare(
      "INSERT INTO hub_deploys (id, hub_version, git_sha, deployed_at, bundle_bytes, status, note, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(id, hubVersion, gitSha, nowMs, bundleBytes, status, note, nowMs)
    .run();
  const row = await db
    .prepare("SELECT id, hub_version, git_sha, deployed_at, bundle_bytes, status, note, created_at FROM hub_deploys WHERE id = ?")
    .bind(id)
    .first<HubDeployRow>();
  if (!row) return { ok: false, error: "record_failed" };
  return { ok: true, deploy: row, duplicate: false };
}

/** List deploy history, newest first. `limit` capped at 50. */
export async function listDeploys(db: D1Like, limit = 50): Promise<HubDeployRow[]> {
  const cap = Number.isFinite(limit) ? Math.min(50, Math.max(1, Math.floor(limit))) : 50;
  const res = await db
    .prepare(
      "SELECT id, hub_version, git_sha, deployed_at, bundle_bytes, status, note, created_at FROM hub_deploys ORDER BY deployed_at DESC, id DESC LIMIT ?",
    )
    .bind(cap)
    .all<HubDeployRow>();
  return res.results ?? [];
}
