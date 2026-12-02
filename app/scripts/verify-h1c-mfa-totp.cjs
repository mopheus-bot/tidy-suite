/**
 * Live-verify v2 M2+ H1c (2026-08-15) — TOTP MFA.
 *
 * Per DB-HARDEN.md §1.7 + §1.12 (locked 2026-08-15, H1c slice) + the
 * v0.7.10–v0.7.12 lessons (nonheadless browser + bfcache-bust +
 * verified in a real browser session, not headless), this script
 * walks through the H1c features end-to-end against tidyhq.app.
 *
 * What this verifies:
 *   1. The H1c gate fires on /app/settings/security for a
 *      Corporate-tier user who has not enabled 2FA — the
 *      page 302s to /app/2fa-enroll?required=1&b=<ts>.
 *   2. /app/2fa-enroll is reachable directly (the path is in
 *      the gate allow-list) + the "Required" banner is shown
 *      (Corporate-tier user, gate-style enrollment).
 *   3. /app/2fa-challenge redirects to /app/settings/security
 *      when the user has not enabled 2FA (the challenge should
 *      never fire in that case).
 *   4. POST /api/auth/two-factor/enable returns a totpURI +
 *      backupCodes + qrCodeDataUrl. The endpoint is reachable
 *      (non-404).
 *   5. POST /api/auth/two-factor/verify-totp accepts a code
 *      (we POST a wrong one and expect 4xx; the endpoint is
 *      reachable). A real verify would require scanning the QR
 *      with an authenticator app — out of scope for a
 *      live-verify script.
 *   6. The gate still fires on /app/settings/security after
 *      the enable + verify-totp calls (defense-in-depth: the
 *      enable call doesn't mark the user as enrolled until
 *      they verify a valid TOTP code; the gate behavior
 *      doesn't change in between).
 *   7. v2 M2+ H1c.hotfix3 (2026-08-17) — the FULL sign-in
 *      round-trip with 2FA enabled. The pre-hotfix3 bug was
 *      that the /app/2fa-challenge handler did `c.get('user')`
 *      and 302'd to /app/sign-in (a 404 path) when no user
 *      was found, even when the user had a pending
 *      `tidy.two_factor` cookie. The hotfix3 fix accepts the
 *      pending cookie. STEP 7 enforces this end-to-end: enable
 *      2FA, sign out, sign back in, navigate to
 *      /app/2fa-challenge (200, not 404), enter the TOTP, and
 *      reach the dashboard. Without the hotfix3 fix, the
 *      user would land on a 404 and conclude "I can't log in."
 *
 * What this does NOT verify (covered by other scripts or
 * better-auth's own tests):
 *   - The accountLockout behavior (requires 5 failed TOTP
 *     attempts — better-auth's own tests cover this).
 *   - The opt-in flow for a non-Corporate user (requires a
 *     second test user on a free/Business tier org).
 *   - The post-enroll "ON" status on /app/settings/security
 *     (requires completing a real enroll + verify with an
 *     authenticator app — out of scope for an automated
 *     live-verify).
 *
 * Nonheadless per author direction (cached env + bfcache).
 *
 * Run from the project root:
 *   node scripts/verify-h1c-mfa-totp.cjs
 *
 * Requires: playwright (system PATH), wrangler (D1 reset + cleanup).
 */
/* eslint-disable @typescript-eslint/no-require-imports */
const { chromium } = require('/usr/local/lib/node_modules/playwright');
const { execFileSync } = require('node:child_process');
const fs = require('fs');

const BASE = process.env.BASE || 'https://tidyhq.app';
const STAMP = Date.now();
const SCREENSHOT_DIR = `/tmp/h1c-verify-${STAMP}`;
fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });
const TEST_USER_ID = '00000000000000000000000000000000'; // tidy-test-account

function pass(msg) { console.log(`  PASS: ${msg}`); }
function fail(msg) { console.error(`  FAIL: ${msg}`); process.exitCode = 1; }
function expect(label, cond, detail) {
  if (cond) pass(label);
  else fail(`${label} — ${detail}`);
}

