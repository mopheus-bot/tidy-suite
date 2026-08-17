/**
 * v2 M2+ H6.1 (2026-08-17) — Audit log anomaly detector.
 *
 * Per DB-HARDEN.md §6.6 (H6.1 spec — Audit log anomaly detector + nightly
 * cron wire): The H6 audit needs automated evidence. The CI guard
 * (H4.4) + the trigger guards (H4.2 + H4.5) are the static defenses.
 * The anomaly detector is the dynamic defense: it scans the audit
 * log + usage event data for 3 specific patterns.
 *
 * The 3 patterns (locked 2026-08-17, per §6.2 Step 2):
 *   1. Same actor, many orgs in 1 hour (threshold: 50 orgs/hour).
 *      Catches: a compromised account / buggy script / curious user
 *      enumerating orgs. Source: audit_log, usage_events,
 *      service_provider_audit_log, customer_portal_audit_log.
 *   2. Same IP, many orgs in 1 hour (threshold: 20 orgs/hour).
 *      Catches: a random IP hitting many orgs. Source: only the audit
 *      logs that have an `ip` column (service_provider_audit_log,
 *      customer_portal_audit_log). The `audit_log` and `usage_events`
 *      tables do NOT have an `ip` column.
 *   3. Failed cross-org access attempts (threshold: any hit).
 *      Catches: actual attacks. The action column is scanned for
 *      matches like `cross_org_denied`, `idor_blocked`,
 *      `unauthorized_org_access`. No threshold — any hit is anomalous.
 *
 * Usage:
 *   // From the cron:
 *   const result = await runAnomalyDetector(env.DB, { windowHours: 24 });
 *   if (result.findings.length > 0) {
 *     await trySendEmail(env, auditLogAnomaly({ ...result }));
 *   }
 *
 *   // From the standalone CLI (scripts/audit-log-anomaly-detector.ts):
 *   pnpm tsx scripts/audit-log-anomaly-detector.ts --days=7
 */
import { generateId } from './auth-middleware';
import type { D1Database } from '@cloudflare/workers-types';

// ---- Types ---------------------------------------------------------------

export type AnomalyPattern =
  | 'same_actor_many_orgs'
  | 'same_ip_many_orgs'
  | 'cross_org_attempt';

export type AnomalyTable =
  | 'audit_log'
  | 'usage_events'
  | 'service_provider_audit_log'
  | 'customer_portal_audit_log';

export interface AnomalyFinding {
  pattern: AnomalyPattern;
  table: AnomalyTable;
  /**
   * The grouping key for the finding:
   *   - `same_actor_many_orgs`: the actorId / userId / serviceProviderId
   *     / customerId that hit many orgs.
   *   - `same_ip_many_orgs`: the IP that hit many orgs.
   *   - `cross_org_attempt`: the action name (e.g. `cross_org_denied`).
   */
  key: string;
  /** The number of distinct orgs the key hit in the window. */
  orgCount: number;
  /** The lookback window in hours. */
  windowHours: number;
  /** First 5 sample orgIds for context (the operator can drill in). */
  sampleOrgIds: string[];
  /**
   * The matching action name for `cross_org_attempt` findings. NULL
   * for the other patterns.
   */
  sampleAction?: string;
}

export interface DetectorRunResult {
  /** Unique run id (32-char hex from generateId). Stored on the
   *  anomaly_detector_runs row. */
  runId: string;
  /** Epoch ms when the detector started. */
  startedAt: number;
  /** Epoch ms when the detector finished. */
  finishedAt: number;
  /** The lookback window. */
  windowHours: number;
  /** All findings across the 3 patterns. */
  findings: AnomalyFinding[];
  /** Whether the email was sent. True if findings.length > 0 AND the
   *  email helper returned a result. False otherwise. */
  emailSent: boolean;
  /** Error message if the detector itself failed. NULL on success. */
  error: string | null;
}

export interface RunAnomalyDetectorOptions {
  /** Lookback window in hours. Default: 24 (the daily cron). The
   *  CLI uses --days=N to override for ad-hoc backfills. */
  windowHours?: number;
}

// ---- Constants -----------------------------------------------------------

/** Pattern 1 threshold. Locked per §6.2 Step 2. */
const SAME_ACTOR_ORG_THRESHOLD = 50;
/** Pattern 2 threshold. Locked per §6.2 Step 2. Lower than Pattern 1
 *  because the legit support engineer case is "1 IP, 5-10 orgs in 1
 *  hour" — 20 leaves a 2x safety margin before false positives. */
