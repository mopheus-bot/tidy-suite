/**
 * Live-verify v2 M2+ H7b (2026-08-16) — Customer auth flow.
 *
 * Per DB-HARDEN.md §7.2 (H7b plan, locked 2026-08-16) +
 * RBAC.md §6 + TIER-AUDIT.md §1.2-1.5 + CUSTOMER-PORTAL.md
 * Phase 3:
 *   1. Migration 0050 applies cleanly to local D1.
 *   2. The 2 new tables (customer_invites, customer_credentials)
 *      are created.
 *   3. The 2 custom indexes (per migration 0050) are created.
 *   4. The Drizzle schema in src/db/schema.ts has the matching
 *      table exports.
 *   5. A sample INSERT/SELECT round-trip works on both
 *      tables.
 *   6. The UNIQUE(token) constraint fires on a duplicate insert
 *      into customer_invites.
 *   7. The 1:1 PK on customer_credentials rejects a duplicate
 *      customer_id.
 *   8. The FK CASCADE works (deleting the customer removes
 *      the credentials row).
 *
 * Why this script is local D1 only (no tidyhq.app):
 *   The H7b tidyhq.app live-verify (which actually calls
 *   the magic-link request/verify + login + logout endpoints
 *   against the deployed Worker) runs AFTER the user
 *   approves the deploy. The H7b PR is the deployable
 *   code; the local D1 verify is the data + schema
 *   contract.
 *
 * Re-runnable: drops the 2 new tables (CASCADE) at the start
 * if they exist, then re-applies 0050. The `d1_migrations`
 * table is left in the post-apply state.
 *
 * Self-healing setup: resets the test customer's
 * portal_access_enabled flag + deletes any test sessions
 * from a prior run, mirroring the H1f/H2b/H2c self-healing
 * pattern.
 */
/* eslint-disable @typescript-eslint/no-require-imports */
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const APP_DIR = path.join(__dirname, '..');
const MIGRATION_FILE = path.join(APP_DIR, 'migrations/0050_customer_auth.sql');
const SCHEMA_FILE = path.join(APP_DIR, 'src/db/schema.ts');
const SCHEMA_SRC = fs.readFileSync(SCHEMA_FILE, 'utf-8');
const MIGRATION_SRC = fs.readFileSync(MIGRATION_FILE, 'utf-8');

const TABLES = [
  'customer_invites',
  'customer_credentials',
];

const INDEXES = [
  'customer_invites_token_idx',
  'customer_invites_customer_id_idx',
];

let pass = 0;
let fail = 0;
const log = (msg) => process.stdout.write(msg + '\n');
const ok = (msg) => { pass++; log(`  PASS  ${msg}`); };
const bad = (msg, err) => { fail++; log(`  FAIL  ${msg}${err ? ' :: ' + err : ''}`); };

function d1Exec(sql) {
  return execFileSync(
    'pnpm',
    ['exec', 'wrangler', 'd1', 'execute', 'tidy-prod', '--local',
     '--command', sql],
    { cwd: APP_DIR, encoding: 'utf-8', stdio: ['pipe', 'pipe', 'pipe'] }
  );
}

function d1ExecFile(file) {
  return execFileSync(
    'pnpm',
    ['exec', 'wrangler', 'd1', 'execute', 'tidy-prod', '--local',
     '--file', file],
    { cwd: APP_DIR, encoding: 'utf-8', stdio: ['pipe', 'pipe', 'pipe'] }
  );
}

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
  d1Exec(
    "INSERT OR IGNORE INTO d1_migrations (id, name, applied_at) VALUES (44, '0050_customer_auth.sql', datetime('now'));"
  );
}

// ============================================================================
// §1. SETUP — wipe the 2 new tables if they exist
// ============================================================================

log('H7b live-verify (local D1)');
log('==========================');
log('');
log('§1. Setup: wiping the 2 customer-auth tables (CASCADE) for re-runnability...');

// Clean test data from prior runs (also clears anything
// that would block the drop — customer_invites rows that
// FK to the test customer).
try {
  d1Exec("DELETE FROM customer_invites WHERE customer_id LIKE 'h7b_test_%';");
  d1Exec("DELETE FROM customer_credentials WHERE customer_id LIKE 'h7b_test_%';");
  d1Exec("DELETE FROM customers WHERE id LIKE 'h7b_test_%';");
  d1Exec("DELETE FROM organizations WHERE id LIKE 'h7b_test_%';");
  d1Exec("DELETE FROM user WHERE id LIKE 'h7b_test_%';");
} catch (e) { /* ignore — first run */ }

// Reverse order so FKs don't block the drop. customer_invites
// FKs to customers, so customers must be dropped AFTER invites.
// customer_credentials PK IS the customer_id (CASCADE), so
// credentials go when customers go. But we drop them first
// anyway for clarity.
for (const t of [...TABLES].reverse()) {
  try {
    d1Exec(`DROP TABLE IF EXISTS ${t};`);
  } catch (e) { /* ignore */ }
}

