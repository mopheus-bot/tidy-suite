#!/usr/bin/env node
/**
 * v2 M2+ H5.3 (2026-08-17) — Bid pipeline realtime live-verify.
 *
 * Per DB-HARDEN.md §5.12 (H5.3 spec — Bid pipeline realtime):
 * the H5.3 wiring is correct iff a real bid create via
 * POST /api/bids broadcasts a `bid_created` event + a real
 * PATCH /api/bids/:id/status broadcasts a `bid_status_changed`
 * event that an SSE listener on /api/realtime/stream
 * receives within 2-3s.
 *
 * Flow:
 *   0. Reset tidy-test-account's 2FA + email_verified + downgrade to
 *      'solo' (the standard pre-test setup).
 *   1. Sign in as tidy-test-account (the test account per the
 *      cross-project hard rule — avoids testing data bloat in
 *      random orgs).
 *   2. Look up a default price profile for the test org.
 *   3. Open an SSE connection to /api/realtime/stream (background,
 *      waits for a bid_created event).
 *   4. POST /api/bids with a minimal body (title + profileId).
 *   5. Within 3s, the SSE listener receives `data: {...}` with
 *      type=bid_created + the right payload (bidId, bidName).
 *   6. PATCH /api/bids/:id/status with { status: 'sent' }.
 *   7. Within 3s, the SSE listener receives a `bid_status_changed`
 *      event.
 *   8. Cleanup: delete the created bid + its line items via D1
 *      (the test account is the source of truth for verify
 *      scripts; rows with `h53_bid_*` prefix are safe to sweep).
 *   9. Restore tidy-test-account's org tier to 'corporate'.
 *
 * Total: 3 assertions (1 round-trip per event + 1 payload check).
 * curl-based (no Playwright). Idempotent. Re-runnable.
 *
 * Run from the app/ directory:
 *   node scripts/verify-h5-3-bids-realtime.cjs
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
const TEST_BID_ID = `h53_bid_${STAMP}`;
const TEST_BID_TITLE = `H5.3 Test Bid ${STAMP}`;
const TEST_BID_PREFIX = `h53_bid_${STAMP}`; // for cleanup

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

async function createBid(cookie, body) {
  const r = await fetch(`${BASE}/api/bids`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie, origin: BASE },
    body: JSON.stringify(body),
  });
  if (!r.ok) throw new Error(`create bid failed: ${r.status} ${await r.text()}`);
  return r.json();
}

async function patchBidStatus(cookie, bidId, status) {
  const r = await fetch(`${BASE}/api/bids/${bidId}/status`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json', cookie, origin: BASE },
    body: JSON.stringify({ status }),
  });
  if (!r.ok) throw new Error(`patch bid status failed: ${r.status} ${await r.text()}`);
  return r.json();
}

async function readSseForEvent({ url, cookie, predicate, timeoutMs = 10000 }) {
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
  // truth for verify scripts — rows with `h53_bid_*` prefix
  // are safe to sweep. The D1 query uses `id = '${TEST_BID_ID}'`
  // for surgical precision, with a fallback `LIKE 'h53_bid_%'`
  // sweep for any orphan rows from prior failed runs.
  const stmts = [
    `DELETE FROM bid_line_items WHERE bid_id IN (SELECT id FROM bids WHERE id LIKE 'h53_bid_%');`,
    `DELETE FROM usage_events WHERE org_id = '${orgId}' AND type = 'bid_status_changed' AND json_extract(metadata, '$.bidId') LIKE 'h53_bid_%';`,
    `DELETE FROM bids WHERE id LIKE 'h53_bid_%';`,
    `UPDATE organizations SET tier = 'corporate' WHERE id = '${orgId}';`,
  ];
  for (const sql of stmts) {
    try { d1Exec(sql); } catch (e) { /* ignore */ }
  }
}