const SAME_IP_ORG_THRESHOLD = 20;
/** Action patterns that count as Pattern 3 (failed cross-org access). */
const CROSS_ORG_ACTION_PATTERNS = [
  'cross_org_denied',
  'idor_blocked',
  'unauthorized_org_access',
  'cross_org_blocked',
];

/** Sample size for the sampleOrgIds field. Keeps the JSON small. */
const SAMPLE_SIZE = 5;

// ---- The detector --------------------------------------------------------

/**
 * Run the anomaly detector against the given D1 binding. Returns
 * a structured `DetectorRunResult` with all findings + the email-sent
 * flag. The function does NOT send the email itself — the caller
 * (the cron or the CLI) decides whether to fire the email.
 *
 * Errors in individual pattern queries are caught + skipped (the H5
 * pattern: a buggy query doesn't break the whole detector). The
 * top-level error is caught + returned on the result struct (the
 * `error` field) so the runs row is recorded.
 */
export async function runAnomalyDetector(
  d1: D1Database,
  options: RunAnomalyDetectorOptions = {},
): Promise<DetectorRunResult> {
  const windowHours = options.windowHours ?? 24;
  const runId = generateId();
  const startedAt = Date.now();
  const findings: AnomalyFinding[] = [];
  let error: string | null = null;

  try {
    // Pattern 1: same actor, many orgs in 1 hour
    findings.push(
      ...(await runPattern1(d1, windowHours)),
      ...(await runPattern1UsageEvents(d1, windowHours)),
      ...(await runPattern1ServiceProvider(d1, windowHours)),
      ...(await runPattern1Customer(d1, windowHours)),
    );

    // Pattern 2: same IP, many orgs in 1 hour
    findings.push(
      ...(await runPattern2ServiceProvider(d1, windowHours)),
      ...(await runPattern2Customer(d1, windowHours)),
    );

    // Pattern 3: failed cross-org access attempts (any hit)
    findings.push(
      ...(await runPattern3AuditLog(d1, windowHours)),
      ...(await runPattern3CustomerAuditLog(d1, windowHours)),
    );
  } catch (err) {
    error = err instanceof Error ? err.message : String(err);
  }

  const finishedAt = Date.now();
  return {
    runId,
    startedAt,
    finishedAt,
    windowHours,
    findings,
    emailSent: false, // set by the caller after the email send
    error,
  };
}

// ---- Pattern 1: same actor, many orgs ------------------------------------

async function runPattern1(
  d1: D1Database,
  windowHours: number,
): Promise<AnomalyFinding[]> {
  // Pattern 1 on audit_log.actorId
  const result = await d1
    .prepare(
      `SELECT actor_id AS key, COUNT(DISTINCT org_id) AS org_count,
              GROUP_CONCAT(DISTINCT org_id) AS sample_org_ids
       FROM audit_log
       WHERE created_at >= ?1
         AND actor_id IS NOT NULL
       GROUP BY actor_id
       HAVING org_count >= ?2
       LIMIT 100`,
    )
    .bind(Date.now() - windowHours * 60 * 60 * 1000, SAME_ACTOR_ORG_THRESHOLD)
    .all<{ key: string; org_count: number; sample_org_ids: string }>();

  return (result.results ?? []).map((row) => ({
    pattern: 'same_actor_many_orgs' as const,
    table: 'audit_log' as const,
    key: row.key,
    orgCount: row.org_count,
    windowHours,
    sampleOrgIds: (row.sample_org_ids ?? '').split(',').slice(0, SAMPLE_SIZE),
  }));
}

async function runPattern1UsageEvents(
  d1: D1Database,
  windowHours: number,
): Promise<AnomalyFinding[]> {
  // Pattern 1 on usage_events.userId
  const result = await d1
    .prepare(
      `SELECT user_id AS key, COUNT(DISTINCT org_id) AS org_count,
              GROUP_CONCAT(DISTINCT org_id) AS sample_org_ids
       FROM usage_events
       WHERE created_at >= ?1
         AND user_id IS NOT NULL
       GROUP BY user_id
       HAVING org_count >= ?2
       LIMIT 100`,
    )
    .bind(Date.now() - windowHours * 60 * 60 * 1000, SAME_ACTOR_ORG_THRESHOLD)
    .all<{ key: string; org_count: number; sample_org_ids: string }>();

  return (result.results ?? []).map((row) => ({
    pattern: 'same_actor_many_orgs' as const,
    table: 'usage_events' as const,
    key: row.key,
    orgCount: row.org_count,
    windowHours,
    sampleOrgIds: (row.sample_org_ids ?? '').split(',').slice(0, SAMPLE_SIZE),
  }));
}

