#!/usr/bin/env node
/**
 * v2 M2+ H5.7.2 (2026-08-17) — Topbar pill events popover
 * live-verify.
 *
 * Per DB-HARDEN.md §5.26 (H5.7.2 spec — topbar pill click
 * handler / dashboard): the topbar "Live" pill is a button
 * that toggles an events popover on click. The popover shows:
 *   - the count of events in the last hour
 *   - the most recent event (type + actor + relative time)
 *   - a "View all activity →" link
 *
 * The H5.7.2 work is JS-driven (the click handler is in the
 * topbarPillScript() IIFE). This is an HTML-level verify
 * (curl + grep) that checks the popover structure is in the
 * rendered HTML. The actual click behavior is JS-driven and
 * would need a real browser to verify (the H5.7 SSE
 * round-trip is covered by `verify-h5-7-topbar-realtime.cjs`).
 *
 * Flow:
 *   0. Sign in as tidy-test-account.
 *   1. Fetch /app/billing (HTML).
 *   2. Assert the rendered HTML has the .realtime-topbar-pill-wrap
 *      container + the button + the popover.
 *   3. Assert the popover has the count badge + last-event
 *      container + view-all link.
 *   4. Assert the popover is hidden by default (data-events-popover[hidden]).
 *   5. Fetch /portal/login (customer portal — no session needed).
 *   6. Assert the customer portal has the same wrap + popover
 *      structure + a portal-specific activityHref.
 *   7. Cleanup: sign out.
 */
const BASE = 'https://tidyhq.app';
let cookie = '';

async function signIn() {
  const password = process.env.TIDY_PASSWORD;
  if (!password) {
    throw new Error('TIDY_PASSWORD env var not set.');
  }
  const res = await fetch(`${BASE}/api/auth/sign-in/email`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: BASE },
    body: JSON.stringify({ email: 'tidy-test-account@proton.me', password }),
  });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`sign-in failed: ${res.status} ${text}`);
  }
  const setCookie = res.headers.get('set-cookie');
  if (setCookie) {
    cookie = setCookie.split(',').map((c) => c.split(';')[0]).join('; ');
  }
}

async function fetchPage(path) {
  const res = await fetch(`${BASE}${path}`, {
    headers: { cookie, accept: 'text/html' },
    redirect: 'follow',
  });
  if (!res.ok) {
    return { status: res.status, html: '' };
  }
  return { status: res.status, html: await res.text() };
}

async function main() {
  let passed = 0;
  let failed = 0;
  const assert = (label, cond) => {
    if (cond) {
      console.log(`  ✓ ${label}`);
      passed++;
    } else {
      console.log(`  ✗ ${label}`);
      failed++;
    }
  };
  const step = (msg) => console.log(msg);

  await signIn();
  step('  (signed in as tidy-test-account)');

  // 1. Fetch a non-realtime page (the billling page has no
  //    per-page handler, so the topbar toast fan-out is
  //    active and the popover is the only event surface).
  const billingPage = await fetchPage('/app/billing');
  step('--- Assertion 1: office topbar pill + popover on /app/billing ---');
  assert(
    '/app/billing returns 200',
    billingPage.status === 200
  );
  assert(
    'the topbar pill is in a .realtime-topbar-pill-wrap (the H5.7.2 wrap)',
    /class="realtime-topbar-pill-wrap"/.test(billingPage.html)
  );
  assert(
    'the wrap has the [data-events-wrap] anchor',
    /<div class="realtime-topbar-pill-wrap"\s+data-events-wrap/.test(billingPage.html)
  );
  assert(
    'the pill is a <button> (was a <span> pre-H5.7.2)',
    /<button[^>]*class="realtime-topbar-pill"/.test(billingPage.html)
  );
  assert(
    'the pill button has data-events-toggle (the IIFE click handler anchor)',
    /<button[^>]*class="realtime-topbar-pill"[\s\S]{0,400}?data-events-toggle/.test(billingPage.html)
  );
  assert(
    'the pill has aria-haspopup="true" (popover semantics)',
    /<button[^>]*class="realtime-topbar-pill"[\s\S]{0,400}?aria-haspopup="true"/.test(billingPage.html)
  );
  assert(
    'the pill has aria-expanded="false" initially (popover closed)',
    /<button[^>]*class="realtime-topbar-pill"[\s\S]{0,400}?aria-expanded="false"/.test(billingPage.html)
  );

  await step('--- Assertion 2: popover is hidden by default + has the right structure ---');
  assert(
    'the popover element is in the HTML (data-events-popover)',
    /data-events-popover/.test(billingPage.html)
  );
  assert(
    'the popover is hidden by default (data-events-popover[hidden] OR data-events-popover hidden)',
    /<div class="realtime-topbar-pill-popover"[^>]*data-events-popover[^>]*hidden/.test(billingPage.html) ||
      /<div class="realtime-topbar-pill-popover"[^>]*hidden[^>]*data-events-popover/.test(billingPage.html)
  );
  assert(
    'the popover has the count label (data-events-count-label)',
    /data-events-count-label/.test(billingPage.html)
  );
  assert(
    'the popover has the last-event container (data-events-last)',
    /data-events-last/.test(billingPage.html)
  );
  assert(
    'the popover has the count badge (data-events-count, hidden by default)',
    /<span class="realtime-topbar-pill-count"[\s\S]{0,80}?hidden/.test(billingPage.html)
  );
  assert(
    'the popover has the "View all activity" link (data-events-view-all)',
    /data-events-view-all/.test(billingPage.html) && /View all activity/.test(billingPage.html)
  );
  assert(
    'the activityHref links to /app/team/activity (the H3 page) for office users',
    /href="\/app\/team\/activity"/.test(billingPage.html)
  );

  await step('--- Assertion 3: customer portal also has the pill + popover ---');
  const portalPage = await fetchPage('/portal/login');
  assert(
    '/portal/login returns 200',
    portalPage.status === 200
  );
  assert(
    'the portal topbar has the .realtime-topbar-pill-wrap',
    /class="realtime-topbar-pill-wrap"/.test(portalPage.html)
  );
  assert(
    'the portal popover has data-events-popover + data-events-view-all',
    /data-events-popover/.test(portalPage.html) && /data-events-view-all/.test(portalPage.html)
  );
  assert(
    'the portal activityHref links to /portal/dashboard (the customer dashboard, NOT /app/team/activity)',
    /href="\/portal\/dashboard"/.test(portalPage.html)
  );

  step(`Total: ${passed} passed, ${failed} failed`);
  process.exit(failed > 0 ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
