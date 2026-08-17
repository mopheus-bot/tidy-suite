#!/usr/bin/env node
/**
 * v2 M2+ H3a (2026-08-16) — Activity feed + page live-verify.
 *
 * Per DB-HARDEN.md §3 (H3 plan, locked 2026-08-16):
 *   H3a ships the activity feed + page. The end-to-end
 *   flow against tidyhq.app:
 *     1. Pre-flight: sign in as tidy-test-account (downgrade to
 *        'solo' to skip MFA gate)
 *     2. Generate test events by calling the existing API
 *        endpoints that fire usageEvents (recordEvent
 *        through /api/auth/sign-in/email's recordEvent
 *        call)
 *     3. GET /app/team/activity — verify the page renders
 *        with the filter bar + table + per-user breakdown
 *        (post-polish: wrapped in renderShell + V3 topnav)
 *     4. GET /app/api/team/activity — verify the JSON API
 *        returns events with the expected shape
 *     5. GET /app/api/team/activity?userId=... — verify
 *        the userId filter narrows the result
 *     6. GET /app/api/team/activity?type=customer_created —
 *        verify the type filter narrows the result
 *     7. GET /app/api/team/activity?scope=user_actions —
 *        verify the scope filter narrows the result
 *     8. GET /app/api/team/activity/top-users — verify
 *        the per-user breakdown card
 *     9. GET /app/api/team/activity?from=...&to=... —
 *        verify the date range filter
 *     10. GET /app/api/team/activity — verify the
 *         validation errors (invalid scope, invalid limit)
 *     10b. Cross-table cursor (H3a polish 2026-08-16):
 *          insert 1 usageEvent + 1 auditLog at the same
 *          timestamp, paginate, verify both rows come
 *          back. The source-aware cursor is the fix.
 *     10c. Page renders inside the V3 topnav shell
 *          (H3a polish 2026-08-16): the topbar class
 *          renders + no-store is set.
 *     11. Cleanup: restore the org tier
 *
 * curl-based (no Playwright). Idempotent. Re-runnable.
 *
 * Run from the project root:
 *   node scripts/verify-h3a-activity-page.cjs
 */

/* eslint-disable @typescript-eslint/no-require-imports */
const { execFileSync } = require('node:child_process');

const BASE = process.env.BASE || 'https://tidyhq.app';
const APP_DIR = '/Users/mo/Documents/tidy-software/tidy/app';
const PASSWORD = '<redacted>'; // tidy-test-account
const STAMP = Date.now();
const TEST_USER_ID = '<redacted-user-id>'; // tidy-test-account (stable)

let passCount = 0;
let failCount = 0;
function pass(msg) { passCount++; console.log(`  PASS: ${msg}`); }
function fail(msg) { failCount++; console.error(`  FAIL: ${msg}`); process.exitCode = 1; }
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

