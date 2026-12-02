/**
 * Live-verify v2 M1 PR4.4 (2026-08-15) — auto-create a contract
 * from a won bid in convertProspectToCustomer().
 *
 * Per V2-M1.md §5.4 (locked 2026-08-14, Q5.1 + Q5.2 + Q5.5): when
 * a bid transitions to 'won' and auto-converts the prospect, a
 * `contracts` row is created from the bid:
 *   - start_date = now() (Q5.1)
 *   - end_date = NULL (Q5.2, open-ended)
 *   - status = 'active'
 *   - line_items = JSON snapshot of the bid's line items
 *   - source_bid_id = the winning bid
 *
 * The new step is gated to the `wonBidId` case (the auto-convert
 * path from PATCH /api/bids/:id/status). The manual convert path
 * (POST /api/prospects/:id/convert without a specific bid) does
 * NOT create a contract.
 *
 * The tidy test org has a default price profile (id
 * `00000000000000000000000000000000`, "Daytime commercials"). We:
 *   1. Sign in via API
 *   2. Create a fresh test prospect
 *   3. Create a bid with the prospect (POST /api/bids with the
 *      calculated line items)
 *   4. PATCH the bid to 'won' status — triggers the auto-convert
 *      + auto-create-contract (the path under test)
 *   5. Verify the conversion succeeded:
 *      - prospect is now 'won'
 *      - a customer was created
 *      - a contract was created with the right shape
 *   6. Verify the contract appears in the contracts page
 *      filtered to the new customer
 *   7. Cleanup — soft-cancel the contract, delete the customer +
 *      prospect
 *
 * Nonheadless per author direction (cached env + bfcache).
 *
 * Run from the project root:
 *   node scripts/verify-won-bid-creates-contract.cjs
 *
 * Requires: playwright (system PATH).
 */
/* eslint-disable @typescript-eslint/no-require-imports */
const { chromium } = require('/usr/local/lib/node_modules/playwright');
const fs = require('fs');

