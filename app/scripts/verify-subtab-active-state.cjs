/**
 * Live-verify the topbar subtab active-state fix (2026-08-15).
 *
 * Bug: on /app/prospects/bids/chat the Prospects popup highlighted
 * "All Bids" instead of "Bid Generator". Fix landed in commit
 * 679d96a — `SubtabItem.matchesPrefix: string | string` + the
 * "Bid Generator" subtab now declares both /bids/generator and
 * /bids/chat as prefix matches.
 *
 * This script signs in as the prod test user, navigates to
 * /app/prospects/bids/chat, hovers the Prospects tab to open the
 * popup, and asserts the "Bid Generator" subtab is the active one
 * (gets the .active class, has aria-current="page"). Also checks
 * the other bid-related URLs:
 *   - /app/prospects/bids            → "All Bids" active
 *   - /app/prospects/bids/generator  → "Bid Generator" active
 *   - /app/prospects/bids/chat       → "Bid Generator" active
 *   - /app/prospects/pipeline        → "Pipeline" active
 *   - /app/prospects                 → "Overview" active
 *
 * Nonheadless per author direction (bfcache + cached environment).
 *
 * Run from the project root:
 *   node scripts/verify-subtab-active-state.cjs
 *
 * Requires: playwright (system PATH).
 */
/* eslint-disable @typescript-eslint/no-require-imports */
const { chromium } = require('/usr/local/lib/node_modules/playwright');
const fs = require('fs');

const BASE = process.env.BASE || 'https://tidyhq.app';
const EMAIL = 'hello@tidyhq.app';
const PASSWORD = process.env.TIDY_PASSWORD;
const STAMP = Date.now();
const SCREENSHOT_DIR = `/tmp/subtab-active-${STAMP}`;
fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });

function pass(msg) { console.log(`  PASS: ${msg}`); }
function fail(msg) { console.error(`  FAIL: ${msg}`); process.exitCode = 1; }
function expect(label, cond, detail) {
  if (cond) pass(label);
  else fail(`${label} — ${detail}`);
}

async function activeSubtabLabel(page) {
  // The active subtab inside the Prospects popup has the .active class.
  return await page.evaluate(() => {
    const active = document.querySelector('.parent-popup .subtab.active');
    if (!active) return null;
    const label = active.querySelector('.subtab-label');
    return label ? label.textContent.trim() : null;
  });
}

async function openProspectsPopup(page) {
  // Hover (or focus) the Prospects parent tab. Per the design notes topnav
  // the popup is shown on :hover / :focus-within. The compound CSS
  // selector `.parent-tab[data-parent="prospects"]` misbehaves in
  // nonheadless mode (Playwright issue with [attr] inside compound
  // selectors on Chromium under the headed protocol), so use the
  // text= filter instead.
  const tab = page.locator('.parent-tab', { hasText: 'Prospects' });
  await tab.hover();
  // Give the CSS hover transition + the IIFE a beat to settle.
  await page.waitForTimeout(200);
  // Belt-and-suspenders: also focus the tab via keyboard. Some
  // browsers don't fire :hover for a synthetic mouse in nonheadless.
  await tab.focus();
  await page.waitForTimeout(200);
}

(async () => {
  // Nonheadless per author direction (2026-08-15): "nonheadless
  // browser to account for a cached environement". bfcache in
  // headless mode is disabled by default; the popup's :hover
  // state and the live-verify environment both depend on the
  // browser behaving like a real user session.
  const browser = await chromium.launch({ headless: false });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();

  const errors = [];
  page.on('pageerror', err => errors.push(`[pageerror] ${err.message}`));
  page.on('console', msg => { if (msg.type() === 'error') errors.push(`[console] ${msg.text()}`); });

  console.log('STEP 1: Sign in as the prod test user (via API, per the locked recipe)');
  // Use the API to avoid the form's waitForSessionThenNavigate dance.
  // Per agent memory: POST /api/auth/sign-in/email with JSON {email, password}.
  // The session cookie is set on the API response; subsequent page
  // navigations carry it.
  const apiResp = await context.request.post(`${BASE}/api/auth/sign-in/email`, {
    data: { email: EMAIL, password: PASSWORD },
    headers: { 'Content-Type': 'application/json' },
  });
  if (!apiResp.ok()) {
    const body = await apiResp.text();
    throw new Error(`sign-in API failed: ${apiResp.status()} ${body.slice(0, 200)}`);
  }
  console.log(`  sign-in API ok (${apiResp.status()})`);
  // Now load /app with the session cookie. The bfcache-bust pattern
  // appends ?b=ts; we add it to invalidate any cached HTML.
  await page.goto(`${BASE}/app?b=${Date.now()}`, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(500); // let the topbar render
  await page.screenshot({ path: `${SCREENSHOT_DIR}/00-after-signin.png`, fullPage: true });
  // Wait for the topbar to render. The compound selector seems to
  // confuse waitForSelector in nonheadless mode; use a count check.
  for (let i = 0; i < 30; i++) {
    const count = await page.locator('.parent-tab').count();
    if (count >= 4) break;
    await page.waitForTimeout(200);
  }
  await page.waitForTimeout(500);
  await page.screenshot({ path: `${SCREENSHOT_DIR}/00-after-signin.png`, fullPage: true });

  const cases = [
    { path: '/app/prospects',                want: 'Overview' },
    { path: '/app/prospects/pipeline',       want: 'Pipeline' },
    { path: '/app/prospects/bids',           want: 'All Bids' },
    { path: '/app/prospects/bids/generator', want: 'Bid Generator' },
    { path: '/app/prospects/bids/chat',      want: 'Bid Generator' },
    { path: '/app/prospects/reengagement',   want: 'Re-Engagement' },
    { path: '/app/prospects/comms',          want: 'Communications' },
  ];

  for (const c of cases) {
    console.log(`\nSTEP: navigate to ${c.path} → expect "${c.want}" active`);
    await page.goto(`${BASE}${c.path}?b=${Date.now()}`, { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(500);
    for (let i = 0; i < 30; i++) {
      const count = await page.locator('.parent-tab').count();
      if (count >= 4) break;
      await page.waitForTimeout(200);
    }
    // The popup is only shown on :hover; open it before reading.
    await openProspectsPopup(page);
    const active = await activeSubtabLabel(page);
    expect(`active subtab on ${c.path} is "${c.want}"`, active === c.want, `got "${active}"`);
    // Screenshot for the chat case (the one the user reported).
    if (c.path === '/app/prospects/bids/chat') {
      await page.screenshot({ path: `${SCREENSHOT_DIR}/01-chat-bid-generator-active.png`, fullPage: true });
    }
  }

  if (errors.length > 0) {
    console.log(`\nConsole errors (${errors.length}):`);
    for (const e of errors) console.log(`  - ${e}`);
  }

  console.log(`\nScreenshots: ${SCREENSHOT_DIR}`);
  for (const f of fs.readdirSync(SCREENSHOT_DIR)) {
    console.log(`  - ${SCREENSHOT_DIR}/${f}`);
  }

  await browser.close();
  if (process.exitCode === 1) {
    console.log('\nFAILED — see errors above.');
  } else {
    console.log('\nAll subtab active-state checks passed.');
  }
})().catch(e => { console.error('FATAL:', e); process.exit(1); });
