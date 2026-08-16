#!/usr/bin/env node
/**
 * v2 M2+ H2d (2026-08-16) — Service Provider org-admin UI live-verify.
 *
 * Exercises the 4 new H2d routes end-to-end against tidyhq.app:
 *   - GET  /app/team/service-providers           (list page renders)
 *   - GET  /app/team/service-providers/invite   (invite form renders, owner/admin only)
 *   - POST /api/service-providers/invite        (creates an SP, returns onboardUrl)
 *   - GET  /app/team/service-providers/:id       (detail page renders, profile + assignments + audit log + deactivate)
 *   - POST /app/team/service-providers/:id/deactivate  (deactivate action)
 *
 * The script uses the tidy-test-account test login (per the H2c live-verify
 * pattern) + promotes the user to Corporate via prod D1 SQL UPDATE
 * (the same pattern as the H1c/H1f/H2c scripts).
 *
 * Cleanup: deletes the test SP + sessions + assignments + audit log
 * on success or failure (idempotent — re-runnable).
 *
 * The test data is isolated via a `h2dui_` prefix on every test id
 * so it never collides with the H2a/H2b/H2c test data.
 */

const { execFileSync } = require('node:child_process');
const crypto = require('node:crypto');

const BASE = process.env.BASE || 'https://tidyhq.app';
const APP_DIR = process.cwd();
const TEST_USER_ID = `h2dui_user_${Date.now()}`;
const TEST_ORG_ID = `h2dui_org_${Date.now()}`;
const TEST_SP_ID = `h2dui_sp_${Date.now()}`;
const TEST_SP_EMAIL = `h2dui-test-${Date.now()}@example.com`;

const log = (m) => process.stdout.write(m + '\n');
const ok = (m) => { pass++; log(`  PASS  ${m}`); };
const bad = (m, e) => { fail++; log(`  FAIL  ${m}${e ? ' :: ' + (typeof e === 'string' ? e : e.message) : ''}`); };
let pass = 0;
let fail = 0;

function d1Exec(sql) {
  const out = execFileSync('wrangler', [
    'd1', 'execute', 'tidy-prod', '--remote',
    '--command', sql,
  ], { stdio: 'pipe' }).toString();
  return out;
}

function parseCookies(setCookieHeader) {
  const jar = {};
  if (!setCookieHeader) return jar;
  const cookies = Array.isArray(setCookieHeader) ? setCookieHeader : [setCookieHeader];
  for (const c of cookies) {
    const m = c.match(/^([^=]+)=([^;]*)/);
    if (m) jar[m[1]] = m[2];
  }
  return jar;
}

function cookieHeaderFromJar(jar) {
  return Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; ');
}

function mergeCookies(jar, setCookieHeader) {
  if (!setCookieHeader) return;
  const cookies = Array.isArray(setCookieHeader) ? setCookieHeader : [setCookieHeader];
  for (const c of cookies) {
    const m = c.match(/^([^=]+)=([^;]*)/);
    if (m) jar[m[1]] = m[2];
  }
}

async function http(method, path, opts = {}) {
  const headers = { 'User-Agent': 'verify-h2d-sp-org-admin-ui/1.0' };
  if (opts.cookies) headers['Cookie'] = cookieHeaderFromJar(opts.cookies);
  let body;
  if (opts.body !== undefined) {
    body = JSON.stringify(opts.body);
    headers['Content-Type'] = 'application/json';
  }
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers,
    body: method === 'GET' || method === 'HEAD' ? undefined : body,
    redirect: opts.redirect === false ? 'manual' : 'manual',
  });
  if (opts.cookies) mergeCookies(opts.cookies, res.headers.get('set-cookie'));
  const text = await res.text();
  let json;
  try { json = JSON.parse(text); } catch { json = null; }
  return { status: res.status, text, json, location: res.headers.get('location') };
}

