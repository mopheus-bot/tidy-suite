#!/usr/bin/env node
/**
 * v2 M2+ H5.4.1 (2026-08-17) — Prospect list row update live verify.
 *
 * Per DB-HARDEN.md §5.19 (H5.4.1 spec): the H5.4.1 wire is
 * correct iff:
 *   1. The /app/prospects/list page inlines
 *      `window.__prospectsListContext` with the right shape
 *      (hasStatusFilter, hasSearch, sort) BEFORE the
 *      prospectsRealtimeScript() call.
 *   2. The /app/prospects overview page inlines
 *      `window.__prospectsOverviewContext` with the right
 *      shape (funnelCounts, activeBidIds, recentBidIds) +
 *      renders a `.realtime-status` pill in the header +
 *      mounts the prospectsOverviewRealtimeScript().
 *   3. The H5.4 publish contract still works
 *      (re-runs the H5.4 verify's assertion #1 +
 *      assertion #2 — the prospect create + update).
 *
 * The JS wire (row insert + row update + bid callout +
 * overview funnel/list update) is browser-only, not
 * curl-assertable. A real browser session would see:
 *   - A new card prepended on prospect_created.
 *   - The matching card's name + status + contact update
 *     on prospect_updated.
 *   - The matching card's "Last bid" attrs update on
 *     bid_created + bid_status_changed.
 *   - The overview's funnel count + active-bids list +
 *     recent-activity list update on bid events.
 *
 * The JS wire is proven by the 42 source-read tests in
 * v2-m2-plus-h5-4-1-prospect-list-row-update.test.ts.
 *
 * Total: 4 assertions (1 page render for the list + 1 page
 * render for the overview + 1 H5.4 prospect_created +
 * 1 H5.4 prospect_updated). curl-based (no Playwright).
 * Idempotent. Re-runnable.
 *
 * Run from the app/ directory:
 *   node scripts/verify-h5-4-1-prospect-list-row-update.cjs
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
const TEST_PROSPECT_NAME = `H5.4.1 Test Prospect ${STAMP}`;
const TEST_PROSPECT_UPDATED_NAME = `${TEST_PROSPECT_NAME} (updated)`;
const TEST_PROSPECT_PREFIX = `h541_prospect`;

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

async function createProspect(cookie, body) {
  const r = await fetch(`${BASE}/api/prospects`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie, origin: BASE },
    body: JSON.stringify(body),
  });
  if (!r.ok) throw new Error(`create prospect failed: ${r.status} ${await r.text()}`);
  return r.json();
}

async function patchProspect(cookie, prospectId, body) {
  const r = await fetch(`${BASE}/api/prospects/${prospectId}`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json', cookie, origin: BASE },
    body: JSON.stringify(body),
  });
  if (!r.ok) throw new Error(`patch prospect failed: ${r.status} ${await r.text()}`);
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
  const safeName = TEST_PROSPECT_NAME.replace(/'/g, "''");
  const stmts = [
    `DELETE FROM prospects WHERE org_id = '${orgId}' AND name LIKE '${safeName}%';`,
    `UPDATE organizations SET tier = 'corporate' WHERE id = '${orgId}';`,
  ];
  for (const sql of stmts) {
    try { d1Exec(sql); } catch (e) { /* ignore */ }
  }
}

