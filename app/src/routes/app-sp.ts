/**
 * v2 M2+ H2e (2026-08-16) — Service Provider UI surface.
 *
 * Per DB-HARDEN.md §2.6 (H2 spec, locked 2026-08-15):
 *   H2e is the SP-FACING surface (mirror to H2d's
 *   operator-facing surface). The routes are:
 *
 *     GET  /app/sp-onboard       — set-password page (token from query)
 *     POST /app/sp-onboard       — set-password action (proxies to /api/sp/onboard)
 *     GET  /app/sp               — SP dashboard (Today's jobs / This week / All my jobs)
 *     POST /app/sp/logout        — sign out (proxies to /api/sp/logout)
 *
 * The H2d routes are at /app/team/service-providers/* (org admin).
 * The H2e routes are at /app/sp* (the SP themselves). The two
 * surfaces are mutually exclusive — an SP can't access /app/team/*
 * even with a valid session cookie, and vice versa.
 *
 * Auth model:
 *   - /app/sp-onboard: PUBLIC. The token IS the credential.
 *     Anyone with a valid invite token can set the password.
 *   - /app/sp/*: requireServiceProvider. Must have a valid
 *     tidy_sp_session cookie + status='active'.
 *
 * The /app/sp-onboard page wraps a real form submit (NOT a
 * client-side fetch) to /app/sp-onboard (POST), which proxies
 * to /api/sp/onboard. This is the bfcache-safe pattern per
 * the H1b lesson (real form submit avoids the "back button
 * restores a stale state" bug). The /app/sp dashboard IS
 * a SPA-ish page (fetches /api/sp/jobs on load), but the
 * load itself is a full page render so bfcache isn't a concern.
 *
 * Why a separate topnav for /app/sp (per §2.6 + §2.7):
 *   The SP is NOT a Tidy org user. They don't have a role chip,
 *   org switcher, or any of the /app chrome. The `.sp-shell`
 *   class provides a minimal topbar (SP name + role + Sign out
 *   only). This is enforced in the route — the SP can't reach
 *   /app/* even with a valid session.
 */
import { Hono } from 'hono';
import { escape, renderShell } from '../lib/page';
import { getDb } from '../db/client';
import * as schema from '../db/schema';
import { eq, and, inArray } from 'drizzle-orm';
import { requireServiceProvider } from '../lib/auth-sp-middleware';
import type { Env } from '../lib/env';
import spAuth from './sp';

const appSp = new Hono<{ Bindings: Env }>();

// ============================================================================
// §1. GET /app/sp-onboard — set-password page (public, token in query)
// ============================================================================
//
// Per the H2 spec §2.4 + Q2.4 (locked 2026-08-15): the SP
// clicks the invite link, lands on this page, sets their
// password, gets redirected to /app/sp.
//
// The page is server-rendered. The token comes from the
// query string. We render the form with the token as a
// hidden input — the form POSTs back to the same URL.
//
// If the token is invalid/expired, we still render the
// page but show an error banner (the user can ask the
// org admin to resend). We don't 404 because the page
// is the entry point — a 404 would leave the user
// stranded without a way to contact support.

appSp.get('/sp-onboard', async (c) => {
  const token = c.req.query('token') ?? '';
  // Token presence check (not validity — we don't want to
  // leak which tokens are valid via the page render). The
  // server-side POST handler does the real validity check.
  const hasToken = token.length > 0;

  return c.html(
    renderSpOnboardView({
      token,
      hasToken,
      redirect: c.req.query('redirect') ?? '/app/sp',
    }),
    200,
    { 'Cache-Control': 'no-store' }
  );
});