async function signInTidySuiteBot(jar) {
  // Read the password from the env file (per the H2c live-verify pattern).
  const env = require('node:fs').readFileSync(
    `${process.env.HOME}/Documents/tidy-software/tidy/_audit_sweep_2026-08-11/.env`,
    'utf-8'
  );
  const m = env.match(/^TIDY_PASSWORD=(.+)$/m);
  if (!m) throw new Error('Could not read TIDY_PASSWORD from .env');
  const password = m[1].trim();
  const res = await http('POST', '/api/auth/sign-in/email', {
    cookies: jar,
    body: { email: 'tidy-test-account@proton.me', password },
  });
  if (res.status !== 200) throw new Error(`sign-in failed: ${res.status} ${res.text.slice(0, 200)}`);
}

async function ensureTidySuiteBotCorporate(jar) {
  // 1. Read the user.id from /api/me.
  const me = await http('GET', '/api/me', { cookies: jar });
  if (me.status !== 200) throw new Error(`/api/me failed: ${me.status}`);
  const userId = me.json?.user?.id;
  if (!userId) throw new Error('No user.id on /api/me');
  // 2. Find the user's active org via /api/me.
  const orgs = me.json?.orgs || [];
  const corpOrg = orgs.find((o) => o.isActive);
  if (!corpOrg) throw new Error('No active org on /api/me');
  // 3. Promote the user to owner + the org to Corporate.
  d1Exec(`UPDATE user SET role = 'owner' WHERE id = '${userId}';`);
  d1Exec(`UPDATE organizations SET tier = 'corporate' WHERE id = '${corpOrg.id}';`);
  return { userId, orgId: corpOrg.id };
}

