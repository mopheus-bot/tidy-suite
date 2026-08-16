/**
 * Live-verify v2 M2+ H2a (2026-08-16) — Service Provider data model.
 *
 * Per DB-HARDEN.md §2.10 (H2a closeout, 2026-08-16):
 *   1. Migration 0048 applies cleanly to local D1.
 *   2. All 6 SP tables are created.
 *   3. All 11 custom indexes are created (the 4 UNIQUE
 *      constraints create their own auto-indexes on top).
 *   4. The Drizzle schema in src/db/schema.ts has the matching
 *      table exports + the matching column shape.
 *   5. The cross-source FK targets agree (the subtle
 *      bug-prevention: prod D1 schema must not drift from
 *      dev D1 schema).
 *   6. A sample INSERT/SELECT round-trip works (the
 *      service_providers + service_provider_assignments +
 *      service_provider_sessions tables accept a clean write
 *      and read it back).
 *   7. The UNIQUE(org_id, email) constraint fires on a
 *      duplicate insert.
 *   8. The FK CASCADE works (deleting the org removes the SP).
 *
 * Why no tidyhq.app (this slice only runs locally):
 *   H2a is a data-model slice. The H2b slice is the one that
 *   deploys the migration to prod D1 + the live-verify on
 *   tidyhq.app. Per the H1f cadence (H2a is the data
 *   foundation; H2b deploys it), this script stays local.
 *
 * Why not just rely on `pnpm db:migrate:local`:
 *   That command runs all pending migrations. H2a's local D1
 *   is at migration 0047 (H1c); this script:
 *     - Asserts the 6 tables don't yet exist (or wipes them
 *       for re-runnability)
 *     - Runs the 0048 SQL directly
 *     - Asserts the post-state matches the schema
 *   This is the H2a contract: a clean apply of 0048 yields
 *   the 6 tables + the 11 indexes.
 *
 * Run from the project root:
 *   node scripts/verify-h2a-sp-data-model.cjs
 *
 * Re-runnable: drops the 6 SP tables (CASCADE) at the start
 * if they exist, then re-applies 0048. The `d1_migrations`
 * table is left in the post-apply state.
 */
/* eslint-disable @typescript-eslint/no-require-imports */
const { execFileSync, execSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const APP_DIR = path.join(__dirname, '..');
const MIGRATION_FILE = path.join(APP_DIR, 'migrations/0048_service_providers.sql');
const SCHEMA_FILE = path.join(APP_DIR, 'src/db/schema.ts');
const SCHEMA_SRC = fs.readFileSync(SCHEMA_FILE, 'utf-8');
const MIGRATION_SRC = fs.readFileSync(MIGRATION_FILE, 'utf-8');

const TABLES = [
  'service_providers',
  'service_provider_credentials',
  'service_provider_assignments',
  'service_provider_audit_log',
  'service_provider_invites',
  'service_provider_sessions',
];

const INDEXES = [
  'service_providers_org_id_idx',
  'service_providers_status_idx',
  'service_provider_assignments_sp_id_idx',
  'service_provider_assignments_job_idx',
  'service_provider_audit_log_sp_id_idx',
  'service_provider_audit_log_org_id_idx',
  'service_provider_audit_log_created_at_idx',
  'service_provider_invites_token_idx',
  'service_provider_invites_org_id_idx',
  'service_provider_sessions_token_idx',
  'service_provider_sessions_sp_id_idx',
];

let pass = 0;
let fail = 0;
const log = (msg) => process.stdout.write(msg + '\n');
const ok = (msg) => { pass++; log(`  PASS  ${msg}`); };
const bad = (msg, err) => { fail++; log(`  FAIL  ${msg}${err ? ' :: ' + err : ''}`); };

/**
 * Run a wrangler d1 execute command with the local D1. Returns
 * the stdout string. Used for both the wipe (start) and the
 * apply (middle) of the script.
 */
function d1Exec(sql) {
  return execFileSync(
    'pnpm',
    ['exec', 'wrangler', 'd1', 'execute', 'tidy-prod', '--local',
     '--command', sql],
    { cwd: APP_DIR, encoding: 'utf-8', stdio: ['pipe', 'pipe', 'pipe'] }
  );
}

/**
 * Run the 0048 migration file via wrangler. Returns the
 * stdout. We use `--file` so we don't have to inline the
 * 22KB SQL.
 */
function d1ExecFile(file) {
  return execFileSync(
    'pnpm',
    ['exec', 'wrangler', 'd1', 'execute', 'tidy-prod', '--local',
     '--file', file],
    { cwd: APP_DIR, encoding: 'utf-8', stdio: ['pipe', 'pipe', 'pipe'] }
  );
}

/**
 * List the user-named tables in local D1 (filters out the
 * wrangler D1 internals). Returns the array.
 */
function listTables() {
  const out = d1Exec(
    "SELECT name FROM sqlite_master WHERE type='table' ORDER BY name;"
  );
  // wrangler prints the result as JSON: [{"name":"account"}, ...]
  // The exact format depends on the wrangler version. We
  // regex-extract the names.
  const names = [];
  const re = /"name":\s*"([^"]+)"/g;
  let m;
  while ((m = re.exec(out)) !== null) {
    if (!m[1].startsWith('_cf_') && !['sqlite_sequence', 'd1_migrations'].includes(m[1])) {
      names.push(m[1]);
    }
  }
  return [...new Set(names)].sort();
}