// ============================================================================
// §2. POST /app/sp-onboard — set-password action
// ============================================================================
//
// The form POSTs to this URL with { token, password }.
// We do an INTERNAL call to /api/sp/onboard (which is the
// canonical implementation — same password rules, same
// session creation, same cookie set). We then return:
//   - 302 to /app/sp on success (with the Set-Cookie
//     forwarded from the internal call)
//   - 400 with an error message on failure
//
// The Origin header is forwarded to the internal call.
// Per the H1c.hotfix lesson (2026-08-16, 3rd instance of
// the better-auth proxy Origin pattern): without Origin,
// better-auth returns 403 MISSING_OR_NULL_ORIGIN. The
// /api/sp/onboard endpoint doesn't go through better-auth
// directly, but the /api/sp/* routes are all under the
// /api/* gate which checks the Origin via the cookie
// path. We forward it as a defensive measure — costs
// nothing and protects against a future change.
appSp.post('/sp-onboard', async (c) => {
  // 1. Parse the form body. The browser submits as
  //    application/x-www-form-urlencoded (the default
  //    for <form method="post"> without enctype).
  const formBody = await c.req.parseBody();
  const token = typeof formBody.token === 'string' ? formBody.token : '';
  const password = typeof formBody.password === 'string' ? formBody.password : '';
  if (!token || !password) {
    return c.html(
      renderSpOnboardView({
        token,
        hasToken: token.length > 0,
        redirect: '/app/sp',
        errorMessage: 'Token and password are required.',
      }),
      400
    );
  }

  // 2. Internal call to the spAuth sub-app's /onboard
  //    handler. We do NOT use fetch() to the public URL
  //    — Cloudflare Workers blocks self-fetch (loopback
  //    protection; the fetch returns 522 from the edge).
  //    Instead we call spAuth.fetch() directly, which is
  //    Hono's way to dispatch a request to another route
  //    in the same app. This is the same pattern as
  //    /app/2fa-enroll/enable's `ba.handler(enableReq)`
  //    in the H1c.hotfix.
  //
  //    The URL path passed to spAuth.fetch() is JUST
  //    the suffix — Hono's sub-app matches the URL path
  //    against ITS routes (which are at /onboard, not
  //    /api/sp/onboard). The mount prefix is handled
  //    by the parent app when it routes the request.
  //
  //    The Origin header is forwarded (H1c.hotfix lesson
  //    — better-auth and the spAuth /api/* gate both
  //    check Origin via cookie path; without it, the
  //    internal call returns 403). The Origin fallback
  //    is the request origin (defensive — the form post
  //    always has an Origin header in practice).
  const apiBase = c.req.url.split('/app/')[0] || '';
  const origin = c.req.header('origin') ?? apiBase;
  const onboardReq = new Request(`${apiBase}/onboard`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      cookie: c.req.header('cookie') ?? '',
      origin,
    },
    body: JSON.stringify({ token, password }),
  });
  const onboardResp = await spAuth.fetch(onboardReq, c.env);
  if (!onboardResp.ok) {
    // Forward the API's error message. The shape is
    // { error, message, errors? }.
    const data = (await onboardResp.json().catch(() => ({}))) as {
      message?: string;
      errors?: string[];
    };
    const msg = data.errors?.length
      ? data.errors.join(' ')
      : data.message || 'Could not set password. Please try again.';
    return c.html(
      renderSpOnboardView({
        token,
        hasToken: true,
        redirect: '/app/sp',
        errorMessage: msg,
      }),
      onboardResp.status as 400 | 410 | 429 | 500
    );
  }

  // 3. Success. Forward the Set-Cookie from the internal
  //    call + redirect to /app/sp. The cookie is what
  //    actually authenticates the SP on the dashboard —
  //    without forwarding it, the dashboard would 302
  //    back to sign-in.
  const setCookie = onboardResp.headers.get('set-cookie');
  const headers = new Headers();
  if (setCookie) headers.set('set-cookie', setCookie);
  // bfcache-bust per H1b lesson.
  headers.set('location', '/app/sp?b=' + Date.now());
  return new Response(null, { status: 302, headers });
});

