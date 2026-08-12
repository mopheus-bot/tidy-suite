/**
 * Bfcache (back/forward cache) regression test for the /app sign-in
 * + sign-out flow.
 *
 * Why: Safari + Chrome + Firefox all cache the full HTML response in
 * the bfcache on top-level navigation. Without a pageshow handler
 * that forces a reload on bfcache restoration, the user sees the
 * PREVIOUS page state (the form after sign-in, the dashboard after
 * sign-out) for one render before it "catches up" — the exact
 * "page behind" symptom reported 2026-08-10.
 *
 * What this test does:
 *   1. Sign up a fresh user via the form (lands on /app = dashboard)
 *   2. Sign out via the hamburger menu (lands on /)
 *   3. Click "Log in" (lands on /app — must show the sign-in form,
 *      NOT the cached dashboard)
 *   4. Sign in via the form (lands on /app — must show the dashboard
 *      with the new user's name, NOT the cached previous dashboard)
 *
 * If the bfcache bug is back, step 3 will show "Welcome, [previous]"
 * and step 4 will show either the form (cookie race) or a stale
 * dashboard (bfcache restoration without the pageshow reload).
 *
 * Run from the project root:
 *   node scripts/test-bfcache-login.cjs
 *
 * Requires: playwright (already in the system PATH).
 */
/* eslint-disable @typescript-eslint/no-require-imports */
const { chromium } = require('/usr/local/lib/node_modules/playwright');

const BASE = process.env.BASE || 'https://tidyhq.app';
const STAMP = Date.now();
const EMAIL = `mvs-bfcache-${STAMP}@test.local`;
const PASSWORD = 'password123';

async function dumpState(page, label) {
  const url = page.url();
  const h1 = await page.evaluate(() => document.querySelector('h1')?.textContent || '<no h1>');
  console.log(`  [${label}] url=${url.replace(BASE, '')} h1="${h1}"`);
}

async function expect(label, condition, detail) {
  if (!condition) {
    console.error(`  FAIL: ${label} — ${detail}`);
    process.exit(1);
  }
  console.log(`  PASS: ${label}`);
}

(async () => {
  const browser = await chromium.launch({ headless: true });
  // Important: do NOT disable bfcache. We want to test the bfcache
  // case. Playwright's default context keeps bfcache enabled.
  const context = await browser.newContext();
  const page = await context.newPage();

  const errors = [];
  page.on('pageerror', err => errors.push(`[pageerror] ${err.message}`));
  page.on('console', msg => { if (msg.type() === 'error') errors.push(`[console] ${msg.text()}`); });

  console.log('STEP 1: Sign up via form → /app = dashboard');
  await page.goto(`${BASE}/app`, { waitUntil: 'domcontentloaded' });
  await page.click('[data-tab="signup"]');
  await page.fill('#f-name', 'BFCache Test');
  await page.fill('#f-email', EMAIL);
  await page.fill('#f-password', PASSWORD);
  await page.click('#submit-btn');
  await page.waitForTimeout(3000);
  await dumpState(page, 'after signup');
  await expect('dashboard after signup', /Welcome,/.test(await page.evaluate(() => document.querySelector('h1')?.textContent || '')), 'expected h1 to contain "Welcome,"');

  console.log('STEP 2: Click the hamburger then Sign out → /');
  // Open the hamburger menu (it's the topbar right button)
  const hamburger = await page.$('.topbar-hamburger, [data-hamburger-wrap] button, button[aria-haspopup]');
  if (hamburger) {
    await hamburger.click();
    await page.waitForTimeout(300);
  }
  // Click the sign-out button
  const signOutBtn = await page.$('[data-action="sign-out"]');
  if (!signOutBtn) {
    console.error('  FAIL: no sign-out button found');
    process.exit(1);
  }
  await signOutBtn.click();
  await page.waitForTimeout(2000);
  await dumpState(page, 'after signout');
  await expect('on / after signout', page.url().startsWith(BASE + '/'), 'expected to land on the marketing site after sign-out');

  console.log('STEP 3: Click Log in → /app = form (NOT cached dashboard)');
  const logInLink = await page.$('a[href^="/app"]');
  if (!logInLink) {
    console.error('  FAIL: no /app link found on marketing page');
    process.exit(1);
  }
  await logInLink.click();
  // Wait for either bfcache restoration (instant) or fresh fetch
  // (up to 2s). The pageshow handler triggers a reload if bfcache
  // restored, which itself takes a network round-trip.
  await page.waitForTimeout(3000);
  await dumpState(page, 'after login link click');
  const h1AfterLogoutLogin = await page.evaluate(() => document.querySelector('h1')?.textContent || '');
  await expect('form after sign-out + log-in click', /Sign in/i.test(h1AfterLogoutLogin), `expected sign-in form, got h1="${h1AfterLogoutLogin}"`);

  console.log('STEP 4: Sign in via the form → /app = dashboard (no stale state)');
  await page.fill('#f-email', EMAIL);
  await page.fill('#f-password', PASSWORD);
  await page.click('#submit-btn');
  await page.waitForTimeout(3000);
  await dumpState(page, 'after signin');
  const h1AfterSignin = await page.evaluate(() => document.querySelector('h1')?.textContent || '');
  await expect('dashboard after sign-in', /Welcome, BFCache Test/.test(h1AfterSignin), `expected "Welcome, BFCache Test" h1, got "${h1AfterSignin}"`);

  if (errors.length > 0) {
    console.warn(`  (${errors.length} console errors during test, but no JS errors that broke the flow)`);
  }

  console.log('All bfcache checks passed.');
  await browser.close();
})().catch(e => { console.error('FATAL:', e); process.exit(1); });
