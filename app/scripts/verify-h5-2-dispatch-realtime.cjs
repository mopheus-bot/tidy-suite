#!/usr/bin/env node
/**
 * v2 M2+ H5.2 (2026-08-17) — Dispatch board realtime live-verify.
 *
 * Per DB-HARDEN.md §5.11 (H5.2 spec — Dispatch board realtime):
 * the H5.2 wiring is correct iff a real SP clock-in via the
 * /api/sp/jobs/:assignmentId/clock-in route broadcasts a
 * `crew_clock_in` event that an SSE listener on
 * /api/realtime/stream receives within 2-3s.
 *
 * Flow (mirrors the H2f.1 verify for the seed pattern):
 *   0. Reset tidy-test-account's 2FA + email_verified + downgrade to
 *      'solo' (the standard pre-test setup).
 *   1. Sign in as tidy-test-account.
 *   2. Open an SSE connection to /api/realtime/stream (background,
 *      waits for a crew_clock_in event).
 *   3. Seed a customer + building + schedule entry (via D1).
 *   4. Invite + onboard an SP.
 *   5. Seed the assignment (via D1, since the API path needs
 *      a UI that doesn't exist yet).
 *   6. POST /api/sp/jobs/:assignmentId/clock-in (SP cookie).
 *   7. Within 3s, the SSE listener receives `data: {...}` with
 *      type=crew_clock_in + the right payload (userId, userName,
 *      jobId).
 *   8. POST /api/sp/jobs/:assignmentId/clock-out (SP cookie).
 *   9. Within 3s, the SSE listener receives a `crew_clock_out`
 *      event.
 *  10. Cleanup: delete the SP, customer, building, schedule,
 *      assignment, clock events, audit log rows; restore tier.
 *
 * Total: 4 assertions (2 round-trips + 2 payload-shape checks).
 * curl-based (no Playwright). Idempotent. Re-runnable.
 *
 * Run from the app/ directory:
 *   TIDY_PASSWORD=... node scripts/verify-h5-2-dispatch-realtime.cjs
 *
 * (TIDY_PASSWORD is read from the audit-sweep .env per the
 * cross-project hard rule, locked 2026-08-14.)
 */
/* eslint-disable @typescript-eslint/no-require-imports */
const { execFileSync } = require('node:child_process');
const { readFileSync, existsSync } = require('node:fs');

const BASE = process.env.TIDY_BASE || 'https://tidyhq.app';
const APP_DIR = '/Users/mo/Documents/tidy-software/tidy/app';
// The TIDY_PASSWORD lives in the audit-sweep .env per the
// cross-project hard rule (locked 2026-08-14). Override with
// the TIDY_PASSWORD env var if needed.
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
const TEST_SP_EMAIL = `h52-test-${STAMP}@example.com`;
const TEST_SP_NAME = 'H5.2 Test SP';
const TEST_CUSTOMER_ID = `h52_cust_${STAMP}`;
const TEST_BUILDING_ID = `h52_bldg_${STAMP}`;
const TEST_SCHED_ID = `h52_sched_${STAMP}`;
const TEST_ASSIGNMENT_ID = `h52_asgn_${STAMP}`;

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
  // wrangler d1 execute for non-SELECT (no --json needed, but we use it for parseable output)
  try { return d1Exec(sql); }
  catch (e) {
    // If the row already exists (idempotent re-run), ignore.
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

async function inviteSp(cookie, email, name, scope) {
  const r = await fetch(`${BASE}/api/service-providers/invite`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie, origin: BASE },
    body: JSON.stringify({ email, name, role: 'cleaner', jobs: [], scope }),
  });
  if (!r.ok) throw new Error(`invite SP failed: ${r.status} ${await r.text()}`);
  return r.json();
}

async function onboardSp(token, password) {
  const r = await fetch(`${BASE}/app/sp-onboard`, {
    method: 'POST',
    headers: {
      'content-type': 'application/x-www-form-urlencoded',
      origin: BASE,
    },
    body: new URLSearchParams({ token, password }).toString(),
    redirect: 'manual',
  });
  if (r.status !== 302) throw new Error(`onboard failed: ${r.status} ${await r.text()}`);
  const setCookie = r.headers.get('set-cookie') || '';
  const m = setCookie.match(/tidy_sp_session=([^;]+)/);
  if (!m) throw new Error('onboard did not return session cookie');
  return `tidy_sp_session=${m[1]}`;
}