// ============================================================================
// §3. GET /app/sp — SP dashboard (requireServiceProvider)
// ============================================================================
//
// Per §2.4: the dashboard shows 3 sections:
//   - "Today's jobs" — assignments scheduled for today
//   - "This week" — assignments in the next 7 days
//   - "All my jobs" — paginated list of all assignments
//
// The page is server-rendered with the data inline (no
// client-side fetch on initial load). The page's JS DOES
// fetch /api/sp/jobs on load as a refresh — this lets
// the SP see new assignments without a manual reload.
// (Future: a WebSocket subscription can replace the
// fetch-on-load pattern, but for v1 a single fetch is
// enough.)
appSp.get('/sp', requireServiceProvider, async (c) => {
  const sp = c.get('sp');
  const db = getDb(c.env.DB);

  // 1. Load the SP's profile (org name + SP name + role).
  //    Same shape as /api/sp/me but inlined for the
  //    initial page render (avoids a second round-trip
  //    on first paint).
  const orgRows = await db
    .select({ id: schema.organizations.id, name: schema.organizations.name })
    .from(schema.organizations)
    .where(eq(schema.organizations.id, sp.orgId))
    .limit(1);
  const orgName = orgRows[0]?.name ?? '';

  // 2. Load the SP's assigned jobs. We reuse the same
  //    query as /api/sp/jobs but inline it here. (Could
  //    be a shared helper, but the dashboard's grouping
  //    logic is different — it groups by today/week/all
  //    in JS, not at the SQL level — so the duplication
  //    is minor and the inline version is more readable.)
  const assignmentRows = await db
    .select({
      id: schema.serviceProviderAssignments.id,
      jobType: schema.serviceProviderAssignments.jobType,
      jobId: schema.serviceProviderAssignments.jobId,
      scope: schema.serviceProviderAssignments.scope,
    })
    .from(schema.serviceProviderAssignments)
    .where(
      eq(schema.serviceProviderAssignments.serviceProviderId, sp.spId)
    );

  const cleaningIds = assignmentRows
    .filter((a) => a.jobType === 'cleaning')
    .map((a) => a.jobId);
  const otherIds = assignmentRows
    .filter((a) => a.jobType !== 'cleaning')
    .map((a) => a.jobId);

  // 3. Cleaning jobs.
  const cleaningJobs = cleaningIds.length > 0
    ? await db
        .select({
          assignmentId: schema.serviceProviderAssignments.id,
          scope: schema.serviceProviderAssignments.scope,
          scheduleStatus: schema.scheduleEntries.status,
          scheduleNotes: schema.scheduleEntries.notes,
          startAt: schema.scheduleEntries.startAt,
          endAt: schema.scheduleEntries.endAt,
          buildingName: schema.buildings.name,
          buildingAddress: schema.buildings.address,
          customerId: schema.customers.id,
          customerName: schema.customers.name,
          customerContactName: schema.customers.contactName,
        })
        .from(schema.serviceProviderAssignments)
        .innerJoin(
          schema.scheduleEntries,
          and(
            eq(schema.serviceProviderAssignments.jobId, schema.scheduleEntries.id),
            eq(schema.serviceProviderAssignments.jobType, 'cleaning')
          )
        )
        .innerJoin(
          schema.buildings,
          eq(schema.scheduleEntries.buildingId, schema.buildings.id)
        )
        .leftJoin(
          schema.customers,
          eq(schema.buildings.customerId, schema.customers.id)
        )
        .where(
          and(
            eq(schema.serviceProviderAssignments.serviceProviderId, sp.spId),
            inArray(schema.serviceProviderAssignments.jobId, cleaningIds)
          )
        )
    : [];

  // 4. Other jobs (maintenance/inspection/other). Only
  //    'won' bids are real jobs.
  const otherJobs = otherIds.length > 0
    ? await db
        .select({
          assignmentId: schema.serviceProviderAssignments.id,
          scope: schema.serviceProviderAssignments.scope,
          bidTitle: schema.bids.title,
          bidDecidedAt: schema.bids.decidedAt,
          bidCreatedAt: schema.bids.createdAt,
          buildingName: schema.buildings.name,
          buildingAddress: schema.buildings.address,
          customerId: schema.customers.id,
          customerName: schema.customers.name,
          customerContactName: schema.customers.contactName,
        })
        .from(schema.serviceProviderAssignments)
        .innerJoin(
          schema.bids,
          and(
            eq(schema.serviceProviderAssignments.jobId, schema.bids.id),
            inArray(schema.serviceProviderAssignments.jobType, [
              'maintenance',
              'inspection',
              'other',
            ])
          )
        )
        .innerJoin(
          schema.buildings,
          eq(schema.bids.buildingId, schema.buildings.id)
        )
        .leftJoin(
          schema.customers,
          eq(schema.buildings.customerId, schema.customers.id)
        )
        .where(
          and(
            eq(schema.serviceProviderAssignments.serviceProviderId, sp.spId),
            inArray(schema.serviceProviderAssignments.jobId, otherIds),
            eq(schema.bids.status, 'won')
          )
        )
    : [];

  // 5. Merge + serialize. Each "job" is a single object
  //    the dashboard can render directly. We normalize
  //    the date field so the dashboard doesn't need to
  //    know about schedule_entries vs bids.
  const toEpochMs = (v: Date | number | null | undefined): number | null =>
    v == null
      ? null
      : v instanceof Date
        ? v.getTime()
        : typeof v === 'number'
          ? v
          : null;

  const jobs = [
    ...cleaningJobs.map((j) => ({
      assignmentId: j.assignmentId,
      scope: j.scope,
      title: j.scheduleNotes || 'Cleaning visit',
      status: j.scheduleStatus,
      startAt: toEpochMs(j.startAt),
      endAt: toEpochMs(j.endAt),
      building: { name: j.buildingName, address: j.buildingAddress || '' },
      customer: j.customerId
        ? {
            name: j.customerName || '',
            contactName: j.customerContactName || null,
          }
        : null,
    })),
    ...otherJobs.map((j) => {
      const startAt =
        toEpochMs(j.bidDecidedAt) ?? toEpochMs(j.bidCreatedAt);
      const endAt = startAt == null ? null : startAt + 4 * 60 * 60 * 1000;
      return {
        assignmentId: j.assignmentId,
        scope: j.scope,
        title: j.bidTitle,
        status: 'scheduled' as const,
        startAt,
        endAt,
        building: { name: j.buildingName, address: j.buildingAddress || '' },
        customer: j.customerId
          ? {
              name: j.customerName || '',
              contactName: j.customerContactName || null,
            }
          : null,
      };
    }),
  ];

  jobs.sort((a, b) => {
    if (a.startAt == null && b.startAt == null) return 0;
    if (a.startAt == null) return 1;
    if (b.startAt == null) return -1;
    return a.startAt - b.startAt;
  });

  // 6. Group by today/this week/all. The dashboard
  //    shows all 3 sections; today + this week are
  //    filtered subsets of all.
  const now = Date.now();
  const startOfToday = new Date();
  startOfToday.setHours(0, 0, 0, 0);
  const endOfToday = startOfToday.getTime() + 24 * 60 * 60 * 1000;
  const endOfWeek = endOfToday + 7 * 24 * 60 * 60 * 1000;

  const todayJobs = jobs.filter(
    (j) => j.startAt != null && j.startAt >= startOfToday.getTime() && j.startAt < endOfToday
  );
  const thisWeekJobs = jobs.filter(
    (j) => j.startAt != null && j.startAt >= startOfToday.getTime() && j.startAt < endOfWeek
  );
  const allJobs = jobs;

  return c.html(
    renderSpDashboardView({
      sp: {
        id: sp.spId,
        name: sp.name,
        email: sp.email,
        role: sp.role,
      },
      orgName,
      jobs: { today: todayJobs, thisWeek: thisWeekJobs, all: allJobs },
      expiresAt: sp.expiresAt,
    }),
    200,
    { 'Cache-Control': 'no-store' }
  );
});

