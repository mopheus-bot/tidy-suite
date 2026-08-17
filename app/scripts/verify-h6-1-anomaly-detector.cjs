#!/usr/bin/env node
/**
 * v2 M2+ H6.1 (2026-08-17) — live-verify for the audit log anomaly
 * detector (migration 0061 + the cron wire + the internal endpoint).
 *
 * Per DB-HARDEN.md §6.6 (H6.1 spec — Audit log anomaly detector + nightly
 * cron wire): The detector is the dynamic defense for the H6 audit.
 * This script verifies it works end-to-end on prod.
 *
 * What this script checks (post-deploy):
 *   1. The anomaly_detector_runs table is live on prod D1
 *      (sqlite_master check).
 *   2. The 2 expected indexes exist (started_at_idx +
 *      findings_count_idx).
 *   3. The internal HTTP endpoint returns 401 with no token + 200
 *      with a valid token (the env var is set via
 *      `wrangler secret put ANOMALY_DETECTOR_TOKEN`).
 *   4. The detector finds a seeded `cross_org_denied` action in
 *      audit_log (Pattern 3, any hit). Seeds the row, runs the
 *      detector, asserts the run row has findings_count > 0 +
 *      email_sent = 1.
 *   5. The seeded row + the run row are cleaned up.
 *
 * Usage:
 *   node scripts/verify-h6-1-anomaly-detector.cjs
 *
 * Returns exit code 0 on success, non-zero on any failure.
 *
 * Pre-req:
 *   wrangler secret put ANOMALY_DETECTOR_TOKEN --name tidy-prod
 *   (must match the token in your shell env ANOMALY_DETECTOR_TOKEN)
 */

/* eslint-disable @typescript-eslint/no-require-imports */

const { execSync } = require('node:child_process');

const WORKER_URL = 'https://tidyhq.app';
const D1_DB = 'tidy-prod';

let pass = 0;
let fail = 0;

function ok(msg) { pass += 1; console.log('  PASS  ' + msg); }
function bad(msg, detail) {
  fail += 1;
  console.log('  FAIL  ' + msg + (detail ? ' — ' + detail : ''));
}

const TOKEN = process.env.ANOMALY_DETECTOR_TOKEN;
if (!TOKEN) {
  console.error(
    'ANOMALY_DETECTOR_TOKEN env var is not set. ' +
      'Set it to the same value as the wrangler secret.',
  );
  process.exit(1);
}

// Run a wrangler d1 execute --remote --json --command and parse the result.
function d1Exec(command) {
  try {
    const output = execSync(
      `pnpm exec wrangler d1 execute ${D1_DB} --remote --json --command="${command.replace(/"/g, '\\"')}"`,
      { cwd: __dirname + '/..', encoding: 'utf-8' },
    );
    // wrangler --json output has a header + the JSON array.
    // Find the start of the JSON array.
    const idx = output.indexOf('[');
    if (idx === -1) throw new Error('No JSON array in wrangler output');
    const json = JSON.parse(output.slice(idx));
    return json[0]?.results ?? [];
  } catch (e) {
    throw new Error(`wrangler d1 execute failed: ${e.message}`);
  }
}

function d1ExecScalar(command) {
  const rows = d1Exec(command);
  return rows[0];
}

async function hitEndpoint(path, options = {}) {
  const url = `${WORKER_URL}${path}`;
  const headers = options.headers ?? {};
  const res = await fetch(url, {
    method: options.method ?? 'GET',
    headers: { 'X-Anomaly-Detector-Token': TOKEN, ...headers },
    body: options.body ? JSON.stringify(options.body) : undefined,
  });
  return { status: res.status, body: await res.text() };
}

// ---- Assertions ---------------------------------------------------------

