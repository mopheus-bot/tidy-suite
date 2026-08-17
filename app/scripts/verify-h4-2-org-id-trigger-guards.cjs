#!/usr/bin/env node
/**
 * v2 M2+ H4.2 (2026-08-17) — live-verify for migration 0058.
 *
 * Per DB-HARDEN.md §4 (H4 — queryByOrg + CI guard, RLS-lite at the app
 * layer). The migration 0058 adds 36 BEFORE INSERT triggers to prod D1
 * (one per org-scoped table) that raise SQLITE_CONSTRAINT with a clear
 * message if a row is inserted with NULL org_id. This script verifies
 * the triggers are live + functional on prod.
 *
 * What this script checks (post-deploy):
 *   1. All 36 expected triggers exist on prod (sqlite_master).
 *   2. The query_guard_audit table exists with the 7 expected columns.
 *   3. The 2 indexes on query_guard_audit (created_at + guard_result) exist.
 *   4. Negative test: a NULL org_id insert into a sample table is
 *      REJECTED with the expected error message.
 *   5. Positive test: a non-NULL org_id insert into the same table
 *      SUCCEEDS and the row is readable.
 *   6. Cleanup: the test row from step 5 is deleted.
 *
 * Usage:
 *   node scripts/verify-h4-2-org-id-trigger-guards.cjs
 *
 * Returns exit code 0 on success, non-zero on any failure.
 */

/* eslint-disable @typescript-eslint/no-require-imports */

const { execSync } = require('node:child_process');

// The 36 org-scoped tables that get the trigger guard. Must match
// the migration file + the test file exactly.
const EXPECTED_TABLES = [
  'members', 'permission_grants', 'org_invites', 'price_profiles', 'customers',
  'prospects', 'buildings', 'bids', 'contracts', 'bid_templates', 'invoices',
  'email_log', 'invoice_reminders', 'bids_followups', 'bid_share_tokens',
  'audit_log', 'usage_events', 'usage_rollups', 'trial_events',
  'concierge_tickets', 'schedule_entries', 'crews', 'crew_members',
  'crew_membership_history', 'time_entries', 'dashboard_layouts', 'chat_sessions',
  'service_providers', 'service_provider_audit_log', 'service_provider_invites',
  'service_provider_clock_events', 'service_provider_notes',
  'service_provider_photos', 'customer_portal_audit_log', 'customer_invites',
  'customer_messages',
];

let pass = 0;
let fail = 0;

function ok(msg) { pass += 1; console.log('  PASS  ' + msg); }
function bad(msg, detail) {
  fail += 1;
  console.log('  FAIL  ' + msg + (detail ? ' — ' + detail : ''));
}

// Run a wrangler d1 execute --remote --json --command and parse the
// result. Returns { results, success, error }.
function d1Exec(command) {
  try {
    const stdout = execSync(
      'pnpm exec wrangler d1 execute tidy-prod --remote --json --command ' +
        JSON.stringify(command),
      { encoding: 'utf8', cwd: __dirname + '/..', stdio: ['pipe', 'pipe', 'pipe'] }
    );
    // wrangler prints the TUI banner + the JSON. Extract the JSON array.
    const jsonStart = stdout.indexOf('[');
    if (jsonStart < 0) throw new Error('No JSON array in wrangler output');
    const arr = JSON.parse(stdout.slice(jsonStart));
    return { results: arr[0].results, success: arr[0].success, error: arr[0].error };
  } catch (e) {
    return { results: null, success: false, error: e.message };
  }
}

// Capture the error from a wrangler call that we EXPECT to fail. wrangler
// exits non-zero on SQL errors; the stderr contains the SQL error.
function d1ExecExpectError(command) {
  try {
    const stdout = execSync(
      'pnpm exec wrangler d1 execute tidy-prod --remote --json --command ' +
        JSON.stringify(command),
      { encoding: 'utf8', cwd: __dirname + '/..', stdio: ['pipe', 'pipe', 'pipe'] }
    );
    return { failed: false, output: stdout };
  } catch (e) {
    // e.stdout is what wrangler wrote to stdout (the partial JSON),
    // e.stderr is the error banner. The SQL error message is in
    // e.stdout (the wrangler TUI dumps the error there).
    return { failed: true, output: (e.stdout || '') + (e.stderr || ''), err: e };
  }
}

// ---------------------------------------------------------------------------
// §1. All 36 expected triggers exist
// ---------------------------------------------------------------------------

console.log('§1. Checking 36 expected triggers exist on prod...');
const triggerResult = d1Exec(
  "SELECT count(*) AS trigger_count FROM sqlite_master WHERE type='trigger' AND name LIKE '%_org_id_required_insert';"
);
if (triggerResult.error) {
  bad('Could not query sqlite_master for triggers', triggerResult.error);
} else if (triggerResult.results[0].trigger_count !== 36) {
  bad(
    'Expected 36 org_id trigger guards on prod, found ' +
      triggerResult.results[0].trigger_count
  );
} else {
  ok('36 org_id trigger guards exist on prod');
}

// Also check a sample of the trigger names (the 3 we use in the negative tests)
const sampleNames = ['members_org_id_required_insert', 'bids_org_id_required_insert', 'customers_org_id_required_insert'];
const sampleCheck = d1Exec(
  "SELECT name FROM sqlite_master WHERE type='trigger' AND name IN ('members_org_id_required_insert', 'bids_org_id_required_insert', 'customers_org_id_required_insert') ORDER BY name;"
);
if (sampleCheck.error) {
  bad('Could not query sqlite_master for sample trigger names', sampleCheck.error);
} else {
  const found = sampleCheck.results.map(r => r.name).sort();
  const expected = [...sampleNames].sort();
  if (JSON.stringify(found) !== JSON.stringify(expected)) {
    bad('Sample trigger names mismatch. Expected: ' + expected.join(', ') + ' Found: ' + found.join(', '));
  } else {
    ok('sample trigger names match (members, bids, customers)');
  }
}

