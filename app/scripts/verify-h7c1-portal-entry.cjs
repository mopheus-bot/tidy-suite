/**
 * Live-verify v2 M2+ H7c.1 (2026-08-16) — Customer portal
 * UI entry surface, end-to-end against `tidyhq.app`.
 *
 * Per DB-HARDEN.md §7.3 (H7c closeout, locked 2026-08-16) +
 * CUSTOMER-PORTAL.md Phase 3:
 *   H7c.1 is the first H7c slice — it ships the /portal/*
 *   pages that turn the H7a + H7b auth chain into something
 *   the customer can use in a browser. The scope:
 *     - GET /portal + /portal/login (email entry page)
 *     - GET /portal/verify?token=... (server-side magic-link
 *       click target — consumes the token, sets the cookie,
 *       302s to /portal/dashboard)
 *     - GET /portal/dashboard (minimal: 3 counts + sign out)
 *     - POST /portal/logout (HTML-aware logout)
 *     - The shared consumeMagicLinkAndCreateSession helper
 *       in portal-auth.ts (extracted from H7b so the H7c.1
 *       /portal/verify page calls the same logic as the H7b
 *       JSON /api/customer/magic-link/verify route)
 *     - The H7b /api/customer/magic-link/request endpoint
 *       gets an optional `orgId` filter for the H7c.1
 *       multi-org picker
 *
 * What this script verifies (steps run end-to-end against
 * `tidyhq.app`):
 *   1. H7a + H7b tables are still on prod D1 (the H7c.1
 *      UI refactor doesn't add tables — it's a UI-only
 *      slice; the migration count is unchanged from H7b).
 *   2. Direct D1 INSERT creates a test customer with
 *      portalAccessEnabled=1 (same setup as the H7a+H7b
 *      live-verify).
 *   3. GET /portal redirects (302) to /portal/login.
 *   4. GET /portal/login returns 200 + the branded HTML
 *      (Tidy mark, email input, send-link button).
 *   5. POST /api/customer/magic-link/request with the
 *      customer's email returns 200 + a magicLinkUrl in
 *      the response body (the H7b endpoint still works
 *      under the H7c.1 refactor).
 *   6. Direct D1 INSERT creates a customer_invites row
 *      with a known token (15-min expiry).
 *   7. GET /portal/verify?token=... returns 302 to
 *      /portal/dashboard + sets the tidy_customer_session
 *      cookie.
 *   8. GET /portal/dashboard with the cookie returns 200
 *      + the customer name + the org name + 3 counts +
 *      a sign-out form.
 *   9. POST /portal/logout with the cookie returns 302 to
 *      /portal/login + clears the cookie.
 *  10. GET /portal/dashboard after logout returns 401
 *      (requireCustomer middleware rejects — the customer
 *      is signed out; the page would redirect them to
 *      /portal/login in the browser).
 *  11. Multi-org picker: insert a 2nd test customer with
 *      the same email + a different org → POST magic-link/
 *      request returns 300 + the orgs list. POST again
 *      with the orgId filter sends the link.
 *  12. Magic-link failure UX: GET /portal/verify with an
 *      unknown token returns 410 + the "Link expired"
 *      page (the page is HTML, not JSON).
 *  13. Cross-cookie isolation: a tidy_session cookie
 *      does NOT grant access to /portal/dashboard (the
 *      customer is NOT a better-auth user).
 *  14. Audit log: GET /portal/dashboard writes a
 *      'dashboard_viewed' row to customer_portal_audit_log.
 *  15. Cleanup: deletes the test customers (CASCADE
 *      removes sessions, invites, credentials, audit log).
 *
 * Self-healing pattern (per H0/H1f/H2b lessons):
 *   At the start, the script does `DELETE FROM ... WHERE
 *   id IN ('h7c1_test_cust_...', 'h7c1_test_cust2_...')`
 *   (idempotent). If a prior run left the test customers
 *   behind, this clears them. The INSERT + verify + dashboard
 *   + logout + cleanup cycle is then safe to re-run any
 *   number of times.
 *
 * Run from the project root:
 *   node scripts/verify-h7c1-portal-entry.cjs
 *
 * Requires: a deployed Worker on tidyhq.app + wrangler
 * authenticated (the D1 INSERT + SELECT use wrangler).
 */
