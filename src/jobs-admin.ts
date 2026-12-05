/**
 * jobs-admin.ts — Admin Panel Slice 5 (hub v27): jobs control + diagnostics.
 *
 * The /admin Jobs list was read-only (dashboard counts + the 10 most
 * recent jobs from adminOverview). This module is the control half the
 * design's M6 names: list/detail Main Executor jobs, pause / resume /
 * cancel / retry / step them, a diagnostics view (hub health, last
 * scheduler tick, queue depths, recent failures), a traces explorer,
 * the admin_audit viewer, and the owner-device lookup for the FCM
 * test-push (the route itself lives in hub.ts — it calls sendFcm).
 *
 * Status model (main_jobs.status is a plain TEXT value — no schema
 * change in this slice, design §3.4):
 * - "paused" — admin-held. The cron tick never steps it
 *   (listPendingMainJobs only picks the steppable set) and runMainStep
 *   refuses it with job_paused. Resume returns it to a steppable
 *   status derived from whether a plan exists.
 * - "cancelled" — terminal. It is in runMainStep's terminal list, so
 *   a cancelled job can never be stepped again and can never merge —
 *   the same rule as today (jobs never merge without a PR).
 * - Resume/retry target: a job WITH a plan goes back to "editing"
 *   (stepEdit routes to validating when no steps remain); a job
 *   WITHOUT a plan goes back to "received" (stepLocalize rebuilds
 *   it). stepEdit fails a plan-less job with no_plan, so the
 *   distinction is load-bearing, not cosmetic.
 *
 * Privacy: the jobs list shows the ask truncated to 80 chars (same
 * precedent as the dashboard Jobs table in admin.ts). The detail
 * route returns the full ask + plan + transcript — the owner's own
 * tenant data, explicit drill-down only. The traces list truncates
 * detail to 500 chars. No FCM token, key, or secret value is ever
 * returned by any function here (the test-push route returns the
 * send result only — message_id on success, error enum otherwise).
 */
import type { D1Like } from "./db";
import {
  appendTranscript,
  getMainJob,
  parsePlan,
  parseTranscript,
  updateMainJob,
  type MainJob,
  type MainJobStatus,
} from "./main";
import { isLangfuseConfigured, isSentryConfigured, langfuseHost } from "./observability";
import { upstashStatus } from "./ratelimit";

/** All main_jobs statuses, including the two Slice 5 admin states. */
export const JOB_STATUSES: MainJobStatus[] = [
  "received",
  "planned",
  "editing",
  "validating",
  "pr_open",
  "pr_open_needs_work",
  "parked",
  "partial",
  "done",
  "failed",
  "blocked_token",
  "paused",
  "cancelled",
];

/** Terminal for stepping — a job here is never stepped again. */
export const JOB_TERMINAL_STATUSES: MainJobStatus[] = [
  "pr_open",
  "pr_open_needs_work",
  "done",
  "failed",
  "cancelled",
];

/** Statuses the admin may cancel from (everything not terminal). */
export const JOB_CANCELLABLE_STATUSES: MainJobStatus[] = [
  "received",
  "planned",
  "editing",
  "validating",
  "blocked_token",
  "parked",
  "partial",
  "paused",
];

/** Statuses the admin may pause from (the tick-steppable set). */
export const JOB_PAUSABLE_STATUSES: MainJobStatus[] = [
  "received",
  "planned",
  "editing",
  "validating",
  "blocked_token",
];

/** Max rows per admin jobs list call. */
export const JOB_LIST_LIMIT = 50;
/** Ask preview cap in the jobs list (identification only). */
export const JOB_ASK_PREVIEW_CHARS = 80;
/** Error preview cap in the jobs list / diagnostics. */
export const JOB_ERROR_PREVIEW_CHARS = 200;
/** Trace detail cap in the traces explorer. */
export const TRACE_DETAIL_PREVIEW_CHARS = 500;
/** Max rows per admin audit-log call. */
export const AUDIT_LIST_LIMIT = 50;
/** Max rows per traces explorer call. */
export const TRACES_LIST_LIMIT = 50;
/** Max scheduled-job rows in diagnostics. */
export const DIAG_SCHEDULED_JOBS_LIMIT = 50;
/** Max recent failures shown in diagnostics. */
export const DIAG_FAILURES_LIMIT = 5;

