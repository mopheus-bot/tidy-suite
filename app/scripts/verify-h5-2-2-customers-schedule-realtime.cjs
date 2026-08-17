#!/usr/bin/env node
/**
 * v2 M2+ H5.2.2 (2026-08-17) — Customer-schedule page realtime
 * mirror live-verify.
 *
 * Per DB-HARDEN.md §5.23 (H5.2.2 spec — customer-schedule page
 * mirror): the customer-schedule page (`/app/customers/schedule`)
 * inlines the dispatchRealtimeScript() + the
 * window.__scheduleStatusPill global. The H5.2.1 publish contract
 * is unchanged — the same `crew_clock_in` / `crew_clock_out`
 * events that flip the dispatch board's entry card also flip
 * the customer-schedule's entry card (because both have the
 * same `data-entity-card="scheduleEntry"` + `data-entity-id="<id>"`
 * + `.entry-pill` structure, per the V3 IA shared-popup contract).
 *
 * This is an HTML-level verify (curl + grep). The H5.2 SSE
 * round-trip is covered by `verify-h5-2-dispatch-realtime.cjs`
 * (the H5.2.2 work doesn't change the publish contract). The
 * H5.2.2 specific assertion is: the customer-schedule page
 * inlines the dispatchRealtimeScript + the status-pill global.
 *
 * Flow:
 *   0. Sign in as tidy-test-account.
 *   1. Fetch /app/customers/schedule (HTML).
 *   2. Assert the response HTML contains the
 *      window.__scheduleStatusPill global.
 *   3. Assert the response HTML contains the
 *      `function flipEntryCardStatus` (the H5.2.1 helper inside
 *      dispatchRealtimeScript) — confirms the IIFE is inlined.
 *   4. Assert the response HTML contains a [data-entity-card="scheduleEntry"]
 *      card (the entry cards the IIFE will update).
 *   5. Cleanup: sign out.
 */
const BASE = 'https://tidyhq.app';
let cookie = '';

async function step(msg) {
  console.log(msg);
}

async function signIn() {
  // Use the same tidy-test-account sign-in pattern as the other
  // verify scripts. The seed user is tidy-test-account (per the
  // TIDY_PASSWORD env var at _audit_sweep_2026-08-11/.env).
  const password = process.env.TIDY_PASSWORD;
  if (!password) {
    throw new Error('TIDY_PASSWORD env var not set. Export it from _audit_sweep_2026-08-11/.env.');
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
    // Extract the better-auth session cookie. The cookie
    // name varies (better-auth.session_token, etc.) — we
    // grab all cookies from the response.
    cookie = setCookie.split(',').map((c) => c.split(';')[0]).join('; ');
  }
}

async function fetchPage(path) {
  const res = await fetch(`${BASE}${path}`, {
    headers: { cookie, accept: 'text/html' },
  });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`GET ${path} failed: ${res.status} ${text.slice(0, 200)}`);
  }
  return res.text();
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

  await signIn();
  await step('  (signed in as tidy-test-account)');

  // 1. Fetch the customer-schedule page.
  const html = await fetchPage('/app/customers/schedule?from=0');
  await step('--- Assertion 1: window.__scheduleStatusPill global inlined ---');
  assert(
    'window.__scheduleStatusPill = ${...SCHEDULE_STATUS_PILL} is in the HTML',
    /window\.__scheduleStatusPill\s*=\s*\{/.test(html)
  );

  await step('--- Assertion 2: dispatchRealtimeScript IIFE inlined (function flipEntryCardStatus) ---');
  assert(
    'flipEntryCardStatus helper is in the inlined IIFE',
    /function\s+flipEntryCardStatus\s*\(/.test(html)
  );

  await step('--- Assertion 3: entry cards have data-entity-card="scheduleEntry" ---');
  assert(
    '[data-entity-card="scheduleEntry"] cards are rendered',
    /data-entity-card="scheduleEntry"/.test(html)
  );

  await step('--- Cleanup ---');
  await step(`Total: ${passed} passed, ${failed} failed`);
  process.exit(failed > 0 ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
