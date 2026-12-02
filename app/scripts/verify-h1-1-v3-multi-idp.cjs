/**
 * v2 M2+ H1.1 v3 (2026-08-17) — live-verify script for the
 * H1.1 v3 deploy (multi-IdP + SAML login audit log).
 *
 * Per DB-HARDEN.md §8.3.1 (Q1.1.c — locked 2026-08-17): the
 * org can have N IdPs with unique `idp_priority` values. The
 * v3 verify checks the deployed routes + the new `org_sso_idp`
 * table on prod D1.
 *
 * Usage (from app/):
 *   TIDY_EMAIL=tidy-test-account@proton.me \
 *   TIDY_PASSWORD=... \
 *   node scripts/verify-h1-1-v3-multi-idp.cjs
 *
 * What this script asserts (5 assertions):
 *   1. The `org_sso_idp` table exists on prod (migration 0065
 *      applied).
 *   2. The `org_sso_config` table is now the minimal 1:1 table
 *      (4 columns, not 10).
 *   3. The unique index `org_sso_idp_org_priority_idx` exists
 *      on prod (the Q1.1.c spec requires it).
 *   4. GET /api/orgs/:id/sso (with auth) returns the new
 *      multi-IdP shape: `{ ssoEnabled, configured, idps: [] }`.
 *   5. POST /api/orgs/:id/sso (no auth) → 401.
 *
 * IMPORTANT: this script does NOT trigger a real IdP enable
 * (the break-glass email is sent to every org member on first
 * enable — that requires the user's "SEND THE EMAIL" approval
 * per the cross-project hard rule). It only tests the
 * schema + API surface.
 */
/* eslint-disable @typescript-eslint/no-require-imports */
const { execSync } = require('node:child_process');

const BASE = process.env.TIDY_BASE || 'https://tidyhq.app';
const EMAIL = process.env.TIDY_EMAIL || 'tidy-test-account@proton.me';
const PASSWORD = process.env.TIDY_PASSWORD;
const ACCOUNT_ID = process.env.CF_ACCOUNT_ID;
const DB_NAME = process.env.TIDY_DB_NAME || 'tidy-prod';

if (!PASSWORD) {
  console.error('❌ TIDY_PASSWORD env var is required');
  process.exit(1);
}
if (!ACCOUNT_ID) {
  console.error('❌ CF_ACCOUNT_ID env var is required');
  process.exit(1);
}

function d1Exec(sql) {
  // Run a single SQL statement via wrangler d1 execute.
  // Returns { results, error } (mirrors the v1 verify shape).
  try {
    const out = execSync(
      `pnpm exec wrangler d1 execute ${DB_NAME} --remote --command "${sql.replace(/"/g, '\\"')}" --json`,
      { encoding: 'utf-8', stdio: ['ignore', 'pipe', 'pipe'] }
    );
    const parsed = JSON.parse(out);
    return { results: parsed[0]?.results ?? [], error: null };
  } catch (e) {
    return { results: [], error: e.message };
  }
}

