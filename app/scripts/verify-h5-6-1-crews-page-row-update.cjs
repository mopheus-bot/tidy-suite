#!/usr/bin/env node
/**
 * v2 M2+ H5.6.1 (2026-08-17) — Crews page row update live verify.
 *
 * Per DB-HARDEN.md §5.21 (H5.6.1 spec): the H5.6.1 wire is
 * correct iff:
 *   1. The /app/team/crews page renders the crew cards
 *      with the new `data-crew-stat="members"` attribute
 *      on the "Members" stat-value.
 *   2. The /app/team/crews page renders the crew detail
 *      popup with the `[data-detail="members-count"]` span
 *      + the `window.__crewPopup` IIFE mount.
 *   3. The H5.6 publish contract still works
 *      (re-runs the H5.6 verify's assertion #1 + #2
 *      — the crew_member_added + crew_member_removed
 *      events).
 *
 * The JS wire (live member row insert + row remove + count
 * update) is browser-only, not curl-assertable. A real
 * browser session would see:
 *   - On `crew_member_added`: a new <div class="crew-member-row">
 *     appears at the top of the popup's members list + the
 *     "Members" stat-value increments.
 *   - On `crew_member_removed`: the matching <div class="crew-member-row">
 *     is removed + the "Members" stat-value decrements.
 *
 * The JS wire is proven by the 14 source-read tests in
 * v2-m2-plus-h5-6-1-crews-page-row-update.test.ts.
 *
 * Total: 4 assertions (2 page render checks + 2 H5.6 SSE
 * round-trips). curl-based (no Playwright). Idempotent.
 * Re-runnable.
 *
 * Run from the app/ directory:
 *   node scripts/verify-h5-6-1-crews-page-row-update.cjs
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
const TEST_CREW_ID = `h561_crew_${STAMP}`;
const TEST_CREW_NAME = `H5.6.1 Test Crew ${STAMP}`;
const TEST_USER_NEW_ID = `h561_user_${STAMP}`;
const TEST_USER_NEW_EMAIL = `h561-test-${STAMP}@example.com`;
const TEST_USER_NEW_NAME = `H5.6.1 Test User ${STAMP}`;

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

async function createCrew(cookie, body) {
  const r = await fetch(`${BASE}/api/crews`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie, origin: BASE },
    body: JSON.stringify(body),
  });
  if (!r.ok) throw new Error(`create crew failed: ${r.status} ${await r.text()}`);
  return r.json();
}

async function addMember(cookie, crewId, body) {
  const r = await fetch(`${BASE}/api/crews/${crewId}/members`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie, origin: BASE },
    body: JSON.stringify(body),
  });
  if (!r.ok) throw new Error(`add member failed: ${r.status} ${await r.text()}`);
  return r.json();
}

async function removeMember(cookie, crewId, userId) {
  const r = await fetch(`${BASE}/api/crews/${crewId}/members/${userId}`, {
    method: 'DELETE',
    headers: { 'content-type': 'application/json', cookie, origin: BASE },
  });
  if (!r.ok) throw new Error(`remove member failed: ${r.status} ${await r.text()}`);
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

function cleanup(orgId, crewId, userId) {
  const stmts = [
    `DELETE FROM crew_members WHERE crew_id = '${crewId}';`,
    `DELETE FROM crew_membership_history WHERE crew_id = '${crewId}';`,
    `DELETE FROM crews WHERE id = '${crewId}';`,
    `DELETE FROM members WHERE user_id = '${userId}';`,
    `DELETE FROM user WHERE id = '${userId}';`,
    `UPDATE organizations SET tier = 'corporate' WHERE id = '${orgId}';`,
  ];
  for (const sql of stmts) {
    try { d1Exec(sql); } catch (e) { /* ignore */ }
  }
}

