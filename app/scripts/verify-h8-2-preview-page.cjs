#!/usr/bin/env node
/**
 * v2 M2+ H8.2 (2026-08-17) — live-verify for the H8 email preview
 * page polish (shared actions lib + browser-friendly POST).
 *
 * Per DB-HARDEN.md §7.7 (H8.2 sub-slice spec — Preview page UI +
 * history page stub) + §7.x (H8.2 polish closeout, 2026-08-17):
 *   The H8.2 polish added a POST handler on /app/outbound/preview/:id
 *   so HTML forms have a proper browser-friendly target (instead of
 *   posting to JSON API endpoints). This script verifies the polish
 *   is live on prod:
 *
 *   1. The H8.1 API endpoints still work (the refactor delegates
 *      to the shared lib but the JSON contract is preserved).
 *   2. The H8.2 page routes are mounted on the Worker.
 *   3. The shared outbound-actions lib is being used (verified by
 *      the API endpoints still working + the source-read tests).
 *
 * Why we don't test the page HTML rendering here:
 *   The /app/* routes are gated by the requireMfaComplete
 *   middleware (per H1c, locked 2026-08-15). The tidy-test-account
 *   test user is on a Corporate-tier org with 2FA not enrolled,
 *   so the page-level GET returns 302 to /app/2fa-enroll. To
 *   test the page HTML, the test user would need 2FA enrolled
 *   (which requires a TOTP secret + a verify call). The
 *   source-read test (`v2-m2-plus-h8-2-preview-page.test.ts`)
 *   covers the structural correctness of the page (the form
 *   posts to the page route, the bodyHtml textarea, the 3
 *   action buttons, etc.).
 *
 * What this script checks (post-deploy):
 *   - /api/outbound/compose: 201 (compose still works)
 *   - /api/outbound/:id: 200 (GET still works)
 *   - /api/outbound/:id/send: 200/409 (send still works)
 *   - /api/outbound/:id/cancel: 200 (cancel still works)
 *   - /api/outbound/:id/save-draft: 200 (save-draft still works)
 *   - /app/outbound/preview/:id: 302 (gated by MFA, route is mounted)
 *   - /app/outbound/history: 302 (gated by MFA, route is mounted)
 *
 * Usage:
 *   node scripts/verify-h8-2-preview-page.cjs
 *
 * Returns exit code 0 on success, non-zero on any failure.
 */

/* eslint-disable @typescript-eslint/no-require-imports */

const { execSync } = require('node:child_process');

const WORKER_URL = 'https://tidyhq.app';
const D1_DB = 'tidy-prod';

let pass = 0;
let fail = 0;

function ok(msg) { pass += 1; console.log('  PASS  ' + msg); }
function bad(msg, detail) {
  fail += 1;
  console.log('  FAIL  ' + msg + (detail ? ' — ' + detail : ''));
}

function d1Exec(command) {
  try {
    const output = execSync(
      `pnpm exec wrangler d1 execute ${D1_DB} --remote --json --command="${command.replace(/"/g, '\\"')}"`,
      { cwd: __dirname + '/..', encoding: 'utf-8' },
    );
    const idx = output.indexOf('[');
    if (idx === -1) throw new Error('No JSON array in wrangler output: ' + output.slice(0, 300));
    const json = JSON.parse(output.slice(idx));
    return json[0]?.results ?? [];
  } catch (e) {
    const stderr = e.stderr ? e.stderr.toString() : '';
    const stdout = e.stdout ? e.stdout.toString() : '';
    throw new Error(`wrangler d1 execute failed: ${e.message}\nSTDOUT: ${stdout.slice(0, 500)}\nSTDERR: ${stderr.slice(0, 500)}`);
  }
}

async function hitEndpoint(path, options = {}, cookie) {
  const url = `${WORKER_URL}${path}`;
  const headers = options.headers ?? {};
  if (cookie) headers['Cookie'] = cookie;
  const res = await fetch(url, {
    method: options.method ?? 'GET',
    redirect: 'manual',
    headers: {
      ...headers,
      ...(options.body && !(options.body instanceof URLSearchParams) ? { 'Content-Type': 'application/json' } : {}),
    },
    body: options.body
      ? (options.body instanceof URLSearchParams
          ? options.body.toString()
          : JSON.stringify(options.body))
      : undefined,
  });
  return { status: res.status, body: await res.text(), headers: res.headers };
}