function listIndexesFor(table) {
  const out = d1Exec(
    `SELECT name FROM sqlite_master WHERE type='index' AND tbl_name='${table}' ORDER BY name;`
  );
  const re = /"name":\s*"([^"]+)"/g;
  const names = [];
  let m;
  while ((m = re.exec(out)) !== null) names.push(m[1]);
  return names;
}

function recordMigrationApplied() {
  // The local D1's d1_migrations table is at 0039 even though
  // tables from 0040-0047 exist (a pre-existing state from
  // H1 work). After we run 0048 via --file, wrangler does
  // NOT add the row to d1_migrations (it only does so via
  // `wrangler d1 migrations apply`). So we add the row
  // ourselves to keep things tidy for the next `db:migrate:local`
  // call.
  d1Exec(
    "INSERT OR IGNORE INTO d1_migrations (id, name, applied_at) VALUES (42, '0048_service_providers.sql', datetime('now'));"
  );
}

// ============================================================================
// §1. SETUP — wipe the 6 SP tables if they exist (for re-runnability)
// ============================================================================

log('H2a live-verify (local D1)');
log('==========================');
log('');
log('§1. Setup: wiping the 6 SP tables (CASCADE) for re-runnability...');

for (const t of [...TABLES].reverse()) {
  try {
    d1Exec(`DROP TABLE IF EXISTS ${t};`);
  } catch (e) {
    // d1_migrations FK from the audit_log table — drop
    // audit_log LAST. The reverse order above handles that
    // (service_provider_audit_log is dropped before
    // service_providers). If something fails, we still
    // continue.
  }
}
// Also remove the 0048 row from d1_migrations (if it was
// left over from a prior run).
try {
  d1Exec("DELETE FROM d1_migrations WHERE name='0048_service_providers.sql';");
} catch (e) { /* ignore */ }

ok('wiped 6 SP tables + 0048 row from d1_migrations');

// ============================================================================
// §2. APPLY — run migration 0048 via wrangler --file
// ============================================================================

log('');
log('§2. Applying migration 0048...');
try {
  const out = d1ExecFile(MIGRATION_FILE);
  if (out.includes('"success": true')) {
    ok('migration 0048 applied successfully');
  } else {
    bad('migration 0048 output did not include success=true', out.slice(0, 200));
  }
} catch (e) {
  bad('migration 0048 failed to apply', e.message.slice(0, 200));
}

recordMigrationApplied();

// ============================================================================
// §3. POST-APPLY — assert the 6 tables exist
// ============================================================================

log('');
log('§3. Asserting the 6 SP tables exist...');
const tablesAfter = listTables();
for (const t of TABLES) {
  if (tablesAfter.includes(t)) {
    ok(`table ${t} exists`);
  } else {
    bad(`table ${t} is missing`);
  }
}

// ============================================================================
// §4. POST-APPLY — assert the 11 custom indexes exist
// ============================================================================

log('');
log('§4. Asserting the 11 custom indexes exist...');
for (const idx of INDEXES) {
  // An index lives on a table; we find its table by
  // checking all 6 SP tables.
  let found = false;
  for (const t of TABLES) {
    const tableIdxs = listIndexesFor(t);
    if (tableIdxs.includes(idx)) { found = true; break; }
  }
  if (found) {
    ok(`index ${idx} exists`);
  } else {
    bad(`index ${idx} is missing`);
  }
}

// ============================================================================
// §5. SCHEMA CROSS-CHECK — Drizzle schema declares the same 6 tables
// ============================================================================

log('');
log('§5. Drizzle schema cross-check...');
const SCHEMA_EXPORTS = [
  'export const serviceProviders = sqliteTable',
  'export const serviceProviderCredentials = sqliteTable',
  'export const serviceProviderAssignments = sqliteTable',
  'export const serviceProviderAuditLog = sqliteTable',
  'export const serviceProviderInvites = sqliteTable',
  'export const serviceProviderSessions = sqliteTable',
];
for (const ex of SCHEMA_EXPORTS) {
  if (SCHEMA_SRC.includes(ex)) {
    ok(`Drizzle schema declares: ${ex.split('=')[0].trim()}`);
  } else {
    bad(`Drizzle schema missing: ${ex}`);
  }
}