(async () => {
  console.log('=== H5.4.1 prospect list row update live verify ===');
  console.log(`base: ${BASE}`);
  console.log(`test prospect name: ${TEST_PROSPECT_NAME}`);
  console.log('');

  let userCookie, orgId, createdProspectId;

  try {
    // 0. Setup: reset tidy-test-account's 2FA + email_verified +
    // downgrade to 'solo' (mirrors the H2f.1 + H5.2 + H5.3
    // verify).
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

    // 2. Fetch the prospect list page + assert the
    // window.__prospectsListContext global is inlined.
    // The V3 list page is at /app/prospects/list (per the
    // IA-V3 PR-B route registration: app.route('/app/prospects/list', appProspects)).
    const listHtml = await fetchPage(userCookie, '/app/prospects/list');
    if (listHtml.includes('window.__prospectsListContext')) {
      // The global is a JSON object with hasStatusFilter,
      // hasSearch, sort. The context line is a TS template
      // literal interpolation, so the rendered HTML has
      // the evaluated JSON.
      if (listHtml.includes('"hasStatusFilter"') &&
          listHtml.includes('"hasSearch"') &&
          listHtml.includes('"sort"')) {
        pass('1. /app/prospects/list inlines window.__prospectsListContext with the right shape');
      } else {
        fail('1. /app/prospects/list inlines window.__prospectsListContext but the shape is wrong');
      }
    } else {
      fail('1. /app/prospects/list does NOT inline window.__prospectsListContext');
    }

    // 3. Fetch the overview page + assert the
    // window.__prospectsOverviewContext global +
    // .realtime-status pill + prospectsOverviewRealtimeScript()
    // are all inlined.
    const overviewHtml = await fetchPage(userCookie, '/app/prospects');
    console.log('  (overview page size:', overviewHtml.length, ')');
    if (overviewHtml.includes('window.__prospectsOverviewContext')) {
      if (overviewHtml.includes('"funnelCounts"') &&
          overviewHtml.includes('"activeBidIds"') &&
          overviewHtml.includes('"recentBidIds"')) {
        // The .realtime-status pill check: the H5.7 topbar pill
        // is .realtime-topbar-pill (NOT .realtime-status). The
        // new H5.4.1 page-level pill IS .realtime-status. We
        // check for the page-level pill by counting occurrences
        // (the CSS comment also includes .realtime-status as
        // a usage example — the page-level pill is at least
        // 1 + the comment = 2+).
        // The prospectsOverviewRealtimeScript IIFE is mounted
        // via a template literal interpolation — the actual
        // rendered HTML has the IIFE content (which starts
        // with the H5.4.1 version comment), NOT the literal
        // function name. So we check for the IIFE version
        // comment instead.
        const realtimeStatusMatches = (overviewHtml.match(/class="realtime-status"/g) || []).length;
        const scriptMounted = overviewHtml.includes('prospects overview realtime');
        if (realtimeStatusMatches >= 2 && scriptMounted) {
          pass('2. /app/prospects inlines window.__prospectsOverviewContext + .realtime-status pill + prospectsOverviewRealtimeScript() IIFE');
        } else {
          fail(`2. /app/prospects inlines context but missing the .realtime-status pill (matches=${realtimeStatusMatches}) or prospectsOverviewRealtimeScript() IIFE mount (mounted=${scriptMounted})`);
        }
      } else {
        fail('2. /app/prospects inlines context but the shape is wrong');
      }
    } else {
      fail('2. /app/prospects does NOT inline window.__prospectsOverviewContext');
    }

    // 4. Re-run the H5.4 publish contract: a real
    // prospect create + update should still broadcast
    // SSE events. This proves the H5.4 publish wiring
    // is still live (the H5.4.1 changes don't regress
    // the H5.4 v1 surface).
    const ssePromise = readSseForEvent({
      url: `${BASE}/api/realtime/stream`,
      cookie: userCookie,
      predicate: (acc) => /data: \{[^"]*"type":"prospect_created"/.test(acc),
      timeoutMs: 30000,
    });
    await new Promise((r) => setTimeout(r, 2000));
    const createResult = await createProspect(userCookie, {
      name: TEST_PROSPECT_NAME,
      status: 'new',
    });
    createdProspectId = createResult.prospect.id;
    const sseAcc = await ssePromise;
    const event = parseSseData(sseAcc);
    if (!event || event.type !== 'prospect_created' || event.payload.prospectId !== createdProspectId) {
      fail('3. SSE receives a prospect_created event after POST /api/prospects (H5.4 publish still live)');
    } else {
      pass(`3. SSE receives a prospect_created event after POST /api/prospects (H5.4 publish still live; payload: ${JSON.stringify(event.payload)})`);
    }

    const ssePromise2 = readSseForEvent({
      url: `${BASE}/api/realtime/stream`,
      cookie: userCookie,
      predicate: (acc) => /data: \{[^"]*"type":"prospect_updated"/.test(acc),
      timeoutMs: 30000,
    });
    await new Promise((r) => setTimeout(r, 2000));
    await patchProspect(userCookie, createdProspectId, {
      name: TEST_PROSPECT_UPDATED_NAME,
    });
    const sseAcc2 = await ssePromise2;
    const event2 = parseSseData(sseAcc2);
    if (!event2 || event2.type !== 'prospect_updated' || event2.payload.prospectId !== createdProspectId) {
      fail('4. SSE receives a prospect_updated event after PATCH /api/prospects/:id (H5.4 publish still live)');
    } else {
      pass(`4. SSE receives a prospect_updated event after PATCH /api/prospects/:id (H5.4 publish still live; payload: ${JSON.stringify(event2.payload)})`);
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
