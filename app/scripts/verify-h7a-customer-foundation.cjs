/**
 * Live-verify v2 M2+ H7a (2026-08-16) — Customer role + portal
 * auth (foundation slice).
 *
 * Per DB-HARDEN.md §7 (H7 spec, locked 2026-08-15) + RBAC.md
 * §6 + TIER-AUDIT.md §1.2-1.5 + CUSTOMER-PORTAL.md Phase 3:
 *   1. Migration 0049 applies cleanly to local D1.
 *   2. The 2 new tables (customer_portal_sessions,
 *      customer_portal_audit_log) are created.
 *   3. The 5 custom indexes (per migration 0049) are created.
 *   4. The customers table now has the portal_access_enabled
 *      column (the ALTER ran cleanly).
 *   5. The Drizzle schema in src/db/schema.ts has the matching
 *      table exports + the matching column shape.
 *   6. A sample INSERT/SELECT round-trip works (the
 *      customer_portal_sessions table accepts a clean write
 *      and reads it back; the audit log table does the same).
 *   7. The UNIQUE(token) constraint fires on a duplicate insert.
 *   8. The RESTRICT FK works (deleting the customer fails if
 *      there's an audit log row referencing them).
 *
 * Why this script is local D1 only (no tidyhq.app):
 *   H7a is the foundation slice — data model + middleware +
 *   1 smoke-test route. The tidyhq.app live-verify (which
 *   actually calls /api/customer/me against the deployed
 *   Worker) is the H7b slice (when the magic-link verify
 *   endpoint is ready, since H7a's smoke-test route requires
 *   manually inserting a session row). Mirrors the H2a/H2b
 *   cadence.
 *
 * Why not just rely on `pnpm db:migrate:local`:
 *   That command runs all pending migrations. H7a's local D1
 *   is at migration 0048 (H2a); this script:
 *     - Asserts the 2 customer-portal tables don't yet exist
 *       (or wipes them for re-runnability)
 *     - Runs the 0049 SQL directly
 *     - Asserts the post-state matches the schema
 *
 * Run from the project root:
 *   node scripts/verify-h7a-customer-foundation.cjs
 *
 * Re-runnable: drops the 2 customer-portal tables (CASCADE) at
 * the start if they exist, then re-applies 0049. The
 * `d1_migrations` table is left in the post-apply state.
 *
 * Self-healing setup: resets the test customer's
 * portal_access_enabled flag + deletes any test sessions from
 * a prior run, mirroring the H1f/H2b/H2c self-healing pattern.
 */
/* eslint-disable @typescript-eslint/no-require-imports */
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const APP_DIR = path.join(__dirname, '..');
const MIGRATION_FILE = path.join(APP_DIR, 'migrations/0049_customer_portal.sql');
const SCHEMA_FILE = path.join(APP_DIR, 'src/db/schema.ts');
const SCHEMA_SRC = fs.readFileSync(SCHEMA_FILE, 'utf-8');
const MIGRATION_SRC = fs.readFileSync(MIGRATION_FILE, 'utf-8');

const TABLES = [
  'customer_portal_sessions',
  'customer_portal_audit_log',
];

const INDEXES = [
  'customer_portal_sessions_token_idx',
  'customer_portal_sessions_customer_id_idx',
  'customer_portal_audit_log_customer_id_idx',
  'customer_portal_audit_log_org_id_idx',
  'customer_portal_audit_log_created_at_idx',
];

let pass = 0;
let fail = 0;
const log = (msg) => process.stdout.write(msg + '\n');
const ok = (msg) => { pass++; log(`  PASS  ${msg}`); };
const bad = (msg, err) => { fail++; log(`  FAIL  ${msg}${err ? ' :: ' + err : ''}`); };

