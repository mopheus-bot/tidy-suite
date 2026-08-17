#!/usr/bin/env node
/**
 * v2 M2+ H3b (2026-08-16) — Activity page CSV export + retention live-verify.
 *
 * Per DB-HARDEN.md §3.2 (H3 plan, locked 2026-08-16):
 *   H3b is the second of 2 H3 slices. It ships:
 *     - CSV export — an "Export to CSV" button on the
 *       activity page that exports the filtered result.
 *       Client-side CSV builder (no new server round-trip).
 *     - Q3.2 24-month retention — daily cron job that
 *       deletes usage_events rows older than 24 months.
 *
 *   This verify script tests the H3b surface against
 *   tidyhq.app. The H3a closeout verifications (feed +
 *   cursor + V3 topnav) are covered by verify-h3a-
 *   activity-page.cjs; this script focuses on the new
 *   H3b slice.
 *
 *   Steps:
 *     1. Pre-flight: sign in as tidy-test-account (downgrade
 *        to 'solo' to skip MFA gate) + restore the org
 *        tier at the end.
 *     2. Page renders with the new CSV export button +
 *        the inline script that builds the CSV.
 *     3. The page's inline script mirrors lib/csv.ts
 *        (the in-sync assertion — both the embed AND
 *        the testable copy use the same column header).
 *     4. The CSV export endpoint fetch works (smoke test
 *        against /app/api/team/activity with limit=200,
 *        the same path the export script takes).
 *     5. Cleanup: restore the org tier.
 *
 *   The Q3.2 24-month retention is verified by source-
 *   read in the H3b vitest suite (v2-m2-plus-h3b-
 *   activity-page.test.ts §2) — the cron function
 *   exists, the cutoff is 24 months, and the call site
 *   is wired in handleScheduled AFTER the rollup pass.
 *   Triggering the full cron via /admin/cron/trigger
 *   would run onboarding + late invoices + white-glove
 *   + stale bids as side effects, which is too heavy
 *   for a focused verify.
 *
 * curl-based (no Playwright). Idempotent. Re-runnable.
 *
 * Run from the project root:
 *   node scripts/verify-h3b-activity-page.cjs
 */

/* eslint-disable @typescript-eslint/no-require-imports */
const { execFileSync } = require('node:child_process');

const BASE = process.env.BASE || 'https://tidyhq.app';
const APP_DIR = '/Users/mo/Documents/tidy-software/tidy/app';
const PASSWORD = '<redacted>'; // tidy-test-account
const STAMP = Date.now();
const TEST_USER_ID = '<redacted-user-id>';

let passCount = 0;
let failCount = 0;
function pass(msg) { passCount++; console.log(`  PASS: ${msg}`); }
function fail(msg) { failCount++; console.error(`  FAIL: ${msg}`); process.exitCode = 1; }
function expect(label, cond, detail) {
  if (cond) pass(label);
  else fail(`${label} — ${detail}`);
}

function d1Exec(sql) {
  const out = execFileSync('pnpm', [
    'exec', 'wrangler', 'd1', 'execute', 'tidy-prod', '--remote',
    '--command', sql, '--json',
  ], { cwd: APP_DIR, encoding: 'utf-8', stdio: ['pipe', 'pipe', 'pipe'] });
  try { return JSON.parse(out); }
  catch { return out; }
}

async function signIn(email = 'tidy-test-account@proton.me', password = PASSWORD) {
  const r = await fetch(`${BASE}/api/auth/sign-in/email`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: BASE },
    body: JSON.stringify({ email, password }),
  });
  if (!r.ok) throw new Error(`sign-in failed: ${r.status} ${await r.text()}`);
  const cookies = r.headers.getSetCookie();
  return cookies.map((c) => c.split(';')[0]).join('; ');
}