// ---------------------------------------------------------------------------
// §2. The query_guard_audit table exists with the 7 expected columns
// ---------------------------------------------------------------------------

console.log('§2. Checking the query_guard_audit table + columns...');
const tableInfo = d1Exec('PRAGMA table_info(query_guard_audit);');
if (tableInfo.error) {
  bad('Could not PRAGMA table_info(query_guard_audit)', tableInfo.error);
} else {
  const columns = tableInfo.results.map(r => r.name);
  const expectedColumns = ['id', 'file_path', 'line_number', 'query_type', 'table_name', 'guard_result', 'reason', 'created_at'];
  if (JSON.stringify(columns) !== JSON.stringify(expectedColumns)) {
    bad('query_guard_audit columns mismatch. Expected: ' + expectedColumns.join(', ') + ' Found: ' + columns.join(', '));
  } else {
    ok('query_guard_audit has 8 expected columns (id, file_path, line_number, query_type, table_name, guard_result, reason, created_at)');
  }
}

// ---------------------------------------------------------------------------
// §3. The 2 indexes on query_guard_audit exist
// ---------------------------------------------------------------------------

console.log('§3. Checking the 2 indexes on query_guard_audit...');
const indexCheck = d1Exec(
  "SELECT name FROM sqlite_master WHERE type='index' AND tbl_name='query_guard_audit' AND name LIKE 'query_guard_audit_%';"
);
if (indexCheck.error) {
  bad('Could not query indexes on query_guard_audit', indexCheck.error);
} else {
  const found = indexCheck.results.map(r => r.name).sort();
  const expected = ['query_guard_audit_created_at_idx', 'query_guard_audit_guard_result_idx'].sort();
  if (JSON.stringify(found) !== JSON.stringify(expected)) {
    bad('query_guard_audit indexes mismatch. Expected: ' + expected.join(', ') + ' Found: ' + found.join(', '));
  } else {
    ok('query_guard_audit has 2 expected indexes (created_at + guard_result)');
  }
}

// ---------------------------------------------------------------------------
// §4. Negative test: NULL org_id insert is REJECTED
// ---------------------------------------------------------------------------

console.log('§4. Negative test — NULL org_id insert should be REJECTED...');
const negative = d1ExecExpectError(
  "INSERT INTO members (id, user_id, org_id, role, type, created_at, updated_at) VALUES ('h4_2_verify_neg', 'h4_2_verify_user', NULL, 'member', 'office', 1234567890, 1234567890);"
);
if (!negative.failed) {
  bad('NULL org_id insert was ACCEPTED (should be rejected by trigger)');
} else if (!negative.output.includes('org_id is required for members')) {
  bad('NULL org_id insert failed but with the wrong error message', negative.output.slice(0, 200));
} else {
  ok('NULL org_id insert is REJECTED with the expected trigger message');
}

// ---------------------------------------------------------------------------
// §5. Positive test: non-NULL org_id insert SUCCEEDS
// ---------------------------------------------------------------------------

console.log('§5. Positive test — non-NULL org_id insert should SUCCEED...');
// First find a real user_id + org_id for the test
const refQuery = d1Exec(
  "SELECT u.id AS user_id, o.id AS org_id FROM user u INNER JOIN members m ON m.user_id = u.id INNER JOIN organizations o ON o.id = m.org_id LIMIT 1;"
);
if (refQuery.error || !refQuery.results || refQuery.results.length === 0) {
  bad('Could not find a real user_id + org_id for the positive test', refQuery.error);
} else {
  const { user_id, org_id } = refQuery.results[0];
  const TEST_ID = 'h4_2_verify_pos_' + Date.now();
  // Insert with the real org_id (should succeed)
  const positive = d1Exec(
    `INSERT INTO members (id, user_id, org_id, role, type, created_at, updated_at) VALUES ('${TEST_ID}', '${user_id}', '${org_id}', 'member', 'office', 1234567890, 1234567890);`
  );
  if (positive.error || !positive.success) {
    bad('non-NULL org_id insert was REJECTED (should be accepted)', positive.error);
  } else {
    // Verify the row is readable
    const verify = d1Exec(
      `SELECT id, org_id, role, type FROM members WHERE id = '${TEST_ID}';`
    );
    if (verify.error || !verify.results || verify.results.length === 0) {
      bad('non-NULL org_id insert was accepted but the row is not readable', verify.error);
    } else {
      const row = verify.results[0];
      if (row.org_id !== org_id) {
        bad('non-NULL org_id insert stored wrong org_id: expected ' + org_id + ', got ' + row.org_id);
      } else {
        ok('non-NULL org_id insert SUCCEEDS, row is readable with the correct org_id');
      }
    }
  }
  // Cleanup: delete the test row
  const cleanup = d1Exec(
    `DELETE FROM members WHERE id = '${TEST_ID}';`
  );
  if (cleanup.error) {
    bad('cleanup: could not delete the positive-test row', cleanup.error);
  } else {
    ok('cleanup: positive-test row deleted');
  }
}

// ---------------------------------------------------------------------------
// Summary
// ---------------------------------------------------------------------------

console.log('=================================');
console.log('H4.2 live-verify: ' + pass + ' pass, ' + fail + ' fail');
console.log('=================================');
process.exit(fail === 0 ? 0 : 1);
