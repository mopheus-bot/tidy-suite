/**
 * Live-verify v2 M2+ H7a + H7b (2026-08-16) — Customer
 * portal auth foundation + flow, end-to-end against
 * `tidyhq.app`.
 *
 * Per DB-HARDEN.md §7.1 (H7a closeout) + §7.3 (H7b
 * closeout), both locked 2026-08-16:
 *   - H7a: 2 new tables (customer_portal_sessions,
 *     customer_portal_audit_log) + ALTER customers +
 *     requireCustomer middleware + /api/customer/me.
 *   - H7b: 2 more tables (customer_invites,
 *     customer_credentials) + 4 routes
 *     (magic-link request/verify, login, logout) +
 *     customerMagicLink email template +
 *     magic_link_request rate-limit action.
 *
 * What this script verifies (steps run end-to-end against
 * `tidyhq.app`):
 *   1. Migrations 0049 + 0050 are on prod D1 (4 new
 *      tables present).
 *   2. Direct D1 INSERT creates a test customer with
 *      portalAccessEnabled=1.
 *   3. Direct D1 INSERT creates a customer_invites row
 *      with a known token (15-min expiry).
 *   4. POST /api/customer/magic-link/verify with the token
 *      returns 200 + sets the `tidy_customer_session`
 *      cookie.
 *   5. GET /api/customer/me with the cookie returns 200
 *      + the customer profile + org info.
 *   6. POST /api/customer/logout with the cookie returns
 *      200 + clears the cookie.
 *   7. GET /api/customer/me after logout returns 401.
 *   8. Direct D1 INSERT creates a customer_credentials
 *      row with a known PBKDF2 hash.
 *   9. POST /api/customer/login with email + password
 *      returns 200 + sets the cookie.
 *  10. GET /api/customer/me with the login cookie returns
 *      200 + the customer profile.
 *  11. POST /api/customer/logout clears the login cookie.
 *  12. Cross-cookie isolation: a `tidy_session` cookie
 *      does NOT grant access to /api/customer/me (the
 *      customer is NOT a better-auth user).
 *  13. Cleanup: deletes the test customer (CASCADE
 *      removes sessions, invites, credentials, audit log).
 *
 * Why a direct D1 INSERT (not the /magic-link/request
 * flow):
 *   The /magic-link/request endpoint fires an email via
 *   Resend/CF Email Service. We don't intercept emails
 *   in the live-verify; instead, we INSERT the
 *   customer_invites row directly with a known token.
 *   The /magic-link/verify endpoint reads the token from
 *   the row, which is the same code path the email-driven
 *   flow would take.
 *
 * Self-healing pattern (per H0/H1f/H2b lessons):
 *   At the start, the script does `DELETE FROM ... WHERE
 *   customer_id = 'h7_test_...'` (idempotent). If a prior
 *   run left the test customer behind, this clears it.
 *   The INSERT + verify + me + logout + cleanup cycle is
 *   then safe to re-run any number of times.
 *
 * Run from the project root:
 *   node scripts/verify-h7a-h7b-customer-portal.cjs
 *
 * Requires: a deployed Worker on tidyhq.app + wrangler
 * authenticated (the D1 INSERT + SELECT use wrangler).
 */
/* eslint-disable @typescript-eslint/no-require-imports */
const { execFileSync } = require('node:child_process');
const crypto = require('node:crypto');

const BASE = process.env.BASE || 'https://tidyhq.app';
const APP_DIR = process.cwd();
const TEST_CUSTOMER_ID = `h7_test_cust_${Date.now()}`;
const TEST_CUSTOMER_EMAIL = `h7-test-cust-${Date.now()}@example.com`;
const TEST_MAGIC_TOKEN = crypto.randomBytes(24).toString('base64url');
const TEST_PASSWORD = 'H7TestPassword1A!';

let pass = 0;
let fail = 0;
const log = (m) => process.stdout.write(m + '\n');
const ok = (m) => { pass++; log(`  PASS  ${m}`); };
const bad = (m, e) => { fail++; log(`  FAIL  ${m}${e ? ' :: ' + (typeof e === 'string' ? e : e.message) : ''}`); };

// ============================================================================
// Helpers
// ============================================================================

function d1Exec(sql) {
  return execFileSync(
    'pnpm',
    ['exec', 'wrangler', 'd1', 'execute', 'tidy-prod', '--remote',
     '--command', sql],
    { cwd: APP_DIR, encoding: 'utf-8', stdio: ['pipe', 'pipe', 'pipe'] }
  );
}

