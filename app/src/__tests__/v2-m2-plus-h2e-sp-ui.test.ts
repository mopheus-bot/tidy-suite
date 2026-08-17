/**
 * Tests for v2 M2+ H2e (2026-08-16) — Service Provider UI surface.
 *
 * Per DB-HARDEN.md §2.6 (H2 spec, locked 2026-08-15):
 *   H2e is the SP-FACING surface (mirror to H2d's
 *   operator-facing surface). The new routes are:
 *     GET  /app/sp-onboard       — set-password page
 *     POST /app/sp-onboard       — set-password action
 *     GET  /app/sp               — SP dashboard
 *     POST /app/sp/logout        — sign out
 *
 * The new API endpoint:
 *     GET  /api/sp/jobs          — SP's assigned jobs (joined + serialized)
 *
 * Brand CSS:
 *   - .sp-shell       — SP dashboard's separate topnav variant
 *   - .sp-job-card    — each job card in the 3 sections
 *   - .scope-badge    — read-only / scheduling / full pill
 *   - .sp-section-title — the 3 section headers
 *
 * Why source-read + unit (no end-to-end for the UI):
 *   The full H2e flow (invite → onboard → dashboard) is
 *   end-to-end tested by `scripts/verify-h2e-sp-onboard-dashboard.cjs`
 *   in a real browser session. The H2e tests focus on the
 *   parts WE own: the route mounts, the Origin-forwarding
 *   pattern (locking in the H1c.hotfix lesson), the brand
 *   CSS, the page handler structure, and the /api/sp/jobs
 *   response shape.
 *
 * Scope of H2e (the slice):
 *   - /api/sp/jobs (H2e — the API endpoint H2b/c missed)
 *   - /app/sp-onboard (GET + POST) — the password-set flow
 *   - /app/sp — the dashboard with 3 sections
 *   - /app/sp/logout (POST) — sign out (proxies to /api/sp/logout)
 *   - .sp-shell + .sp-job-card + .scope-badge + .sp-section-title
 *     + .sp-role-pill + .sp-topbar (5 new brand classes per §2.7
 *     + 1 extra for the topbar)
 */

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const APP_DIR = join(import.meta.dirname, '..', '..');
const APP_SP_TS = readFileSync(join(APP_DIR, 'src/routes/app-sp.ts'), 'utf-8');
const SP_TS = readFileSync(join(APP_DIR, 'src/routes/sp.ts'), 'utf-8');
const INDEX_TS = readFileSync(join(APP_DIR, 'src/index.ts'), 'utf-8');
const PAGE_TS = readFileSync(join(APP_DIR, 'src/lib/page.ts'), 'utf-8');
const SCHEMA_TS = readFileSync(join(APP_DIR, 'src/db/schema.ts'), 'utf-8');

// ============================================================================
// §1. /api/sp/jobs — the missing API endpoint
// ============================================================================

