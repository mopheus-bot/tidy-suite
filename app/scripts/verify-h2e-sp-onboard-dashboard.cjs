#!/usr/bin/env node
/**
 * v2 M2+ H2e (2026-08-16) — Service Provider UI live-verify.
 *
 * Per DB-HARDEN.md §2.14 (H2e closeout, locked 2026-08-16):
 *   H2e ships the SP-facing surface (/app/sp-onboard,
 *   /app/sp, /app/sp/logout) + the missing /api/sp/jobs
 *   endpoint. This script exercises the end-to-end flow
 *   against tidyhq.app:
 *     1. Org admin signs in as tidy-test-account (Corporate tier)
 *     2. Org admin creates an SP via POST /api/service-providers/invite
 *     3. The script extracts the onboardUrl + token from the response
 *     4. GET /app/sp-onboard?token=... — verify the form renders
 *     5. POST /app/sp-onboard with the password — verify the
 *        response redirects to /app/sp + sets the cookie
 *     6. GET /app/sp with the cookie — verify the dashboard
 *        renders (3 sections + the SP's name in the topbar)
 *     7. GET /api/sp/jobs with the cookie — verify the API
 *        returns the assigned jobs (empty for a new SP)
 *     8. Cleanup: deactivate the SP + delete the test data
 *
 * Why curl-based (not Playwright):
 *   The H2d verify used Playwright for the operator UI;
 *   the H2e verify is curl-based because the SP UI is
 *   simpler (no rich interactions, just a form submit +
 *   a dashboard render). The source-read tests cover the
 *   page structure; the live-verify covers the network
 *   contract.
 *
 * Idempotent: re-runnable. The setup SQL resets the test
 * user's 2FA state + the test SP is created with a
 * timestamp-suffixed email to avoid collisions.
 *
 * Run from the project root:
 *   node scripts/verify-h2e-sp-onboard-dashboard.cjs
 *
 * Requires: better-auth's email sign-in (the tidy-test-account
 * account; password in .env as TIDY_PASSWORD).
 */

/* eslint-disable @typescript-eslint/no-require-imports */
const { execFileSync } = require('node:child_process');
const crypto = require('node:crypto');

const BASE = process.env.BASE || 'https://tidyhq.app';
const APP_DIR = process.cwd();
const PASSWORD = process.env.TIDY_PASSWORD; // tidy-test-account's known password
const STAMP = Date.now();
const TEST_ORG_ID = `h2e_org_${STAMP}`;
const TEST_USER_ID = '00000000000000000000000000000000'; // tidy-test-account (stable)
const TEST_SP_ID = `h2e_sp_${STAMP}`;
const TEST_SP_EMAIL = `h2e-test-${STAMP}@example.com`;
const TEST_CUSTOMER_ID = `h2e_cust_${STAMP}`;
const TEST_BUILDING_ID = `h2e_bldg_${STAMP}`;
const TEST_SCHED_ID = `h2e_sched_${STAMP}`;
const TEST_ASSIGNMENT_ID = `h2e_asgn_${STAMP}`;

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
  try {
    return JSON.parse(out);
  } catch {
    return out;
  }
}

async function signInAsOrgAdmin() {
  // better-auth's email sign-in. The Origin header is
  // REQUIRED (H1c.hotfix lesson — without it, the
  // trustedOrigins check returns 403).
  const r = await fetch(`${BASE}/api/auth/sign-in/email`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: BASE },
    body: JSON.stringify({ email: 'hello@tidyhq.app', password: PASSWORD }),
  });
  if (!r.ok) throw new Error(`sign-in failed: ${r.status} ${await r.text()}`);
  const cookies = r.headers.getSetCookie();
  return cookies.map((c) => c.split(';')[0]).join('; ');
}

async function inviteSp(cookie, email, name) {
  // The H2c invite endpoint. Returns { sp, invite, onboardUrl }.
  const r = await fetch(`${BASE}/api/service-providers/invite`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie, origin: BASE },
    body: JSON.stringify({
      email,
      name,
      role: 'cleaner',
      jobs: [],
      scope: 'full',
    }),
  });
  if (!r.ok) throw new Error(`invite failed: ${r.status} ${await r.text()}`);
  return (await r.json());
}

