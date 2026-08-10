/**
 * Per-org isolation proof (DESIGN.md §15, locked 2026-08-10).
 *
 * Proves the tenancy boundary: every authenticated /api/bids route filters
 * by the active org's `orgId`, so a user in org-A cannot read, mutate, or
 * delete a bid in org-B.
 *
 * Runs against the live Worker + D1 by default. Use `--target=local` to
 * point at the local D1 + local Worker for fast iteration.
 *
 * Usage:
 *   pnpm tsx scripts/verify-org-isolation.ts             # prod (default)
 *   pnpm tsx scripts/verify-org-isolation.ts --local     # local D1 + Worker
 *
 * Output is redacted. Only synthetic IDs are printed; bid titles, customer
 * names, and dollar amounts are replaced with `***` even in debug mode.
 * The script refuses to run if any scratch name collides with existing
 * real data (defensive check before insert).
 */

import { execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

// Resolve <repo>/app/ from the script's own location (scripts/verify-org-isolation.ts).
// Works regardless of which directory the user invokes `pnpm tsx` from.
const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const APP_DIR = resolve(__dirname, '..');

const TARGET = process.argv.includes('--local') ? 'local' : 'prod';

const PROD_URL = 'https://tidyhq.app';
const LOCAL_URL = 'http://localhost:8787';
const BASE_URL = TARGET === 'local' ? LOCAL_URL : PROD_URL;

const D1_NAME = 'tidy-prod'; // matches wrangler.toml [[d1_databases]] database_name

// Scratch data is fully synthetic. Unique-per-run (timestamp) so re-runs
// don't collide with prior runs OR with real orgs/users.
const STAMP = Date.now();
const EMAIL_A = `user-a-isolation-${STAMP}@scratch.tidyhq.app`;
const EMAIL_B = `user-b-isolation-${STAMP}@scratch.tidyhq.app`;
const PASSWORD = `iso-test-${STAMP}-${Math.random().toString(36).slice(2, 10)}`;
const ORG_NAME_A = `org-isolation-a-${STAMP}`;
const ORG_NAME_B = `org-isolation-b-${STAMP}`;
const BID_TITLE_A = `Isolation Test Bid A ${STAMP}`;
const BID_TITLE_B = `Isolation Test Bid B ${STAMP}`;

// ============================================================================
// Output (redacted)
// ============================================================================
let pass = 0;
let fail = 0;
const FAILED: string[] = [];

function ok(label: string): void {
  pass++;
  console.log(`[ok]   ${label}`);
}
function bad(label: string): void {
  fail++;
  FAILED.push(label);
  console.log(`[FAIL] ${label}`);
}
function info(label: string): void {
  console.log(`[info] ${label}`);
}
function redact(s: string | null | undefined): string {
  if (s === null || s === undefined) return '***';
  return '***';
}
function die(msg: string): never {
  console.error(`[fatal] ${msg}`);
  process.exit(2);
}

// ============================================================================
// Wrangler D1 direct access (for teardown — there's no API to delete users)
// ============================================================================
interface D1Result { results: any[]; success: boolean }

function d1(sql: string): D1Result {
  const args = TARGET === 'local'
    ? `wrangler d1 execute ${D1_NAME} --local --command "${sql.replace(/"/g, '\\"')}"`
    : `wrangler d1 execute ${D1_NAME} --remote --command "${sql.replace(/"/g, '\\"')}"`;
  // --json makes wrangler emit machine-readable JSON (the default is a
  // pretty-printed table + status banners, which are noisy and hard to
  // parse reliably). The first line of stdout is the JSON array.
  try {
    const out = execSync(`pnpm exec ${args} --json`, {
      cwd: APP_DIR,
      encoding: 'utf-8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    // Strip any leading non-JSON noise (in case a future wrangler version
    // adds banners to the --json output). The JSON array starts at '['.
    const idx = out.indexOf('[');
    if (idx === -1) throw new Error(`no JSON array in wrangler output: ${out.slice(0, 200)}`);
    const parsed = JSON.parse(out.slice(idx));
    if (!Array.isArray(parsed) || parsed.length === 0) {
      throw new Error(`unexpected wrangler output shape: ${out.slice(0, 200)}`);
    }
    return parsed[0] as D1Result;
  } catch (e) {
    const err = e as { stdout?: string; stderr?: string; message?: string };
    throw new Error(`d1 failed: ${err.stderr ?? err.message ?? 'unknown'}`);
  }
}

// ============================================================================
// API helpers (hit the live Worker, just like a real user would)
// ============================================================================
interface ApiOpts {
  method?: string;
  body?: unknown;
  cookies?: string;
  followRedirect?: boolean;
}

async function api(path: string, opts: ApiOpts = {}): Promise<{ status: number; body: any; setCookie: string | null }> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    // better-auth requires a non-null Origin on auth endpoints. Sending
    // the prod (or local) URL keeps trustedOrigins happy.
    Origin: BASE_URL,
  };
  if (opts.cookies) headers.Cookie = opts.cookies;
  const res = await fetch(`${BASE_URL}${path}`, {
    method: opts.method ?? 'GET',
    headers,
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
    redirect: opts.followRedirect ? 'follow' : 'manual',
  });
  // Join multi-set-cookie headers. fetch gives us a single set-cookie string
  // when there's only one; otherwise the response.headers.getSetCookie() helper
  // returns an array (Node 20+).
  let setCookie: string | null = null;
  const multi = (res.headers as unknown as { getSetCookie?: () => string[] }).getSetCookie;
  if (typeof multi === 'function') {
    const arr = multi.call(res.headers);
    setCookie = arr.length > 0 ? arr.join('; ') : null;
  } else {
    setCookie = res.headers.get('set-cookie');
  }
  const text = await res.text();
  let body: any = null;
  try { body = text ? JSON.parse(text) : null; } catch { body = text; }
  return { status: res.status, body, setCookie };
}

function combineCookies(prev: string | null, add: string | null): string | null {
  if (!prev) return add;
  if (!add) return prev;
  return `${prev}; ${add}`;
}

async function signUp(email: string): Promise<{ cookies: string; userId: string; orgId: string; profileId: string }> {
  const r = await api('/api/auth/sign-up/email', {
    method: 'POST',
    body: { email, password: PASSWORD, name: 'Isolation Test' },
  });
  if (r.status !== 200 && r.status !== 201) {
    die(`signup(${email}) failed: ${r.status} ${JSON.stringify(r.body)}`);
  }
  if (!r.setCookie) die(`signup(${email}) returned no session cookie`);
  const userId = r.body?.user?.id ?? r.body?.id ?? null;
  if (!userId) die(`signup(${email}) returned no user id: ${JSON.stringify(r.body)}`);

  // better-auth's databaseHooks.user.create.after auto-creates an org + a
  // default price profile for every new user (see app/src/lib/auth.ts).
  // We rely on that: pull the auto-created org + profile from the API.
  // (The createOrg / createProfile paths in the original version of this
  // script are unnecessary and produced a duplicate org that broke
  // teardown. The auto-created org is the right test fixture.)
  const orgsR = await api('/api/orgs', { cookies: r.setCookie });
  if (orgsR.status !== 200) die(`listOrgs failed: ${orgsR.status} ${JSON.stringify(orgsR.body)}`);
  const org = (orgsR.body?.orgs ?? [])[0];
  if (!org?.id) die(`no auto-created org for ${email}: ${JSON.stringify(orgsR.body)}`);

  const profilesR = await api('/api/profiles', { cookies: r.setCookie });
  if (profilesR.status !== 200) die(`listProfiles failed: ${profilesR.status} ${JSON.stringify(profilesR.body)}`);
  const profile = (profilesR.body?.profiles ?? []).find((p: any) => p.isDefault) ?? (profilesR.body?.profiles ?? [])[0];
  if (!profile?.id) die(`no auto-created profile for ${email}: ${JSON.stringify(profilesR.body)}`);

  return { cookies: r.setCookie, userId, orgId: org.id, profileId: profile.id };
}

async function createBid(title: string, cookies: string, profileId: string): Promise<{ bid: { id: string; orgId: string }; cookies: string }> {
  const r = await api('/api/bids', {
    method: 'POST',
    body: {
      title,
      visitsPerMonth: 1,
      priceProfileId: profileId,
      areas: [{ name: 'Test area', sqft: 100, task: 'office' }],
    },
    cookies,
  });
  if (r.status !== 200 && r.status !== 201) {
    die(`createBid(${title}) failed: ${r.status} ${JSON.stringify(r.body)}`);
  }
  const bid = r.body?.bid;
  if (!bid?.id) die(`createBid returned no id: ${JSON.stringify(r.body)}`);
  return { bid, cookies: combineCookies(cookies, r.setCookie) ?? '' };
}

async function listBids(cookies: string): Promise<{ status: number; ids: string[] }> {
  const r = await api('/api/bids', { cookies });
  const ids = Array.isArray(r.body?.bids) ? r.body.bids.map((b: { id: string }) => b.id) : [];
  return { status: r.status, ids };
}

async function getBid(id: string, cookies: string): Promise<number> {
  const r = await api(`/api/bids/${id}`, { cookies });
  return r.status;
}

async function deleteBid(id: string, cookies: string): Promise<number> {
  const r = await api(`/api/bids/${id}`, { method: 'DELETE', cookies });
  return r.status;
}

async function patchBidStatus(id: string, status: string, cookies: string): Promise<number> {
  const r = await api(`/api/bids/${id}/status`, { method: 'PATCH', body: { status }, cookies });
  return r.status;
}

async function switchOrg(orgId: string, cookies: string): Promise<number> {
  const r = await api('/api/orgs/switch', { method: 'POST', body: { orgId }, cookies });
  return r.status;
}

// ============================================================================
// Defensive pre-flight: refuse to run if scratch names collide with real data
// ============================================================================
function preflight(): void {
  // Count existing rows matching our scratch patterns. Refuse if non-zero
  // (would mean a real user/org/email has the same name — extremely unlikely,
  // but if it happens, abort rather than overwrite).
  const checks: Array<[string, string]> = [
    ['user email A', `SELECT COUNT(*) AS n FROM user WHERE email = '${EMAIL_A}';`],
    ['user email B', `SELECT COUNT(*) AS n FROM user WHERE email = '${EMAIL_B}';`],
  ];
  for (const [label, sql] of checks) {
    let r: D1Result;
    try {
      r = d1(sql);
    } catch (e) {
      die(`preflight d1 query failed: ${(e as Error).message}`);
    }
    const row = r.results[0] ?? {};
    const n = Number(row.n ?? 0);
    if (n > 0) die(`preflight: ${label} already exists (n=${n}). Refusing to run.`);
  }
  ok(`preflight: scratch emails are unique (${EMAIL_A}, ${EMAIL_B})`);
}

// ============================================================================
// Teardown (direct D1, no API for user/org delete)
// ============================================================================
function teardown(state: { userIdA?: string; userIdB?: string; orgIdA?: string; orgIdB?: string; bidIdA?: string; bidIdB?: string }): void {
  const errors: string[] = [];

  // The auto-created org is the parent of everything else (members, profiles,
  // bids, usage_events, trial_events cascade from org_id). Deleting the orgs
  // first cleans up the bulk. Then the users (session, account cascade from
  // user_id; members, usage_events, etc. already gone via org cascade).
  //
  // Order matters: orgs before users. user_id → org_id has ON DELETE
  // RESTRICT (organizations.created_by), so a user cannot be deleted
  // before their org. After we delete the orgs, the user delete is free.
  if (state.orgIdA) {
    try { d1(`DELETE FROM organizations WHERE id = '${state.orgIdA}';`); } catch (e) { errors.push(`org A: ${(e as Error).message}`); }
  }
  if (state.orgIdB) {
    try { d1(`DELETE FROM organizations WHERE id = '${state.orgIdB}';`); } catch (e) { errors.push(`org B: ${(e as Error).message}`); }
  }
  if (state.userIdA) {
    try { d1(`DELETE FROM user WHERE id = '${state.userIdA}';`); } catch (e) { errors.push(`user A: ${(e as Error).message}`); }
  }
  if (state.userIdB) {
    try { d1(`DELETE FROM user WHERE id = '${state.userIdB}';`); } catch (e) { errors.push(`user B: ${(e as Error).message}`); }
  }

  if (errors.length === 0) {
    ok('teardown: all scratch rows removed');
  } else {
    bad(`teardown: ${errors.length} error(s)`);
    for (const e of errors) console.log(`  ! ${e}`);
    console.log(`  ! manual cleanup needed for:`);
    console.log(`    userA=${redact(state.userIdA)} orgA=${redact(state.orgIdA)} bidA=${redact(state.bidIdA)}`);
    console.log(`    userB=${redact(state.userIdB)} orgB=${redact(state.orgIdB)} bidB=${redact(state.bidIdB)}`);
  }
}

// ============================================================================
// Main
// ============================================================================
async function main(): Promise<void> {
  console.log(`[setup] target=${TARGET} url=${BASE_URL} stamp=${STAMP}`);
  preflight();

  const state: { userIdA?: string; userIdB?: string; orgIdA?: string; orgIdB?: string; bidIdA?: string; bidIdB?: string } = {};
  let cookiesA = '';
  let cookiesB = '';

  try {
    // 1. Sign up both users. better-auth autoSignIn returns a session cookie.
    //    The databaseHooks.user.create.after hook auto-creates an org + a
    //    default price profile for each new user.
    const a = await signUp(EMAIL_A);
    cookiesA = a.cookies;
    state.userIdA = a.userId;
    state.orgIdA = a.orgId;
    ok(`signup: user-a created (id=${redact(a.userId)})`);

    const b = await signUp(EMAIL_B);
    cookiesB = b.cookies;
    state.userIdB = b.userId;
    state.orgIdB = b.orgId;
    ok(`signup: user-b created (id=${redact(b.userId)})`);

    ok(`org: user-a has auto-created org (id=${redact(a.orgId)})`);
    ok(`org: user-b has auto-created org (id=${redact(b.orgId)})`);
    ok(`profile: both orgs have an auto-default price profile`);

    // 2. Create one bid per org (using the auto-default profile).
    const bidA = await createBid(BID_TITLE_A, cookiesA, a.profileId);
    cookiesA = bidA.cookies;
    state.bidIdA = bidA.bid.id;
    ok(`bid: org-a has 1 bid (id=${redact(bidA.bid.id)})`);

    const bidB = await createBid(BID_TITLE_B, cookiesB, b.profileId);
    cookiesB = bidB.cookies;
    state.bidIdB = bidB.bid.id;
    ok(`bid: org-b has 1 bid (id=${redact(bidB.bid.id)})`);

    // 3. Sanity: verify the bids are in different orgs.
    if (bidA.bid.orgId !== a.orgId) bad(`sanity: bidA.orgId !== orgA.id (tenant corruption!)`);
    else ok(`sanity: bidA belongs to orgA`);
    if (bidB.bid.orgId !== b.orgId) bad(`sanity: bidB.orgId !== orgB.id (tenant corruption!)`);
    else ok(`sanity: bidB belongs to orgB`);

    // 6. Assertions as user-a.
    {
      const list = await listBids(cookiesA);
      if (list.status === 200 && list.ids.length === 1 && list.ids[0] === state.bidIdA) {
        ok(`user-a: GET /api/bids returns 1 bid (id-a)`);
      } else {
        bad(`user-a: GET /api/bids returned ${list.ids.length} bids (expected 1, id-a)`);
      }
      if (!list.ids.includes(state.bidIdB!)) ok(`user-a: list does NOT contain id-b`);
      else bad(`user-a: list LEAKED id-b`);
    }
    {
      const s = await getBid(state.bidIdB!, cookiesA);
      if (s === 404) ok(`user-a: GET /api/bids/:id-b → 404`);
      else bad(`user-a: GET /api/bids/:id-b → ${s} (expected 404)`);
    }
    {
      const s = await getBid(state.bidIdA!, cookiesA);
      if (s === 200) ok(`user-a: GET /api/bids/:id-a → 200`);
      else bad(`user-a: GET /api/bids/:id-a → ${s} (expected 200)`);
    }
    {
      const s = await deleteBid(state.bidIdB!, cookiesA);
      if (s === 404) ok(`user-a: DELETE /api/bids/:id-b → 404`);
      else bad(`user-a: DELETE /api/bids/:id-b → ${s} (expected 404)`);
    }
    {
      const s = await patchBidStatus(state.bidIdB!, 'sent', cookiesA);
      if (s === 404) ok(`user-a: PATCH /api/bids/:id-b/status → 404`);
      else bad(`user-a: PATCH /api/bids/:id-b/status → ${s} (expected 404)`);
    }
    {
      const s = await switchOrg(state.orgIdB!, cookiesA);
      // Switching to an org you're not a member of returns 403 or 404; either
      // is acceptable — both prove the membership check is enforced.
      if (s >= 400) ok(`user-a: POST /api/orgs/switch → org-b → ${s} (membership check enforced)`);
      else bad(`user-a: POST /api/orgs/switch → org-b → ${s} (expected 4xx; user should NOT be able to switch)`);
    }

    // 7. Assertions as user-b.
    {
      const list = await listBids(cookiesB);
      if (list.status === 200 && list.ids.length === 1 && list.ids[0] === state.bidIdB) {
        ok(`user-b: GET /api/bids returns 1 bid (id-b)`);
      } else {
        bad(`user-b: GET /api/bids returned ${list.ids.length} bids (expected 1, id-b)`);
      }
      if (!list.ids.includes(state.bidIdA!)) ok(`user-b: list does NOT contain id-a`);
      else bad(`user-b: list LEAKED id-a`);
    }
    {
      const s = await getBid(state.bidIdA!, cookiesB);
      if (s === 404) ok(`user-b: GET /api/bids/:id-a → 404`);
      else bad(`user-b: GET /api/bids/:id-a → ${s} (expected 404)`);
    }
    {
      const s = await getBid(state.bidIdB!, cookiesB);
      if (s === 200) ok(`user-b: GET /api/bids/:id-b → 200`);
      else bad(`user-b: GET /api/bids/:id-b → ${s} (expected 200)`);
    }
    {
      const s = await deleteBid(state.bidIdA!, cookiesB);
      if (s === 404) ok(`user-b: DELETE /api/bids/:id-a → 404`);
      else bad(`user-b: DELETE /api/bids/:id-a → ${s} (expected 404)`);
    }
    {
      const s = await patchBidStatus(state.bidIdA!, 'sent', cookiesB);
      if (s === 404) ok(`user-b: PATCH /api/bids/:id-a/status → 404`);
      else bad(`user-b: PATCH /api/bids/:id-a/status → ${s} (expected 404)`);
    }
  } catch (err) {
    console.error(`[error] ${(err as Error).message}`);
    fail++;
  } finally {
    teardown(state);
  }

  console.log(`[done] ${pass}/${pass + fail} assertions passed${fail > 0 ? ` (FAIL: ${FAILED.length})` : ''}`);
  if (fail > 0) {
    console.log('failures:');
    for (const f of FAILED) console.log(`  - ${f}`);
    process.exit(1);
  }
}

main().catch((err) => {
  console.error(`[fatal] ${(err as Error).message}`);
  process.exit(2);
});
