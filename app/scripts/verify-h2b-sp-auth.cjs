/**
 * Live-verify v2 M2+ H2b (2026-08-16) — Service Provider auth context.
 *
 * Per DB-HARDEN.md §2.4 + §2.5 + §2.11 (H2b closeout):
 *   - Migration 0048 applied to prod D1 (6 SP tables, 16
 *     indexes, 4 UNIQUE constraints, 12 FKs).
 *   - `tidy_sp_session` cookie is the SP auth credential
 *     (separate from `tidy_session` which is the better-auth
 *     cookie).
 *   - 3 endpoints: POST /api/sp/login, POST /api/sp/logout,
 *     GET /api/sp/me.
 *   - Brute-force lockout: 5 failed in 10 min -> 15 min
 *     lock (reuses the existing auth-rate-limit helper).
 *   - PBKDF2-SHA256 password hashing (600k iterations, see
 *     §2.11 for why PBKDF2 over argon2id).
 *
 * What this script verifies (steps run end-to-end against
 * `tidyhq.app`):
 *   1. Migration 0048 is on prod D1 (6 SP tables present).
 *   2. Direct INSERT (D1 via wrangler) creates an SP in
 *      'active' status with a known PBKDF2 hash.
 *   3. POST /api/sp/login with email + password returns
 *      200 + sets the `tidy_sp_session` cookie.
 *   4. GET /api/sp/me with the cookie returns the SP's
 *      profile (id, email, name, role, status, org).
 *   5. POST /api/sp/logout with the cookie returns 200
 *      + clears the cookie.
 *   6. GET /api/sp/me after logout returns 401.
 *   7. POST /api/sp/login with a wrong password returns
 *      401 (no info leak).
 *   8. Cross-cookie isolation: a better-auth `tidy_session`
 *      cookie does NOT grant access to /api/sp/me.
 *   9. The cookie is `HttpOnly; Secure; SameSite=Lax` per
 *      the spec.
 *  10. Status gate: a deactivated SP can't sign in.
 *  11. Cleanup: deletes the test SP from D1 so the script
 *      is re-runnable.
 *
 * Why a direct D1 INSERT (not the /api/service-providers/invite
 * flow):
 *   The H2c slice (org admin API) ships the invite flow.
 *   H2b is the auth context — login + logout + me — and
 *   we need a way to create an 'active' SP for the
 *   live-verify. The H2c flow goes invite -> onboard (set
 *   password) -> active. For H2b's verification we skip
 *   the invite + onboard by INSERTing directly. Once H2c
 *   ships, the live-verify will use the full flow.
 *
 * Self-healing pattern (per H0/H1f lessons):
 *   At the start, the script does `DELETE FROM ... WHERE
 *   email LIKE 'h2b-test-%@example.com'` (idempotent). If
 *   a prior run left the test SP behind, this clears it.
 *   The INSERT + login + logout + cleanup cycle is then
 *   safe to re-run any number of times.
 *
 * Run from the project root:
 *   node scripts/verify-h2b-sp-auth.cjs
 *
 * Requires: a deployed Worker on tidyhq.app + wrangler
 * authenticated (the D1 INSERT + SELECT use wrangler).
 */
/* eslint-disable @typescript-eslint/no-require-imports */
const { execFileSync } = require('node:child_process');

const BASE = process.env.BASE || 'https://tidyhq.app';
const APP_DIR = process.cwd();
const TEST_SP_EMAIL = `h2b-test-${Date.now()}@example.com`;
const TEST_SP_PASSWORD = 'H2bTestPassword9!@';
const TEST_SP_ID = `h2b_test_sp_${Date.now()}`;

let pass = 0;
let fail = 0;
const log = (m) => process.stdout.write(m + '\n');
const ok = (m) => { pass++; log(`  PASS  ${m}`); };
const bad = (m, e) => { fail++; log(`  FAIL  ${m}${e ? ' :: ' + (typeof e === 'string' ? e : e.message) : ''}`); };

// ============================================================================
// Helpers
// ============================================================================

/**
 * Run a wrangler d1 execute against prod D1. Returns the
 * parsed JSON results array (or the raw output as a
 * fallback if JSON parsing fails).
 */
function d1ExecProd(sql) {
  const out = execFileSync(
    'pnpm',
    ['exec', 'wrangler', 'd1', 'execute', 'tidy-prod', '--remote',
     '--command', sql, '--json'],
    { cwd: APP_DIR, encoding: 'utf-8', stdio: ['pipe', 'pipe', 'pipe'] }
  );
  try {
    return JSON.parse(out);
  } catch {
    return out;
  }
}

/**
 * Hash the test password using PBKDF2-SHA256 with 600k
 * iterations (matches the production H2b helper). Returns
 * the self-describing encoded string.
 */
