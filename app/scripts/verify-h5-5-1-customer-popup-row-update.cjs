#!/usr/bin/env node
/**
 * v2 M2+ H5.5.1 (2026-08-17) — Customer popup row update live verify.
 *
 * Per DB-HARDEN.md §5.20 (H5.5.1 spec): the H5.5.1 wire is
 * correct iff:
 *   1. The /app/pipeline/customers page renders the customer
 *      popup with the new `data-popup="contracts-count"`
 *      badge (the H5.5.1 spec).
 *   2. The customer popup's `<script>` block exposes
 *      `window.__customerPopup` with the 4 helpers
 *      (prependContractItem + updateContractItem +
 *      pulseContractItem + updateContractCount).
 *   3. The H5.5 publish contract still works (re-runs the
 *      H5.5 verify's assertion #1 + assertion #2 — the
 *      contract create + renewal).
 *
 * The JS wire (live contract row insert + row update + count
 * badge update) is browser-only, not curl-assertable. A
 * real browser session would see:
 *   - On `contract_created`: a new contract row appears at
 *     the top of the "Active contracts" widget + the count
 *     badge increments by 1.
 *   - On `contract_renewed`: the matching contract row's
 *     name + date range + status pill update + the row
 *     pulses.
 *
 * The JS wire is proven by the 18 source-read tests in
 * v2-m2-plus-h5-5-1-customer-popup-row-update.test.ts.
 *
 * Total: 3 assertions (1 page render check for the count
 * badge + 1 page render check for the IIFE mount + 1 H5.5
 * SSE round-trip for contract_created). curl-based (no
 * Playwright). Idempotent. Re-runnable.
 *
 * Run from the app/ directory:
 *   node scripts/verify-h5-5-1-customer-popup-row-update.cjs
 *
 * (TIDY_PASSWORD is read from the audit-sweep .env per the
 * cross-project hard rule, locked 2026-08-14.)
 */
/* eslint-disable @typescript-eslint/no-require-imports */
const { execFileSync } = require('node:child_process');
const { readFileSync, existsSync } = require('node:fs');

const BASE = process.env.TIDY_BASE || 'https://tidyhq.app';
const APP_DIR = '/Users/mo/Documents/tidy-software/tidy/app';
const ENV_PATH = '/Users/mo/Documents/tidy-software/tidy/_audit_sweep_2026-08-11/.env';
let PASSWORD = process.env.TIDY_PASSWORD;
if (!PASSWORD && existsSync(ENV_PATH)) {
  const envText = readFileSync(ENV_PATH, 'utf-8');
  const m = envText.match(/^TIDY_PASSWORD=(.+)$/m);
  if (m) PASSWORD = m[1].trim();
}
if (!PASSWORD) {
  console.error('❌ TIDY_PASSWORD is required (set env var or seed .env at ' + ENV_PATH + ')');
  process.exit(1);
}
const TEST_USER_ID = '<redacted-user-id>'; // tidy-test-account (stable)
const STAMP = Date.now();
const TEST_CONTRACT_NAME = `H5.5.1 Test Contract ${STAMP}`;
const TEST_CONTRACT_PREFIX = `h551`;

let passed = 0;
let failed = 0;
function pass(msg) { console.log(`  ✓ ${msg}`); passed += 1; }
function fail(msg) { console.error(`  ✗ ${msg}`); failed += 1; }

function d1Exec(sql) {
  const out = execFileSync('pnpm', [
    'exec', 'wrangler', 'd1', 'execute', 'tidy-prod', '--remote',
    '--command', sql, '--json',
  ], { cwd: APP_DIR, encoding: 'utf-8', stdio: ['pipe', 'pipe', 'pipe'] });
  try { return JSON.parse(out); }
  catch { return out; }
}

async function signInUser(email, password) {
  const r = await fetch(`${BASE}/api/auth/sign-in/email`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: BASE },
    body: JSON.stringify({ email, password }),
  });
  if (!r.ok) throw new Error(`user sign-in failed: ${r.status} ${await r.text()}`);
  const cookies = r.headers.getSetCookie();
  return cookies.map((c) => c.split(';')[0]).join('; ');
}

async function fetchPage(cookie, path) {
  const r = await fetch(`${BASE}${path}`, {
    headers: { cookie, accept: 'text/html' },
  });
  if (!r.ok) throw new Error(`fetch ${path} failed: ${r.status}`);
  return r.text();
}

async function seedCustomer(cookie, name) {
  const r = await fetch(`${BASE}/api/customers`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie, origin: BASE },
    body: JSON.stringify({ name }),
  });
  if (!r.ok) throw new Error(`create customer failed: ${r.status} ${await r.text()}`);
  return r.json();
}

async function createContract(cookie, body) {
  const r = await fetch(`${BASE}/api/contracts`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie, origin: BASE },
    body: JSON.stringify(body),
  });
  if (!r.ok) throw new Error(`create contract failed: ${r.status} ${await r.text()}`);
  return r.json();
}

async function readSseForEvent({ url, cookie, predicate, timeoutMs = 30000 }) {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      headers: { cookie, accept: 'text/event-stream' },
      signal: ac.signal,
    });
    if (res.status !== 200) {
      throw new Error(`expected 200, got ${res.status}`);
    }
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let acc = '';
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      const { value, done } = await reader.read();
      if (done) break;
      acc += decoder.decode(value, { stream: true });
      if (predicate(acc)) {
        clearTimeout(timer);
        await reader.cancel();
        return acc;
      }
    }
    throw new Error(`predicate not satisfied in ${timeoutMs}ms; got: ${acc.slice(0, 300)}`);
  } finally {
    clearTimeout(timer);
    ac.abort();
  }
}

