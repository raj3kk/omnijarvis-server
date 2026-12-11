/**
 * releases.ts — app releases registry (Admin Panel Slice 3, hub v25).
 *
 * One D1 table, `releases` (migration 0023): every published app
 * release is a row. /download + the home-page chip read the CURRENT
 * row (is_current = 1) instead of the hardcoded APK_* constants in
 * site.ts — a new release is published from /admin, not from a code
 * edit. The constants stay only as the pre-migration fallback:
 * getCurrentRelease returns null when the table is missing (the
 * deploy-then-migrate window) and the pages fall back to them.
 *
 * Rules:
 *  - Exactly one current release at a time (setCurrentRelease clears
 *    the flag everywhere first, then sets it on the chosen row).
 *  - A new release is NEVER auto-current: create writes is_current=0
 *    and the admin sets it explicitly (two audit-logged steps).
 *  - The id is `rel-<version>` and immutable; a version can only be
 *    published once (duplicate -> 409 release_exists).
 *  - Validation is fail-closed and names the field only — never a
 *    value (SHA/drive id are public identifiers, but the error
 *    contract stays field-named like the catalog routes).
 */
import type { D1Like } from "./db";

/** One row of the `releases` table (changelog is a JSON array string). */
export interface ReleaseRow {
  id: string;
  version: string;
  version_name: string;
  version_code: number;
  size_bytes: number;
  size_label: string;
  sha256: string;
  drive_file_id: string;
  changelog: string;
  is_current: number;
  created_at: number;
  published_by: string | null;
  // Hub v57 (migration 0046): app self-update policy on the row.
  min_version_code?: number | null;
  update_blocked?: number | null;
  rollback_note?: string | null;
}

/** The shape the API + pages use (changelog parsed, download URL built). */
export interface ReleaseItem {
  id: string;
  version: string;
  version_name: string;
  version_code: number;
  size_bytes: number;
  size_label: string;
  sha256: string;
  drive_file_id: string;
  download_url: string;
  changelog: string[];
  is_current: boolean;
  created_at: number;
  published_by: string | null;
  min_version_code: number;
  update_blocked: boolean;
  rollback_note: string;
}

export function releaseDownloadUrl(driveFileId: string): string {
  return `https://drive.google.com/uc?export=download&id=${driveFileId}`;
}

/** Derive a "16.30 MiB" label from a byte count (fallback only). */
export function sizeLabelForBytes(sizeBytes: number): string {
  return `${(sizeBytes / (1024 * 1024)).toFixed(2)} MiB`;
}

/**
 * Parse one D1 row. A corrupt changelog never breaks the page — it
 * becomes an empty list. A missing size_label is derived from
 * size_bytes so an old row still renders.
 */
export function parseReleaseRow(row: ReleaseRow): ReleaseItem {
  let changelog: string[] = [];
  try {
    const parsed: unknown = JSON.parse(row.changelog ?? "[]");
    if (Array.isArray(parsed)) {
      changelog = parsed.filter((b): b is string => typeof b === "string");
    }
  } catch {
    changelog = [];
  }
  return {
    id: row.id,
    version: row.version,
    version_name: row.version_name,
    version_code: row.version_code,
    size_bytes: row.size_bytes,
    size_label: row.size_label || sizeLabelForBytes(row.size_bytes),
    sha256: row.sha256,
    drive_file_id: row.drive_file_id,
    download_url: releaseDownloadUrl(row.drive_file_id),
    changelog,
    is_current: row.is_current === 1,
    created_at: row.created_at,
    published_by: row.published_by ?? null,
    min_version_code:
      typeof row.min_version_code === "number" && row.min_version_code > 0
        ? Math.floor(row.min_version_code)
        : 0,
    update_blocked: row.update_blocked === 1,
    rollback_note: typeof row.rollback_note === "string" ? row.rollback_note : "",
  };
}

const RELEASE_COLUMNS =
  "id, version, version_name, version_code, size_bytes, size_label, sha256, drive_file_id, changelog, is_current, created_at, published_by, min_version_code, update_blocked, rollback_note";

/**
 * The current release (is_current = 1, newest first). Null when the
 * table has no current row — or when the table does not exist yet
 * (pre-0023): callers fall back to the hardcoded constants in
 * site.ts. The try/catch is the whole point: a missing table must
 * never 500 a public page.
 */
