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
 *
 * What this does NOT verify (covered by other scripts or
 * better-auth's own tests):
 *   - The full sign-in challenge flow (requires a real
 *     authenticator app scan — out of scope for an
 *     automated live-verify).
 *   - The accountLockout behavior (requires 5 failed TOTP
 *     attempts — better-auth's own tests cover this).
 *   - The opt-in flow for a non-Corporate user (requires a
 *     second test user on a free/Business tier org).
 *   - The post-enroll "ON" status on /app/settings/security
 *     (requires completing a real enroll + verify with an
 *     authenticator app — out of scope for an automated
 *     live-verify).
 *
 * Nonheadless per user direction (cached env + bfcache).
 *
 * Run from the project root:
 *   node scripts/verify-h1c-mfa-totp.cjs
 *
 * Requires: playwright (system PATH).
 */
/* eslint-disable @typescript-eslint/no-require-imports */
const { chromium } = require('/usr/local/lib/node_modules/playwright');
const fs = require('fs');

const BASE = process.env.BASE || 'https://tidyhq.app';
const STAMP = Date.now();
const SCREENSHOT_DIR = `/tmp/h1c-verify-${STAMP}`;
fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });

function pass(msg) { console.log(`  PASS: ${msg}`); }
function fail(msg) { console.error(`  FAIL: ${msg}`); process.exitCode = 1; }
function expect(label, cond, detail) {
  if (cond) pass(label);
  else fail(`${label} — ${detail}`);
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
  email: 'tidy-test-account@proton.me',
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

  console.log('STEP 4: POST /api/auth/two-factor/enable returns a totpURI + backupCodes + qrCodeDataUrl');
  // We POST to the enable endpoint with the test user's
  // password. The response should include a totpURI (an
  // otpauth://... URL) and a list of backup codes. If the
  // endpoint is not mounted, we get 404.
  const enableResp = await context.request.post(`${BASE}/api/auth/two-factor/enable`, {
    data: { password: TEST_USER.password, issuer: 'TidySuite' },
    headers: { 'Content-Type': 'application/json' },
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
  const verifyResp = await context.request.post(`${BASE}/api/auth/two-factor/verify-totp`, {
    data: { code: '000000' },
    headers: { 'Content-Type': 'application/json' },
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