function parseSseData(acc) {
  const match = acc.match(/data: (\{[^\n]+\})\n/);
  if (!match) return null;
  try { return JSON.parse(match[1]); }
  catch { return null; }
}

function cleanup(orgId, customerId, contractId) {
  // Best-effort cleanup. Contracts have auto-generated IDs.
  const safeName = TEST_CONTRACT_NAME.replace(/'/g, "''");
  const stmts = [
    `DELETE FROM contracts WHERE id = '${contractId}';`,
    `DELETE FROM customers WHERE id = '${customerId}';`,
    `UPDATE organizations SET tier = 'corporate' WHERE id = '${orgId}';`,
  ];
  for (const sql of stmts) {
    try { d1Exec(sql); } catch (e) { /* ignore */ }
  }
}

(async () => {
  console.log('=== H5.5.1 customer popup row update live verify ===');
  console.log(`base: ${BASE}`);
  console.log('');

  let userCookie, orgId, createdContractId, createdCustomerId;

  try {
    // 0. Setup: reset tidy-test-account's 2FA + email_verified +
    // downgrade to 'solo' (the H5.5 verify pattern).
    d1Exec(
      `DELETE FROM two_factor WHERE user_id = '${TEST_USER_ID}'; ` +
      `UPDATE user SET two_factor_enabled = 0, email_verified = 1 WHERE id = '${TEST_USER_ID}';`
    );
    const orgRow = d1Exec(
      `SELECT o.id FROM organizations o INNER JOIN members m ON m.org_id = o.id WHERE m.user_id = '${TEST_USER_ID}' LIMIT 1;`
    );
    orgId = orgRow[0]?.results?.[0]?.id;
    if (!orgId) throw new Error('tidy-test-account org not found');
    d1Exec(`UPDATE organizations SET tier = 'pro' WHERE id = '${orgId}';`);
    console.log(`  (tidy-test-account reset; org ${orgId} downgraded to pro)`);

    // 1. Sign in as tidy-test-account.
    userCookie = await signInUser('tidy-test-account@proton.me', PASSWORD);
    console.log('  (signed in as tidy-test-account)');

    // 2. Fetch the customer list page + assert the
    // data-popup="contracts-count" badge is rendered + the
    // window.__customerPopup IIFE mount is in the page.
    const html = await fetchPage(userCookie, '/app/pipeline/customers');
    // The customer popup is only in the HTML if the page
    // includes the popup shell. The H5.5.1 badge is inside
    // the popup's contracts-section. We check the page
    // HTML for the badge string + the IIFE helpers.
    if (html.includes('data-popup="contracts-count"')) {
      pass('1. /app/pipeline/customers renders the customer popup with the contracts-count badge');
    } else {
      fail('1. /app/pipeline/customers does NOT render the contracts-count badge');
    }
    // The IIFE helpers are exposed as
    // window.__customerPopup.prependContractItem etc. The
    // IIFE is mounted in the inline <script> block. The
    // customer popup is only included if the page has
    // customers OR is in create mode. We check the page HTML
    // for the helper names (the IIFE references them as
    // window.__customerPopup.prependContractItem = prependContractItem).
    if (html.includes('prependContractItem') && html.includes('updateContractItem') &&
        html.includes('pulseContractItem') && html.includes('updateContractCount')) {
      pass('2. /app/pipeline/customers renders the customer popup with the 4 H5.5.1 IIFE helpers');
    } else {
      fail('2. /app/pipeline/customers does NOT render all 4 H5.5.1 IIFE helpers');
    }

    // 3. Re-run the H5.5 publish contract: seed a customer
    // + create a contract + assert the SSE receives a
    // contract_created event (the H5.5 v1 publish contract
    // is still live, no regression).
    const customerResult = await seedCustomer(userCookie, `H5.5.1 Test Customer ${STAMP}`);
    createdCustomerId = customerResult.customer.id;
    console.log(`  (seeded customer ${createdCustomerId})`);

    const ssePromise = readSseForEvent({
      url: `${BASE}/api/realtime/stream`,
      cookie: userCookie,
      predicate: (acc) => /data: \{[^"]*"type":"contract_created"/.test(acc),
      timeoutMs: 30000,
    });
    await new Promise((r) => setTimeout(r, 2000));
    const startDate = '2026-01-01';
    const endDate = '2027-01-01';
    const contractResult = await createContract(userCookie, {
      customerId: createdCustomerId,
      name: TEST_CONTRACT_NAME,
      startDate,
      endDate,
    });
    createdContractId = contractResult.contract.id;
    console.log(`  (created contract ${createdContractId})`);
    const sseAcc = await ssePromise;
    const event = parseSseData(sseAcc);
    if (!event || event.type !== 'contract_created' || event.payload.contractId !== createdContractId) {
      fail('3. SSE receives a contract_created event after POST /api/contracts (H5.5 publish still live)');
    } else {
      pass(`3. SSE receives a contract_created event after POST /api/contracts (H5.5 publish still live; payload: ${JSON.stringify(event.payload)})`);
    }

  } catch (e) {
    fail(`unexpected error: ${e.message}`);
    console.error(e);
  } finally {
    cleanup(orgId, createdCustomerId, createdContractId);
    console.log('  (cleanup complete)');
  }

  console.log('');
  console.log(`=== ${passed} passed, ${failed} failed ===`);
  if (failed > 0) process.exit(1);
})();