async function main() {
  // Assertion 1: the table exists
  const tables = d1Exec(
    "SELECT name FROM sqlite_master WHERE type='table' AND name='anomaly_detector_runs'",
  );
  if (tables.some((r) => r.name === 'anomaly_detector_runs')) {
    ok('anomaly_detector_runs table exists on prod D1');
  } else {
    bad('anomaly_detector_runs table missing on prod D1');
  }

  // Assertion 2: the 2 indexes exist
  const indexes = d1Exec(
    "SELECT name FROM sqlite_master WHERE type='index' AND name LIKE 'anomaly_detector_runs_%'",
  );
  const indexNames = indexes.map((r) => r.name);
  if (
    indexNames.includes('anomaly_detector_runs_started_at_idx') &&
    indexNames.includes('anomaly_detector_runs_findings_count_idx')
  ) {
    ok('both expected indexes (started_at + findings_count) exist on prod D1');
  } else {
    bad('expected indexes missing', `found: ${indexNames.join(', ')}`);
  }

  // Assertion 3a: 401 without the token
  const noAuth = await fetch(`${WORKER_URL}/api/_internal/anomaly-detector/runs`);
  if (noAuth.status === 401) {
    ok('GET /runs without token returns 401');
  } else {
    bad('GET /runs without token should return 401', `got ${noAuth.status}`);
  }

  // Assertion 3b: 200 with a valid token
  const authed = await hitEndpoint('/api/_internal/anomaly-detector/runs?limit=5');
  if (authed.status === 200) {
    ok('GET /runs with valid token returns 200');
  } else {
    bad('GET /runs with valid token should return 200', `got ${authed.status}: ${authed.body.slice(0, 200)}`);
  }

  // Assertion 4: detector finds a seeded cross_org_denied row
  const testOrgId = `org_h61_${Date.now()}`;
  const testActorId = `actor_h61_${Date.now()}`;
  const now = Date.now();
  try {
    // Seed: 1 row in audit_log with action='cross_org_denied' from the
    // last 1h (the windowHours: 1 we use for the run).
    d1Exec(
      `INSERT INTO audit_log (id, org_id, actor_id, action, target_type, target_id, metadata, created_at) ` +
      `VALUES ('h61_test_${now}', '${testOrgId}', '${testActorId}', 'cross_org_denied', 'customer', 'cust_x', '{}', ${now})`,
    );
    ok('seeded 1 cross_org_denied row in audit_log');

    // Run the detector with windowHours: 1 (the seeded row is from now).
    const runRes = await hitEndpoint('/api/_internal/anomaly-detector/run', {
      method: 'POST',
      body: { windowHours: 1 },
    });
    if (runRes.status !== 200) {
      bad('detector run should return 200', `got ${runRes.status}: ${runRes.body.slice(0, 200)}`);
    } else {
      const result = JSON.parse(runRes.body);
      const seedFinding = (result.findings ?? []).find(
        (f) => f.key === 'cross_org_denied' && f.table === 'audit_log',
      );
      if (seedFinding) {
        ok('detector found the seeded cross_org_denied row (Pattern 3)');
      } else {
        bad('detector did not find the seeded row', `findings: ${JSON.stringify(result.findings)}`);
      }
      if (result.emailSent) {
        ok('detector sent the email on hit');
      } else {
        bad('detector should have sent the email on hit');
      }

      // Verify the run row is persisted
      const runRows = d1Exec(
        `SELECT findings_count, email_sent, email_recipient FROM anomaly_detector_runs WHERE id = '${result.runId}'`,
      );
      const runRow = runRows[0];
      if (runRow && runRow.findings_count > 0) {
        ok('run row persisted with findings_count > 0');
      } else {
        bad('run row should have findings_count > 0', JSON.stringify(runRow));
      }
      if (runRow && runRow.email_sent === 1 && runRow.email_recipient === 'tidy-test-account@proton.me') {
        ok('run row persisted with email_sent=1 + correct recipient');
      } else {
        bad('run row should have email_sent=1 + correct recipient', JSON.stringify(runRow));
      }
    }
  } finally {
    // Cleanup
    d1Exec(`DELETE FROM audit_log WHERE id = 'h61_test_${now}'`);
    d1Exec(
      `DELETE FROM anomaly_detector_runs WHERE id IN ` +
      `(SELECT id FROM anomaly_detector_runs WHERE started_at > ${now - 60000} AND findings_json LIKE '%h61_test%')`,
    );
    ok('cleaned up the seeded row + the run row');
  }

  // ---- Summary ---------------------------------------------------------
  console.log(`\n--- ${pass} passed, ${fail} failed ---`);
  process.exit(fail > 0 ? 1 : 0);
}

main().catch((e) => {
  console.error('FATAL', e);
  process.exit(1);
});