try {
  d1Exec("DELETE FROM d1_migrations WHERE name='0050_customer_auth.sql';");
} catch (e) { /* ignore */ }

ok('wiped 2 customer-auth tables + 0050 row from d1_migrations');

// ============================================================================
// §2. APPLY — run migration 0050 via wrangler --file
// ============================================================================

log('');
log('§2. Applying migration 0050...');
try {
  const out = d1ExecFile(MIGRATION_FILE);
  if (out.includes('"success": true')) {
    ok('migration 0050 applied successfully');
  } else {
    bad('migration 0050 output did not include success=true', out.slice(0, 200));
  }
} catch (e) {
  bad('migration 0050 failed to apply', e.message.slice(0, 200));
}

recordMigrationApplied();

// ============================================================================
// §3. POST-APPLY — assert the 2 tables exist
// ============================================================================

log('');
log('§3. Asserting the 2 customer-auth tables exist...');
const tablesAfter = listTables();
for (const t of TABLES) {
  if (tablesAfter.includes(t)) {
    ok(`table ${t} exists`);
  } else {
    bad(`table ${t} is missing`);
  }
}

// ============================================================================
// §4. POST-APPLY — assert the 2 custom indexes exist
// ============================================================================

log('');
log('§4. Asserting the 2 custom indexes exist...');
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
// §5. SCHEMA CROSS-CHECK — Drizzle schema declares the same 2 tables
// ============================================================================

log('');
log('§5. Drizzle schema cross-check...');
const SCHEMA_EXPORTS = [
  'export const customerInvites = sqliteTable',
  'export const customerCredentials = sqliteTable',
];
for (const ex of SCHEMA_EXPORTS) {
  if (SCHEMA_SRC.includes(ex)) {
    ok(`Drizzle schema declares: ${ex.split('=')[0].trim()}`);
  } else {
    bad(`Drizzle schema missing: ${ex}`);
  }
}

// ============================================================================
// §6. ROUND-TRIP — INSERT a customer, an invite, a credentials row
// ============================================================================

log('');
log('§6. Round-trip: insert a user, an org, a customer, an invite, a credential row...');
try {
  // Clean up any prior test data
  d1Exec("DELETE FROM customer_invites WHERE customer_id LIKE 'h7b_test_%';");
  d1Exec("DELETE FROM customer_credentials WHERE customer_id LIKE 'h7b_test_%';");
  d1Exec("DELETE FROM customers WHERE id LIKE 'h7b_test_%';");
  d1Exec("DELETE FROM organizations WHERE id LIKE 'h7b_test_%';");
  d1Exec("DELETE FROM user WHERE id LIKE 'h7b_test_%';");

  // Insert a user (FK parent for organizations.created_by)
  d1Exec(
    "INSERT INTO user (id, name, email) VALUES ('h7b_test_user', 'H7B Test User', 'h7b-test@example.com');"
  );
  ok('inserted user');

  // Insert an org (FK parent for customers.org_id + invites.org_id)
  d1Exec(
    "INSERT INTO organizations (id, name, created_by, created_at, updated_at) VALUES ('h7b_test_org', 'H7B Test Org', 'h7b_test_user', 1786000000000, 1786000000000);"
  );
  ok('inserted org');

  // Insert a customer with portal_access_enabled = 1
  d1Exec(
    "INSERT INTO customers (id, org_id, name, contact_email, portal_access_enabled, created_at, updated_at) VALUES ('h7b_test_customer', 'h7b_test_org', 'H7B Test Customer', 'h7b-test-customer@example.com', 1, 1786000000000, 1786000000000);"
  );
  ok('inserted customer (portal_access_enabled=1)');

  // Insert a magic-link invite row
  d1Exec(
    "INSERT INTO customer_invites (id, customer_id, org_id, token, created_at, expires_at, ip, user_agent) VALUES ('h7b_test_inv', 'h7b_test_customer', 'h7b_test_org', 'h7b_test_token_abcdef0123456789', 1786000000000, 1786200000000, '127.0.0.1', 'Mozilla/5.0');"
  );
  ok('inserted customer_invites row');

  // Insert a credentials row
  d1Exec(
    "INSERT INTO customer_credentials (customer_id, password_hash, failed_attempts, created_at, updated_at) VALUES ('h7b_test_customer', '$pbkdf2$100000$dummysalt$dummyhash', 0, 1786000000000, 1786000000000);"
  );
  ok('inserted customer_credentials row');

  // SELECT both back to confirm
  const invCount = (d1Exec(
    "SELECT COUNT(*) AS c FROM customer_invites WHERE customer_id='h7b_test_customer';"
  ).match(/"c":\s*(\d+)/) || [])[1];
  if (parseInt(invCount, 10) === 1) ok('SELECT customer_invites returned 1 row');
  else bad(`SELECT customer_invites returned ${invCount} rows (expected 1)`);

  const credCount = (d1Exec(
    "SELECT COUNT(*) AS c FROM customer_credentials WHERE customer_id='h7b_test_customer';"
  ).match(/"c":\s*(\d+)/) || [])[1];
  if (parseInt(credCount, 10) === 1) ok('SELECT customer_credentials returned 1 row');
  else bad(`SELECT customer_credentials returned ${credCount} rows (expected 1)`);

  // Verify the denormalized org_id on the invite is correct
  const orgIdOut = d1Exec(
    "SELECT org_id FROM customer_invites WHERE id='h7b_test_inv';"
  );
  if (orgIdOut.includes('"org_id": "h7b_test_org"')) {
    ok('customer_invites.org_id is denormalized correctly');
  } else {
    bad('customer_invites.org_id is wrong', orgIdOut.slice(0, 200));
  }
} catch (e) {
  bad('round-trip failed', e.message.slice(0, 200));
}

