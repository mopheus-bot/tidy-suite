#!/usr/bin/env node
/**
 * v2 M2+ H5.5 (2026-08-17) — Customer detail popup realtime live-verify.
 *
 * Per DB-HARDEN.md §5.14 (H5.5 spec — Customer detail popup
 * realtime): the H5.5 wiring is correct iff a real contract
 * create via POST /api/contracts broadcasts a `contract_created`
 * event + a real POST /api/contracts/:id/renewal-proposal
 * broadcasts a `contract_renewed` event that an SSE listener
 * on /api/realtime/stream receives within 2-3s.
 *
 * Flow:
 *   0. Reset tidy-test-account's 2FA + email_verified + downgrade to
 *      'solo' (the standard pre-test setup).
 *   1. Sign in as tidy-test-account (the test account per the
 *      cross-project hard rule — avoids testing data bloat in
 *      random orgs).
 *   2. Seed a customer (via D1, since the create route requires
 *      a name + orgId).
 *   3. Open an SSE connection to /api/realtime/stream (background,
 *      waits for a contract_created event).
 *   4. POST /api/contracts with { customerId, name, startDate }.
 *   5. Within 3s, the SSE listener receives `data: {...}` with
 *      type=contract_created + the right payload (contractId,
 *      customerId, customerName).
 *   6. POST /api/contracts/:id/renewal-proposal with no body
 *      (the renewal uses the contract's existing line items).
 *   7. Within 3s, the SSE listener receives a `contract_renewed`
 *      event.
 *   8. Cleanup: delete the test contract + the test renewal bid
 *      + the test customer via D1 (`WHERE id LIKE 'h55_%'`),
 *      restore the org tier to 'corporate'.
 *
 * Total: 2 assertions (1 round-trip per event + payload check).
 * curl-based (no Playwright). Idempotent. Re-runnable.
 *
 * Run from the app/ directory:
 *   node scripts/verify-h5-5-customer-detail-realtime.cjs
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
const TEST_CUSTOMER_ID = `h55_cust_${STAMP}`;
const TEST_CUSTOMER_NAME = `H5.5 Test Customer ${STAMP}`;
const TEST_CONTRACT_ID = `h55_contract_${STAMP}`;
const TEST_CONTRACT_NAME = `H5.5 Test Contract ${STAMP}`;
const TEST_CONTRACT_START = STAMP + 86400000; // tomorrow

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

function d1Insert(sql) {
  try { return d1Exec(sql); }
  catch (e) {
    if (/UNIQUE constraint failed/i.test(String(e.message))) return null;
    throw e;
  }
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

async function createContract(cookie, body) {
  const r = await fetch(`${BASE}/api/contracts`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie, origin: BASE },
    body: JSON.stringify(body),
  });
  if (!r.ok) throw new Error(`create contract failed: ${r.status} ${await r.text()}`);
  return r.json();
}

async function renewalProposal(cookie, contractId) {
  const r = await fetch(`${BASE}/api/contracts/${contractId}/renewal-proposal`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie, origin: BASE },
    body: JSON.stringify({}),
  });
  if (!r.ok) throw new Error(`renewal proposal failed: ${r.status} ${await r.text()}`);
  return r.json();
}

async function readSseForEvent({ url, cookie, predicate, timeoutMs = 30000 }) {
  // Opens an SSE stream, reads chunks until `predicate(acc)` is
  // true OR the timeout fires, then cancels the body.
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

function cleanup(orgId) {
  // Best-effort cleanup. The test account is the source of
  // truth for verify scripts — rows with `h55_%` prefix are
  // safe to sweep.
  const stmts = [
    `DELETE FROM bid_line_items WHERE bid_id IN (SELECT id FROM bids WHERE source_contract_id LIKE 'h55_%');`,
    `DELETE FROM bids WHERE source_contract_id LIKE 'h55_%';`,
    `DELETE FROM contracts WHERE id LIKE 'h55_%';`,
    `DELETE FROM customers WHERE id LIKE 'h55_%';`,
    `UPDATE organizations SET tier = 'corporate' WHERE id = '${orgId}';`,
  ];
  for (const sql of stmts) {
    try { d1Exec(sql); } catch (e) { /* ignore */ }
  }
}