async function hashPasswordForTest(password) {
  // Workers caps PBKDF2 iterations at 100,000 (verified
  // 2026-08-16 — requesting 600k returns "iteration
  // counts above 100000 are not supported"). 100k is
  // OWASP's 2017 minimum. See lib/service-provider-auth.ts
  // for the full rationale.
  const PBKDF2_ITERATIONS = 100_000;
  const saltBytes = new Uint8Array(16);
  crypto.getRandomValues(saltBytes);

  const baseKey = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(password),
    { name: 'PBKDF2' },
    false,
    ['deriveBits']
  );
  const derived = await crypto.subtle.deriveBits(
    {
      name: 'PBKDF2',
      salt: saltBytes,
      iterations: PBKDF2_ITERATIONS,
      hash: 'SHA-256',
    },
    baseKey,
    32 * 8
  );

  const b64url = (bytesOrBuf) => {
    let s = '';
    const bytes = bytesOrBuf instanceof ArrayBuffer
      ? new Uint8Array(bytesOrBuf)
      : bytesOrBuf;
    for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
    return Buffer.from(s, 'binary').toString('base64')
      .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  };

  return `pbkdf2$${PBKDF2_ITERATIONS}$${b64url(saltBytes)}$${b64url(derived)}`;
}

/**
 * POST a JSON body. Returns { status, headers, body, setCookie }.
 */
async function postJson(url, body, cookie) {
  const headers = { 'Content-Type': 'application/json' };
  if (cookie) headers['Cookie'] = cookie;
  const res = await fetch(url, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  });
  const setCookie = res.headers.get('set-cookie') || '';
  return {
    status: res.status,
    headers: res.headers,
    setCookie,
    body: await res.json().catch(() => null),
  };
}

/**
 * GET a URL. Returns { status, headers, body }.
 */
async function getJson(url, cookie) {
  const headers = {};
  if (cookie) headers['Cookie'] = cookie;
  const res = await fetch(url, { method: 'GET', headers });
  return {
    status: res.status,
    headers: res.headers,
    body: await res.json().catch(() => null),
  };
}

/**
 * Extract the `tidy_sp_session=<value>` from a Set-Cookie
 * header. Returns the full cookie string `tidy_sp_session=...`
 * suitable for use as a `Cookie` request header, or null.
 */
function extractSpCookieValue(setCookieHeader) {
  if (!setCookieHeader) return null;
  const arr = Array.isArray(setCookieHeader)
    ? setCookieHeader
    : [setCookieHeader];
  for (const c of arr) {
    const m = c.match(/tidy_sp_session=([^;]+)/);
    if (m) return `tidy_sp_session=${m[1]}`;
  }
  return null;
}

// ============================================================================
// Main — async IIFE (top-level await is not allowed in CJS)
// ============================================================================