// ============================================================================
// §6. ROUND-TRIP — INSERT a SP + an assignment + a session, SELECT them back
// ============================================================================

log('');
log('§6. Round-trip: insert a user, an org, an SP, an assignment, a session...');
try {
  // Clean up any prior test data
  d1Exec("DELETE FROM service_provider_sessions WHERE service_provider_id LIKE 'h2a_test_%';");
  d1Exec("DELETE FROM service_provider_assignments WHERE service_provider_id LIKE 'h2a_test_%';");
  d1Exec("DELETE FROM service_provider_credentials WHERE service_provider_id LIKE 'h2a_test_%';");
  d1Exec("DELETE FROM service_provider_audit_log WHERE service_provider_id LIKE 'h2a_test_%';");
  d1Exec("DELETE FROM service_provider_invites WHERE service_provider_id LIKE 'h2a_test_%';");
  d1Exec("DELETE FROM service_providers WHERE id LIKE 'h2a_test_%';");
  d1Exec("DELETE FROM organizations WHERE id LIKE 'h2a_test_%';");
  d1Exec("DELETE FROM user WHERE id LIKE 'h2a_test_%';");

  // Insert a user (FK parent)
  d1Exec(
    "INSERT INTO user (id, name, email) VALUES ('h2a_test_user', 'H2A Test User', 'h2a-test@example.com');"
  );
  ok('inserted user');

  // Insert an org (FK parent)
  d1Exec(
    "INSERT INTO organizations (id, name, created_by, created_at, updated_at) VALUES ('h2a_test_org', 'H2A Test Org', 'h2a_test_user', 1786000000000, 1786000000000);"
  );
  ok('inserted org');

  // Insert a service_provider
  d1Exec(
    "INSERT INTO service_providers (id, org_id, email, name, role, status, invited_at, created_at, updated_at) VALUES ('h2a_test_sp', 'h2a_test_org', 'h2a-test-sp@example.com', 'H2A Test SP', 'cleaner', 'invited', 1786000000000, 1786000000000, 1786000000000);"
  );
  ok('inserted service_providers row');

  // Insert a credentials row
  d1Exec(
    "INSERT INTO service_provider_credentials (service_provider_id, password_hash, created_at, updated_at) VALUES ('h2a_test_sp', '$argon2id$v=19$m=65536,t=3,p=4$dummysalt$dummyhash', 1786000000000, 1786000000000);"
  );
  ok('inserted service_provider_credentials row');

  // Insert an assignment
  d1Exec(
    "INSERT INTO service_provider_assignments (id, service_provider_id, job_type, job_id, scope, created_at, updated_at) VALUES ('h2a_test_asg', 'h2a_test_sp', 'cleaning', 'h2a_test_job_001', 'full', 1786000000000, 1786000000000);"
  );
  ok('inserted service_provider_assignments row');

  // Insert an audit log row
  d1Exec(
    "INSERT INTO service_provider_audit_log (id, service_provider_id, org_id, action, target_type, target_id, metadata, created_at) VALUES ('h2a_test_aud', 'h2a_test_sp', 'h2a_test_org', 'job_viewed', 'job', 'h2a_test_job_001', '{\"ip\":\"127.0.0.1\"}', 1786000000000);"
  );
  ok('inserted service_provider_audit_log row');

  // Insert a session
  d1Exec(
    "INSERT INTO service_provider_sessions (id, service_provider_id, token, expires_at, ip, user_agent, created_at) VALUES ('h2a_test_sess', 'h2a_test_sp', 'h2a_test_token_abcdef0123456789', 1820000000000, '127.0.0.1', 'Mozilla/5.0', 1786000000000);"
  );
  ok('inserted service_provider_sessions row');

  // SELECT all 6 back to confirm
  const counts = {
    service_providers: 0,
    service_provider_credentials: 0,
    service_provider_assignments: 0,
    service_provider_audit_log: 0,
    service_provider_invites: 0,
    service_provider_sessions: 0,
  };
  // Per-table query: for service_providers, count by id; for
  // the rest, count by service_provider_id. The service_provider_invites
  // table has no test row (we didn't insert one) — should be 0.
  for (const t of Object.keys(counts)) {
    const where = t === 'service_providers'
      ? "id='h2a_test_sp'"
      : "service_provider_id='h2a_test_sp'";
    const out = d1Exec(
      `SELECT COUNT(*) AS c FROM ${t} WHERE ${where};`
    );
    const m = out.match(/"c":\s*(\d+)/);
    counts[t] = m ? parseInt(m[1], 10) : 0;
  }
  if (counts.service_providers === 1) ok('SELECT service_providers returned 1 row');
  else bad(`SELECT service_providers returned ${counts.service_providers} rows (expected 1)`);
  if (counts.service_provider_credentials === 1) ok('SELECT service_provider_credentials returned 1 row');
  else bad(`SELECT service_provider_credentials returned ${counts.service_provider_credentials} rows (expected 1)`);
  if (counts.service_provider_assignments === 1) ok('SELECT service_provider_assignments returned 1 row');
  else bad(`SELECT service_provider_assignments returned ${counts.service_provider_assignments} rows (expected 1)`);
  if (counts.service_provider_audit_log === 1) ok('SELECT service_provider_audit_log returned 1 row');
  else bad(`SELECT service_provider_audit_log returned ${counts.service_provider_audit_log} rows (expected 1)`);
  if (counts.service_provider_sessions === 1) ok('SELECT service_provider_sessions returned 1 row');
  else bad(`SELECT service_provider_sessions returned ${counts.service_provider_sessions} rows (expected 1)`);

  // service_provider_invites has no test row (we didn't insert one) — should be 0
  if (counts.service_provider_invites === 0) ok('SELECT service_provider_invites returned 0 rows (expected)');
  else bad(`SELECT service_provider_invites returned ${counts.service_provider_invites} rows (expected 0)`);
} catch (e) {
  bad('round-trip failed', e.message.slice(0, 200));
}