/**
 * Run a wrangler d1 execute command with the local D1. Returns
 * the stdout string.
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
 * Run the 0049 migration file via wrangler. Returns the
 * stdout.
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
  // The local D1's d1_migrations table is at 0048 (H2a) but
  // is missing 0040-0047. After we run 0049 via --file,
  // wrangler does NOT add the row to d1_migrations (it only
  // does so via `wrangler d1 migrations apply`). So we add
  // the row ourselves to keep things tidy for the next
  // `db:migrate:local` call. The id 43 picks up after the
  // H2a row (id 42) per the H2a verify script's pattern.
  d1Exec(
    "INSERT OR IGNORE INTO d1_migrations (id, name, applied_at) VALUES (43, '0049_customer_portal.sql', datetime('now'));"
  );
}

/**
 * Assert a column exists on a table. Returns true if the
 * column is present.
 */
function columnExists(table, column) {
  const out = d1Exec(`PRAGMA table_info(${table});`);
  return out.includes(`"name": "${column}"`);
}

// ============================================================================
// §1. SETUP — wipe the 2 customer-portal tables if they exist
// ============================================================================

log('H7a live-verify (local D1)');
log('==========================');
log('');
log('§1. Setup: wiping the 2 customer-portal tables (CASCADE) for re-runnability...');

// Clean test data from prior runs FIRST (before dropping tables,
// in case a prior run left the audit_log in a state that blocks
// the drop).
try {
  d1Exec("DELETE FROM customer_portal_audit_log WHERE customer_id LIKE 'h7a_test_%';");
  d1Exec("DELETE FROM customer_portal_sessions WHERE customer_id LIKE 'h7a_test_%';");
  d1Exec("DELETE FROM customers WHERE id LIKE 'h7a_test_%';");
  d1Exec("DELETE FROM organizations WHERE id LIKE 'h7a_test_%';");
  d1Exec("DELETE FROM user WHERE id LIKE 'h7a_test_%';");
} catch (e) { /* ignore — first run */ }

// Reverse order so FKs don't block the drop. The audit_log has
// RESTRICT on customer_id, so if a test customer has audit_log
// rows, the customers table can't be dropped. The DELETE above
// should handle that; this is belt-and-suspenders.
for (const t of [...TABLES].reverse()) {
  try {
    d1Exec(`DROP TABLE IF EXISTS ${t};`);
  } catch (e) { /* ignore */ }
}

// Also remove the 0049 row from d1_migrations (if it was left
// over from a prior run).
try {
  d1Exec("DELETE FROM d1_migrations WHERE name='0049_customer_portal.sql';");
} catch (e) { /* ignore */ }

ok('wiped 2 customer-portal tables + 0049 row from d1_migrations');

// ============================================================================
// §2. APPLY — run migration 0049 via wrangler --file
// ============================================================================

log('');
log('§2. Applying migration 0049...');
try {
  const out = d1ExecFile(MIGRATION_FILE);
  if (out.includes('"success": true')) {
    ok('migration 0049 applied successfully');
  } else {
    bad('migration 0049 output did not include success=true', out.slice(0, 200));
  }
} catch (e) {
  bad('migration 0049 failed to apply', e.message.slice(0, 200));
}

recordMigrationApplied();

// ============================================================================
// §3. POST-APPLY — assert the 2 tables exist
// ============================================================================

log('');
log('§3. Asserting the 2 customer-portal tables exist...');
const tablesAfter = listTables();
for (const t of TABLES) {
  if (tablesAfter.includes(t)) {
    ok(`table ${t} exists`);
  } else {
    bad(`table ${t} is missing`);
  }
}

// ============================================================================
// §4. POST-APPLY — assert the customers.portal_access_enabled column
// ============================================================================

log('');
log('§4. Asserting customers.portal_access_enabled column was added...');
if (columnExists('customers', 'portal_access_enabled')) {
  ok('customers.portal_access_enabled column exists');
} else {
  bad('customers.portal_access_enabled column is missing');
}
// Also assert the default is 0 (every existing customer should
// have portal access disabled, per the migration default).
try {
  const out = d1Exec("SELECT portal_access_enabled FROM customers LIMIT 1;");
  if (out.includes('"portal_access_enabled": 0') || out.includes('"portal_access_enabled":0')) {
    ok('customers.portal_access_enabled defaults to 0');
  } else {
    // Empty result is fine if there are no customers — the
    // default is set in the schema, not the data.
    if (out.includes('[]') || out.includes('"results": []')) {
      ok('customers table is empty (default inferred from schema, not data)');
    } else {
      bad('customers.portal_access_enabled default could not be verified', out.slice(0, 200));
    }
  }
} catch (e) {
  bad('customers.portal_access_enabled default check failed', e.message.slice(0, 200));
}