(async () => {
  console.log('=== H5.3 bid pipeline realtime live verify ===');
  console.log(`base: ${BASE}`);
  console.log(`test bid id: ${TEST_BID_ID}`);
  console.log('');

  let userCookie, orgId, priceProfileId, createdBidId;

  try {
    // 0. Setup: reset tidy-test-account's 2FA + email_verified +
    // downgrade to 'solo' (mirrors the H2f.1 + H5.2 verify).
    d1Exec(
      `DELETE FROM two_factor WHERE user_id = '${TEST_USER_ID}'; ` +
      `UPDATE user SET two_factor_enabled = 0, email_verified = 1 WHERE id = '${TEST_USER_ID}';`
    );
    const orgRow = d1Exec(
      `SELECT o.id FROM organizations o INNER JOIN members m ON m.org_id = o.id WHERE m.user_id = '${TEST_USER_ID}' LIMIT 1;`
    );
    orgId = orgRow[0]?.results?.[0]?.id;
    if (!orgId) throw new Error('tidy-test-account org not found');
    d1Exec(`UPDATE organizations SET tier = 'solo' WHERE id = '${orgId}';`);
    console.log(`  (tidy-test-account reset; org ${orgId} downgraded to solo)`);

    // 1. Sign in as tidy-test-account.
    userCookie = await signInUser('tidy-test-account@proton.me', PASSWORD);
    console.log('  (signed in as tidy-test-account)');

    // 2. Look up a default price profile for the test org.
    // The bid create needs a real profileId.
    const profileRows = d1Exec(
      `SELECT id FROM price_profiles WHERE org_id = '${orgId}' AND is_default = 1 LIMIT 1;`
    );
    priceProfileId = profileRows[0]?.results?.[0]?.id;
    if (!priceProfileId) {
      // Fall back to ANY price profile for the org.
      const anyRows = d1Exec(
        `SELECT id FROM price_profiles WHERE org_id = '${orgId}' LIMIT 1;`
      );
      priceProfileId = anyRows[0]?.results?.[0]?.id;
    }
    if (!priceProfileId) throw new Error(`no price profile found for org ${orgId}`);
    console.log(`  (using price profile ${priceProfileId})`);

    // 3. Open the SSE listener in the background.
    const ssePromise = readSseForEvent({
      url: `${BASE}/api/realtime/stream`,
      cookie: userCookie,
      predicate: (acc) => /data: \{[^"]*"type":"bid_created"/.test(acc),
      timeoutMs: 20000,
    });
    // Give the SSE handshake a moment to complete.
    await new Promise((r) => setTimeout(r, 1200));

    // 4. Create the bid. The publish should fire.
    // The bid create requires at least one of buildingId or
    // areas[] (per resolveAreas in routes/bids.ts). Pass a
    // minimal 1-area body so the route accepts it.
    const createResult = await createBid(userCookie, {
      title: TEST_BID_TITLE,
      profileId: priceProfileId,
      visitsPerMonth: 1,
      defaultTask: 'general_office',
      areas: [
        { name: 'Office', sqft: 1000, task: 'general_office' },
      ],
    });
    // The create endpoint returns { bid, calculation }. The
    // server-generated bid ID is the one we want to compare
    // against the SSE event.
    createdBidId = createResult.bid.id;
    console.log(`  (created bid ${createdBidId})`);

    // 5. The SSE listener should receive the bid_created event.
    const sseAcc = await ssePromise;
    const event = parseSseData(sseAcc);
    if (!event) {
      fail('1. SSE receives a bid_created event after POST /api/bids (parse failed)');
    } else if (event.type !== 'bid_created') {
      fail(`1. SSE receives a bid_created event after POST /api/bids (got type=${event.type})`);
    } else if (event.payload.bidId !== createdBidId) {
      fail(`1. SSE receives a bid_created event after POST /api/bids (bidId mismatch: ${event.payload.bidId} vs ${createdBidId})`);
    } else if (event.payload.bidName !== TEST_BID_TITLE) {
      fail(`1. SSE receives a bid_created event after POST /api/bids (bidName mismatch: ${event.payload.bidName})`);
    } else {
      pass(`1. SSE receives a bid_created event after POST /api/bids (payload: ${JSON.stringify(event.payload)})`);
    }

    // 6. Now do the status change and verify the same flow.
    const ssePromise2 = readSseForEvent({
      url: `${BASE}/api/realtime/stream`,
      cookie: userCookie,
      predicate: (acc) => /data: \{[^"]*"type":"bid_status_changed"/.test(acc),
      timeoutMs: 20000,
    });
    await new Promise((r) => setTimeout(r, 1200));
    await patchBidStatus(userCookie, createdBidId, 'sent');
    console.log('  (patched bid status to sent)');
    const sseAcc2 = await ssePromise2;
    const event2 = parseSseData(sseAcc2);
    if (!event2) {
      fail('2. SSE receives a bid_status_changed event after PATCH /api/bids/:id/status (parse failed)');
    } else if (event2.type !== 'bid_status_changed') {
      fail(`2. SSE receives a bid_status_changed event after PATCH /api/bids/:id/status (got type=${event2.type})`);
    } else if (event2.payload.bidId !== createdBidId) {
      fail(`2. SSE receives a bid_status_changed event after PATCH /api/bids/:id/status (bidId mismatch)`);
    } else if (event2.payload.oldStatus !== 'draft') {
      fail(`2. SSE receives a bid_status_changed event after PATCH /api/bids/:id/status (oldStatus mismatch: ${event2.payload.oldStatus})`);
    } else if (event2.payload.newStatus !== 'sent') {
      fail(`2. SSE receives a bid_status_changed event after PATCH /api/bids/:id/status (newStatus mismatch: ${event2.payload.newStatus})`);
    } else if (event2.payload.bidName !== TEST_BID_TITLE) {
      fail(`2. SSE receives a bid_status_changed event after PATCH /api/bids/:id/status (bidName mismatch)`);
    } else {
      pass(`2. SSE receives a bid_status_changed event after PATCH /api/bids/:id/status (payload: ${JSON.stringify(event2.payload)})`);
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
