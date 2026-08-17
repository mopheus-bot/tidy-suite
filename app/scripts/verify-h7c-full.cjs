/**
 * Live-verify v2 M2+ H7c FULL (2026-08-16) — Customer
 * portal end-to-end, against `tidyhq.app`.
 *
 * Per DB-HARDEN.md §7.12 (H7c.4 closeout, locked 2026-08-16) +
 * CUSTOMER-PORTAL.md Phase 3:
 *   H7c ships the full customer-facing portal: entry surface
 *   (login, verify, dashboard, logout) + data views (bids,
 *   invoices, services, messages) + settings (password) +
 *   polish (unread badge, mobile). This script walks the
 *   whole customer journey end-to-end in a single run.
 *
 * What this script verifies (steps run end-to-end against
 * `tidyhq.app`):
 *   1. Self-healing setup: wipe the test customer + their
 *      sessions + invites + credentials + audit log +
 *      bids + invoices + buildings + schedule_entries +
 *      customer_messages. Idempotent.
 *   2. POST-APPLY: 4 H7a/H7b + 1 H7c.2a tables are still
 *      on prod D1 (UI slice doesn't add tables, but the
 *      H7c.2a data slice did).
 *   3. INSERT: test customer with portalAccessEnabled=1 +
 *      a test building + a test bid + a test invoice + a
 *      test schedule entry + 2 customer_messages (1 from
 *      operator, 1 from customer). The operator-sent
 *      message is unread (read_at IS NULL) so the H7c.4
 *      unread badge has something to render.
 *   4. /portal redirects to /portal/login.
 *   5. /portal/login renders the email form.
 *   6. POST /api/customer/magic-link/request returns 200
 *      + magicLinkUrl.
 *   7. /portal/verify?token=... returns 302 to
 *      /portal/dashboard + sets the cookie.
 *   8. /portal/dashboard returns 200 + 4 count cards
 *      + the welcome line + the org name + the unread
 *      badge (H7c.4: 1 unread message in the thread).
 *   9. /portal/bids returns 200 + the seeded bid title.
 *  10. /portal/invoices returns 200 + the seeded invoice
 *      number.
 *  11. /portal/services returns 200 + the seeded building
 *      name.
 *  12. /portal/messages returns 200 + the 2 seeded
 *      messages + the "Replying soon" note. The unread
 *      message is rendered (it was unread before the
 *      page load; the page marks it read on load).
 *  13. /portal/settings/password returns 200 + the
 *      5 rule indicators (12+ chars / upper / lower /
 *      number / symbol).
 *  14. POST /portal/logout returns 302 to /portal/login
 *      + clears the cookie.
 *  15. /portal/dashboard after logout returns 401.
 *  16. Magic-link failure: /portal/verify with an unknown
 *      token returns 410 + the "Link expired" page.
 *  17. Cross-cookie isolation: a better-auth session does
 *      NOT grant portal access.
 *  18. Audit log: 7+ rows in customer_portal_audit_log
 *      (dashboard_viewed, bid_viewed, invoice_viewed,
 *      service_viewed, message_viewed) for the test
 *      customer.
 *  19. CLEANUP: deletes the test customer + their
 *      downstream rows.
 *
 * Self-healing pattern (per H0/H1f/H2b lessons):
 *   At the start, the script does `DELETE FROM ...` for
 *   every test row keyed by the test id (idempotent).
 *   If a prior run left the test customer behind, the
 *   setup clears them. The INSERT + verify + cleanup
 *   cycle is then safe to re-run any number of times.
 *
 * Run from the project root:
 *   node app/scripts/verify-h7c-full.cjs
 *
 * Requires: a deployed Worker on tidyhq.app + wrangler
 * authenticated (the D1 INSERT + SELECT use wrangler).
 *
 * The H7c.1 verify-h7c1-portal-entry.cjs still exists
 * and runs the entry-surface-only subset. This script
 * is the FULL stream verify (H7c.1 + H7c.2 + H7c.3 +
 * H7c.4) — it supersedes the H7c.1 script for the
 * "does the whole portal work?" check, but the H7c.1
 * script stays for the focused entry-surface regression
 * check.
 */
/* eslint-disable @typescript-eslint/no-require-imports */
const { execFileSync } = require('node:child_process');
const crypto = require('node:crypto');

const BASE = process.env.BASE || 'https://tidyhq.app';
const APP_DIR = process.cwd();
const TEST_CUSTOMER_ID = `h7cfull_cust_${Date.now()}`;
const TEST_CUSTOMER_EXEMPT_ID = `h7cfull_cust_exempt_${Date.now()}`;
const TEST_BUILDING_ID = `h7cfull_bldg_${Date.now()}`;
const TEST_BID_ID = `h7cfull_bid_${Date.now()}`;
const TEST_BID_EXEMPT_ID = `h7cfull_bid_exempt_${Date.now()}`;
const TEST_INVOICE_ID = `h7cfull_inv_${Date.now()}`;
const TEST_SCHEDULE_ID = `h7cfull_sched_${Date.now()}`;
const TEST_MSG_ID = `h7cfull_msg_${Date.now()}`;
const TEST_MSG2_ID = `h7cfull_msg2_${Date.now()}`;
const TEST_CUSTOMER_EMAIL = `h7cfull-test-${Date.now()}@example.com`;

let pass = 0;
let fail = 0;
const log = (m) => process.stdout.write(m + '\n');
const ok = (m) => { pass++; log(`  PASS  ${m}`); };
const bad = (m, e) => { fail++; log(`  FAIL  ${m}${e ? ' :: ' + (typeof e === 'string' ? e : e.message) : ''}`); };

// ============================================================================
// Helpers
// ============================================================================

function d1Exec(sql) {
  return execFileSync(
    'pnpm',
    ['exec', 'wrangler', 'd1', 'execute', 'tidy-prod', '--remote',
     '--command', sql],
    { cwd: APP_DIR, encoding: 'utf-8', stdio: ['pipe', 'pipe', 'pipe'] }
  );
}

function parseCookies(setCookieHeader) {
  if (!setCookieHeader) return {};
  const arr = Array.isArray(setCookieHeader) ? setCookieHeader : [setCookieHeader];
  const cookies = {};
  for (const c of arr) {
    const semi = c.indexOf(';');
    const nameValue = semi === -1 ? c : c.slice(0, semi);
    const eq = nameValue.indexOf('=');
    if (eq === -1) continue;
    cookies[nameValue.slice(0, eq).trim()] = nameValue.slice(eq + 1).trim();
  }
  return cookies;
}

function cookieHeaderFromJar(jar) {
  return Object.entries(jar)
    .filter(([k]) => k === 'tidy_customer_session' || k === 'tidy_session' || k === 'tidy_sp_session')
    .map(([k, v]) => `${k}=${v}`)
    .join('; ');
}