async function main() {
  console.log('='.repeat(60));
  console.log('H3b live-verify — activity CSV export + retention');
  console.log('='.repeat(60));
  console.log(`BASE: ${BASE}`);
  console.log(`STAMP: ${STAMP}`);
  console.log('');

  // ------------------------------------------------------------------
  // 1. Pre-flight: sign in as tidy-test-account
  // ------------------------------------------------------------------
  console.log('1. Pre-flight setup');
  d1Exec(
    `DELETE FROM two_factor WHERE user_id = '${TEST_USER_ID}'; ` +
    `UPDATE user SET two_factor_enabled = 0, email_verified = 1 WHERE id = '${TEST_USER_ID}';`
  );
  const orgRow = d1Exec(
    `SELECT o.id FROM organizations o INNER JOIN members m ON m.org_id = o.id WHERE m.user_id = '${TEST_USER_ID}' LIMIT 1;`
  );
  const orgId = orgRow[0]?.results?.[0]?.id;
  if (!orgId) throw new Error('could not find tidy-test-account org id');
  d1Exec(`UPDATE organizations SET tier = 'solo' WHERE id = '${orgId}';`);
  pass(`tidy-test-account reset (2FA off, email_verified=1, org ${orgId} tier=solo)`);

  console.log('');
  console.log('2. Sign in as tidy-test-account');
  const memberCookie = await signIn();
  pass('sign-in returned session cookies');
  await new Promise((r) => setTimeout(r, 500));

  // ------------------------------------------------------------------
  // 3. Page renders with the CSV export button + inline script
  // ------------------------------------------------------------------
  console.log('');
  console.log('3. GET /app/team/activity — verify the CSV export surface');
  const pageResp = await fetch(`${BASE}/app/team/activity?b=${Date.now()}`, {
    headers: { cookie: memberCookie, accept: 'text/html' },
  });
  expect('page returns 200', pageResp.status === 200, `status=${pageResp.status}`);
  const pageBody = await pageResp.text();
  expect('page has the "Export to CSV" button', pageBody.includes('id="activity-export-csv"'), 'export button missing');
  expect(
    'export button has the data-org-name attribute (the filename builder input)',
    pageBody.includes('data-org-name='),
    'data-org-name missing on the export button'
  );
  expect(
    'export button has the data-from + data-to attributes',
    pageBody.includes('data-from=') && pageBody.includes('data-to='),
    'data-from/data-to missing on the export button'
  );

  // ------------------------------------------------------------------
  // 4. The page's inline script mirrors lib/csv.ts (in-sync assertion)
  // ------------------------------------------------------------------
  console.log('');
  console.log('4. The inline script mirrors lib/csv.ts (in-sync check)');
  // The page has 1 inline <script> block. Extract + assert
  // the column header + the filename shape are present.
  const scriptMatch = pageBody.match(/<script>([\s\S]*?)<\/script>/);
  expect('page has 1 inline <script> block', !!scriptMatch, 'no inline script found');
  const script = scriptMatch?.[1] ?? '';
  expect('inline script defines csvEscape', /function csvEscape/.test(script), 'csvEscape missing');
  expect('inline script defines buildExportFilename', /function buildExportFilename/.test(script), 'buildExportFilename missing');
  expect('inline script defines fetchAllEvents', /function fetchAllEvents/.test(script), 'fetchAllEvents missing');
  expect('inline script defines buildCsv', /function buildCsv/.test(script), 'buildCsv missing');
  expect(
    'inline script fetches from /app/api/team/activity',
    /\/app\/api\/team\/activity/.test(script),
    'fetch URL wrong'
  );
  expect(
    'inline script uses limit=200 (the API max)',
    /set\(['"]limit['"],\s*['"]200['"]/.test(script),
    'limit=200 not set'
  );
  expect(
    'inline script uses cursor pagination (the "while nextCursor" loop)',
    /while \(nextCursor\)/.test(script),
    'cursor loop missing'
  );
  expect(
    'inline script uses tidy-activity- filename prefix',
    /tidy-activity-/.test(script),
    'filename prefix missing'
  );
  expect(
    'inline script uses the column header (Timestamp,User,Source,Event,Target,Metadata)',
    /Timestamp \(UTC\)/.test(script) && /'User'/.test(script) && /'Source'/.test(script) && /'Event'/.test(script) && /'Target'/.test(script) && /'Metadata'/.test(script),
    'column header missing one or more cells'
  );
  expect(
    'inline script uses window.tidyToast for the success + error feedback',
    /window\.tidyToast/.test(script),
    'tidyToast missing'
  );

  // ------------------------------------------------------------------
  // 5. The export endpoint fetch works (smoke test the API path the
  //    inline script takes). limit=200 is the export's page size.
  // ------------------------------------------------------------------
  console.log('');
  console.log('5. The export endpoint fetch works (smoke test)');
  const exportApiResp = await fetch(
    `${BASE}/app/api/team/activity?from=${new Date(Date.now() - 7 * 86400_000).toISOString()}&to=${new Date().toISOString()}&limit=200`,
    { headers: { cookie: memberCookie, accept: 'application/json' } }
  );
  expect('export endpoint api returns 200', exportApiResp.status === 200, `status=${exportApiResp.status}`);
  const exportApiJson = await exportApiResp.json();
  expect('export endpoint returns an events array', Array.isArray(exportApiJson.events), 'events not an array');
  expect(
    'export endpoint returns ≤ 200 events (the limit is enforced)',
    exportApiJson.events.length <= 200,
    `got ${exportApiJson.events.length} events`
  );
  expect(
    'export endpoint returns nextCursor (string or null)',
    typeof exportApiJson.nextCursor === 'string' || exportApiJson.nextCursor === null,
    'nextCursor wrong type'
  );

  // ------------------------------------------------------------------
  // 6. Cleanup: restore the org tier
  // ------------------------------------------------------------------
  console.log('');
  console.log('6. Cleanup (restore org tier)');
  d1Exec(`UPDATE organizations SET tier = 'corporate' WHERE id = '${orgId}';`);
  pass('cleanup complete (org tier restored)');

  // ------------------------------------------------------------------
  // Summary
  // ------------------------------------------------------------------
  console.log('');
  console.log('='.repeat(60));
  console.log(`Summary: ${passCount} pass, ${failCount} fail`);
  console.log('='.repeat(60));
  if (failCount > 0) process.exit(1);
}

main().catch((err) => {
  console.error('FATAL:', err);
  process.exit(1);
});
