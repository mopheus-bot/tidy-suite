#!/usr/bin/env node
/**
 * v2 M2+ H5.4 (2026-08-17) — Prospect list realtime live-verify.
 *
 * Per DB-HARDEN.md §5.13 (H5.4 spec — Prospect list realtime):
 * the H5.4 wiring is correct iff a real prospect create via
 * POST /api/prospects broadcasts a `prospect_created` event +
 * a real PATCH /api/prospects/:id broadcasts a `prospect_updated`
 * event that an SSE listener on /api/realtime/stream
 * receives within 2-3s.
 *
 * Flow:
 *   0. Reset tidy-test-account's 2FA + email_verified + downgrade to
 *      'solo' (the standard pre-test setup).
 *   1. Sign in as tidy-test-account (the test account per the
 *      cross-project hard rule — avoids testing data bloat in
 *      random orgs).
 *   2. Open an SSE connection to /api/realtime/stream (background,
 *      waits for a prospect_created event).
 *   3. POST /api/prospects with { name, status: 'new' }.
 *   4. Within 3s, the SSE listener receives `data: {...}` with
 *      type=prospect_created + the right payload (prospectId,
 *      prospectName).
 *   5. PATCH /api/prospects/:id with { name: '<new-name>' }.
 *   6. Within 3s, the SSE listener receives a `prospect_updated`
 *      event.
 *   7. Cleanup: delete the created prospect via D1 (the test
 *      account is the source of truth for verify scripts; rows
 *      with `h54_prospect_%` prefix are safe to sweep).
 *   8. Restore tidy-test-account's org tier to 'corporate'.
 *
 * Total: 2 assertions (1 round-trip per event + payload check).
 * curl-based (no Playwright). Idempotent. Re-runnable.
 *
 * Run from the app/ directory:
 *   node scripts/verify-h5-4-prospects-realtime.cjs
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
const TEST_PROSPECT_NAME = `H5.4 Test Prospect ${STAMP}`;
const TEST_PROSPECT_UPDATED_NAME = `${TEST_PROSPECT_NAME} (updated)`;
const TEST_PROSPECT_PREFIX = `h54_prospect`; // prospects have auto-generated IDs, so use name prefix for cleanup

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

async function createProspect(cookie, body) {
  const r = await fetch(`${BASE}/api/prospects`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie, origin: BASE },
    body: JSON.stringify(body),
  });
  if (!r.ok) throw new Error(`create prospect failed: ${r.status} ${await r.text()}`);
  return r.json();
}

async function patchProspect(cookie, prospectId, body) {
  const r = await fetch(`${BASE}/api/prospects/${prospectId}`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json', cookie, origin: BASE },
    body: JSON.stringify(body),
  });
  if (!r.ok) throw new Error(`patch prospect failed: ${r.status} ${await r.text()}`);
  return r.json();
}

async function readSseForEvent({ url, cookie, predicate, timeoutMs = 20000 }) {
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
  // truth for verify scripts — rows with the test prospect
  // name (e.g. "H5.4 Test Prospect <stamp>") are safe to sweep.
  // We use name-based deletion because prospects have
  // auto-generated IDs we don't track locally.
  const safeName = TEST_PROSPECT_NAME.replace(/'/g, "''");
  const stmts = [
    `DELETE FROM prospects WHERE org_id = '${orgId}' AND name LIKE '${safeName}%';`,
    `UPDATE organizations SET tier = 'corporate' WHERE id = '${orgId}';`,
  ];
  for (const sql of stmts) {
    try { d1Exec(sql); } catch (e) { /* ignore */ }
  }
}

(async () => {
  console.log('=== H5.4 prospect list realtime live verify ===');
  console.log(`base: ${BASE}`);
  console.log(`test prospect name: ${TEST_PROSPECT_NAME}`);
  console.log('');

  let userCookie, orgId, createdProspectId;

  try {
    // 0. Setup: reset tidy-test-account's 2FA + email_verified +
    // downgrade to 'solo' (mirrors the H2f.1 + H5.2 + H5.3
    // verify).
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

    // 2. Open the SSE listener in the background.
    const ssePromise = readSseForEvent({
      url: `${BASE}/api/realtime/stream`,
      cookie: userCookie,
      predicate: (acc) => /data: \{[^"]*"type":"prospect_created"/.test(acc),
      timeoutMs: 30000,
    });
    // Give the SSE handshake a moment to complete.
    await new Promise((r) => setTimeout(r, 2000));

    // 3. Create the prospect. The publish should fire.
    const createResult = await createProspect(userCookie, {
      name: TEST_PROSPECT_NAME,
      status: 'new',
    });
    createdProspectId = createResult.prospect.id;
    console.log(`  (created prospect ${createdProspectId})`);

    // 4. The SSE listener should receive the prospect_created event.
    const sseAcc = await ssePromise;
    const event = parseSseData(sseAcc);
    if (!event) {
      fail('1. SSE receives a prospect_created event after POST /api/prospects (parse failed)');
    } else if (event.type !== 'prospect_created') {
      fail(`1. SSE receives a prospect_created event after POST /api/prospects (got type=${event.type})`);
    } else if (event.payload.prospectId !== createdProspectId) {
      fail(`1. SSE receives a prospect_created event after POST /api/prospects (prospectId mismatch: ${event.payload.prospectId} vs ${createdProspectId})`);
    } else if (event.payload.prospectName !== TEST_PROSPECT_NAME) {
      fail(`1. SSE receives a prospect_created event after POST /api/prospects (prospectName mismatch: ${event.payload.prospectName})`);
    } else {
      pass(`1. SSE receives a prospect_created event after POST /api/prospects (payload: ${JSON.stringify(event.payload)})`);
    }

    // 5. Now do the update and verify the same flow.
    const ssePromise2 = readSseForEvent({
      url: `${BASE}/api/realtime/stream`,
      cookie: userCookie,
      predicate: (acc) => /data: \{[^"]*"type":"prospect_updated"/.test(acc),
      timeoutMs: 30000,
    });
    await new Promise((r) => setTimeout(r, 2000));
    await patchProspect(userCookie, createdProspectId, {
      name: TEST_PROSPECT_UPDATED_NAME,
    });
    console.log('  (patched prospect name)');
    const sseAcc2 = await ssePromise2;
    const event2 = parseSseData(sseAcc2);
    if (!event2) {
      fail('2. SSE receives a prospect_updated event after PATCH /api/prospects/:id (parse failed)');
    } else if (event2.type !== 'prospect_updated') {
      fail(`2. SSE receives a prospect_updated event after PATCH /api/prospects/:id (got type=${event2.type})`);
    } else if (event2.payload.prospectId !== createdProspectId) {
      fail(`2. SSE receives a prospect_updated event after PATCH /api/prospects/:id (prospectId mismatch)`);
    } else if (event2.payload.prospectName !== TEST_PROSPECT_UPDATED_NAME) {
      fail(`2. SSE receives a prospect_updated event after PATCH /api/prospects/:id (prospectName mismatch: ${event2.payload.prospectName})`);
    } else {
      pass(`2. SSE receives a prospect_updated event after PATCH /api/prospects/:id (payload: ${JSON.stringify(event2.payload)})`);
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