async function http(method, path, { cookies = {}, body = null, headers = {}, redirect = 'manual' } = {}) {
  const url = `${BASE}${path}`;
  const init = { method, headers: { ...headers }, redirect };
  const cookieStr = cookieHeaderFromJar(cookies);
  if (cookieStr) init.headers['cookie'] = cookieStr;
  if (body !== null) {
    init.headers['content-type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  const res = await fetch(url, init);
  const setCookie = res.headers.get('set-cookie');
  const newCookies = parseCookies(setCookie);
  for (const [k, v] of Object.entries(newCookies)) {
    if (v === '' || v === 'deleted') {
      delete cookies[k];
    } else {
      cookies[k] = v;
    }
  }
  let json = null;
  let text = null;
  const ct = res.headers.get('content-type') || '';
  if (ct.includes('application/json')) {
    try { json = await res.json(); } catch { /* ignore */ }
  } else {
    try { text = await res.text(); } catch { /* ignore */ }
  }
  return { status: res.status, json, text, cookies, setCookieHeader: setCookie, location: res.headers.get('location') };
}

// ============================================================================
// §1. SETUP — wipe the test customer + their downstream rows (idempotent)
// ============================================================================

async function main() {
log('H7c FULL live-verify (tidyhq.app) — H7c.1 + H7c.2 + H7c.3 + H7c.4');
log('============================================================');
log('');
log('§1. Setup: wiping the test customer + downstream rows (idempotent)...');

try {
  // Order matters: leaf rows first, then the customer.
  d1Exec(`DELETE FROM customer_portal_audit_log WHERE customer_id = '${TEST_CUSTOMER_ID}';`);
  d1Exec(`DELETE FROM customer_portal_sessions WHERE customer_id = '${TEST_CUSTOMER_ID}';`);
  d1Exec(`DELETE FROM customer_invites WHERE customer_id = '${TEST_CUSTOMER_ID}';`);
  d1Exec(`DELETE FROM customer_credentials WHERE customer_id = '${TEST_CUSTOMER_ID}';`);
  d1Exec(`DELETE FROM customer_messages WHERE customer_id = '${TEST_CUSTOMER_ID}';`);
  d1Exec(`DELETE FROM schedule_entries WHERE id = '${TEST_SCHEDULE_ID}';`);
  d1Exec(`DELETE FROM invoices WHERE id = '${TEST_INVOICE_ID}';`);
  d1Exec(`DELETE FROM bids WHERE id = '${TEST_BID_ID}';`);
  d1Exec(`DELETE FROM buildings WHERE id = '${TEST_BUILDING_ID}';`);
  d1Exec(`DELETE FROM customers WHERE id = '${TEST_CUSTOMER_ID}';`);
  ok('wiped test customer + their downstream rows');
} catch (e) {
  bad('setup wipe failed', e.message.slice(0, 200));
}

// ============================================================================
// §2. POST-APPLY ASSERT — 5 H7 customer tables are still on prod D1
// ============================================================================

log('');
log('§2. Asserting 5 H7 customer_* tables are on prod D1...');
try {
  const out = d1Exec("SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'customer_%' ORDER BY name;");
  const expected = [
    'customer_credentials',
    'customer_invites',
    'customer_messages',
    'customer_portal_audit_log',
    'customer_portal_sessions',
  ];
  for (const t of expected) {
    if (out.includes(`"name": "${t}"`)) {
      ok(`table ${t} exists on prod D1`);
    } else {
      bad(`table ${t} missing on prod D1`);
    }
  }
} catch (e) {
  bad('table existence check failed', e.message.slice(0, 200));
}

// ============================================================================
// §3. INSERT — test customer + building + bid + invoice + schedule + 2 messages
// ============================================================================

log('');
log('§3. Inserting test customer + building + bid + invoice + schedule + 2 messages...');
let testOrgId, testUserId;
try {
  testUserId = `h7cfull_user_${Date.now()}`;
  testOrgId = `h7cfull_org_${Date.now()}`;
  const now = Date.now();

  // user + org
  d1Exec(
    `INSERT INTO user (id, name, email) VALUES ('${testUserId}', 'H7c Full Test User', 'h7cfull-test-user-${Date.now()}@example.com');`
  );
  d1Exec(
    `INSERT INTO organizations (id, name, created_by, created_at, updated_at) VALUES ('${testOrgId}', 'H7c Full Test Org', '${testUserId}', ${now}, ${now});`
  );
  // customer
  // v2 M2+ H7d.10 polish (2026-08-17) — stamp tax_exempt=0 on the
  // primary test customer (the bid flow uses the default +
  // applies tax). A 2nd test customer (TEST_CUSTOMER_EXEMPT_ID)
  // is stamped tax_exempt=1 below; a 2nd bid (TEST_BID_EXEMPT_ID)
  // is stamped with subtotal=12500, tax_cents=0, tax_rate_bps=0
  // to mirror what the create flow would produce for a
  // tax-exempt customer. The portal assertion confirms the
  // Subtotal + Tax rows are NOT shown for that bid.
  d1Exec(
    `INSERT INTO customers (id, org_id, name, contact_email, portal_access_enabled, tax_exempt, created_at, updated_at) VALUES ('${TEST_CUSTOMER_ID}', '${testOrgId}', 'H7c Full Test Customer', '${TEST_CUSTOMER_EMAIL}', 1, 0, ${now}, ${now});`
  );
  // building (for the schedule entry JOIN)
  d1Exec(
    `INSERT INTO buildings (id, org_id, customer_id, name, created_at, updated_at) VALUES ('${TEST_BUILDING_ID}', '${testOrgId}', '${TEST_CUSTOMER_ID}', 'H7c Full Test Building', ${now}, ${now});`
  );
  // bid
  // v2 M2+ H7d.10 (2026-08-16) — stamp the bid with the
  // proposal-level tax breakdown so the portal + PDF surfaces
  // can be asserted below. Subtotal 12500 + 8.25% tax = 12500
  // + 1031 = 13531 cents total.
  d1Exec(
    `INSERT INTO bids (id, org_id, customer_id, title, status, total_cents, subtotal_cents, tax_cents, tax_rate_bps, created_at, updated_at) VALUES ('${TEST_BID_ID}', '${testOrgId}', '${TEST_CUSTOMER_ID}', 'H7c Full Test Bid', 'sent', 13531, 12500, 1031, 825, ${now}, ${now});`
  );
  // v2 M2+ H7d.10 polish (2026-08-17) — a 2nd customer stamped
  // tax_exempt=1 + a 2nd bid stamped with subtotal=12500,
  // tax_cents=0, tax_rate_bps=0 (what the create flow would
  // produce for a tax-exempt customer). The portal assertion
  // confirms the Subtotal + Tax rows are NOT shown for this bid.
  d1Exec(
    `INSERT INTO customers (id, org_id, name, contact_email, portal_access_enabled, tax_exempt, created_at, updated_at) VALUES ('${TEST_CUSTOMER_EXEMPT_ID}', '${testOrgId}', 'H7c Full Test Customer (Tax-Exempt)', 'exempt-${TEST_CUSTOMER_EMAIL}', 1, 1, ${now}, ${now});`
  );
  d1Exec(
    `INSERT INTO bids (id, org_id, customer_id, title, status, total_cents, subtotal_cents, tax_cents, tax_rate_bps, created_at, updated_at) VALUES ('${TEST_BID_EXEMPT_ID}', '${testOrgId}', '${TEST_CUSTOMER_EXEMPT_ID}', 'H7c Full Test Bid (Tax-Exempt)', 'sent', 12500, 12500, 0, 0, ${now}, ${now});`
  );
  // invoice
  // v2 M2+ H7d.8 hotfix (2026-08-16) — invoices.subtotal_cents
  // is NOT NULL in the schema. Include it (matches
  // total_cents for a no-discount, no-tax test invoice).
  d1Exec(
    `INSERT INTO invoices (id, org_id, customer_id, invoice_number, status, subtotal_cents, tax_cents, total_cents, due_date, created_at, updated_at) VALUES ('${TEST_INVOICE_ID}', '${testOrgId}', '${TEST_CUSTOMER_ID}', 'INV-H7CFULL-1', 'sent', 12500, 0, 12500, ${now + 30 * 24 * 60 * 60 * 1000}, ${now}, ${now});`
  );
  // schedule entry (start_at >= now so it shows on /portal/services)
  // v2 M2+ H7d.8 hotfix (2026-08-16) — schedule_entries.crew_user_id
  // is NOT NULL in the schema. Set it to testUserId (the
  // "crew" assigned to this job; the customer portal
  // doesn't display the crew, but the schema requires it).
  const startAt = now + 24 * 60 * 60 * 1000;
  const endAt = startAt + 2 * 60 * 60 * 1000;
  d1Exec(
    `INSERT INTO schedule_entries (id, org_id, building_id, crew_user_id, start_at, end_at, status, created_at, updated_at) VALUES ('${TEST_SCHEDULE_ID}', '${testOrgId}', '${TEST_BUILDING_ID}', '${testUserId}', ${startAt}, ${endAt}, 'scheduled', ${now}, ${now});`
  );
  // 2 messages: 1 from operator (unread), 1 from customer (read)
  // v2 M2+ H7d.8 hotfix (2026-08-16) — customer_messages.created_at
  // is NOT NULL but has no DEFAULT. Include it explicitly.
  d1Exec(
    `INSERT INTO customer_messages (id, customer_id, org_id, thread_id, sent_by, operator_user_id, body, sent_at, created_at) VALUES ('${TEST_MSG_ID}', '${TEST_CUSTOMER_ID}', '${testOrgId}', '${TEST_CUSTOMER_ID}', 'operator', '${testUserId}', 'H7c full test message from operator', ${now - 60000}, ${now - 60000});`
  );
  d1Exec(
    `INSERT INTO customer_messages (id, customer_id, org_id, thread_id, sent_by, body, sent_at, created_at) VALUES ('${TEST_MSG2_ID}', '${TEST_CUSTOMER_ID}', '${testOrgId}', '${TEST_CUSTOMER_ID}', 'customer', 'H7c full test message from customer', ${now - 30000}, ${now - 30000});`
  );
  ok('inserted test customer + building + bid + invoice + schedule + 2 messages (1 unread)');
} catch (e) {
  bad('test data insert failed', e.message);
  process.exit(1);
}

// ============================================================================
// §4. UI — /portal → /portal/login
// ============================================================================

log('');
log('§4. UI: /portal redirects to /portal/login...');
const jar = {};
try {
  const res = await http('GET', '/portal', { cookies: jar });
  if (res.status === 302 && res.location === '/portal/login') {
    ok('GET /portal returned 302 to /portal/login');
  } else {
    bad(`GET /portal returned ${res.status} (location=${res.location})`);
  }
} catch (e) {
  bad('GET /portal failed', e.message.slice(0, 200));
}

// ============================================================================
// §5. Magic-link request — H7b endpoint under the H7c stream
// ============================================================================

log('');
log('§5. Magic-link request: POST /api/customer/magic-link/request...');
let magicToken;
try {
  const res = await http('POST', '/api/customer/magic-link/request', {
    cookies: jar,
    body: { email: TEST_CUSTOMER_EMAIL },
  });
  if (res.status === 200 && res.json && res.json.ok === true) {
    ok('POST /api/customer/magic-link/request returned 200');
  } else {
    bad(`POST /api/customer/magic-link/request returned ${res.status}`, JSON.stringify(res.json).slice(0, 200));
  }
  if (res.json && res.json.magicLinkUrl) {
    const match = res.json.magicLinkUrl.match(/token=([^&]+)/);
    if (match) {
      magicToken = match[1];
      ok(`extracted token from magicLinkUrl: ${magicToken.slice(0, 12)}…`);
    } else {
      bad('could not extract token from magicLinkUrl');
    }
  } else {
    bad('magic-link response missing magicLinkUrl');
  }
} catch (e) {
  bad('magic-link request failed', e.message.slice(0, 200));
}

if (!magicToken) {
  // Fallback: direct D1 INSERT.
  log('  WARN  using direct D1 INSERT fallback');
  try {
    const now = Date.now();
    const expiresAt = now + 15 * 60 * 1000;
    magicToken = crypto.randomBytes(24).toString('base64url');
    d1Exec(
      `INSERT INTO customer_invites (id, customer_id, org_id, token, created_at, expires_at) VALUES ('h7cfull_inv', '${TEST_CUSTOMER_ID}', '${testOrgId}', '${magicToken}', ${now}, ${expiresAt});`
    );
    ok('inserted customer_invites row with known token (15-min expiry)');
  } catch (e) {
    bad('invite insert fallback failed', e.message.slice(0, 200));
    process.exit(1);
  }
}

// ============================================================================
// §6. /portal/verify — server-side magic-link click
// ============================================================================

log('');
log('§6. /portal/verify: server-side magic-link click → /portal/dashboard...');
try {
  const res = await http('GET', `/portal/verify?token=${magicToken}`, { cookies: jar });
  if (res.status === 302 && res.location === '/portal/dashboard') {
    ok('GET /portal/verify?token=… returned 302 to /portal/dashboard');
  } else {
    bad(`GET /portal/verify?token=… returned ${res.status} (location=${res.location})`);
  }
  if (jar.tidy_customer_session) {
    ok('tidy_customer_session cookie was set on the verify response');
  } else {
    bad('tidy_customer_session cookie was NOT set');
  }
} catch (e) {
  bad('/portal/verify failed', e.message.slice(0, 200));
}

// ============================================================================
// §7. /portal/dashboard — 4 count cards + unread badge (H7c.4)
// ============================================================================

log('');
log('§7. /portal/dashboard: 4 count cards + unread badge (H7c.4)...');
try {
  const res = await http('GET', '/portal/dashboard', { cookies: jar });
  if (res.status === 200 && res.text) {
    ok('GET /portal/dashboard returned 200');
    if (res.text.includes('Welcome back,')) ok('dashboard renders the welcome line');
    else bad('dashboard missing the welcome line');
    if (res.text.includes('H7c Full Test Customer')) ok('dashboard renders the customer name (escaped)');
    else bad('dashboard missing the customer name');
    if (res.text.includes('H7c Full Test Org')) ok('dashboard renders the org name (escaped)');
    else bad('dashboard missing the org name');
    // 4 count cards
    const cards = [
      { label: 'Bids', href: '/portal/bids' },
      { label: 'Invoices', href: '/portal/invoices' },
      { label: 'Upcoming visits', href: '/portal/services' },
      { label: 'Messages', href: '/portal/messages' },
    ];
    for (const card of cards) {
      const re = new RegExp(
        `<a class="count count-link" href="${card.href.replace(/\//g, '\\/')}">` +
          `[\\s\\S]*?${card.label.replace(/ /g, '\\s')}` +
          `[\\s\\S]*?</a>`,
      );
      if (re.test(res.text)) ok(`dashboard has the ${card.label} count card → ${card.href}`);
      else bad(`dashboard missing the ${card.label} count card`);
    }
    // Count values (1 bid, 1 invoice, 1 service, 2 messages)
    if (res.text.includes('class="count-num">1</span>')) ok('dashboard counts 1 of something (the bid/invoice/service)');
    else bad('dashboard missing the 1-count for the bid/invoice/service');
    if (res.text.includes('class="count-num">2</span>')) ok('dashboard counts 2 messages (the total in the thread)');
    else bad('dashboard missing the 2-count for the messages');
    // Unread badge (H7c.4): 1 unread operator-sent message.
    if (res.text.includes('class="unread-badge"')) ok('dashboard renders the unread badge (H7c.4)');
    else bad('dashboard missing the unread badge');
    if (res.text.includes('class="unread-badge"') && res.text.match(/<span class="unread-badge"[^>]*>1<\/span>/)) ok('unread badge count is 1 (the seeded operator-sent message)');
    else bad('unread badge count is not 1');
    // Sign-out form (H7c.1) + Settings link (H7d.4)
    if (res.text.includes('action="/portal/logout"')) ok('dashboard has the sign-out form (action=/portal/logout)');
    else bad('dashboard missing the sign-out form');
    // v2 M2+ H7d.4 (2026-08-16) — The dashboard's
    // "Set a password" link became "Settings" (the new
    // /portal/settings overview). The link points to
    // /portal/settings (not /portal/settings/password).
    if (res.text.includes('href="/portal/settings"') && res.text.includes('Settings')) {
      ok('dashboard has the H7d.4 "Settings" link (links to /portal/settings)');
    } else {
      bad('dashboard missing the H7d.4 "Settings" link');
    }
  } else {
    bad(`GET /portal/dashboard returned ${res.status}`);
  }
} catch (e) {
  bad('/portal/dashboard failed', e.message.slice(0, 200));
}

// ============================================================================
// §8. /portal/bids — the bid list (H7c.2b)
// ============================================================================

log('');
log('§8. /portal/bids: bid list with the seeded bid...');
try {
  const res = await http('GET', '/portal/bids', { cookies: jar });
  if (res.status === 200 && res.text) {
    ok('GET /portal/bids returned 200');
    if (res.text.includes('Your bids')) ok('bids page renders the H1 ("Your bids")');
    else bad('bids page missing the H1');
    if (res.text.includes('H7c Full Test Bid')) ok('bids page renders the seeded bid title (escaped)');
    else bad('bids page missing the seeded bid title');
    if (res.text.includes('status-sent')) ok('bids page renders the status pill');
    else bad('bids page missing the status pill');
    if (res.text.includes('Back to dashboard')) ok('bids page has the "Back to dashboard" link');
    else bad('bids page missing the "Back to dashboard" link');
  } else {
    bad(`GET /portal/bids returned ${res.status}`);
  }
} catch (e) {
  bad('/portal/bids failed', e.message.slice(0, 200));
}

// ============================================================================
// §9. /portal/invoices — the invoice list (H7c.2b)
// ============================================================================

log('');
log('§9. /portal/invoices: invoice list with the seeded invoice...');
try {
  const res = await http('GET', '/portal/invoices', { cookies: jar });
  if (res.status === 200 && res.text) {
    ok('GET /portal/invoices returned 200');
    if (res.text.includes('Your invoices')) ok('invoices page renders the H1 ("Your invoices")');
    else bad('invoices page missing the H1');
    if (res.text.includes('INV-H7CFULL-1')) ok('invoices page renders the seeded invoice number (escaped)');
    else bad('invoices page missing the seeded invoice number');
    if (res.text.includes('status-sent')) ok('invoices page renders the status pill');
    else bad('invoices page missing the status pill');
  } else {
    bad(`GET /portal/invoices returned ${res.status}`);
  }
} catch (e) {
  bad('/portal/invoices failed', e.message.slice(0, 200));
}

// ============================================================================
// §10. /portal/services — the upcoming visits list (H7c.2b)
// ============================================================================

log('');
log('§10. /portal/services: upcoming visits with the seeded building...');
try {
  const res = await http('GET', '/portal/services', { cookies: jar });
  if (res.status === 200 && res.text) {
    ok('GET /portal/services returned 200');
    if (res.text.includes('Upcoming visits')) ok('services page renders the H1 ("Upcoming visits")');
    else bad('services page missing the H1');
    if (res.text.includes('H7c Full Test Building')) ok('services page renders the seeded building name (escaped)');
    else bad('services page missing the seeded building name');
    if (res.text.includes('status-scheduled')) ok('services page renders the status pill');
    else bad('services page missing the status pill');
  } else {
    bad(`GET /portal/services returned ${res.status}`);
  }
} catch (e) {
  bad('/portal/services failed', e.message.slice(0, 200));
}

// ============================================================================
// §11. /portal/messages — the read-only thread (H7c.2c) + mark-read
// ============================================================================

log('');
log('§11. /portal/messages: thread view + mark-read on page load...');
try {
  const res = await http('GET', '/portal/messages', { cookies: jar });
  if (res.status === 200 && res.text) {
    ok('GET /portal/messages returned 200');
    if (res.text.includes('Messages')) ok('messages page renders the H1 ("Messages")');
    else bad('messages page missing the H1');
    if (res.text.includes('H7c full test message from operator')) ok('messages page renders the operator-sent message body (escaped)');
    else bad('messages page missing the operator-sent message body');
    if (res.text.includes('H7c full test message from customer')) ok('messages page renders the customer-sent message body (escaped)');
    else bad('messages page missing the customer-sent message body');
    if (res.text.includes('message-from-operator')) ok('messages page renders the operator bubble (.message-from-operator)');
    else bad('messages page missing the operator bubble class');
    if (res.text.includes('message-from-customer')) ok('messages page renders the customer bubble (.message-from-customer)');
    else bad('messages page missing the customer bubble class');
    // v2 M2+ H7d.3 (2026-08-16) — The v1 "Replying
    // from the portal is coming soon" disclaimer is
    // GONE (the customer can now reply via the form on
    // the same page). The test now checks for the reply
    // form.
    if (res.text.includes('id="reply-form"')) ok('messages page renders the H7d.3 reply form');
    else bad('messages page missing the H7d.3 reply form');
  } else {
    bad(`GET /portal/messages returned ${res.status}`);
  }
  // The page load should have marked the 1 unread operator-sent
  // message as read. Verify the read_at column is no longer null.
  try {
    const out = d1Exec(
      `SELECT read_at FROM customer_messages WHERE id = '${TEST_MSG_ID}';`
    );
    if (out.includes('"read_at":') && !out.match(/"read_at":\s*null/)) {
      ok('operator-sent message was marked read on /portal/messages page load');
    } else {
      bad('operator-sent message was NOT marked read on page load', out.slice(0, 200));
    }
  } catch (e) {
    bad('mark-read check failed', e.message.slice(0, 200));
  }
} catch (e) {
  bad('/portal/messages failed', e.message.slice(0, 200));
}

// ============================================================================
// §12. /portal/settings/password — the password set page (H7c.3c)
// ============================================================================

log('');
log('§12. /portal/settings/password: the password set page...');
try {
  const res = await http('GET', '/portal/settings/password', { cookies: jar });
  if (res.status === 200 && res.text) {
    ok('GET /portal/settings/password returned 200');
    if (res.text.includes('Set a password')) ok('password page renders the H1 ("Set a password")');
    else bad('password page missing the H1');
    if (res.text.includes('password-rules')) ok('password page renders the .password-rules list');
    else bad('password page missing the .password-rules list');
    if (res.text.includes('At least 12 characters')) ok('password page renders the length rule');
    else bad('password page missing the length rule');
    if (res.text.includes('At least 1 uppercase letter')) ok('password page renders the upper rule');
    else bad('password page missing the upper rule');
    if (res.text.includes('At least 1 lowercase letter')) ok('password page renders the lower rule');
    else bad('password page missing the lower rule');
    if (res.text.includes('At least 1 number')) ok('password page renders the number rule');
    else bad('password page missing the number rule');
    if (res.text.includes('At least 1 symbol')) ok('password page renders the symbol rule');
    else bad('password page missing the symbol rule');
    if (res.text.includes('id="password-form"')) ok('password page renders the #password-form (the JS intercepts + posts to /api/customer/password)');
    else bad('password page missing the #password-form');
  } else {
    bad(`GET /portal/settings/password returned ${res.status}`);
  }
} catch (e) {
  bad('/portal/settings/password failed', e.message.slice(0, 200));
}

// ============================================================================
// §13. /portal/logout — HTML-aware logout
// ============================================================================

log('');
log('§13. /portal/logout: HTML-aware logout → /portal/login...');
try {
  const res = await http('POST', '/portal/logout', { cookies: jar });
  if (res.status === 302 && res.location === '/portal/login') {
    ok('POST /portal/logout returned 302 to /portal/login');
  } else {
    bad(`POST /portal/logout returned ${res.status} (location=${res.location})`);
  }
  if (!jar.tidy_customer_session) {
    ok('tidy_customer_session cookie was cleared on logout');
  } else {
    bad('tidy_customer_session cookie was NOT cleared');
  }
} catch (e) {
  bad('/portal/logout failed', e.message.slice(0, 200));
}

// ============================================================================
// §14. /portal/dashboard after logout — middleware rejects
// ============================================================================

log('');
log('§14. /portal/dashboard after logout: middleware 401s...');
try {
  const res = await http('GET', '/portal/dashboard', { cookies: jar });
  if (res.status === 401) {
    ok('GET /portal/dashboard returned 401 (requireCustomer middleware rejected)');
  } else {
    bad(`GET /portal/dashboard returned ${res.status} (expected 401)`);
  }
} catch (e) {
  bad('GET /portal/dashboard after logout failed', e.message.slice(0, 200));
}

// ============================================================================
// §15. Magic-link failure UX — unknown token → 410 + HTML page
// ============================================================================

log('');
log('§15. /portal/verify with unknown token: 410 + "Link expired" page...');
try {
  const res = await http('GET', '/portal/verify?token=does-not-exist', { cookies: jar });
  if (res.status === 410) {
    ok('GET /portal/verify?token=unknown returned 410');
  } else {
    bad(`GET /portal/verify?token=unknown returned ${res.status} (expected 410)`);
  }
  if (res.text && (res.text.includes('Link expired') || res.text.includes('Link already used'))) {
    ok('verify failure page renders the friendly message');
  } else {
    bad('verify failure page missing the friendly message');
  }
  if (res.text && res.text.includes('Send me a new link')) {
    ok('verify failure page has the "Send me a new link" CTA');
  } else {
    bad('verify failure page missing the CTA');
  }
} catch (e) {
  bad('/portal/verify failure UX check failed', e.message.slice(0, 200));
}

// ============================================================================
// §16. Cross-cookie isolation — better-auth cookie does NOT grant portal access
// ============================================================================

log('');
log('§16. Cross-cookie isolation: tidy.session_token does NOT grant portal access...');
try {
  const fakeJar = { tidy_session: 'fake-better-auth-session-token' };
  const res = await http('GET', '/portal/dashboard', { cookies: fakeJar });
  if (res.status === 401) {
    ok('GET /portal/dashboard with a better-auth session returned 401 (no cross-cookie access)');
  } else {
    bad(`GET /portal/dashboard with better-auth session returned ${res.status} (expected 401)`);
  }
} catch (e) {
  bad('cross-cookie isolation check failed', e.message.slice(0, 200));
}

// ============================================================================
// §17. Audit log — 5+ rows in customer_portal_audit_log
// ============================================================================

log('');
log('§17. Audit log: 5+ per-page actions in customer_portal_audit_log...');
try {
  // Re-establish a session for the test customer (we logged out in §13).
  const now = Date.now();
  const expiresAt = now + 15 * 60 * 1000;
  const token = crypto.randomBytes(24).toString('base64url');
  d1Exec(
    `INSERT INTO customer_invites (id, customer_id, org_id, token, created_at, expires_at) VALUES ('h7cfull_inv2', '${TEST_CUSTOMER_ID}', '${testOrgId}', '${token}', ${now}, ${expiresAt});`
  );
  await http('GET', `/portal/verify?token=${token}`, { cookies: jar });

  // Walk the pages that write per-page audit actions.
  await http('GET', '/portal/dashboard', { cookies: jar });
  await http('GET', '/portal/bids', { cookies: jar });
  // v2 M2+ H7d.9 (2026-08-16) — the per-bid detail
  // page writes a separate 'bid_detail_viewed' audit
  // action (distinct from the list page's 'bid_viewed').
  // The walk includes the detail page so the §17 audit
  // log check finds the new row.
  await http('GET', `/portal/bids/${TEST_BID_ID}`, { cookies: jar });
  await http('GET', '/portal/invoices', { cookies: jar });
  await http('GET', '/portal/services', { cookies: jar });
  await http('GET', '/portal/messages', { cookies: jar });
  await http('GET', '/portal/settings/password', { cookies: jar });

  const expectedActions = [
    'dashboard_viewed',
    'bid_viewed',
    'invoice_viewed',
    'service_viewed',
    'message_viewed',
  ];
  for (const action of expectedActions) {
    const out = d1Exec(
      `SELECT action FROM customer_portal_audit_log WHERE customer_id = '${TEST_CUSTOMER_ID}' AND action = '${action}' ORDER BY created_at DESC LIMIT 1;`
    );
    if (out.includes(`"action": "${action}"`)) {
      ok(`customer_portal_audit_log has a ${action} row for the test customer`);
    } else {
      bad(`customer_portal_audit_log is missing the ${action} row`, out.slice(0, 200));
    }
  }
  // v2 M2+ H7d.9 (2026-08-16) — The per-bid detail
  // page writes a new 'bid_detail_viewed' audit action
  // (distinct from the list page's 'bid_viewed'). §17b.2
  // exercises the route; the row should be in the log.
  const detailOut = d1Exec(
    `SELECT action FROM customer_portal_audit_log WHERE customer_id = '${TEST_CUSTOMER_ID}' AND action = 'bid_detail_viewed' ORDER BY created_at DESC LIMIT 1;`
  );
  if (detailOut.includes('"action": "bid_detail_viewed"')) {
    ok("customer_portal_audit_log has a bid_detail_viewed row (H7d.9)");
  } else {
    bad('customer_portal_audit_log is missing the bid_detail_viewed row', detailOut.slice(0, 200));
  }
  // v2 M2+ H7d.8 hotfix (2026-08-16) — The dashboard row
  // should include the `messagesUnreadCount` field. We
  // check for the field's presence (not its value) —
  // the value depends on whether /portal/messages has
  // been visited (which marks operator-sent messages as
  // read). §7's dashboard view sees unread=1, but §17's
  // re-visit sees unread=0 (after §11's mark-read).
  const dashOut = d1Exec(
    `SELECT metadata FROM customer_portal_audit_log WHERE customer_id = '${TEST_CUSTOMER_ID}' AND action = 'dashboard_viewed' ORDER BY created_at DESC LIMIT 1;`
  );
  if (dashOut.includes('messagesUnreadCount')) {
    ok('dashboard_viewed audit log row includes the messagesUnreadCount field (H7c.4)');
  } else {
    bad('dashboard_viewed audit log row is missing the messagesUnreadCount field', dashOut.slice(0, 300));
  }
} catch (e) {
  bad('audit log check failed', e.message.slice(0, 200));
}

// ============================================================================
// §17b. H7d.9 polish pass (2026-08-16) — Pay button, bid
// detail page, dashboard action row, Tidy-branded 404
// ============================================================================
//
// The 4 new surfaces are exercised end-to-end against
// prod D1. Each section is independent — failures in
// one section don't affect the others. The seed data
// from §3 is still in place (the §18 cleanup hasn't
// run yet).

log('');
log('§17b. H7d.9 polish pass — 4 new surfaces (Pay button + bid detail + dashboard actions + 404)...');

// §17b.1 — /portal/invoices: the Pay button on each
// unpaid invoice. The button is a .row-pay link
// pointing to /pay/:id. We assert the button is
// present for the unpaid seeded invoice + absent for
// a paid/void invoice (none of those are seeded, so
// we just assert the button is present).
try {
  const res = await http('GET', '/portal/invoices', { cookies: jar });
  if (res.status === 200 && res.text) {
    if (res.text.includes(`href="/pay/${TEST_INVOICE_ID}"`)) {
      ok(`/portal/invoices has a Pay button for the seeded invoice → /pay/${TEST_INVOICE_ID}`);
    } else {
      bad('/portal/invoices is missing the Pay button for the seeded invoice');
    }
    if (res.text.includes('class="row-pay"')) {
      ok('/portal/invoices has the .row-pay class (the new primary pill style)');
    } else {
      bad('/portal/invoices is missing the .row-pay class');
    }
  } else {
    bad(`GET /portal/invoices returned ${res.status} (H7d.9 polish check)`);
  }
} catch (e) {
  bad('/portal/invoices H7d.9 check failed', e.message.slice(0, 200));
}

// §17b.2 — /portal/bids/:id: the per-bid detail page.
// We assert the page renders the bid title, line items
// (none seeded; the test asserts the empty-state
// message), and the "Back to bids" link. We also assert
// the page is NOT a Tidy-branded 404 (the bid exists
// + belongs to the customer).
try {
  const res = await http('GET', `/portal/bids/${TEST_BID_ID}`, { cookies: jar });
  if (res.status === 200 && res.text) {
    if (res.text.includes('H7c Full Test Bid')) {
      ok('/portal/bids/:id renders the bid title');
    } else {
      bad('/portal/bids/:id is missing the bid title');
    }
    if (res.text.includes('Back to bids') || res.text.includes('All bids')) {
      ok('/portal/bids/:id has the "Back to all bids" link');
    } else {
      bad('/portal/bids/:id is missing the "Back to all bids" link');
    }
    if (res.text.includes('No line items on this bid')) {
      ok('/portal/bids/:id renders the empty-state for bids with no line items');
    } else {
      bad('/portal/bids/:id is missing the empty-state for bids with no line items');
    }
    // v2 M2+ H7d.10 (2026-08-16) — proposal-level tax breakdown
    // (BidGuru/ZenMaid parity). The test bid is seeded with
    // subtotal=12500, tax_rate_bps=825, tax_cents=1031, total=13531.
    // The portal page should render "Subtotal $125.00" +
    // "Tax (8.25%) $10.31" rows above the existing "Total" row.
    if (res.text.includes('Subtotal</span>') && res.text.includes('Tax (8.25%)</span>')) {
      ok('/portal/bids/:id shows the Subtotal + Tax (8.25%) rows for bids with tax');
    } else {
      bad('/portal/bids/:id is missing the H7d.10 Subtotal + Tax rows');
    }
    // v2 M2+ H7d.10 (2026-08-16) — the grand-total row is the
    // SUM of subtotal + tax (12500 + 1031 = 13531 cents =
    // $135.31). The test bid is seeded with these exact values,
    // so the portal must reflect them — a regression in the tax
    // math (e.g. accidentally displaying only the subtotal) would
    // catch here.
    if (res.text.includes('$135.31')) {
      ok('/portal/bids/:id grand total is subtotal + tax ($135.31)');
    } else {
      bad('/portal/bids/:id grand total is wrong (expected $135.31)');
    }
    // v2 M2+ H7d.10 polish (2026-08-17) — fetch the 2nd test
    // bid (tax-exempt customer, no tax row on the bid). The
    // portal page must NOT show the "Subtotal" or "Tax" rows
    // for this bid — the breakdown is hidden when taxCents=0.
    try {
      const exemptRes = await http('GET', `/portal/bids/${TEST_BID_EXEMPT_ID}`, { cookies: jar });
      if (exemptRes.status === 200 && exemptRes.text) {
        if (!exemptRes.text.includes('Subtotal</span>') && !exemptRes.text.includes('Tax (8.25%)</span>')) {
          ok('/portal/bids/:id (tax-exempt customer) does NOT show Subtotal/Tax rows');
        } else {
          bad('/portal/bids/:id (tax-exempt) is showing tax rows it should not show');
        }
        // Grand total = subtotal (no tax added). $125.00.
        if (exemptRes.text.includes('$125.00')) {
          ok('/portal/bids/:id (tax-exempt) grand total is $125.00 (subtotal only)');
        } else {
          bad('/portal/bids/:id (tax-exempt) grand total is wrong (expected $125.00)');
        }
      } else {
        bad(`GET /portal/bids/${TEST_BID_EXEMPT_ID} returned ${exemptRes.status}`);
      }
    } catch (e) {
      bad('/portal/bids/:id (tax-exempt) H7d.10 polish check failed', e.message.slice(0, 200));
    }
  } else {
    bad(`GET /portal/bids/${TEST_BID_ID} returned ${res.status}`);
  }
} catch (e) {
  bad('/portal/bids/:id H7d.9 check failed', e.message.slice(0, 200));
}

// §17b.2b — /portal/bids/:id: 404 for an unknown bid id.
// We assert the catch-all returns a Tidy-branded 404
// with a "Back to dashboard" link (the customer is
// signed in, so the cookie check picks the dashboard
// path, not the sign-in path).
try {
  const fakeId = '0'.repeat(32);
  const res = await http('GET', `/portal/bids/${fakeId}`, { cookies: jar });
  if (res.status === 404 && res.text) {
    if (res.text.includes('Page not found') || res.text.includes('Bid not found')) {
      ok('/portal/bids/<unknown> returns 404 with a Tidy-branded page');
    } else {
      bad('/portal/bids/<unknown> 404 is missing the Tidy-branded message');
    }
  } else {
    bad(`/portal/bids/<unknown> returned ${res.status} (expected 404)`);
  }
} catch (e) {
  bad('/portal/bids/<unknown> H7d.9 check failed', e.message.slice(0, 200));
}

// §17b.3 — /portal/dashboard: the new action row.
// The Settings link uses .dashboard-action (not
// .signout-btn) + sits in a .dashboard-actions wrapper
// that's a sibling of the signout <form> (not a child).
try {
  const res = await http('GET', '/portal/dashboard', { cookies: jar });
  if (res.status === 200 && res.text) {
    if (res.text.includes('class="dashboard-actions"')) {
      ok('/portal/dashboard has the .dashboard-actions wrapper');
    } else {
      bad('/portal/dashboard is missing the .dashboard-actions wrapper');
    }
    if (res.text.includes('class="dashboard-action" href="/portal/settings"')) {
      ok('/portal/dashboard Settings link uses .dashboard-action class');
    } else {
      bad('/portal/dashboard Settings link is missing the .dashboard-action class');
    }
    if (res.text.includes('class="dashboard-action dashboard-action-danger"')) {
      ok('/portal/dashboard Sign out button uses the .dashboard-action-danger variant');
    } else {
      bad('/portal/dashboard Sign out button is missing the danger variant');
    }
    if (res.text.includes('class="dashboard-action-form" method="post" action="/portal/logout"')) {
      ok('/portal/dashboard Sign out is a separate <form> (not wrapping Settings)');
    } else {
      bad('/portal/dashboard Sign out <form> is missing or wrapped around Settings');
    }
  } else {
    bad(`GET /portal/dashboard returned ${res.status} (H7d.9 polish check)`);
  }
} catch (e) {
  bad('/portal/dashboard H7d.9 check failed', e.message.slice(0, 200));
}

// §17b.4 — /portal/<unknown>: Tidy-branded 404 for an
// arbitrary unmatched path. The catch-all returns 404
// + the Tidy-branded "Page not found" page. We pick
// a path that doesn't match any /portal/* route.
try {
  const res = await http('GET', '/portal/this-does-not-exist', { cookies: jar });
  if (res.status === 404 && res.text) {
    if (res.text.includes('Page not found')) {
      ok('/portal/<unknown> returns 404 with a Tidy-branded page');
    } else {
      bad('/portal/<unknown> 404 is missing the Tidy-branded message');
    }
    // The back link should be /portal/dashboard (the
    // customer is signed in via the jar).
    if (res.text.includes('href="/portal/dashboard"') && res.text.includes('Back to dashboard')) {
      ok('/portal/<unknown> links to "Back to dashboard" (customer is signed in)');
    } else {
      bad('/portal/<unknown> back link is missing or wrong');
    }
  } else {
    bad(`/portal/<unknown> returned ${res.status} (expected 404)`);
  }
} catch (e) {
  bad('/portal/<unknown> H7d.9 check failed', e.message.slice(0, 200));
}

// §17b.5 — /portal/<unknown> WITHOUT the session
// cookie: the 404 should still render, but the back
// link should be /portal/login (the cookie check
// picks the sign-in path). Uses a fresh empty jar.
try {
  const anonJar = {};
  const res = await http('GET', '/portal/this-does-not-exist', { cookies: anonJar });
  if (res.status === 404 && res.text) {
    if (res.text.includes('href="/portal/login"') && res.text.includes('Back to sign in')) {
      ok('/portal/<unknown> with no session links to "Back to sign in"');
    } else {
      bad('/portal/<unknown> with no session has the wrong back link');
    }
  } else {
    bad(`/portal/<unknown> with no session returned ${res.status} (expected 404)`);
  }
} catch (e) {
  bad('/portal/<unknown> no-session H7d.9 check failed', e.message.slice(0, 200));
}

// §17b.6 — /portal/bids: the list now links each row
// to /portal/bids/:id. We assert the new .list-row-link
// + .list-row-view classes are present.
try {
  const res = await http('GET', '/portal/bids', { cookies: jar });
  if (res.status === 200 && res.text) {
    if (res.text.includes(`class="list-row-link" href="/portal/bids/${TEST_BID_ID}"`)) {
      ok('/portal/bids list rows link to /portal/bids/:id via .list-row-link');
    } else {
      bad('/portal/bids list rows are missing the .list-row-link');
    }
    if (res.text.includes(`class="list-row-view" href="/portal/bids/${TEST_BID_ID}"`)) {
      ok('/portal/bids list rows have a "View →" link via .list-row-view');
    } else {
      bad('/portal/bids list rows are missing the .list-row-view');
    }
  } else {
    bad(`GET /portal/bids returned ${res.status} (H7d.9 polish check)`);
  }
} catch (e) {
  bad('/portal/bids H7d.9 check failed', e.message.slice(0, 200));
}

// ============================================================================
// §18. CLEANUP — delete the test customer + their downstream rows
// ============================================================================

log('');
log('§18. Cleanup: deleting the test customer + downstream rows...');
try {
  d1Exec(`DELETE FROM customer_portal_audit_log WHERE customer_id = '${TEST_CUSTOMER_ID}';`);
  d1Exec(`DELETE FROM customer_portal_sessions WHERE customer_id = '${TEST_CUSTOMER_ID}';`);
  d1Exec(`DELETE FROM customer_invites WHERE customer_id = '${TEST_CUSTOMER_ID}';`);
  d1Exec(`DELETE FROM customer_credentials WHERE customer_id = '${TEST_CUSTOMER_ID}';`);
  d1Exec(`DELETE FROM customer_messages WHERE customer_id = '${TEST_CUSTOMER_ID}';`);
  d1Exec(`DELETE FROM schedule_entries WHERE id = '${TEST_SCHEDULE_ID}';`);
  d1Exec(`DELETE FROM invoices WHERE id = '${TEST_INVOICE_ID}';`);
  d1Exec(`DELETE FROM bids WHERE id = '${TEST_BID_ID}';`);
  d1Exec(`DELETE FROM bids WHERE id = '${TEST_BID_EXEMPT_ID}';`);
  d1Exec(`DELETE FROM buildings WHERE id = '${TEST_BUILDING_ID}';`);
  d1Exec(`DELETE FROM customers WHERE id = '${TEST_CUSTOMER_ID}';`);
  d1Exec(`DELETE FROM customers WHERE id = '${TEST_CUSTOMER_EXEMPT_ID}';`);
  if (testOrgId) d1Exec(`DELETE FROM organizations WHERE id = '${testOrgId}';`);
  if (testUserId) d1Exec(`DELETE FROM user WHERE id = '${testUserId}';`);
  ok('wiped test customer + org + user + downstream rows');
} catch (e) {
  bad('cleanup delete failed', e.message.slice(0, 200));
}

// ============================================================================
// Summary
// ============================================================================

log('');
log('=================================');
log(`H7c FULL live-verify: ${pass} pass, ${fail} fail`);
log('=================================');

// ============================================================================
// §19. v2 M2+ H7d.8 (2026-08-16) — H7d-specific assertions
// ============================================================================
// The 8 H7d sub-slices (H7d.1 → H7d.7) all shipped in this
// session. The 4 assertions below cover the most
// user-visible H7d surfaces that aren't already covered
// by the §1-§18 flow above. They're separate sections
// (not interleaved) so a failure in one doesn't block the
// others.
log('');
log('§19. H7d.8 closeout assertions (H7d.1 → H7d.7 surfaces)...');

// 19.1. H7d.4 — /portal/settings/sessions renders the
//        THIS DEVICE badge for the current session. We
//        set up a self-contained test customer + org +
//        user (since §18 just wiped the §3 data) +
//        establish a session + GET the sessions page +
//        assert the badge + the session list is present.
const h7d4Jar = {};
let h7d4TestUserId, h7d4TestOrgId, h7d4TestCustomerId;
try {
  const now = Date.now();
  h7d4TestUserId = `h7cfull_d4_user_${now}`;
  h7d4TestOrgId = `h7cfull_d4_org_${now}`;
  h7d4TestCustomerId = `h7cfull_d4_cust_${now}`;
  d1Exec(
    `INSERT INTO user (id, name, email) VALUES ('${h7d4TestUserId}', 'H7d4 Test User', 'h7cfull-d4-user-${now}@example.com');`
  );
  d1Exec(
    `INSERT INTO organizations (id, name, created_by, created_at, updated_at) VALUES ('${h7d4TestOrgId}', 'H7d4 Test Org', '${h7d4TestUserId}', ${now}, ${now});`
  );
  d1Exec(
    `INSERT INTO customers (id, org_id, name, contact_email, portal_access_enabled, created_at, updated_at) VALUES ('${h7d4TestCustomerId}', '${h7d4TestOrgId}', 'H7d4 Test Customer', 'h7cfull-d4-${now}@example.com', 1, ${now}, ${now});`
  );
  const expiresAt = now + 15 * 60 * 1000;
  const token = crypto.randomBytes(24).toString('base64url');
  d1Exec(
    `INSERT INTO customer_invites (id, customer_id, org_id, token, created_at, expires_at) VALUES ('h7cfull_d4_inv', '${h7d4TestCustomerId}', '${h7d4TestOrgId}', '${token}', ${now}, ${expiresAt});`
  );
  const verifyRes = await http('GET', `/portal/verify?token=${token}`, { cookies: h7d4Jar });
  if (verifyRes.status === 302) {
    const sessionsRes = await http('GET', '/portal/settings/sessions', { cookies: h7d4Jar });
    if (sessionsRes.status === 200 && sessionsRes.text) {
      if (sessionsRes.text.includes('session-current-badge') && sessionsRes.text.includes('THIS DEVICE')) {
        ok('H7d.4 /portal/settings/sessions renders the THIS DEVICE badge for the current session');
      } else {
        bad('H7d.4 /portal/settings/sessions missing the THIS DEVICE badge');
      }
      if (sessionsRes.text.includes('settings-nav')) {
        ok('H7d.4 /portal/settings/sessions renders the settings sub-nav');
      } else {
        bad('H7d.4 /portal/settings/sessions missing the settings sub-nav');
      }
    } else {
      bad(`H7d.4 /portal/settings/sessions returned ${sessionsRes.status} (expected 200)`);
    }
  } else {
    bad(`H7d.4 verify re-establishment returned ${verifyRes.status}`);
  }
} catch (e) {
  bad('H7d.4 sessions page check failed', e.message.slice(0, 200));
}

// 19.2. H7d.6 — /portal/login renders the "I forgot my
//        email" <details> element with the operator-
//        contact body.
try {
  const loginRes = await http('GET', '/portal/login', {});
  if (loginRes.status === 200 && loginRes.text) {
    if (loginRes.text.includes('I forgot my email') && loginRes.text.includes('Reach out to your operator directly')) {
      ok('H7d.6 /portal/login renders the "I forgot my email" <details> with the operator-contact body');
    } else {
      bad('H7d.6 /portal/login missing the forgot-email disclosure');
    }
  } else {
    bad(`H7d.6 /portal/login returned ${loginRes.status} (expected 200)`);
  }
} catch (e) {
  bad('H7d.6 forgot-email check failed', e.message.slice(0, 200));
}

// 19.3. H7d.5 — /portal/login renders BOTH the magic-
//        link form AND the password form, separated by
//        the "or" divider.
try {
  const loginRes2 = await http('GET', '/portal/login', {});
  if (loginRes2.status === 200 && loginRes2.text) {
    if (loginRes2.text.includes('id="login-form"') && loginRes2.text.includes('id="password-form"') && loginRes2.text.includes('class="login-divider"')) {
      ok('H7d.5 /portal/login renders BOTH forms + the "or" divider');
    } else {
      bad('H7d.5 /portal/login missing the 2 forms or the "or" divider');
    }
    if (loginRes2.text.includes('Sign in with password')) {
      ok('H7d.5 /portal/login renders the "Sign in with password" button');
    } else {
      bad('H7d.5 /portal/login missing the "Sign in with password" button');
    }
  } else {
    bad(`H7d.5 /portal/login returned ${loginRes2.status} (expected 200)`);
  }
} catch (e) {
  bad('H7d.5 password form check failed', e.message.slice(0, 200));
}

// 19.4. H7d.3 — POST /api/customer/messages (the customer
//        reply endpoint) accepts a body + writes a row +
//        returns 200 {ok, message:{id, sentAt}}. Uses
//        the §19.1 session (the H7d.4 test customer is
//        still signed in).
try {
  const msgBody = 'H7d.8 verify-h7c-full reply assertion at ' + new Date().toISOString();
  const replyRes = await http('POST', '/api/customer/messages', {
    cookies: h7d4Jar,
    body: { body: msgBody },
  });
  if (replyRes.status === 200 && replyRes.json && replyRes.json.ok === true && replyRes.json.message && replyRes.json.message.id) {
    ok('H7d.3 POST /api/customer/messages returned 200 + the new message id');
    // Check the message was actually written to D1.
    const out = d1Exec(
      `SELECT body FROM customer_messages WHERE id = '${replyRes.json.message.id}';`
    );
    if (out.includes('H7d.8 verify-h7c-full reply assertion')) {
      ok('H7d.3 the new message is in customer_messages on prod D1');
    } else {
      bad('H7d.3 the new message was not found in customer_messages', out.slice(0, 200));
    }
  } else {
    bad(`H7d.3 POST /api/customer/messages returned ${replyRes.status}`, JSON.stringify(replyRes.json).slice(0, 200));
  }
} catch (e) {
  bad('H7d.3 customer reply check failed', e.message.slice(0, 200));
}

log('');
log('=================================');
log(`H7c + H7d FULL live-verify: ${pass} pass, ${fail} fail`);
log('=================================');
process.exit(fail === 0 ? 0 : 1);
}

main().catch((e) => {
  log(`FATAL  ${e.message}`);
  process.exit(1);
});
