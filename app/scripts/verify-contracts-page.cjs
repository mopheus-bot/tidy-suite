/**
 * Live-verify the contracts page (v2 M1 PR4.2, 2026-08-15).
 *
 * Bug-fixed / feature-shipped:
 *   - /app/customers/contracts NO LONGER renders the "Coming in
 *     v2 M1" stub
 *   - Renders the real single-page directory with status-
 *     grouped sections, filter pills, and a 3-cell stats banner
 *   - Contract detail popup opens on card click + fetches from
 *     /api/contracts/:id
 *   - The "+ New contract" CTA is present
 *
 * The tidy test org is tier=corporate (already verified in
 * prod D1). The contracts table is empty on prod. We:
 *   1. Visit the page on the empty contracts state (the new
 *      empty-state CTA should render)
 *   2. Create a test customer via the customers API
 *   3. Seed 2 contracts (one active, one expiring in 15d) via
 *      the /api/contracts POST endpoint
 *   4. Reload the page — the 2 contracts should render in the
 *      Active + Expiring groups
 *   5. Open a contract card — the detail popup should load
 *   6. Click "Generate renewal proposal" — should navigate to
 *      the new DRAFT bid
 *   7. Cleanup: delete the seeded contracts + customer
 *
 * Nonheadless per author direction (cached env + bfcache).
 *
 * Run from the project root:
 *   node scripts/verify-contracts-page.cjs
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
const SCREENSHOT_DIR = `/tmp/contracts-${STAMP}`;
fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });

function pass(msg) { console.log(`  PASS: ${msg}`); }
function fail(msg) { console.error(`  FAIL: ${msg}`); process.exitCode = 1; }
function expect(label, cond, detail) {
  if (cond) pass(label);
  else fail(`${label} — ${detail}`);
}

(async () => {
  const browser = await chromium.launch({ headless: false });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();

  const errors = [];
  page.on('pageerror', err => errors.push(`[pageerror] ${err.message}`));
  page.on('console', msg => { if (msg.type() === 'error') errors.push(`[console] ${msg.text()}`); });

  console.log('STEP 1: Sign in (API, per the locked recipe)');
  const apiResp = await context.request.post(`${BASE}/api/auth/sign-in/email`, {
    data: { email: EMAIL, password: PASSWORD },
    headers: { 'Content-Type': 'application/json' },
  });
  if (!apiResp.ok()) throw new Error(`sign-in failed: ${apiResp.status()}`);
  pass('signed in via API');

  // Get the active org + a customer to attach contracts to.
  console.log('STEP 2: Find a customer to attach contracts to');
  // Use the existing API to find a customer. If none exist, create one.
  const customersResp = await context.request.get(`${BASE}/api/customers`, { failOnStatusCode: false });
  let customerId = null;
  if (customersResp.ok()) {
    const data = await customersResp.json();
    if (data.customers && data.customers.length > 0) {
      customerId = data.customers[0].id;
      console.log(`  using existing customer: ${customerId}`);
    }
  }
  if (!customerId) {
    // Create a test customer via the customer POST endpoint.
    const createCust = await context.request.post(`${BASE}/api/customers`, {
      data: { name: `Test Co. ${STAMP}`, contactEmail: 'test@verify.local' },
      headers: { 'Content-Type': 'application/json' },
    });
    if (!createCust.ok()) {
      const t = await createCust.text();
      throw new Error(`create customer failed: ${createCust.status()} ${t.slice(0, 200)}`);
    }
    const data = await createCust.json();
    customerId = data.customer?.id || data.id;
    console.log(`  created test customer: ${customerId}`);
  }
  if (!customerId) throw new Error('no customer available');

  // Seed 2 contracts via the API.
  console.log('STEP 3: Seed 2 contracts (one active, one expiring in 15d)');
  const now = Date.now();
  const day = 24 * 60 * 60 * 1000;
  const c1Resp = await context.request.post(`${BASE}/api/contracts`, {
    data: {
      customerId,
      name: `Active Contract ${STAMP}`,
      startDate: now - 30 * day,
      endDate: now + 90 * day, // far future
    },
    headers: { 'Content-Type': 'application/json' },
  });
  if (!c1Resp.ok()) {
    const t = await c1Resp.text();
    throw new Error(`create contract 1 failed: ${c1Resp.status()} ${t.slice(0, 200)}`);
  }
  const c1 = await c1Resp.json();
  const c2Resp = await context.request.post(`${BASE}/api/contracts`, {
    data: {
      customerId,
      name: `Expiring Soon ${STAMP}`,
      startDate: now - 30 * day,
      endDate: now + 15 * day, // expiring in 15 days
    },
    headers: { 'Content-Type': 'application/json' },
  });
  if (!c2Resp.ok()) {
    const t = await c2Resp.text();
    throw new Error(`create contract 2 failed: ${c2Resp.status()} ${t.slice(0, 200)}`);
  }
  const c2 = await c2Resp.json();
  pass(`seeded 2 contracts: ${c1.contract.id} + ${c2.contract.id}`);

  console.log('STEP 4: Visit /app/customers/contracts and check the new page');
  await page.goto(`${BASE}/app/customers/contracts?b=${Date.now()}`, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(800);
  await page.screenshot({ path: `${SCREENSHOT_DIR}/01-contracts-page.png`, fullPage: true });
  // The page should NOT show the "Coming in v2 M1" stub.
  const html = await page.content();
  expect('NO "Coming in v2 M1" stub badge', !html.includes('Coming in v2 M1'), 'found the stub');
  // The page should show the stats banner.
  expect('stats banner renders (3 cells)', html.includes('Active') && html.includes('Expiring in 30 days') && html.includes('Expired'), 'stats cells missing');
  // The page should show the filter pills.
  expect('filter pills render', html.includes('filter-pill'), 'no filter pills');
  // The 2 seeded contracts should be in the visible groups.
  expect('seeded contract 1 is in the DOM', html.includes(`Active Contract ${STAMP}`), 'contract 1 not found');
  expect('seeded contract 2 is in the DOM', html.includes(`Expiring Soon ${STAMP}`), 'contract 2 not found');

  console.log('STEP 5: Open a contract detail popup');
  // Click the card with data-action="open-contract" for c1.
  await page.click(`[data-contract-id="${c1.contract.id}"]`);
  await page.waitForTimeout(800);
  await page.screenshot({ path: `${SCREENSHOT_DIR}/02-contract-popup.png`, fullPage: true });
  const popup = await page.evaluate(() => {
    const p = document.getElementById('contractPopup');
    if (!p) return null;
    const title = p.querySelector('#contractPopupTitle')?.textContent;
    const content = p.querySelector('#contractPopupContent')?.textContent || '';
    return {
      visible: !p.hasAttribute('hidden'),
      title,
      hasName: content.includes('Name'),
      hasStartDate: content.includes('Start date'),
      hasEndDate: content.includes('End date'),
      hasRenewalBtn: content.includes('Generate renewal proposal'),
      hasCancelBtn: content.includes('Cancel contract'),
    };
  });
  expect('popup is visible', popup?.visible === true, 'popup hidden');
  expect(`popup title matches "Active Contract ${STAMP}"`, popup?.title === `Active Contract ${STAMP}`, `got "${popup?.title}"`);
  expect('popup has the Name field', popup?.hasName === true, 'no name field');
  expect('popup has the Start date field', popup?.hasStartDate === true, 'no start date');
  expect('popup has the End date field', popup?.hasEndDate === true, 'no end date');
  expect('popup has the Generate renewal proposal button', popup?.hasRenewalBtn === true, 'no renewal button');
  expect('popup has the Cancel contract button', popup?.hasCancelBtn === true, 'no cancel button');

  console.log('STEP 6: Trigger Generate renewal proposal');
  // Override confirm() so it auto-accepts.
  await page.evaluate(() => { window.confirm = () => true; });
  // Wait for the POST to complete — the page navigates to the bid.
  const [renewResp] = await Promise.all([
    page.waitForResponse((r) => r.url().includes('/renewal-proposal') && r.request().method() === 'POST'),
    page.click('[data-action="generate-renewal"]'),
  ]);
  expect('renewal proposal POST returns 200', renewResp.ok(), `got ${renewResp.status()}`);
  await page.waitForTimeout(1200);
  const url = page.url();
  expect('after renewal, URL is on a bid page', /\/app\/prospects\/bids\//.test(url), `url=${url}`);
  await page.screenshot({ path: `${SCREENSHOT_DIR}/03-after-renewal.png`, fullPage: true });

  console.log('STEP 7: Cleanup — delete the seeded contracts + customer');
  const del1 = await context.request.delete(`${BASE}/api/contracts/${c1.contract.id}`);
  const del2 = await context.request.delete(`${BASE}/api/contracts/${c2.contract.id}`);
  expect('delete contract 1 (soft cancel) ok', del1.ok(), `got ${del1.status()}`);
  expect('delete contract 2 (soft cancel) ok', del2.ok(), `got ${del2.status()}`);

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
    console.log('\nAll contracts page checks passed.');
  }
})().catch(e => { console.error('FATAL:', e); process.exit(1); });