export async function getCurrentRelease(db: D1Like): Promise<ReleaseItem | null> {
  try {
    const row = await db
      .prepare(`SELECT ${RELEASE_COLUMNS} FROM releases WHERE is_current = ? ORDER BY created_at DESC LIMIT 1`)
      .bind(1)
      .first<ReleaseRow>();
    return row ? parseReleaseRow(row) : null;
  } catch {
    return null;
  }
}

/** Every release, newest first (admin list — includes non-current rows). */
export async function listReleases(db: D1Like): Promise<ReleaseItem[]> {
  const res = await db
    .prepare(`SELECT ${RELEASE_COLUMNS} FROM releases ORDER BY created_at DESC`)
    .all<ReleaseRow>();
  return (res.results ?? []).map(parseReleaseRow);
}

export interface CreateReleaseInput {
  version: string;
  version_name: string;
  version_code: number;
  size_bytes: number;
  size_label: string;
  sha256: string;
  drive_file_id: string;
  changelog: string[];
  published_by?: string;
  min_version_code?: number;
  update_blocked?: boolean;
  rollback_note?: string;
}

export type CreateReleaseResult =
  | { ok: true; release: ReleaseItem }
  | { ok: false; error: string; detail?: string };

const VERSION_RE = /^\d+\.\d+\.\d+$/;
const SHA256_RE = /^[0-9a-f]{64}$/;
const DRIVE_ID_RE = /^[A-Za-z0-9_-]{10,}$/;
const MAX_CHANGELOG_BULLETS = 20;
const MAX_BULLET_CHARS = 500;

/**
 * Create a release (is_current = 0 — the admin sets it explicitly
 * afterwards). Fail-closed order: version -> version_name ->
 * version_code -> size_bytes -> size_label -> sha256 -> drive_file_id
 * -> changelog -> duplicate check.
 */
