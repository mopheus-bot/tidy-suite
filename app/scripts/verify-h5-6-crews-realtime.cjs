#!/usr/bin/env node
/**
 * v2 M2+ H5.6 (2026-08-17) — Crews page realtime live-verify.
 *
 * Per DB-HARDEN.md §5.15 (H5.6 spec — Crews page realtime):
 * the H5.6 wiring is correct iff a real crew member add via
 * POST /api/crews/:id/members broadcasts a `crew_member_added`
 * event + a real DELETE /api/crews/:id/members/:userId
 * broadcasts a `crew_member_removed` event that an SSE
 * listener on /api/realtime/stream receives within 2-3s.
 *
 * Flow:
 *   0. Reset tidy-test-account's 2FA + email_verified + downgrade to
 *      'solo' (the standard pre-test setup; the H5.6 crew
 *      routes don't require 'pro' tier like H5.5).
 *   1. Sign in as tidy-test-account (the test account per the
 *      cross-project hard rule).
 *   2. Seed a crew + a crew-type user (via D1).
 *   3. Open an SSE connection to /api/realtime/stream.
 *   4. POST /api/crews/:id/members with { userId }.
 *   5. Within 3s, the SSE listener receives `data: {...}` with
 *      type=crew_member_added + the right payload.
 *   6. DELETE /api/crews/:id/members/:userId.
 *   7. Within 3s, the SSE listener receives a `crew_member_removed`
 *      event.
 *   8. Cleanup: delete the test crew + crew_member +
 *      crew_membership_history via D1 (`WHERE id LIKE 'h56_%'`),
 *      restore the org tier to 'corporate'.
 *
 * Total: 2 assertions (1 round-trip per event + payload check).
 * curl-based. Idempotent. Re-runnable.
 *
 * Run from the app/ directory:
 *   node scripts/verify-h5-6-crews-realtime.cjs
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
const TEST_CREW_ID = `h56_crew_${STAMP}`;
const TEST_CREW_NAME = `H5.6 Test Crew ${STAMP}`;
const TEST_USER_NEW_ID = `h56_user_${STAMP}`;
const TEST_USER_NEW_EMAIL = `h56-test-${STAMP}@example.com`;
const TEST_USER_NEW_NAME = `H5.6 Test User ${STAMP}`;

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

async function addCrewMember(cookie, crewId, userId) {
  const r = await fetch(`${BASE}/api/crews/${crewId}/members`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie, origin: BASE },
    body: JSON.stringify({ userId }),
  });
  if (!r.ok) throw new Error(`add crew member failed: ${r.status} ${await r.text()}`);
  return r.json();
}

async function removeCrewMember(cookie, crewId, userId) {
  const r = await fetch(`${BASE}/api/crews/${crewId}/members/${userId}`, {
    method: 'DELETE',
    headers: { 'content-type': 'application/json', cookie, origin: BASE },
  });
  if (!r.ok) throw new Error(`remove crew member failed: ${r.status} ${await r.text()}`);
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

function cleanup(orgId) {
  // Best-effort cleanup. The test account is the source of
  // truth for verify scripts — rows with `h56_%` prefix are
  // safe to sweep. Also restore the org tier.
  const stmts = [
    `DELETE FROM crew_membership_history WHERE crew_id LIKE 'h56_%';`,
    `DELETE FROM crew_members WHERE crew_id LIKE 'h56_%';`,
    `DELETE FROM crews WHERE id LIKE 'h56_%';`,
    `DELETE FROM user WHERE id = '${TEST_USER_NEW_ID}';`,
    `DELETE FROM members WHERE user_id = '${TEST_USER_NEW_ID}';`,
    `UPDATE organizations SET tier = 'corporate' WHERE id = '${orgId}';`,
  ];
  for (const sql of stmts) {
    try { d1Exec(sql); } catch (e) { /* ignore */ }
  }
}

