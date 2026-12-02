/**
 * Live-verify the customer popup "Active contracts" widget
 * (v2 M1 PR4.3, 2026-08-15).
 *
 * Per V2-M1.md §5.5 ("Per-customer detail widget"): the customer
 * popup on `/app/pipeline/customers` gains an "Active contracts"
 * sub-section. The widget shows the customer's contracts (max 3
 * with a "See all →" link to `/app/customers/contracts?customer=:id`).
 * Clicking a contract row opens the contract detail popup (the
 * same popup as the contracts page, mounted via the shared
 * `installContractPopupRenderer` helper).
 *
 * The tidy test org is tier=corporate (already verified in
 * prod D1). We:
 *   1. Sign in via API
 *   2. Find or create a customer
 *   3. Seed 2 contracts (one active, one expiring in 15d) via
 *      the /api/contracts POST endpoint
 *   4. Reload the customer list — the new contracts widget data
 *      attribute should be present
 *   5. Open the customer popup — the "Active contracts" sub-
 *      section should render the 2 seeded contracts
 *   6. Click a contract row — the contract popup should open
 *   7. Click "See all →" — should navigate to the contracts page
 *      filtered to this customer (?customer=:id)
 *   8. Cleanup: delete the seeded contracts + customer (if
 *      we created it)
 *
 * Nonheadless per author direction (cached env + bfcache).
 *
 * Run from the project root:
 *   node scripts/verify-customer-contracts-widget.cjs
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
const SCREENSHOT_DIR = `/tmp/customer-contracts-${STAMP}`;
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
  console.log('STEP 2: Find or create a customer to attach contracts to');
  const customersResp = await context.request.get(`${BASE}/api/customers`, { failOnStatusCode: false });
  let customerId = null;
  let createdCustomer = false;
  if (customersResp.ok()) {
    const data = await customersResp.json();
    if (data.customers && data.customers.length > 0) {
      customerId = data.customers[0].id;
      console.log(`  using existing customer: ${customerId}`);
    }
  }
  if (!customerId) {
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
    createdCustomer = true;
    console.log(`  created test customer: ${customerId}`);
  }
  if (!customerId) throw new Error('no customer available');

  // Clean up any leftover contracts on this customer from prior
  // verify runs. The PR4.2 verify may have left some cancelled
  // contracts; the API list includes them. We delete (soft-cancel)
  // everything for this customer so the widget count is exactly
  // 2 after seeding.
  console.log('STEP 2b: Clean up any leftover contracts on the test customer');
  const existingContractsResp = await context.request.get(`${BASE}/api/contracts`, { failOnStatusCode: false });
  if (existingContractsResp.ok()) {
    const data = await existingContractsResp.json();
    const leftovers = (data.contracts || []).filter(c => c.customerId === customerId);
    for (const c of leftovers) {
      const del = await context.request.delete(`${BASE}/api/contracts/${c.id}`);
      if (!del.ok()) console.log(`  WARN: failed to delete leftover contract ${c.id}: HTTP ${del.status()}`);
    }
    if (leftovers.length > 0) console.log(`  cleaned up ${leftovers.length} leftover contract(s)`);
  }

  // Seed 2 contracts via the API.
  console.log('STEP 3: Seed 2 contracts (one active, one expiring in 15d)');
  const now = Date.now();
  const day = 24 * 60 * 60 * 1000;
  const c1Resp = await context.request.post(`${BASE}/api/contracts`, {
    data: {
      customerId,
      name: `Active Contract ${STAMP}`,
      startDate: now - 30 * day,
      endDate: now + 90 * day,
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
      endDate: now + 15 * day,
    },
    headers: { 'Content-Type': 'application/json' },
  });
  if (!c2Resp.ok()) {
    const t = await c2Resp.text();
    throw new Error(`create contract 2 failed: ${c2Resp.status()} ${t.slice(0, 200)}`);
  }
  const c2 = await c2Resp.json();
  pass(`seeded 2 contracts: ${c1.contract.id} + ${c2.contract.id}`);

  console.log('STEP 4: Reload the customer list — the contracts data attribute should be on the card');
  await page.goto(`${BASE}/app/customers/list?b=${Date.now()}`, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(1000);
  // Find the customer card with our customerId.
  const card = await page.$(`[data-entity-id="${customerId}"]`);
  if (!card) throw new Error(`customer card not found: ${customerId}`);
  const dataCustomerContracts = await card.getAttribute('data-customer-contracts');
  expect('data-customer-contracts is present on the customer card', !!dataCustomerContracts, 'attribute missing');
  expect('data-customer-contracts contains the 2 seeded contracts',
    dataCustomerContracts.includes(`Active Contract ${STAMP}`) && dataCustomerContracts.includes(`Expiring Soon ${STAMP}`),
    `got: ${dataCustomerContracts?.slice(0, 200)}`);

  console.log('STEP 5: Open the customer popup — the "Active contracts" sub-section should render');
  await page.click(`[data-entity-id="${customerId}"] .prospect-card-link`);
  await page.waitForTimeout(800);
  await page.screenshot({ path: `${SCREENSHOT_DIR}/01-customer-popup.png`, fullPage: true });
  const popup = await page.evaluate((expectedCustomerId) => {
    const card = document.querySelector('.entity-popup-card');
    if (!card) return { visible: false };
    const section = card.querySelector('[data-popup="contracts-section"]');
    const list = card.querySelector('[data-popup="contracts-list"]');
    const empty = card.querySelector('[data-popup="contracts-empty"]');
    const seeAll = card.querySelector('[data-popup="contracts-see-all"]');
    return {
      visible: !document.querySelector('.entity-popup[aria-hidden="false"]')?.hasAttribute('hidden'),
      sectionVisible: section ? !section.hidden : false,
      listVisible: list ? !list.hidden : false,
      listItemCount: list ? list.querySelectorAll('.customer-contract-item').length : 0,
      listItemNames: list ? Array.from(list.querySelectorAll('.customer-contract-name')).map(e => e.textContent) : [],
      listItemStatusPills: list ? Array.from(list.querySelectorAll('.customer-contract-status .status-pill')).map(e => e.textContent) : [],
      emptyVisible: empty ? !empty.hidden : false,
      seeAllVisible: seeAll ? !seeAll.hidden : false,
      seeAllHref: seeAll ? seeAll.getAttribute('href') : null,
    };
  }, customerId);
  expect('customer popup is visible', popup.visible === true, 'popup hidden');
  expect('"Active contracts" section is visible', popup.sectionVisible === true, 'section hidden');
  expect('contract list is visible', popup.listVisible === true, 'list hidden');
  // The widget shows the top 3 contracts (active + cancelled, by
  // created_at DESC). After a fresh seed, the 2 we just created
  // are at the top — older cancelled leftovers from prior verify
  // runs may also appear (we cap at 3). Verify the 2 we just
  // seeded are present; the count may be 2 or 3 depending on
  // leftover history.
  expect('list includes the 2 seeded contract names',
    popup.listItemNames.some(n => n.includes(`Active Contract ${STAMP}`)) && popup.listItemNames.some(n => n.includes(`Expiring Soon ${STAMP}`)),
    `got: ${JSON.stringify(popup.listItemNames)}`);
  expect('list has at most 3 items (per the widget cap)', popup.listItemCount <= 3, `got ${popup.listItemCount}`);
  expect('each row has a status pill', popup.listItemStatusPills.length === popup.listItemCount, `got ${popup.listItemStatusPills.length} pills for ${popup.listItemCount} rows`);
  expect('"See all →" link is visible', popup.seeAllVisible === true, 'see all hidden');
  expect('"See all →" link points to /app/customers/contracts?customer=:id',
    popup.seeAllHref && popup.seeAllHref.startsWith('/app/customers/contracts?customer='),
    `got: ${popup.seeAllHref}`);

  console.log('STEP 6: Click a contract row — the contract popup should open');
  // Click the first contract row.
  await page.click('.customer-contract-item');
  await page.waitForTimeout(800);
  await page.screenshot({ path: `${SCREENSHOT_DIR}/02-contract-popup.png`, fullPage: true });
  const contractPopup = await page.evaluate(() => {
    const p = document.getElementById('contractPopup');
    if (!p) return { visible: false };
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
  expect('contract popup is visible', contractPopup.visible === true, 'popup hidden');
  expect('contract popup title is one of the seeded contracts',
    contractPopup.title && (contractPopup.title.includes(`Active Contract ${STAMP}`) || contractPopup.title.includes(`Expiring Soon ${STAMP}`)),
    `got: ${contractPopup.title}`);
  expect('contract popup has the Name field', contractPopup.hasName === true, 'no name field');
  expect('contract popup has the Start date field', contractPopup.hasStartDate === true, 'no start date');
  expect('contract popup has the End date field', contractPopup.hasEndDate === true, 'no end date');
  expect('contract popup has the Generate renewal proposal button', contractPopup.hasRenewalBtn === true, 'no renewal button');
  expect('contract popup has the Cancel contract button', contractPopup.hasCancelBtn === true, 'no cancel button');

  // Close the contract popup. The customer popup is also open
  // (it's behind the contract popup), so we must scope the close
  // click to the contract popup (#contractPopup) only.
  await page.click('#contractPopup > .entity-popup-card > button.entity-popup-close');
  await page.waitForTimeout(500);

  console.log('STEP 7: Click "See all →" — should navigate to the contracts page filtered to this customer');
  await Promise.all([
    page.waitForNavigation({ waitUntil: 'domcontentloaded' }),
    page.click('[data-popup="contracts-see-all"]'),
  ]);
  await page.waitForTimeout(500);
  await page.screenshot({ path: `${SCREENSHOT_DIR}/03-contracts-page-filtered.png`, fullPage: true });
  const url = page.url();
  expect('after See all, URL contains ?customer=:id', url.includes(`customer=${customerId}`), `url=${url}`);
  // The contracts page should show the "Showing contracts for" banner.
  const filteredBannerHtml = await page.content();
  expect('contracts page shows the "Showing contracts for" banner', filteredBannerHtml.includes('Showing contracts for'), 'no banner');
  // The 2 seeded contracts should be visible.
  expect('filtered contracts page shows seeded contract 1', filteredBannerHtml.includes(`Active Contract ${STAMP}`), 'contract 1 not found');
  expect('filtered contracts page shows seeded contract 2', filteredBannerHtml.includes(`Expiring Soon ${STAMP}`), 'contract 2 not found');

  console.log('STEP 8: Cleanup — delete the seeded contracts + customer');
  const del1 = await context.request.delete(`${BASE}/api/contracts/${c1.contract.id}`);
  const del2 = await context.request.delete(`${BASE}/api/contracts/${c2.contract.id}`);
  expect('delete contract 1 (soft cancel) ok', del1.ok(), `got ${del1.status()}`);
  expect('delete contract 2 (soft cancel) ok', del2.ok(), `got ${del2.status()}`);
  if (createdCustomer) {
    const delCust = await context.request.delete(`${BASE}/api/customers/${customerId}`);
    expect('delete test customer ok', delCust.ok(), `got ${delCust.status()}`);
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
    console.log('\nAll customer contracts widget checks passed.');
  }
})().catch(e => { console.error('FATAL:', e); process.exit(1); });