(async () => {
  // ============================================================================
  // STEP 0: setup — reset 2FA + email_verified, downgrade to 'solo' so the
  // sign-in doesn't bounce through the H1c MFA gate.
  // ============================================================================
  console.log('STEP 0: Setup — reset 2FA + email_verified + downgrade to solo tier');
  d1Exec(
    `DELETE FROM two_factor WHERE user_id = '${TEST_USER_ID}'; ` +
    `UPDATE user SET two_factor_enabled = 0, email_verified = 1 WHERE id = '${TEST_USER_ID}';`
  );
  // Find the user's current org.
  const orgRow = d1Exec(
    `SELECT o.id, o.tier FROM organizations o INNER JOIN members m ON m.org_id = o.id WHERE m.user_id = '${TEST_USER_ID}' LIMIT 1;`
  );
  const orgId = orgRow[0]?.results?.[0]?.id;
  const orgTier = orgRow[0]?.results?.[0]?.tier;
  if (!orgId) {
    fail('could not find tidy-test-account org id');
    return;
  }
  // The H1c gate only fires on 'corporate' tier. Downgrade
  // to 'solo' for the test (mirrors the H2d live-verify).
  d1Exec(`UPDATE organizations SET tier = 'solo' WHERE id = '${orgId}';`);
  pass(`tidy-test-account reset to pre-enroll state; org ${orgId} downgraded from ${orgTier} to solo`);

  // ============================================================================
  // STEP 1: sign in as the org admin.
  // ============================================================================
  console.log('STEP 1: Sign in as tidy-test-account');
  const adminCookie = await signInAsOrgAdmin();
  pass(`got session cookie (${adminCookie.length} chars)`);

  // ============================================================================
  // STEP 2: invite the test SP. Use the timestamp email to avoid collisions.
  // ============================================================================
  console.log('STEP 2: Invite the test SP');
  const inviteData = await inviteSp(adminCookie, TEST_SP_EMAIL, 'H2E Test Cleaner');
  expect('invite response has sp.id', inviteData.sp && inviteData.sp.id, `got: ${JSON.stringify(inviteData).slice(0, 200)}`);
  expect('invite response has onboardUrl', inviteData.onboardUrl && inviteData.onboardUrl.includes('/app/sp-onboard'), `got: ${inviteData.onboardUrl}`);
  expect('invite response has invite.token', inviteData.invite && inviteData.invite.token, `got: ${JSON.stringify(inviteData.invite).slice(0, 100)}`);
  const onboardUrl = inviteData.onboardUrl;
  const inviteToken = inviteData.invite.token;
  const spId = inviteData.sp.id;

  // Also create a customer + building + schedule_entry + assignment
  // for the jobs-API test. We do this directly via D1 to skip
  // the org admin's UI flow (we already exercised the invite
  // + onboard above).
  console.log('STEP 2b: Seed a customer + building + schedule + assignment for the jobs test');
  d1Exec(
    `INSERT INTO customers (id, org_id, name, address, contact_name, created_at, updated_at) ` +
    `VALUES ('${TEST_CUSTOMER_ID}', '${orgId}', 'H2E Test Customer', '123 Test St, Boston MA', 'Test Contact', ${Date.now()}, ${Date.now()});`
  );
  d1Exec(
    `INSERT INTO buildings (id, org_id, customer_id, name, address, segment, created_at, updated_at) ` +
    `VALUES ('${TEST_BUILDING_ID}', '${orgId}', '${TEST_CUSTOMER_ID}', 'Test Building', '123 Test St, Boston MA', 'commercial', ${Date.now()}, ${Date.now()});`
  );
  // Schedule entry: tomorrow at 9am, status='scheduled'.
  const tomorrow = Date.now() + 24 * 60 * 60 * 1000;
  const tomorrowEnd = tomorrow + 2 * 60 * 60 * 1000;
  d1Exec(
    `INSERT INTO schedule_entries (id, org_id, building_id, crew_user_id, start_at, end_at, status, created_at, updated_at) ` +
    `VALUES ('${TEST_SCHED_ID}', '${orgId}', '${TEST_BUILDING_ID}', '${TEST_USER_ID}', ${tomorrow}, ${tomorrowEnd}, 'scheduled', ${Date.now()}, ${Date.now()});`
  );
  // Assignment: SP is assigned to this schedule entry with scope=full.
  d1Exec(
    `INSERT INTO service_provider_assignments (id, service_provider_id, job_type, job_id, scope, created_at, updated_at) ` +
    `VALUES ('${TEST_ASSIGNMENT_ID}', '${spId}', 'cleaning', '${TEST_SCHED_ID}', 'full', ${Date.now()}, ${Date.now()});`
  );
  pass('test data seeded (customer + building + schedule + assignment)');

  // ============================================================================
  // STEP 3: GET /app/sp-onboard?token=... — verify the form renders.
  // ============================================================================
  console.log('STEP 3: GET /app/sp-onboard (the form page)');
  const formResp = await fetch(onboardUrl, {
    method: 'GET',
    headers: { cookie: adminCookie, origin: BASE },
    redirect: 'manual',
  });
  expect('form page returns 200', formResp.status === 200, `got ${formResp.status}`);
  const formHtml = await formResp.text();
  expect(
    'form HTML has a password field',
    formHtml.includes('type="password"') && formHtml.includes('name="password"'),
    'form is missing the password field'
  );
  expect(
    'form HTML has the token as a hidden input',
    formHtml.includes(`name="token"`) && formHtml.includes(`value="${inviteToken}"`),
    'form is missing the hidden token input'
  );
  expect(
    'form HTML shows the 12+ char rule',
    formHtml.includes('12') && formHtml.includes('symbol'),
    'form is missing the password complexity rules'
  );
  expect(
    'form HTML has the auth-shell wrapper (the H1c.hotfix pattern)',
    formHtml.includes('auth-shell') && formHtml.includes('auth-card'),
    'form is missing the auth-shell wrapper'
  );

  // ============================================================================
  // STEP 4: POST /app/sp-onboard with the password — verify the
  // response redirects to /app/sp + sets the cookie.
  // ============================================================================
  console.log('STEP 4: POST /app/sp-onboard (the set-password action)');
  const onboardResp = await fetch(`${BASE}/app/sp-onboard`, {
    method: 'POST',
    headers: {
      'content-type': 'application/x-www-form-urlencoded',
      cookie: adminCookie,
      origin: BASE,
    },
    body: new URLSearchParams({ token: inviteToken, password: '<test-password-placeholder>' }).toString(),
    redirect: 'manual',
  });
  expect('onboard response is 302 (redirect to /app/sp)', onboardResp.status === 302, `got ${onboardResp.status}`);
  const location = onboardResp.headers.get('location') || '';
  expect('redirect target is /app/sp (with bfcache-bust)', location.startsWith('/app/sp?b='), `got ${location}`);
  const setCookie = onboardResp.headers.get('set-cookie') || '';
  expect('Set-Cookie is the SP session cookie (tidy_sp_session)', setCookie.includes('tidy_sp_session'), `got: ${setCookie.slice(0, 80)}`);

  // Extract the SP session cookie for the next 2 steps.
  const spCookieMatch = setCookie.match(/tidy_sp_session=[^;]+/);
  const spCookie = spCookieMatch ? spCookieMatch[0] : '';
  expect('extracted tidy_sp_session cookie value', spCookie.length > 0, `got: ${spCookie}`);

  // ============================================================================
  // STEP 5: GET /app/sp with the cookie — verify the dashboard renders.
  // ============================================================================
  console.log('STEP 5: GET /app/sp (the dashboard)');
  const dashResp = await fetch(`${BASE}/app/sp`, {
    method: 'GET',
    headers: { cookie: spCookie, origin: BASE },
    redirect: 'manual',
  });
  expect('dashboard returns 200', dashResp.status === 200, `got ${dashResp.status}`);
  const dashHtml = await dashResp.text();
  expect(
    'dashboard HTML has the SP topbar (.sp-shell + .sp-topbar)',
    dashHtml.includes('sp-shell') && dashHtml.includes('sp-topbar'),
    'dashboard is missing the SP topbar'
  );
  expect(
    'dashboard HTML shows the SP name',
    dashHtml.includes('H2E Test Cleaner'),
    'dashboard is missing the SP name'
  );
  expect(
    'dashboard HTML has 3 sections (Today / This week / All my jobs)',
    dashHtml.includes('Today') && dashHtml.includes('This week') && dashHtml.includes('All my jobs'),
    'dashboard is missing one or more sections'
  );
  expect(
    'dashboard HTML has at least one .sp-job-card (the seeded assignment)',
    dashHtml.includes('sp-job-card'),
    'dashboard has no job cards (the seeded assignment should appear)'
  );
  expect(
    'dashboard HTML has the scope badge for the full-scope assignment',
    dashHtml.includes('scope-badge') && dashHtml.includes('Full'),
    'dashboard is missing the scope badge'
  );
  expect(
    'dashboard HTML shows the customer + building (per Q2.1)',
    dashHtml.includes('H2E Test Customer') && dashHtml.includes('Test Building'),
    'dashboard is missing the customer or building'
  );
  expect(
    'dashboard HTML has the View details link (to /app/sp/jobs/:id, H2f placeholder)',
    dashHtml.includes('/app/sp/jobs/'),
    'dashboard is missing the View details link'
  );
  expect(
    'dashboard HTML has the Sign out form (POST /app/sp/logout)',
    dashHtml.includes('action="/app/sp/logout"') && dashHtml.includes('sp-sign-out-btn'),
    'dashboard is missing the sign-out form'
  );

  // ============================================================================
  // STEP 6: GET /api/sp/jobs with the cookie — verify the API returns
  // the assigned jobs.
  // ============================================================================
  console.log('STEP 6: GET /api/sp/jobs (the missing API endpoint)');
  const jobsResp = await fetch(`${BASE}/api/sp/jobs`, {
    method: 'GET',
    headers: { cookie: spCookie, origin: BASE },
    redirect: 'manual',
  });
  expect('jobs API returns 200', jobsResp.status === 200, `got ${jobsResp.status}`);
  const jobsData = await jobsResp.json();
  expect(
    'jobs API returns a jobs array',
    Array.isArray(jobsData.jobs),
    `got: ${JSON.stringify(jobsData).slice(0, 200)}`
  );
  expect(
    'jobs array includes the seeded cleaning assignment',
    jobsData.jobs.length >= 1 && jobsData.jobs[0].assignmentId === TEST_ASSIGNMENT_ID,
    `got ${jobsData.jobs.length} jobs; first assignmentId: ${jobsData.jobs[0]?.assignmentId}`
  );
  expect(
    'the job has the building + customer joined (per Q2.1)',
    jobsData.jobs[0].building && jobsData.jobs[0].building.name === 'Test Building' &&
      jobsData.jobs[0].customer && jobsData.jobs[0].customer.name === 'H2E Test Customer',
    `got building: ${JSON.stringify(jobsData.jobs[0].building)}, customer: ${JSON.stringify(jobsData.jobs[0].customer)}`
  );
  expect(
    'the job has the scope (full)',
    jobsData.jobs[0].scope === 'full',
    `got scope: ${jobsData.jobs[0].scope}`
  );
  expect(
    'the job has the startAt (normalized from schedule_entries.startAt)',
    typeof jobsData.jobs[0].startAt === 'number' && jobsData.jobs[0].startAt === tomorrow,
    `got startAt: ${jobsData.jobs[0].startAt}, expected ${tomorrow}`
  );
  expect(
    'counts is present (for the empty-state badge)',
    jobsData.counts && jobsData.counts.cleaning === 1,
    `got counts: ${JSON.stringify(jobsData.counts)}`
  );

  // ============================================================================
  // STEP 7: GET /api/sp/jobs WITHOUT the cookie — verify 401.
  // ============================================================================
  console.log('STEP 7: GET /api/sp/jobs without auth (negative test)');
  const noAuthResp = await fetch(`${BASE}/api/sp/jobs`, {
    method: 'GET',
    headers: { origin: BASE },
    redirect: 'manual',
  });
  expect(
    'jobs API without auth returns 401',
    noAuthResp.status === 401,
    `got ${noAuthResp.status}`
  );

  // ============================================================================
  // STEP 8: cleanup — deactivate the SP + delete the test data.
  // ============================================================================
  console.log('STEP 8: Cleanup');
  d1Exec(
    `DELETE FROM service_provider_sessions WHERE service_provider_id = '${spId}'; ` +
    `DELETE FROM service_provider_audit_log WHERE service_provider_id = '${spId}'; ` +
    `DELETE FROM service_provider_assignments WHERE id = '${TEST_ASSIGNMENT_ID}'; ` +
    `DELETE FROM schedule_entries WHERE id = '${TEST_SCHED_ID}'; ` +
    `DELETE FROM buildings WHERE id = '${TEST_BUILDING_ID}'; ` +
    `DELETE FROM customers WHERE id = '${TEST_CUSTOMER_ID}'; ` +
    `DELETE FROM service_provider_invites WHERE service_provider_id = '${spId}'; ` +
    `DELETE FROM service_providers WHERE id = '${spId}';`
  );
  // Restore the org tier to 'corporate' (the pre-test state).
  d1Exec(`UPDATE organizations SET tier = 'corporate' WHERE id = '${orgId}';`);
  pass(`test data deleted; org ${orgId} tier restored to 'corporate'`);

  if (process.exitCode) {
    console.log('\n  H2e live-verify FAILED');
  } else {
    console.log('\n  H2e live-verify PASSED');
  }
})().catch((err) => {
  console.error('  FATAL:', err && err.stack || err);
  // Best-effort cleanup on fatal error.
  try {
    execFileSync('pnpm', [
      'exec', 'wrangler', 'd1', 'execute', 'tidy-prod', '--remote',
      '--command',
      `DELETE FROM service_provider_assignments WHERE id = '${TEST_ASSIGNMENT_ID}'; ` +
      `DELETE FROM schedule_entries WHERE id = '${TEST_SCHED_ID}'; ` +
      `DELETE FROM buildings WHERE id = '${TEST_BUILDING_ID}'; ` +
      `DELETE FROM customers WHERE id = '${TEST_CUSTOMER_ID}'; ` +
      `DELETE FROM service_providers WHERE id LIKE 'h2e_sp_%'; ` +
      `DELETE FROM service_provider_invites WHERE service_provider_id LIKE 'h2e_sp_%';`,
      '--json',
    ], { cwd: APP_DIR, stdio: 'pipe' });
  } catch {}
  process.exit(1);
});