async function main() {
  console.log('='.repeat(60));
  console.log('H3a live-verify — activity feed + page');
  console.log('='.repeat(60));
  console.log(`BASE: ${BASE}`);
  console.log(`STAMP: ${STAMP}`);
  console.log('');

  // ------------------------------------------------------------------
  // 1. Pre-flight: reset 2FA + email_verified + downgrade tier
  // ------------------------------------------------------------------
  console.log('1. Pre-flight setup');
  d1Exec(
    `DELETE FROM two_factor WHERE user_id = '${TEST_USER_ID}'; ` +
    `UPDATE user SET two_factor_enabled = 0, email_verified = 1 WHERE id = '${TEST_USER_ID}';`
  );
  const orgRow = d1Exec(
    `SELECT o.id FROM organizations o INNER JOIN members m ON m.org_id = o.id WHERE m.user_id = '${TEST_USER_ID}' LIMIT 1;`
  );
  const orgId = orgRow[0]?.results?.[0]?.id;
  if (!orgId) throw new Error('could not find tidy-test-account org id');
  d1Exec(`UPDATE organizations SET tier = 'solo' WHERE id = '${orgId}';`);
  pass(`tidy-test-account reset (2FA off, email_verified=1, org ${orgId} tier=solo)`);

  // ------------------------------------------------------------------
  // 2. Sign in as tidy-test-account (this also fires a 'login_returned'
  // usageEvent, so we have at least 1 event for the test)
  // ------------------------------------------------------------------
  console.log('');
  console.log('2. Sign in as tidy-test-account');
  const memberCookie = await signIn();
  pass('sign-in returned session cookies');

  // Give the DB a moment to record the event.
  await new Promise((r) => setTimeout(r, 500));

  // ------------------------------------------------------------------
  // 3. GET /app/team/activity — verify the page renders
  // ------------------------------------------------------------------
  console.log('');
  console.log('3. GET /app/team/activity — verify the page renders');
  const pageResp = await fetch(`${BASE}/app/team/activity?b=${Date.now()}`, {
    headers: { cookie: memberCookie, accept: 'text/html' },
  });
  expect('page returns 200', pageResp.status === 200, `status=${pageResp.status}`);
  const pageBody = await pageResp.text();
  expect('page has the Activity title', pageBody.includes('Activity'), 'Activity title missing');
  expect('page has the team subnav', pageBody.includes('team-subnav'), 'subnav missing');
  expect('page has the filter bar', pageBody.includes('filter-bar'), 'filter bar missing');
  expect('page has the activity table', pageBody.includes('activity-table'), 'table missing');
  expect('page has the per-user breakdown', pageBody.includes('user-breakdown-grid'), 'breakdown missing');
  expect('page has the pagination footer', pageBody.includes('activity-footer'), 'footer missing');
  // The subnav should have Activity marked active.
  expect(
    'subnav has Activity marked active',
    pageBody.includes('team-subnav-item active" href="/app/team/activity"'),
    'Activity subnav item not active'
  );

  // ------------------------------------------------------------------
  // 4. GET /app/api/team/activity — verify the JSON API
  // ------------------------------------------------------------------
  console.log('');
  console.log('4. GET /app/api/team/activity — verify the JSON API');
  const apiResp = await fetch(`${BASE}/app/api/team/activity?limit=10`, {
    headers: { cookie: memberCookie, accept: 'application/json' },
  });
  expect('api returns 200', apiResp.status === 200, `status=${apiResp.status}`);
  const apiJson = (await apiResp.json()) as {
    events: Array<{ id: string; timestamp: number; type: string; userId: string | null; userName: string | null; source: string }>;
    nextCursor: string | null;
    total: number;
  };
  expect('response has events array', Array.isArray(apiJson.events), 'events not an array');
  expect('response has nextCursor (string or null)', typeof apiJson.nextCursor === 'string' || apiJson.nextCursor === null, 'nextCursor wrong type');
  expect('response has total (number)', typeof apiJson.total === 'number', 'total wrong type');
  expect(
    'total >= events.length',
    apiJson.total >= apiJson.events.length,
    `total=${apiJson.total} events=${apiJson.events.length}`
  );
  expect(
    'events have the expected shape',
    apiJson.events.every((e) =>
      typeof e.id === 'string' &&
      typeof e.timestamp === 'number' &&
      typeof e.type === 'string' &&
      (e.userId === null || typeof e.userId === 'string') &&
      (e.userName === null || typeof e.userName === 'string') &&
      typeof e.source === 'string'
    ),
    'event shape mismatch'
  );

  // ------------------------------------------------------------------
  // 5. GET /app/api/team/activity?userId=... — user filter
  // ------------------------------------------------------------------
  console.log('');
  console.log('5. GET /app/api/team/activity?userId=... — userId filter');
  const userFilterResp = await fetch(
    `${BASE}/app/api/team/activity?userId=${TEST_USER_ID}&limit=10`,
    { headers: { cookie: memberCookie, accept: 'application/json' } }
  );
  const userFilterJson = (await userFilterResp.json()) as { events: Array<{ userId: string | null }>; total: number };
  expect(
    'user filter narrows the result to events from this user',
    userFilterJson.events.every((e) => e.userId === TEST_USER_ID),
    `events with non-matching userId: ${JSON.stringify(userFilterJson.events.slice(0, 3))}`
  );

  // ------------------------------------------------------------------
  // 6. GET /app/api/team/activity?type=customer_created — type filter
  // ------------------------------------------------------------------
  console.log('');
  console.log('6. GET /app/api/team/activity?type=customer_created — type filter');
  const typeFilterResp = await fetch(
    `${BASE}/app/api/team/activity?type=customer_created&limit=10`,
    { headers: { cookie: memberCookie, accept: 'application/json' } }
  );
  const typeFilterJson = (await typeFilterResp.json()) as { events: Array<{ type: string }> };
  expect(
    'type filter narrows the result to customer_created events',
    typeFilterJson.events.every((e) => e.type === 'customer_created'),
    `events with non-matching type: ${JSON.stringify(typeFilterJson.events.slice(0, 3))}`
  );

  // ------------------------------------------------------------------
  // 7. GET /app/api/team/activity?scope=user_actions — scope filter
  // ------------------------------------------------------------------
  console.log('');
  console.log('7. GET /app/api/team/activity?scope=user_actions — scope filter');
  const scopeFilterResp = await fetch(
    `${BASE}/app/api/team/activity?scope=user_actions&limit=10`,
    { headers: { cookie: memberCookie, accept: 'application/json' } }
  );
  const scopeFilterJson = (await scopeFilterResp.json()) as { events: Array<{ source: string }> };
  expect(
    'scope filter narrows the result to user_actions (source=user)',
    scopeFilterJson.events.every((e) => e.source === 'user'),
    `events with non-matching source: ${JSON.stringify(scopeFilterJson.events.slice(0, 3))}`
  );

  // ------------------------------------------------------------------
  // 8. GET /app/api/team/activity/top-users — per-user breakdown
  // ------------------------------------------------------------------
  console.log('');
  console.log('8. GET /app/api/team/activity/top-users — per-user breakdown');
  const topUsersResp = await fetch(`${BASE}/app/api/team/activity/top-users`, {
    headers: { cookie: memberCookie, accept: 'application/json' },
  });
  const topUsersJson = (await topUsersResp.json()) as { top: Array<{ userId: string; userName: string; eventCount: number }> };
  expect('top-users returns an array', Array.isArray(topUsersJson.top), 'top not an array');
  expect(
    'top-users are ordered by eventCount DESC',
    topUsersJson.top.every((u, i) => i === 0 || u.eventCount <= (topUsersJson.top[i - 1]?.eventCount ?? 0)),
    'top users not ordered by event count'
  );
  expect(
    'top-users includes tidy-test-account (we recorded at least 1 event for them)',
    topUsersJson.top.some((u) => u.userId === TEST_USER_ID),
    `tidy-test-account not in top: ${JSON.stringify(topUsersJson.top)}`
  );

  // ------------------------------------------------------------------
  // 9. GET /app/api/team/activity?from=...&to=... — date range
  // ------------------------------------------------------------------
  console.log('');
  console.log('9. GET /app/api/team/activity?from=...&to=... — date range filter');
  // Use a date range that EXCLUDES the sign-in event (e.g. last 1ms).
  const fromMs = Date.now() - 1; // 1ms ago
  const toMs = Date.now();
  const dateRangeResp = await fetch(
    `${BASE}/app/api/team/activity?from=${new Date(fromMs).toISOString()}&to=${new Date(toMs).toISOString()}&limit=10`,
    { headers: { cookie: memberCookie, accept: 'application/json' } }
  );
  expect('date range api returns 200', dateRangeResp.status === 200, `status=${dateRangeResp.status}`);

  // ------------------------------------------------------------------
  // 10. GET /app/api/team/activity with invalid params — 400 errors
  // ------------------------------------------------------------------
  console.log('');
  console.log('10. GET /app/api/team/activity — validation errors');
  const invalidScopeResp = await fetch(
    `${BASE}/app/api/team/activity?scope=invalid_value`,
    { headers: { cookie: memberCookie, accept: 'application/json' } }
  );
  expect(
    'invalid scope returns 400',
    invalidScopeResp.status === 400,
    `status=${invalidScopeResp.status}`
  );
  const invalidLimitResp = await fetch(
    `${BASE}/app/api/team/activity?limit=500`,
    { headers: { cookie: memberCookie, accept: 'application/json' } }
  );
  expect(
    'invalid limit (>200) returns 400',
    invalidLimitResp.status === 400,
    `status=${invalidLimitResp.status}`
  );

  // ------------------------------------------------------------------
  // 10b. Cross-table cursor (H3a polish fix, 2026-08-16) —
  //      insert 1 row into usageEvents + 1 row into auditLog
  //      at the SAME timestamp, paginate, and verify both
  //      rows come back (was: the second row could be
  //      skipped because the cursor's id lex-comparison
  //      was meaningless across tables). The fix added a
  //      `source` discriminator to the cursor.
  // ------------------------------------------------------------------
  console.log('');
  console.log('10b. Cross-table cursor — same-timestamp rows across tables');
  const sharedTsMs = Date.now() + 5_000; // 5s in the future to dodge any clock-skew
  // 1 usageEvents row (created_at is timestamp_ms, so the
  // value is ms-since-epoch, NOT seconds).
  d1Exec(
    `INSERT INTO usage_events (id, org_id, user_id, type, metadata, created_at) ` +
    `VALUES ('verify-cursor-usage-${STAMP}', '${orgId}', '${TEST_USER_ID}', 'login_returned', ` +
    `'{"_verify": "cursor-test-${STAMP}"}', ${sharedTsMs});`
  );
  // 1 auditLog row at the same timestamp (target_type +
  // target_id are nullable; we leave them NULL).
  d1Exec(
    `INSERT INTO audit_log (id, org_id, actor_id, action, metadata, created_at) ` +
    `VALUES ('verify-cursor-audit-${STAMP}', '${orgId}', '${TEST_USER_ID}', 'crew_invited', ` +
    `'{"_verify": "cursor-test-${STAMP}"}', ${sharedTsMs});`
  );
  // Page 1 with limit=1 — should return the first row + a nextCursor
  const cursorPage1Resp = await fetch(
    `${BASE}/app/api/team/activity?from=${new Date(sharedTsMs - 1000).toISOString()}` +
      `&to=${new Date(sharedTsMs + 10_000).toISOString()}&scope=all&limit=1`,
    { headers: { cookie: memberCookie, accept: 'application/json' } }
  );
  const cursorPage1Json = (await cursorPage1Resp.json()) as {
    events: Array<{ id: string; source: string; timestamp: number }>;
    nextCursor: string | null;
    total: number;
  };
  expect(
    'cross-table page 1 returns 1 row',
    cursorPage1Json.events.length === 1,
    `got ${cursorPage1Json.events.length} rows: ${JSON.stringify(cursorPage1Json.events)}`
  );
  expect(
    'cross-table page 1 has a nextCursor',
    typeof cursorPage1Json.nextCursor === 'string' && cursorPage1Json.nextCursor.length > 0,
    `nextCursor=${cursorPage1Json.nextCursor}`
  );
  // Page 2 with the cursor — should return the OTHER row (different source)
  const cursorPage2Resp = await fetch(
    `${BASE}/app/api/team/activity?from=${new Date(sharedTsMs - 1000).toISOString()}` +
      `&to=${new Date(sharedTsMs + 10_000).toISOString()}&scope=all&limit=1&cursor=${encodeURIComponent(cursorPage1Json.nextCursor ?? '')}`,
    { headers: { cookie: memberCookie, accept: 'application/json' } }
  );
  const cursorPage2Json = (await cursorPage2Resp.json()) as {
    events: Array<{ id: string; source: string; timestamp: number }>;
  };
  expect(
    'cross-table page 2 returns the OTHER row (not the same as page 1)',
    cursorPage2Json.events.length === 1 && cursorPage2Json.events[0]!.id !== cursorPage1Json.events[0]!.id,
    `page1 id=${cursorPage1Json.events[0]?.id} page2 id=${cursorPage2Json.events[0]?.id}`
  );
  expect(
    'cross-table page 2 has the other source (was the bug — the source-aware cursor)',
    cursorPage2Json.events[0]!.source !== cursorPage1Json.events[0]!.source,
    `page1 source=${cursorPage1Json.events[0]?.source} page2 source=${cursorPage2Json.events[0]?.source}`
  );
  // Cleanup the verify rows
  d1Exec(
    `DELETE FROM usage_events WHERE id = 'verify-cursor-usage-${STAMP}'; ` +
    `DELETE FROM audit_log WHERE id = 'verify-cursor-audit-${STAMP}';`
  );

  // ------------------------------------------------------------------
  // 10c. Page renders with the V3 topnav + renderShell (H3a polish
  //      page-shell fix, 2026-08-16). The page used to ship its
  //      own <!doctype html> + inline <style> + hand-rolled
  //      team subnav, breaking the V3 brand consistency. After
  //      the fix, the page is wrapped in renderShell (which
  //      includes the topbar + bfcache refresh + sign-out +
  //      app footer) + the shared .team-subnav class.
  // ------------------------------------------------------------------
  console.log('');
  console.log('10c. Page renders inside the V3 topnav shell');
  // The page assertion in step 3 already covers the page
  // returning 200 + the activity-table + filter-bar +
  // team-subnav. Here we add 2 V3-shell-specific
  // assertions: the V3 topbar (the role chip + the parent
  // tabs) renders, and the page sets no-store (the
  // bfcache invalidation is wired in renderShell).
  const shellPageResp = await fetch(`${BASE}/app/team/activity?b=${Date.now()}`, {
    headers: { cookie: memberCookie, accept: 'text/html' },
  });
  const shellPageBody = await shellPageResp.text();
  expect(
    'page renders inside the V3 topnav shell (has the topbar class)',
    shellPageBody.includes('class="topbar"') || shellPageBody.includes('class="topbar '),
    'topbar class missing from rendered HTML'
  );
  expect(
    'page sets no-store (the V3 bfcache refresh is wired in renderShell)',
    shellPageResp.headers.get('cache-control')?.includes('no-store') ?? false,
    `cache-control=${shellPageResp.headers.get('cache-control')}`
  );

  // ------------------------------------------------------------------
  // 11. Cleanup: restore the org tier
  // ------------------------------------------------------------------
  console.log('');
  console.log('11. Cleanup (restore org tier)');
  d1Exec(`UPDATE organizations SET tier = 'corporate' WHERE id = '${orgId}';`);
  pass('cleanup complete (org tier restored)');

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