(async () => {
  // 1. Sign in via better-auth.
  const signInRes = await fetch(`${BASE}/api/auth/sign-in/email`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      origin: BASE,
    },
    body: JSON.stringify({ email: EMAIL, password: PASSWORD }),
  });
  if (signInRes.status !== 200) {
    console.error(`❌ Sign-in failed: ${signInRes.status}`);
    console.error(await signInRes.text());
    process.exit(1);
  }
  const setCookies = signInRes.headers.getSetCookie
    ? signInRes.headers.getSetCookie()
    : (signInRes.headers.get('set-cookie') || '').split(/,(?=[^ ])/);
  const cookieHeader = setCookies
    .map((c) => c.split(';')[0])
    .filter((c) => c && (c.startsWith('tidy.session_data=') || c.startsWith('tidy.session_token=')))
    .join('; ');
  if (!cookieHeader) {
    console.error('❌ No session cookies in sign-in response');
    process.exit(1);
  }
  console.log(`Signed in as ${EMAIL}`);

  // 2. Find the user's first org.
  const meRes = await fetch(`${BASE}/api/me`, {
    headers: { cookie: cookieHeader, origin: BASE },
  });
  if (meRes.status !== 200) {
    console.error(`❌ /api/me failed: ${meRes.status}`);
    console.error(await meRes.text());
    process.exit(1);
  }

  // Use the orgs endpoint to find the org ID.
  const orgsRes = await fetch(`${BASE}/api/orgs`, {
    headers: { cookie: cookieHeader, origin: BASE },
  });
  if (orgsRes.status !== 200) {
    console.error(`❌ /api/orgs failed: ${orgsRes.status}`);
    console.error(await orgsRes.text());
    process.exit(1);
  }
  const orgsBody = await orgsRes.json();
  const org = orgsBody.orgs && orgsBody.orgs[0];
  if (!org) {
    console.error('❌ User has no orgs');
    process.exit(1);
  }
  const orgId = org.id;
  console.log(`Using org: ${org.name} (${orgId})`);
  let passed = 0;
  let failed = 0;

  function ok(msg) { console.log(`  ✓ ${msg}`); passed += 1; }
  function bad(msg) { console.log(`  ✗ ${msg}`); failed += 1; }
  function info(msg) { console.log(`  INFO  ${msg}`); }

  async function check(name, fn) {
    try {
      await fn();
      console.log(`  ✓ ${name}`);
      passed += 1;
    } catch (e) {
      console.log(`  ✗ ${name}`);
      console.log(`      ${e.message}`);
      failed += 1;
    }
  }

  async function fetchWith(url, opts = {}) {
    return fetch(url, {
      ...opts,
      redirect: 'manual',
      headers: {
        'user-agent': 'verify-h1-1-v3/1.0 (live-verify script)',
        origin: BASE,
        ...(opts.headers || {}),
      },
    });
  }

  console.log('');
  console.log('=== H1.1 v3 live verify ===');
  console.log(`base: ${BASE}`);
  console.log(`org: ${orgId}`);
  console.log(`test user: ${EMAIL} (${org.role})`);
  console.log('');

  await check('1. The org_sso_idp table exists on prod (migration 0065)', () => {
    const r = d1Exec("SELECT name FROM sqlite_master WHERE type='table' AND name='org_sso_idp';");
    if (r.error) throw new Error(`wrangler error: ${r.error}`);
    if (r.results.length === 0) {
      throw new Error('org_sso_idp table not found on prod (migration 0065 not applied)');
    }
    ok('org_sso_idp table exists on prod');
  });

  await check('2. The org_sso_config table is now the minimal 1:1 (4 columns, not 10)', () => {
    const r = d1Exec("PRAGMA table_info(org_sso_config);");
    if (r.error) throw new Error(`wrangler error: ${r.error}`);
    if (r.results.length === 0) {
      throw new Error('org_sso_config table not found on prod');
    }
    if (r.results.length !== 4) {
      throw new Error(`expected 4 columns, got ${r.results.length}: ${r.results.map(c => c.name).join(', ')}`);
    }
    const colNames = r.results.map(c => c.name);
    for (const expected of ['org_id', 'sso_enabled', 'created_at', 'updated_at']) {
      if (!colNames.includes(expected)) {
        throw new Error(`missing column: ${expected}`);
      }
    }
    ok('org_sso_config has the 4 expected columns (org_id, sso_enabled, created_at, updated_at)');
  });

  await check('3. The unique (org_id, idp_priority) index exists on prod', () => {
    const r = d1Exec("SELECT name FROM sqlite_master WHERE type='index' AND tbl_name='org_sso_idp' AND name='org_sso_idp_org_priority_idx';");
    if (r.error) throw new Error(`wrangler error: ${r.error}`);
    if (r.results.length === 0) {
      throw new Error('org_sso_idp_org_priority_idx not found on prod (Q1.1.c spec requires it)');
    }
    ok('org_sso_idp_org_priority_idx exists on prod');
  });

  await check('4. GET /api/orgs/:id/sso (with auth) returns the new multi-IdP shape', async () => {
    const res = await fetchWith(`${BASE}/api/orgs/${orgId}/sso`, {
      headers: { cookie: cookieHeader },
    });
    if (res.status !== 200) {
      throw new Error(`expected 200, got ${res.status}`);
    }
    const body = await res.json();
    if (typeof body.ssoEnabled !== 'boolean') {
      throw new Error(`expected ssoEnabled: boolean, got ${JSON.stringify(body)}`);
    }
    if (!Array.isArray(body.idps)) {
      throw new Error(`expected idps: Array, got ${JSON.stringify(body)}`);
    }
    if (body.idps.length !== 0) {
      throw new Error(`expected idps.length === 0 (no org has enabled SAML yet), got ${body.idps.length}`);
    }
  });

  await check('5. POST /api/orgs/:id/sso (no auth) → 401 (route still auth-gated)', async () => {
    const res = await fetchWith(`${BASE}/api/orgs/${orgId}/sso`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ idpMetadataXml: '<fake/>' }),
    });
    if (res.status !== 401) {
      throw new Error(`expected 401, got ${res.status}`);
    }
  });

  console.log('');
  console.log(`=== ${passed} passed, ${failed} failed ===`);
  if (failed > 0) {
    process.exit(1);
  }
})();
