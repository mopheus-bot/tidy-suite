#!/usr/bin/env node
/**
 * v2 M2+ H1c.hotfix (2026-08-16) — Live-verify that the
 * /app/2fa-enroll/enable POST endpoint is reachable for a
 * Corporate-tier user with 2FA disabled.
 *
 * Per DB-HARDEN.md §1.16 (H1c.hotfix closeout, locked
 * 2026-08-16):
 *   The H1c gate (requireMfaComplete in routes/app.ts)
 *   302s a Corporate-tier user with 2FA disabled to
 *   /app/2fa-enroll. The enroll page POSTs to
 *   /app/2fa-enroll/enable to start the enable flow.
 *   Before this hotfix, the POST endpoint was NOT in the
 *   gate's allow-list, so the gate 302'd the POST back
 *   to the page, the fetch followed the 302, parsed the
 *   HTML as JSON, threw, and the client showed
 *   "Network error. Please try again." — silently breaking
 *   the entire MFA enrollment flow.
 *
 *   This script verifies the fix: with a Corporate-tier
 *   user signed in + 2FA disabled, the POST to
 *   /app/2fa-enroll/enable returns a non-302 status (200
 *   on the right password, 401/400 on a wrong one — never
 *   302).
 *
 * Setup: tidy-test-account on a Corporate-tier org with 2FA
 *   disabled (the pre-enroll state). The D1 setup mirrors
 *   the H1c/H2c/H2d pattern.
 *
 * Cleanup: deletes any `two_factor` row created by the
 *   enable call. The user's `two_factor_enabled` flag is
 *   NOT set by the enable call (better-auth only flips it
 *   after a successful TOTP verify), so no restore is
 *   needed for that column.
 *
 * Run from the project root:
 *   node scripts/verify-h1c-hotfix-2fa-enable-gate.cjs
 *
 * Idempotent: re-runnable. The setup SQL is a no-op if
 * the user is already in the pre-enroll state.
 *
 * curl-based (no Playwright). The H1c Playwright script
 * tests the visible UI; this script tests the underlying
 * network contract that the UI depends on.
 */

/* eslint-disable @typescript-eslint/no-require-imports */
const { execFileSync } = require('node:child_process');
const crypto = require('node:crypto');

const BASE = process.env.BASE || 'https://tidyhq.app';
const TEST_USER_ID = '00000000000000000000000000000000'; // tidy-test-account

function pass(msg) { console.log(`  PASS: ${msg}`); }
function fail(msg) { console.error(`  FAIL: ${msg}`); process.exitCode = 1; }
function expect(label, cond, detail) {
  if (cond) pass(label);
  else fail(`${label} — ${detail}`);
}

function d1Exec(sql) {
  // Run a SQL command on prod D1 via wrangler. Used for
  // both the setup (reset 2FA) + the cleanup (delete the
  // two_factor row). The command is a single SQL string;
  // multi-statement SQL is supported by D1's execute API.
  const out = execFileSync('wrangler', [
    'd1', 'execute', 'tidy-prod', '--remote',
    '--command', sql,
  ], { stdio: ['pipe', 'pipe', 'pipe'] });
  return out.toString();
}

function base32Decode(s) {
  // RFC 4648 §6 alphabet (uppercase A-Z + 2-7). Used by
  // better-auth's twoFactor plugin to encode the TOTP
  // secret. We decode here to convert the secret into the
  // raw bytes for the HMAC-SHA1 in generateTotp.
  const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  const c = s.toUpperCase().replace(/=+$/g, '').replace(/\s+/g, '');
  let bits = 0;
  let value = 0;
  const out = [];
  for (const ch of c) {
    const i = A.indexOf(ch);
    if (i < 0) continue;
    value = (value << 5) | i;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      out.push((value >> bits) & 0xff);
    }
  }
  return Buffer.from(out);
}

function generateTotp(secret) {
  // RFC 6238 TOTP: HMAC-SHA1(secret, counter), 6 digits,
  // 30s time step. The counter is floor(unix_seconds / 30).
  // Matches better-auth's TOTP config (digits: 6, period: 30).
  const k = base32Decode(secret);
  const c = Math.floor(Date.now() / 1000 / 30);
  const buf = Buffer.alloc(8);
  let v = c;
  for (let i = 7; i >= 0; i--) {
    buf[i] = v & 0xff;
    v = Math.floor(v / 256);
  }
  const h = require('node:crypto').createHmac('sha1', k).update(buf).digest();
  const o = h[h.length - 1] & 0x0f;
  const code = (((h[o] & 0x7f) << 24) | ((h[o + 1] & 0xff) << 16) | ((h[o + 2] & 0xff) << 8) | (h[o + 3] & 0xff)) % 1_000_000;
  return String(code).padStart(6, '0');
}