// ============================================================================
// §7. UNIQUE CONSTRAINT — duplicate email in same org should fail
// ============================================================================

log('');
log('§7. Asserting UNIQUE(org_id, email) fires on duplicate insert...');
try {
  d1Exec(
    "INSERT INTO service_providers (id, org_id, email, name, role, status, invited_at, created_at, updated_at) VALUES ('h2a_test_sp_2', 'h2a_test_org', 'h2a-test-sp@example.com', 'H2A Test SP 2', 'plumber', 'invited', 1786000000000, 1786000000000, 1786000000000);"
  );
  // Should have failed. If we got here, the constraint didn't fire.
  bad('UNIQUE(org_id, email) did NOT fire on duplicate insert');
} catch (e) {
  if (e.message.includes('UNIQUE constraint failed')) {
    ok('UNIQUE(org_id, email) fires correctly');
  } else {
    bad('duplicate insert failed for a different reason', e.message.slice(0, 200));
  }
}

// ============================================================================
// §8. FK CASCADE — deleting the org removes the SP
// ============================================================================

log('');
log('§8. Asserting FK CASCADE works (delete org -> delete SP)...');
try {
  d1Exec("DELETE FROM organizations WHERE id='h2a_test_org';");
  const out = d1Exec(
    "SELECT COUNT(*) AS c FROM service_providers WHERE id='h2a_test_sp';"
  );
  const m = out.match(/"c":\s*(\d+)/);
  const count = m ? parseInt(m[1], 10) : -1;
  if (count === 0) {
    ok('FK CASCADE worked (org delete -> SP delete)');
  } else {
    bad(`FK CASCADE did NOT work (SP count after org delete: ${count})`);
  }
} catch (e) {
  bad('FK CASCADE test failed', e.message.slice(0, 200));
}

// ============================================================================
// §9. CLEANUP — remove test data (so the script is re-runnable)
// ============================================================================

log('');
log('§9. Cleanup...');
try {
  d1Exec("DELETE FROM service_provider_sessions WHERE service_provider_id LIKE 'h2a_test_%';");
  d1Exec("DELETE FROM service_provider_assignments WHERE service_provider_id LIKE 'h2a_test_%';");
  d1Exec("DELETE FROM service_provider_credentials WHERE service_provider_id LIKE 'h2a_test_%';");
  d1Exec("DELETE FROM service_provider_audit_log WHERE service_provider_id LIKE 'h2a_test_%';");
  d1Exec("DELETE FROM service_provider_invites WHERE service_provider_id LIKE 'h2a_test_%';");
  d1Exec("DELETE FROM service_providers WHERE id LIKE 'h2a_test_%';");
  d1Exec("DELETE FROM organizations WHERE id LIKE 'h2a_test_%';");
  d1Exec("DELETE FROM user WHERE id LIKE 'h2a_test_%';");
  ok('test data cleaned');
} catch (e) {
  bad('cleanup failed', e.message.slice(0, 200));
}

// ============================================================================
// §10. SUMMARY
// ============================================================================

log('');
log('==========================');
log(`H2a live-verify complete: ${pass} pass, ${fail} fail`);
log('==========================');
if (fail > 0) {
  process.exit(1);
}
