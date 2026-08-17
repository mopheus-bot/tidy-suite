#!/usr/bin/env node
/**
 * v2 M2+ H4.5 (2026-08-17) — live-verify for migration 0059.
 *
 * Per DB-HARDEN.md §4.7 (H4.5 — close the guard's blind spots):
 *   The H4.2 migration (0058) added 36 BEFORE INSERT triggers to prod
 *   D1. The H4.5 closeout adds the matching 36 BEFORE UPDATE triggers
 *   (migration 0059) so that buggy UPDATEs (or manual SQL via
 *   `wrangler d1 execute`) that try to set `org_id = NULL` on an
 *   existing row are rejected at the DB level.
 *
 * This script verifies the 0059 triggers are live + functional on prod.
 *
 * What this script checks (post-deploy):
 *   1. All 36 expected UPDATE triggers exist on prod (sqlite_master).
 *      The total count of org_id guards (insert + update) should be 72.
 *   2. Sample trigger names match (3 triggers checked).
 *   3. Negative test: a NULL org_id UPDATE on a sample row is REJECTED
 *      with the expected error message.
 *   4. Positive test: a non-NULL org_id UPDATE on the same row SUCCEEDS
 *      (proves the trigger doesn't fire on legitimate UPDATEs).
 *   5. The test row from step 4 is cleaned up.
 *
 * Usage:
 *   node scripts/verify-h4-5-update-trigger-guards.cjs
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

// Run a wrangler d1 execute --remote --json --command and parse the result.
function d1Exec(command) {
  try {
    const stdout = execSync(
      'pnpm exec wrangler d1 execute tidy-prod --remote --json --command ' +
        JSON.stringify(command),
      { encoding: 'utf8', cwd: __dirname + '/..', stdio: ['pipe', 'pipe', 'pipe'] }
    );
    const jsonStart = stdout.indexOf('[');
    if (jsonStart < 0) throw new Error('No JSON array in wrangler output');
    const arr = JSON.parse(stdout.slice(jsonStart));
    return { results: arr[0].results, success: arr[0].success, error: arr[0].error };
  } catch (e) {
    return { results: null, success: false, error: e.message };
  }
}

// Capture the error from a wrangler call that we EXPECT to fail.
function d1ExecExpectError(command) {
  try {
    const stdout = execSync(
      'pnpm exec wrangler d1 execute tidy-prod --remote --json --command ' +
        JSON.stringify(command),
      { encoding: 'utf8', cwd: __dirname + '/..', stdio: ['pipe', 'pipe', 'pipe'] }
    );
    return { failed: false, output: stdout };
  } catch (e) {
    return { failed: true, output: (e.stdout || '') + (e.stderr || ''), err: e };
  }
}

// ---------------------------------------------------------------------------
// §1. All 36 expected UPDATE triggers exist
// ---------------------------------------------------------------------------

console.log('§1. Checking 36 expected UPDATE triggers exist on prod...');
const triggerResult = d1Exec(
  "SELECT count(*) AS trigger_count FROM sqlite_master WHERE type='trigger' AND name LIKE '%_org_id_required_update';"
);
if (triggerResult.error) {
  bad('Could not query sqlite_master for UPDATE triggers', triggerResult.error);
} else if (triggerResult.results[0].trigger_count !== 36) {
  bad(
    'Expected 36 org_id UPDATE trigger guards on prod, found ' +
      triggerResult.results[0].trigger_count
  );
} else {
  ok('36 org_id UPDATE trigger guards exist on prod');
}

// Also verify the total count (insert + update) is 72
const totalResult = d1Exec(
  "SELECT count(*) AS total_count FROM sqlite_master WHERE type='trigger' AND name LIKE '%_org_id_required_%';"
);
if (totalResult.error) {
  bad('Could not query sqlite_master for total triggers', totalResult.error);
} else if (totalResult.results[0].total_count !== 72) {
  bad(
    'Expected 72 total org_id trigger guards (36 INSERT + 36 UPDATE), found ' +
      totalResult.results[0].total_count
  );
} else {
  ok('72 total org_id trigger guards exist (36 INSERT + 36 UPDATE)');
}

// Sample trigger names (the 3 we use in the negative + positive tests)
const sampleNames = ['members_org_id_required_update', 'bids_org_id_required_update', 'customers_org_id_required_update'];
const sampleCheck = d1Exec(
  "SELECT name FROM sqlite_master WHERE type='trigger' AND name IN ('members_org_id_required_update', 'bids_org_id_required_update', 'customers_org_id_required_update') ORDER BY name;"
);
if (sampleCheck.error) {
  bad('Could not query sqlite_master for sample UPDATE trigger names', sampleCheck.error);
} else {
  const found = sampleCheck.results.map(r => r.name).sort();
  const expected = [...sampleNames].sort();
  if (JSON.stringify(found) !== JSON.stringify(expected)) {
    bad('Sample UPDATE trigger names mismatch. Expected: ' + expected.join(', ') + ' Found: ' + found.join(', '));
  } else {
    ok('sample UPDATE trigger names match (members, bids, customers)');
  }
}

// ---------------------------------------------------------------------------
// §2. Negative test: NULL org_id UPDATE is REJECTED
// ---------------------------------------------------------------------------

console.log('§2. Negative test — NULL org_id UPDATE should be REJECTED...');
// First, find a real member to UPDATE (we need an existing row to test UPDATE on)
const memberLookup = d1Exec(
  "SELECT id, org_id FROM members WHERE org_id IS NOT NULL LIMIT 1;"
);
if (memberLookup.error || !memberLookup.results || memberLookup.results.length === 0) {
  bad('Could not find a sample member row to test UPDATE on', memberLookup.error);
} else {
  const sampleMember = memberLookup.results[0];
  const sampleMemberId = sampleMember.id;
  const sampleOrgId = sampleMember.org_id;

  // Attempt to UPDATE org_id to NULL — should be REJECTED
  const negative = d1ExecExpectError(
    `UPDATE members SET org_id = NULL, updated_at = ${Date.now()} WHERE id = '${sampleMemberId}';`
  );
  if (!negative.failed) {
    bad('NULL org_id UPDATE was ACCEPTED (should be rejected by trigger)');
  } else if (!negative.output.includes('org_id is required for members')) {
    bad('NULL org_id UPDATE failed but with the wrong error message', negative.output.slice(0, 200));
  } else {
    ok('NULL org_id UPDATE is REJECTED with the expected trigger message');
  }

  // ---------------------------------------------------------------------------
  // §3. Positive test: legitimate UPDATE (changing a different column) SUCCEEDS
  // ---------------------------------------------------------------------------

  console.log('§3. Positive test — legitimate UPDATE (no org_id change) should SUCCEED...');
  // Update the role (a legitimate column change) — the org_id is unchanged, so the
  // trigger's WHEN NEW.org_id IS NULL should not fire.
  // We restore the role afterward (cleanup).
  const originalRoleResult = d1Exec(
    `SELECT role FROM members WHERE id = '${sampleMemberId}';`
  );
  const originalRole = originalRoleResult.results[0].role;
  const newRole = originalRole === 'owner' ? 'admin' : 'owner';
  const positive = d1Exec(
    `UPDATE members SET role = '${newRole}', updated_at = ${Date.now()} WHERE id = '${sampleMemberId}';`
  );
  if (positive.error) {
    bad('Legitimate UPDATE failed (the trigger should not fire on non-NULL org_id)', positive.error);
  } else {
    ok('legitimate UPDATE (changing role) SUCCEEDS (trigger did not fire)');

    // Restore the original role
    const restore = d1Exec(
      `UPDATE members SET role = '${originalRole}', updated_at = ${Date.now()} WHERE id = '${sampleMemberId}';`
    );
    if (restore.error) {
      console.log('  WARN  Could not restore original role — manual cleanup may be needed: ' + restore.error);
    } else {
      ok('cleanup: restored original role for sample member');
    }
  }

  // ---------------------------------------------------------------------------
  // §4. Verify the org_id was NOT changed by the negative test
  // ---------------------------------------------------------------------------

  console.log('§4. Verify the negative test did NOT corrupt the org_id...');
  const postCheck = d1Exec(
    `SELECT org_id FROM members WHERE id = '${sampleMemberId}';`
  );
  if (postCheck.error) {
    bad('Could not re-read sample member', postCheck.error);
  } else if (postCheck.results[0].org_id !== sampleOrgId) {
    bad('org_id was changed by the negative test! Expected: ' + sampleOrgId + ' Found: ' + postCheck.results[0].org_id);
  } else {
    ok('org_id is unchanged after the negative test (rejected UPDATE was a no-op)');
  }
}

// ---------------------------------------------------------------------------
// §5. Negative test on a different table (bids) — cross-table coverage
// ---------------------------------------------------------------------------

console.log('§5. Negative test on bids table — cross-table coverage...');
const bidLookup = d1Exec(
  "SELECT id, org_id FROM bids WHERE org_id IS NOT NULL LIMIT 1;"
);
if (bidLookup.error || !bidLookup.results || bidLookup.results.length === 0) {
  console.log('  SKIP  no bids rows to test against (empty bids table on this org)');
} else {
  const sampleBid = bidLookup.results[0];
  const negative = d1ExecExpectError(
    `UPDATE bids SET org_id = NULL WHERE id = '${sampleBid.id}';`
  );
  if (!negative.failed) {
    bad('NULL org_id UPDATE on bids was ACCEPTED (should be rejected)');
  } else if (!negative.output.includes('org_id is required for bids')) {
    bad('bids NULL org_id UPDATE failed with wrong message', negative.output.slice(0, 200));
  } else {
    ok('bids NULL org_id UPDATE is REJECTED with the expected trigger message');
  }
}

// ---------------------------------------------------------------------------
// Summary
// ---------------------------------------------------------------------------

console.log('');
console.log('--- H4.5 verify summary ---');
console.log('  PASS: ' + pass);
console.log('  FAIL: ' + fail);
console.log('');
if (fail > 0) {
  console.log('❌ H4.5 verify FAILED — see FAIL lines above');
  process.exit(1);
} else {
  console.log('✅ H4.5 verify PASSED — 0059 UPDATE triggers are live + functional on prod');
  process.exit(0);
}