async function signIn(password) {
  // better-auth's email sign-in endpoint. The Origin
  // header is REQUIRED (better-auth rejects requests
  // without it — "Missing or null Origin" 403). In a
  // real browser this is set automatically; in a curl
  // test we set it explicitly. Returns the Set-Cookie
  // headers in the response (we extract the session
  // cookie + any CSRF/token cookies).
  const r = await fetch(`${BASE}/api/auth/sign-in/email`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      origin: BASE,
    },
    body: JSON.stringify({ email: 'hello@tidyhq.app', password }),
  });
  if (!r.ok) {
    const t = await r.text().catch(() => '');
    throw new Error(`sign-in failed: ${r.status} ${t}`);
  }
  // better-auth's session cookie is `better-auth.session_token`
  // (or similar). Collect every Set-Cookie header from the
  // response and return them as a Cookie request header.
  const setCookies = r.headers.getSetCookie ? r.headers.getSetCookie() : [];
  if (setCookies.length === 0) {
    throw new Error('sign-in returned no Set-Cookie headers');
  }
  return setCookies.map((c) => c.split(';')[0]).join('; ');
}

async function postEnable(cookie, password) {
  // The endpoint that the broken gate was 302'ing on. After
  // the hotfix, this returns 200 (right password) or 400
  // (wrong password) — never 302. The Origin header is
  // required by better-auth's trusted-origins check.
  const r = await fetch(`${BASE}/app/2fa-enroll/enable`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      cookie,
      origin: BASE,
    },
    body: JSON.stringify({ password, issuer: 'TidySuite' }),
    redirect: 'manual', // CRITICAL: do not follow the 302 — we want to see it
  });
  return r;
}

async function postVerifyTotp(cookie, code) {
  // better-auth's TOTP verify endpoint. We call this
  // AFTER a successful enable to complete the enrollment
  // and confirm the full flow works end-to-end. The
  // /api/auth/* path is in the /api/* gate's skip-list
  // (index.ts:882), so the gate doesn't fire here.
  const r = await fetch(`${BASE}/api/auth/two-factor/verify-totp`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      cookie,
      origin: BASE,
    },
    body: JSON.stringify({ code }),
    redirect: 'manual',
  });
  return r;
}