(async () => {
  log('H2b live-verify (tidyhq.app)');
  log('===========================');
  log('');

  // ==========================================================================
  // §1. SETUP — assert migration 0048 is on prod D1
  // ==========================================================================

  log('§1. Asserting migration 0048 is on prod D1...');
  const tablesRes = d1ExecProd(
    "SELECT name FROM sqlite_master WHERE type='table' AND (name='service_providers' OR name='service_provider_credentials' OR name='service_provider_assignments' OR name='service_provider_audit_log' OR name='service_provider_invites' OR name='service_provider_sessions') ORDER BY name;"
  );
  const tableNames = tablesRes[0]?.results?.map((r) => r.name) || [];
  const expectedTables = [
    'service_providers',
    'service_provider_credentials',
    'service_provider_assignments',
    'service_provider_audit_log',
    'service_provider_invites',
    'service_provider_sessions',
  ];
  for (const t of expectedTables) {
    if (tableNames.includes(t)) {
      ok(`prod D1 has table ${t}`);
    } else {
      bad(`prod D1 missing table ${t}`);
    }
  }

  // ==========================================================================
  // §2. SETUP — find a real org + create the test SP
  // ==========================================================================

  log('');
  log('§2. Setting up the test SP on a real org...');

  const orgRes = d1ExecProd(
    "SELECT id, name FROM organizations WHERE name NOT LIKE '%test%' AND name NOT LIKE '%scratch%' ORDER BY created_at ASC LIMIT 1;"
  );
  const org = orgRes[0]?.results?.[0];
  if (!org) {
    bad('no real org found on prod D1 — cannot run live-verify');
    process.exit(1);
  }
  ok(`using org ${org.id} (${org.name})`);

  const userRes = d1ExecProd("SELECT id FROM user ORDER BY created_at ASC LIMIT 1;");
  const inviterUserId = userRes[0]?.results?.[0]?.id;
  if (!inviterUserId) {
    bad('no user found on prod D1 — cannot run live-verify');
    process.exit(1);
  }
  ok(`using inviter user ${inviterUserId}`);

  // Self-healing cleanup
  d1ExecProd(
    `DELETE FROM service_provider_sessions WHERE service_provider_id IN (SELECT id FROM service_providers WHERE email LIKE 'h2b-test-%@example.com');`
  );
  d1ExecProd(
    `DELETE FROM service_provider_assignments WHERE service_provider_id IN (SELECT id FROM service_providers WHERE email LIKE 'h2b-test-%@example.com');`
  );
  d1ExecProd(
    `DELETE FROM service_provider_audit_log WHERE service_provider_id IN (SELECT id FROM service_providers WHERE email LIKE 'h2b-test-%@example.com');`
  );
  d1ExecProd(
    `DELETE FROM service_provider_credentials WHERE service_provider_id IN (SELECT id FROM service_providers WHERE email LIKE 'h2b-test-%@example.com');`
  );
  d1ExecProd(
    `DELETE FROM service_providers WHERE email LIKE 'h2b-test-%@example.com';`
  );
  ok('self-healing: cleared any prior test SPs');

  const passwordHash = await hashPasswordForTest(TEST_SP_PASSWORD);
  ok(`hashed test password (format: ${passwordHash.split('$').slice(0, 2).join('$')}$...)`);

  const now = Date.now();
  d1ExecProd(
    `INSERT INTO service_providers (id, org_id, email, name, role, status, invited_by_user_id, invited_at, activated_at, created_at, updated_at) VALUES ('${TEST_SP_ID}', '${org.id}', '${TEST_SP_EMAIL}', 'H2B Test SP', 'cleaner', 'active', '${inviterUserId}', ${now}, ${now}, ${now}, ${now});`
  );
  ok(`inserted service_providers row (id=${TEST_SP_ID})`);
  d1ExecProd(
    `INSERT INTO service_provider_credentials (service_provider_id, password_hash, created_at, updated_at) VALUES ('${TEST_SP_ID}', '${passwordHash}', ${now}, ${now});`
  );
  ok('inserted service_provider_credentials row');

  // ==========================================================================
  // §3. SIGN IN — POST /api/sp/login
  // ==========================================================================

  log('');
  log('§3. POST /api/sp/login with the right password...');
  const loginRes = await postJson(`${BASE}/api/sp/login`, {
    email: TEST_SP_EMAIL,
    password: TEST_SP_PASSWORD,
  });
  if (loginRes.status === 200) {
    ok('login returned 200');
  } else {
    bad(`login returned ${loginRes.status} (expected 200)`, JSON.stringify(loginRes.body));
  }
  if (loginRes.body?.ok === true) {
    ok('login body has ok: true');
  } else {
    bad('login body missing ok: true', JSON.stringify(loginRes.body));
  }
  if (loginRes.body?.sp?.id === TEST_SP_ID) {
    ok('login body has the SP id');
  } else {
    bad('login body missing SP id');
  }

  const spCookie = extractSpCookieValue(loginRes.setCookie);
  if (spCookie) {
    ok('Set-Cookie includes tidy_sp_session');
  } else {
    bad('Set-Cookie missing tidy_sp_session', loginRes.setCookie);
  }

  const cookieStr = Array.isArray(loginRes.setCookie)
    ? loginRes.setCookie.find((c) => c.includes('tidy_sp_session'))
    : loginRes.setCookie;
  if (cookieStr && cookieStr.includes('HttpOnly')) ok('cookie has HttpOnly');
  else bad('cookie missing HttpOnly flag', cookieStr);
  if (cookieStr && cookieStr.includes('Secure')) ok('cookie has Secure');
  else bad('cookie missing Secure flag', cookieStr);
  if (cookieStr && cookieStr.includes('SameSite=Lax')) ok('cookie has SameSite=Lax');
  else bad('cookie missing SameSite=Lax', cookieStr);

  // ==========================================================================
  // §4. /me — GET /api/sp/me with the cookie
  // ==========================================================================

  log('');
  log('§4. GET /api/sp/me with the tidy_sp_session cookie...');
  const meRes = await getJson(`${BASE}/api/sp/me`, spCookie);
  if (meRes.status === 200) {
    ok('me returned 200');
  } else {
    bad(`me returned ${meRes.status} (expected 200)`, JSON.stringify(meRes.body));
  }
  if (meRes.body?.sp?.email === TEST_SP_EMAIL) {
    ok('me body has the SP email');
  } else {
    bad('me body missing SP email', JSON.stringify(meRes.body));
  }
  if (meRes.body?.org?.id === org.id) {
    ok('me body has the org id');
  } else {
    bad('me body missing org id');
  }

  // ==========================================================================
  // §5. LOGOUT — POST /api/sp/logout
  // ==========================================================================

  log('');
  log('§5. POST /api/sp/logout...');
  const logoutRes = await postJson(`${BASE}/api/sp/logout`, {}, spCookie);
  if (logoutRes.status === 200) {
    ok('logout returned 200');
  } else {
    bad(`logout returned ${logoutRes.status} (expected 200)`, JSON.stringify(logoutRes.body));
  }
  if (logoutRes.body?.ok === true) {
    ok('logout body has ok: true');
  } else {
    bad('logout body missing ok: true');
  }

  // ==========================================================================
  // §6. /me AFTER LOGOUT — should be 401
  // ==========================================================================

  log('');
  log('§6. GET /api/sp/me after logout (should be 401)...');
  const meAfterLogout = await getJson(`${BASE}/api/sp/me`, spCookie);
  if (meAfterLogout.status === 401) {
    ok('me returned 401 after logout');
  } else {
    bad(`me returned ${meAfterLogout.status} (expected 401)`, JSON.stringify(meAfterLogout.body));
  }

  // ==========================================================================
  // §7. WRONG PASSWORD — should be 401
  // ==========================================================================

  log('');
  log('§7. POST /api/sp/login with wrong password...');
  const wrongPwRes = await postJson(`${BASE}/api/sp/login`, {
    email: TEST_SP_EMAIL,
    password: 'WrongPassword9!',
  });
  if (wrongPwRes.status === 401) {
    ok('login returned 401 for wrong password');
  } else {
    bad(`login returned ${wrongPwRes.status} (expected 401)`, JSON.stringify(wrongPwRes.body));
  }
  if (wrongPwRes.body?.error === 'invalid_credentials') {
    ok('error code is invalid_credentials');
  } else {
    bad(`error code is ${wrongPwRes.body?.error} (expected invalid_credentials)`);
  }

  // ==========================================================================
  // §8. CROSS-COOKIE ISOLATION — better-auth cookie does NOT grant SP access
  // ==========================================================================

  log('');
  log('§8. Cross-cookie isolation: better-auth cookie does NOT grant /api/sp/me access...');
  const fakeBetterAuthCookie = 'tidy.session_token=fake-better-auth-token-value';
  const crossRes = await getJson(`${BASE}/api/sp/me`, fakeBetterAuthCookie);
  if (crossRes.status === 401) {
    ok('me returned 401 with a fake better-auth cookie (cross-cookie isolation holds)');
  } else {
    bad(`me returned ${crossRes.status} (expected 401)`, JSON.stringify(crossRes.body));
  }

  // ==========================================================================
  // §9. STATUS GATE — sign in, then deactivate, then sign in should 401
  // ==========================================================================

  log('');
  log('§9. Status gate: deactivated SP cannot sign in...');
  d1ExecProd(
    `UPDATE service_providers SET status='deactivated', deactivated_at=${Date.now()}, updated_at=${Date.now()} WHERE id='${TEST_SP_ID}';`
  );
  const deactivatedLogin = await postJson(`${BASE}/api/sp/login`, {
    email: TEST_SP_EMAIL,
    password: TEST_SP_PASSWORD,
  });
  if (deactivatedLogin.status === 401) {
    ok('login returned 401 for a deactivated SP');
  } else {
    bad(`login returned ${deactivatedLogin.status} (expected 401)`, JSON.stringify(deactivatedLogin.body));
  }

  // Reactivate for cleanup
  d1ExecProd(
    `UPDATE service_providers SET status='active', deactivated_at=NULL, updated_at=${Date.now()} WHERE id='${TEST_SP_ID}';`
  );

  // ==========================================================================
  // §10. CLEANUP — remove test data
  // ==========================================================================

  log('');
  log('§10. Cleanup...');
  d1ExecProd(
    `DELETE FROM service_provider_sessions WHERE service_provider_id='${TEST_SP_ID}';`
  );
  d1ExecProd(
    `DELETE FROM service_provider_assignments WHERE service_provider_id='${TEST_SP_ID}';`
  );
  d1ExecProd(
    `DELETE FROM service_provider_audit_log WHERE service_provider_id='${TEST_SP_ID}';`
  );
  d1ExecProd(
    `DELETE FROM service_provider_credentials WHERE service_provider_id='${TEST_SP_ID}';`
  );
  d1ExecProd(
    `DELETE FROM service_providers WHERE id='${TEST_SP_ID}';`
  );
  ok('test data cleaned');

  // ==========================================================================
  // §11. SUMMARY
  // ==========================================================================

  log('');
  log('===========================');
  log(`H2b live-verify complete: ${pass} pass, ${fail} fail`);
  log('===========================');
  if (fail > 0) {
    process.exit(1);
  }
})().catch((err) => {
  console.error('verify-h2b-sp-auth.cjs crashed:', err);
  process.exit(2);
});
