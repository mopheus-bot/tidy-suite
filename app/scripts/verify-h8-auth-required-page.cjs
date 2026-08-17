#!/usr/bin/env node
/**
 * v2 M2+ H8 (2026-08-16) — Tidy-branded auth-required page live-verify.
 *
 * Per DB-HARDEN.md §2.19 (H8 plan, locked 2026-08-16):
 *   H8 ships the branded 401 page that renders when a
 *   browser navigates to a gated page without a session.
 *   The 3 auth middlewares (requireAuth, requireCustomer,
 *   requireServiceProvider) detect "wants HTML" (URL path
 *   + Sec-Fetch-Dest + Accept header) and render the
 *   branded page instead of returning raw JSON.
 *
 * This script exercises the end-to-end flow against
 * tidyhq.app:
 *   1. GET /portal/dashboard with Accept: text/html
 *      (browser navigation) → 401, response is HTML
 *      with the branded "Sign in to the customer portal"
 *      copy + the /portal/login CTA
 *   2. GET /portal/dashboard with Accept: application/json
 *      (API client) → 401, response is JSON
 *   3. GET /portal/dashboard with Sec-Fetch-Dest: document
 *      (modern browser nav) → 401, response is HTML
 *   4. GET /app/api/dashboard/widgets/xxx/html with
 *      Accept: text/html (the dashboard widget sub-resource
 *      fetch) → 401, response is JSON (URL path wins over
 *      Accept header)
 *   5. GET /app?b=1 (the actual /app/* entry point; the
 *      sign-in form lives at /app, not /app/sign-in) to
 *      confirm it still renders (the H8 slice doesn't
 *      change the public sign-in flow)
 *   6. GET /app/sp (Accept: text/html) → 401 + SP-branded HTML
 *   7. GET /app/prospects (Accept: text/html) → 401 + branded
 *      HTML with the requireAuth message. /app/prospects is
 *      mounted to `appProspectsOverview` which uses
 *      `appProspectsOverview.use('/', requireAuth)` — a real
 *      auth-gated /app/* page (verified via grep on the
 *      source). The earlier live-verify mistakenly used
 *      /app/sign-in and /app/dashboard, but those URLs don't
 *      exist (the sign-in form lives at /app; /app/dashboard
 *      is the wrong path — the real dashboard is at /app).
 *      /app/prospects is the correct test for the requireAuth
 *      HTML branch.
 *
 * curl-based (no Playwright). Idempotent. Re-runnable.
 *
 * Run from the project root:
 *   node scripts/verify-h8-auth-required-page.cjs
 */

/* eslint-disable @typescript-eslint/no-require-imports */
const BASE = process.env.BASE || 'https://tidyhq.app';

let passCount = 0;
let failCount = 0;
function pass(msg) { passCount++; console.log(`  PASS: ${msg}`); }
function fail(msg) { failCount++; console.error(`  FAIL: ${msg}`); process.exitCode = 1; }
function expect(label, cond, detail) {
  if (cond) pass(label);
  else fail(`${label} — ${detail}`);
}