(async () => {
  console.log('=== H5.6.1 crews page row update live verify ===');
  console.log(`base: ${BASE}`);
  console.log('');

  let userCookie, orgId;

  try {
    // 0. Setup: reset tidy-test-account's 2FA + email_verified +
    // downgrade to 'business' (crews require business+ per
    // §5.15).
    d1Exec(
      `DELETE FROM two_factor WHERE user_id = '${TEST_USER_ID}'; ` +
      `UPDATE user SET two_factor_enabled = 0, email_verified = 1 WHERE id = '${TEST_USER_ID}';`
    );
    const orgRow = d1Exec(
      `SELECT o.id FROM organizations o INNER JOIN members m ON m.org_id = o.id WHERE m.user_id = '${TEST_USER_ID}' LIMIT 1;`
    );
    orgId = orgRow[0]?.results?.[0]?.id;
    if (!orgId) throw new Error('tidy-test-account org not found');
    d1Exec(`UPDATE organizations SET tier = 'business' WHERE id = '${orgId}';`);
    console.log(`  (tidy-test-account reset; org ${orgId} downgraded to business)`);

    // 1. Sign in as tidy-test-account.
    userCookie = await signInUser('tidy-test-account@proton.me', PASSWORD);
    console.log('  (signed in as tidy-test-account)');

    // 2. Seed a crew + a crew-type user (the H5.6 verify
    // pattern). The crew-type member is a fresh user with
    // type='crew' in the members table.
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
      `VALUES ('h561_mem_${STAMP}', '${orgId}', '${TEST_USER_NEW_ID}', 'crew', 'member', ${STAMP}, ${STAMP});`
    );
    console.log(`  (seeded crew ${TEST_CREW_ID} + user ${TEST_USER_NEW_ID})`);

    // 3. Fetch the crews page + assert the data-crew-stat
    // attribute is on the crew card.
    const html = await fetchPage(userCookie, '/app/team/crews');
    if (html.includes('data-crew-stat="members"')) {
      pass('1. /app/team/crews renders crew cards with data-crew-stat="members" on the Members stat-value');
    } else {
      fail('1. /app/team/crews does NOT render data-crew-stat="members"');
    }
    if (html.includes('data-detail="members-count"') &&
        html.includes('appendMemberRow') &&
        html.includes('removeMemberRow') &&
        html.includes('updateMemberCount')) {
      pass('2. /app/team/crews renders the crew detail popup with members-count span + 3 H5.6.1 IIFE helpers');
    } else {
      fail('2. /app/team/crews does NOT render the H5.6.1 popup markup (members-count span or IIFE helpers missing)');
    }

    // 4. Re-run the H5.6 publish contract: add the seeded
    // user to the crew + assert the SSE receives a
    // crew_member_added event.
    const ssePromise = readSseForEvent({
      url: `${BASE}/api/realtime/stream`,
      cookie: userCookie,
      predicate: (acc) => /data: \{[^"]*"type":"crew_member_added"/.test(acc),
      timeoutMs: 30000,
    });
    await new Promise((r) => setTimeout(r, 2000));
    await addMember(userCookie, TEST_CREW_ID, { userId: TEST_USER_NEW_ID });
    console.log(`  (added member ${TEST_USER_NEW_ID} to crew ${TEST_CREW_ID})`);
    const sseAcc = await ssePromise;
    const event = parseSseData(sseAcc);
    if (!event || event.type !== 'crew_member_added' || event.payload.crewId !== TEST_CREW_ID) {
      fail('3. SSE receives a crew_member_added event after POST /api/crews/:id/members (H5.6 publish still live)');
    } else {
      pass(`3. SSE receives a crew_member_added event after POST /api/crews/:id/members (H5.6 publish still live; payload: ${JSON.stringify(event.payload)})`);
    }

    // 5. Re-run the H5.6 publish contract for remove:
    // delete the member + assert the SSE receives a
    // crew_member_removed event.
    const ssePromise2 = readSseForEvent({
      url: `${BASE}/api/realtime/stream`,
      cookie: userCookie,
      predicate: (acc) => /data: \{[^"]*"type":"crew_member_removed"/.test(acc),
      timeoutMs: 30000,
    });
    await new Promise((r) => setTimeout(r, 2000));
    await removeMember(userCookie, TEST_CREW_ID, TEST_USER_NEW_ID);
    console.log(`  (removed member ${TEST_USER_NEW_ID} from crew ${TEST_CREW_ID})`);
    const sseAcc2 = await ssePromise2;
    const event2 = parseSseData(sseAcc2);
    if (!event2 || event2.type !== 'crew_member_removed' || event2.payload.crewId !== TEST_CREW_ID) {
      fail('4. SSE receives a crew_member_removed event after DELETE /api/crews/:id/members/:userId (H5.6 publish still live)');
    } else {
      pass(`4. SSE receives a crew_member_removed event after DELETE /api/crews/:id/members/:userId (H5.6 publish still live; payload: ${JSON.stringify(event2.payload)})`);
    }

  } catch (e) {
    fail(`unexpected error: ${e.message}`);
    console.error(e);
  } finally {
    cleanup(orgId, TEST_CREW_ID, TEST_USER_NEW_ID);
    console.log('  (cleanup complete)');
  }

  console.log('');
  console.log(`=== ${passed} passed, ${failed} failed ===`);
  if (failed > 0) process.exit(1);
})();