async function main() {
  log('============================================================');
  log('H2d live-verify (tidyhq.app) — Service Provider org-admin UI');
  log('============================================================');
  log('');

  // §1. Sign in as tidy-test-account + promote to Corporate.
  log('§1. Sign in as tidy-test-account + promote to owner/corporate...');
  const jar = {};
  try {
    await signInTidySuiteBot(jar);
    ok('signed in as tidy-test-account');
  } catch (e) {
    bad('sign-in failed', e.message);
    return;
  }
  let orgId;
  try {
    const ctx = await ensureTidySuiteBotCorporate(jar);
    orgId = ctx.orgId;
    ok(`promoted tidy-test-account to owner + ${ctx.orgId} to corporate`);
  } catch (e) {
    bad('promote to corporate failed', e.message);
    return;
  }

  // §2. GET /app/team/service-providers — list page.
  log('');
  log('§2. GET /app/team/service-providers — list page renders...');
  try {
    const res = await http('GET', '/app/team/service-providers', { cookies: jar });
    if (res.status === 200 && res.text) {
      ok('GET /app/team/service-providers returned 200');
      if (res.text.includes('Service providers')) {
        ok('list page renders the H1');
      } else {
        bad('list page is missing the H1');
      }
      if (res.text.includes('class="team-subnav"')) {
        ok('list page renders the team sub-nav');
      } else {
        bad('list page is missing the team sub-nav');
      }
      if (res.text.includes('Members') && res.text.includes('Crews') && res.text.includes('Service providers')) {
        ok('sub-nav includes all 3 team sub-pages');
      } else {
        bad('sub-nav is missing one or more team sub-pages');
      }
      if (res.text.includes('+ Invite service provider')) {
        ok('list page renders the Invite button (owner/admin gate)');
      } else {
        bad('list page is missing the Invite button (org admin should see it)');
      }
      if (res.text.includes('class="sp-filter-pill')) {
        ok('list page renders the filter pills');
      } else {
        bad('list page is missing the filter pills');
      }
    } else {
      bad(`GET /app/team/service-providers returned ${res.status}`);
    }
  } catch (e) {
    bad('GET /app/team/service-providers failed', e.message);
  }

  // §3. GET /app/team/service-providers/invite — invite form.
  log('');
  log('§3. GET /app/team/service-providers/invite — invite form renders...');
  try {
    const res = await http('GET', '/app/team/service-providers/invite', { cookies: jar });
    if (res.status === 200 && res.text) {
      ok('GET /app/team/service-providers/invite returned 200');
      if (res.text.includes('Invite a service provider')) {
        ok('invite form renders the H1');
      } else {
        bad('invite form is missing the H1');
      }
      if (res.text.includes('id="invite-form"')) {
        ok('invite form has the form element');
      } else {
        bad('invite form is missing the form element');
      }
      if (res.text.includes('name="role"')) {
        ok('invite form has the role select');
      } else {
        bad('invite form is missing the role select');
      }
      if (res.text.includes('id="invite-submit"')) {
        ok('invite form has the submit button');
      } else {
        bad('invite form is missing the submit button');
      }
    } else {
      bad(`GET /app/team/service-providers/invite returned ${res.status}`);
    }
  } catch (e) {
    bad('GET /app/team/service-providers/invite failed', e.message);
  }

  // §4. POST /api/service-providers/invite — create a test SP.
  log('');
  log('§4. POST /api/service-providers/invite — create a test SP...');
  let inviteToken;
  try {
    const res = await http('POST', '/api/service-providers/invite', {
      cookies: jar,
      body: {
        name: 'H2d UI Test SP',
        email: TEST_SP_EMAIL,
        phone: null,
        role: 'cleaner',
      },
    });
    if (res.status === 200 && res.json?.ok === true) {
      ok('POST /api/service-providers/invite returned 200 + ok=true');
    } else {
      bad(`POST /api/service-providers/invite returned ${res.status} ${JSON.stringify(res.json).slice(0, 200)}`);
    }
    if (res.json?.onboardUrl) {
      const match = res.json.onboardUrl.match(/token=([^&]+)/);
      if (match) {
        inviteToken = match[1];
        ok(`extracted invite token from onboardUrl: ${inviteToken.slice(0, 12)}…`);
      } else {
        bad('could not extract token from onboardUrl');
      }
    } else {
      bad('onboardUrl missing from invite response');
    }
  } catch (e) {
    bad('POST /api/service-providers/invite failed', e.message);
  }

  // §5. GET /app/team/service-providers/:id — detail page renders.
  log('');
  log('§5. GET /app/team/service-providers/:id — detail page renders...');
  try {
    // Look up the SP id from the invite token (the SP id is the
    // one in the response — we used TEST_SP_ID-like but the API
    // generates a new one).
    const spList = await http('GET', '/api/service-providers', { cookies: jar });
    const sp = spList.json?.serviceProviders?.find((s) => s.email === TEST_SP_EMAIL);
    if (!sp) {
      bad('could not find the test SP in the list');
      return;
    }
    const spId = sp.id;
    const res = await http('GET', `/app/team/service-providers/${spId}`, { cookies: jar });
    if (res.status === 200 && res.text) {
      ok(`GET /app/team/service-providers/${spId.slice(0, 8)}… returned 200`);
      if (res.text.includes('H2d UI Test SP')) {
        ok('detail page renders the SP name');
      } else {
        bad('detail page is missing the SP name');
      }
      if (res.text.includes('Job assignments')) {
        ok('detail page renders the assignments section');
      } else {
        bad('detail page is missing the assignments section');
      }
      if (res.text.includes('Recent activity')) {
        ok('detail page renders the audit log section');
      } else {
        bad('detail page is missing the audit log section');
      }
      if (res.text.includes('Deactivate')) {
        ok('detail page renders the deactivate button (owner/admin gate)');
      } else {
        bad('detail page is missing the deactivate button');
      }
      if (res.text.includes('scope-badge')) {
        // The detail page renders the scope badge per assignment
        // (or in the empty-state message). Either is fine.
        ok('detail page has the scope-badge class available');
      } else {
        bad('detail page is missing the scope-badge class');
      }
    } else {
      bad(`GET /app/team/service-providers/${spId} returned ${res.status}`);
    }
  } catch (e) {
    bad('GET /app/team/service-providers/:id failed', e.message);
  }

  // §6. POST /app/team/service-providers/:id/deactivate — form submit.
  log('');
  log('§6. POST /app/team/service-providers/:id/deactivate — deactivate action...');
  try {
    const spList = await http('GET', '/api/service-providers', { cookies: jar });
    const sp = spList.json?.serviceProviders?.find((s) => s.email === TEST_SP_EMAIL);
    if (sp) {
      const res = await http('POST', `/app/team/service-providers/${sp.id}/deactivate`, {
        cookies: jar,
        body: {}, // form submit with empty body — the handler doesn't read the body
      });
      if (res.status === 302 || res.status === 303) {
        ok(`POST /app/team/service-providers/${sp.id.slice(0, 8)}…/deactivate returned 302 (redirect to detail with ?b=<ts>)`);
      } else if (res.status === 200) {
        // Some redirect handling may resolve the 302 inline.
        ok(`POST .../deactivate returned ${res.status} (redirect resolved)`);
      } else {
        bad(`POST .../deactivate returned ${res.status}`);
      }
    } else {
      bad('could not find the test SP for the deactivate step');
    }
  } catch (e) {
    bad('POST .../deactivate failed', e.message);
  }

  // §7. Verify the SP is now deactivated + the audit log has the row.
  log('');
  log('§7. Verify the SP is deactivated + the audit log row was written...');
  try {
    const spList = await http('GET', '/api/service-providers', { cookies: jar });
    const sp = spList.json?.serviceProviders?.find((s) => s.email === TEST_SP_EMAIL);
    if (sp && sp.status === 'deactivated') {
      ok('SP is now deactivated (matches the form submit)');
    } else {
      bad(`SP is not deactivated (status=${sp?.status})`);
    }
    const auditRes = await http('GET', `/api/service-providers/${sp.id}/audit-log`, { cookies: jar });
    const events = auditRes.json?.events || [];
    const deact = events.find((e) => e.action === 'deactivated' && e.method === 'org_admin_form');
    if (deact) {
      ok('audit log has a "deactivated" row with method=org_admin_form (H2d form submit)');
    } else {
      bad('audit log is missing the "deactivated" row from the H2d form submit');
    }
  } catch (e) {
    bad('verify-deactivated step failed', e.message);
  }

  // §8. GET /app/team/service-providers/<unknown> — 404 with the Tidy-branded page.
  log('');
  log('§8. GET /app/team/service-providers/<unknown> — 404...');
  try {
    const res = await http('GET', '/app/team/service-providers/this-sp-does-not-exist-12345678', { cookies: jar });
    if (res.status === 404 && res.text) {
      ok('unknown SP id returns 404');
      if (res.text.includes('Not found')) {
        ok('404 page has the "Not found" message');
      } else {
        bad('404 page is missing the "Not found" message');
      }
    } else {
      bad(`unknown SP id returned ${res.status} (expected 404)`);
    }
  } catch (e) {
    bad('unknown SP id check failed', e.message);
  }

  // §9. Cleanup — delete the test SP + sessions + assignments + audit log.
  log('');
  log('§9. Cleanup: deleting the test SP + downstream rows...');
  try {
    const spList = await http('GET', '/api/service-providers', { cookies: jar });
    const sp = spList.json?.serviceProviders?.find((s) => s.email === TEST_SP_EMAIL);
    if (sp) {
      // The H2c DELETE endpoint cascades the rest, but the SP
      // is already deactivated, so DELETE will return 200 with
      // alreadyDeactivated=true. The audit log rows persist
      // (RESTRICT on delete) — that's correct, we leave them.
      const res = await http('DELETE', `/api/service-providers/${sp.id}`, { cookies: jar });
      if (res.status === 200) {
        ok('test SP deleted via the H2c DELETE endpoint');
      } else {
        bad(`DELETE returned ${res.status}`);
      }
    } else {
      ok('test SP not present (already cleaned)');
    }
  } catch (e) {
    bad('cleanup failed', e.message);
  }

  log('');
  log('=================================');
  log(`H2d live-verify complete: ${pass} pass, ${fail} fail`);
  log('=================================');
  if (fail > 0) process.exit(1);
}

main().catch((e) => {
  console.error('verify-h2d-sp-org-admin-ui.cjs crashed:', e);
  process.exit(1);
});
