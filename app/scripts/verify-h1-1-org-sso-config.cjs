#!/usr/bin/env node
/**
 * v2 M2+ H1.1 (2026-08-17) — live-verify for migration 0060.
 *
 * Per DB-HARDEN.md §8.3.1 (H1.1 spec — CF Access SAML SSO for org members):
 *   Migration 0060 adds the `org_sso_config` table. This script
 *   verifies the table + its 10 columns + the cf_access_app_id
 *   index are live on prod.
 *
 * What this script checks:
 *   1. The org_sso_config table exists.
 *   2. The table has the 10 expected columns.
 *   3. The cf_access_app_id index exists.
 *   4. The table is queryable (sanity check that the migration
 *      didn't fail mid-way).
 *
 * Usage:
 *   node scripts/verify-h1-1-org-sso-config.cjs
 *
 * Returns exit code 0 on success, non-zero on any failure.
 */

/* eslint-disable @typescript-eslint/no-require-imports */

const { execSync } = require('node:child_process');

const EXPECTED_COLUMNS = [
  'org_id', 'sso_enabled', 'cf_access_app_id', 'cf_access_aud',
  'idp_entity_id', 'idp_sso_url', 'idp_certificate',
  'idp_metadata_xml', 'created_at', 'updated_at',
];

let pass = 0;
let fail = 0;

function ok(msg) { pass += 1; console.log('  PASS  ' + msg); }
function bad(msg, detail) {
  fail += 1;
  console.log('  FAIL  ' + msg + (detail ? ' — ' + detail : ''));
}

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

// ---------------------------------------------------------------------------
// §1. The org_sso_config table exists
// ---------------------------------------------------------------------------

console.log('§1. Checking the org_sso_config table exists on prod...');
const tableInfo = d1Exec('PRAGMA table_info(org_sso_config);');
if (tableInfo.error) {
  bad('Could not PRAGMA table_info(org_sso_config)', tableInfo.error);
} else {
  const columns = tableInfo.results.map(r => r.name);
  if (columns.length === 0) {
    bad('org_sso_config table not found on prod (PRAGMA returned 0 columns)');
  } else {
    ok('org_sso_config table exists on prod');
  }
}

// ---------------------------------------------------------------------------
// §2. The table has the 10 expected columns
// ---------------------------------------------------------------------------

console.log('§2. Checking the 10 expected columns...');
const tableInfo2 = d1Exec('PRAGMA table_info(org_sso_config);');
if (tableInfo2.error) {
  bad('Could not PRAGMA table_info(org_sso_config) for column check', tableInfo2.error);
} else {
  const columns = tableInfo2.results.map(r => r.name);
  const missing = EXPECTED_COLUMNS.filter(c => !columns.includes(c));
  if (missing.length > 0) {
    bad('Missing columns: ' + missing.join(', '));
  } else {
    ok('all 10 expected columns present (org_id, sso_enabled, cf_access_app_id, cf_access_aud, idp_entity_id, idp_sso_url, idp_certificate, idp_metadata_xml, created_at, updated_at)');
  }
}

// ---------------------------------------------------------------------------
// §3. The cf_access_app_id index exists
// ---------------------------------------------------------------------------

console.log('§3. Checking the cf_access_app_id index...');
const indexCheck = d1Exec(
  "SELECT name FROM sqlite_master WHERE type='index' AND tbl_name='org_sso_config';"
);
if (indexCheck.error) {
  bad('Could not query indexes on org_sso_config', indexCheck.error);
} else {
  const indexNames = indexCheck.results.map(r => r.name);
  if (!indexNames.includes('org_sso_config_cf_access_app_id_idx')) {
    bad('Missing index org_sso_config_cf_access_app_id_idx. Found: ' + indexNames.join(', '));
  } else {
    ok('org_sso_config_cf_access_app_id_idx exists on prod');
  }
}

// ---------------------------------------------------------------------------
// §4. The table is queryable (sanity check)
// ---------------------------------------------------------------------------

console.log('§4. Sanity check — table is queryable...');
const countCheck = d1Exec('SELECT count(*) AS n FROM org_sso_config;');
if (countCheck.error) {
  bad('Could not SELECT count(*) FROM org_sso_config', countCheck.error);
} else if (countCheck.results[0].n !== 0) {
  // The table starts empty (no orgs have enabled SAML yet). If
  // there are rows, that's not a failure — just unexpected.
  console.log('  INFO  org_sso_config has ' + countCheck.results[0].n + ' row(s) (expected 0 on a fresh install)');
  ok('table is queryable, count returned ' + countCheck.results[0].n);
} else {
  ok('table is queryable, count = 0 (no orgs have enabled SAML yet)');
}

// ---------------------------------------------------------------------------
// Summary
// ---------------------------------------------------------------------------

console.log('');
console.log('--- H1.1 verify summary ---');
console.log('  PASS: ' + pass);
console.log('  FAIL: ' + fail);
console.log('');
if (fail > 0) {
  console.log('❌ H1.1 verify FAILED — see FAIL lines above');
  process.exit(1);
} else {
  console.log('✅ H1.1 verify PASSED — org_sso_config table is live on prod (H1.1 v1)');
  process.exit(0);
}