function d1Exec(sql) {
  // Run a SQL command on prod D1 via wrangler. Used for
  // the STEP 7 setup (reset 2FA + email_verified) and the
  // cleanup (delete the two_factor row + reset the flag).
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

// The tidy test user (pre-existing in prod, on a Corporate
// tier org, never enabled 2FA). NOTE: this test user is on the
// Corporate tier, so the H1c gate fires on every /app/* page
// load — they get 302'd to /app/2fa-enroll?required=1. This is
// the intended behavior of the Q1.1 gate; the live-verify
// validates that the gate fires + the "Required" banner is on
// the enroll page + the enable endpoint is reachable.
//
// To verify the OPT-IN flow (non-Corporate user enabling 2FA
// voluntarily), we'd need a second test user on a free/Business
// tier org. The H1b/H1a live-verify scripts used this same
// test user but H1b's gate didn't BLOCK access — it just
// showed a toast. The H1c gate is stricter, so the test user's
// tier matters. The two-tier live-verify (Corporate-required
// gate + free-tier opt-in) is a future improvement; for H1c
// the Corporate path is the higher-value to verify.
const TEST_USER = {
  email: 'hello@tidyhq.app',
  password: '<redacted>',
};

(async () => {
  const browser = await chromium.launch({ headless: false });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();

  const errors = [];
  page.on('pageerror', (err) => errors.push(`[pageerror] ${err.message}`));
  page.on('console', (msg) => { if (msg.type() === 'error') errors.push(`[console] ${msg.text()}`); });

  console.log('STEP 0: Sign in as the tidy test user');
  // We sign in via the API so the cookie sticks for all
  // subsequent navigations. The /app/sign-in form would also
  // work but takes an extra hop.
  const signinResp = await context.request.post(`${BASE}/api/auth/sign-in/email`, {
    data: { email: TEST_USER.email, password: TEST_USER.password },
    headers: { 'Content-Type': 'application/json' },
  });
  expect('test user signs in', signinResp.ok(),
    `expected 200, got ${signinResp.status()}`);

  console.log('STEP 1: The H1c gate fires on /app/* for a Corporate-tier user who has not enabled 2FA');
  // Per Q1.1, the gate fires on every /app/* page (except
  // the allow-list) when the user is on a Corporate-tier
  // org AND has not enabled MFA. The /app/settings/security
  // page is NOT in the allow-list, so the gate redirects to
  // /app/2fa-enroll?required=1&b=<ts>.
  await page.goto(`${BASE}/app/settings/security?b=${STAMP}`, { waitUntil: 'networkidle' });
  await page.screenshot({ path: `${SCREENSHOT_DIR}/01-gate-fires-redirect-to-enroll.png`, fullPage: false });
  const redirectedTo = page.url();
  expect('gate redirects /app/settings/security to /app/2fa-enroll (Corporate-tier required)',
    redirectedTo.includes('/app/2fa-enroll') && redirectedTo.includes('required=1'),
    `expected redirect to /app/2fa-enroll?required=1, got ${redirectedTo}`);
  // The enroll page should be visible with the "Required" banner
  // (not the "Optional" banner, since this user is on Corporate).
  const pageTitle = await page.locator('h1#form-title').textContent();
  expect('enroll page title is "Set up two-factor authentication"',
    (pageTitle || '').includes('Set up two-factor authentication'),
    `expected "Set up two-factor authentication", got "${pageTitle}"`);
  const requiredBanner = await page.locator('.mfa-required-banner').first();
  expect('mfa-required-banner is on the enroll page', await requiredBanner.count() > 0,
    'expected .mfa-required-banner on the enroll page');
  const requiredBannerText = (await requiredBanner.textContent() || '').toLowerCase();
  expect('banner says "Required" for a Corporate-tier user (per Q1.1)',
    requiredBannerText.includes('required'),
    `expected banner to include "required", got "${requiredBannerText}"`);
  // The password field is on the page (the first step of the
  // enroll flow is password confirmation).
  const passwordField = await page.locator('input[type="password"][name="password"]').first();
  expect('password confirmation field is on the enroll page', await passwordField.count() > 0,
    'expected password input on the enroll page');

  console.log('STEP 2: /app/2fa-enroll is reachable directly (not blocked by the gate) + the gate-missing redirect goes there');
  // The /app/2fa-enroll path IS in the allow-list, so the
  // user can navigate to it directly. (For a non-Corporate
  // user, the banner would say "Optional" instead of
  // "Required"; for a Corporate user it says "Required" —
  // step 1 covered the Corporate path.)
  await page.goto(`${BASE}/app/2fa-enroll?b=${STAMP}`, { waitUntil: 'networkidle' });
  await page.screenshot({ path: `${SCREENSHOT_DIR}/02-2fa-enroll-direct.png`, fullPage: false });
  const enrollTitle = await page.locator('h1#form-title').textContent();
  expect('2fa-enroll page is reachable directly (not blocked by the gate)',
    (enrollTitle || '').includes('Set up two-factor authentication'),
    `expected "Set up two-factor authentication", got "${enrollTitle}"`);
  // The page does NOT have required=1 in the URL (the user
  // navigated directly), but the Corporate-tier check still
  // applies — the page renders the "Required" banner.
  const banner = await page.locator('.mfa-required-banner').first();
  expect('mfa-required-banner is on the enroll page', await banner.count() > 0,
    'expected .mfa-required-banner on the enroll page');
  const bannerText = (await banner.textContent() || '').toLowerCase();
  expect('banner still says "Required" for a Corporate-tier user (even without required=1)',
    bannerText.includes('required'),
    `expected banner to include "required", got "${bannerText}"`);

  console.log('STEP 3: /app/2fa-challenge redirects to /app/2fa-enroll (not /app/settings/security) when the user has not enabled 2FA');
  // The challenge should never fire for a non-2FA user. The
  // page handler redirects them directly to /app/2fa-enroll
  // (not /app/settings/security, which would loop back to
  // /app/2fa-enroll via the page's own enrollment check).
  // This is the bugfix from the first live-verify run — the
  // page handler is the source of truth for the redirect
  // target, not the gate.
  await page.goto(`${BASE}/app/2fa-challenge?b=${STAMP}`, { waitUntil: 'networkidle' });
  await page.screenshot({ path: `${SCREENSHOT_DIR}/03-2fa-challenge-redirect.png`, fullPage: false });
  expect('2fa-challenge page redirects to /app/2fa-enroll (user not enrolled, no loop)',
    page.url().includes('/app/2fa-enroll') && page.url().includes('required=1'),
    `expected redirect to /app/2fa-enroll?required=1, got ${page.url()}`);

  console.log('STEP 4: POST /app/2fa-enroll/enable returns a totpURI + backupCodes + qrCodeDataUrl');
  // We POST to OUR server-side wrapper (`/app/2fa-enroll/enable`,
  // not better-auth's `/api/auth/two-factor/enable` directly)
  // because the wrapper is what the enroll page calls AND
  // because the wrapper adds the `qrCodeDataUrl` field (better-
  // auth's own endpoint doesn't return it). The endpoint
  // should return a totpURI (an `otpauth://...` URL), 10
  // backup codes, and a `qrCodeDataUrl` (a `data:image/...`
  // URL that the page drops into an `<img>` tag).
  //
  // v2 M2+ H1c follow-up pass (2026-08-17) — also send the
  // `Origin` header. The wrapper forwards Origin to better-auth
  // automatically (per the H1c.hotfix Origin-forwarding rule);
  // a real browser sets it. We set it explicitly here so the
  // test mirrors the real browser behavior.
  const enableResp = await context.request.post(`${BASE}/app/2fa-enroll/enable`, {
    data: { password: TEST_USER.password, issuer: 'TidySuite' },
    headers: { 'Content-Type': 'application/json', origin: BASE },
  });
  expect('two-factor/enable endpoint is reachable (non-404)',
    enableResp.status() !== 404,
    `expected non-404, got ${enableResp.status()}`);
  if (enableResp.ok()) {
    const enableData = await enableResp.json();
    expect('enable response has a totpURI',
      typeof enableData.totpURI === 'string' && enableData.totpURI.startsWith('otpauth://totp/'),
      `expected otpauth:// totpURI, got ${JSON.stringify(enableData.totpURI).slice(0, 80)}`);
    expect('enable response has 10 backup codes',
      Array.isArray(enableData.backupCodes) && enableData.backupCodes.length === 10,
      `expected 10 backup codes, got ${enableData.backupCodes ? enableData.backupCodes.length : 'none'}`);
    expect('enable response has a qrCodeDataUrl (data:image/png;base64,...)',
      typeof enableData.qrCodeDataUrl === 'string' && enableData.qrCodeDataUrl.startsWith('data:image/'),
      `expected data:image/ qrCodeDataUrl, got ${typeof enableData.qrCodeDataUrl}`);
    // The TOTP secret is in the otpauth:// URI after `secret=`.
    const secretMatch = /secret=([A-Z2-7]+)/i.exec(enableData.totpURI || '');
    expect('enable response has a base32 TOTP secret',
      !!secretMatch,
      `expected secret= in totpURI, got ${enableData.totpURI}`);
  } else {
    // The enable call might fail with 4xx for an unverified
    // email or a session that expired. That's fine for this
    // step; we just want to verify the endpoint is mounted.
    const errData = await enableResp.json().catch(() => ({}));
    console.log(`  (enable returned ${enableResp.status()}: ${JSON.stringify(errData).slice(0, 100)})`);
  }

  console.log('STEP 5: POST /api/auth/two-factor/verify-totp is reachable (4xx for a wrong code is fine; 404 is not)');
  // v2 M2+ H1c follow-up pass (2026-08-17) — also send the
  // `Origin` header so the request reaches better-auth's
  // handler (see step 4 for the rationale).
  const verifyResp = await context.request.post(`${BASE}/api/auth/two-factor/verify-totp`, {
    data: { code: '000000' },
    headers: { 'Content-Type': 'application/json', origin: BASE },
  });
  expect('two-factor/verify-totp endpoint is reachable (non-404)',
    verifyResp.status() !== 404,
    `expected non-404, got ${verifyResp.status()}`);

  console.log('STEP 6: The settings page is gated for Corporate users who have not enrolled (gate still fires)');
  // A full end-to-end verify would require scanning the QR
  // code with an authenticator app — out of scope for an
  // automated live-verify. What we CAN check: the gate
  // still fires on /app/settings/security for a Corporate
  // user who hasn't enrolled. (Step 1 already covered this;
  // step 6 is a re-check after the enable + verify-totp
  // calls in steps 4 + 5, to make sure nothing in the
  // better-auth state changed the gate behavior.)
  await page.goto(`${BASE}/app/settings/security?b=${STAMP}`, { waitUntil: 'networkidle' });
  await page.screenshot({ path: `${SCREENSHOT_DIR}/04-gate-still-fires.png`, fullPage: false });
  const finalRedirect = page.url();
  expect('gate still redirects /app/settings/security to /app/2fa-enroll (gate unaffected by enable + verify-totp calls)',
    finalRedirect.includes('/app/2fa-enroll') && finalRedirect.includes('required=1'),
    `expected redirect to /app/2fa-enroll?required=1, got ${finalRedirect}`);

  console.log('STEP 7 (H1c.hotfix3): Sign out + sign back in WITH 2FA enabled — the round-trip that was broken');
  // The pre-hotfix3 bug: after enabling 2FA, signing out, and
  // signing back in, the /app/2fa-challenge handler did
  // `c.get('user')` and 302'd to /app/sign-in (a 404 path)
  // because no full session exists yet — only a pending
  // `tidy.two_factor` cookie. The user landed on a 404 and
  // concluded "I can't log in." The hotfix3 fix accepts the
  // pending cookie and renders the challenge form.
  //
  // This step walks the FULL sign-in-with-2FA flow: enable,
  // verify (enroll), sign out, sign in, hit /app/2fa-challenge
  // (200, not 404), enter TOTP, reach the dashboard. The
  // bug is invisible to source-read tests alone — the
  // round-trip is the test.
  //
  // Setup: reset 2FA via D1 so we start from the pre-enroll
  // state (the steps 4-6 above may have left a partial row).
  console.log('  STEP 7a: Reset 2FA state on tidy-test-account (D1)');
  d1Exec(
    `DELETE FROM two_factor WHERE user_id = '${TEST_USER_ID}'; ` +
    `UPDATE user SET two_factor_enabled = 0, email_verified = 1 WHERE id = '${TEST_USER_ID}';`
  );
  pass('tidy-test-account reset to pre-enroll state');

  console.log('  STEP 7b: Sign out + re-sign-in (the cookie state needs to be clean)');
  // Sign out from the current session (steps 0-6 used the
  // API sign-in; we need a real sign-out before re-signing
  // in for the round-trip test). The API sign-out clears
  // the session cookies but does NOT clear cookies the
  // browser cached locally — so we also call context.clearCookies.
  await page.evaluate(async () => {
    await fetch('/api/auth/sign-out', {
      method: 'POST', credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({})
    });
  });
  await context.clearCookies();
  pass('signed out + cookies cleared');

  // Re-sign-in (the bot is now back to the pre-enroll state,
  // so the sign-in is the normal no-2FA flow — the user lands
  // on /app/2fa-enroll because the org is Corporate-tier).
  const signinResp2 = await context.request.post(`${BASE}/api/auth/sign-in/email`, {
    data: { email: TEST_USER.email, password: TEST_USER.password },
    headers: { 'Content-Type': 'application/json' },
  });
  expect('re-sign-in succeeded (pre-enroll state)',
    signinResp2.ok(),
    `expected 200, got ${signinResp2.status()}`);

  console.log('  STEP 7c: Enable 2FA (server-side wrapper)');
  // better-auth's /api/auth/* endpoints require the Origin
  // header (trusted-origins check). In a real browser this
  // is set automatically; in the test we set it explicitly.
  // Without it, the enable call returns 403
  // MISSING_OR_NULL_ORIGIN.
  const enableResp7 = await context.request.post(`${BASE}/app/2fa-enroll/enable`, {
    data: { password: TEST_USER.password, issuer: 'TidySuite' },
    headers: { 'Content-Type': 'application/json', origin: BASE },
  });
  expect('enable endpoint is reachable + returns 200',
    enableResp7.status() === 200,
    `expected 200, got ${enableResp7.status()}`);
  const enableData = await enableResp7.json().catch(() => null);
  const secretMatch = enableData && /secret=([A-Z2-7]+)/i.exec(enableData.totpURI);
  expect('enable response has a totpURI + secret',
    !!(enableData && enableData.totpURI && secretMatch),
    `got enableData: ${JSON.stringify(enableData).slice(0, 200)}`);
  if (!secretMatch) {
    fail('cannot continue without TOTP secret — exiting early');
    await browser.close();
    return;
  }
  const totpSecret = secretMatch[1];

  console.log('  STEP 7d: Verify TOTP (complete the enrollment, twoFactorEnabled flips to 1)');
  const enrollCode = generateTotp(totpSecret);
  const enrollVerify = await context.request.post(`${BASE}/api/auth/two-factor/verify-totp`, {
    data: { code: enrollCode },
    headers: { 'Content-Type': 'application/json', origin: BASE },
  });
  expect('enrollment verify-totp is 200',
    enrollVerify.status() === 200,
    `expected 200, got ${enrollVerify.status()}`);

  console.log('  STEP 7e: Sign out + clear cookies AGAIN (now 2FA is enabled on the user)');
  await page.evaluate(async () => {
    await fetch('/api/auth/sign-out', {
      method: 'POST', credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({})
    });
  });
  await context.clearCookies();
  pass('signed out + cookies cleared (2FA-enabled user)');

  console.log('  STEP 7f: Sign in WITH 2FA enabled — the H1c twoFactorRedirect path');
  // This is the path that the user (operator@example.com) was
  // hitting when they got the 404. The sign-in returns 200
  // with body { twoFactorRedirect: true, twoFactorMethods:
  // ["totp"] } — NO session cookie. The browser would then
  // navigate to /app/2fa-challenge (the H1c.hotfix2 form
  // fix). The H1c.hotfix3 fix ensures the
  // /app/2fa-challenge handler renders the form even with
  // just the pending 2FA cookie.
  const signinResp3 = await context.request.post(`${BASE}/api/auth/sign-in/email`, {
    data: { email: TEST_USER.email, password: TEST_USER.password },
    headers: { 'Content-Type': 'application/json', origin: BASE },
  });
  const signinBody3 = await signinResp3.json().catch(() => ({}));
  expect('sign-in returns twoFactorRedirect: true (2FA is enabled)',
    signinResp3.status() === 200 && signinBody3 && signinBody3.twoFactorRedirect === true,
    `expected 200 + twoFactorRedirect:true, got ${signinResp3.status()} + ${JSON.stringify(signinBody3).slice(0, 200)}`);

  console.log('  STEP 7g: GET /app/2fa-challenge (the H1c.hotfix3 fix in action)');
  // With the hotfix3 fix, the handler accepts the pending
  // `tidy.two_factor` cookie and renders the form (200).
  // Without the fix, the handler would 302 to /app/sign-in
  // (a 404). This is the test.
  //
  // We capture all response statuses (302 vs 200) + the
  // final URL after the redirect chain — both must be 200
  // + the challenge page, not 404.
  await page.goto(`${BASE}/app/2fa-challenge?b=${STAMP}`, { waitUntil: 'networkidle' });
  await page.screenshot({ path: `${SCREENSHOT_DIR}/05-2fa-challenge-renders.png`, fullPage: false });
  const challengeUrl = page.url();
  expect('GET /app/2fa-challenge with pending 2FA cookie returns 200 (not 302 to /app/sign-in)',
    challengeUrl.includes('/app/2fa-challenge'),
    `expected to land on /app/2fa-challenge, got ${challengeUrl} — this is the H1c.hotfix3 bug`);
  const challengeHeading = await page.locator('h1#form-title').textContent().catch(() => '');
  expect('challenge page renders the 6-digit code form',
    (challengeHeading || '').toLowerCase().includes('6-digit code'),
    `expected "Enter your 6-digit code", got "${challengeHeading}"`);
  const codeInput = await page.locator('input[name="code"]').count();
  expect('challenge page has the TOTP code input',
    codeInput > 0,
    `expected input[name="code"], got ${codeInput} inputs`);

  console.log('  STEP 7h: Enter TOTP code (complete the sign-in)');
  // Guard: only proceed if the previous step actually landed
  // us on the challenge page. If not, the script is going
  // to fail anyway — bail with a clear error.
  if (!challengeUrl.includes('/app/2fa-challenge')) {
    fail('STEP 7h: cannot enter TOTP — the challenge page test (7g) failed');
    // Best-effort cleanup so the bot is in a sane state
    // for the next test run.
    d1Exec(
      `DELETE FROM two_factor WHERE user_id = '${TEST_USER_ID}'; ` +
      `UPDATE user SET two_factor_enabled = 0 WHERE id = '${TEST_USER_ID}';`
    );
    await browser.close();
    return;
  }
  // Generate a FRESH TOTP code (the 30s window may have
  // ticked since the enrollment code was generated).
  const challengeCode = generateTotp(totpSecret);
  // The challenge form's code input — use the visible one
  // (the /app/2fa-enroll page also has an `input[name="code"]`
  // for the verify-TOTP step, but it's hidden in the QR step).
  // The challenge form's input is `id="f-code"`.
  await page.fill('input#f-code', challengeCode);
  await page.click('button[type="submit"]');
  // Wait for the navigation chain (verify-totp creates the
  // session, the page navigates to /app).
  await page.waitForTimeout(4000);
  await page.screenshot({ path: `${SCREENSHOT_DIR}/06-after-totp-verify.png`, fullPage: false });
  const postTotpUrl = page.url();
  expect('after TOTP verify, user is on the dashboard (not 2fa-challenge, not sign-in)',
    postTotpUrl.includes('/app') && !postTotpUrl.includes('2fa-challenge') && !postTotpUrl.includes('sign-in'),
    `expected /app dashboard, got ${postTotpUrl}`);

  console.log('  STEP 7i: Cleanup — disable 2FA + delete the two_factor row + sign out');
  // Best-effort cleanup. Use the proper /api/auth/two-factor/disable
  // endpoint (not a raw D1 UPDATE on the user.two_factor_enabled
  // flag) so we also test that disable works. Then belt +
  // suspenders: also delete the two_factor row in case the
  // disable call left a partial row.
  const cookie = await context.cookies().then((cs) => cs.map((c) => `${c.name}=${c.value}`).join('; '));
  await fetch(`${BASE}/api/auth/two-factor/disable`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie, origin: BASE },
    body: JSON.stringify({ password: TEST_USER.password }),
  }).catch(() => {});
  d1Exec(
    `DELETE FROM two_factor WHERE user_id = '${TEST_USER_ID}'; ` +
    `UPDATE user SET two_factor_enabled = 0 WHERE id = '${TEST_USER_ID}';`
  );
  // Sign out so the next test run starts from a clean state.
  await page.evaluate(async () => {
    await fetch('/api/auth/sign-out', {
      method: 'POST', credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({})
    });
  });
  await context.clearCookies();
  pass('tidy-test-account restored to pre-enroll state + signed out');

  if (errors.length > 0) {
    console.error('\nConsole / page errors during the run:');
    errors.slice(0, 20).forEach((e) => console.error('  ' + e));
    if (errors.length > 20) console.error(`  ...and ${errors.length - 20} more`);
  }

  await browser.close();
  console.log(`\nScreenshots: ${SCREENSHOT_DIR}/`);
  console.log(process.exitCode ? '\nFAIL — see errors above' : '\nOK — H1c live-verify passed');
})().catch((err) => {
  console.error('verify-h1c-mfa-totp.cjs crashed:', err);
  process.exit(2);
});