export async function createRelease(
  db: D1Like,
  input: CreateReleaseInput,
  nowMs: number = Date.now(),
): Promise<CreateReleaseResult> {
  const version = typeof input.version === "string" ? input.version.trim() : "";
  if (!VERSION_RE.test(version)) {
    return { ok: false, error: "invalid_version", detail: "version must look like 1.32.0" };
  }
  const versionName = typeof input.version_name === "string" ? input.version_name.trim() : "";
  if (!versionName || versionName.length > 64) {
    return { ok: false, error: "invalid_version_name" };
  }
  const versionCode = input.version_code;
  if (!Number.isInteger(versionCode) || versionCode < 1 || versionCode > 999999) {
    return { ok: false, error: "invalid_version_code" };
  }
  const sizeBytes = input.size_bytes;
  if (!Number.isInteger(sizeBytes) || sizeBytes <= 0) {
    return { ok: false, error: "invalid_size_bytes" };
  }
  const sizeLabel = typeof input.size_label === "string" ? input.size_label.trim() : "";
  if (!sizeLabel || sizeLabel.length > 32) {
    return { ok: false, error: "invalid_size_label" };
  }
  const sha256 = typeof input.sha256 === "string" ? input.sha256.trim() : "";
  if (!SHA256_RE.test(sha256)) {
    return { ok: false, error: "invalid_sha256", detail: "sha256 must be 64 lowercase hex chars" };
  }
  const driveFileId = typeof input.drive_file_id === "string" ? input.drive_file_id.trim() : "";
  if (!DRIVE_ID_RE.test(driveFileId)) {
    return { ok: false, error: "invalid_drive_file_id" };
  }
  const changelog = Array.isArray(input.changelog) ? input.changelog : [];
  if (
    changelog.length < 1 ||
    changelog.length > MAX_CHANGELOG_BULLETS ||
    changelog.some((b) => typeof b !== "string" || !b.trim() || b.trim().length > MAX_BULLET_CHARS)
  ) {
    return { ok: false, error: "invalid_changelog", detail: "1-20 non-empty bullets, each at most 500 chars" };
  }
  const cleanBullets = changelog.map((b) => b.trim());
  const id = `rel-${version}`;
  const existing = await db.prepare("SELECT id FROM releases WHERE id = ?").bind(id).first<{ id: string }>();
  if (existing) return { ok: false, error: "release_exists" };
  const row: ReleaseRow = {
    id,
    version,
    version_name: versionName,
    version_code: versionCode,
    size_bytes: sizeBytes,
    size_label: sizeLabel,
    sha256,
    drive_file_id: driveFileId,
    changelog: JSON.stringify(cleanBullets),
    is_current: 0,
    created_at: nowMs,
    published_by: typeof input.published_by === "string" ? input.published_by : "admin",
    min_version_code:
      Number.isInteger(input.min_version_code) && (input.min_version_code as number) > 0
        ? (input.min_version_code as number)
        : 0,
    update_blocked: input.update_blocked === true ? 1 : 0,
    rollback_note:
      typeof input.rollback_note === "string" ? input.rollback_note.trim().slice(0, 500) : "",
  };
  await db
    .prepare(
      `INSERT INTO releases (${RELEASE_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      row.id,
      row.version,
      row.version_name,
      row.version_code,
      row.size_bytes,
      row.size_label,
      row.sha256,
      row.drive_file_id,
      row.changelog,
      row.is_current,
      row.created_at,
      row.published_by,
      row.min_version_code ?? 0,
      row.update_blocked ?? 0,
      row.rollback_note ?? "",
    )
    .run();
  return { ok: true, release: parseReleaseRow(row) };
}

/**
 * Set the current release (exactly one at a time). Clears the flag on
 * every row that has it, then sets it on the chosen row. Idempotent:
 * setting the already-current release again is a no-op success.
 * A missing id is release_not_found — nothing is cleared in that case
 * (the existence check runs first).
 */
export async function setCurrentRelease(
  db: D1Like,
  releaseId: string,
): Promise<{ ok: true; release: ReleaseItem } | { ok: false; error: string }> {
  const row = await db
    .prepare(`SELECT ${RELEASE_COLUMNS} FROM releases WHERE id = ?`)
    .bind(releaseId)
    .first<ReleaseRow>();
  if (!row) return { ok: false, error: "release_not_found" };
  await db.prepare("UPDATE releases SET is_current = ? WHERE is_current = ?").bind(0, 1).run();
  await db.prepare("UPDATE releases SET is_current = ? WHERE id = ?").bind(1, releaseId).run();
  return { ok: true, release: parseReleaseRow({ ...row, is_current: 1 }) };
}

/**
 * Test seed (mirrors migration 0023): 1.28.3 as history + 1.31.0 as
 * the current release. Tests call this instead of running the
 * migration SQL — the values must stay identical to the migration.
 */
export async function seedReleases(db: D1Like): Promise<void> {
  const rows: ReleaseRow[] = [
    {
      id: "rel-1.28.3",
      version: "1.28.3",
      version_name: "1.28.3-PRO",
      version_code: 68,
      size_bytes: 17008556,
      size_label: "16.22 MiB",
      sha256: "c5fa494b3effacca9904f0ee23237c0c54f812a8257649947a4c050030f5e476",
      drive_file_id: "18JoYIvcM47EYPIhvhH-iATxSTpJHGnKm",
      changelog: JSON.stringify([
        "Busy line now keeps its promise — say something while a job is running and Jarvis parks your question, then answers it by itself when the job ends (no more repeating yourself)",
        "A second question during a long chat answer no longer silently kills the first one — it gets the busy line and is parked instead",
        "Auto-on when the internet returns — if Jarvis was stopped, the backstop restarts it within ~15 minutes of internet coming back, even with no job pending (auto-start must be ON)",
        "Jarvis says so when it can’t see the screen — one chat line when Accessibility is off, instead of failing silently",
        "A parked question expires after ~5 minutes — an old question is dropped instead of answered late",
        "Everything else unchanged — Talker, Executor, browser, overlay, Trained Jarvis, FCM, pairing, Skills tab",
      ]),
      is_current: 0,
      created_at: 1796403480000,
      published_by: "admin",
    },
    {
      id: "rel-1.31.0",
      version: "1.31.0",
      version_name: "1.31.0-PRO",
      version_code: 74,
      size_bytes: 17090648,
      size_label: "16.30 MiB",
      sha256: "2b941e31a870d80ab76dce1ba40a41b8bb2f6d5637b6ed7eaedfef2f0686e124",
      drive_file_id: "1csNzPDCHrdd1WlIE-KrEAG-k3NalyLvy",
      changelog: JSON.stringify([
        "Skills update — a skill with a newer version shows 'Update available' and updates on tap",
        "Skills prune — past 100 skills the oldest, least-used ENABLED skill is removed, and Jarvis says so in chat",
        "Plan recall — a plan that failed before is remembered when planning the same job again, so failed steps are not repeated",
        "Long jobs in phases — jobs over 8 steps run in two phases; phase 2 starts by itself with phase 1's result",
        "Browser camera — a photo upload in the browser offers Camera; denying permission opens the gallery picker instead, never a crash",
        "Privacy — trained docs are redacted before syncing to the hub (phone, email, UPI, Aadhaar, PAN and account numbers become [redacted])",
        "FCM nudge — a due-job push wakes the service first, so scheduled jobs run on time even with the app closed",
      ]),
      is_current: 1,
      created_at: 1796434980000,
      published_by: "admin",
    },
  ];
  for (const row of rows) {
    await db
      .prepare(`INSERT INTO releases (${RELEASE_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .bind(
        row.id,
        row.version,
        row.version_name,
        row.version_code,
        row.size_bytes,
        row.size_label,
        row.sha256,
        row.drive_file_id,
        row.changelog,
        row.is_current,
        row.created_at,
        row.published_by,
        row.min_version_code ?? 0,
        row.update_blocked ?? 0,
        row.rollback_note ?? "",
      )
      .run();
  }
}

/**
 * Hub v57 — app self-update check (GET /api/app/update). Public:
 * release facts are already on /download; no personal data in or out.
 * Kill-switch (update_blocked) wins over everything: a blocked current
 * release is never offered, even to a below-minimum install (the note
 * explains; force-updating into a known-bad build is worse).
 */
export interface AppUpdateCheck {
  current_version_code: number;
  update_available: boolean;
  force_update: boolean;
  update_blocked: boolean;
  min_version_code: number;
  rollback_note: string;
  install_note: string;
  latest: ReleaseItem | null;
}

export const UPDATE_INSTALL_NOTE =
  "Naya version purane ke upar hi install karo — app uninstall mat karo, warna data aur pairing chali jayegi.";

export function appUpdateCheck(
  latest: ReleaseItem | null,
  currentVersionCode: number,
): AppUpdateCheck {
  const vc = Number.isInteger(currentVersionCode) && currentVersionCode > 0
    ? currentVersionCode
    : 0;
  if (!latest) {
    return {
      current_version_code: vc,
      update_available: false,
      force_update: false,
      update_blocked: false,
      min_version_code: 0,
      rollback_note: "",
      install_note: UPDATE_INSTALL_NOTE,
      latest: null,
    };
  }
  const blocked = latest.update_blocked === true;
  const newer = latest.version_code > vc;
  const belowMin = latest.min_version_code > 0 && vc > 0 && vc < latest.min_version_code;
  return {
    current_version_code: vc,
    update_available: !blocked && newer,
    force_update: !blocked && newer && belowMin,
    update_blocked: blocked,
    min_version_code: latest.min_version_code,
    rollback_note: latest.rollback_note,
    install_note: UPDATE_INSTALL_NOTE,
    latest,
  };
}

/** Admin: set min-version / kill-switch / rollback note on a release. */
export async function setReleaseUpdatePolicy(
  db: D1Like,
  releaseId: string,
  policy: { min_version_code?: number; update_blocked?: boolean; rollback_note?: string },
): Promise<{ ok: true; release: ReleaseItem } | { ok: false; error: string }> {
  const row = await db
    .prepare(`SELECT ${RELEASE_COLUMNS} FROM releases WHERE id = ?`)
    .bind(releaseId)
    .first<ReleaseRow>();
  if (!row) return { ok: false, error: "release_not_found" };
  const minVc =
    policy.min_version_code === undefined
      ? (row.min_version_code ?? 0)
      : Number.isInteger(policy.min_version_code) &&
          policy.min_version_code >= 0 &&
          policy.min_version_code <= 999999
        ? policy.min_version_code
        : -1;
  if (minVc < 0) return { ok: false, error: "invalid_min_version_code" };
  const blocked =
    policy.update_blocked === undefined
      ? (row.update_blocked ?? 0)
      : policy.update_blocked
        ? 1
        : 0;
  const note =
    policy.rollback_note === undefined
      ? (row.rollback_note ?? "")
      : String(policy.rollback_note).trim().slice(0, 500);
  await db
    .prepare(
      "UPDATE releases SET min_version_code = ?, update_blocked = ?, rollback_note = ? WHERE id = ?",
    )
    .bind(minVc, blocked, note, releaseId)
    .run();
  return {
    ok: true,
    release: parseReleaseRow({
      ...row,
      min_version_code: minVc,
      update_blocked: blocked,
      rollback_note: note,
    }),
  };
}