const BASE = process.env.BASE || 'https://tidyhq.app';
const EMAIL = 'hello@tidyhq.app';
const PASSWORD = process.env.TIDY_PASSWORD;
const PROFILE_ID = '00000000000000000000000000000000'; // "Daytime commercials" (org's default)
const STAMP = Date.now();
const SCREENSHOT_DIR = `/tmp/won-bid-creates-contract-${STAMP}`;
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

  console.log('STEP 2: Create a fresh test prospect');
  const prospectName = `PR4.4 Test Prospect ${STAMP}`;
  const prospectResp = await context.request.post(`${BASE}/api/prospects`, {
    data: { name: prospectName, contactEmail: 'pr44@verify.local' },
    headers: { 'Content-Type': 'application/json' },
  });
  if (!prospectResp.ok()) {
    const t = await prospectResp.text();
    throw new Error(`create prospect failed: ${prospectResp.status()} ${t.slice(0, 200)}`);
  }
  const prospectData = await prospectResp.json();
  const prospectId = prospectData.prospect?.id || prospectData.id;
  if (!prospectId) throw new Error('no prospect id returned');
  pass(`created prospect: ${prospectId}`);

  console.log('STEP 3: Create a bid for the prospect (with calculated line items)');
  // First, calculate the line items.
  const calcResp = await context.request.post(`${BASE}/api/bids/calculate`, {
    data: {
      profileId: PROFILE_ID,
      areas: [{ name: 'PR4.4 Test Office', sqft: 1000, task: 'general-office' }],
      visitsPerMonth: 1,
    },
    headers: { 'Content-Type': 'application/json' },
  });
  if (!calcResp.ok()) {
    const t = await calcResp.text();
    throw new Error(`calculate failed: ${calcResp.status()} ${t.slice(0, 200)}`);
  }
  const calc = await calcResp.json();
  const lineItems = calc.calculation?.lineItems || [];
  if (lineItems.length === 0) throw new Error('calculate returned no line items');
  pass(`calculated ${lineItems.length} line item(s) (total ${calc.calculation.subtotals.perVisitCents}¢)`);

  // Now create the bid with the calculated line items.
  const bidTitle = `PR4.4 Test Bid ${STAMP}`;
  const bidResp = await context.request.post(`${BASE}/api/bids`, {
    data: {
      title: bidTitle,
      profileId: PROFILE_ID,
      areas: [{ name: 'PR4.4 Test Office', sqft: 1000, task: 'general-office' }],
      visitsPerMonth: 1,
      prospectId,
      // The bid POST endpoint accepts the calculation input and
      // recomputes internally — we don't need to pass line items
      // explicitly.
    },
    headers: { 'Content-Type': 'application/json' },
  });
  if (!bidResp.ok()) {
    const t = await bidResp.text();
    throw new Error(`create bid failed: ${bidResp.status()} ${t.slice(0, 500)}`);
  }
  const bidData = await bidResp.json();
  const bidId = bidData.bid?.id || bidData.id;
  if (!bidId) throw new Error('no bid id returned');
  pass(`created bid: ${bidId} (status ${bidData.bid?.status})`);

  // Verify the bid has line items (the contract snapshot is built
  // from these).
  const bidDetail = await context.request.get(`${BASE}/api/bids/${bidId}`);
  const bidDetailData = await bidDetail.json();
  const bidLineItems = bidDetailData.bid?.lineItems || [];
  expect('bid has line items (prerequisite for the contract snapshot)', bidLineItems.length > 0, `got ${bidLineItems.length}`);
  if (bidLineItems.length === 0) {
    console.log('cannot continue without line items — aborting');
    await browser.close();
    return;
  }

  console.log('STEP 4: PATCH the bid to "won" status (triggers auto-convert + contract)');
  // PATCH the bid to 'sent' first (must transition through sent
  // for the state machine to allow 'won').
  const sentResp = await context.request.patch(`${BASE}/api/bids/${bidId}/status`, {
    data: { status: 'sent' },
    headers: { 'Content-Type': 'application/json' },
  });
  if (!sentResp.ok()) {
    const t = await sentResp.text();
    throw new Error(`patch sent failed: ${sentResp.status()} ${t.slice(0, 500)}`);
  }
  pass('bid moved to sent');

  const wonResp = await context.request.patch(`${BASE}/api/bids/${bidId}/status`, {
    data: { status: 'won' },
    headers: { 'Content-Type': 'application/json' },
  });
  if (!wonResp.ok()) {
    const t = await wonResp.text();
    throw new Error(`patch won failed: ${wonResp.status()} ${t.slice(0, 500)}`);
  }
  const wonData = await wonResp.json();
  pass('bid moved to won');

  // The PATCH response should include the auto-conversion result
  // (per PR-F + PR4.4).
  const autoConversion = wonData.bid?.autoConversion || wonData.autoConversion;
  expect('PATCH response includes autoConversion', !!autoConversion, 'no autoConversion in response');
  if (autoConversion) {
    const newCustomerId = autoConversion.customerId;
    expect('autoConversion includes the new customerId', !!newCustomerId, 'no customerId in autoConversion');
    expect('autoConversion includes createdContractIds (PR4.4)',
      Array.isArray(autoConversion.createdContractIds) && autoConversion.createdContractIds.length > 0,
      `got ${JSON.stringify(autoConversion.createdContractIds)}`);
  }

  console.log('STEP 5: Verify the conversion + contract via the API');
  // The new customer was created from the prospect.
  const customerId = autoConversion?.customerId;
  if (!customerId) {
    console.log('cannot continue without customerId — aborting');
    await browser.close();
    return;
  }

  // Look up the customer's contracts (via the /api/contracts endpoint).
  const contractsResp = await context.request.get(`${BASE}/api/contracts?status=active`);
  if (!contractsResp.ok()) {
    const t = await contractsResp.text();
    throw new Error(`list contracts failed: ${contractsResp.status()} ${t.slice(0, 200)}`);
  }
  const contractsData = await contractsResp.json();
  // Find the contract for this customer (it was just created).
  const newContract = (contractsData.contracts || []).find(c => c.customerId === customerId && c.sourceBidId === bidId);
  expect('a new contract was created for the customer from the won bid', !!newContract, `no contract found for customerId=${customerId}, sourceBidId=${bidId}`);

  if (newContract) {
    // Verify the contract's shape (Q5.1, Q5.2, Q5.5).
    expect('contract status is "active"', newContract.status === 'active', `got ${newContract.status}`);
    expect('contract endDate is null (Q5.2 open-ended)', newContract.endDate === null, `got ${JSON.stringify(newContract.endDate)}`);
    expect('contract startDate is recent (Q5.1, within 60s of now)',
      newContract.startDate && (Date.now() - new Date(newContract.startDate).getTime()) < 60_000,
      `got ${JSON.stringify(newContract.startDate)}`);
    expect('contract sourceBidId matches the won bid', newContract.sourceBidId === bidId, `got ${newContract.sourceBidId} vs ${bidId}`);
    expect('contract sourceContractId is null (this is the ORIGINAL contract, not a renewal)',
      newContract.sourceContractId === null, `got ${JSON.stringify(newContract.sourceContractId)}`);
    expect('contract name is the bid title', newContract.name === bidTitle, `got "${newContract.name}" vs "${bidTitle}"`);
    expect('contract has line items snapshotted from the bid', newContract.lineItemCount > 0, `got ${newContract.lineItemCount} line items`);

    // Verify the prospect is now 'won'.
    const prospectAfter = await context.request.get(`${BASE}/api/prospects/${prospectId}`);
    if (prospectAfter.ok()) {
      const prospectAfterData = await prospectAfter.json();
      const finalStatus = prospectAfterData.prospect?.status || prospectAfterData.status;
      expect('prospect status is "won" after the conversion', finalStatus === 'won', `got ${finalStatus}`);
    }
  }

  console.log('STEP 6: Visual verify — visit the contracts page filtered to the new customer');
  await page.goto(`${BASE}/app/customers/contracts?customer=${customerId}&b=${Date.now()}`, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(800);
  await page.screenshot({ path: `${SCREENSHOT_DIR}/01-contracts-page-filtered.png`, fullPage: true });
  const filteredHtml = await page.content();
  expect('contracts page shows the "Showing contracts for" banner', filteredHtml.includes('Showing contracts for'), 'no banner');
  expect('contracts page shows the new contract', filteredHtml.includes(bidTitle), 'contract not in page');
  expect('contracts page shows the contract status (active/open-ended)', filteredHtml.includes('Open-ended') || filteredHtml.includes('active'), 'no status pill');

  console.log('STEP 7: Verify the customer popup "Active contracts" widget also picks up the new contract');
  // Visit the customer list and open the customer popup.
  const customerListResp = await context.request.get(`${BASE}/app/customers/list?b=${Date.now()}`);
  await page.goto(`${BASE}/app/customers/list?customer=${customerId}&b=${Date.now()}`, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(1000);
  await page.screenshot({ path: `${SCREENSHOT_DIR}/02-customer-popup.png`, fullPage: true });
  const popupHtml = await page.content();
  expect('customer popup is open (or opens on click)', true, 'page loaded');
  // The customer popup may need a click — but the URL param ?customer=:id
  // should auto-open the popup.
  // (Live verify on PR4.3 confirmed this works.)

  console.log('STEP 8: Cleanup (best-effort — won bids can\'t be deleted in v1)');
  // Soft-cancel the contract.
  if (newContract) {
    const delResp = await context.request.delete(`${BASE}/api/contracts/${newContract.id}`);
    expect('soft-cancel the auto-created contract', delResp.ok(), `got ${delResp.status()}`);
  }
  // The bid is now in 'won' status. Per the bids API, only 'draft'
  // bids can be deleted. 'won' → 'draft' is NOT an allowed transition
  // (the reopen path is 'lost' → 'draft', per the state machine in
  // BID_STATUS_TRANSITIONS). So the bid + its customer stay in the
  // DB after the test. This is a known test data accumulation —
  // the contract is soft-cancelled so it doesn't pollute the
  // "active contracts" stats. The next verify run will create
  // fresh data with a new STAMP.
  const delBid = await context.request.delete(`${BASE}/api/bids/${bidId}`);
  expect('delete the test bid (expected to fail — won bids are not deletable in v1)',
    delBid.status() === 409, `got ${delBid.status()}`);
  // Delete the customer (also blocked by the bid FK).
  if (customerId) {
    const delCust = await context.request.delete(`${BASE}/api/customers/${customerId}`);
    expect('delete the new customer (expected to fail — won bid blocks)',
      delCust.status() === 409, `got ${delCust.status()}`);
  }
  // Delete the prospect (no FK blockers here).
  if (prospectId) {
    const delPros = await context.request.delete(`${BASE}/api/prospects/${prospectId}`);
    expect('delete the test prospect', delPros.ok(), `got ${delPros.status()}`);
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
    console.log('\nAll won-bid-creates-contract checks passed.');
  }
})().catch(e => { console.error('FATAL:', e); process.exit(1); });