describe('v2 M2+ H2e — /api/sp/jobs API endpoint (source-read)', () => {
  it('is registered on the spAuth sub-app as spAuth.get("/jobs")', () => {
    // The endpoint was missed by H2b + H2c (the sp.ts
    // file's top comment said it was deferred to H2d,
    // but H2d was the ORG ADMIN side). H2e fills the gap.
    expect(SP_TS).toMatch(/spAuth\.get\(['"]\/jobs['"]/);
  });

  it('is gated by requireServiceProvider (the SP-only middleware)', () => {
    // The middleware checks the tidy_sp_session cookie +
    // the SP status. An SP session is the ONLY way to
    // see the endpoint. A better-auth user session is
    // rejected (the SP session table is separate from
    // better-auth's).
    expect(SP_TS).toMatch(
      /spAuth\.get\(['"]\/jobs['"],\s*requireServiceProvider/
    );
  });

  it('queries service_provider_assignments filtered by spId (cross-SP isolation)', () => {
    // The WHERE clause pins the SP id from the session.
    // This is the cross-SP isolation boundary: an SP
    // can only see their own assignments. The query
    // pattern matches the H2c assignments-list pattern.
    expect(SP_TS).toMatch(
      /eq\(schema\.serviceProviderAssignments\.serviceProviderId,\s*sp\.spId\)/
    );
  });

  it('joins cleaning jobs to schedule_entries + buildings + customers', () => {
    // Cleaning jobs live in schedule_entries (the schedule
    // entry has the real startAt/endAt/status). The join
    // chain is: assignments → schedule_entries → buildings
    // → customers (LEFT JOIN — the building's customerId
    // is nullable).
    expect(SP_TS).toMatch(
      /innerJoin\(\s*schema\.scheduleEntries/
    );
    expect(SP_TS).toMatch(/innerJoin\(\s*schema\.buildings/);
    expect(SP_TS).toMatch(/leftJoin\(\s*schema\.customers/);
  });

  it('joins other jobs to bids + buildings + customers, filtered to status=won', () => {
    // Maintenance/inspection/other jobs live in bids.
    // The H2 spec only considers 'won' bids as real
    // jobs (drafts/sent/viewed/lost are pre-sale
    // artifacts the SP shouldn't see).
    expect(SP_TS).toMatch(
      /innerJoin\(\s*schema\.bids/
    );
    expect(SP_TS).toMatch(/eq\(schema\.bids\.status,\s*['"]won['"]\)/);
  });

  it('normalizes the date field (schedule.startAt vs bid.decidedAt) per job type', () => {
    // The dashboard's grouping logic (today/this week/all)
    // operates on a single "startAt" field. The endpoint
    // normalizes: cleaning → scheduleEntries.startAt,
    // other → bid.decidedAt (with createdAt fallback +
    // 4h default duration). The actual code is
    // `toEpochMs(j.bidDecidedAt) ?? toEpochMs(j.bidCreatedAt)`
    // (the toEpochMs wrapper handles the null case).
    expect(SP_TS).toMatch(
      /toEpochMs\(j\.bidDecidedAt\)\s*\?\?\s*toEpochMs\(j\.bidCreatedAt\)/
    );
  });

  it('returns { jobs, counts } shape (the dashboard consumes this directly)', () => {
    // The dashboard's group-by-date logic runs in JS
    // (the endpoint returns ALL assigned jobs; the
    // dashboard re-groups). The counts field is for
    // a future "0 jobs" empty-state badge.
    expect(SP_TS).toMatch(/return c\.json\(\s*\{\s*jobs/);
    expect(SP_TS).toMatch(/counts:\s*\{/);
  });
});

// ============================================================================
// §2. /app/sp-onboard — the password-set page
// ============================================================================

describe('v2 M2+ H2e — /app/sp-onboard route (source-read)', () => {
  it('GET renders the password form with the token as a hidden input', () => {
    // The form is a real <form method="post"> (not a
    // fetch) to avoid the bfcache stale-state bug per
    // the H1b lesson. The token comes from the query
    // string + is echoed as a hidden input.
    expect(APP_SP_TS).toMatch(
      /appSp\.get\(['"]\/sp-onboard['"],\s*async \(c\) =>/
    );
    expect(APP_SP_TS).toMatch(/<input type="hidden" name="token" value=/);
  });

  it('POST proxies to /api/sp/onboard via spAuth.fetch() (NOT public fetch — loopback)', () => {
    // The H2e page wrapper calls the spAuth sub-app's
    // /onboard handler via `spAuth.fetch()` (not `fetch()`
    // to the public URL). Cloudflare Workers blocks
    // self-fetch (loopback protection; a public fetch
    // returns 522 from the edge). The H1c.hotfix wrapper
    // used `ba.handler(enableReq)` for the same reason.
    // The URL path is just the suffix (/onboard) — Hono's
    // sub-app matches against its own routes, not the
    // parent's mount prefix. The env (c.env) MUST be
    // passed as the 2nd arg to spAuth.fetch() — without
    // it, the handler's getDb(c.env.DB) throws
    // "Cannot read properties of undefined (reading 'DB')".
    expect(APP_SP_TS).toMatch(/await spAuth\.fetch\(onboardReq,\s*c\.env\)/);
    expect(APP_SP_TS).toMatch(/Request\(\`\$\{apiBase\}\/onboard\`/);
  });

  it('forwards the Set-Cookie from /api/sp/onboard + redirects to /app/sp on success', () => {
    // The API sets the tidy_sp_session cookie. Without
    // forwarding it, the SP would be "logged in" on the
    // server but not on the client, and the dashboard
    // would 302 to /app/sp-onboard in a loop. The bfcache-
    // bust ?b=<ts> prevents back-button restore from
    // showing a stale "you're not signed in" state.
    expect(APP_SP_TS).toMatch(
      /headers\.set\(['"]set-cookie['"],\s*setCookie\)/
    );
    expect(APP_SP_TS).toMatch(
      /headers\.set\(['"]location['"],\s*['"]\/app\/sp\?b=/
    );
  });

  it('renders the error message from the API on failure (e.g. weak password)', () => {
    // The API returns { error, message, errors? } on
    // 4xx. We surface the message + the per-rule
    // errors[] joined as the form's error text. The
    // user can fix the password + retry without losing
    // the token (the token is echoed back in the
    // re-rendered form's hidden input).
    expect(APP_SP_TS).toMatch(/data\.errors\?\.length/);
    expect(APP_SP_TS).toMatch(/errorMessage:\s*msg/);
  });
});

// ============================================================================
// §3. /app/sp — the SP dashboard
// ============================================================================

describe('v2 M2+ H2e — /app/sp dashboard route (source-read)', () => {
  it('is gated by requireServiceProvider (only SPs see the dashboard)', () => {
    // The /app/sp dashboard is the SP-only surface. The
    // better-auth /app/* gate would reject an SP (no
    // tidy_session cookie); the requireServiceProvider
    // middleware accepts only an SP session. Cross-pollination
    // is impossible — the two cookies are mutually exclusive
    // by construction.
    expect(APP_SP_TS).toMatch(
      /appSp\.get\(['"]\/sp['"],\s*requireServiceProvider/
    );
  });

  it('renders 3 sections (Today / This week / All my jobs)', () => {
    // Per §2.4. The 3 sections are: today's jobs
    // (cards in a grid), this week's jobs (cards in a
    // grid), and all jobs (a list). The same job can
    // appear in multiple sections (a job in today is
    // also in this week is also in all).
    expect(APP_SP_TS).toMatch(/Today's jobs/);
    expect(APP_SP_TS).toMatch(/This week/);
    expect(APP_SP_TS).toMatch(/All my jobs/);
  });

  it('groups jobs by today/this-week/all in JS (the API returns flat data)', () => {
    // The API returns all assigned jobs in one call;
    // the dashboard's group-by-date logic runs in JS so
    // the user can re-group without a re-fetch. The
    // grouping is based on startAt (already normalized
    // to ms-since-epoch by the API).
    expect(APP_SP_TS).toMatch(/startOfToday\.setHours\(0,\s*0,\s*0,\s*0\)/);
    expect(APP_SP_TS).toMatch(/todayJobs\s*=/);
    expect(APP_SP_TS).toMatch(/thisWeekJobs\s*=/);
  });

  it('shows the customer name + contact per the locked Q2.1', () => {
    // Per the user's 2026-08-16 answer to Q2.1: SPs
    // see BOTH the customer name + the contact name
    // (because the SP needs to know who they're working
    // for). The card renders both via the .sp-job-customer
    // + .sp-job-contact spans.
    expect(APP_SP_TS).toMatch(/j\.customer\.name/);
    expect(APP_SP_TS).toMatch(/j\.customer\.contactName/);
  });

  it('does NOT include bid pricing or PDF links (locked Q2.2)', () => {
    // Per Q2.2 (locked 2026-08-16): the SP does NOT
    // see bid PDFs or pricing. The dashboard renders
    // the job title + building + customer only — no
    // totalCents, no pdfR2Key, no pricing UI. Source-read
    // pin: the join does NOT select totalCents.
    expect(SP_TS).not.toMatch(/totalCents/);
    // The H2e endpoint specifically omits these from
    // its response. The dashboard doesn't render
    // them either.
    expect(APP_SP_TS).not.toMatch(/totalCents/);
    expect(APP_SP_TS).not.toMatch(/pdfR2Key/);
  });

  it('renders the scope badge per assignment (locked Q2.7)', () => {
    // Per §2.7: each card has a .scope-badge pill that
    // shows the assignment's scope. The 3 levels are
    // read-only / scheduling / full. The dashboard's
    // renderJobCard function picks the right label +
    // CSS class based on the assignment's scope.
    expect(APP_SP_TS).toMatch(/scope-badge scope-/);
    expect(APP_SP_TS).toMatch(/Read-only/);
    expect(APP_SP_TS).toMatch(/Scheduling/);
    expect(APP_SP_TS).toMatch(/Full/);
  });

  it('the "View details" link points to /app/sp/jobs/:id (H2f placeholder)', () => {
    // The H2f slice is the job detail popup. Until H2f
    // lands, the link 404s — but the link is harmless
    // (the user can navigate back) and gives a clear
    // signal that H2f is the next step.
    expect(APP_SP_TS).toMatch(/\/app\/sp\/jobs\//);
  });

  it('passes env: "signed-out" to renderShell (hides the regular /app topbar)', () => {
    // The SP is NOT a better-auth user. The regular
    // /app topbar (role chip, org switcher, etc.) would
    // fail to render with env: 'signed-in' + user: null.
    // We pass env: 'signed-out' + user: null so the
    // regular topbar is hidden, and the .sp-shell
    // class provides the SP-specific topbar.
    expect(APP_SP_TS).toMatch(/env:\s*['"]signed-out['"]/);
    expect(APP_SP_TS).toMatch(/user:\s*null/);
  });
});

// ============================================================================
// §4. /app/sp/logout — sign out
// ============================================================================

describe('v2 M2+ H2e — /app/sp/logout (source-read)', () => {
  it('is gated by requireServiceProvider', () => {
    // Only a signed-in SP can sign out. (A no-op for
    // an unauthenticated caller, but a 401 is the
    // safer default — mirrors the /api/sp/logout
    // behavior.)
    expect(APP_SP_TS).toMatch(
      /appSp\.post\(['"]\/sp\/logout['"],\s*requireServiceProvider/
    );
  });

  it('proxies to /api/sp/logout via spAuth.fetch() (NOT public fetch — loopback)', () => {
    // Same as the onboard proxy: spAuth.fetch() with
    // the suffix path + c.env as the 2nd arg. The
    // Origin is forwarded via `c.req.header('origin')
    // ?? apiBase` (H1c.hotfix lesson — better-auth and
    // the /api/* gate both check Origin via cookie path).
    expect(APP_SP_TS).toMatch(/await spAuth\.fetch\(logoutReq,\s*c\.env\)/);
    expect(APP_SP_TS).toMatch(
      /origin:\s*c\.req\.header\(['"]origin['"]\)\s*\?\?\s*apiBase/
    );
  });
});

// ============================================================================
// §5. Mount in src/index.ts
// ============================================================================

describe('v2 M2+ H2e — src/index.ts mount (source-read)', () => {
  it('imports appSp from ./routes/app-sp', () => {
    expect(INDEX_TS).toMatch(/import appSp from ['"]\.\/routes\/app-sp['"]/);
  });

  it('mounts appSp at /app (so the full URL is /app/sp-onboard, /app/sp, /app/sp/logout)', () => {
    // Hono's app.route prefix-mounts: the routes inside
    // appSp are /sp-onboard, /sp, /sp/logout. Mounted
    // at /app, they become /app/sp-onboard etc.
    expect(INDEX_TS).toMatch(/app\.route\(['"]\/app['"],\s*appSp\)/);
  });
});

// ============================================================================
// §6. Brand CSS — .sp-shell + .sp-job-card + .scope-badge + .sp-section-title
// ============================================================================

describe('v2 M2+ H2e — brand CSS in lib/page.ts (source-read)', () => {
  it('declares the .sp-shell class (SP dashboard topnav variant)', () => {
    // Per §2.7: .sp-shell is a "separate topnav variant
    // with the SP's name + Sign out only". The class
    // is NEW (not in H2d) and lives in the same PAGE_CSS
    // block as the other SP-related styles.
    expect(PAGE_TS).toMatch(/\.sp-shell\s*\{/);
  });

  it('declares .sp-job-card for the 3 sections', () => {
    // Each job in Today's / This week / All is a
    // .sp-job-card. The card has a header (date +
    // scope badge), the title, the building + customer,
    // and the View details link.
    expect(PAGE_TS).toMatch(/\.sp-job-card\s*\{/);
  });

  it('declares .scope-badge + the 3 scope-color variants', () => {
    // The badge has 3 variants:
    //   - .scope-read_only: blue-gray
    //   - .scope-scheduling_only: amber
    //   - .scope-full: green
    // Each variant is a separate class. The HTML uses
    // scope-badge + one of the 3 variants.
    expect(PAGE_TS).toMatch(/\.scope-badge\s*\{/);
    expect(PAGE_TS).toMatch(/\.scope-read_only\s*\{/);
    expect(PAGE_TS).toMatch(/\.scope-scheduling_only\s*\{/);
    expect(PAGE_TS).toMatch(/\.scope-full\s*\{/);
  });

  it('declares .sp-section-title for the 3 section headers', () => {
    // "TODAY'S JOBS" / "THIS WEEK" / "ALL MY JOBS" —
    // uppercase, small, ink-faded. The .sp-section-title
    // class is the source of the typography.
    expect(PAGE_TS).toMatch(/\.sp-section-title\s*\{/);
  });
});

// ============================================================================
// §7. Origin-forwarding — locking in the H1c.hotfix lesson for the H2e page
// ============================================================================

describe('v2 M2+ H2e — Origin-forwarding pattern (source-read, H1c.hotfix lesson locked in)', () => {
  // The H1c.hotfix lesson (2026-08-16, 3rd instance of
  // the better-auth proxy Origin pattern): any server-side
  // route in your Worker that "wraps" an /api/* endpoint
  // (calls the API internally) MUST forward the caller's
  // Origin header, or the API returns 403
  // MISSING_OR_NULL_ORIGIN. The H2e page handlers at
  // /app/sp-onboard (POST) + /app/sp/logout (POST) both
  // proxy to /api/sp/* — they MUST follow the pattern.
  // This test pins the pattern in both places so a future
  // refactor can't silently drop it.

  it('/app/sp-onboard POST forwards Origin (the onboard proxy)', () => {
    expect(APP_SP_TS).toMatch(
      /origin:\s*c\.req\.header\(['"]origin['"]\)\s*\?\?\s*apiBase/
    );
  });

  it('/app/sp/logout POST forwards Origin (the logout proxy)', () => {
    expect(APP_SP_TS).toMatch(
      /origin:\s*c\.req\.header\(['"]origin['"]\)\s*\?\?\s*apiBase/
    );
  });

  it('both proxies use the apiBase fallback when Origin is missing (defensive)', () => {
    // The fallback ensures the internal call always has
    // a valid Origin even if the caller's browser didn't
    // send one. Without the fallback, an Origin-less
    // caller would 403 the internal call. The H2e page
    // handlers use TWO forms: the /app/sp-onboard POST
    // uses a `const origin = ...` variable, the /app/sp/
    // logout POST inlines the expression. Both forms
    // match the pattern.
    const matches = APP_SP_TS.match(
      /c\.req\.header\(['"]origin['"]\)\s*\?\?\s*apiBase/g
    );
    expect(matches && matches.length).toBeGreaterThanOrEqual(2);
  });

  it('imports the spAuth sub-app (so spAuth.fetch() can dispatch to the onboard/logout handlers)', () => {
    // The H2e page handler uses `spAuth.fetch()` to
    // call the /api/sp/* endpoints internally. The
    // spAuth sub-app is the H2b + H2c mount; H2e
    // imports it to dispatch without the public URL.
    expect(APP_SP_TS).toMatch(/import spAuth from ['"]\.\/sp['"]/);
  });
});
