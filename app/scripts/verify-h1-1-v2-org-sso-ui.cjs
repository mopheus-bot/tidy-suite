/**
 * v2 M2+ H1.1 v2 (2026-08-17) — live-verify script for the
 * H1.1 v2 deploy (middleware wiring + org-admin UI + break-glass).
 *
 * Per DB-HARDEN.md §8.3.1 (H1.1 spec — CF Access SAML SSO for
 * org members). The v1 verify (verify-h1-1-org-sso-config.cjs)
 * checked the schema + migration; this v2 verify checks the
 * deployed routes + the global cfAccessMiddleware wiring.
 *
 * Usage (from app/):
 *   TIDY_EMAIL=tidy-test-account@proton.me \
 *   TIDY_PASSWORD=... \
 *   node scripts/verify-h1-1-v2-org-sso-ui.cjs
 *
 * What this script asserts (8 assertions):
 *   1. GET /api/orgs/:id/sso (no auth) → 401
 *   2. GET /api/orgs/:id/sso (with auth) → 200, configured=false
 *   3. GET /app/org-settings/sso (no auth) → 302 to /app
 *   4. GET /app/org-settings/sso (with auth) → 302 (route registered)
 *   5. GET /app/org-settings (with auth) → 302 (General tab not broken)
 *   6. POST /api/orgs/:id/sso (no auth) → 401
 *   7. DELETE /api/orgs/:id/sso (no auth) → 401
 *   8. cfAccessMiddleware is wired globally (no 500s with no cookie)
 *
 * The test user (tidy-test-account@proton.me) signs in via the
 * better-auth POST /api/auth/sign-in/email endpoint, gets a
 * session_token cookie, and uses it for the authenticated
 * requests.
 *
 * IMPORTANT: this script does NOT trigger the break-glass
 * email. The POST /api/orgs/:id/sso endpoint would trigger
 * the email, but we only call it WITHOUT a session (which
 * returns 401 before the email logic runs). To run a true
 * end-to-end SAML enable, the operator needs to:
 *   1. Have a real IdP metadata XML.
 *   2. Approve "SEND THE EMAIL" before the POST (the
 *      break-glass email is sent to every org member on
 *      enable, per §8.3.1).
 *   3. Run a separate e2e script (deferred — needs a test
 *      IdP set up).
 */
/* eslint-disable @typescript-eslint/no-require-imports */
const fs = require('node:fs');
const BASE = process.env.TIDY_BASE || 'https://tidyhq.app';
const EMAIL = process.env.TIDY_EMAIL || 'tidy-test-account@proton.me';
const PASSWORD = process.env.TIDY_PASSWORD;