// ============================================================================
// §5. POST-APPLY — assert the 5 custom indexes exist
// ============================================================================

log('');
log('§5. Asserting the 5 custom indexes exist...');
for (const idx of INDEXES) {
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
// §6. SCHEMA CROSS-CHECK — Drizzle schema declares the same 2 tables
// ============================================================================

log('');
log('§6. Drizzle schema cross-check...');
const SCHEMA_EXPORTS = [
  'export const customerPortalSessions = sqliteTable',
  'export const customerPortalAuditLog = sqliteTable',
];
for (const ex of SCHEMA_EXPORTS) {
  if (SCHEMA_SRC.includes(ex)) {
    ok(`Drizzle schema declares: ${ex.split('=')[0].trim()}`);
  } else {
    bad(`Drizzle schema missing: ${ex}`);
  }
}
// Also assert the customers table export includes the new column.
if (SCHEMA_SRC.includes("portalAccessEnabled: integer('portal_access_enabled'")) {
  ok('Drizzle customers export includes portalAccessEnabled column');
} else {
  bad('Drizzle customers export is missing portalAccessEnabled column');
}

// ============================================================================
// §7. ROUND-TRIP — INSERT a customer + a session + an audit row
// ============================================================================

log('');
log('§7. Round-trip: insert a user, an org, a customer, a session, an audit row...');
try {
  // Clean up any prior test data
  d1Exec("DELETE FROM customer_portal_audit_log WHERE customer_id LIKE 'h7a_test_%';");
  d1Exec("DELETE FROM customer_portal_sessions WHERE customer_id LIKE 'h7a_test_%';");
  d1Exec("DELETE FROM customers WHERE id LIKE 'h7a_test_%';");
  d1Exec("DELETE FROM organizations WHERE id LIKE 'h7a_test_%';");
  d1Exec("DELETE FROM user WHERE id LIKE 'h7a_test_%';");

  // Insert a user (FK parent for organizations.created_by)
  d1Exec(
    "INSERT INTO user (id, name, email) VALUES ('h7a_test_user', 'H7A Test User', 'h7a-test@example.com');"
  );
  ok('inserted user');

  // Insert an org (FK parent for customers.org_id + audit_log.org_id)
  d1Exec(
    "INSERT INTO organizations (id, name, created_by, created_at, updated_at) VALUES ('h7a_test_org', 'H7A Test Org', 'h7a_test_user', 1786000000000, 1786000000000);"
  );
  ok('inserted org');

  // Insert a customer with portal_access_enabled = 1
  d1Exec(
    "INSERT INTO customers (id, org_id, name, contact_email, portal_access_enabled, created_at, updated_at) VALUES ('h7a_test_customer', 'h7a_test_org', 'H7A Test Customer', 'h7a-test-customer@example.com', 1, 1786000000000, 1786000000000);"
  );
  ok('inserted customer (portal_access_enabled=1)');

  // Insert a session row
  d1Exec(
    "INSERT INTO customer_portal_sessions (id, customer_id, token, expires_at, ip, user_agent, last_seen_at, created_at) VALUES ('h7a_test_sess', 'h7a_test_customer', 'h7a_test_token_abcdef0123456789', 1820000000000, '127.0.0.1', 'Mozilla/5.0', 1786000000000, 1786000000000);"
  );
  ok('inserted customer_portal_sessions row');

  // Insert an audit log row
  d1Exec(
    "INSERT INTO customer_portal_audit_log (id, customer_id, org_id, action, target_type, target_id, metadata, created_at) VALUES ('h7a_test_aud', 'h7a_test_customer', 'h7a_test_org', 'session_created', null, null, '{\"ip\":\"127.0.0.1\"}', 1786000000000);"
  );
  ok('inserted customer_portal_audit_log row');

  // SELECT both back to confirm
  const sessCount = (d1Exec(
    "SELECT COUNT(*) AS c FROM customer_portal_sessions WHERE customer_id='h7a_test_customer';"
  ).match(/"c":\s*(\d+)/) || [])[1];
  if (parseInt(sessCount, 10) === 1) ok('SELECT customer_portal_sessions returned 1 row');
  else bad(`SELECT customer_portal_sessions returned ${sessCount} rows (expected 1)`);

  const audCount = (d1Exec(
    "SELECT COUNT(*) AS c FROM customer_portal_audit_log WHERE customer_id='h7a_test_customer';"
  ).match(/"c":\s*(\d+)/) || [])[1];
  if (parseInt(audCount, 10) === 1) ok('SELECT customer_portal_audit_log returned 1 row');
  else bad(`SELECT customer_portal_audit_log returned ${audCount} rows (expected 1)`);

  // Verify the denormalized org_id on the audit log is correct
  const orgIdOut = d1Exec(
    "SELECT org_id FROM customer_portal_audit_log WHERE id='h7a_test_aud';"
  );
  if (orgIdOut.includes('"org_id": "h7a_test_org"')) {
    ok('customer_portal_audit_log.org_id is denormalized correctly');
  } else {
    bad('customer_portal_audit_log.org_id is wrong', orgIdOut.slice(0, 200));
  }
} catch (e) {
  bad('round-trip failed', e.message.slice(0, 200));
}

// ============================================================================
// §8. UNIQUE CONSTRAINT — duplicate token should fail
// ============================================================================

log('');
log('§8. Asserting UNIQUE(token) fires on duplicate insert...');
try {
  d1Exec(
    "INSERT INTO customer_portal_sessions (id, customer_id, token, expires_at, created_at) VALUES ('h7a_test_sess_2', 'h7a_test_customer', 'h7a_test_token_abcdef0123456789', 1820000000000, 1786000000000);"
  );
  // Should have failed. If we got here, the constraint didn't fire.
  bad('UNIQUE(token) did NOT fire on duplicate insert');
} catch (e) {
  if (e.message.includes('UNIQUE constraint failed')) {
    ok('UNIQUE(token) fires correctly');
  } else {
    bad('duplicate insert failed for a different reason', e.message.slice(0, 200));
  }
}

// ============================================================================
// §9. RESTRICT FK — deleting a customer with an audit log row should fail
// ============================================================================

log('');
log('§9. Asserting RESTRICT FK fires when deleting a customer with audit log rows...');
try {
  d1Exec("DELETE FROM customers WHERE id='h7a_test_customer';");
  // Should have failed. If we got here, the RESTRICT didn't fire.
  bad('RESTRICT FK did NOT fire on customer delete');
} catch (e) {
  if (e.message.includes('FOREIGN KEY constraint failed')) {
    ok('RESTRICT FK fires correctly (audit log is the compliance record)');
  } else {
    bad('customer delete failed for a different reason', e.message.slice(0, 200));
  }
}

// ============================================================================
// §10. CLEANUP — remove test data (so the script is re-runnable)
// ============================================================================

log('');
log('§10. Cleanup...');
try {
  d1Exec("DELETE FROM customer_portal_audit_log WHERE customer_id LIKE 'h7a_test_%';");
  d1Exec("DELETE FROM customer_portal_sessions WHERE customer_id LIKE 'h7a_test_%';");
  d1Exec("DELETE FROM customers WHERE id LIKE 'h7a_test_%';");
  d1Exec("DELETE FROM organizations WHERE id LIKE 'h7a_test_%';");
  d1Exec("DELETE FROM user WHERE id LIKE 'h7a_test_%';");
  ok('test data cleaned');
} catch (e) {
  bad('cleanup failed', e.message.slice(0, 200));
}

// ============================================================================
// §11. SUMMARY
// ============================================================================

log('');
log('==========================');
log(`H7a live-verify complete: ${pass} pass, ${fail} fail`);
log('==========================');
if (fail > 0) {
  process.exit(1);
}