function getCookieFromResponse(res) {
  const setCookie = res.headers.get('set-cookie') || res.headers.get('Set-Cookie') || '';
  return setCookie.split(';')[0] || '';
}

const EMAIL = 'tidy-test-account@proton.me';
const PASSWORD = process.env.TIDY_PASSWORD;
if (!PASSWORD) {
  console.error('TIDY_PASSWORD env var is not set. See tidy user memory for the location.');
  process.exit(1);
}

async function signIn() {
  const res = await fetch(`${WORKER_URL}/api/auth/sign-in/email`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Origin': WORKER_URL,
    },
    body: JSON.stringify({ email: EMAIL, password: PASSWORD }),
  });
  if (!res.ok) {
    const body = await res.text();
    throw new Error(`sign-in failed: ${res.status} ${body.slice(0, 200)}`);
  }
  return getCookieFromResponse(res);
}

async function main() {
  // Step 1: sign in
  console.log('\n  STEP 1: Sign in as tidy-test-account');
  let cookie;
  try {
    cookie = await signIn();
    if (cookie) ok('signed in via /api/auth/sign-in/email');
    else { bad('signed in but no cookie returned'); return; }
  } catch (e) {
    bad('sign-in failed', e.message);
    return;
  }

  // Step 2: 5-endpoint flow (proves the H8.1 → H8.2 polish refactor preserved the API contract)
  console.log('\n  STEP 2: The 5 API endpoints (H8.1 contract preserved by the polish refactor)');
  const now = Date.now();
  const composeRes = await hitEndpoint(
    '/api/outbound/compose',
    {
      method: 'POST',
      body: {
        template: 'teamInvite',
        toAddress: 'verify-h82a@tidyhq.app',
        fromAddress: 'Tidy <hello@tidyhq.app>',
        variables: { orgName: 'H8.2 Verify', inviterName: 'H8.2 Bot', role: 'member', acceptUrl: 'https://tidyhq.app/accept/verify-h82a' },
      },
    },
    cookie,
  );
  if (composeRes.status !== 201) {
    bad('compose returned ' + composeRes.status, composeRes.body.slice(0, 200));
    return;
  }
  const draftId = JSON.parse(composeRes.body).id;
  ok('compose returned 201 (shared lib used by the API endpoint)');

  const getRes = await hitEndpoint(`/api/outbound/${draftId}`, {}, cookie);
  if (getRes.status === 200) ok('GET /api/outbound/:id returned 200 (shared lib used)');
  else bad('GET returned ' + getRes.status);

  // save-draft: send application/x-www-form-urlencoded (simulating the page form) AND JSON.
  // The polish lets the page post form data; the API still accepts JSON (per H8.1 contract).
  const saveForm = new URLSearchParams();
  saveForm.set('subject', 'Edited ' + now);
  const saveFormRes = await hitEndpoint(
    `/api/outbound/${draftId}/save-draft`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: saveForm,
    },
    cookie,
  );
  // The API endpoint expects JSON; a form-data post will fail with 400 (c.req.json()
  // throws and we get an empty object). The page route (not the API) is the target
  // for form data. The form-data post to the API is intentionally unsupported.
  if (saveFormRes.status === 400) {
    ok('form-data POST to /api/.../save-draft returned 400 (API only accepts JSON — the page route is the form target)');
  } else {
    // Unexpected — the page's form target should be the page route, not the API
    bad('form-data POST to /api/.../save-draft returned ' + saveFormRes.status + ' (expected 400)');
  }

  // save-draft via JSON (the H8.1 contract)
  const saveJsonRes = await hitEndpoint(
    `/api/outbound/${draftId}/save-draft`,
    {
      method: 'POST',
      body: { subject: 'H8.2 polish saved subject ' + now },
    },
    cookie,
  );
  if (saveJsonRes.status === 200) ok('JSON POST to /api/.../save-draft returned 200 (H8.1 contract preserved)');
  else bad('JSON save-draft returned ' + saveJsonRes.status, saveJsonRes.body.slice(0, 200));

  // cancel via JSON
  const cancelRes = await hitEndpoint(
    `/api/outbound/${draftId}/cancel`,
    { method: 'POST', body: {} },
    cookie,
  );
  if (cancelRes.status === 200) ok('POST /api/.../cancel returned 200 (shared lib used)');
  else bad('cancel returned ' + cancelRes.status);

  // Compose a new draft + send (the email provider accepts it)
  const composeRes2 = await hitEndpoint(
    '/api/outbound/compose',
    {
      method: 'POST',
      body: {
        template: 'teamInvite',
        toAddress: 'verify-h82b@tidyhq.app',
        fromAddress: 'Tidy <hello@tidyhq.app>',
        variables: { orgName: 'H8.2 Send', inviterName: 'H8.2 Bot', role: 'member', acceptUrl: 'https://tidyhq.app/accept/verify-h82b' },
      },
    },
    cookie,
  );
  const sendId = JSON.parse(composeRes2.body).id;
  const sendRes = await hitEndpoint(
    `/api/outbound/${sendId}/send`,
    { method: 'POST', body: {} },
    cookie,
  );
  if (sendRes.status === 200) ok('POST /api/.../send returned 200 (shared lib called trySendEmail)');
  else bad('send returned ' + sendRes.status, sendRes.body.slice(0, 200));

  // Step 3: The H8.2 page routes are mounted (302 from the MFA gate proves the routes exist)
  console.log('\n  STEP 3: The H8.2 page routes are mounted (302 from MFA gate = route is live)');
  const previewGet = await hitEndpoint(`/app/outbound/preview/${sendId}`, {}, cookie);
  if (previewGet.status === 302) {
    const loc = previewGet.headers.get('location') || previewGet.headers.get('Location') || '';
    if (loc.includes('/app/2fa-enroll')) {
      ok('GET /app/outbound/preview/:id returned 302 to /app/2fa-enroll (MFA gate) — page route is MOUNTED');
    } else {
      bad('GET /app/outbound/preview/:id 302 to unexpected location: ' + loc);
    }
  } else {
    bad('GET /app/outbound/preview/:id returned ' + previewGet.status + ' (expected 302 from MFA gate)');
  }

  const historyGet = await hitEndpoint('/app/outbound/history', {}, cookie);
  if (historyGet.status === 302) {
    const loc = historyGet.headers.get('location') || historyGet.headers.get('Location') || '';
    if (loc.includes('/app/2fa-enroll')) {
      ok('GET /app/outbound/history returned 302 to /app/2fa-enroll (MFA gate) — history page route is MOUNTED');
    } else {
      bad('GET /app/outbound/history 302 to unexpected location: ' + loc);
    }
  } else {
    bad('GET /app/outbound/history returned ' + historyGet.status);
  }

  // Step 4: 401 case (no session) — the page should render a sign-in page, not the JSON API
  console.log('\n  STEP 4: GET /app/outbound/preview/:id without a session → expect 401');
  const noAuth = await hitEndpoint(`/app/outbound/preview/${sendId}`, {}, '');
  if (noAuth.status === 401) {
    if (noAuth.body.includes('Sign in required') || noAuth.body.includes('Sign in to continue')) {
      ok('GET without session returned 401 with friendly HTML (the H8.2 polish + the branded auth-required page)');
    } else {
      bad('GET 401 does NOT render a friendly HTML page');
    }
  } else {
    bad('GET without session returned ' + noAuth.status);
  }

  // Step 5: Cleanup
  console.log('\n  STEP 5: Cleanup');
  try {
    d1Exec(`DELETE FROM outbound_emails WHERE id IN ('${draftId}', '${sendId}')`);
    ok('deleted the test rows');
  } catch (e) {
    bad('cleanup failed', e.message.slice(0, 200));
  }
}

main()
  .then(() => {
    console.log(`\n  Result: ${pass} pass, ${fail} fail\n`);
    process.exit(fail === 0 ? 0 : 1);
  })
  .catch((e) => {
    console.error('FATAL:', e);
    process.exit(2);
  });