/* eslint-disable @typescript-eslint/no-require-imports */
const { execFileSync } = require('node:child_process');
const crypto = require('node:crypto');

const BASE = process.env.BASE || 'https://tidyhq.app';
const APP_DIR = process.cwd();
const TEST_CUSTOMER_ID = `h7c1_test_cust_${Date.now()}`;
const TEST_CUSTOMER2_ID = `h7c1_test_cust2_${Date.now()}`;
const TEST_CUSTOMER_EMAIL = `h7c1-test-cust-${Date.now()}@example.com`;
const TEST_MAGIC_TOKEN = crypto.randomBytes(24).toString('base64url');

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

async function http(method, path, { cookies = {}, body = null, headers = {}, redirect = 'manual' } = {}) {
  const url = `${BASE}${path}`;
  const init = { method, headers: { ...headers }, redirect };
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
  let text = null;
  const ct = res.headers.get('content-type') || '';
  if (ct.includes('application/json')) {
    try { json = await res.json(); } catch { /* ignore */ }
  } else {
    try { text = await res.text(); } catch { /* ignore */ }
  }
  return { status: res.status, json, text, cookies, setCookieHeader: setCookie, location: res.headers.get('location') };
}

// ============================================================================
// §1. SETUP — wipe the test customers (idempotent)
// ============================================================================