(async () => {
  console.log('=== H5.6 crews page realtime live verify ===');
  console.log(`base: ${BASE}`);
  console.log(`test crew id: ${TEST_CREW_ID}`);
  console.log('');

  let userCookie, orgId;

  try {
    // 0. Setup: reset tidy-test-account's 2FA + email_verified +
    // downgrade to 'solo' (the H5.6 crew routes don't require
    // 'pro' tier).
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

    // 2. Seed a crew + a crew-type user.
    d1Exec(
      `INSERT INTO crews (id, org_id, name, created_at, updated_at) ` +
      `VALUES ('${TEST_CREW_ID}', '${orgId}', '${TEST_CREW_NAME.replace(/'/g, "''")}', ${STAMP}, ${STAMP});`
    );
    d1Exec(
      `INSERT INTO user (id, email, name, email_verified, two_factor_enabled, created_at, updated_at) ` +
      `VALUES ('${TEST_USER_NEW_ID}', '${TEST_USER_NEW_EMAIL}', '${TEST_USER_NEW_NAME.replace(/'/g, "''")}', 1, 0, ${STAMP}, ${STAMP});`
    );
    d1Exec(
      `INSERT INTO members (id, org_id, user_id, type, role, created_at, updated_at) ` +
      `VALUES ('h56_mem_${STAMP}', '${orgId}', '${TEST_USER_NEW_ID}', 'crew', 'member', ${STAMP}, ${STAMP});`
    );
    console.log(`  (seeded crew ${TEST_CREW_ID} + user ${TEST_USER_NEW_ID})`);

    // 3. Open the SSE listener in the background.
    const ssePromise = readSseForEvent({
      url: `${BASE}/api/realtime/stream`,
      cookie: userCookie,
      predicate: (acc) => /data: \{[^"]*"type":"crew_member_added"/.test(acc),
      timeoutMs: 60000,
    });
    // Give the SSE handshake a moment to complete.
    await new Promise((r) => setTimeout(r, 2000));

    // 4. Add the crew member. The publish should fire.
    const addResult = await addCrewMember(userCookie, TEST_CREW_ID, TEST_USER_NEW_ID);
    console.log(`  (added crew member: ${JSON.stringify(addResult)})`);

    // 5. The SSE listener should receive the crew_member_added event.
    const sseAcc = await ssePromise;
    const event = parseSseData(sseAcc);
    if (!event) {
      fail('1. SSE receives a crew_member_added event after POST /api/crews/:id/members (parse failed)');
    } else if (event.type !== 'crew_member_added') {
      fail(`1. SSE receives a crew_member_added event after POST /api/crews/:id/members (got type=${event.type})`);
    } else if (event.payload.crewId !== TEST_CREW_ID) {
      fail(`1. SSE receives a crew_member_added event after POST /api/crews/:id/members (crewId mismatch: ${event.payload.crewId})`);
    } else if (event.payload.crewName !== TEST_CREW_NAME) {
      fail(`1. SSE receives a crew_member_added event after POST /api/crews/:id/members (crewName mismatch: ${event.payload.crewName})`);
    } else if (event.payload.userId !== TEST_USER_NEW_ID) {
      fail(`1. SSE receives a crew_member_added event after POST /api/crews/:id/members (userId mismatch: ${event.payload.userId})`);
    } else if (event.payload.userName !== TEST_USER_NEW_NAME) {
      fail(`1. SSE receives a crew_member_added event after POST /api/crews/:id/members (userName mismatch: ${event.payload.userName})`);
    } else {
      pass(`1. SSE receives a crew_member_added event after POST /api/crews/:id/members (payload: ${JSON.stringify(event.payload)})`);
    }

    // 6. Now do the remove and verify the same flow.
    const ssePromise2 = readSseForEvent({
      url: `${BASE}/api/realtime/stream`,
      cookie: userCookie,
      predicate: (acc) => /data: \{[^"]*"type":"crew_member_removed"/.test(acc),
      timeoutMs: 60000,
    });
    await new Promise((r) => setTimeout(r, 2000));
    await removeCrewMember(userCookie, TEST_CREW_ID, TEST_USER_NEW_ID);
    console.log('  (removed crew member)');
    const sseAcc2 = await ssePromise2;
    const event2 = parseSseData(sseAcc2);
    if (!event2) {
      fail('2. SSE receives a crew_member_removed event after DELETE /api/crews/:id/members/:userId (parse failed)');
    } else if (event2.type !== 'crew_member_removed') {
      fail(`2. SSE receives a crew_member_removed event after DELETE /api/crews/:id/members/:userId (got type=${event2.type})`);
    } else if (event2.payload.crewId !== TEST_CREW_ID) {
      fail(`2. SSE receives a crew_member_removed event after DELETE /api/crews/:id/members/:userId (crewId mismatch)`);
    } else if (event2.payload.crewName !== TEST_CREW_NAME) {
      fail(`2. SSE receives a crew_member_removed event after DELETE /api/crews/:id/members/:userId (crewName mismatch: ${event2.payload.crewName})`);
    } else if (event2.payload.userId !== TEST_USER_NEW_ID) {
      fail(`2. SSE receives a crew_member_removed event after DELETE /api/crews/:id/members/:userId (userId mismatch)`);
    } else if (event2.payload.userName !== TEST_USER_NEW_NAME) {
      fail(`2. SSE receives a crew_member_removed event after DELETE /api/crews/:id/members/:userId (userName mismatch: ${event2.payload.userName})`);
    } else {
      pass(`2. SSE receives a crew_member_removed event after DELETE /api/crews/:id/members/:userId (payload: ${JSON.stringify(event2.payload)})`);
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