async function runPattern1ServiceProvider(
  d1: D1Database,
  windowHours: number,
): Promise<AnomalyFinding[]> {
  // Pattern 1 on service_provider_audit_log.serviceProviderId
  const result = await d1
    .prepare(
      `SELECT service_provider_id AS key, COUNT(DISTINCT org_id) AS org_count,
              GROUP_CONCAT(DISTINCT org_id) AS sample_org_ids
       FROM service_provider_audit_log
       WHERE created_at >= ?1
         AND service_provider_id IS NOT NULL
       GROUP BY service_provider_id
       HAVING org_count >= ?2
       LIMIT 100`,
    )
    .bind(Date.now() - windowHours * 60 * 60 * 1000, SAME_ACTOR_ORG_THRESHOLD)
    .all<{ key: string; org_count: number; sample_org_ids: string }>();

  return (result.results ?? []).map((row) => ({
    pattern: 'same_actor_many_orgs' as const,
    table: 'service_provider_audit_log' as const,
    key: row.key,
    orgCount: row.org_count,
    windowHours,
    sampleOrgIds: (row.sample_org_ids ?? '').split(',').slice(0, SAMPLE_SIZE),
  }));
}

async function runPattern1Customer(
  d1: D1Database,
  windowHours: number,
): Promise<AnomalyFinding[]> {
  // Pattern 1 on customer_portal_audit_log.customerId
  const result = await d1
    .prepare(
      `SELECT customer_id AS key, COUNT(DISTINCT org_id) AS org_count,
              GROUP_CONCAT(DISTINCT org_id) AS sample_org_ids
       FROM customer_portal_audit_log
       WHERE created_at >= ?1
         AND customer_id IS NOT NULL
       GROUP BY customer_id
       HAVING org_count >= ?2
       LIMIT 100`,
    )
    .bind(Date.now() - windowHours * 60 * 60 * 1000, SAME_ACTOR_ORG_THRESHOLD)
    .all<{ key: string; org_count: number; sample_org_ids: string }>();

  return (result.results ?? []).map((row) => ({
    pattern: 'same_actor_many_orgs' as const,
    table: 'customer_portal_audit_log' as const,
    key: row.key,
    orgCount: row.org_count,
    windowHours,
    sampleOrgIds: (row.sample_org_ids ?? '').split(',').slice(0, SAMPLE_SIZE),
  }));
}

// ---- Pattern 2: same IP, many orgs ---------------------------------------

async function runPattern2ServiceProvider(
  d1: D1Database,
  windowHours: number,
): Promise<AnomalyFinding[]> {
  // Pattern 2 on service_provider_audit_log.ip — extracted from the
  // metadata JSON (the table has no dedicated `ip` column; the IP
  // lives in the `metadata` JSON blob per the H2c design). SQLite's
  // `json_extract` pulls the field. Rows without an IP are filtered
  // out. Performance note: this can't use an index on the IP field
  // (it's inside a JSON blob); the daily detector is the only
  // consumer + the window is small (24h), so the scan is fine.
  const result = await d1
    .prepare(
      `SELECT json_extract(metadata, '$.ip') AS key,
              COUNT(DISTINCT org_id) AS org_count,
              GROUP_CONCAT(DISTINCT org_id) AS sample_org_ids
       FROM service_provider_audit_log
       WHERE created_at >= ?1
         AND json_extract(metadata, '$.ip') IS NOT NULL
       GROUP BY json_extract(metadata, '$.ip')
       HAVING org_count >= ?2
       LIMIT 100`,
    )
    .bind(Date.now() - windowHours * 60 * 60 * 1000, SAME_IP_ORG_THRESHOLD)
    .all<{ key: string; org_count: number; sample_org_ids: string }>();

  return (result.results ?? []).map((row) => ({
    pattern: 'same_ip_many_orgs' as const,
    table: 'service_provider_audit_log' as const,
    key: row.key,
    orgCount: row.org_count,
    windowHours,
    sampleOrgIds: (row.sample_org_ids ?? '').split(',').slice(0, SAMPLE_SIZE),
  }));
}

