/**
 * v2 M2+ H6.1 (2026-08-17) — Internal HTTP endpoint to trigger the
 * audit log anomaly detector on demand.
 *
 * Per DB-HARDEN.md §6.6 (H6.1 spec — Audit log anomaly detector + nightly
 * cron wire): The detector runs nightly via the cron (src/cron.ts) and
 * the standalone CLI (scripts/audit-log-anomaly-detector.ts). For the
 * live-verify + for ops ad-hoc "run it now" requests, we expose a
 * gated internal HTTP endpoint at `/api/_internal/anomaly-detector/run`.
 *
 * Auth: static token from env (`ANOMALY_DETECTOR_TOKEN`). The token is
 * checked via the `X-Anomaly-Detector-Token` header. The endpoint is
 * NOT mounted under the office/SP/customer auth chains — it's
 * intentionally a separate auth path.
 *
 * Why a static token (not office auth): the live-verify script is a
 * node process that doesn't have an office session. A static token is
 * the simplest credential that proves the request came from a known
 * operator. The token is rotated when an operator leaves.
 *
 * Why not the cron trigger endpoint: CF Workers cron triggers fire on
 * a schedule, not on demand. The internal HTTP endpoint is the
 * cleanest way to trigger an on-demand run.
 *
 * The endpoint:
 *   POST /api/_internal/anomaly-detector/run
 *     Headers: X-Anomaly-Detector-Token: <env-token>
 *     Body (optional): { windowHours: 24 }
 *     Returns: 200 with the DetectorRunResult JSON.
 *     Returns: 401 if the token is missing or wrong.
 */
import { Hono } from 'hono';
import { runAnomalyDetector, persistDetectorRun } from '../lib/anomaly-detector';
import { auditLogAnomaly } from '../lib/email-templates';
import { trySendEmail } from '../lib/email';
import type { AppContext } from '../lib/auth-middleware';

const apiCronAnomalyDetector = new Hono<AppContext>();

const EMAIL_RECIPIENT = 'tidy-test-account@proton.me';

// POST /api/_internal/anomaly-detector/run
apiCronAnomalyDetector.post('/run', async (c) => {
  // Auth: static token check
  const expectedToken = (c.env as { ANOMALY_DETECTOR_TOKEN?: string })
    .ANOMALY_DETECTOR_TOKEN;
  if (!expectedToken) {
    return c.json(
      { error: 'ANOMALY_DETECTOR_TOKEN is not set on this environment' },
      503,
    );
  }
  const providedToken = c.req.header('X-Anomaly-Detector-Token');
  if (providedToken !== expectedToken) {
    return c.json({ error: 'invalid or missing X-Anomaly-Detector-Token' }, 401);
  }

  // Parse the windowHours from the body (default 24)
  let windowHours = 24;
  try {
    const body = await c.req.json().catch(() => ({}));
    if (typeof body.windowHours === 'number' && body.windowHours > 0) {
      windowHours = Math.min(body.windowHours, 24 * 90); // cap at 90 days
    }
  } catch {
    // ignore — use default
  }

  // Run the detector
  const result = await runAnomalyDetector(c.env.DB, { windowHours });

  // If findings, fire the email
  if (result.findings.length > 0 && !result.error) {
    const { subject, html, text } = auditLogAnomaly({
      runId: result.runId,
      windowHours: result.windowHours,
      findings: result.findings,
      startedAt: result.startedAt,
      finishedAt: result.finishedAt,
    });
    const emailResult = await trySendEmail(c.env, {
      to: EMAIL_RECIPIENT,
      subject,
      html,
      text,
      from: 'security@tidyhq.app',
    });
    result.emailSent = emailResult !== null;
  }

  // Persist the run
  await persistDetectorRun(
    c.env.DB,
    result,
    result.emailSent ? EMAIL_RECIPIENT : null,
  );

  return c.json(result);
});

// GET /api/_internal/anomaly-detector/runs — list recent runs (for ops debugging)
apiCronAnomalyDetector.get('/runs', async (c) => {
  const expectedToken = (c.env as { ANOMALY_DETECTOR_TOKEN?: string })
    .ANOMALY_DETECTOR_TOKEN;
  if (!expectedToken) {
    return c.json(
      { error: 'ANOMALY_DETECTOR_TOKEN is not set on this environment' },
      503,
    );
  }
  const providedToken = c.req.header('X-Anomaly-Detector-Token');
  if (providedToken !== expectedToken) {
    return c.json({ error: 'invalid or missing X-Anomaly-Detector-Token' }, 401);
  }

  const limit = Math.min(parseInt(c.req.query('limit') ?? '20'), 100);
  const result = await c.env.DB
    .prepare(
      `SELECT id, started_at, finished_at, window_hours,
              findings_count, email_sent, email_recipient,
              substr(findings_json, 1, 200) AS findings_json_preview,
              error, created_at
       FROM anomaly_detector_runs
       ORDER BY started_at DESC
       LIMIT ?1`,
    )
    .bind(limit)
    .all<{
      id: string;
      started_at: number;
      finished_at: number;
      window_hours: number;
      findings_count: number;
      email_sent: number;
      email_recipient: string | null;
      findings_json_preview: string;
      error: string | null;
      created_at: number;
    }>();

  return c.json({ runs: result.results ?? [] });
});

export default apiCronAnomalyDetector;