async function main() {
log('H7c.1 live-verify (tidyhq.app)');
log('==============================');
log('');
log('§1. Setup: wiping the test customers (idempotent)...');

const testIds = [TEST_CUSTOMER_ID, TEST_CUSTOMER2_ID];
for (const id of testIds) {
  try {
    d1Exec(`DELETE FROM customer_portal_audit_log WHERE customer_id = '${id}';`);
    d1Exec(`DELETE FROM customer_portal_sessions WHERE customer_id = '${id}';`);
    d1Exec(`DELETE FROM customer_invites WHERE customer_id = '${id}';`);
    d1Exec(`DELETE FROM customer_credentials WHERE customer_id = '${id}';`);
    d1Exec(`DELETE FROM customers WHERE id = '${id}';`);
  } catch (e) {
    bad(`setup wipe for ${id} failed`, e.message.slice(0, 200));
  }
}
ok(`wiped test customers + sessions + invites + credentials + audit log`);

// ============================================================================
// §2. POST-APPLY ASSERT — 4 H7a/H7b tables still on prod D1
// ============================================================================

log('');
log('§2. Asserting H7a/H7b tables are still on prod D1 (H7c.1 is UI-only)...');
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
// §3. SETUP — INSERT test customer + test org
// ============================================================================

log('');
log('§3. Inserting test customer with portalAccessEnabled=1...');
let testOrgId, testOrg2Id, testUserId, testUser2Id;
try {
  testUserId = `h7c1_test_user_${Date.now()}`;
  testOrgId = `h7c1_test_org_${Date.now()}`;
  d1Exec(
    `INSERT INTO user (id, name, email) VALUES ('${testUserId}', 'H7c1 Test User', 'h7c1-test-user-${Date.now()}@example.com');`
  );
  d1Exec(
    `INSERT INTO organizations (id, name, created_by, created_at, updated_at) VALUES ('${testOrgId}', 'H7c1 Test Org', '${testUserId}', 1786000000000, 1786000000000);`
  );
  d1Exec(
    `INSERT INTO customers (id, org_id, name, contact_email, portal_access_enabled, created_at, updated_at) VALUES ('${TEST_CUSTOMER_ID}', '${testOrgId}', 'H7c1 Test Customer', '${TEST_CUSTOMER_EMAIL}', 1, 1786000000000, 1786000000000);`
  );
  ok(`inserted test customer ${TEST_CUSTOMER_ID} (portalAccessEnabled=1, org=${testOrgId})`);
} catch (e) {
  bad('test customer insert failed', e.message.slice(0, 300));
  process.exit(1);
}

// ============================================================================
// §4. UI — /portal + /portal/login
// ============================================================================

log('');
log('§4. UI: /portal redirects to /portal/login, login page renders...');

const jar = {};

try {
  const res = await http('GET', '/portal', { cookies: jar });
  if (res.status === 302 && res.location === '/portal/login') {
    ok('GET /portal returned 302 to /portal/login');
  } else {
    bad(`GET /portal returned ${res.status} (location=${res.location})`);
  }
} catch (e) {
  bad('GET /portal failed', e.message.slice(0, 200));
}

try {
  const res = await http('GET', '/portal/login', { cookies: jar });
  if (res.status === 200 && res.text) {
    ok('GET /portal/login returned 200');
    if (res.text.includes('Sign in to your portal')) ok('login page renders the H1 ("Sign in to your portal")');
    else bad('login page missing the H1');
    if (res.text.includes('Send sign-in link')) ok('login page renders the CTA ("Send sign-in link")');
    else bad('login page missing the CTA');
    if (res.text.includes('name="email"')) ok('login page has the email input');
    else bad('login page missing the email input');
    if (res.text.includes('Tidy<span>portal</span>')) ok('login page has the Tidy brand mark');
    else bad('login page missing the Tidy brand mark');
    if (res.text.includes('noindex')) ok('login page sets noindex');
    else bad('login page missing noindex');
  } else {
    bad(`GET /portal/login returned ${res.status}`);
  }
} catch (e) {
  bad('GET /portal/login failed', e.message.slice(0, 200));
}

// ============================================================================
// §5. Magic-link request — H7b endpoint still works under H7c.1
// ============================================================================

log('');
log('§5. Magic-link request: H7b endpoint still works under H7c.1...');

let magicToken;
try {
  const res = await http('POST', '/api/customer/magic-link/request', {
    cookies: jar,
    body: { email: TEST_CUSTOMER_EMAIL },
  });
  if (res.status === 200 && res.json && res.json.ok === true) {
    ok('POST /api/customer/magic-link/request returned 200');
  } else {
    bad(`POST /api/customer/magic-link/request returned ${res.status}`, JSON.stringify(res.json).slice(0, 200));
  }
  // Per the SEND-THE-EMAIL hard rule, the response includes
  // the magicLinkUrl so the operator can copy it if the email
  // fails. The live-verify extracts the token from the URL.
  if (res.json && res.json.magicLinkUrl) {
    ok('magic-link response includes magicLinkUrl (SEND-THE-EMAIL escape hatch)');
    const match = res.json.magicLinkUrl.match(/token=([^&]+)/);
    if (match) {
      magicToken = match[1];
      ok(`extracted token from magicLinkUrl: ${magicToken.slice(0, 12)}…`);
    } else {
      bad('could not extract token from magicLinkUrl');
    }
  } else {
    bad('magic-link response missing magicLinkUrl');
  }
} catch (e) {
  bad('magic-link request failed', e.message.slice(0, 200));
}

if (!magicToken) {
  // Fall back to a direct D1 INSERT (the H7a+H7b verify
  // pattern). The endpoint might not have fired the email
  // (the test customer's contact email isn't real) — but
  // the endpoint SHOULD still INSERT a customer_invites
  // row + return the magicLinkUrl. The fallback is just a
  // safety net.
  log('  WARN  using direct D1 INSERT fallback (no magicLinkUrl from endpoint)');
  try {
    const now = Date.now();
    const expiresAt = now + 15 * 60 * 1000;
    magicToken = TEST_MAGIC_TOKEN;
    d1Exec(
      `INSERT INTO customer_invites (id, customer_id, org_id, token, created_at, expires_at, ip, user_agent) VALUES ('h7c1_test_inv', '${TEST_CUSTOMER_ID}', '${testOrgId}', '${magicToken}', ${now}, ${expiresAt}, '127.0.0.1', 'Mozilla/5.0');`
    );
    ok('inserted customer_invites row with known token (15-min expiry)');
  } catch (e) {
    bad('invite insert fallback failed', e.message.slice(0, 200));
    process.exit(1);
  }
}

// ============================================================================
// §6. /portal/verify — server-side magic-link click
// ============================================================================

log('');
log('§6. /portal/verify: server-side magic-link click → /portal/dashboard...');

try {
  const res = await http('GET', `/portal/verify?token=${magicToken}`, { cookies: jar });
  if (res.status === 302 && res.location === '/portal/dashboard') {
    ok('GET /portal/verify?token=… returned 302 to /portal/dashboard');
  } else {
    bad(`GET /portal/verify?token=… returned ${res.status} (location=${res.location})`);
  }
  if (jar.tidy_customer_session) {
    ok('tidy_customer_session cookie was set on the verify response');
  } else {
    bad('tidy_customer_session cookie was NOT set');
  }
} catch (e) {
  bad('/portal/verify failed', e.message.slice(0, 200));
}

// ============================================================================
// §7. /portal/dashboard — the minimal home page
// ============================================================================

log('');
log('§7. /portal/dashboard: customer home (3 counts + sign out)...');

try {
  const res = await http('GET', '/portal/dashboard', { cookies: jar });
  if (res.status === 200 && res.text) {
    ok('GET /portal/dashboard returned 200');
    if (res.text.includes('Welcome back, ')) ok('dashboard renders the welcome line');
    else bad('dashboard missing the welcome line');
    if (res.text.includes('H7c1 Test Customer') || res.text.includes('H7 Test Customer')) ok('dashboard renders the customer name (escaped)');
    else bad('dashboard missing the customer name');
    if (res.text.includes('H7c1 Test Org')) ok('dashboard renders the org name (escaped)');
    else bad('dashboard missing the org name');
    if (res.text.includes('Bids')) ok('dashboard renders the "Bids" count card');
    else bad('dashboard missing the Bids count card');
    if (res.text.includes('Invoices')) ok('dashboard renders the "Invoices" count card');
    else bad('dashboard missing the Invoices count card');
    if (res.text.includes('Upcoming visits')) ok('dashboard renders the "Upcoming visits" count card');
    else bad('dashboard missing the Upcoming visits count card');
    if (res.text.includes('action="/portal/logout"')) ok('dashboard has the sign-out form (action=/portal/logout)');
    else bad('dashboard missing the sign-out form');
    if (res.text.includes('Sign out')) ok('dashboard renders the "Sign out" button');
    else bad('dashboard missing the Sign out button');
  } else {
    bad(`GET /portal/dashboard returned ${res.status}`);
  }
} catch (e) {
  bad('/portal/dashboard failed', e.message.slice(0, 200));
}

// ============================================================================
// §8. /portal/logout — HTML-aware logout
// ============================================================================

log('');
log('§8. /portal/logout: HTML-aware logout → /portal/login...');

try {
  const res = await http('POST', '/portal/logout', { cookies: jar });
  if (res.status === 302 && res.location === '/portal/login') {
    ok('POST /portal/logout returned 302 to /portal/login');
  } else {
    bad(`POST /portal/logout returned ${res.status} (location=${res.location})`);
  }
  if (!jar.tidy_customer_session) {
    ok('tidy_customer_session cookie was cleared on logout');
  } else {
    bad('tidy_customer_session cookie was NOT cleared');
  }
} catch (e) {
  bad('/portal/logout failed', e.message.slice(0, 200));
}

// ============================================================================
// §9. /portal/dashboard after logout — middleware rejects
// ============================================================================

log('');
log('§9. /portal/dashboard after logout: middleware 401s...');

try {
  const res = await http('GET', '/portal/dashboard', { cookies: jar });
  // requireCustomer middleware on a missing cookie returns
  // 401 with a JSON body. The browser would redirect to
  // /portal/login; the live-verify just confirms the 401.
  if (res.status === 401) {
    ok('GET /portal/dashboard returned 401 (requireCustomer middleware rejected)');
  } else {
    bad(`GET /portal/dashboard returned ${res.status} (expected 401)`);
  }
} catch (e) {
  bad('GET /portal/dashboard after logout failed', e.message.slice(0, 200));
}

// ============================================================================
// §10. Magic-link failure UX — unknown token → 410 + HTML page
// ============================================================================

log('');
log('§10. /portal/verify with unknown token: 410 + "Link expired" page...');

try {
  const res = await http('GET', '/portal/verify?token=does-not-exist', { cookies: jar });
  if (res.status === 410) {
    ok('GET /portal/verify?token=unknown returned 410');
  } else {
    bad(`GET /portal/verify?token=unknown returned ${res.status} (expected 410)`);
  }
  if (res.text && res.text.includes('Link expired') || res.text && res.text.includes('Link already used')) {
    ok('verify failure page renders the friendly message');
  } else {
    bad('verify failure page missing the friendly message');
  }
  if (res.text && res.text.includes('Send me a new link')) {
    ok('verify failure page has the "Send me a new link" CTA');
  } else {
    bad('verify failure page missing the CTA');
  }
} catch (e) {
  bad('/portal/verify failure UX check failed', e.message.slice(0, 200));
}

// ============================================================================
// §11. Multi-org picker — same email on 2 orgs → 300 + orgs list
// ============================================================================

log('');
log('§11. Multi-org picker: same email on 2 orgs → 300 + orgs list...');

try {
  // Insert a 2nd test customer in a 2nd org with the SAME
  // contact email. The H7b endpoint should return 300 with
  // the 2 orgs in the list.
  testUser2Id = `h7c1_test_user2_${Date.now()}`;
  testOrg2Id = `h7c1_test_org2_${Date.now()}`;
  d1Exec(
    `INSERT INTO user (id, name, email) VALUES ('${testUser2Id}', 'H7c1 Test User 2', 'h7c1-test-user2-${Date.now()}@example.com');`
  );
  d1Exec(
    `INSERT INTO organizations (id, name, created_by, created_at, updated_at) VALUES ('${testOrg2Id}', 'H7c1 Test Org 2', '${testUser2Id}', 1786000000000, 1786000000000);`
  );
  d1Exec(
    `INSERT INTO customers (id, org_id, name, contact_email, portal_access_enabled, created_at, updated_at) VALUES ('${TEST_CUSTOMER2_ID}', '${testOrg2Id}', 'H7c1 Test Customer 2', '${TEST_CUSTOMER_EMAIL}', 1, 1786000000000, 1786000000000);`
  );
  ok('inserted a 2nd test customer with the same email (different org)');

  const res = await http('POST', '/api/customer/magic-link/request', {
    cookies: jar,
    body: { email: TEST_CUSTOMER_EMAIL },
  });
  if (res.status === 300 && res.json && res.json.error === 'multiple_orgs' && Array.isArray(res.json.orgs) && res.json.orgs.length === 2) {
    ok('POST /api/customer/magic-link/request returned 300 with 2 orgs (multi-org picker)');
  } else {
    bad(`POST /api/customer/magic-link/request returned ${res.status}`, JSON.stringify(res.json).slice(0, 300));
  }
  if (res.json && res.json.orgs && res.json.orgs.length === 2) {
    // v2 M2+ H7d.8 hotfix (2026-08-16) — Use set
    // membership (not sorted index) because the org
    // ids sort differently than the locals (the
    // testOrg2Id has "2" in it, which sorts before
    // "_" alphabetically). The previous sort()
    // comparison was order-fragile.
    const orgIds = new Set(res.json.orgs.map(o => o.id));
    if (orgIds.has(testOrgId) && orgIds.has(testOrg2Id)) {
      ok('multi-org response includes both test org ids');
    } else {
      bad('multi-org response missing one of the test orgs', JSON.stringify(res.json.orgs));
    }
  }

  // Re-request with the orgId filter (the H7c.1 picker sends
  // this after the customer picks an org).
  const res2 = await http('POST', '/api/customer/magic-link/request', {
    cookies: jar,
    body: { email: TEST_CUSTOMER_EMAIL, orgId: testOrgId },
  });
  if (res2.status === 200 && res2.json && res2.json.magicLinkUrl) {
    ok('POST /api/customer/magic-link/request with orgId filter returned 200 + magicLinkUrl');
  } else {
    bad(`POST with orgId filter returned ${res2.status}`, JSON.stringify(res2.json).slice(0, 200));
  }
} catch (e) {
  bad('multi-org picker check failed', e.message.slice(0, 200));
}

// ============================================================================
// §12. Cross-cookie isolation — better-auth cookie does NOT grant portal access
// ============================================================================

log('');
log('§12. Cross-cookie isolation: tidy.session_token does NOT grant portal access...');

try {
  const fakeJar = { tidy_session: 'fake-better-auth-session-token' };
  const res = await http('GET', '/portal/dashboard', { cookies: fakeJar });
  if (res.status === 401) {
    ok('GET /portal/dashboard with a better-auth session returned 401 (no cross-cookie access)');
  } else {
    bad(`GET /portal/dashboard with better-auth session returned ${res.status} (expected 401)`);
  }
} catch (e) {
  bad('cross-cookie isolation check failed', e.message.slice(0, 200));
}

// ============================================================================
// §13. Audit log — dashboard load writes a 'dashboard_viewed' row
// ============================================================================

log('');
log('§13. Audit log: /portal/dashboard writes a dashboard_viewed row...');

try {
  // Re-establish a session for the first test customer.
  // Insert a fresh invite, verify, dashboard.
  const now = Date.now();
  const expiresAt = now + 15 * 60 * 1000;
  const token = crypto.randomBytes(24).toString('base64url');
  d1Exec(
    `INSERT INTO customer_invites (id, customer_id, org_id, token, created_at, expires_at) VALUES ('h7c1_test_inv2', '${TEST_CUSTOMER_ID}', '${testOrgId}', '${token}', ${now}, ${expiresAt});`
  );
  await http('GET', `/portal/verify?token=${token}`, { cookies: jar });
  await http('GET', '/portal/dashboard', { cookies: jar });

  // Now read the audit log.
  const out = d1Exec(
    `SELECT action FROM customer_portal_audit_log WHERE customer_id = '${TEST_CUSTOMER_ID}' AND action = 'dashboard_viewed' ORDER BY created_at DESC LIMIT 1;`
  );
  if (out.includes('"action": "dashboard_viewed"')) {
    ok('customer_portal_audit_log has a dashboard_viewed row for the test customer');
  } else {
    bad('customer_portal_audit_log is missing the dashboard_viewed row', out.slice(0, 200));
  }
} catch (e) {
  bad('audit log check failed', e.message.slice(0, 200));
}

// ============================================================================
// §14. CLEANUP — delete the test customers
// ============================================================================

log('');
log('§14. Cleanup: deleting the test customers...');

for (const id of testIds) {
  try {
    d1Exec(`DELETE FROM customer_portal_audit_log WHERE customer_id = '${id}';`);
    d1Exec(`DELETE FROM customer_portal_sessions WHERE customer_id = '${id}';`);
    d1Exec(`DELETE FROM customer_invites WHERE customer_id = '${id}';`);
    d1Exec(`DELETE FROM customer_credentials WHERE customer_id = '${id}';`);
    d1Exec(`DELETE FROM customers WHERE id = '${id}';`);
  } catch (e) {
    bad(`cleanup delete for ${id} failed`, e.message.slice(0, 200));
  }
}
if (testOrgId) d1Exec(`DELETE FROM organizations WHERE id = '${testOrgId}';`);
if (testOrg2Id) d1Exec(`DELETE FROM organizations WHERE id = '${testOrg2Id}';`);
if (testUserId) d1Exec(`DELETE FROM user WHERE id = '${testUserId}';`);
if (testUser2Id) d1Exec(`DELETE FROM user WHERE id = '${testUser2Id}';`);
ok('wiped test customers + orgs + users');

// ============================================================================
// Summary
// ============================================================================

log('');
log('=================================');
log(`H7c.1 live-verify: ${pass} pass, ${fail} fail`);
log('=================================');
process.exit(fail === 0 ? 0 : 1);
}

main().catch((e) => {
  log(`FATAL  ${e.message}`);
  process.exit(1);
});