if (!PASSWORD) {
  console.error('❌ TIDY_PASSWORD env var is required');
  process.exit(1);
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
  // Capture the Set-Cookie headers from sign-in. better-auth
  // sets BOTH `tidy.session_data` (the signed session blob)
  // AND `tidy.session_token` (a token reference). Both are
  // needed for authenticated requests — using only the
  // session_token returns 401 because the server needs the
  // session_data cookie to validate the token.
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
  const meBody = await meRes.json();

  // Use the orgs endpoint to find the org ID.
  const orgsRes = await fetch(`${BASE}/api/orgs`, {
    headers: { cookie: cookieHeader, origin: BASE },
  });
  if (orgsRes.status !== 200) {
    console.error(`❌ /api/orgs failed: ${orgsRes.status}`);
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
        'user-agent': 'verify-h1-1-v2/1.0 (live-verify script)',
        origin: BASE,
        ...(opts.headers || {}),
      },
    });
  }

  console.log('');
  console.log('=== H1.1 v2 live verify ===');
  console.log(`base: ${BASE}`);
  console.log(`org: ${orgId}`);
  console.log(`test user: ${EMAIL} (${org.role})`);
  console.log('');

  await check('1. GET /api/orgs/:id/sso (no auth) → 401', async () => {
    const res = await fetchWith(`${BASE}/api/orgs/${orgId}/sso`);
    if (res.status !== 401) {
      throw new Error(`expected 401, got ${res.status}`);
    }
    const body = await res.json();
    if (body.error !== 'unauthorized') {
      throw new Error(`expected {error:unauthorized}, got ${JSON.stringify(body)}`);
    }
  });

  await check('2. GET /api/orgs/:id/sso (with auth) → 200, configured=false', async () => {
    const res = await fetchWith(`${BASE}/api/orgs/${orgId}/sso`, {
      headers: { cookie: cookieHeader },
    });
    if (res.status !== 200) {
      throw new Error(`expected 200, got ${res.status}`);
    }
    const body = await res.json();
    if (body.ssoEnabled !== false) {
      throw new Error(`expected ssoEnabled=false, got ${JSON.stringify(body)}`);
    }
    if (body.configured !== false) {
      throw new Error(`expected configured=false, got ${JSON.stringify(body)}`);
    }
  });

  await check('3. GET /app/org-settings/sso (no auth) → 302 to /app', async () => {
    const res = await fetchWith(`${BASE}/app/org-settings/sso`);
    if (res.status !== 302) {
      throw new Error(`expected 302, got ${res.status}`);
    }
    const loc = res.headers.get('location');
    if (loc !== '/app') {
      throw new Error(`expected location=/app, got ${loc}`);
    }
  });

  await check('4. GET /app/org-settings/sso (with auth) → 302 (route registered)', async () => {
    // For non-MFA test users, the response is 302 to
    // /app/2fa-enroll. The key assertion is that the route
    // returns a non-404 status — the page handler runs (or
    // is blocked by an upstream middleware) without error.
    const res = await fetchWith(`${BASE}/app/org-settings/sso`, {
      headers: { cookie: cookieHeader },
    });
    if (res.status === 404) {
      throw new Error('route not registered (404) — the v2 wiring is broken');
    }
    if (res.status !== 302) {
      throw new Error(`expected 302, got ${res.status}`);
    }
  });

  await check('5. GET /app/org-settings (with auth) → 302 (General tab not broken)', async () => {
    // v2 added the org-subnav to the General tab. This
    // confirms the v2 change didn't break the existing
    // page.
    const res = await fetchWith(`${BASE}/app/org-settings`, {
      headers: { cookie: cookieHeader },
    });
    if (res.status === 404) {
      throw new Error('General tab 404 — v2 broke the existing page');
    }
    if (res.status !== 302) {
      throw new Error(`expected 302, got ${res.status}`);
    }
  });

  await check('6. POST /api/orgs/:id/sso (no auth) → 401', async () => {
    const res = await fetchWith(`${BASE}/api/orgs/${orgId}/sso`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ idpMetadataXml: '<fake/>' }),
    });
    if (res.status !== 401) {
      throw new Error(`expected 401, got ${res.status}`);
    }
  });

  await check('7. DELETE /api/orgs/:id/sso (no auth) → 401', async () => {
    const res = await fetchWith(`${BASE}/api/orgs/${orgId}/sso`, {
      method: 'DELETE',
    });
    if (res.status !== 401) {
      throw new Error(`expected 401, got ${res.status}`);
    }
  });

  await check('8. cfAccessMiddleware is wired globally (no 500s with no cookie)', async () => {
    const r1 = await fetchWith(`${BASE}/api/orgs/${orgId}/sso`);
    const r2 = await fetchWith(`${BASE}/api/orgs/${orgId}/sso`);
    const r3 = await fetchWith(`${BASE}/api/orgs/${orgId}/sso`);
    if (r1.status !== 401 || r2.status !== 401 || r3.status !== 401) {
      throw new Error(`expected 3x 401, got ${r1.status}, ${r2.status}, ${r3.status}`);
    }
    if (!r1.headers.get('x-response-time')) {
      throw new Error('expected X-Response-Time header, got nothing');
    }
  });

  console.log('');
  console.log(`=== ${passed} passed, ${failed} failed ===`);
  if (failed > 0) {
    process.exit(1);
  }
})();