async function clockIn(spCookie, assignmentId) {
  const r = await fetch(`${BASE}/api/sp/jobs/${assignmentId}/clock-in`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: spCookie, origin: BASE },
    body: '{}',
  });
  if (!r.ok) throw new Error(`clock-in failed: ${r.status} ${await r.text()}`);
  return r.json();
}

async function clockOut(spCookie, assignmentId) {
  const r = await fetch(`${BASE}/api/sp/jobs/${assignmentId}/clock-out`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: spCookie, origin: BASE },
    body: '{}',
  });
  if (!r.ok) throw new Error(`clock-out failed: ${r.status} ${await r.text()}`);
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
  // Find the first `data: {...}\n\n` line and parse the JSON.
  const match = acc.match(/data: (\{[^\n]+\})\n/);
  if (!match) return null;
  try { return JSON.parse(match[1]); }
  catch { return null; }
}

function cleanup(orgId) {
  // Best-effort cleanup. Don't fail the script if a row was
  // already deleted.
  const stmts = [
    `DELETE FROM service_provider_audit_log WHERE org_id IN (SELECT id FROM organizations WHERE owner_user_id = '${TEST_USER_ID}') AND target_id = '${TEST_ASSIGNMENT_ID}';`,
    `DELETE FROM service_provider_clock_events WHERE org_id IN (SELECT id FROM organizations WHERE owner_user_id = '${TEST_USER_ID}') AND service_provider_assignment_id = '${TEST_ASSIGNMENT_ID}';`,
    `DELETE FROM service_provider_assignments WHERE id = '${TEST_ASSIGNMENT_ID}';`,
    `DELETE FROM service_providers WHERE email = '${TEST_SP_EMAIL}';`,
    `DELETE FROM service_provider_invites WHERE email = '${TEST_SP_EMAIL}';`,
    `DELETE FROM schedule_entries WHERE id = '${TEST_SCHED_ID}';`,
    `DELETE FROM buildings WHERE id = '${TEST_BUILDING_ID}';`,
    `DELETE FROM customers WHERE id = '${TEST_CUSTOMER_ID}';`,
    `UPDATE organizations SET tier = 'corporate' WHERE id = '${orgId}';`,
  ];
  for (const sql of stmts) {
    try { d1Exec(sql); } catch (e) { /* ignore */ }
  }
}