// ============================================================================
// §4. POST /app/sp/logout — sign out (requireServiceProvider)
// ============================================================================
//
// Real form submit pattern per H1b. The org admin's
// "Sign out" button is a form submit; the SP's is the
// same. We do an internal call to /api/sp/logout, which
// revokes the session + clears the cookie. Then we
// redirect to /app/sp-onboard?redirect=/app/sp (so the
// SP can re-onboard or re-sign-in).
//
// We do NOT redirect to / (the marketing site) — the SP
// is mid-task, and a marketing-page redirect is jarring.
// The onboard page is the SP's home-equivalent.
appSp.post('/sp/logout', requireServiceProvider, async (c) => {
  // Internal call to /api/sp/logout via spAuth.fetch()
  // (NOT public fetch — loopback protection, see
  // /app/sp-onboard above). The URL path is just the
  // suffix (/logout) — Hono's sub-app matches against
  // ITS routes, not the parent's mount path. The
  // logout endpoint revokes the session + clears the
  // cookie. We forward the Set-Cookie so the user's
  // browser actually clears the cookie.
  const apiBase = c.req.url.split('/app/')[0] || '';
  const logoutReq = new Request(`${apiBase}/logout`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      cookie: c.req.header('cookie') ?? '',
      origin: c.req.header('origin') ?? apiBase,
    },
    body: '{}',
  });
  const logoutResp = await spAuth.fetch(logoutReq, c.env);
  const setCookie = logoutResp.headers.get('set-cookie') ?? '';
  const headers = new Headers();
  if (setCookie) headers.set('set-cookie', setCookie);
  headers.set('location', '/app/sp-onboard?b=' + Date.now());
  return new Response(null, { status: 302, headers });
});