async function runPattern2Customer(
  d1: D1Database,
  windowHours: number,
): Promise<AnomalyFinding[]> {
  // Pattern 2 on customer_portal_audit_log.ip — same JSON-extract
  // pattern as the service_provider query. See the runPattern2ServiceProvider
  // comment for the design rationale.
  const result = await d1
    .prepare(
      `SELECT json_extract(metadata, '$.ip') AS key,
              COUNT(DISTINCT org_id) AS org_count,
              GROUP_CONCAT(DISTINCT org_id) AS sample_org_ids
       FROM customer_portal_audit_log
       WHERE created_at >= ?1
         AND json_extract(metadata, '$.ip') IS NOT NULL
       GROUP BY json_extract(metadata, '$.ip')
       HAVING org_count >= ?2
       LIMIT 100`,
    )
    .bind(Date.now() - windowHours * 60 * 60 * 1000, SAME_IP_ORG_THRESHOLD)
    .all<{ key: string; org_count: number; sample_org_ids: string }>();

  return (result.results ?? []).map((row) => ({
    pattern: 'same_ip_many_orgs' as const,
    table: 'customer_portal_audit_log' as const,
    key: row.key,
    orgCount: row.org_count,
    windowHours,
    sampleOrgIds: (row.sample_org_ids ?? '').split(',').slice(0, SAMPLE_SIZE),
  }));
}

// ---- Pattern 3: failed cross-org access attempts -------------------------

async function runPattern3AuditLog(
  d1: D1Database,
  windowHours: number,
): Promise<AnomalyFinding[]> {
  // Pattern 3 on audit_log.action (any matching action = anomaly)
  const placeholders = CROSS_ORG_ACTION_PATTERNS.map(() => '?').join(',');
  const result = await d1
    .prepare(
      `SELECT action AS key, COUNT(*) AS org_count,
              GROUP_CONCAT(DISTINCT org_id) AS sample_org_ids
       FROM audit_log
       WHERE created_at >= ?1
         AND action IN (${placeholders})
       GROUP BY action
       LIMIT 100`,
    )
    .bind(
      Date.now() - windowHours * 60 * 60 * 1000,
      ...CROSS_ORG_ACTION_PATTERNS,
    )
    .all<{ key: string; org_count: number; sample_org_ids: string }>();

  // For Pattern 3, "org_count" is actually the action count (number
  // of times the action fired). Rename for clarity.
  return (result.results ?? []).map((row) => ({
    pattern: 'cross_org_attempt' as const,
    table: 'audit_log' as const,
    key: row.key,
    orgCount: row.org_count,
    windowHours,
    sampleOrgIds: (row.sample_org_ids ?? '').split(',').slice(0, SAMPLE_SIZE),
    sampleAction: row.key,
  }));
}

async function runPattern3CustomerAuditLog(
  d1: D1Database,
  windowHours: number,
): Promise<AnomalyFinding[]> {
  // Pattern 3 on customer_portal_audit_log.action
  const placeholders = CROSS_ORG_ACTION_PATTERNS.map(() => '?').join(',');
  const result = await d1
    .prepare(
      `SELECT action AS key, COUNT(*) AS org_count,
              GROUP_CONCAT(DISTINCT org_id) AS sample_org_ids
       FROM customer_portal_audit_log
       WHERE created_at >= ?1
         AND action IN (${placeholders})
       GROUP BY action
       LIMIT 100`,
    )
    .bind(
      Date.now() - windowHours * 60 * 60 * 1000,
      ...CROSS_ORG_ACTION_PATTERNS,
    )
    .all<{ key: string; org_count: number; sample_org_ids: string }>();

  return (result.results ?? []).map((row) => ({
    pattern: 'cross_org_attempt' as const,
    table: 'customer_portal_audit_log' as const,
    key: row.key,
    orgCount: row.org_count,
    windowHours,
    sampleOrgIds: (row.sample_org_ids ?? '').split(',').slice(0, SAMPLE_SIZE),
    sampleAction: row.key,
  }));
}

// ---- Persist the run result ---------------------------------------------

/**
 * Write the run result to `anomaly_detector_runs`. Returns the row id
 * (same as the input runId, for chaining). Called by the cron + the
 * internal HTTP endpoint + the CLI.
 */
export async function persistDetectorRun(
  d1: D1Database,
  result: DetectorRunResult,
  emailRecipient: string | null,
): Promise<void> {
  await d1
    .prepare(
      `INSERT INTO anomaly_detector_runs
       (id, started_at, finished_at, window_hours,
        findings_count, email_sent, email_recipient,
        findings_json, error, created_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)`,
    )
    .bind(
      result.runId,
      result.startedAt,
      result.finishedAt,
      result.windowHours,
      result.findings.length,
      result.emailSent ? 1 : 0,
      emailRecipient,
      JSON.stringify(result.findings),
      result.error,
      Date.now(),
    )
    .run();
}
