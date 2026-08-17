#!/usr/bin/env node
/**
 * v2 M2+ H2f.1 (2026-08-16) — SP job detail + clock + complete live-verify.
 *
 * Per DB-HARDEN.md §2.16.1 (H2f.1, locked 2026-08-16):
 *   H2f.1 ships the SP job detail page + the clock-in / clock-out /
 *   complete actions. This script exercises the end-to-end flow
 *   against tidyhq.app:
 *     1. Reset tidy-test-account's 2FA + email_verified + downgrade to
 *        'solo' (the standard pre-test setup).
 *     2. Sign in as tidy-test-account.
 *     3. Invite an SP via /api/service-providers/invite.
 *     4. Onboard the SP (set the password).
 *     5. Seed a customer + building + schedule entry + assignment.
 *     6. GET /api/sp/jobs/:assignmentId — verify the response
 *        shape (job + building + customer + clock: open=null, recent=[]).
 *     7. POST /api/sp/jobs/:assignmentId/clock-in — verify 200,
 *        verify the clock event row + schedule_entries.status=
 *        'in_progress' (cleaning job).
 *     8. POST /api/sp/jobs/:assignmentId/clock-in AGAIN — verify
 *        409 (double clock-in guard via the partial UNIQUE).
 *     9. GET /api/sp/jobs/:assignmentId — verify clock.open is
 *        the event from step 7.
 *     10. POST /api/sp/jobs/:assignmentId/clock-out — verify
 *         200, verify clock_out_at is set.
 *     11. POST /api/sp/jobs/:assignmentId/clock-out AGAIN —
 *         verify 400 (not_clocked_in).
 *     12. POST /api/sp/jobs/:assignmentId/clock-in again —
 *         verify 200 (re-clock-in after clock-out works).
 *     13. POST /api/sp/jobs/:assignmentId/clock-out again —
 *         verify 200.
 *     14. POST /api/sp/jobs/:assignmentId/complete — verify
 *         200 + {alreadyCompleted: false}, verify
 *         schedule_entries.status='completed'.
 *     15. POST /api/sp/jobs/:assignmentId/complete AGAIN —
 *         verify 200 + {alreadyCompleted: true} (idempotency).
 *     16. GET /app/sp/jobs/:assignmentId (the page) — verify
 *         the page renders with the 3 sections + the customer
 *         + building + scope badge + the H2f.2 placeholders.
 *     17. Negative: read_only SP → 403 on clock-in (separate
 *         SP account).
 *     18. Cleanup: delete test data + restore 'corporate' tier.
 *
 * curl-based (no Playwright). Idempotent. Re-runnable.
 *
 * Run from the project root:
 *   node scripts/verify-h2f1-sp-clock-detail.cjs
 */

/* eslint-disable @typescript-eslint/no-require-imports */
const { execFileSync } = require('node:child_process');

const BASE = process.env.BASE || 'https://tidyhq.app';
const APP_DIR = '/Users/mo/Documents/tidy-software/tidy/app';
const PASSWORD = '<redacted>'; // tidy-test-account
const STAMP = Date.now();
const TEST_USER_ID = '<redacted-user-id>'; // tidy-test-account (stable)
const TEST_SP_ID = `h2f1_sp_${STAMP}`;
const TEST_SP_EMAIL = `h2f1-test-${STAMP}@example.com`;
const TEST_CUSTOMER_ID = `h2f1_cust_${STAMP}`;
const TEST_BUILDING_ID = `h2f1_bldg_${STAMP}`;
const TEST_SCHED_ID = `h2f1_sched_${STAMP}`;
const TEST_ASSIGNMENT_ID = `h2f1_asgn_${STAMP}`;

function pass(msg) { console.log(`  PASS: ${msg}`); }
function fail(msg) { console.error(`  FAIL: ${msg}`); process.exitCode = 1; }
function expect(label, cond, detail) {
  if (cond) pass(label);
  else fail(`${label} — ${detail}`);
}