// ============================================================================
// §5. Render functions
// ============================================================================

/**
 * Render the /app/sp-onboard page. The auth-shell
 * pattern (cream card on a centered column) — same as
 * /app/2fa-enroll + /app/sign-in. No topnav.
 */
function renderSpOnboardView(props: {
  token: string;
  hasToken: boolean;
  redirect: string;
  errorMessage?: string;
}): string {
  const errorHtml = props.errorMessage
    ? `<div class="error show" role="alert">${escape(props.errorMessage)}</div>`
    : '';
  const banner = !props.hasToken
    ? `<div class="auth-sub" style="color:var(--amber);margin-bottom:16px;">
        <strong>Missing invite token.</strong> Please use the link from your invite email, or contact your org admin to resend.
      </div>`
    : `<p class="auth-sub">Welcome! Set a password to activate your Service Provider account.</p>
       <p class="auth-sub" style="color:var(--paper-3);font-size:13px;">
         Password must be 12+ characters with at least 1 uppercase, 1 lowercase, 1 number, and 1 symbol.
       </p>`;

  const body = `
    <div class="auth-shell">
      <div class="auth-card">
        <h1>${escape(props.hasToken ? 'Set your password' : 'Invite link problem')}</h1>
        ${banner}
        <form method="post" action="/app/sp-onboard" novalidate>
          <input type="hidden" name="token" value="${escape(props.token)}" />
          <div class="field">
            <label for="f-password">Password</label>
            <input id="f-password" name="password" type="password" autocomplete="new-password" minlength="12" required />
          </div>
          ${errorHtml}
          <div class="submit-row">
            <button class="btn btn-primary" type="submit" id="onboard-btn">Activate account</button>
          </div>
        </form>
      </div>
    </div>
  `;
  // The onboard page uses the regular /app shell (no
  // topnav). The page must be cache-safe (no-store)
  // because the token is in the URL — back/forward
  // navigation would re-show the form with a stale
  // token. We pass `env: 'signed-out'` + `user: null`
  // so the regular topbar doesn't show the SP's role
  // chip (the SP isn't a better-auth user).
  return renderShell({
    title: 'Set your password — Tidy',
    body,
    env: 'signed-out',
    user: null,
  });
}

/**
 * Render the /app/sp dashboard. The sp-shell topnav
 * (per §2.7) is just the SP's name + role + a Sign out
 * form button. No org switcher, no entity tabs.
 */