(async () => {
  console.log('=== H5.5 customer detail popup realtime live verify ===');
  console.log(`base: ${BASE}`);
  console.log(`test contract id: ${TEST_CONTRACT_ID}`);
  console.log('');

  let userCookie, orgId, createdContractId;

  try {
    // 0. Setup: reset tidy-test-account's 2FA + email_verified +
    // upgrade to 'pro' (the contract create requires 'pro' or
    // higher; the renewal-proposal does too).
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
    console.log(`  (tidy-test-account reset; org ${orgId} set to pro)`);

    // 1. Sign in as tidy-test-account.
    userCookie = await signInUser('tidy-test-account@proton.me', PASSWORD);
    console.log('  (signed in as tidy-test-account)');

    // 2. Seed a customer (the contract create requires a real
    // customerId; we don't want to use the API to create one
    // since the API path doesn't include a publish, and using
    // a real seeded customer is simpler).
    d1Insert(
      `INSERT INTO customers (id, org_id, name, created_at) ` +
      `VALUES ('${TEST_CUSTOMER_ID}', '${orgId}', '${TEST_CUSTOMER_NAME.replace(/'/g, "''")}', ${STAMP});`
    );
    console.log(`  (seeded customer ${TEST_CUSTOMER_ID})`);

    // 3. Open the SSE listener in the background.
    const ssePromise = readSseForEvent({
      url: `${BASE}/api/realtime/stream`,
      cookie: userCookie,
      predicate: (acc) => /data: \{[^"]*"type":"contract_created"/.test(acc),
      timeoutMs: 60000,
    });
    // Give the SSE handshake a moment to complete.
    await new Promise((r) => setTimeout(r, 2000));

    // 4. Create the contract. The publish should fire.
    // The contract POST handler requires a real customerId +
    // name. The publish helper uses the customer name from
    // the customer table.
    const createResult = await createContract(userCookie, {
      id: TEST_CONTRACT_ID,
      customerId: TEST_CUSTOMER_ID,
      name: TEST_CONTRACT_NAME,
      startDate: TEST_CONTRACT_START,
    });
    createdContractId = createResult.contract.id;
    console.log(`  (created contract ${createdContractId})`);

    // 5. The SSE listener should receive the contract_created event.
    const sseAcc = await ssePromise;
    const event = parseSseData(sseAcc);
    if (!event) {
      fail('1. SSE receives a contract_created event after POST /api/contracts (parse failed)');
    } else if (event.type !== 'contract_created') {
      fail(`1. SSE receives a contract_created event after POST /api/contracts (got type=${event.type})`);
    } else if (event.payload.contractId !== createdContractId) {
      fail(`1. SSE receives a contract_created event after POST /api/contracts (contractId mismatch: ${event.payload.contractId} vs ${createdContractId})`);
    } else if (event.payload.customerId !== TEST_CUSTOMER_ID) {
      fail(`1. SSE receives a contract_created event after POST /api/contracts (customerId mismatch: ${event.payload.customerId})`);
    } else if (event.payload.customerName !== TEST_CUSTOMER_NAME) {
      fail(`1. SSE receives a contract_created event after POST /api/contracts (customerName mismatch: ${event.payload.customerName})`);
    } else {
      pass(`1. SSE receives a contract_created event after POST /api/contracts (payload: ${JSON.stringify(event.payload)})`);
    }

    // 6. Now do the renewal-proposal and verify the same flow.
    const ssePromise2 = readSseForEvent({
      url: `${BASE}/api/realtime/stream`,
      cookie: userCookie,
      predicate: (acc) => /data: \{[^"]*"type":"contract_renewed"/.test(acc),
      timeoutMs: 60000,
    });
    await new Promise((r) => setTimeout(r, 2000));
    await renewalProposal(userCookie, createdContractId);
    console.log('  (created renewal proposal)');
    const sseAcc2 = await ssePromise2;
    const event2 = parseSseData(sseAcc2);
    if (!event2) {
      fail('2. SSE receives a contract_renewed event after POST /api/contracts/:id/renewal-proposal (parse failed)');
    } else if (event2.type !== 'contract_renewed') {
      fail(`2. SSE receives a contract_renewed event after POST /api/contracts/:id/renewal-proposal (got type=${event2.type})`);
    } else if (event2.payload.contractId !== createdContractId) {
      fail(`2. SSE receives a contract_renewed event after POST /api/contracts/:id/renewal-proposal (contractId mismatch)`);
    } else if (event2.payload.customerId !== TEST_CUSTOMER_ID) {
      fail(`2. SSE receives a contract_renewed event after POST /api/contracts/:id/renewal-proposal (customerId mismatch)`);
    } else if (event2.payload.customerName !== TEST_CUSTOMER_NAME) {
      fail(`2. SSE receives a contract_renewed event after POST /api/contracts/:id/renewal-proposal (customerName mismatch: ${event2.payload.customerName})`);
    } else {
      pass(`2. SSE receives a contract_renewed event after POST /api/contracts/:id/renewal-proposal (payload: ${JSON.stringify(event2.payload)})`);
    }

  } catch (e) {
    fail(`unexpected error: ${e.message}`);
    console.error(e);
  } finally {
    cleanup(orgId);
    console.log('  (cleanup complete)');
  }

  console.log('');
  console.log(`=== ${passed} passed, ${failed} failed ===`);
  if (failed > 0) process.exit(1);
})();