// ---------------------------------------------------------------- jobs list

/** One main_jobs row, list shape (ask truncated). */
export interface AdminJobItem {
  id: string;
  tenant_id: string;
  ask: string;
  repo: string;
  branch: string | null;
  status: string;
  mode: string;
  pr_url: string | null;
  pr_number: number | null;
  ci_status: string | null;
  steps_used: number;
  retries_used: number;
  error: string | null;
  created_at: number;
  updated_at: number;
}

interface JobListRow {
  id: string;
  tenant_id: string;
  ask: string;
  repo: string;
  branch: string | null;
  status: string;
  mode: string;
  pr_url: string | null;
  pr_number: number | null;
  ci_status: string | null;
  steps_used: number;
  retries_used: number;
  error: string | null;
  created_at: number;
  updated_at: number;
}

const JOB_LIST_COLUMNS =
  "id, tenant_id, ask, repo, branch, status, mode, pr_url, pr_number, ci_status, steps_used, retries_used, error, created_at, updated_at";

/** Truncate free text for a list row (identification only). */
export function previewText(text: string, maxChars: number): string {
  const t = (text ?? "").trim();
  return t.length <= maxChars ? t : t.slice(0, maxChars) + "…";
}

function toJobItem(row: JobListRow): AdminJobItem {
  return {
    id: row.id,
    tenant_id: row.tenant_id,
    ask: previewText(row.ask, JOB_ASK_PREVIEW_CHARS),
    repo: row.repo,
    branch: row.branch,
    status: row.status,
    mode: row.mode,
    pr_url: row.pr_url,
    pr_number: row.pr_number,
    ci_status: row.ci_status,
    steps_used: row.steps_used,
    retries_used: row.retries_used,
    error: row.error ? previewText(row.error, JOB_ERROR_PREVIEW_CHARS) : null,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

/**
 * List Main Executor jobs, newest first. An optional status filter is
 * validated by the caller (unknown status → the route answers 400).
 */
export async function listAdminJobs(
  db: D1Like,
  opts: { status?: MainJobStatus; limit?: number } = {},
): Promise<AdminJobItem[]> {
  const limit = Math.min(Math.max(opts.limit ?? JOB_LIST_LIMIT, 1), JOB_LIST_LIMIT);
  const res = opts.status
    ? await db
        .prepare(`SELECT ${JOB_LIST_COLUMNS} FROM main_jobs WHERE status = ? ORDER BY created_at DESC LIMIT ?`)
        .bind(opts.status, limit)
        .all<JobListRow>()
    : await db
        .prepare(`SELECT ${JOB_LIST_COLUMNS} FROM main_jobs ORDER BY created_at DESC LIMIT ?`)
        .bind(limit)
        .all<JobListRow>();
  return (res.results ?? []).map(toJobItem);
}

// ---------------------------------------------------------------- job detail

/**
 * One job, full detail — the same shape as GET /api/main/jobs/:id
 * (full ask, parsed plan, last 50 transcript entries). Explicit
 * drill-down only; the list never carries this much text.
 */
export function toAdminJobDetail(job: MainJob): Record<string, unknown> {
  const entries = parseTranscript(job);
  let plan: unknown = null;
  try {
    plan = job.plan ? JSON.parse(job.plan) : null;
  } catch {
    plan = null;
  }
  return {
    id: job.id,
    tenant_id: job.tenant_id,
    ask: job.ask,
    repo: job.repo,
    base_branch: job.base_branch,
    branch: job.branch,
    status: job.status,
    mode: job.mode,
    pr_url: job.pr_url,
    pr_number: job.pr_number,
    ci_status: job.ci_status,
    scan_verdict: job.scan_verdict,
    llm_calls: job.llm_calls,
    steps_used: job.steps_used,
    retries_used: job.retries_used,
    error: job.error,
    error_code: job.error_code,
    created_at: job.created_at,
    updated_at: job.updated_at,
    plan,
    transcript: entries.slice(-50),
  };
}

// ------------------------------------------------------- job state machine

export type JobTransitionError =
  | "job_not_found"
  | "job_not_cancellable"
  | "job_not_pausable"
  | "job_not_resumable"
  | "job_not_retryable";

export type JobTransitionResult =
  | { ok: true; job: MainJob }
  | { ok: false; error: JobTransitionError; detail?: string };

/**
 * The steppable status a paused/failed job returns to. A job WITH a
 * plan goes to "editing"; a job WITHOUT one goes to "received" —
 * stepEdit fails a plan-less job with no_plan, so this distinction
 * decides whether the resume actually runs.
 */
export function resumeStatusFor(job: MainJob): MainJobStatus {
  return parsePlan(job) ? "editing" : "received";
}

async function transitionJob(
  db: D1Like,
  jobId: string,
  allowedFrom: MainJobStatus[],
  notAllowedError: Exclude<JobTransitionError, "job_not_found">,
  to: MainJobStatus,
  patch: Partial<Pick<MainJob, "error" | "error_code">>,
  phase: string,
  note: string,
): Promise<JobTransitionResult> {
  const job = await getMainJob(db, jobId);
  if (!job) return { ok: false, error: "job_not_found" };
  if (!allowedFrom.includes(job.status)) {
    return { ok: false, error: notAllowedError, detail: `job is ${job.status}` };
  }
  await updateMainJob(db, job.id, { status: to, ...patch });
  const updated = (await getMainJob(db, job.id)) ?? job;
  await appendTranscript(db, updated, { phase, note });
  const finalJob = (await getMainJob(db, job.id)) ?? updated;
  return { ok: true, job: finalJob };
}

/**
 * Cancel a job. From any non-terminal status; terminal jobs (done,
 * failed, pr_open, …) are already finished and answer 409. A
 * cancelled job is in runMainStep's terminal list, so it can never
 * be stepped again and can never merge.
 */
export async function cancelMainJob(db: D1Like, jobId: string): Promise<JobTransitionResult> {
  return transitionJob(
    db,
    jobId,
    JOB_CANCELLABLE_STATUSES,
    "job_not_cancellable",
    "cancelled",
    { error: "Cancelled by admin.", error_code: null },
    "admin_cancel",
    "Cancelled by admin.",
  );
}

/** Pause a job (tick-steppable statuses only — a parked/partial job is already waiting). */
export async function pauseMainJob(db: D1Like, jobId: string): Promise<JobTransitionResult> {
  return transitionJob(
    db,
    jobId,
    JOB_PAUSABLE_STATUSES,
    "job_not_pausable",
    "paused",
    {},
    "admin_pause",
    "Paused by admin — the cron tick will skip it until resumed.",
  );
}

/** Resume a paused job back to a steppable status. */
export async function resumeMainJob(db: D1Like, jobId: string): Promise<JobTransitionResult> {
  const job = await getMainJob(db, jobId);
  if (!job) return { ok: false, error: "job_not_found" };
  if (job.status !== "paused") {
    return { ok: false, error: "job_not_resumable", detail: `job is ${job.status}` };
  }
  const to = resumeStatusFor(job);
  await updateMainJob(db, job.id, { status: to, error: null, error_code: null });
  const updated = (await getMainJob(db, job.id)) ?? job;
  await appendTranscript(db, updated, { phase: "admin_resume", note: `Resumed by admin → ${to}.` });
  const finalJob = (await getMainJob(db, job.id)) ?? updated;
  return { ok: true, job: finalJob };
}

/**
 * Retry a failed job: back to a steppable status, error cleared, and
 * retries_used + 1 (the retry is counted, like the CI-fix rounds in
 * stepValidate). Only failed jobs are retryable.
 */
export async function retryMainJob(db: D1Like, jobId: string): Promise<JobTransitionResult> {
  const job = await getMainJob(db, jobId);
  if (!job) return { ok: false, error: "job_not_found" };
  if (job.status !== "failed") {
    return { ok: false, error: "job_not_retryable", detail: `job is ${job.status}` };
  }
  const to = resumeStatusFor(job);
  await updateMainJob(db, job.id, {
    status: to,
    error: null,
    error_code: null,
    retries_used: job.retries_used + 1,
  });
  const updated = (await getMainJob(db, job.id)) ?? job;
  await appendTranscript(db, updated, {
    phase: "admin_retry",
    note: `Retried by admin → ${to} (retry #${job.retries_used + 1}).`,
  });
  const finalJob = (await getMainJob(db, job.id)) ?? updated;
  return { ok: true, job: finalJob };
}

// ---------------------------------------------------------------- audit log

/** One admin_audit row, newest-first shape (detail parsed, null on corrupt JSON). */
export interface AdminAuditItem {
  actor: string;
  action: string;
  target: string | null;
  detail: Record<string, unknown> | null;
  created_at: number;
}

/** The audit-log viewer: every mutating admin action, newest first. */
export async function listAdminAudit(db: D1Like, limit = AUDIT_LIST_LIMIT): Promise<AdminAuditItem[]> {
  const capped = Math.min(Math.max(limit, 1), 100);
  const res = await db
    .prepare("SELECT actor, action, target, detail, created_at FROM admin_audit ORDER BY created_at DESC LIMIT ?")
    .bind(capped)
    .all<{ actor: string; action: string; target: string | null; detail: string | null; created_at: number }>();
  return (res.results ?? []).map((r) => {
    let detail: Record<string, unknown> | null = null;
    if (r.detail) {
      try {
        const parsed: unknown = JSON.parse(r.detail);
        detail =
          parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)
            ? (parsed as Record<string, unknown>)
            : null;
      } catch {
        detail = null;
      }
    }
    return { actor: r.actor, action: r.action, target: r.target, detail, created_at: r.created_at };
  });
}

// -------------------------------------------------------------- traces view

/** One traces row, list shape (detail truncated — identification only). */
export interface AdminTraceItem {
  id: number;
  tenant_id: string;
  device_id: string;
  kind: string;
  detail: string;
  created_at: number;
}

/**
 * Traces explorer: newest first, optional kind / tenant_id filter.
 * Detail is truncated — the full row is diagnostic text, and the
 * list view never needs all of it.
 */
export async function listAdminTraces(
  db: D1Like,
  opts: { kind?: string; tenantId?: string; limit?: number } = {},
): Promise<AdminTraceItem[]> {
  const limit = Math.min(Math.max(opts.limit ?? TRACES_LIST_LIMIT, 1), 100);
  const where: string[] = [];
  const values: unknown[] = [];
  if (opts.kind) {
    where.push("kind = ?");
    values.push(opts.kind);
  }
  if (opts.tenantId) {
    where.push("tenant_id = ?");
    values.push(opts.tenantId);
  }
  const sql =
    "SELECT id, tenant_id, device_id, kind, detail, created_at FROM traces" +
    (where.length ? ` WHERE ${where.join(" AND ")}` : "") +
    " ORDER BY id DESC LIMIT ?";
  const res = await db
    .prepare(sql)
    .bind(...values, limit)
    .all<{ id: number; tenant_id: string; device_id: string; kind: string; detail: string; created_at: number }>();
  return (res.results ?? []).map((r) => ({
    id: r.id,
    tenant_id: r.tenant_id,
    device_id: r.device_id,
    kind: r.kind,
    detail: previewText(r.detail, TRACE_DETAIL_PREVIEW_CHARS),
    created_at: r.created_at,
  }));
}

// --------------------------------------------------------------- diagnostics

/** The observability env vars diagnostics reads (flags only, never keys/DSNs). */
export interface DiagnosticsEnv {
  LANGFUSE_PUBLIC_KEY?: string;
  LANGFUSE_SECRET_KEY?: string;
  LANGFUSE_HOST?: string;
  LANGFUSE_BASE_URL?: string;
  SENTRY_DSN?: string;
  UPSTASH_REDIS_REST_URL?: string;
  UPSTASH_REDIS_REST_TOKEN?: string;
}

export interface AdminDiagnostics {
  version: string;
  cron: {
    last_tick_at: number | null;
    last_tick_source: string | null;
    cadence_s: number | null;
    ticks_last_hour: number;
    enabled_jobs: number;
    due_jobs: number;
    total_jobs: number;
  };
  jobs: {
    total: number;
    by_status: Record<string, number>;
    failed: Array<{ id: string; ask: string; error: string | null; updated_at: number }>;
  };
  scheduled_jobs: {
    total: number;
    enabled: number;
    due: number;
    rows: Array<{
      id: string;
      tenant_id: string;
      cron_expr: string;
      command: string;
      enabled: boolean;
      last_run_at: number | null;
      next_run_at: number | null;
    }>;
  };
  fcm: {
    tokens: number;
    recent_sends: Array<{ id: string; kind: string; status: string; created_at: number }>;
  };
  failures: {
    step_failures: Array<{ created_at: number; job_id: string | null; error: string | null }>;
  };
  observability: {
    langfuse: { configured: boolean; host: string | null };
    sentry: { configured: boolean };
    upstash: { configured: boolean };
  };
}

/**
 * Diagnostics view: hub health, last scheduler tick, queue depths,
 * recent failures. Read-only, metadata only — no token, key, or
 * secret value is ever in the result (observability is flags only).
 * The cron-tick queries mirror GET /api/cron/status (same source of
 * truth, same staleness signal when the CF trigger is down).
 */
export async function adminDiagnostics(
  db: D1Like,
  env: DiagnosticsEnv,
  version: string,
): Promise<AdminDiagnostics> {
  const nowMs = Date.now();
  const hourAgo = nowMs - 3_600_000;

  const lastTicks = await db
    .prepare("SELECT detail, created_at FROM traces WHERE tenant_id = ? AND kind = ? ORDER BY id DESC LIMIT 2")
    .bind("system", "cron_trigger")
    .all<{ detail: string; created_at: number }>();
  const lastTwo = lastTicks.results ?? [];
  const recentTicks = await db
    .prepare("SELECT created_at FROM traces WHERE tenant_id = ? AND kind = ? AND created_at >= ? ORDER BY id DESC LIMIT 20")
    .bind("system", "cron_trigger", hourAgo)
    .all<{ created_at: number }>();
  const ticksLastHour = (recentTicks.results ?? []).length;
  let lastTickSource: string | null = null;
  if (lastTwo[0]) {
    try {
      const d = JSON.parse(lastTwo[0].detail) as { source?: string };
      lastTickSource = typeof d.source === "string" ? d.source : null;
    } catch {
      lastTickSource = null;
    }
  }
  const cadenceS = lastTwo.length >= 2 ? Math.round((lastTwo[0].created_at - lastTwo[1].created_at) / 1000) : null;

  const jobStatuses = await db.prepare("SELECT status FROM main_jobs").all<{ status: string }>();
  const byStatus: Record<string, number> = {};
  for (const r of jobStatuses.results ?? []) {
    byStatus[r.status] = (byStatus[r.status] ?? 0) + 1;
  }
  const totalJobs = (jobStatuses.results ?? []).length;
  const failedJobs = await db
    .prepare("SELECT id, ask, error, updated_at FROM main_jobs WHERE status = ? ORDER BY updated_at DESC LIMIT ?")
    .bind("failed", DIAG_FAILURES_LIMIT)
    .all<{ id: string; ask: string; error: string | null; updated_at: number }>();

  const schedRows = await db
    .prepare("SELECT id, tenant_id, cron_expr, command, enabled, last_run_at, next_run_at FROM scheduled_jobs ORDER BY created_at DESC LIMIT ?")
    .bind(DIAG_SCHEDULED_JOBS_LIMIT)
    .all<{
      id: string;
      tenant_id: string;
      cron_expr: string;
      command: string;
      enabled: number;
      last_run_at: number | null;
      next_run_at: number | null;
    }>();
  const sched = schedRows.results ?? [];
  const schedEnabled = sched.filter((j) => j.enabled === 1).length;
  const schedDue = sched.filter((j) => j.enabled === 1 && j.next_run_at !== null && j.next_run_at <= nowMs).length;

  const fcmCount = await db.prepare("SELECT COUNT(*) AS n FROM fcm_tokens").bind().first<{ n: number }>();
  const fcmSends = await db
    .prepare("SELECT id, kind, status, created_at FROM fcm_sends ORDER BY created_at DESC LIMIT ?")
    .bind(DIAG_FAILURES_LIMIT)
    .all<{ id: string; kind: string; status: string; created_at: number }>();

  const stepFails = await db
    .prepare("SELECT detail, created_at FROM traces WHERE kind = ? ORDER BY id DESC LIMIT ?")
    .bind("main_step_failed", DIAG_FAILURES_LIMIT)
    .all<{ detail: string; created_at: number }>();
  const stepFailures = (stepFails.results ?? []).map((r) => {
    let jobId: string | null = null;
    let error: string | null = null;
    try {
      const d = JSON.parse(r.detail) as { job_id?: string; error?: string };
      jobId = typeof d.job_id === "string" ? d.job_id : null;
      error = typeof d.error === "string" ? d.error : null;
    } catch {
      jobId = null;
      error = null;
    }
    return { created_at: r.created_at, job_id: jobId, error };
  });

  const langfuseConfigured = isLangfuseConfigured(env);
  return {
    version,
    cron: {
      last_tick_at: lastTwo[0]?.created_at ?? null,
      last_tick_source: lastTickSource,
      cadence_s: cadenceS,
      ticks_last_hour: ticksLastHour,
      enabled_jobs: schedEnabled,
      due_jobs: schedDue,
      total_jobs: sched.length,
    },
    jobs: {
      total: totalJobs,
      by_status: byStatus,
      failed: (failedJobs.results ?? []).map((j) => ({
        id: j.id,
        ask: previewText(j.ask, JOB_ASK_PREVIEW_CHARS),
        error: j.error ? previewText(j.error, JOB_ERROR_PREVIEW_CHARS) : null,
        updated_at: j.updated_at,
      })),
    },
    scheduled_jobs: {
      total: sched.length,
      enabled: schedEnabled,
      due: schedDue,
      rows: sched.map((j) => ({
        id: j.id,
        tenant_id: j.tenant_id,
        cron_expr: j.cron_expr,
        command: previewText(j.command, JOB_ASK_PREVIEW_CHARS),
        enabled: j.enabled === 1,
        last_run_at: j.last_run_at,
        next_run_at: j.next_run_at,
      })),
    },
    fcm: {
      tokens: fcmCount?.n ?? 0,
      recent_sends: (fcmSends.results ?? []).map((s) => ({
        id: s.id,
        kind: s.kind,
        status: s.status,
        created_at: s.created_at,
      })),
    },
    failures: { step_failures: stepFailures },
    observability: {
      langfuse: { configured: langfuseConfigured, host: langfuseConfigured ? langfuseHost(env) : null },
      sentry: { configured: isSentryConfigured(env) },
      upstash: upstashStatus(env),
    },
  };
}

// ------------------------------------------------------------ FCM test-push

/**
 * The owner's test-push target: the most recently seen ENABLED
 * device of the given tenant. Returns the device_id only — the FCM
 * token itself is never read out by any admin route.
 */
export async function ownerTestDevice(db: D1Like, tenantId: string): Promise<string | null> {
  const row = await db
    .prepare("SELECT device_id FROM devices WHERE tenant_id = ? AND enabled = 1 ORDER BY last_seen DESC LIMIT 1")
    .bind(tenantId)
    .first<{ device_id: string }>();
  return row?.device_id ?? null;
}