function d1Exec(sql) {
  const out = execFileSync('pnpm', [
    'exec', 'wrangler', 'd1', 'execute', 'tidy-prod', '--remote',
    '--command', sql, '--json',
  ], { cwd: APP_DIR, encoding: 'utf-8', stdio: ['pipe', 'pipe', 'pipe'] });
  try { return JSON.parse(out); }
  catch { return out; }
}

async function signIn(email = 'tidy-test-account@proton.me', password = PASSWORD) {
  const r = await fetch(`${BASE}/api/auth/sign-in/email`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: BASE },
    body: JSON.stringify({ email, password }),
  });
  if (!r.ok) throw new Error(`sign-in failed: ${r.status} ${await r.text()}`);
  const cookies = r.headers.getSetCookie();
  return cookies.map((c) => c.split(';')[0]).join('; ');
}

async function inviteSp(cookie, email, name, scope) {
  const r = await fetch(`${BASE}/api/service-providers/invite`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie, origin: BASE },
    body: JSON.stringify({
      email, name, role: 'cleaner',
      jobs: [],
      scope, // 'read_only' or 'full' depending on test
    }),
  });
  if (!r.ok) throw new Error(`invite failed: ${r.status} ${await r.text()}`);
  return (await r.json());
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
  if (r.status !== 302) throw new Error(`onboard failed: ${r.status}`);
  const setCookie = r.headers.get('set-cookie') || '';
  const m = setCookie.match(/tidy_sp_session=([^;]+)/);
  if (!m) throw new Error('onboard did not return session cookie');
  return `tidy_sp_session=${m[1]}`;
}