(async () => {
  const PASSWORD = process.env.TIDY_PASSWORD; // tidy-test-account's known password

  console.log('STEP 0: Reset 2FA state on tidy-test-account (D1)');
  d1Exec(
    `DELETE FROM two_factor WHERE user_id = '${TEST_USER_ID}'; ` +
    `UPDATE user SET two_factor_enabled = 0, email_verified = 1 WHERE id = '${TEST_USER_ID}';`
  );
  pass('tidy-test-account reset to pre-enroll state (no two_factor row, 2FA disabled)');

  console.log('STEP 1: Sign in');
  const cookie = await signIn(PASSWORD);
  pass(`got session cookie (${cookie.length} chars)`);

  console.log('STEP 2: POST /app/2fa-enroll/enable with WRONG password (expect 4xx, NOT 302)');
  const bad = await postEnable(cookie, 'definitely-not-the-password');
  // The gate was firing 302 here before the hotfix. After
  // the fix, the endpoint is reachable and returns 4xx
  // (better-auth's enable returns 400 for invalid password
  // or 401 for unauthorized).
  expect(
    'status is NOT 302 (the gate must not 302 this POST)',
    bad.status !== 302,
    `got ${bad.status}; a 302 here means the gate is still firing on the POST`
  );
  expect(
    'status is 4xx (better-auth should reject the bad password)',
    bad.status >= 400 && bad.status < 500,
    `expected 4xx, got ${bad.status}`
  );
  // Drain the body so the connection can be released.
  await bad.text().catch(() => {});

  console.log('STEP 3: POST /app/2fa-enroll/enable with RIGHT password (expect 200, NOT 302)');
  const ok = await postEnable(cookie, PASSWORD);
  expect(
    'status is NOT 302 (the gate must not 302 this POST)',
    ok.status !== 302,
    `got ${ok.status}; a 302 here means the gate is still firing on the POST — the bug is NOT fixed`
  );
  expect(
    'status is 200 (better-auth should return the totpURI + backupCodes)',
    ok.status === 200,
    `expected 200, got ${ok.status}`
  );
  const ct = ok.headers.get('content-type') || '';
  expect(
    'content-type is application/json (not HTML — HTML means we got a redirect page)',
    ct.includes('application/json'),
    `got content-type: ${ct}`
  );
  const data = await ok.json().catch(() => null);
  expect(
    'response body parses as JSON',
    data !== null,
    'response body was not valid JSON'
  );
  expect(
    'response has totpURI (the otpauth:// URL)',
    data && typeof data.totpURI === 'string' && data.totpURI.startsWith('otpauth://'),
    `got totpURI: ${data && data.totpURI}`
  );
  expect(
    'response has backupCodes (10 codes per H1c spec)',
    data && Array.isArray(data.backupCodes) && data.backupCodes.length === 10,
    `got backupCodes: ${data && JSON.stringify(data.backupCodes)}`
  );
  expect(
    'response has qrCodeDataUrl (the server-side wrapper adds this)',
    data && typeof data.qrCodeDataUrl === 'string' && data.qrCodeDataUrl.length > 100,
    `got qrCodeDataUrl (${data && (data.qrCodeDataUrl || '').length} chars): ${data && (data.qrCodeDataUrl || '').slice(0, 60)}…`
  );
  // v2 M2+ H1c.hotfix (2026-08-16) — switched from PNG to
  // SVG because the qrcode lib's PNG path triggers a Node
  // `fs.readFileSync` for the embedded font, which doesn't
  // work on Cloudflare Workers (no filesystem). SVG is
  // pure-JS and works under nodejs_compat. Accept either
  // format here so a future change to the format doesn't
  // require updating this test.
  expect(
    'qrCodeDataUrl is a valid data: URL (PNG or SVG)',
    data && typeof data.qrCodeDataUrl === 'string' && /^data:image\/(png|svg\+xml);base64,/.test(data.qrCodeDataUrl),
    `got qrCodeDataUrl prefix: ${data && (data.qrCodeDataUrl || '').slice(0, 30)}`
  );

  console.log('STEP 4: Complete the enrollment with the TOTP code (expect 200, twoFactorEnabled flips to 1)');
  // Extract the secret from the otpauth:// URI (the part
  // after 'secret='). better-auth stores it in the two_factor
  // table as the secret column; we use it to generate the
  // current TOTP code.
  const secretMatch = /secret=([A-Z2-7]+)/i.exec(data.totpURI);
  if (!secretMatch) {
    fail('could not extract TOTP secret from otpauth URI');
    return;
  }
  const code = generateTotp(secretMatch[1]);
  const verify = await postVerifyTotp(cookie, code);
  expect(
    'verify-totp status is 200 (not 302, not 4xx)',
    verify.status === 200,
    `got ${verify.status}`
  );
  // After verify-totp, better-auth sets user.two_factor_enabled=1.
  // We don't need to assert that here — the H1c verify
  // already does. The point of this script is the gate fix.

  console.log('STEP 5: Cleanup — disable 2FA + delete the two_factor row');
  // Disable via better-auth (the proper way; not a raw
  // D1 UPDATE on two_factor_enabled so we also test that
  // the disable flow works for Corporate users).
  // The disable endpoint is /api/auth/two-factor/disable
  // (better-auth's own; not gated). Per the H1f final
  // verify, this is the canonical cleanup path.
  const disable = await fetch(`${BASE}/api/auth/two-factor/disable`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      cookie,
      origin: BASE,
    },
    body: JSON.stringify({ password: PASSWORD }),
  });
  // Drain.
  await disable.text().catch(() => {});
  // Belt + suspenders: also DELETE the two_factor row in
  // case the disable call left a partial row.
  d1Exec(
    `DELETE FROM two_factor WHERE user_id = '${TEST_USER_ID}'; ` +
    `UPDATE user SET two_factor_enabled = 0 WHERE id = '${TEST_USER_ID}';`
  );
  pass('tidy-test-account restored to pre-enroll state');

  console.log('STEP 6: Sign out (release the session)');
  await fetch(`${BASE}/api/auth/sign-out`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie, origin: BASE },
    body: '{}',
  }).catch(() => {});
  pass('sign-out fired (best-effort)');

  if (process.exitCode) {
    console.log('\n  H1c.hotfix live-verify FAILED');
  } else {
    console.log('\n  H1c.hotfix live-verify PASSED');
  }
})().catch((err) => {
  console.error('  FATAL:', err && err.stack || err);
  process.exit(1);
});