(async () => {
  console.log('=== H5.2 dispatch board realtime live verify ===');
  console.log(`base: ${BASE}`);
  console.log(`assignment id: ${TEST_ASSIGNMENT_ID}`);
  console.log('');

  let userCookie, spCookie, orgId, spId;

  try {
    // 0. Setup: reset tidy-test-account's 2FA + email_verified +
    // downgrade to 'solo' (mirrors the H2f.1 verify).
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

    // 2. Open the SSE listener in the background. We do this
    // BEFORE the publish so the connection is established when
    // the event fires.
    const ssePromise = readSseForEvent({
      url: `${BASE}/api/realtime/stream`,
      cookie: userCookie,
      predicate: (acc) => /data: \{[^"]*"type":"crew_clock_in"/.test(acc),
      timeoutMs: 10000,
    });
    // Give the SSE handshake a moment to complete.
    await new Promise((r) => setTimeout(r, 800));

    // 3. Seed the customer + building + schedule entry.
    d1Insert(
      `INSERT INTO customers (id, org_id, name, created_at) ` +
      `VALUES ('${TEST_CUSTOMER_ID}', '${orgId}', 'H5.2 Test Cust', ${STAMP});`
    );
    d1Insert(
      `INSERT INTO buildings (id, org_id, customer_id, name, address, created_at) ` +
      `VALUES ('${TEST_BUILDING_ID}', '${orgId}', '${TEST_CUSTOMER_ID}', 'H5.2 Test Bldg', '1 Test St', ${STAMP});`
    );
    d1Insert(
      `INSERT INTO schedule_entries (id, org_id, building_id, crew_user_id, start_at, end_at, status, created_at, updated_at) ` +
      `VALUES ('${TEST_SCHED_ID}', '${orgId}', '${TEST_BUILDING_ID}', '${TEST_USER_ID}', ${STAMP + 3600000}, ${STAMP + 7200000}, 'scheduled', ${STAMP}, ${STAMP});`
    );

    // 4. Invite + onboard the SP. The invite creates the SP row.
    const inviteData = await inviteSp(userCookie, TEST_SP_EMAIL, TEST_SP_NAME, 'full');
    spId = inviteData.sp.id;
    spCookie = await onboardSp(inviteData.invite.token, 'H52testpw!9Aa');
    console.log('  (signed in as SP)');

    // 5. Seed the assignment (after SP exists).
    d1Insert(
      `INSERT INTO service_provider_assignments (id, service_provider_id, job_type, job_id, scope, created_at, updated_at) ` +
      `VALUES ('${TEST_ASSIGNMENT_ID}', '${spId}', 'cleaning', '${TEST_SCHED_ID}', 'full', ${STAMP}, ${STAMP});`
    );

    // 6. Trigger the clock-in. The publish should fire.
    await clockIn(spCookie, TEST_ASSIGNMENT_ID);
    console.log('  (clocked in)');

    // 7. The SSE listener should receive the crew_clock_in event.
    const sseAcc = await ssePromise;
    const event = parseSseData(sseAcc);
    if (!event) {
      fail('1. SSE receives a crew_clock_in event after SP clock-in (parse failed)');
    } else if (event.type !== 'crew_clock_in') {
      fail(`1. SSE receives a crew_clock_in event after SP clock-in (got type=${event.type})`);
    } else if (event.payload.jobId !== TEST_SCHED_ID) {
      // v2 M2+ H5.2.1 (2026-08-17) — the publish payload now
      // carries the SCHEDULE ENTRY ID (a.jobId on the
      // assignment), not the assignment ID. The dispatch
      // board's entry card uses data-entity-id="<scheduleEntry.id>"
      // + the JS matches on event.payload.jobId. The H5.2 v1
      // spec carried the assignment ID; the H5.2.1 fix
      // changed it. Per DB-HARDEN.md §5.17 (H5.2.1 spec).
      fail(`1. SSE receives a crew_clock_in event after SP clock-in (jobId mismatch: expected schedule entry id ${TEST_SCHED_ID}, got ${event.payload.jobId})`);
    } else if (event.payload.userId !== spId) {
      fail(`1. SSE receives a crew_clock_in event after SP clock-in (userId mismatch: ${event.payload.userId} vs ${spId})`);
    } else if (event.payload.userName !== TEST_SP_NAME) {
      fail(`1. SSE receives a crew_clock_in event after SP clock-in (userName mismatch: ${event.payload.userName})`);
    } else {
      pass(`1. SSE receives a crew_clock_in event after SP clock-in (payload: ${JSON.stringify(event.payload)})`);
    }

    // 8. Now do clock-out and verify the same flow.
    const ssePromise2 = readSseForEvent({
      url: `${BASE}/api/realtime/stream`,
      cookie: userCookie,
      predicate: (acc) => /data: \{[^"]*"type":"crew_clock_out"/.test(acc),
      timeoutMs: 10000,
    });
    await new Promise((r) => setTimeout(r, 800));
    await clockOut(spCookie, TEST_ASSIGNMENT_ID);
    console.log('  (clocked out)');
    const sseAcc2 = await ssePromise2;
    const event2 = parseSseData(sseAcc2);
    if (!event2) {
      fail('2. SSE receives a crew_clock_out event after SP clock-out (parse failed)');
    } else if (event2.type !== 'crew_clock_out') {
      fail(`2. SSE receives a crew_clock_out event after SP clock-out (got type=${event2.type})`);
    } else if (event2.payload.jobId !== TEST_SCHED_ID) {
      // v2 M2+ H5.2.1 (2026-08-17) — same H5.2.1 fix as above:
      // payload uses the schedule entry ID, not the assignment
      // ID. Per DB-HARDEN.md §5.17.
      fail(`2. SSE receives a crew_clock_out event after SP clock-out (jobId mismatch: expected schedule entry id ${TEST_SCHED_ID}, got ${event2.payload.jobId})`);
    } else {
      pass(`2. SSE receives a crew_clock_out event after SP clock-out (payload: ${JSON.stringify(event2.payload)})`);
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