// ============================================================================
// §7. UNIQUE CONSTRAINT — duplicate token should fail
// ============================================================================

log('');
log('§7. Asserting UNIQUE(token) fires on duplicate insert into customer_invites...');
try {
  d1Exec(
    "INSERT INTO customer_invites (id, customer_id, org_id, token, created_at, expires_at) VALUES ('h7b_test_inv_2', 'h7b_test_customer', 'h7b_test_org', 'h7b_test_token_abcdef0123456789', 1786000000000, 1786200000000);"
  );
  bad('UNIQUE(token) did NOT fire on duplicate insert');
} catch (e) {
  if (e.message.includes('UNIQUE constraint failed')) {
    ok('UNIQUE(token) fires correctly');
  } else {
    bad('duplicate insert failed for a different reason', e.message.slice(0, 200));
  }
}

// ============================================================================
// §8. 1:1 PK CONSTRAINT — duplicate customer_id should fail on customer_credentials
// ============================================================================

log('');
log('§8. Asserting PK (1:1 customer_id) fires on duplicate insert into customer_credentials...');
try {
  d1Exec(
    "INSERT INTO customer_credentials (customer_id, password_hash, failed_attempts, created_at, updated_at) VALUES ('h7b_test_customer', '$pbkdf2$100000$otherdummysalt$otherdummyhash', 0, 1786000000000, 1786000000000);"
  );
  bad('PK (customer_id) did NOT fire on duplicate insert');
} catch (e) {
  if (e.message.includes('UNIQUE constraint failed')) {
    ok('PK (customer_id) fires correctly (1:1 with customers)');
  } else {
    bad('duplicate insert failed for a different reason', e.message.slice(0, 200));
  }
}

// ============================================================================
// §9. FK CASCADE — deleting the customer removes the credentials row
// ============================================================================

log('');
log('§9. Asserting FK CASCADE works (delete customer -> delete credentials)...');
try {
  // Delete the customer (CASCADE removes credentials + invites).
  d1Exec("DELETE FROM customers WHERE id='h7b_test_customer';");
  const credCount = (d1Exec(
    "SELECT COUNT(*) AS c FROM customer_credentials WHERE customer_id='h7b_test_customer';"
  ).match(/"c":\s*(\d+)/) || [])[1];
  if (parseInt(credCount, 10) === 0) {
    ok('FK CASCADE worked (customer delete -> credentials delete)');
  } else {
    bad(`FK CASCADE did NOT work (credentials count after customer delete: ${credCount})`);
  }
  const invCount = (d1Exec(
    "SELECT COUNT(*) AS c FROM customer_invites WHERE customer_id='h7b_test_customer';"
  ).match(/"c":\s*(\d+)/) || [])[1];
  if (parseInt(invCount, 10) === 0) {
    ok('FK CASCADE worked (customer delete -> invites delete)');
  } else {
    bad(`FK CASCADE did NOT work (invites count after customer delete: ${invCount})`);
  }
} catch (e) {
  bad('FK CASCADE test failed', e.message.slice(0, 200));
}

// ============================================================================
// §10. CLEANUP — remove test data
// ============================================================================

log('');
log('§10. Cleanup...');
try {
  d1Exec("DELETE FROM customer_invites WHERE customer_id LIKE 'h7b_test_%';");
  d1Exec("DELETE FROM customer_credentials WHERE customer_id LIKE 'h7b_test_%';");
  d1Exec("DELETE FROM customers WHERE id LIKE 'h7b_test_%';");
  d1Exec("DELETE FROM organizations WHERE id LIKE 'h7b_test_%';");
  d1Exec("DELETE FROM user WHERE id LIKE 'h7b_test_%';");
  ok('test data cleaned');
} catch (e) {
  bad('cleanup failed', e.message.slice(0, 200));
}

// ============================================================================
// §11. SUMMARY
// ============================================================================

log('');
log('==========================');
log(`H7b live-verify complete: ${pass} pass, ${fail} fail`);
log('==========================');
if (fail > 0) {
  process.exit(1);
}