async function main() {
  console.log('='.repeat(60));
  console.log('H8 live-verify — Tidy-branded auth-required page');
  console.log('='.repeat(60));
  console.log(`BASE: ${BASE}`);
  console.log('');

  // ------------------------------------------------------------------
  // 1. /portal/dashboard without session + Accept: text/html
  // ------------------------------------------------------------------
  console.log('1. GET /portal/dashboard (Accept: text/html) — branded 401');
  const portalHtml = await fetch(`${BASE}/portal/dashboard`, {
    headers: { accept: 'text/html' },
    redirect: 'manual',
  });
  expect('status is 401', portalHtml.status === 401, `status=${portalHtml.status}`);
  const portalHtmlBody = await portalHtml.text();
  expect(
    'response is HTML (not JSON)',
    portalHtmlBody.startsWith('<!doctype') || portalHtmlBody.startsWith('<!DOCTYPE'),
    `body starts with: ${portalHtmlBody.slice(0, 80)}`
  );
  expect(
    'HTML has the customer-portal branded title',
    portalHtmlBody.includes('Sign in to the customer portal'),
    'branded title missing'
  );
  expect(
    'HTML has the /portal/login CTA',
    portalHtmlBody.includes('href="/portal/login"') &&
      portalHtmlBody.includes('Sign in to portal'),
    '/portal/login CTA missing'
  );
  expect(
    'HTML is NOT JSON',
    !portalHtmlBody.startsWith('{'),
    'response is JSON, not HTML'
  );

  // ------------------------------------------------------------------
  // 2. /portal/dashboard without session + Accept: application/json
  // ------------------------------------------------------------------
  console.log('');
  console.log('2. GET /portal/dashboard (Accept: application/json) — JSON 401');
  const portalJson = await fetch(`${BASE}/portal/dashboard`, {
    headers: { accept: 'application/json' },
    redirect: 'manual',
  });
  expect('status is 401', portalJson.status === 401, `status=${portalJson.status}`);
  const portalJsonBody = await portalJson.text();
  expect(
    'response is JSON',
    portalJsonBody.startsWith('{'),
    `body starts with: ${portalJsonBody.slice(0, 80)}`
  );
  const portalJsonParsed = JSON.parse(portalJsonBody);
  expect(
    'JSON has the unauthorized error code',
    portalJsonParsed.error === 'unauthorized',
    JSON.stringify(portalJsonParsed)
  );
  expect(
    'JSON message references the customer portal',
    portalJsonParsed.message === 'Sign in to the customer portal.',
    JSON.stringify(portalJsonParsed)
  );

  // ------------------------------------------------------------------
  // 3. /portal/dashboard with Sec-Fetch-Dest: document
  // ------------------------------------------------------------------
  console.log('');
  console.log('3. GET /portal/dashboard (Sec-Fetch-Dest: document) — branded 401');
  const portalSec = await fetch(`${BASE}/portal/dashboard`, {
    headers: { 'sec-fetch-dest': 'document' },
    redirect: 'manual',
  });
  expect('status is 401', portalSec.status === 401, `status=${portalSec.status}`);
  const portalSecBody = await portalSec.text();
  expect(
    'Sec-Fetch-Dest: document → HTML',
    portalSecBody.startsWith('<!doctype') || portalSecBody.startsWith('<!DOCTYPE'),
    `body starts with: ${portalSecBody.slice(0, 80)}`
  );
  expect(
    'HTML has the customer-portal branded title',
    portalSecBody.includes('Sign in to the customer portal'),
    'branded title missing'
  );

  // ------------------------------------------------------------------
  // 4. /app/api/dashboard/widgets/xxx/html — URL path wins
  // ------------------------------------------------------------------
  console.log('');
  console.log('4. GET /app/api/dashboard/widgets/xxx/html (Accept: text/html) — JSON 401 (URL path wins)');
  // The widget id doesn't have to be real — the middleware
  // fires before the route handler. We just need to hit an
  // /app/api/* path to verify the URL-path rule.
  const widgetResp = await fetch(`${BASE}/app/api/dashboard/widgets/test-id/html`, {
    headers: { accept: 'text/html' },
    redirect: 'manual',
  });
  expect('status is 401', widgetResp.status === 401, `status=${widgetResp.status}`);
  const widgetBody = await widgetResp.text();
  expect(
    'response is JSON (URL path beats Accept header)',
    widgetBody.startsWith('{'),
    `body starts with: ${widgetBody.slice(0, 80)}`
  );

  // ------------------------------------------------------------------
  // 5. /app (the actual /app/* entry point) still renders
  // ------------------------------------------------------------------
  // The sign-in form lives at /app (not /app/sign-in). For
  // signed-out visitors, the page renders the sign-in form
  // (200). This confirms the H8 slice didn't break the
  // public sign-in flow.
  console.log('');
  console.log('5. GET /app — public sign-in page still renders');
  const signInResp = await fetch(`${BASE}/app?b=${Date.now()}`, {
    headers: { accept: 'text/html' },
    redirect: 'manual',
  });
  expect('sign-in page returns 200', signInResp.status === 200, `status=${signInResp.status}`);
  const signInBody = await signInResp.text();
  expect(
    'sign-in page has the expected Tidy brand markup',
    signInBody.includes('auth-shell') || signInBody.includes('Tidy'),
    'sign-in page markup missing'
  );

  // ------------------------------------------------------------------
  // 6. /app/sp (SP dashboard) without session — branded 401
  // ------------------------------------------------------------------
  console.log('');
  console.log('6. GET /app/sp (Accept: text/html) — SP branded 401');
  const spResp = await fetch(`${BASE}/app/sp`, {
    headers: { accept: 'text/html' },
    redirect: 'manual',
  });
  expect('status is 401', spResp.status === 401, `status=${spResp.status}`);
  const spBody = await spResp.text();
  expect(
    'SP response is HTML (not JSON)',
    spBody.startsWith('<!doctype') || spBody.startsWith('<!DOCTYPE'),
    `body starts with: ${spBody.slice(0, 80)}`
  );
  expect(
    'SP HTML has the SP-specific branded title',
    spBody.includes('Sign in to view your jobs'),
    'SP branded title missing'
  );
  expect(
    'SP HTML has the /app/sp-onboard CTA',
    spBody.includes('href="/app/sp-onboard"') &&
      spBody.includes('Enter invite code'),
    'SP CTA missing'
  );

  // ------------------------------------------------------------------
  // 7. /app/prospects (a requireAuth-gated /app/* page) — branded 401
  // ------------------------------------------------------------------
  // /app/prospects is mounted to appProspectsOverview, which
  // uses `appProspectsOverview.use('/', requireAuth)`. This
  // is a real auth-gated /app/* page. The H8 fix means a
  // signed-out browser navigation gets the branded 401 page
  // (not the old JSON 401).
  console.log('');
  console.log('7. GET /app/prospects (Accept: text/html) — requireAuth branded 401');
  const appResp = await fetch(`${BASE}/app/prospects`, {
    headers: { accept: 'text/html' },
    redirect: 'manual',
  });
  expect('status is 401', appResp.status === 401, `status=${appResp.status}`);
  const appBody = await appResp.text();
  expect(
    'app response is HTML',
    appBody.startsWith('<!doctype') || appBody.startsWith('<!DOCTYPE'),
    `body starts with: ${appBody.slice(0, 80)}`
  );
  expect(
    'app HTML has the requireAuth branded title',
    appBody.includes('Sign in to continue'),
    'requireAuth branded title missing'
  );
  expect(
    'app HTML has the /app/sign-in CTA',
    appBody.includes('href="/app/sign-in"'),
    'requireAuth CTA href missing'
  );
  expect(
    'app HTML has the Sign in CTA button text',
    appBody.includes('Sign in'),
    'requireAuth CTA text missing'
  );

  // ------------------------------------------------------------------
  // Summary
  // ------------------------------------------------------------------
  console.log('');
  console.log('='.repeat(60));
  console.log(`Summary: ${passCount} pass, ${failCount} fail`);
  console.log('='.repeat(60));
  if (failCount > 0) process.exit(1);
}

main().catch((err) => {
  console.error('FATAL:', err);
  process.exit(1);
});