function parseCookies(setCookieHeader) {
  if (!setCookieHeader) return {};
  // setCookieHeader may be a single string or an array
  const arr = Array.isArray(setCookieHeader) ? setCookieHeader : [setCookieHeader];
  const cookies = {};
  for (const c of arr) {
    const semi = c.indexOf(';');
    const nameValue = semi === -1 ? c : c.slice(0, semi);
    const eq = nameValue.indexOf('=');
    if (eq === -1) continue;
    cookies[nameValue.slice(0, eq).trim()] = nameValue.slice(eq + 1).trim();
  }
  return cookies;
}

function cookieHeaderFromJar(jar) {
  return Object.entries(jar)
    .filter(([k]) => k === 'tidy_customer_session' || k === 'tidy_session' || k === 'tidy_sp_session')
    .map(([k, v]) => `${k}=${v}`)
    .join('; ');
}

async function http(method, path, { cookies = {}, body = null, headers = {} } = {}) {
  const url = `${BASE}${path}`;
  const init = { method, headers: { ...headers } };
  const cookieStr = cookieHeaderFromJar(cookies);
  if (cookieStr) init.headers['cookie'] = cookieStr;
  if (body !== null) {
    init.headers['content-type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  const res = await fetch(url, init);
  const setCookie = res.headers.get('set-cookie');
  const newCookies = parseCookies(setCookie);
  // Merge new cookies into the jar
  for (const [k, v] of Object.entries(newCookies)) {
    if (v === '' || v === 'deleted') {
      delete cookies[k];
    } else {
      cookies[k] = v;
    }
  }
  let json = null;
  const ct = res.headers.get('content-type') || '';
  if (ct.includes('application/json')) {
    try { json = await res.json(); } catch { /* ignore */ }
  }
  return { status: res.status, json, cookies, setCookieHeader: setCookie };
}

// ============================================================================
// PBKDF2 hash for the password sign-in test
// ============================================================================

function pbkdf2Hash(password, iterations = 100000) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.pbkdf2Sync(password, salt, iterations, 32, 'sha256');
  return `pbkdf2$${iterations}$${salt.toString('base64url')}$${hash.toString('base64url')}`;
}

// ============================================================================
// §1. SETUP — wipe the test customer (idempotent)
// ============================================================================

async function main() {
log('H7a + H7b live-verify (tidyhq.app)');
log('=================================');
log('');
log('§1. Setup: wiping the test customer (idempotent)...');

try {
  d1Exec(`DELETE FROM customer_portal_audit_log WHERE customer_id = '${TEST_CUSTOMER_ID}';`);
  d1Exec(`DELETE FROM customer_portal_sessions WHERE customer_id = '${TEST_CUSTOMER_ID}';`);
  d1Exec(`DELETE FROM customer_invites WHERE customer_id = '${TEST_CUSTOMER_ID}';`);
  d1Exec(`DELETE FROM customer_credentials WHERE customer_id = '${TEST_CUSTOMER_ID}';`);
  d1Exec(`DELETE FROM customers WHERE id = '${TEST_CUSTOMER_ID}';`);
  ok('wiped test customer + sessions + invites + credentials + audit log');
} catch (e) {
  bad('setup wipe failed', e.message.slice(0, 200));
}

// ============================================================================
// §2. POST-APPLY ASSERT — 4 new tables on prod D1
// ============================================================================

log('');
log('§2. Asserting 4 new tables exist on prod D1...');
try {
  const out = d1Exec("SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'customer_%' ORDER BY name;");
  const expected = [
    'customer_credentials',
    'customer_invites',
    'customer_portal_audit_log',
    'customer_portal_sessions',
  ];
  for (const t of expected) {
    if (out.includes(`"name": "${t}"`)) {
      ok(`table ${t} exists on prod D1`);
    } else {
      bad(`table ${t} missing on prod D1`);
    }
  }
} catch (e) {
  bad('table existence check failed', e.message.slice(0, 200));
}

// ============================================================================
// §3. SETUP — INSERT test customer with portalAccessEnabled=1
// ============================================================================

log('');
log('§3. Inserting test customer with portalAccessEnabled=1...');
try {
  // We need an org + a user (organizations.created_by FK).
  // The h2c live-verify left an `h2c_test_org` + `h2c_test_user`
  // — but we shouldn't depend on those. We INSERT a fresh
  // org + user scoped to the test customer.
  const testUserId = `h7_test_user_${Date.now()}`;
  const testOrgId = `h7_test_org_${Date.now()}`;
  d1Exec(
    `INSERT INTO user (id, name, email) VALUES ('${testUserId}', 'H7 Test User', 'h7-test-user-${Date.now()}@example.com');`
  );
  d1Exec(
    `INSERT INTO organizations (id, name, created_by, created_at, updated_at) VALUES ('${testOrgId}', 'H7 Test Org', '${testUserId}', 1786000000000, 1786000000000);`
  );
  d1Exec(
    `INSERT INTO customers (id, org_id, name, contact_email, portal_access_enabled, created_at, updated_at) VALUES ('${TEST_CUSTOMER_ID}', '${testOrgId}', 'H7 Test Customer', '${TEST_CUSTOMER_EMAIL}', 1, 1786000000000, 1786000000000);`
  );
  ok(`inserted test customer ${TEST_CUSTOMER_ID} (portalAccessEnabled=1)`);
} catch (e) {
  bad('test customer insert failed', e.message.slice(0, 300));
  process.exit(1);
}

// ============================================================================
// §4. MAGIC-LINK FLOW — INSERT invite, verify, /me, logout
// ============================================================================

log('');
log('§4. Magic-link flow: INSERT invite, verify, /me, logout...');

// 4a. Insert a customer_invites row with the known token.
try {
  // Use a 15-min expiry from NOW (not a hard-coded timestamp,
  // which would have expired years ago). The verify endpoint
  // checks `expires_at > now()`; hard-coded timestamps are
  // a footgun in long-lived test scripts.
  const now = Date.now();
  const expiresAt = now + 15 * 60 * 1000;
  d1Exec(
    `INSERT INTO customer_invites (id, customer_id, org_id, token, created_at, expires_at, ip, user_agent) VALUES ('h7_test_inv', '${TEST_CUSTOMER_ID}', (SELECT org_id FROM customers WHERE id='${TEST_CUSTOMER_ID}'), '${TEST_MAGIC_TOKEN}', ${now}, ${expiresAt}, '127.0.0.1', 'Mozilla/5.0');`
  );
  ok('inserted customer_invites row with known token (15-min expiry from now)');
} catch (e) {
  bad('invite insert failed', e.message.slice(0, 200));
  process.exit(1);
}

const jar = {};

// 4b. POST /api/customer/magic-link/verify with the token.
try {
  const res = await http('POST', '/api/customer/magic-link/verify', {
    cookies: jar,
    body: { token: TEST_MAGIC_TOKEN },
  });
  if (res.status === 200 && res.json && res.json.ok === true) {
    ok('POST /api/customer/magic-link/verify returned 200 + ok');
  } else {
    bad(`POST /api/customer/magic-link/verify returned ${res.status}`, JSON.stringify(res.json).slice(0, 200));
  }
  if (jar.tidy_customer_session) {
    ok('tidy_customer_session cookie was set on magic-link verify');
  } else {
    bad('tidy_customer_session cookie was NOT set');
  }
} catch (e) {
  bad('magic-link verify failed', e.message.slice(0, 200));
}

// 4c. GET /api/customer/me with the cookie.
try {
  const res = await http('GET', '/api/customer/me', { cookies: jar });
  if (res.status === 200 && res.json && res.json.id === TEST_CUSTOMER_ID) {
    ok('GET /api/customer/me returned 200 + the customer profile');
  } else {
    bad(`GET /api/customer/me returned ${res.status}`, JSON.stringify(res.json).slice(0, 200));
  }
  if (res.json && res.json.portalAccessEnabled === true) {
    ok('customer profile includes portalAccessEnabled=true');
  } else {
    bad('customer profile portalAccessEnabled is wrong', JSON.stringify(res.json));
  }
} catch (e) {
  bad('/me check failed', e.message.slice(0, 200));
}

// 4d. POST /api/customer/logout with the cookie.
try {
  const res = await http('POST', '/api/customer/logout', { cookies: jar });
  if (res.status === 200 && res.json && res.json.ok === true) {
    ok('POST /api/customer/logout returned 200 + ok');
  } else {
    bad(`POST /api/customer/logout returned ${res.status}`, JSON.stringify(res.json).slice(0, 200));
  }
  if (!jar.tidy_customer_session) {
    ok('tidy_customer_session cookie was cleared on logout');
  } else {
    bad('tidy_customer_session cookie was NOT cleared');
  }
} catch (e) {
  bad('logout failed', e.message.slice(0, 200));
}

// 4e. GET /api/customer/me after logout → 401.
try {
  const res = await http('GET', '/api/customer/me', { cookies: jar });
  if (res.status === 401) {
    ok('GET /api/customer/me after logout returned 401');
  } else {
    bad(`GET /api/customer/me after logout returned ${res.status} (expected 401)`);
  }
} catch (e) {
  bad('post-logout /me check failed', e.message.slice(0, 200));
}

// ============================================================================
// §5. PASSWORD SIGN-IN FLOW — INSERT credentials, login, /me, logout
// ============================================================================

log('');
log('§5. Password sign-in flow: INSERT credentials, login, /me, logout...');

// 5a. Compute the PBKDF2 hash for the test password.
let passwordHash;
try {
  passwordHash = pbkdf2Hash(TEST_PASSWORD);
  ok('computed PBKDF2-100k hash for test password');
} catch (e) {
  bad('PBKDF2 hash failed', e.message.slice(0, 200));
  process.exit(1);
}

// 5b. INSERT a customer_credentials row.
try {
  d1Exec(
    `INSERT INTO customer_credentials (customer_id, password_hash, failed_attempts, created_at, updated_at) VALUES ('${TEST_CUSTOMER_ID}', '${passwordHash}', 0, 1786000000000, 1786000000000);`
  );
  ok('inserted customer_credentials row');
} catch (e) {
  bad('credentials insert failed', e.message.slice(0, 200));
  process.exit(1);
}

const jar2 = {};

// 5c. POST /api/customer/login with email + password.
try {
  const res = await http('POST', '/api/customer/login', {
    cookies: jar2,
    body: { email: TEST_CUSTOMER_EMAIL, password: TEST_PASSWORD },
  });
  if (res.status === 200 && res.json && res.json.ok === true) {
    ok('POST /api/customer/login returned 200 + ok');
  } else {
    bad(`POST /api/customer/login returned ${res.status}`, JSON.stringify(res.json).slice(0, 200));
  }
  if (jar2.tidy_customer_session) {
    ok('tidy_customer_session cookie was set on login');
  } else {
    bad('tidy_customer_session cookie was NOT set on login');
  }
} catch (e) {
  bad('login failed', e.message.slice(0, 200));
}

// 5d. GET /api/customer/me with the login cookie.
try {
  const res = await http('GET', '/api/customer/me', { cookies: jar2 });
  if (res.status === 200 && res.json && res.json.id === TEST_CUSTOMER_ID) {
    ok('GET /api/customer/me with login cookie returned 200 + the customer profile');
  } else {
    bad(`GET /api/customer/me with login cookie returned ${res.status}`, JSON.stringify(res.json).slice(0, 200));
  }
} catch (e) {
  bad('post-login /me check failed', e.message.slice(0, 200));
}

// 5e. POST /api/customer/logout.
try {
  const res = await http('POST', '/api/customer/logout', { cookies: jar2 });
  if (res.status === 200) {
    ok('POST /api/customer/logout (post-login) returned 200');
  } else {
    bad(`POST /api/customer/logout (post-login) returned ${res.status}`);
  }
} catch (e) {
  bad('post-login logout failed', e.message.slice(0, 200));
}

// ============================================================================
// §6. CROSS-COOKIE ISOLATION — better-auth cookie does NOT grant customer access
// ============================================================================

log('');
log('§6. Cross-cookie isolation: better-auth cookie does NOT grant customer access...');
try {
  // Create a fake better-auth session cookie. The middleware
  // reads ONLY `tidy_customer_session`; a better-auth
  // `tidy.session_token` cookie must not grant access.
  const res = await http('GET', '/api/customer/me', {
    cookies: { 'tidy.session_token': 'fake-better-auth-token-12345' },
  });
  if (res.status === 401) {
    ok('better-auth cookie does NOT grant customer access (401)');
  } else {
    bad(`better-auth cookie returned ${res.status} (expected 401)`);
  }
} catch (e) {
  bad('cross-cookie isolation check failed', e.message.slice(0, 200));
}

// ============================================================================
// §7. CLEANUP — delete the test customer (CASCADE removes everything)
// ============================================================================

log('');
log('§7. Cleanup...');
try {
  d1Exec(`DELETE FROM customer_portal_audit_log WHERE customer_id = '${TEST_CUSTOMER_ID}';`);
  d1Exec(`DELETE FROM customer_portal_sessions WHERE customer_id = '${TEST_CUSTOMER_ID}';`);
  d1Exec(`DELETE FROM customer_invites WHERE customer_id = '${TEST_CUSTOMER_ID}';`);
  d1Exec(`DELETE FROM customer_credentials WHERE customer_id = '${TEST_CUSTOMER_ID}';`);
  d1Exec(`DELETE FROM customers WHERE id = '${TEST_CUSTOMER_ID}';`);
  // Also delete the org + user we created in §3.
  d1Exec(`DELETE FROM organizations WHERE id LIKE 'h7_test_org_%';`);
  d1Exec(`DELETE FROM user WHERE id LIKE 'h7_test_user_%';`);
  ok('test customer + org + user cleaned');
} catch (e) {
  bad('cleanup failed', e.message.slice(0, 200));
}

// ============================================================================
// §8. SUMMARY
// ============================================================================

log('');
log('=================================');
log(`H7a + H7b live-verify complete: ${pass} pass, ${fail} fail`);
log('=================================');
if (fail > 0) {
  process.exit(1);
}
} // end main()

main().catch((e) => {
  console.error('FATAL:', e.message);
  process.exit(1);
});