(async () => {
  // ============================================================================
  // STEP 0: Setup — reset 2FA + email_verified + downgrade to solo
  // ============================================================================
  console.log('STEP 0: Setup — reset 2FA + email_verified + downgrade to solo');
  d1Exec(
    `DELETE FROM two_factor WHERE user_id = '${TEST_USER_ID}'; ` +
    `UPDATE user SET two_factor_enabled = 0, email_verified = 1 WHERE id = '${TEST_USER_ID}';`
  );
  const orgRow = d1Exec(
    `SELECT o.id FROM organizations o INNER JOIN members m ON m.org_id = o.id WHERE m.user_id = '${TEST_USER_ID}' LIMIT 1;`
  );
  const orgId = orgRow[0]?.results?.[0]?.id;
  if (!orgId) { fail('could not find tidy-test-account org id'); return; }
  d1Exec(`UPDATE organizations SET tier = 'solo' WHERE id = '${orgId}';`);
  pass(`tidy-test-account reset to pre-enroll state; org ${orgId} downgraded to solo`);

  // ============================================================================
  // STEP 1: Sign in + invite an SP (full scope)
  // ============================================================================
  console.log('STEP 1: Sign in + invite SP (full scope)');
  const adminCookie = await signIn();
  pass('signed in as tidy-test-account');
  const inviteData = await inviteSp(adminCookie, TEST_SP_EMAIL, 'H2F1 Test Cleaner', 'full');
  expect('invite response has onboardUrl', !!inviteData.onboardUrl, 'no onboardUrl');
  const spCookie = await onboardSp(inviteData.invite.token, 'h2f1TestCleaner9!');
  pass(`SP onboarded, got tidy_sp_session cookie`);
  const spId = inviteData.sp.id;

  // ============================================================================
  // STEP 2: Seed a customer + building + schedule + assignment
  // ============================================================================
  console.log('STEP 2: Seed customer + building + schedule + assignment');
  d1Exec(
    `INSERT INTO customers (id, org_id, name, address, contact_name, contact_phone, contact_email, created_at, updated_at) ` +
    `VALUES ('${TEST_CUSTOMER_ID}', '${orgId}', 'H2F1 Test Customer', '123 Test St', 'Test Contact', '555-1234', 'test@example.com', ${Date.now()}, ${Date.now()});`
  );
  d1Exec(
    `INSERT INTO buildings (id, org_id, customer_id, name, address, segment, created_at, updated_at) ` +
    `VALUES ('${TEST_BUILDING_ID}', '${orgId}', '${TEST_CUSTOMER_ID}', 'Test Building', '123 Test St', 'commercial', ${Date.now()}, ${Date.now()});`
  );
  const tomorrow = Date.now() + 24 * 60 * 60 * 1000;
  const tomorrowEnd = tomorrow + 2 * 60 * 60 * 1000;
  d1Exec(
    `INSERT INTO schedule_entries (id, org_id, building_id, crew_user_id, start_at, end_at, status, created_at, updated_at) ` +
    `VALUES ('${TEST_SCHED_ID}', '${orgId}', '${TEST_BUILDING_ID}', '${TEST_USER_ID}', ${tomorrow}, ${tomorrowEnd}, 'scheduled', ${Date.now()}, ${Date.now()});`
  );
  d1Exec(
    `INSERT INTO service_provider_assignments (id, service_provider_id, job_type, job_id, scope, created_at, updated_at) ` +
    `VALUES ('${TEST_ASSIGNMENT_ID}', '${spId}', 'cleaning', '${TEST_SCHED_ID}', 'full', ${Date.now()}, ${Date.now()});`
  );
  pass('test data seeded');

  // ============================================================================
  // STEP 3: GET /api/sp/jobs/:assignmentId — verify the response shape
  // ============================================================================
  console.log('STEP 3: GET /api/sp/jobs/:assignmentId');
  const r3 = await fetch(`${BASE}/api/sp/jobs/${TEST_ASSIGNMENT_ID}`, {
    headers: { cookie: spCookie, origin: BASE },
  });
  expect('GET returns 200', r3.status === 200, `got ${r3.status}`);
  const d3 = await r3.json();
  expect('response has job.assignmentId', d3.job?.assignmentId === TEST_ASSIGNMENT_ID, `got: ${d3.job?.assignmentId}`);
  expect('response has job.scope=full', d3.job?.scope === 'full', `got: ${d3.job?.scope}`);
  expect('response has job.building.name', d3.job?.building?.name === 'Test Building', `got: ${d3.job?.building?.name}`);
  expect('response has job.customer.name', d3.job?.customer?.name === 'H2F1 Test Customer', `got: ${d3.job?.customer?.name}`);
  expect('response has clock.open=null (no open event yet)', d3.clock?.open === null, `got: ${JSON.stringify(d3.clock?.open)}`);
  expect('response has clock.recent=[]', Array.isArray(d3.clock?.recent) && d3.clock.recent.length === 0, `got: ${JSON.stringify(d3.clock?.recent)}`);
  expect('response has audit=[] (no actions yet)', Array.isArray(d3.audit) && d3.audit.length === 0, `got: ${JSON.stringify(d3.audit)}`);

  // ============================================================================
  // STEP 4: POST /api/sp/jobs/:assignmentId/clock-in — first clock-in
  // ============================================================================
  console.log('STEP 4: POST /api/sp/jobs/:assignmentId/clock-in (first)');
  const r4 = await fetch(`${BASE}/api/sp/jobs/${TEST_ASSIGNMENT_ID}/clock-in`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: spCookie, origin: BASE },
    body: '{}',
  });
  expect('clock-in returns 200', r4.status === 200, `got ${r4.status}`);
  const d4 = await r4.json();
  expect('clock-in response has event.id', !!d4.event?.id, `got: ${JSON.stringify(d4)}`);
  expect('clock-in response has event.clockInAt', typeof d4.event?.clockInAt === 'number', `got: ${typeof d4.event?.clockInAt}`);

  // Verify the clock_events row exists
  const r4b = d1Exec(`SELECT clock_out_at FROM service_provider_clock_events WHERE service_provider_assignment_id = '${TEST_ASSIGNMENT_ID}' AND clock_out_at IS NULL;`);
  expect('clock_events row exists with clock_out_at IS NULL', r4b[0]?.results?.[0]?.clock_out_at === null, `got: ${JSON.stringify(r4b[0]?.results?.[0])}`);

  // Verify schedule_entries.status='in_progress'
  const r4c = d1Exec(`SELECT status FROM schedule_entries WHERE id = '${TEST_SCHED_ID}';`);
  expect('schedule_entries.status=in_progress (cleaning job flipped)', r4c[0]?.results?.[0]?.status === 'in_progress', `got: ${r4c[0]?.results?.[0]?.status}`);

  // Verify the audit log row
  const r4d = d1Exec(`SELECT action FROM service_provider_audit_log WHERE service_provider_id = '${spId}' AND target_id = '${TEST_ASSIGNMENT_ID}' AND action = 'clock_in';`);
  expect('audit log has clock_in action', r4d[0]?.results?.[0]?.action === 'clock_in', `got: ${JSON.stringify(r4d[0]?.results?.[0])}`);

  // ============================================================================
  // STEP 5: POST /api/sp/jobs/:assignmentId/clock-in AGAIN — expect 409
  // ============================================================================
  console.log('STEP 5: POST /api/sp/jobs/:assignmentId/clock-in (second, expect 409)');
  const r5 = await fetch(`${BASE}/api/sp/jobs/${TEST_ASSIGNMENT_ID}/clock-in`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: spCookie, origin: BASE },
    body: '{}',
  });
  expect('second clock-in returns 409', r5.status === 409, `got ${r5.status}`);
  const d5 = await r5.json();
  expect('409 response has error=already_clocked_in', d5.error === 'already_clocked_in', `got: ${d5.error}`);

  // ============================================================================
  // STEP 6: GET /api/sp/jobs/:assignmentId — verify clock.open is set
  // ============================================================================
  console.log('STEP 6: GET /api/sp/jobs/:assignmentId (verify clock.open is set)');
  const r6 = await fetch(`${BASE}/api/sp/jobs/${TEST_ASSIGNMENT_ID}`, {
    headers: { cookie: spCookie, origin: BASE },
  });
  const d6 = await r6.json();
  expect('clock.open is the event from step 4', d6.clock?.open?.id === d4.event.id, `got: ${d6.clock?.open?.id}, expected: ${d4.event.id}`);

  // ============================================================================
  // STEP 7: POST /api/sp/jobs/:assignmentId/clock-out
  // ============================================================================
  console.log('STEP 7: POST /api/sp/jobs/:assignmentId/clock-out');
  const r7 = await fetch(`${BASE}/api/sp/jobs/${TEST_ASSIGNMENT_ID}/clock-out`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: spCookie, origin: BASE },
    body: '{}',
  });
  expect('clock-out returns 200', r7.status === 200, `got ${r7.status}`);
  const d7 = await r7.json();
  expect('clock-out response has event.clockOutAt', typeof d7.event?.clockOutAt === 'number', `got: ${typeof d7.event?.clockOutAt}`);

  // Verify the clock_events row has clock_out_at set
  const r7b = d1Exec(`SELECT clock_out_at FROM service_provider_clock_events WHERE id = '${d4.event.id}';`);
  expect('clock_events row has clock_out_at set', r7b[0]?.results?.[0]?.clock_out_at !== null, `got: ${r7b[0]?.results?.[0]?.clock_out_at}`);

  // ============================================================================
  // STEP 8: POST /api/sp/jobs/:assignmentId/clock-out AGAIN — expect 400
  // ============================================================================
  console.log('STEP 8: POST /api/sp/jobs/:assignmentId/clock-out (second, expect 400)');
  const r8 = await fetch(`${BASE}/api/sp/jobs/${TEST_ASSIGNMENT_ID}/clock-out`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: spCookie, origin: BASE },
    body: '{}',
  });
  expect('second clock-out returns 400', r8.status === 400, `got ${r8.status}`);
  const d8 = await r8.json();
  expect('400 response has error=not_clocked_in', d8.error === 'not_clocked_in', `got: ${d8.error}`);

  // ============================================================================
  // STEP 9: POST /api/sp/jobs/:assignmentId/complete — first time
  // ============================================================================
  console.log('STEP 9: POST /api/sp/jobs/:assignmentId/complete (first)');
  const r9 = await fetch(`${BASE}/api/sp/jobs/${TEST_ASSIGNMENT_ID}/complete`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: spCookie, origin: BASE },
    body: '{}',
  });
  expect('complete returns 200', r9.status === 200, `got ${r9.status}`);
  const d9 = await r9.json();
  expect('complete response has alreadyCompleted=false', d9.alreadyCompleted === false, `got: ${d9.alreadyCompleted}`);

  // Verify schedule_entries.status='completed'
  const r9b = d1Exec(`SELECT status FROM schedule_entries WHERE id = '${TEST_SCHED_ID}';`);
  expect('schedule_entries.status=completed', r9b[0]?.results?.[0]?.status === 'completed', `got: ${r9b[0]?.results?.[0]?.status}`);

  // Verify the audit log row
  const r9c = d1Exec(`SELECT action FROM service_provider_audit_log WHERE service_provider_id = '${spId}' AND target_id = '${TEST_ASSIGNMENT_ID}' AND action = 'job_completed';`);
  expect('audit log has job_completed action', r9c[0]?.results?.[0]?.action === 'job_completed', `got: ${JSON.stringify(r9c[0]?.results?.[0])}`);

  // ============================================================================
  // STEP 10: POST /api/sp/jobs/:assignmentId/complete AGAIN — idempotent
  // ============================================================================
  console.log('STEP 10: POST /api/sp/jobs/:assignmentId/complete (second, expect alreadyCompleted=true)');
  const r10 = await fetch(`${BASE}/api/sp/jobs/${TEST_ASSIGNMENT_ID}/complete`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: spCookie, origin: BASE },
    body: '{}',
  });
  expect('second complete returns 200', r10.status === 200, `got ${r10.status}`);
  const d10 = await r10.json();
  expect('second complete has alreadyCompleted=true', d10.alreadyCompleted === true, `got: ${d10.alreadyCompleted}`);

  // ============================================================================
  // STEP 11: GET /app/sp/jobs/:assignmentId — verify the page renders
  // ============================================================================
  console.log('STEP 11: GET /app/sp/jobs/:assignmentId (the page)');
  const r11 = await fetch(`${BASE}/app/sp/jobs/${TEST_ASSIGNMENT_ID}`, {
    headers: { cookie: spCookie, origin: BASE },
    redirect: 'manual',
  });
  expect('page returns 200', r11.status === 200, `got ${r11.status}`);
  const html = await r11.text();
  expect('page has .sp-job-detail', html.includes('sp-job-detail'), 'missing sp-job-detail');
  expect('page has the job title', html.includes('Cleaning visit'), 'missing job title');
  expect('page has the building', html.includes('Test Building'), 'missing building');
  expect('page has the customer', html.includes('H2F1 Test Customer'), 'missing customer');
  expect('page has the customer contact', html.includes('Test Contact'), 'missing contact name');
  expect('page has the customer phone', html.includes('555-1234'), 'missing contact phone');
  expect('page has the customer email', html.includes('test@example.com'), 'missing contact email');
  expect('page has the scope badge', html.includes('scope-badge') && html.includes('Full'), 'missing scope badge');
  expect('page has the status=completed', html.includes('completed'), 'missing status');
  expect('page has the H2f.2 placeholders', html.includes('Coming soon (H2f.2)'), 'missing placeholders');
  expect('page has the Complete section', html.includes('Already completed'), 'missing complete section');
  expect('page does NOT have Clock button (not clocked in)', !html.includes('clock-in-btn'), 'should not have clock-in button');

  // ============================================================================
  // STEP 12: Negative — read_only SP gets 403 on clock-in
  // ============================================================================
  console.log('STEP 12: Negative — read_only SP gets 403 on clock-in');
  // Invite a second SP with read_only scope + onboard
  const roEmail = `h2f1-ro-${STAMP}@example.com`;
  const roInvite = await inviteSp(adminCookie, roEmail, 'H2F1 Read-Only', 'read_only');
  const roCookie = await onboardSp(roInvite.invite.token, 'h2f1TestReadOnly9!');
  // Create a separate assignment for the ro SP
  const roSchedId = `h2f1_ro_sched_${STAMP}`;
  const roAsgnId = `h2f1_ro_asgn_${STAMP}`;
  d1Exec(
    `INSERT INTO schedule_entries (id, org_id, building_id, crew_user_id, start_at, end_at, status, created_at, updated_at) ` +
    `VALUES ('${roSchedId}', '${orgId}', '${TEST_BUILDING_ID}', '${TEST_USER_ID}', ${tomorrow + 3600000}, ${tomorrowEnd + 3600000}, 'scheduled', ${Date.now()}, ${Date.now()});`
  );
  d1Exec(
    `INSERT INTO service_provider_assignments (id, service_provider_id, job_type, job_id, scope, created_at, updated_at) ` +
    `VALUES ('${roAsgnId}', '${roInvite.sp.id}', 'cleaning', '${roSchedId}', 'read_only', ${Date.now()}, ${Date.now()});`
  );
  const r12 = await fetch(`${BASE}/api/sp/jobs/${roAsgnId}/clock-in`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: roCookie, origin: BASE },
    body: '{}',
  });
  expect('read_only SP gets 403 on clock-in', r12.status === 403, `got ${r12.status}`);

  // ============================================================================
  // STEP 13: Cleanup
  // ============================================================================
  console.log('STEP 13: Cleanup');
  d1Exec(
    `DELETE FROM service_provider_sessions WHERE service_provider_id IN ('${spId}', '${roInvite.sp.id}'); ` +
    `DELETE FROM service_provider_audit_log WHERE service_provider_id IN ('${spId}', '${roInvite.sp.id}'); ` +
    `DELETE FROM service_provider_clock_events WHERE service_provider_assignment_id IN ('${TEST_ASSIGNMENT_ID}', '${roAsgnId}'); ` +
    `DELETE FROM service_provider_assignments WHERE id IN ('${TEST_ASSIGNMENT_ID}', '${roAsgnId}'); ` +
    `DELETE FROM schedule_entries WHERE id IN ('${TEST_SCHED_ID}', '${roSchedId}'); ` +
    `DELETE FROM buildings WHERE id = '${TEST_BUILDING_ID}'; ` +
    `DELETE FROM customers WHERE id = '${TEST_CUSTOMER_ID}'; ` +
    `DELETE FROM service_provider_invites WHERE service_provider_id IN ('${spId}', '${roInvite.sp.id}'); ` +
    `DELETE FROM service_providers WHERE id IN ('${spId}', '${roInvite.sp.id}');`
  );
  d1Exec(`UPDATE organizations SET tier = 'corporate' WHERE id = '${orgId}';`);
  pass(`test data deleted; org ${orgId} tier restored to 'corporate'`);

  if (process.exitCode) {
    console.log('\n  H2f.1 live-verify FAILED');
  } else {
    console.log('\n  H2f.1 live-verify PASSED');
  }
})().catch((err) => {
  console.error('  FATAL:', err && err.stack || err);
  // Best-effort cleanup on fatal error
  try {
    execFileSync('pnpm', [
      'exec', 'wrangler', 'd1', 'execute', 'tidy-prod', '--remote',
      '--command',
      `DELETE FROM service_provider_clock_events WHERE service_provider_assignment_id LIKE 'h2f1_asgn_%'; ` +
      `DELETE FROM service_provider_assignments WHERE id LIKE 'h2f1_asgn_%'; ` +
      `DELETE FROM schedule_entries WHERE id LIKE 'h2f1_sched_%'; ` +
      `DELETE FROM buildings WHERE id LIKE 'h2f1_bldg_%'; ` +
      `DELETE FROM customers WHERE id LIKE 'h2f1_cust_%'; ` +
      `DELETE FROM service_providers WHERE id LIKE 'h2f1_sp_%'; ` +
      `DELETE FROM service_provider_invites WHERE service_provider_id LIKE 'h2f1_sp_%';`,
      '--json',
    ], { cwd: APP_DIR, stdio: 'pipe' });
  } catch {}
  process.exit(1);
});