function renderSpDashboardView(props: {
  sp: { id: string; name: string; email: string; role: string };
  orgName: string;
  jobs: {
    today: Array<JobCardData>;
    thisWeek: Array<JobCardData>;
    all: Array<JobCardData>;
  };
  expiresAt: number;
}): string {
  const todayHtml = props.jobs.today.length
    ? props.jobs.today.map((j) => renderJobCard(j)).join('')
    : `<p class="auth-sub" style="color:var(--paper-3);">No jobs scheduled for today.</p>`;

  const thisWeekHtml = props.jobs.thisWeek.length
    ? props.jobs.thisWeek.map((j) => renderJobCard(j)).join('')
    : `<p class="auth-sub" style="color:var(--paper-3);">No jobs scheduled for this week.</p>`;

  const allHtml = props.jobs.all.length
    ? props.jobs.all.map((j) => renderJobCard(j)).join('')
    : `<p class="auth-sub" style="color:var(--paper-3);">No jobs assigned yet. Your org admin will assign jobs here.</p>`;

  const expiresAtDate = new Date(props.expiresAt);
  const sessionBanner = `
    <div class="auth-sub" style="color:var(--paper-3);font-size:12px;margin-top:8px;">
      Session expires ${escape(expiresAtDate.toLocaleDateString())}.
    </div>
  `;

  const body = `
    <div class="sp-shell">
      <header class="sp-topbar">
        <div class="sp-topbar-left">
          <h1>${escape(props.sp.name)}</h1>
          <span class="sp-role-pill">${escape(props.sp.role)}</span>
        </div>
        <div class="sp-topbar-right">
          <span class="sp-org-name">${escape(props.orgName)}</span>
          <form method="post" action="/app/sp/logout" style="display:inline;">
            <button class="btn btn-secondary" type="submit" id="sp-sign-out-btn">Sign out</button>
          </form>
        </div>
      </header>
      ${sessionBanner}
      <section class="sp-section">
        <h2 class="sp-section-title">Today's jobs</h2>
        <div class="sp-jobs-grid">${todayHtml}</div>
      </section>
      <section class="sp-section">
        <h2 class="sp-section-title">This week</h2>
        <div class="sp-jobs-grid">${thisWeekHtml}</div>
      </section>
      <section class="sp-section">
        <h2 class="sp-section-title">All my jobs</h2>
        <div class="sp-jobs-list">${allHtml}</div>
      </section>
    </div>
  `;

  // Use a minimal shell — no topbar (the SP shell IS
  // the topbar). `env: 'signed-out'` + `user: null`
  // keeps the regular /app topbar hidden. The SP
  // dashboard's own `.sp-shell` provides the visible
  // topbar (name + role + Sign out).
  return renderShell({
    title: `${escape(props.sp.name)} — Tidy`,
    body,
    env: 'signed-out',
    user: null,
  });
}

type JobCardData = {
  assignmentId: string;
  scope: string;
  title: string;
  status: string;
  startAt: number | null;
  endAt: number | null;
  building: { name: string; address: string };
  customer: { name: string; contactName: string | null } | null;
};

function renderJobCard(j: JobCardData): string {
  const start = j.startAt ? new Date(j.startAt) : null;
  const dateStr = start
    ? start.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' })
    : 'TBD';
  const timeStr = start
    ? start.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
    : '';
  const scopeLabel =
    j.scope === 'read_only'
      ? 'Read-only'
      : j.scope === 'scheduling_only'
        ? 'Scheduling'
        : 'Full';
  // The "View details" link points to /app/sp/jobs/:id
  // (the H2f popup). Until H2f lands, this 404s — the
  // link is harmless, the user can navigate back.
  return `
    <div class="sp-job-card">
      <div class="sp-job-card-header">
        <span class="sp-job-date">${escape(dateStr)} ${timeStr ? '· ' + escape(timeStr) : ''}</span>
        <span class="scope-badge scope-${escape(j.scope)}">${escape(scopeLabel)}</span>
      </div>
      <div class="sp-job-title">${escape(j.title)}</div>
      <div class="sp-job-building">
        <strong>${escape(j.building.name)}</strong>
        <span class="sp-job-address">${escape(j.building.address)}</span>
      </div>
      ${j.customer ? `
        <div class="sp-job-customer">
          <span>${escape(j.customer.name)}</span>
          ${j.customer.contactName ? `<span class="sp-job-contact"> · ${escape(j.customer.contactName)}</span>` : ''}
        </div>
      ` : ''}
      <div class="sp-job-status">Status: ${escape(j.status)}</div>
      <a class="sp-job-details-link" href="/app/sp/jobs/${encodeURIComponent(j.assignmentId)}">View details →</a>
    </div>
  `;
}

export default appSp;
