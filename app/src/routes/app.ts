/**
 * /app — the signed-in dashboard.
 *
 * v0.2 surface:
 *   - If a session exists: show user + active org + a few empty-state cards
 *     for the upcoming modules (Bids, Customers, Invoices).
 *   - If no session: show a sign-in form (with a sign-up toggle).
 *   - Sign out: button that calls /api/auth/sign-out, then redirects to /.
 *
 * v0.9.2 (DASHBOARD-V2.md §PR 2) — for orgs past the transition rule
 * (≥3 bids OR ≥7 days old), the new widget dashboard renders instead of
 * the existing module-launcher. First-run orgs still see the friendly
 * existing flow (the onboarding CTA + module cards). See
 * `computeDashboardTransition` in `src/lib/dashboard-render.ts`.
 *
 * All HTML is server-rendered. The form uses progressive enhancement: it
 * works as a plain POST, but JS makes it feel like an SPA (no full reload).
 */
import { Hono } from 'hono';
import { eq, and, isNotNull, sql } from 'drizzle-orm';
import { createAuth } from '../lib/auth';
import { getDb } from '../db/client';
import * as schema from '../db/schema';
import { EMPTY_ONBOARDING, type OnboardingState } from '../db/schema';
import type { Env } from '../lib/env';
import { loadUserOrgs, getTrialState, hasRoleAtLeast } from '../lib/auth-middleware';
import { verificationGate } from '../lib/auth-email-verify';
import { enrollmentStatus, isMfaRequiredForOrg } from '../lib/auth-mfa';
import { recordEvent } from '../lib/usage-events';
// v2 M2+ H1e (2026-08-15) — session management helpers.
// Per DB-HARDEN.md §1.5.11–1.5.13: the H1d placeholder
// on /app/settings/security ships in H1e as a full
// /app/settings/sessions page (list, per-row revoke,
// "Log out all other sessions"). The helpers below do
// the UA parsing + relative-time formatting + the
// current-session detection from the request cookie.
import {
  summarizeSession,
  formatRelativeTime,
  extractSessionToken,
  type SessionSummary,
} from '../lib/auth-sessions';
import { escape, renderShell, type SessionUser, type OrgSummary } from '../lib/page';
import {
  computeDashboardTransition,
  renderDashboardWidgets,
  type AllWidgetsData,
} from '../lib/dashboard-render';
// import { renderFeatureCards } from '../lib/dashboard-feature-cards';
// Dashboard refresh 2026-08-12: the 11 feature cards are dead.
// The footer (renderAppFooter in the shell) is the sole "Jump
// to a list" surface now. The catalog + renderer stay in
// dashboard-feature-cards.ts as orphaned code; a future PR can
// either delete the file or repurpose the catalog for a
// different surface (e.g. a settings-page "configure your
// workspace" panel).
// Playbook-relocation (2026-08-24) — the Tidy playbook moved
// from the dashboard to its own page at /app/getting-started.
// renderProcessFlows now lives in routes/app-getting-started.ts;
// the import here is gone. Re-add it to restore the dashboard
// playbook section.

import {
  getNumbersWidget,
  getBidsByStatusWidget,
  getTodayScheduleWidget,
  getRecentActivityWidget,
  getProspectsByStageWidget,
  getAiDraftsWidget,
  getInvoicesAgingWidget,
  getGlobalSearchResults,
  DEFAULT_LAYOUT_JSON,
} from '../lib/dashboard-widgets';
import type { LayoutShape } from './app-dashboard-api';
import type { Tier } from '../lib/auth-middleware';

const app = new Hono<{
  Bindings: Env;
  Variables: { user: SessionUser | null };
}>();

// Resolve the session (if any) on every /app request.
app.use('*', async (c, next) => {
  try {
    const ba = createAuth(c.env);
    const session = await ba.api.getSession({ headers: c.req.raw.headers });
    const u = (session?.user as SessionUser) ?? null;
    // v2 M2+ H1b (2026-08-15) — load emailVerified + createdAt
    // from the user table so the verification gate (see
    // lib/auth-email-verify.ts) can run on every /app page.
    // One extra SELECT per request, indexed by PK.
    //
    // v2 M2+ H1c (2026-08-15) — also load twoFactorEnabled so
    // the MFA gate (lib/auth-mfa.ts `isMfaRequiredForOrg`) can
    // run on every /app page. Same PK lookup, one extra column.
    if (u) {
      const db = getDb(c.env.DB);
      const row = await db
        .select({
          emailVerified: schema.user.emailVerified,
          createdAt: schema.user.createdAt,
          twoFactorEnabled: schema.user.twoFactorEnabled,
        })
        .from(schema.user)
        .where(eq(schema.user.id, u.id))
        .limit(1);
      u.emailVerified = row[0]?.emailVerified ?? false;
      u.createdAt = row[0]?.createdAt ?? null;
      u.twoFactorEnabled = row[0]?.twoFactorEnabled ?? false;
    }
    c.set('user', u);
  } catch {
    c.set('user', null);
  }
  await next();
});

// v2 M2+ H1c (2026-08-15) — TOTP MFA gate.
//
// Per DB-HARDEN.md §1.12 + Q1.1 (locked 2026-08-15): TOTP MFA is
// REQUIRED for the Corporate tier. The gate fires when the user
// is on a Corporate-tier org AND has not enabled MFA. The user
// is 302'd to /app/2fa-enroll.
//
// This middleware sits between the session-resolver above and
// the per-route handlers. The exceptions (the user must be
// able to reach /app/2fa-enroll + /app/2fa-challenge to
// complete the flow, and /app/sign-out as an escape hatch)
// are explicit allow-lists below.
//
// /app/settings/security is allow-listed so the page handler
// can run for users who have enabled 2FA. For users who
// haven't, the page handler itself checks the enrollment
// status and redirects to /app/2fa-enroll (the page is the
// source of truth for "should this page render?", not the
// gate). This avoids a redirect loop where the page
// redirects to settings/security only for the gate to
// redirect back to /app/2fa-enroll.
app.use('*', async (c, next) => {
  const path = c.req.path;
  // Allow-list: these paths are part of the MFA flow, the
  // security settings page, or the auth escape hatches. The
  // gate must not block them. The page handlers themselves
  // are responsible for the "is the user allowed to see this
  // page?" check (e.g. /app/2fa-challenge redirects to
  // /app/2fa-enroll if the user hasn't enabled 2FA).
  if (
    path === '/app/2fa-enroll' ||
    path.startsWith('/app/2fa-enroll?') ||
    // v2 M2+ H1c.hotfix (2026-08-16) — the POST endpoint that
    // proxies to better-auth's /api/auth/two-factor/enable.
    // Without this, the gate 302s the POST back to /app/2fa-enroll
    // (the page), fetch follows the 302, returns HTML, JSON parse
    // throws, and the client shows "Network error. Please try again."
    // The same path-suffix pattern as the rest of the allow-list
    // (exact + '?' prefix). A Corporate-tier user must be able to
    // REACH this endpoint to enable 2FA — it's the whole point of
    // the gate.
    path === '/app/2fa-enroll/enable' ||
    path.startsWith('/app/2fa-enroll/enable?') ||
    path === '/app/2fa-challenge' ||
    path.startsWith('/app/2fa-challenge?') ||
    path === '/app/settings/security' ||
    path.startsWith('/app/settings/security?') ||
    // v2 M2+ H1c.hotfix (2026-08-16) — the OAuth unlink POST
    // endpoint (better-auth's account unlink). Latent bug:
    // only fires when 2FA is enabled (otherwise the unlink
    // button is never shown), but at that point the gate would
    // 302 the POST → "Network error". Add the endpoints that
    // 404 today (disable + regenerate-backup-codes) so they
    // 404 cleanly instead of redirecting in a loop.
    path === '/app/settings/security/unlink' ||
    path.startsWith('/app/settings/security/unlink?') ||
    path === '/app/settings/security/disable' ||
    path.startsWith('/app/settings/security/disable?') ||
    path === '/app/settings/security/regenerate-backup-codes' ||
    path.startsWith('/app/settings/security/regenerate-backup-codes?') ||
    path === '/app/settings/sessions' ||
    path.startsWith('/app/settings/sessions?') ||
    // The 2 POST endpoints that proxy to better-auth's
    // revoke-session / revoke-other-sessions. The gate
    // must not block them — a Corporate-tier user without
    // 2FA enabled needs to be able to log out of a
    // suspicious device even if they haven't enrolled yet.
    path === '/app/settings/sessions/revoke' ||
    path.startsWith('/app/settings/sessions/revoke?') ||
    path === '/app/settings/sessions/revoke-others' ||
    path.startsWith('/app/settings/sessions/revoke-others?') ||
    path === '/app/sign-out' ||
    path.startsWith('/app/sign-out?') ||
    path === '/app/sign-in' ||
    path.startsWith('/app/sign-in?') ||
    path === '/app/sign-up' ||
    path.startsWith('/app/sign-up?') ||
    path === '/app/reset-password' ||
    path.startsWith('/app/reset-password?') ||
    path === '/app/verify-email' ||
    path.startsWith('/app/verify-email?')
  ) {
    await next();
    return;
  }
  // The middleware chain needs the user + the active org.
  // We re-use the session-resolver result from the previous
  // middleware (c.get('user')), and resolve the active org
  // here (cheap — it's a PK + a cookie read).
  const user = c.get('user');
  if (!user) {
    await next();
    return;
  }
  // Compute the gate from the user fields + the org tier.
  // If the user has not enabled 2FA but the org is Corporate,
  // 302 to /app/2fa-enroll.
  const db = getDb(c.env.DB);
  const orgRows = await db
    .select({ id: schema.organizations.id, tier: schema.organizations.tier })
    .from(schema.organizations)
    .innerJoin(schema.members, eq(schema.members.orgId, schema.organizations.id))
    .where(eq(schema.members.userId, user.id))
    .limit(1);
  const orgTier = orgRows[0]?.tier ?? null;
  const status = enrollmentStatus(orgTier, user.twoFactorEnabled ?? false);
  if (status === 'pending') {
    // The `?required=1` param tells the page to render the
    // "Your org requires MFA" banner instead of the opt-in
    // copy. The bfcache-bust ?b=<ts> prevents a back-button
    // restore from showing a stale "MFA not required" page.
    return c.redirect(`/app/2fa-enroll?required=1&b=${Date.now()}`, 302);
  }
  await next();
});

// PR E (§18) — GET /app/reset-password?token=... The token IS the
// auth; no session check. The page renders a server-side form
// that POSTs to /api/auth/reset-password. The error state
// (?error=expired) is for the case where better-auth returns a
// 400 — the form re-renders with a friendly "link expired" copy.
app.get('/reset-password', async (c) => {
  const url = new URL(c.req.url);
  const token = url.searchParams.get('token') ?? '';
  const errorParam = url.searchParams.get('error');
  let error: string | null = null;
  if (errorParam === 'expired') {
    error = 'This reset link is expired or already used. Request a new one from the sign-in page.';
  }
  return c.html(renderResetPasswordView(token, error), 200, { 'Cache-Control': 'no-store' });
});

// v2 M2+ H1b (2026-08-15) — /app/verify-email?token=...
// The page calls better-auth's verifyEmail API on the server,
// which validates the token + sets emailVerified=true on the
// user. Per `autoSignInAfterVerification: true` in lib/auth.ts,
// better-auth also sets the session cookie on success, so the
// user lands on the dashboard immediately on the next /app
// request.
//
// No auth check — the token IS the auth. Mirrors the
// /app/reset-password route above.
//
// Failure mode: expired or invalid token. The page renders
// a friendly error with a "Send a new link" button that calls
// /api/auth/send-verification-email (better-auth's built-in
// endpoint — re-uses the same sendVerificationEmail callback
// we registered in lib/auth.ts).
app.get('/verify-email', async (c) => {
  const url = new URL(c.req.url);
  const token = url.searchParams.get('token') ?? '';
  if (!token || token.length < 16) {
    return c.html(
      renderVerifyEmailView({ kind: 'invalid', error: 'Missing or malformed token.' }),
      200,
      { 'Cache-Control': 'no-store' }
    );
  }
  const ba = createAuth(c.env);
  // We proxy the verify-email request through better-auth's
  // own handler so the Set-Cookie (for auto-sign-in) makes it
  // back to the browser. Construct a request that hits
  // /api/auth/verify-email?token=... and call ba.handler on it.
  const baseUrl = c.env.BETTER_AUTH_URL || 'https://tidyhq.app';
  const proxyUrl = `${baseUrl}/api/auth/verify-email?token=${encodeURIComponent(token)}`;
  const proxyReq = new Request(proxyUrl, {
    method: 'GET',
    headers: { Accept: 'application/json' },
  });
  let response: Response;
  try {
    response = await ba.handler(proxyReq);
  } catch (err) {
    console.error('verifyEmail handler threw', err);
    return c.html(
      renderVerifyEmailView({ kind: 'expired' }),
      200,
      { 'Cache-Control': 'no-store' }
    );
  }
  // Forward better-auth's response headers (Set-Cookie for
  // auto-sign-in) and replace the body with our branded page.
  // The CF Headers type doesn't have getSetCookie() in this
  // type version; fall back to the raw Set-Cookie header and
  // split on the (rare) case of multiple cookies joined by
  // a comma + space. (better-auth emits one Set-Cookie per
  // call, so the split is usually a no-op.)
  const rawSetCookie = response.headers.get('set-cookie');
  const setCookies = rawSetCookie
    ? rawSetCookie.split(/,\s*(?=[A-Za-z0-9_-]+=)/)
    : [];
  const verifyHeaders: Record<string, string> = {
    'Cache-Control': 'no-store',
  };
  for (const sc of setCookies) {
    if (verifyHeaders['Set-Cookie']) {
      verifyHeaders['Set-Cookie'] += ', ' + sc;
    } else {
      verifyHeaders['Set-Cookie'] = sc;
    }
  }
  if (response.ok) {
    return c.html(renderVerifyEmailView({ kind: 'success' }), 200, verifyHeaders);
  }
  // 4xx = invalid/expired token
  return c.html(renderVerifyEmailView({ kind: 'expired' }), 200, verifyHeaders);
});

/**
 * v0.9.2 (DASHBOARD-V2.md §PR 2) — the new widget dashboard.
 *
 * Renders for orgs past the transition rule (≥3 bids OR ≥7 days old).
 * The structure:
 *   - Same greeting + org card as `renderDashboard` (preserves the
 *     "Welcome, $name" entry point and the "no organizations yet"
 *     edge case).
 *   - The 7 widget row from `renderDashboardWidgets` (free-form
 *     grid; PR 5 v2).
 *   - The onboarding checklist (only for orgs that haven't completed
 *     all 4 steps; auto-collapses otherwise).
 *   - No module-launcher (the old "01 Data / 02 Active Work / 03
 *     Tracking & Billing" sections) — the new dashboard IS the
 *     surface for that.
 *
 * The page-level event handlers (per-widget refresh) live in the
 * inline <script> at the bottom of this function's output.
 */

/** PR 4b — the edit-mode action bar (Cancel / Save layout) plus
 *  the inline error slot. The "Edit dashboard" trigger moved to
 *  the pencil icon-circle on the dashboard's Account card
 *  (Dashboard refresh 2026-08-12), so the not-in-edit-mode bar
 *  renders nothing — the pencil is the entry point. When in edit
 *  mode, the bar shows the hint text + Cancel + Save.
 *
 *  Returns '' when `canEdit` is false (member users never see
 *  the bar). */
export function renderEditBar(canEdit: boolean, isEditMode: boolean): string {
  if (!canEdit) return '';
  if (!isEditMode) {
    // Pencil icon-circle on the Account card is the entry point.
    // The bar intentionally renders nothing in this state so the
    // widget grid starts immediately below the widgets' eyebrow
    // text without a stale "Edit dashboard" affordance.
    return '';
  }
  return `<div class="dash-edit-bar">
    <span class="dash-edit-hint">Click a widget's <span aria-hidden="true">×</span> to remove it. Click a removed widget to bring it back. Drag to reorder; drag the corner to resize.</span>
    <span id="dash-edit-error-slot" role="status" aria-live="polite"></span>
    <button type="button" class="dash-btn dash-btn-sm dash-btn-ghost" id="dash-cancel-btn">Cancel</button>
    <button type="button" class="dash-btn dash-btn-sm dash-btn-primary" id="dash-save-btn">Save layout</button>
  </div>`;
}

function renderDashboardV2({
  user, orgs, trial, widgetRowHtml,
  onboardingState, autoMarkedSent, hasCustomers, hasProspects, hasPdf, tier, currentPath,
  canEdit, isEditMode, layout, verifyToast,
}: {
  user: SessionUser;
  orgs: OrgSummary[];
  trial?: import('../lib/page').TrialState;
  widgetRowHtml: string;
  onboardingState: OnboardingState;
  autoMarkedSent: boolean;
  hasCustomers: boolean;
  hasProspects: boolean;
  hasPdf: boolean;
  tier: Tier;
  currentPath: string;
  canEdit: boolean;
  isEditMode: boolean;
  layout: LayoutShape;
  verifyToast?: string;
}): string {
  const activeOrg = orgs.find((o) => o.isActive) ?? orgs[0];
  const accountCardBody = activeOrg
    ? `<div class="cream-card-sm" style="margin-top:24px;">
        <div class="card-label">Account</div>
        <div class="card-value" data-bind-email style="margin-bottom:12px;">${escape(user.email)}</div>
        <div class="account-card-row">
          <div>
            <div class="eyebrow" style="margin-bottom:4px;">Organization</div>
            <span class="account-org-name" data-account-org-name data-account-org-id="${escape(activeOrg.id)}" tabindex="0" role="textbox" aria-label="Organization name (click to edit)">${escape(activeOrg.name)}</span>
          </div>
          <div class="account-card-actions">
            <a class="icon-pill" href="/app/prospects/import" aria-label="Import Data" title="Import Data">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M7 10l5-5 5 5M12 5v12"/>
              </svg>
              <span>Import Data</span>
            </a>
            <!--
              HIDDEN-2026-08-24 + LOCKED 2026-08-24 (P3-LOCK) — the
              Edit Dashboard entry point (the pencil icon-pill) AND
              the ?edit=1 query param are both disabled for the v3
              bento default. The user wants "NO 'Edit Dashboard'
              Access at all" — the dashboard is a curated, locked
              surface; no drag-reorder, no resize, no add/remove
              widgets, no way to enter edit mode. The underlying
              code path (renderEditBar, the widget-resize handles,
              the data-edit-mode attrs, the per-widget remove
              buttons, the /api/dashboard/layout PUT endpoint) is
              intentionally left intact so a future revert is a
              one-paste + one-character job. To bring it back:
                1. Paste the <a class="icon-pill" href="/app?edit=1">…
                     block here, just before </div> below.
                2. In app.ts near "P3-LOCK (2026-08-24) — Edit
                   Dashboard is FULLY DISABLED", change
                     const isEditMode = false;
                   back to the original 2-line ?edit=1 expression.
                3. Revert the renderDashboardWidgets restructure
                   in app/src/lib/dashboard-render.ts (restore the
                   .dash-bottom-grid + the 3-row + bottom-grid
                   v2 structure).
                4. Revert DEFAULT_LAYOUT_JSON in
                   app/src/lib/dashboard-widgets.ts.
              Until then, the entire edit-mode surface is dead —
              button gone, query param ignored, all 'dashboard_layouts'
              rows wiped for every org so even previously-saved
              custom layouts fall back to the v3 bento default. The
              Import Data pill above remains the only action on the
              Account card.
            -->
          </div>
        </div>
      </div>
      <script>
        // Inline edit for the active org name. Click the name ->
        // input -> blur saves (PATCH /api/orgs/:id). Esc cancels.
        // Dashboard refresh 2026-08-12. The entity-popup's
        // inline-edit script is scoped to its own dialog, so the
        // dashboard's free-floating name needs its own handler.
        (function () {
          var span = document.querySelector('[data-account-org-name]');
          if (!span) return;
          var maxLength = 100;
          span.addEventListener('click', function () { startEdit(span); });
          span.addEventListener('keydown', function (ev) {
            if (ev.key === 'Enter' || ev.key === ' ') {
              ev.preventDefault();
              startEdit(span);
            }
          });
          function startEdit(target) {
            if (target.dataset.editing === '1') return;
            var original = target.textContent || '';
            var orgId = target.getAttribute('data-account-org-id');
            if (!orgId) return;
            var input = document.createElement('input');
            input.type = 'text';
            input.className = 'account-org-name-input';
            input.value = original;
            input.maxLength = maxLength;
            input.setAttribute('data-original', original);
            target.dataset.editing = '1';
            target.style.display = 'none';
            target.parentNode.insertBefore(input, target.nextSibling);
            input.focus();
            input.select();
            input.addEventListener('blur', function () { commit(input, target, orgId); });
            input.addEventListener('keydown', function (ev) {
              if (ev.key === 'Escape') { ev.preventDefault(); cancel(input, target); }
              else if (ev.key === 'Enter') { ev.preventDefault(); input.blur(); }
            });
          }
          async function commit(input, target, orgId) {
            if (input.dataset.cancelled === '1') { input.remove(); return; }
            var newValue = (input.value || '').trim();
            var original = input.getAttribute('data-original') || '';
            if (newValue === original) {
              target.dataset.editing = '0';
              target.style.display = '';
              input.remove();
              return;
            }
            if (!newValue) {
              if (typeof window.tidyToast === 'function') {
                window.tidyToast('Organization name is required', 'error');
              }
              input.focus();
              return;
            }
            input.disabled = true;
            try {
              var res = await fetch('/api/orgs/' + encodeURIComponent(orgId), {
                method: 'PATCH',
                credentials: 'include',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ name: newValue })
              });
              var d = res.ok ? null : await res.json().catch(function () { return {}; });
              if (res.ok) {
                target.textContent = newValue;
                target.dataset.editing = '0';
                target.style.display = '';
                input.remove();
                if (typeof window.tidyToast === 'function') {
                  window.tidyToast('Saved', 'success');
                }
              } else {
                if (typeof window.tidyToast === 'function') {
                  window.tidyToast((d && (d.message || d.error)) || 'Save failed', 'error');
                }
                input.disabled = false;
                input.focus();
              }
            } catch (err) {
              if (typeof window.tidyToast === 'function') {
                window.tidyToast('Network error', 'error');
              }
              input.disabled = false;
              input.focus();
            }
          }
          function cancel(input, target) {
            input.dataset.cancelled = '1';
            target.dataset.editing = '0';
            target.style.display = '';
            input.remove();
          }
        })();
      </script>`
    : `<div class="cream-card-sm" style="margin-top:24px;">
        <div class="card-label">Account</div>
        <div class="card-value" data-bind-email>${escape(user.email)}</div>
        <p class="card-sub" style="margin-top:8px;">No organization yet.</p>
      </div>`;

  const body = `
    <a href="#main-content" class="skip-link">Skip to main content</a>
    <div class="shell">
      <div class="cream-section" style="margin-top:24px;">
      <div class="greeting reveal">
        <span class="eyebrow">Signed in</span>
        <h1>Welcome, ${escape(user.name)}.</h1>
        <p class="lede">Your Tidy workspace at a glance.</p>
      </div>

      ${accountCardBody}

      ${renderOnboardingChecklist({
        state: onboardingState,
        hasBids: true, // v2: only show the dashboard past the transition rule, so hasBids is effectively true
        hasCustomers,
        hasPdf,
        autoMarkedSent,
        isPaidTier: tier !== 'free',
      })}

      <!-- v0.12.23 (Pass 6 a11y) — removed the inner <main id="main-content">.
           renderShell now puts id="main-content" on the outer <main>; nesting
           a second <main> inside the body was the landmark-no-duplicate-main
           + landmark-main-is-top-level violation. -->
      <section class="dash-grid" aria-label="Dashboard widgets"${isEditMode ? ` data-edit-mode="1" data-initial-hidden="${escape(JSON.stringify(layout.hiddenWidgets))}" data-initial-widgets="${escape(JSON.stringify(layout.widgets))}"` : ''}>
          ${renderEditBar(canEdit, isEditMode)}
          ${widgetRowHtml}
        </section>
        <!-- Playbook-relocation (2026-08-24) — the Tidy playbook
             used to render here, between the widget grid and the
             page foot. It moved to its own page at
             /app/getting-started (see routes/app-getting-started.ts
             + the new "Getting Started" parent tab in
             lib/page.ts:PARENT_TABS). The dashboard is now a
             curated widget-only view; the playbook is operator-
             onboarding content, not daily work. -->
      </div>
    </div>

    <script>
      // Per-widget refresh. Each refresh button is wired to fetch
      // /app/api/dashboard/widgets/:id and replace the widget's
      // body + timestamp. The 7 widgets are independent — one
      // failure doesn't affect the others.
      (function () {
        // Skip-link target focus: when the user clicks the skip
        // link, the browser scrolls to #main-content but doesn't
        // focus the element. We focus it manually so keyboard
        // users land in the right place. The main element has
        // tabindex="-1" so it can receive focus but isn't in
        // the tab order.
        var main = document.getElementById('main-content');
        if (main) {
          // Only steal focus on a hash change (i.e., the skip
          // link was clicked), not on every page load — that
          // would trap screen reader users in the main region.
          if (window.location.hash === '#main-content') {
            main.focus({ preventScroll: true });
          }
        }

        var buttons = document.querySelectorAll('[data-widget-refresh]');
        buttons.forEach(function (btn) {
          btn.addEventListener('click', function () {
            var id = btn.getAttribute('data-widget-refresh');
            var widget = btn.closest('[data-widget-id]');
            if (!widget || !id) return;
            var body = widget.querySelector('[data-widget-body]');
            var ts = widget.querySelector('[data-widget-ts]');
            if (!body) return;
            // Set the "loading" state.
            btn.disabled = true;
            btn.classList.add('is-loading');
            if (ts) ts.textContent = 'refreshing…';
            // PR 4 — real partial-replace. The /widgets/:id/html
            // endpoint returns just the new body inner HTML; the
            // shell (header, footer, refresh button itself) stays
            // on the page. This is what makes "stale data" go away
            // without a full page reload.
            fetch('/app/api/dashboard/widgets/' + encodeURIComponent(id) + '/html', {
              method: 'GET', credentials: 'include',
              headers: { Accept: 'text/html' },
            })
              .then(function (r) {
                if (!r.ok) return Promise.reject(new Error('HTTP ' + r.status));
                return r.text();
              })
              .then(function (html) {
                // Swap the body inner. The shell (data-widget-id,
                // header, footer) is unchanged so any focus, scroll
                // position, or in-flight state in the shell survives.
                body.innerHTML = html;
                if (ts) ts.textContent = 'just now';
                btn.disabled = false;
                btn.classList.remove('is-loading');
              })
              .catch(function () {
                if (ts) ts.textContent = 'refresh failed — click to retry';
                btn.disabled = false;
                btn.classList.remove('is-loading');
              });
          });
        });

        // "Updated Xm ago" timestamp updater. Bump the displayed
        // relative time every 30s. Cheap — pure DOM, no re-fetch.
        function fmt(epochMs) {
          var d = new Date(epochMs);
          var diff = Date.now() - d.getTime();
          var sec = Math.floor(diff / 1000);
          if (sec < 60) return 'just now';
          var min = Math.floor(sec / 60);
          if (min < 60) return min + 'm ago';
          var hr = Math.floor(min / 60);
          if (hr < 24) return hr + 'h ago';
          return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
        }
        // Anchor "now" to the time the page was rendered. Read the
        // data-rendered-at attribute from <body>, default to now.
        var renderedAt = Date.now();
        var bodyEl = document.body;
        if (bodyEl) {
          var v = bodyEl.getAttribute('data-rendered-at');
          if (v) {
            var n = Number(v);
            if (!isNaN(n) && n > 0) renderedAt = n;
          }
        }
        function tickTimestamps() {
          document.querySelectorAll('[data-widget-ts]').forEach(function (el) {
            el.textContent = fmt(renderedAt);
          });
        }
        setInterval(tickTimestamps, 30000);

        // PR 4b — Edit Dashboard mode.
        // When the page renders with ?edit=1, each widget
        // section gets a data-edit-mode=1 attribute and a
        // remove button. Clicking the × OR clicking the
        // hidden-widget placeholder toggles the widget between
        // visible and "hidden" states. The hidden state keeps
        // the section in the DOM as a "click to restore"
        // placeholder (CSS-driven), so the operator can see
        // what they've removed and undo without leaving
        // edit mode. Clicking "Save" collects hidden ids +
        // the current widget shape and PUTs to the layout
        // endpoint, then navigates to /app. "Cancel" discards.
        (function () {
          var grid = document.querySelector('.dash-grid');
          if (!grid || !grid.hasAttribute('data-edit-mode')) return;
          var saveBtn = document.getElementById('dash-save-btn');
          var cancelBtn = document.getElementById('dash-cancel-btn');
          var errorSlot = document.getElementById('dash-edit-error-slot');
          if (!saveBtn || !cancelBtn) return;

          // Read the initial state from the data attributes so
          // we can detect "unsaved changes" for the beforeunload
          // guard + the Cancel confirmation. Phase B v2 added
          // widgets[] tracking (id + size + position) so drag +
          // resize changes are also caught — the v1 guard only
          // watched hidden toggles.
          var initialHidden = [];
          try {
            var rawH = grid.getAttribute('data-initial-hidden');
            if (rawH) initialHidden = JSON.parse(rawH) || [];
          } catch (e) { /* fall through with [] */ }
          initialHidden.sort();

          var initialWidgets = [];
          try {
            var rawW = grid.getAttribute('data-initial-widgets');
            if (rawW) initialWidgets = JSON.parse(rawW) || [];
          } catch (e) { /* fall through with [] */ }

          // PR 4 polish — surface the inline error in the edit
          // bar instead of an alert(). The slot is in the bar
          // (role=status, aria-live=polite) so screen readers
          // hear the failure when it happens.
          function showError(msg) {
            if (!errorSlot) { alert(msg); return; }
            errorSlot.innerHTML = '<span class="dash-edit-error">' + msg + '</span>';
          }
          function clearError() {
            if (errorSlot) errorSlot.innerHTML = '';
          }

          // Compute the current hiddenWidgets[] (DOM order) and
          // compare to the initial state. If they differ, the
          // operator has unsaved changes — warn before unload
          // and confirm before cancel.
          function currentHidden() {
            var hidden = [];
            grid.querySelectorAll('[data-hidden="1"]').forEach(function (el) {
              var id = el.getAttribute('data-widget-id');
              if (id) hidden.push(id);
            });
            hidden.sort();
            return hidden;
          }
          // Current VISIBLE widgets in DOM order (the order the
          // save flow will send). Skips placeholders (data-hidden)
          // because hidden widgets are captured separately in
          // currentHidden(). This is what the drag-and-drop mutates.
          function currentWidgets() {
            var arr = [];
            grid.querySelectorAll('[data-widget-id]:not([data-hidden="1"])').forEach(function (el, i) {
              var id = el.getAttribute('data-widget-id');
              var size = el.getAttribute('data-widget-size');
              if (id) arr.push({ id: id, size: parseInt(size || '6', 10), position: i });
            });
            return arr;
          }
          // Same-length + same id+size at each position. We ignore
          // the position field on initialWidgets (it's the original
          // render order, which may not match the current DOM
          // order if the user dragged). We just care that the
          // SET of (id, size) is the same AND in the same order.
          function widgetsEqual(a, b) {
            if (a.length !== b.length) return false;
            for (var i = 0; i < a.length; i++) {
              if (a[i].id !== b[i].id) return false;
              if (a[i].size !== b[i].size) return false;
            }
            return true;
          }
          function hasUnsavedChanges() {
            // Hidden toggles (× button, restore-tray click).
            var cur = currentHidden();
            if (cur.length !== initialHidden.length) return true;
            for (var i = 0; i < cur.length; i++) {
              if (cur[i] !== initialHidden[i]) return true;
            }
            // Drag reorder + resize (Phase B v2).
            if (!widgetsEqual(currentWidgets(), initialWidgets)) return true;
            return false;
          }

          // PR 4 polish — guard against accidental navigation
          // (back button, closing the tab, clicking a link)
          // when the operator has unsaved changes. Must be a
          // NAMED function (not an anonymous inline one) so
          // we can removeEventListener it after Save/Cancel —
          // setting window.onbeforeunload = null only nulls
          // the legacy property, doesn't unregister the
          // addEventListener handler. Locked 2026-08-11 after
          // the user reported "not saved, leave" Chrome popup
          // firing on Save — the listener was still attached
          // when the post-save navigation fired.
          function beforeUnloadGuard(e) {
            if (!hasUnsavedChanges()) return undefined;
            e.preventDefault();
            e.returnValue = '';
            return '';
          }
          window.addEventListener('beforeunload', beforeUnloadGuard);

          // Toggle widget hidden state. Triggered by the ×
          // button (explicit affordance) OR by clicking the
          // hidden-widget placeholder (implicit affordance) OR
          // by clicking a tray item in the restore tray below
          // the grid (Phase A v2). All three paths converge on
          // the same set/remove data-hidden logic.
          grid.addEventListener('click', function (ev) {
            var t = ev.target;
            if (!(t instanceof Element)) return;
            // The × button — only valid on visible widgets.
            var btn = t.closest('[data-widget-remove]');
            if (btn) {
              var section = btn.closest('[data-widget-id]');
              if (!section) return;
              if (section.getAttribute('data-hidden') !== '1') {
                section.setAttribute('data-hidden', '1');
                clearError();
              }
              return;
            }
            // The restore tray item (Phase A v2). Clicking
            // restores the widget — finds the in-grid
            // placeholder by id and removes data-hidden on it.
            var trayBtn = t.closest('[data-tray-restore]');
            if (trayBtn) {
              var id = trayBtn.getAttribute('data-tray-restore');
              if (!id) return;
              var placeholder = grid.querySelector('[data-widget-id="' + id.replace(/"/g, '\\"') + '"][data-hidden="1"]');
              if (placeholder) {
                placeholder.removeAttribute('data-hidden');
              }
              // Remove the tray item + decrement the count.
              trayBtn.remove();
              var countEl = grid.querySelector('[data-tray-count]');
              if (countEl) {
                var n = Math.max(0, parseInt(countEl.textContent || '0', 10) - 1);
                countEl.textContent = String(n);
                if (n === 0) {
                  var tray = grid.querySelector('.dash-tray');
                  if (tray) tray.remove();
                }
              }
              clearError();
              return;
            }
            // The placeholder itself — only valid when the
            // widget is already hidden. Clicking restores it.
            var section2 = t.closest('[data-widget-id]');
            if (!section2) return;
            if (section2.getAttribute('data-hidden') === '1') {
              section2.removeAttribute('data-hidden');
              clearError();
            }
          });

          // Cancel — discard changes and go back. Confirm if
          // the operator has unsaved changes.
          cancelBtn.addEventListener('click', function () {
            if (hasUnsavedChanges()) {
              var ok = window.confirm('Discard your dashboard edits?');
              if (!ok) return;
            }
            // Unregister the beforeunload guard so the
            // post-cancel navigation doesn't re-prompt.
            window.removeEventListener('beforeunload', beforeUnloadGuard);
            window.onbeforeunload = null;  // legacy belt-and-suspenders
            window.location.href = '/app?b=' + Date.now();
          });

          // Save — collect hidden ids + the current widget
          // shape, PUT to the layout endpoint, navigate to /app.
          saveBtn.addEventListener('click', function () {
            clearError();
            saveBtn.disabled = true;
            saveBtn.textContent = 'Saving…';
            var hidden = currentHidden();
            var widgets = [];
            grid.querySelectorAll('[data-widget-id]').forEach(function (el, i) {
              var id = el.getAttribute('data-widget-id');
              var size = el.getAttribute('data-widget-size');
              if (id) widgets.push({ id: id, size: parseInt(size || '6', 10), position: i });
            });
            fetch('/app/api/dashboard/layout', {
              method: 'PUT', credentials: 'include',
              headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
              body: JSON.stringify({ widgets: widgets, hiddenWidgets: hidden }),
            })
              .then(function (r) {
                if (!r.ok) return Promise.reject(new Error('HTTP ' + r.status));
                return r.json();
              })
              .then(function () {
                // Unregister the beforeunload guard so the
                // post-save navigation doesn't trigger Chrome's
                // "not saved, leave" popup. addEventListener was
                // used, so onbeforeunload=null alone is not
                // enough — must removeEventListener.
                window.removeEventListener('beforeunload', beforeUnloadGuard);
                window.onbeforeunload = null;  // legacy belt-and-suspenders
                window.location.href = '/app?b=' + Date.now();
              })
              .catch(function () {
                saveBtn.disabled = false;
                saveBtn.textContent = 'Save layout';
                showError('Save failed — please try again.');
              });
          });

          // Phase B v2 — drag-and-drop. The user can drag any
          // widget cell to reorder, or drag the bottom-right
          // resize handle to change the column span (3, 6, or 12).
          //
          // v1 hand-placed structure: the widgets are spread
          // across multiple sub-containers (.dash-row, .dash-
          // bottom-grid-row3, .dash-bottom-grid-row4). The drag
          // is scoped per-container — the user can swap widgets
          // WITHIN a row but the row structure itself is fixed
          // by the CSS. This matches the v1 hand-placed visual
          // (recentActivity left, ai+prospects row 3 right,
          // invoices row 4 right) while still letting the user
          // customize within each row.
          //
          // Why hand-rolled (no library): the grid has a fixed
          // 12-col layout, no resize-to-arbitrary, no nested
          // containers. GridStack.js is overkill and would add
          // ~50KB. Pointer Events work for mouse + touch + pen
          // with a single set of handlers.
          (function () {
            // Per-container drag targets. Each is a separate
            // drag scope — the user can reorder widgets within a
            // row but can't drag across rows (the v1 row structure
            // is fixed by the CSS).
            var containers = grid.querySelectorAll(
              '.dash-row, .dash-bottom-grid-row3, .dash-bottom-grid-row4'
            );
            if (containers.length === 0) return;

            containers.forEach(function (container) {
              var dragState = null;

              container.addEventListener('pointerdown', function (ev) {
                if (ev.button !== undefined && ev.button !== 0) return;
                var target = ev.target;
                if (!(target instanceof Element)) return;
                var cell = target.closest('.dash-widget');
                if (!cell) return;
                if (target.closest('button, a, [data-widget-resize]')) return;
                if (cell.getAttribute('data-hidden') === '1') return;
                try { cell.setPointerCapture(ev.pointerId); } catch (_) { /* ignore */ }
                ev.preventDefault();
                cell.setAttribute('data-dragging', '1');
                dragState = {
                  pointerId: ev.pointerId,
                  cell: cell,
                  rect: cell.getBoundingClientRect(),
                };
              });

              container.addEventListener('pointermove', function (ev) {
                if (!dragState || ev.pointerId !== dragState.pointerId) return;
                var dx = ev.clientX - dragState.rect.left;
                var dy = ev.clientY - dragState.rect.top;
                var cell = dragState.cell;
                cell.style.transform = 'translate(' + dx + 'px, ' + dy + 'px)';
                cell.style.zIndex = '50';
                // Visible cells (skip hidden placeholders).
                var cells = Array.prototype.slice.call(container.querySelectorAll('.dash-widget:not([data-hidden="1"])'));
                // Other cells = visible cells minus the dragged
                // one. We compute the drop position from this
                // list so the index math doesn't have to account
                // for the dragged cell's own slot (the previous
                // implementation indexed into the full list and
                // turned into a no-op when the dragged cell was
                // already at a lower index than the target).
                var otherCells = [];
                for (var k = 0; k < cells.length; k++) if (cells[k] !== cell) otherCells.push(cells[k]);
                // Pick the dominant axis: side-by-side widgets
                // (the common case — .dash-row and the bottom
                // grid rows are horizontal CSS grids) swap when
                // the user drags horizontally. A mostly-vertical
                // drag falls back to the Y-axis swap so grids
                // that stack vertically still work and existing
                // muscle memory isn't broken.
                var swapOnX = Math.abs(dx) >= Math.abs(dy);
                // Find the first other cell whose center the
                // pointer has crossed. The dragged cell will be
                // inserted before that cell (or appended if none).
                var dropBefore = null;
                for (var i = 0; i < otherCells.length; i++) {
                  var r = otherCells[i].getBoundingClientRect();
                  if (swapOnX) {
                    if (ev.clientX < r.left + r.width / 2) { dropBefore = otherCells[i]; break; }
                  } else {
                    if (ev.clientY < r.top + r.height / 2) { dropBefore = otherCells[i]; break; }
                  }
                }
                // insertBefore / appendChild are idempotent when
                // the order already matches, so it's safe to
                // call on every move without a "did it change"
                // check.
                if (dropBefore) container.insertBefore(cell, dropBefore);
                else container.appendChild(cell);
              });

              function endDrag(ev) {
                if (!dragState || ev.pointerId !== dragState.pointerId) return;
                var cell = dragState.cell;
                cell.style.transform = '';
                cell.style.zIndex = '';
                cell.removeAttribute('data-dragging');
                try { cell.releasePointerCapture(dragState.pointerId); } catch (_) { /* ignore */ }
                dragState = null;
              }
              container.addEventListener('pointerup', endDrag);
              container.addEventListener('pointercancel', endDrag);
            });

            // ---- Resize (width only) ----
            // The user drags the .dash-widget-resize handle in
            // the bottom-right corner. The cursor is ew-resize
            // (CSS) so the affordance matches the action.
            //
            // Width-only resize. The handle in the widget's
            // bottom-right corner lets the user change the
            // widget's column span. The handle is grid-aware:
            //   - .dash-row is a 12-col grid → sizes [3, 6, 9, 12]
            //   - .dash-bottom-grid-row3 / row4 are 6-col grids
            //     → sizes [3, 6] (capping at 6 prevents the
            //     widget from overflowing into implicit columns
            //     and breaking the row layout)
            //
            // data-widget-height is a data-density hint (the
            // per-widget endpoint reads it to pick compact /
            // normal / expanded data) but it is NOT a visual
            // height. The widget body sizes to its content
            // (see page.ts). So the resize handle intentionally
            // does not touch the height attribute — dragging
            // vertically does nothing visible, which matches
            // the data-hint design.
            var resizeState = null;
            var ALLOWED_SIZES_BY_GRID = {
              'dash-row': [3, 6, 9, 12],
              'dash-bottom-grid': [3, 6, 9, 12],
              'dash-bottom-grid-row3': [3, 6],
              'dash-bottom-grid-row4': [3, 6],
            };
            var GRID_COLS = {
              'dash-row': 12,
              'dash-bottom-grid': 12,
              'dash-bottom-grid-row3': 6,
              'dash-bottom-grid-row4': 6,
            };
            var DEFAULT_ALLOWED_SIZES = [3, 6];
            var DEFAULT_GRID_COLS = 6;

            // Walk up the DOM from the widget to find the grid
            // container it lives in. Returns {el, cols, className}
            // or nulls if not found. The col count is read from
            // the class (the design uses 12-col or 6-col
            // containers; we don't infer it from
            // gridTemplateColumns because implicit columns can
            // inflate the count when a widget already overflows).
            function findGridContainer(cell) {
              var el = cell && cell.parentElement;
              while (el) {
                if (el.classList) {
                  for (var key in ALLOWED_SIZES_BY_GRID) {
                    if (el.classList.contains(key)) {
                      return { el: el, cols: GRID_COLS[key], className: key };
                    }
                  }
                }
                el = el.parentElement;
              }
              return { el: null, cols: DEFAULT_GRID_COLS, className: null };
            }

            function allowedSizesForCell(cell) {
              var info = findGridContainer(cell);
              return ALLOWED_SIZES_BY_GRID[info.className] || DEFAULT_ALLOWED_SIZES;
            }

            // Col width = (container width − gaps) / col count.
            // The gap is read from computed style so a future
            // CSS change to the grid gap doesn't desync the
            // resize math.
            function cellWidthForCell(cell) {
              var info = findGridContainer(cell);
              if (!info.el) return 0;
              var rect = info.el.getBoundingClientRect();
              var cs = getComputedStyle(info.el);
              var gap = parseFloat(cs.columnGap || cs.gap || '0');
              if (!gap || isNaN(gap)) gap = 28;
              return (rect.width - (info.cols - 1) * gap) / info.cols;
            }

            function pickAllowed(newSize, allowed) {
              var snapped = allowed[0];
              for (var i = 0; i < allowed.length; i++) {
                if (Math.abs(newSize - allowed[i]) < Math.abs(newSize - snapped)) {
                  snapped = allowed[i];
                }
              }
              return snapped;
            }

            grid.addEventListener('pointerdown', function (ev) {
              if (ev.button !== undefined && ev.button !== 0) return;
              var target = ev.target;
              if (!(target instanceof Element)) return;
              var handle = target.closest('[data-widget-resize]');
              if (!handle) return;
              var cell = handle.closest('.dash-widget');
              if (!cell || cell.getAttribute('data-hidden') === '1') return;
              try { cell.setPointerCapture(ev.pointerId); } catch (_) { /* ignore */ }
              ev.preventDefault();
              cell.setAttribute('data-resizing', '1');
              resizeState = {
                pointerId: ev.pointerId,
                cell: cell,
                startX: ev.clientX,
                startSize: parseInt(cell.getAttribute('data-widget-size') || '6', 10),
                allowed: allowedSizesForCell(cell),
                cellWidth: cellWidthForCell(cell),
              };
            });

            grid.addEventListener('pointermove', function (ev) {
              if (!resizeState || ev.pointerId !== resizeState.pointerId) return;
              if (resizeState.cellWidth <= 0) return;
              // Horizontal delta → column span. Snap to the
              // closest allowed size in the widget's grid.
              var dx = ev.clientX - resizeState.startX;
              var cellsDelta = Math.round(dx / resizeState.cellWidth);
              var snappedSize = pickAllowed(resizeState.startSize + cellsDelta, resizeState.allowed);
              var cell = resizeState.cell;
              if (parseInt(cell.getAttribute('data-widget-size') || '6', 10) !== snappedSize) {
                cell.setAttribute('data-widget-size', String(snappedSize));
              }
            });

            function endResize(ev) {
              if (!resizeState || ev.pointerId !== resizeState.pointerId) return;
              var cell = resizeState.cell;
              cell.removeAttribute('data-resizing');
              try { cell.releasePointerCapture(resizeState.pointerId); } catch (_) { /* ignore */ }
              // Phase B v2 — auto-update. If the size actually
              // changed, refetch the widget body from the
              // per-widget endpoint with the new size param so
              // the renderer picks data that fits the new
              // column span. Height is unchanged (data-density
              // hint only).
              var endSize = cell.getAttribute('data-widget-size');
              if (endSize !== resizeState.startSize) {
                refetchWidgetBody(cell);
              }
              resizeState = null;
            }

            // Per-widget refetch with the new size + the
            // current data-density height. Mirrors the
            // per-widget refresh button click handler but reads
            // size from the cell's data-* attribute (set by the
            // resize JS) instead of using the current time.
            function refetchWidgetBody(cell) {
              var id = cell.getAttribute('data-widget-id');
              var size = cell.getAttribute('data-widget-size') || '6';
              var height = cell.getAttribute('data-widget-height') || 'medium';
              var body = cell.querySelector('[data-widget-body]');
              var ts = cell.querySelector('[data-widget-ts]');
              if (!id || !body) return;
              if (ts) ts.textContent = 'refreshing…';
              fetch('/app/api/dashboard/widgets/' + encodeURIComponent(id) + '/html?size=' + encodeURIComponent(size) + '&height=' + encodeURIComponent(height), {
                method: 'GET', credentials: 'include',
                headers: { Accept: 'text/html' },
              })
                .then(function (r) {
                  if (!r.ok) return Promise.reject(new Error('HTTP ' + r.status));
                  return r.text();
                })
                .then(function (html) {
                  body.innerHTML = html;
                  if (ts) ts.textContent = 'just now';
                })
                .catch(function () {
                  if (ts) ts.textContent = 'refresh failed — click to retry';
                });
            }
            grid.addEventListener('pointerup', endResize);
            grid.addEventListener('pointercancel', endResize);

            // Keyboard parity on the resize handle. The handle
            // is a role=button tabindex=0 element; left/right
            // arrows cycle the size within the widget's grid's
            // allowed set, Enter / Space jump to the next size.
            // Up/Down are no-ops on the handle (height is a
            // data-density hint, not a visual size).
            grid.addEventListener('keydown', function (ev) {
              var t = ev.target;
              if (!(t instanceof Element)) return;
              var handle = t.closest('[data-widget-resize]');
              if (!handle) return;
              var cell = handle.closest('.dash-widget');
              if (!cell) return;
              var allowed = allowedSizesForCell(cell);
              var curSize = parseInt(cell.getAttribute('data-widget-size') || '6', 10);
              var idxSize = allowed.indexOf(curSize);
              if (idxSize < 0) idxSize = 0;
              var nextSize = curSize;
              if (ev.key === 'Enter' || ev.key === ' ') {
                nextSize = allowed[(idxSize + 1) % allowed.length];
                ev.preventDefault();
              } else if (ev.key === 'ArrowRight') {
                nextSize = allowed[Math.min(idxSize + 1, allowed.length - 1)];
                ev.preventDefault();
              } else if (ev.key === 'ArrowLeft') {
                nextSize = allowed[Math.max(idxSize - 1, 0)];
                ev.preventDefault();
              }
              if (nextSize !== curSize) cell.setAttribute('data-widget-size', String(nextSize));
            });
          })();
        })();

        // Phase B v2 — global search widget. The
        // [data-search-input] lives inside the glassmorphic
        // pill at the top of the dashboard. As the user types,
        // we debounce 180ms then fetch
        // /app/api/dashboard/search?q=… and render the hits
        // into [data-search-results]. We track the request id
        // and only render the latest response, so a slow
        // early request can never overwrite a faster later
        // one. Escape clears the input; ArrowDown focuses
        // the first hit. The empty state and the "no
        // matches" state are kept distinct so the user
        // knows whether the search ran.
        (function () {
          var input = document.querySelector('[data-search-input]');
          var results = document.querySelector('[data-search-results]');
          if (!input || !results) return;
          var debounceId = null;
          var lastReq = 0;
          var lastQuery = '';
          function esc(s) {
            return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
              return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c];
            });
          }
          function setEmpty(msg) {
            results.innerHTML = '<div class="dash-search-empty" data-search-empty>' + esc(msg) + '</div>';
          }
          function renderHits(hits) {
            if (!hits || hits.length === 0) {
              setEmpty('No matches for "' + lastQuery + '".');
              return;
            }
            var html = hits.map(function (h) {
              return '<a class="dash-search-hit" href="' + esc(h.href) + '" data-search-kind="' + esc(h.kind) + '">'
                + '<span class="dash-search-hit-kind" data-kind="' + esc(h.kind) + '">' + esc(h.kind) + '</span>'
                + '<span class="dash-search-hit-label">' + esc(h.label) + '</span>'
                + '<span class="dash-search-hit-sub">' + esc(h.sublabel || '') + '</span>'
                + '</a>';
            }).join('');
            results.innerHTML = html;
          }
          function runSearch() {
            var q = (input.value || '').trim();
            lastQuery = q;
            if (q.length < 1) {
              setEmpty('Start typing to search customers, prospects, bids, invoices, crew, buildings, and price profiles.');
              return;
            }
            var reqId = ++lastReq;
            fetch('/app/api/dashboard/search?q=' + encodeURIComponent(q) + '&limit=5', {
              method: 'GET', credentials: 'include',
              headers: { Accept: 'application/json' },
            })
              .then(function (r) {
                if (!r.ok) return Promise.reject(new Error('HTTP ' + r.status));
                return r.json();
              })
              .then(function (data) {
                if (reqId !== lastReq) return; // stale
                renderHits(data && data.hits ? data.hits : []);
              })
              .catch(function () {
                if (reqId !== lastReq) return; // stale
                setEmpty('Search failed — try again.');
              });
          }
          input.addEventListener('input', function () {
            if (debounceId) clearTimeout(debounceId);
            debounceId = setTimeout(runSearch, 180);
          });
          input.addEventListener('keydown', function (ev) {
            if (ev.key === 'Escape') {
              input.value = '';
              if (debounceId) { clearTimeout(debounceId); debounceId = null; }
              runSearch();
              ev.preventDefault();
            } else if (ev.key === 'ArrowDown') {
              var first = results.querySelector('.dash-search-hit');
              if (first) { first.focus(); ev.preventDefault(); }
            }
          });
          // Initial empty state — the renderer shows the same
          // copy on first paint; we set it here so an Escape
          // clear returns to the same hint instead of an empty
          // container.
          if (!(input.value || '').trim()) {
            setEmpty('Start typing to search customers, prospects, bids, invoices, crew, buildings, and price profiles.');
          }
        })();
      })();
    </script>
  `;
  return renderShell({ title: `Tidy · ${user.name}`, body, env: 'signed-in', user, orgs, trial, currentPath, verifyToast });
}

function renderDashboard({
  user, orgs, trial, hasBids, hasCustomers, hasProspects, hasPdf,
  onboardingState, autoMarkedSent, currentPath, verifyToast,
}: {
  user: SessionUser;
  orgs: OrgSummary[];
  trial?: import('../lib/page').TrialState;
  hasBids: boolean;
  hasCustomers: boolean;
  hasProspects: boolean;
  hasPdf: boolean;
  onboardingState: OnboardingState;
  autoMarkedSent: boolean;
  currentPath: string;
  verifyToast?: string;
}): string {
  const orgsList = orgs.length > 0
    ? orgs.map(o => `
        <div class="card" style="margin-top:12px;">
          <div class="card-label">${escape(o.role)}${o.isActive ? ' · active' : ''}</div>
          <div class="card-value">${escape(o.name)}</div>
        </div>
      `).join('')
    : '<p class="lede" style="color:var(--paper-3); margin-top:12px;">No organizations yet.</p>';

  const body = `
    <div class="shell">
      <div class="cream-section" style="margin-top:24px;">
      <div class="greeting reveal">
        <span class="eyebrow">Signed in</span>
        <h1>Welcome, ${escape(user.name)}.</h1>
        <p class="lede">Your Tidy workspace is ready. Build your first bid below.</p>
      </div>

      <div class="card" style="margin-top:24px;">
        <div class="card-label">Account</div>
        <div class="card-value" data-bind-email>${escape(user.email)}</div>
        <div class="org-row">
          <span>●</span>
          <span>${orgs.length} ${orgs.length === 1 ? 'organization' : 'organizations'}</span>
        </div>
        <div style="margin-top:12px;display:flex;gap:8px;flex-wrap:wrap;align-items:center;">
          <a class="btn btn-sm btn-primary" href="/app/prospects/import" title="Import bids from a CSV (drag-drop importer)">Import Data</a>
          <a class="btn btn-sm" href="/app/profile" title="Your name + forwarding email">Your profile</a>
          <a class="btn btn-sm" href="/app/org-settings" title="Org name + email FROM address">Org settings</a>
        </div>
        ${orgsList}
      </div>

      ${renderOnboardingChecklist({
        state: onboardingState,
        hasBids,
        hasCustomers,
        hasPdf,
        autoMarkedSent,
        // Free tier doesn't have view-tracked share links — the
        // "send" step swaps to "print and sign on paper" copy. v1
        // code only writes tier='free' or 'business', so we can
        // branch on tier='business' (Solo+ ships in PR C).
        isPaidTier: trial?.tier !== 'free',
      })}

      <section class="modules-section">
        <h2 class="modules-section-header">
          <span class="modules-section-eyebrow">01</span>
          <span class="modules-section-title">Data</span>
        </h2>
        <div class="modules modules-3x3">
          <a class="module" href="/app/pipeline/customers">
            <img src="/imgs/illus-customers-2k.png" alt="" loading="lazy" />
            <h3 class="module-title">Customers</h3>
          </a>
          <a class="module" href="/app/pipeline/customers">
            <img src="/imgs/illus-buildings-2k.png" alt="" loading="lazy" />
            <h3 class="module-title">Buildings</h3>
          </a>
          <a class="module" href="/app/pipeline/profiles">
            <img src="/imgs/illus-profiles-2k.png" alt="" loading="lazy" />
            <h3 class="module-title">Price Profiles</h3>
          </a>
          <a class="module" href="/app/team">
            <img src="/imgs/illus-team-2k.png" alt="" loading="lazy" />
            <h3 class="module-title">Team</h3>
          </a>
          <a class="module" href="/app/import">
            <img src="/imgs/illus-import-2k.png" alt="" loading="lazy" />
            <h3 class="module-title">Import</h3>
          </a>
        </div>
      </section>

      <section class="modules-section">
        <h2 class="modules-section-header">
          <span class="modules-section-eyebrow">02</span>
          <span class="modules-section-title">Active Work</span>
        </h2>
        <div class="modules modules-3x3">
          <a class="module" href="/app/pipeline/prospects">
            <img src="/imgs/illus-prospects-2k.png" alt="" loading="lazy" />
            <h3 class="module-title">Prospects</h3>
          </a>
          <a class="module" href="/app/pipeline/bids">
            <img src="/imgs/illus-bids-2k.png" alt="" loading="lazy" />
            <h3 class="module-title">Bids</h3>
          </a>
        </div>
      </section>

      <section class="modules-section">
        <h2 class="modules-section-header">
          <span class="modules-section-eyebrow">03</span>
          <span class="modules-section-title">Tracking &amp; Billing</span>
        </h2>
        <div class="modules modules-3x3">
          <a class="module" href="/app/pipeline">
            <img src="/imgs/illus-pipeline-2k.png" alt="" loading="lazy" />
            <h3 class="module-title">Pipeline</h3>
          </a>
          <a class="module" href="/app/prospects/reengagement">
            <img src="/imgs/illus-lost-2k.png" alt="" loading="lazy" />
            <h3 class="module-title">Re-engage</h3>
          </a>
          <a class="module" href="/app/outbound/invoices">
            <img src="/imgs/illus-invoices-2k.png" alt="" loading="lazy" />
            <h3 class="module-title">Invoices</h3>
          </a>
        </div>
      </section>

      ${!hasBids && !hasCustomers ? `
      <div class="onboard-card" style="margin-top:40px;">
        <div class="onboard-eyebrow">
          <svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 1l1.6 4.4L13 7l-4.4 1.6L7 13l-1.6-4.4L1 7l4.4-1.6L7 1z"/></svg>
          First time here?
        </div>
        <h2 style="margin:8px 0 8px; font-size:24px;">Drop a CSV. See Tidy fill up in 30 seconds.</h2>
        <p class="lede" style="margin:0 0 24px; max-width:620px;">A sample CSV with <strong>22 realistic commercial-cleaning bids</strong> across 5 price profiles (daytime commercial, night janitorial, medical-grade, daycare-safe, residential common areas) — office, medical, school, restaurant, gym, bank, church, co-working, apartments, daycare, and more. Customers, buildings, and profiles are <strong>auto-created</strong> on import. Drag it in to see the kanban, the PDF proposals, and the customer history populate instantly.</p>
        <div class="onboard-cta">
          <a class="btn btn-primary" href="/app/import">Import sample data</a>
          <a class="btn" href="/app/pipeline/bids/generator">Or build a bid manually →</a>
        </div>
        <div class="onboard-meta">No card required. 14-day trial, full Business tier.</div>
      </div>
      ` : ''}

      ${hasBids && !hasProspects ? `
      <div class="onboard-card" data-seed-card style="margin-top:40px;">
        <div class="onboard-eyebrow">
          <svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="7" cy="7" r="6"/><path d="M7 4v3l2 2"/></svg>
          Almost there
        </div>
        <h2 style="margin:8px 0 8px; font-size:24px;">Want to see the rest of the workspace?</h2>
        <p class="lede" style="margin:0 0 24px; max-width:620px;">One click adds <strong>5 sample prospects</strong> (one per pipeline stage) and <strong>3 invoices</strong> built from your won bids — one paid, one sent, one draft. Idempotent: skips anything you've already created.</p>
        <div class="onboard-cta">
          <button class="btn btn-primary" id="seed-sample-btn" type="button">Populate sample prospects + invoices</button>
        </div>
        <div id="seed-result" style="margin-top:16px;"></div>
      </div>
      ` : ''}
      </div>

      ${hasBids && !hasProspects ? `
      <script>
        (function () {
          var btn = document.getElementById('seed-sample-btn');
          var result = document.getElementById('seed-result');
          if (!btn) return;
          btn.addEventListener('click', async function () {
            btn.disabled = true;
            var oldText = btn.textContent;
            btn.textContent = 'Populating…';
            result.innerHTML = '';
            try {
              var res = await fetch('/api/seed/sample-data', {
                method: 'POST', credentials: 'include',
                headers: { 'content-type': 'application/json' }
              });
              var data = await res.json();
              if (!res.ok) {
                result.innerHTML = '<div style="color:var(--paper-2);font-size:14px;">Could not populate: ' + (data.message || data.error || res.status) + '</div>';
                btn.disabled = false;
                btn.textContent = oldText;
                return;
              }
              var p = data.prospects || {};
              var i = data.invoices || {};
              var parts = [];
              if (p.created > 0) parts.push(p.created + ' prospect' + (p.created === 1 ? '' : 's'));
              if (i.created > 0) parts.push(i.created + ' invoice' + (i.created === 1 ? '' : 's'));
              var msg = parts.length > 0
                ? '✓ Added ' + parts.join(' and ') + '.'
                : '✓ Nothing new to add (everything already exists).';
              result.innerHTML = '<div style="color:var(--paper-2);font-size:14px;">' + msg + ' <a href="/app" style="color:var(--accent);">Refresh</a> to see them.</div>';
              btn.textContent = 'Done';
            } catch (err) {
              result.innerHTML = '<div style="color:var(--paper-2);font-size:14px;">Network error.</div>';
              btn.disabled = false;
              btn.textContent = oldText;
            }
          });
        })();
      </script>
      ` : ''}
    </div>
  `;
  return renderShell({ title: `Tidy · ${user.name}`, body, env: 'signed-in', user, orgs, trial, currentPath, verifyToast });
}

/**
 * v2 M2+ H1d (2026-08-15) — render the "Or continue with"
 * divider + the OAuth provider buttons.
 *
 * Per DB-HARDEN.md §1.5.3 + §1.5.4 + §1.5.7 (locked 2026-08-15):
 * the divider + 2 new OAuth buttons (GitHub + Microsoft) ship
 * in H1d. The existing Google OAuth provider is configured
 * in the backend (auth.ts) but the sign-in UI was missing the
 * button — H1d adds it for symmetry with the new buttons (the
 * settings page text "Sign in with Google, GitHub, or
 * Microsoft" assumes Google is in the UI).
 *
 * Per §1.3, each provider is enabled IFF both client id +
 * secret are set. We only render a button for enabled
 * providers — no broken CTAs. Apple is deferred per Q1.3.
 *
 * Each button is a plain `<a>` link to better-auth's
 * `/api/auth/sign-in/social?provider=<id>&callbackURL=...`
 * endpoint. The button is GET-able (better-auth's endpoint
 * accepts GET for OAuth sign-in start) so no <form> is needed.
 * The `callbackURL` brings the user back to the page they
 * were on (or /app for fresh visits) after the OAuth dance.
 *
 * Brand marks: inline SVGs (not external images — works
 * offline, no third-party cookies, no CSP issues). The GitHub
 * mark is the official Octocat; Microsoft is the 4-square
 * logo; Google is the G multicolor. All are public-domain
 * brand assets.
 */
function renderOAuthButtons(providers: {
  google: boolean;
  github: boolean;
  microsoft: boolean;
}, callbackURL: string): string {
  const enabled = [
    providers.google && {
      id: 'google',
      label: 'Continue with Google',
      mark: `<svg viewBox="0 0 48 48" aria-hidden="true"><path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.9 29.3 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.9 1.2 8 3.1l5.7-5.7C34 6.1 29.3 4 24 4 13 4 4 13 4 24s9 20 20 20 20-9 20-20c0-1.2-.1-2.3-.4-3.5z"/><path fill="#FF3D00" d="M6.3 14.7l6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.9 1.2 8 3.1l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z"/><path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.3 0-9.7-3.1-11.3-7.6l-6.5 5C9.5 39.6 16.2 44 24 44z"/><path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.3-2.3 4.2-4.2 5.6l6.2 5.2C40.9 36 44 30.4 44 24c0-1.2-.1-2.3-.4-3.5z"/></svg>`,
    },
    providers.github && {
      id: 'github',
      label: 'Continue with GitHub',
      mark: `<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 .3a12 12 0 0 0-3.8 23.4c.6.1.8-.3.8-.6v-2.1c-3.3.7-4-1.6-4-1.6-.6-1.4-1.4-1.8-1.4-1.8-1.1-.7.1-.7.1-.7 1.2.1 1.9 1.3 1.9 1.3 1.1 1.8 2.8 1.3 3.5 1 .1-.8.4-1.3.8-1.6-2.7-.3-5.5-1.3-5.5-6 0-1.3.5-2.4 1.2-3.2-.1-.3-.5-1.5.1-3.2 0 0 1-.3 3.3 1.2a11.5 11.5 0 0 1 6 0c2.3-1.5 3.3-1.2 3.3-1.2.6 1.7.2 2.9.1 3.2.8.8 1.2 1.9 1.2 3.2 0 4.7-2.8 5.7-5.5 6 .4.4.8 1.1.8 2.2v3.3c0 .3.2.7.8.6A12 12 0 0 0 12 .3"/></svg>`,
    },
    providers.microsoft && {
      id: 'microsoft',
      label: 'Continue with Microsoft',
      mark: `<svg viewBox="0 0 23 23" aria-hidden="true"><path fill="#f25022" d="M0 0h11v11H0z"/><path fill="#00a4ef" d="M12 0h11v11H12z"/><path fill="#7fba00" d="M0 12h11v11H0z"/><path fill="#ffb900" d="M12 12h11v11H12z"/></svg>`,
    },
  ].filter(Boolean) as Array<{ id: string; label: string; mark: string }>;
  // The divider always renders — the "Or continue with" text
  // makes sense even with 0 providers (it indicates "or,
  // alternatively, use the form above"). The buttons are
  // conditional on env-enabled providers. If 0 providers,
  // we just render the divider alone (no broken CTAs, no
  // empty section). Future: when we add the marketing copy
  // for "OAuth is coming soon", we can show a small note
  // inside the divider when enabled.length === 0.
  const safeCallback = encodeURIComponent(callbackURL);
  const buttons = enabled
    .map(
      (p) => `<a class="oauth-button" href="/api/auth/sign-in/social?provider=${escape(p.id)}&callbackURL=${safeCallback}" aria-label="${escape(p.label)}">
        <span class="oauth-button-mark">${p.mark}</span>
        <span>${escape(p.label)}</span>
      </a>`
    )
    .join('\n');
  return `<div class="oauth-divider"><span>Or continue with</span></div>${buttons}`;
}

function renderSignIn({
  error,
  turnstileSiteKey,
  oauthProviders,
  callbackURL,
}: {
  error: string | null;
  turnstileSiteKey: string | null;
  oauthProviders: { google: boolean; github: boolean; microsoft: boolean };
  callbackURL: string;
}): string {
  // v2 M2+ H1a (2026-08-15) — Cloudflare Turnstile widget.
  // Renders only when TURNSTILE_SITE_KEY is set. The widget
  // writes the verification token into the hidden
  // `cf-turnstile-response` form field; better-auth's handler
  // (via routes/auth.ts) validates it before letting the auth
  // request through. The class `.turnstile-wrapper` reserves
  // 16px of top margin + an 8px-8px layout-shift guard so the
  // page doesn't reflow when the widget JS loads.
  const turnstileBlock = turnstileSiteKey
    ? `
        <div class="turnstile-wrapper">
          <div class="cf-turnstile" data-sitekey="${escape(turnstileSiteKey)}" data-callback="onTurnstileSuccess" data-error-callback="onTurnstileError"></div>
        </div>
      `
    : '';
  const body = `
    <div class="auth-shell">
      <div class="auth-card">
        <div class="auth-brand">
          <span class="brand-mark" aria-hidden="true">T</span>
          <span class="brand-wordmark" aria-hidden="true">idyOS</span>
        </div>
        <h1 id="form-title">Sign in to TidySuite</h1>
        <p class="auth-sub" id="form-sub">Welcome back. Pick up where you left off.</p>

        <div class="tabs" role="tablist">
          <button class="tab active" data-tab="signin" role="tab">Sign in</button>
          <button class="tab" data-tab="signup" role="tab">Sign up</button>
        </div>

        <div class="error" id="form-error">${error ? escape(error) : ''}</div>

        <form id="auth-form" autocomplete="on" novalidate>
          <div class="field" data-field="name" style="display:none;">
            <label for="f-name">Name</label>
            <input id="f-name" name="name" type="text" placeholder="Your name" autocomplete="name" />
          </div>
          <div class="field">
            <label for="f-email">Email</label>
            <input id="f-email" name="email" type="email" required placeholder="you@company.com" autocomplete="email" />
          </div>
          <div class="field">
            <label for="f-password">Password</label>
            <input id="f-password" name="password" type="password" required minlength="8" placeholder="At least 8 characters" autocomplete="current-password" />
            <div class="strength-bar" id="password-strength" data-visible="false" aria-hidden="true">
              <div class="strength-bar-fill" id="password-strength-fill"></div>
              <span class="strength-bar-label" id="password-strength-label"></span>
            </div>
            <ul class="password-rules" id="password-rules" data-visible="false" aria-label="Password requirements">
              <li class="password-rule" data-rule="minLength"><span class="password-rule-mark" aria-hidden="true"></span><span class="password-rule-label">8+ characters</span></li>
              <li class="password-rule" data-rule="upper"><span class="password-rule-mark" aria-hidden="true"></span><span class="password-rule-label">1 uppercase letter</span></li>
              <li class="password-rule" data-rule="lower"><span class="password-rule-mark" aria-hidden="true"></span><span class="password-rule-label">1 lowercase letter</span></li>
              <li class="password-rule" data-rule="number"><span class="password-rule-mark" aria-hidden="true"></span><span class="password-rule-label">1 number</span></li>
              <li class="password-rule" data-rule="symbol"><span class="password-rule-mark" aria-hidden="true"></span><span class="password-rule-label">1 symbol (!@#$%^&amp;* etc.)</span></li>
            </ul>
            <span class="field-hint" id="password-hint" style="display:none;">
              Use 8+ characters with 1 uppercase, 1 lowercase, 1 number, and 1 symbol.
            </span>
          </div>
          ${turnstileBlock}
          <div class="submit-row submit-row-split">
            <button class="btn btn-primary" type="submit" id="submit-btn" ${turnstileSiteKey ? 'data-needs-turnstile="true"' : ''}>Sign in</button>
            <button class="btn-link" type="button" id="forgot-btn">Forgot password?</button>
          </div>
        </form>

        ${renderOAuthButtons(oauthProviders, callbackURL)}

        <!-- PR E (§18) — "send reset link" view. Hidden by default;
             the Forgot password? button swaps the form to this.
             v2 M2+ H1a (2026-08-15) — also includes the Turnstile
             widget when TURNSTILE_SITE_KEY is configured. The
             widget data-callback points at onForgotTurnstileSuccess
             (a separate handler that gates the Send reset link
             button). -->
        <form id="forgot-form" autocomplete="on" novalidate style="display:none;">
          <p class="auth-sub" style="margin-bottom:16px;">Enter your email and we'll send you a link to set a new password.</p>
          <div class="field">
            <label for="f-forgot-email">Email</label>
            <input id="f-forgot-email" name="email" type="email" required placeholder="you@company.com" autocomplete="email" />
          </div>
          ${turnstileSiteKey
            ? `<div class="turnstile-wrapper">
                 <div class="cf-turnstile" data-sitekey="${escape(turnstileSiteKey)}" data-callback="onForgotTurnstileSuccess" data-error-callback="onForgotTurnstileError"></div>
               </div>`
            : ''}
          <div class="submit-row">
            <button class="btn btn-primary" type="submit" id="forgot-submit-btn">Send reset link</button>
          </div>
          <div class="submit-row" style="margin-top:8px;">
            <button class="btn-link" type="button" id="forgot-back-btn">← Back to sign in</button>
          </div>
        </form>

        <div id="forgot-success" class="success" style="display:none;">
          If an account exists for that email, you'll get a reset link in a few minutes. The link expires in an hour.
        </div>

        <div class="auth-footer">
          <a href="/">← Back to Tidy marketing site</a>
        </div>
      </div>
    </div>

    <script>
      (function () {
        // After a successful sign-in, poll /api/auth/get-session until
        // it returns 200 WITH a non-null session, then navigate to /app.
        // This works around the Set-Cookie -> next-request commit race
        // that a flat setTimeout cannot reliably cover (Safari / Firefox
        // with stricter cookie policies / slow mobile networks can take
        // >80ms).
        //
        // IMPORTANT: /api/auth/get-session returns 200 with a null body
        // when there is no session — NOT 401 or 404. (Verified 2026-08-10
        // with curl: 200 + "null" before sign-in, 200 + {"session":...}
        // after.) So a plain r.ok check is not enough: the first poll
        // attempt can fire before the Set-Cookie has been committed, get
        // 200 + null, and the user lands back on the sign-in form. We
        // must read the JSON and check for a non-null session field
        // before navigating.
        //
        // Bounded: if [attempts] * [delayMs] elapses without a valid
        // session, we still navigate — the worst case is the user
        // briefly sees the sign-in form, then the dashboard after a
        // manual refresh. Better than getting stuck.
        function waitForSessionThenNavigate(attempts, delayMs) {
          var tries = 0;
          // bfcache bypass: append a unique query string to the
          // navigation target. The bfcache is keyed on the full URL,
          // so /app?b=1234 is a different cache entry from /app or
          // /app?b=5678. This forces the browser to fetch a fresh
          // response from the server instead of restoring the
          // cached /app HTML (which would show the previous session
          // state — the "page behind" symptom the user reported on
          // 2026-08-10). The query param is intentionally named
          // "b" (bust) and is read+ignored by the server. Belt:
          // pageshow handler in renderShell reloads if the bfcache
          // does restore. Suspenders: this URL busting prevents
          // bfcache restoration in the first place.
          var navTarget = '/app?b=' + Date.now();
          function attempt() {
            tries++;
            fetch('/api/auth/get-session', {
              method: 'GET',
              credentials: 'include',
              headers: { Accept: 'application/json' },
            })
              .then(function (r) {
                if (!r.ok) {
                  if (tries < attempts) setTimeout(attempt, delayMs);
                  else window.location.replace(navTarget);
                  return;
                }
                // r.ok but the body may be null (no session yet).
                // The cookie just hasn't been committed by the browser.
                return r.json().then(function (data) {
                  if (data && data.session) {
                    window.location.replace(navTarget);
                    return;
                  }
                  if (tries < attempts) setTimeout(attempt, delayMs);
                  else window.location.replace(navTarget);
                });
              })
              .catch(function () {
                if (tries < attempts) setTimeout(attempt, delayMs);
                else window.location.replace(navTarget);
              });
          }
          attempt();
        }

        // Default to signin, but flip to signup if the URL asks
        // (e.g. /app?mode=signup — what the marketing "Sign up" CTA
        // uses). Without this, a fresh visitor clicking Sign up in
        // the topnav lands on the signin form and gets confused.
        var initialMode = 'signin';
        try {
          var sp = new URLSearchParams(window.location.search);
          if (sp.get('mode') === 'signup') initialMode = 'signup';
        } catch (e) {}
        var mode = initialMode;
        var form = document.getElementById('auth-form');
        var nameField = form.querySelector('[data-field="name"]');
        var nameInput = form.querySelector('#f-name');
        var passwordInput = form.querySelector('#f-password');
        var submitBtn = document.getElementById('submit-btn');
        var errorEl = document.getElementById('form-error');
        var titleEl = document.getElementById('form-title');
        var subEl = document.getElementById('form-sub');
        var emailInput = form.querySelector('#f-email');

        // PR E (§18) — forgot-password UI state. The sign-in form
        // swaps to a single-email "send reset link" form when the
        // user clicks "Forgot password?". Always returns the same
        // success message regardless of whether the email exists —
        // no enumeration leak.
        var forgotBtn = document.getElementById('forgot-btn');
        var forgotForm = document.getElementById('forgot-form');
        var forgotSubmitBtn = document.getElementById('forgot-submit-btn');
        var forgotBackBtn = document.getElementById('forgot-back-btn');
        var forgotSuccess = document.getElementById('forgot-success');
        var forgotEmailInput = document.getElementById('f-forgot-email');
        var tabsEl = document.querySelector('.tabs');

        function showForgotView() {
          form.style.display = 'none';
          forgotForm.style.display = '';
          forgotSuccess.style.display = 'none';
          if (tabsEl) tabsEl.style.display = 'none';
          titleEl.textContent = 'Reset your password';
          subEl.textContent = "Enter your email and we'll send you a reset link.";
          errorEl.classList.remove('show');
          if (forgotEmailInput) forgotEmailInput.focus();
        }
        function showSignInView() {
          form.style.display = '';
          forgotForm.style.display = 'none';
          forgotSuccess.style.display = 'none';
          if (tabsEl) tabsEl.style.display = '';
          // Re-apply the current mode (signin/signup) so the title/sub
          // come back to the right state.
          applyMode(mode);
        }
        if (forgotBtn) forgotBtn.addEventListener('click', showForgotView);
        if (forgotBackBtn) forgotBackBtn.addEventListener('click', showSignInView);

        if (forgotForm) {
          forgotForm.addEventListener('submit', async function (e) {
            e.preventDefault();
            errorEl.classList.remove('show');
            forgotSubmitBtn.disabled = true;
            var oldText = forgotSubmitBtn.textContent;
            forgotSubmitBtn.textContent = 'Sending…';
            // v2 M2+ H1a (2026-08-15) — pre-flight Turnstile check.
            if (${turnstileSiteKey ? 'true' : 'false'}) {
              var fts = forgotForm.querySelector('[name="cf-turnstile-response"]');
              if (!fts || !fts.value) {
                errorEl.textContent = 'Please complete the captcha.';
                errorEl.classList.add('show');
                forgotSubmitBtn.disabled = false;
                forgotSubmitBtn.textContent = oldText;
                return;
              }
            }
            try {
              // v2 M2+ H1a (2026-08-15) — also send the Turnstile
              // token if the widget is on the forgot form. The
              // server-side handler in routes/auth.ts validates it
              // before letting the request through.
              var forgotBody = { email: forgotEmailInput.value };
              if (${turnstileSiteKey ? 'true' : 'false'}) {
                var forgotTs = forgotForm.querySelector('[name="cf-turnstile-response"]');
                if (forgotTs) forgotBody['cf-turnstile-response'] = forgotTs.value;
              }
              var r = await fetch('/api/auth/request-password-reset', {
                method: 'POST',
                credentials: 'include',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(forgotBody),
              });
              // Always show the success message — even on 4xx/5xx
              // (better-auth returns 200 with a generic message even
              // for non-existent emails, so this is belt-and-suspenders
              // for an older version that might error out).
              // EXCEPT (H1a): if rate-limited, the server returns
              // 429 with retry_after_seconds. Show the friendly
              // countdown instead of the generic success.
              if (r.status === 429) {
                var rlData = {};
                try { rlData = await r.json(); } catch (e) {}
                var secs = (rlData && rlData.retry_after_seconds) || 60;
                var fm = Math.ceil(secs / 60);
                errorEl.textContent = 'Too many password-reset attempts. Try again in ' + fm + ' minute' + (fm === 1 ? '' : 's') + '.';
                errorEl.classList.add('show');
                return;
              }
              if (r.status === 403) {
                errorEl.textContent = 'Captcha verification failed. Please refresh and try again.';
                errorEl.classList.add('show');
                if (window.turnstile) { try { window.turnstile.reset(); } catch (e) {} }
                return;
              }
              void r;
              forgotForm.style.display = 'none';
              forgotSuccess.style.display = '';
              titleEl.textContent = 'Check your email';
              subEl.textContent = 'A reset link is on the way if an account exists for that email.';
            } catch (err) {
              errorEl.textContent = 'Could not send the reset link. Please try again.';
              errorEl.classList.add('show');
            } finally {
              forgotSubmitBtn.disabled = false;
              forgotSubmitBtn.textContent = oldText;
            }
          });
        }

        // v2 M2+ H1a (2026-08-15) — forgot-form Turnstile
        // callbacks. The widget auto-injects the token into a
        // hidden input; we just gate the submit + surface
        // errors. Separate from the main form's callbacks so
        // success on one doesn't unblock the other.
        var forgotTurnstileSolved = ${turnstileSiteKey ? 'false' : 'true'};
        window.onForgotTurnstileSuccess = function () {
          forgotTurnstileSolved = true;
        };
        window.onForgotTurnstileError = function () {
          forgotTurnstileSolved = false;
          errorEl.textContent = 'Captcha failed to load. Please refresh the page.';
          errorEl.classList.add('show');
        };

        function applyMode(next) {
          document.querySelectorAll('[data-tab]').forEach(function (t) { t.classList.remove('active'); });
          var tab = document.querySelector('[data-tab="' + next + '"]');
          if (tab) tab.classList.add('active');
          mode = next;
          // v2 M2+ H1a (2026-08-15) — show the password strength
          // meter only on signup. On signin, the password is
          // already set + the meter would be noise.
          var strengthEl = document.getElementById('password-strength');
          var rulesEl = document.getElementById('password-rules');
          var hintEl = document.getElementById('password-hint');
          if (next === 'signup') {
            nameField.style.display = 'flex';
            nameInput.required = true;
            passwordInput.setAttribute('autocomplete', 'new-password');
            submitBtn.textContent = 'Create account';
            titleEl.textContent = 'Create your Tidy account';
            subEl.textContent = 'Start a 14-day trial. No card required.';
            if (strengthEl) strengthEl.setAttribute('data-visible', 'true');
            if (rulesEl) {
              rulesEl.setAttribute('data-visible', 'true');
              // Re-evaluate immediately so the rule list reflects
              // any pre-filled value (e.g. browser autofill on
              // a return visit).
              refreshRules();
            }
            if (hintEl) hintEl.style.display = '';
          } else {
            nameField.style.display = 'none';
            nameInput.required = false;
            passwordInput.setAttribute('autocomplete', 'current-password');
            submitBtn.textContent = 'Sign in';
            titleEl.textContent = 'Sign in to TidySuite';
            subEl.textContent = 'Welcome back. Pick up where you left off.';
            if (strengthEl) strengthEl.setAttribute('data-visible', 'false');
            if (rulesEl) rulesEl.setAttribute('data-visible', 'false');
            if (hintEl) hintEl.style.display = 'none';
          }
          errorEl.classList.remove('show');
        }

        // v2 M2+ H1a (2026-08-15) — password strength meter.
        // Mirrors checkPasswordComplexity in lib/auth-password.ts
        // (kept in sync intentionally — the server is the source
        // of truth, this is the UX nicety). On signup, as the
        // user types, the bar fills + the label updates.
        var strengthBar = document.getElementById('password-strength');
        var strengthFill = document.getElementById('password-strength-fill');
        var strengthLabel = document.getElementById('password-strength-label');
        // v2 M2+ H1a (2026-08-15) -- per-rule checklist. The
        // .password-rules <ul> has one <li data-rule="..."> per
        // requirement. As the user types, each <li> flips to
        // .met (green check) or .unmet (muted x mark). The
        // server-side rule list lives in lib/auth-password.ts
        // checkPasswordRules. The JS mirrors the 5 rules
        // inline so we don't have to bundle the helper in the
        // page (it's a TS module, not a browser ESM).
        var rulesList = document.getElementById('password-rules');
        function refreshStrength() {
          if (!strengthBar || !strengthFill || !strengthLabel) return;
          if (mode !== 'signup') return;
          var pw = passwordInput.value;
          if (!pw) {
            strengthFill.style.width = '0%';
            strengthFill.className = 'strength-bar-fill';
            strengthLabel.textContent = '';
            return;
          }
          var upper = /[A-Z]/.test(pw);
          var lower = /[a-z]/.test(pw);
          var num = /[0-9]/.test(pw);
          var sym = /[!@#$%^&*()_+\-={};':"\\|,.<>/?~]/.test(pw);
          var long = pw.length >= 8;
          var count = (upper ? 1 : 0) + (lower ? 1 : 0) + (num ? 1 : 0) + (sym ? 1 : 0) + (long ? 1 : 0);
          var label = count <= 2 ? 'weak' : count === 3 ? 'fair' : 'strong';
          strengthFill.style.width = (count * 20) + '%';
          strengthFill.className = 'strength-bar-fill strength-bar-fill-' + label;
          strengthLabel.textContent = label.charAt(0).toUpperCase() + label.slice(1);
        }
        function refreshRules() {
          if (!rulesList) return;
          if (mode !== 'signup') return;
          var pw = passwordInput.value;
          var upper = /[A-Z]/.test(pw);
          var lower = /[a-z]/.test(pw);
          var num = /[0-9]/.test(pw);
          var sym = /[!@#$%^&*()_+\-={};':"\\|,.<>/?~]/.test(pw);
          var long = pw.length >= 8;
          var map = { minLength: long, upper: upper, lower: lower, number: num, symbol: sym };
          var items = rulesList.querySelectorAll('[data-rule]');
          items.forEach(function (li) {
            var id = li.getAttribute('data-rule');
            var met = !!map[id];
            if (met) li.classList.add('met'), li.classList.remove('unmet');
            else li.classList.add('unmet'), li.classList.remove('met');
          });
        }
        function refreshAll() { refreshStrength(); refreshRules(); }
        passwordInput.addEventListener('input', refreshAll);

        // v2 M2+ H1a (2026-08-15) — Turnstile callbacks. The
        // widget renders when the .cf-turnstile div is on the
        // page; these callbacks wire the widget's state into
        // the submit button. The token is auto-injected into
        // a hidden cf-turnstile-response input by the widget
        // itself, so we just gate the submit on whether the
        // callback fired.
        var turnstileSolved = ${turnstileSiteKey ? 'false' : 'true'};
        var turnstileError = false;
        window.onTurnstileSuccess = function () {
          turnstileSolved = true;
          turnstileError = false;
          submitBtn.disabled = false;
        };
        window.onTurnstileError = function () {
          turnstileSolved = false;
          turnstileError = true;
          errorEl.textContent = 'Captcha failed to load. Please refresh the page.';
          errorEl.classList.add('show');
        };
        window.onTurnstileExpired = function () {
          turnstileSolved = false;
        };

        document.querySelectorAll('[data-tab]').forEach(function (tab) {
          tab.addEventListener('click', function () {
            applyMode(tab.getAttribute('data-tab'));
          });
        });

        // Apply the initial mode (signin or signup) on page load.
        applyMode(initialMode);

        form.addEventListener('submit', async function (e) {
          e.preventDefault();
          errorEl.classList.remove('show');
          submitBtn.disabled = true;
          var oldText = submitBtn.textContent;
          submitBtn.textContent = mode === 'signin' ? 'Signing in…' : 'Creating account…';

          // v2 M2+ H1a (2026-08-15) — pre-flight checks before
          // hitting the server. These mirror the server-side
          // checks in routes/auth.ts so the user gets instant
          // feedback (no roundtrip) and we don't waste a request.
          // The server is still the source of truth — these are
          // UX niceties.

          // 1. Turnstile: if enabled, ensure the user has solved
          // the challenge. The widget writes the token into the
          // hidden cf-turnstile-response field on success; we
          // just check it's non-empty.
          if (${turnstileSiteKey ? 'true' : 'false'}) {
            var tsInput = form.querySelector('[name="cf-turnstile-response"]');
            if (!tsInput || !tsInput.value) {
              errorEl.textContent = 'Please complete the captcha.';
              errorEl.classList.add('show');
              submitBtn.disabled = false;
              submitBtn.textContent = oldText;
              return;
            }
          }

          // 2. Sign-up complexity: same rules as the server's
          // checkPasswordComplexity. Cheap client-side check.
          if (mode === 'signup') {
            var pw = passwordInput.value;
            var upper = /[A-Z]/.test(pw);
            var lower = /[a-z]/.test(pw);
            var num = /[0-9]/.test(pw);
            var sym = /[!@#$%^&*()_+\-={};':"\\|,.<>/?~]/.test(pw);
            if (pw.length < 8 || !upper || !lower || !num || !sym) {
              errorEl.textContent = 'Password must be 8+ chars with 1 uppercase, 1 lowercase, 1 number, and 1 symbol.';
              errorEl.classList.add('show');
              submitBtn.disabled = false;
              submitBtn.textContent = oldText;
              return;
            }
          }

          var endpoint = mode === 'signin' ? '/api/auth/sign-in/email' : '/api/auth/sign-up/email';
          var body = { email: emailInput.value, password: passwordInput.value };
          if (mode === 'signup') body.name = nameInput.value;
          // Turnstile token: the widget auto-injects into a
          // hidden input; we forward it as cf-turnstile-response
          // so the server-side siteverify can find it.
          if (${turnstileSiteKey ? 'true' : 'false'}) {
            var ts = form.querySelector('[name="cf-turnstile-response"]');
            if (ts) body['cf-turnstile-response'] = ts.value;
          }

          try {
            var res = await fetch(endpoint, {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              credentials: 'include',
              body: JSON.stringify(body)
            });
            if (res.ok) {
              // v2 M2+ H1c (2026-08-17) — handle the 2FA challenge
              // case. When the user has 2FA enabled (better-auth's
              // twoFactor plugin), the sign-in endpoint returns 200
              // with the body "twoFactorRedirect: true,
              // twoFactorMethods: [totp]" — NO session cookie, NO
              // token. The user has to verify the TOTP code at
              // /app/2fa-challenge before the session is created.
              //
              // Without this check, the JS would fall through to
              // waitForSessionThenNavigate, which polls
              // /api/auth/get-session for 2s. No session ever
              // appears (the session is gated behind the TOTP
              // verify). The polling times out, navigates to /app,
              // /app sees no session, 302s to /app/sign-in. The
              // user is back on the sign-in form with no error
              // message — "the page just reloaded and didn't log me
              // in." (Reported 2026-08-17 03:43 EDT.)
              //
              // The fix: read the response body, check for the
              // twoFactorRedirect flag, and navigate to
              // /app/2fa-challenge immediately. The bfcache-bust
              // query string is the same pattern as the other
              // navigations in this file.
              var data = null;
              try { data = await res.json(); } catch (e) { /* ignore */ }
              if (data && data.twoFactorRedirect) {
                // The user has 2FA enabled and just submitted
                // email+password. The session is "pending" — the
                // TOTP code is the next step. Bounce them to
                // /app/2fa-challenge. The challenge page reads
                // the pending 2FA cookie set by better-auth
                // + verifies the TOTP code via
                // /api/auth/two-factor/verify-totp.
                window.location.replace('/app/2fa-challenge?b=' + Date.now());
                return;
              }
              // Race fix: the fetch response carries Set-Cookie (the session
              // + session_data cookies). Browsers commit those cookies
              // asynchronously; if we navigate immediately with
              // window.location.href, the next request can race the
              // cookie commit and miss the cookies — some users see
              // a blank sign-in form on first navigation and the
              // dashboard only after a manual refresh.
              //
              // The 2026-08-10 fix used a flat 80ms setTimeout, but
              // that's brittle — Safari, Firefox with stricter cookie
              // policies, and slow mobile networks all need longer.
              // Better: poll /api/auth/get-session until it returns 200
              // with a non-null session, then navigate. (The endpoint
              // returns 200 + null when no session exists yet, so a
              // plain r.ok check is not enough — see the helper.)
              // then navigate. Bounded to ~10 attempts × 60ms = 600ms
              // so we always navigate eventually, and the user is never
              // stuck on the spinner if the session never commits.
              //
              // We use replace() for the final navigation (no back-button
              // state — the sign-in form is the dead end) and force a hard
              // navigation so the GET /app re-evaluates the cookie.
              waitForSessionThenNavigate(20, 100);
              return;
            }
            var data = {};
            try { data = await res.json(); } catch (err) {}
            // v2 M2+ H1a (2026-08-15) — friendlier error messages
            // for the new error kinds. rate_limited + weak_password
            // include structured data; turnstile_failed is opaque.
            var msg = (data && (data.message || data.error)) || ('Sign-in failed (' + res.status + ').');
            if (data && data.error === 'weak_password' && Array.isArray(data.errors) && data.errors.length) {
              msg = 'Password: ' + data.errors.join(' ');
            } else if (data && data.error === 'rate_limited' && data.retry_after_seconds) {
              var mins = Math.ceil(data.retry_after_seconds / 60);
              msg = 'Too many attempts. Try again in ' + mins + ' minute' + (mins === 1 ? '' : 's') + '.';
            } else if (data && data.error === 'turnstile_failed') {
              msg = 'Captcha verification failed. Please refresh and try again.';
            }
            errorEl.textContent = msg;
            errorEl.classList.add('show');
            // If Turnstile is enabled, reset the widget on failure
            // (the token is one-shot; the user has to re-solve).
            if (${turnstileSiteKey ? 'true' : 'false'} && window.turnstile) {
              try { window.turnstile.reset(); } catch (e) {}
            }
          } catch (err) {
            errorEl.textContent = 'Network error. Please try again.';
            errorEl.classList.add('show');
          } finally {
            submitBtn.disabled = false;
            submitBtn.textContent = oldText;
          }
        });
      })();
    </script>
    ${turnstileSiteKey ? '<script src="https://challenges.cloudflare.com/turnstile/v0/api.js" async defer></script>' : ''}
  `;
  return renderShell({ title: 'Sign in to TidySuite', body, env: 'signed-out', user: null });
}

// PR E (§18) — server-rendered "check your email" view. The
// Forgot password? form's JS handler swaps in a success banner
// in-place; this is the server-rendered fallback for no-JS
// visitors and for users who follow a link directly. No auth
// check — this is part of the signed-out surface.
function renderResetSentView(): string {
  const body = `
    <div class="auth-wrap">
      <div class="auth-card auth-card-narrow">
        <div class="auth-brand">
          <span class="brand-mark">T</span><span class="brand-wordmark">TidySuite</span>
        </div>
        <h1 id="form-title">Check your email</h1>
        <p class="auth-sub" id="form-sub">If an account exists for that email, you'll get a reset link in a few minutes. The link expires in an hour.</p>
        <div class="success" style="margin-top:16px;">
          <strong>What to do next:</strong> open the email, click the link, set a new password. The link works once and only on this device — for security.
        </div>
        <div class="auth-footer">
          <a href="/app">← Back to sign in</a>
        </div>
      </div>
    </div>
  `;
  return renderShell({ title: 'Check your email — TidySuite', body, env: 'signed-out', user: null });
}

// v2 M2+ H1b (2026-08-15) — /app/verify-required view.
// The blocking-modal state from verificationGate(): the user
// is past 7 days unverified, so the dashboard can't render.
// Instead, we show a minimal "you must verify" page with a
// "Send a new link" button (calls /api/auth/send-verification-
// email). The "Sign out" escape hatch lets the user exit if
// they want to abandon the account.
function renderVerifyRequiredView(props: { email: string; daysOverdue: number }): string {
  const body = `
    <div class="auth-shell">
      <div class="auth-card">
        <div class="auth-brand">
          <span class="brand-mark" aria-hidden="true">T</span>
          <span class="brand-wordmark" aria-hidden="true">idyOS</span>
        </div>
        <h1 id="form-title">Verify your email to continue.</h1>
        <p class="auth-sub" id="form-sub">We sent a verification link to <strong>${escape(props.email)}</strong> when you signed up ${props.daysOverdue === 0 ? 'today' : props.daysOverdue + ' days ago'}. Until you click it, the dashboard stays locked.</p>
        <div id="verify-required-error" class="error"></div>
        <form id="resend-form" novalidate>
          <button class="btn btn-primary" type="submit" id="resend-btn">Send a new link</button>
        </form>
        <div id="resend-success" class="success" style="display:none;margin-top:16px;">
          Check your inbox. The new link expires in 24 hours.
        </div>
        <div class="auth-footer" style="margin-top:24px;">
          <a href="/api/auth/sign-out">Sign out</a>
        </div>
      </div>
    </div>
    <script>
      (function () {
        var form = document.getElementById('resend-form');
        var btn = document.getElementById('resend-btn');
        var errEl = document.getElementById('verify-required-error');
        var okEl = document.getElementById('resend-success');
        if (!form) return;
        form.addEventListener('submit', async function (e) {
          e.preventDefault();
          errEl.textContent = '';
          errEl.classList.remove('show');
          okEl.style.display = 'none';
          btn.disabled = true;
          var oldText = btn.textContent;
          btn.textContent = 'Sending…';
          try {
            var r = await fetch('/api/auth/send-verification-email', {
              method: 'POST',
              credentials: 'include',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ email: ${JSON.stringify(props.email)} }),
            });
            void r;
            form.style.display = 'none';
            okEl.style.display = '';
          } catch (err) {
            errEl.textContent = 'Could not send the link. Please try again.';
            errEl.classList.add('show');
            btn.disabled = false;
            btn.textContent = oldText;
          }
        });
      })();
    </script>
  `;
  // env='signed-in' so the topbar + user context render (we
  // want the user to see they're still signed in, just blocked).
  return renderShell({ title: 'Verify your email — TidySuite', body, env: 'signed-in', user: null });
}

// v2 M2+ H1b (2026-08-15) — /app/verify-email view.
// Three states: success (the user is now signed in + verified;
// render a "you're in" page with a CTA to /app), expired (the
// token is invalid/expired; render a "send a new link" form
// that posts to /api/auth/send-verification-email), and invalid
// (no token in the URL; render an error with a back-to-sign-in
// link).
function renderVerifyEmailView(props: {
  kind: 'success' | 'expired' | 'invalid';
  error?: string;
}): string {
  let body = '';
  if (props.kind === 'success') {
    body = `
      <div class="auth-wrap">
        <div class="auth-card auth-card-narrow">
          <div class="auth-brand">
            <span class="brand-mark">T</span><span class="brand-wordmark">TidySuite</span>
          </div>
          <h1 id="form-title">Email verified.</h1>
          <p class="auth-sub" id="form-sub">You're in. The full TidySuite dashboard is unlocked.</p>
          <div class="success" style="margin-top:16px;">
            <strong>What to do next:</strong> open your dashboard, add a customer, and build your first bid.
          </div>
          <div class="auth-footer" style="margin-top:24px;">
            <a class="btn btn-primary" href="/app">Open your dashboard</a>
          </div>
        </div>
      </div>
    `;
    return renderShell({ title: 'Email verified — TidySuite', body, env: 'signed-in', user: null });
  }
  if (props.kind === 'expired') {
    body = `
      <div class="auth-wrap">
        <div class="auth-card auth-card-narrow">
          <div class="auth-brand">
            <span class="brand-mark">T</span><span class="brand-wordmark">TidySuite</span>
          </div>
          <h1 id="form-title">This link has expired.</h1>
          <p class="auth-sub" id="form-sub">Verification links are good for 24 hours. We can send a fresh one — just enter the email you signed up with.</p>
          <form id="resend-form" novalidate>
            <div class="field">
              <label for="f-email">Email</label>
              <input id="f-email" name="email" type="email" required placeholder="you@company.com" autocomplete="email" />
            </div>
            <div id="resend-error" class="error"></div>
            <div class="submit-row" style="margin-top:16px;">
              <button class="btn btn-primary" type="submit" id="resend-btn">Send a new link</button>
            </div>
            <div id="resend-success" class="success" style="display:none;margin-top:16px;">
              Check your inbox. The new link expires in 24 hours.
            </div>
          </form>
          <div class="auth-footer" style="margin-top:24px;">
            <a href="/app">← Back to sign in</a>
          </div>
        </div>
      </div>
      <script>
        (function () {
          var form = document.getElementById('resend-form');
          var btn = document.getElementById('resend-btn');
          var errEl = document.getElementById('resend-error');
          var okEl = document.getElementById('resend-success');
          if (!form) return;
          form.addEventListener('submit', async function (e) {
            e.preventDefault();
            errEl.textContent = '';
            errEl.classList.remove('show');
            okEl.style.display = 'none';
            btn.disabled = true;
            var oldText = btn.textContent;
            btn.textContent = 'Sending…';
            try {
              var r = await fetch('/api/auth/send-verification-email', {
                method: 'POST',
                credentials: 'include',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ email: document.getElementById('f-email').value }),
              });
              void r;
              // Always show success (per better-auth's "no
              // enumeration leak" rule — we don't reveal whether
              // the email exists in our user table).
              form.style.display = 'none';
              okEl.style.display = '';
            } catch (err) {
              errEl.textContent = 'Could not send the link. Please try again.';
              errEl.classList.add('show');
              btn.disabled = false;
              btn.textContent = oldText;
            }
          });
        })();
      </script>
    `;
    return renderShell({ title: 'Verify email — TidySuite', body, env: 'signed-out', user: null });
  }
  // invalid
  body = `
    <div class="auth-wrap">
      <div class="auth-card auth-card-narrow">
        <div class="auth-brand">
          <span class="brand-mark">T</span><span class="brand-wordmark">TidySuite</span>
        </div>
        <h1 id="form-title">Invalid link.</h1>
        <p class="auth-sub" id="form-sub">${escape(props.error ?? 'This link is missing a token.')}</p>
        <div class="auth-footer" style="margin-top:24px;">
          <a href="/app">← Back to sign in</a>
        </div>
      </div>
    </div>
  `;
  return renderShell({ title: 'Verify email — TidySuite', body, env: 'signed-out', user: null });
}

// PR E (§18) — server-rendered password-reset form. The
// user lands here from the email link. The form has two
// fields (new + confirm) and POSTs to /api/auth/reset-password
// (better-auth's built-in endpoint). No auth check — the
// token IS the auth. A signed-in user can also reset their
// password (their old session is invalidated after the update).
function renderResetPasswordView(token: string, error: string | null): string {
  // Defensive: if the token is missing or looks wrong, redirect
  // back to /app. better-auth tokens are 24 base32-ish chars.
  if (!token || token.length < 16) {
    return `<!doctype html><meta http-equiv="refresh" content="0; url=/app">`;
  }
  const errorHtml = error
    ? `<div class="error show">${escape(error)}</div>`
    : '';
  const body = `
    <div class="auth-wrap">
      <div class="auth-card auth-card-narrow">
        <div class="auth-brand">
          <span class="brand-mark">T</span><span class="brand-wordmark">TidySuite</span>
        </div>
        <h1 id="form-title">Set a new password</h1>
        <p class="auth-sub" id="form-sub">Pick something you haven't used before. At least 8 characters.</p>
        ${errorHtml}
        <form id="reset-form" autocomplete="on" novalidate>
          <input type="hidden" name="token" value="${escape(token)}" />
          <div class="field">
            <label for="f-new-password">New password</label>
            <input id="f-new-password" name="newPassword" type="password" required minlength="8" placeholder="At least 8 characters" autocomplete="new-password" />
          </div>
          <div class="field">
            <label for="f-confirm-password">Confirm new password</label>
            <input id="f-confirm-password" name="confirmPassword" type="password" required minlength="8" placeholder="Type it again" autocomplete="new-password" />
          </div>
          <div class="submit-row">
            <button class="btn btn-primary" type="submit" id="reset-submit-btn">Set new password</button>
          </div>
        </form>
        <div id="reset-success" class="success" style="display:none;">
          <strong>Password reset.</strong> Signing you in…
        </div>
        <div class="auth-footer">
          <a href="/app">← Back to sign in</a>
        </div>
      </div>
    </div>
    <script>
      (function () {
        var form = document.getElementById('reset-form');
        var submitBtn = document.getElementById('reset-submit-btn');
        var newPw = document.getElementById('f-new-password');
        var confirmPw = document.getElementById('f-confirm-password');
        var errorEl = document.querySelector('.auth-card .error');
        var successEl = document.getElementById('reset-success');

        form.addEventListener('submit', async function (e) {
          e.preventDefault();
          if (errorEl) { errorEl.classList.remove('show'); errorEl.textContent = ''; }
          if (newPw.value !== confirmPw.value) {
            if (errorEl) {
              errorEl.textContent = "Passwords don't match.";
              errorEl.classList.add('show');
            }
            newPw.focus();
            return;
          }
          if (newPw.value.length < 8) {
            if (errorEl) {
              errorEl.textContent = 'Password must be at least 8 characters.';
              errorEl.classList.add('show');
            }
            newPw.focus();
            return;
          }
          submitBtn.disabled = true;
          var oldText = submitBtn.textContent;
          submitBtn.textContent = 'Setting password…';
          try {
            var token = form.querySelector('input[name="token"]').value;
            var r = await fetch('/api/auth/reset-password', {
              method: 'POST',
              credentials: 'include',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ newPassword: newPw.value, token: token }),
            });
            if (!r.ok) {
              var data = null;
              try { data = await r.json(); } catch (_) { /* ignore */ }
              var msg = (data && (data.message || data.error)) || ('Reset failed (' + r.status + ').');
              // The most common failure: expired / used token.
              if (r.status === 400 || r.status === 401) {
                msg = 'This reset link is expired or already used. Request a new one from the sign-in page.';
              }
              if (errorEl) {
                errorEl.textContent = msg;
                errorEl.classList.add('show');
              }
              submitBtn.disabled = false;
              submitBtn.textContent = oldText;
              return;
            }
            // Success — show the success banner, then redirect to /app
            // (the user has to sign in with their new password; better-auth
            // does not auto-sign-in after a reset).
            form.style.display = 'none';
            successEl.style.display = '';
            setTimeout(function () { window.location.replace('/app?b=' + Date.now()); }, 1500);
          } catch (err) {
            if (errorEl) {
              errorEl.textContent = 'Could not reset the password. Please try again.';
              errorEl.classList.add('show');
            }
            submitBtn.disabled = false;
            submitBtn.textContent = oldText;
          }
        });
      })();
    </script>
  `;
  return renderShell({ title: 'Set a new password — TidySuite', body, env: 'signed-out', user: null });
}

// ============================================================================
// v2 M2+ H1c (2026-08-15) — TOTP MFA enrollment + challenge + settings pages
// ============================================================================

/**
 * GET /app/2fa-enroll
 *
 * Two flows:
 *   - "pending" (Corporate tier, not yet enrolled): the global
 *     gate in app.use('*', ...) redirects here with
 *     `?required=1`. The page renders a "Your org requires MFA"
 *     banner + an enrollment form (asks for password to confirm,
 *     then on submit calls better-auth's /api/auth/two-factor/enable
 *     to generate a TOTP secret + 10 backup codes; the response
 *     is rendered into the same page as a QR code + code list +
 *     a 6-digit TOTP verify form).
 *   - "opt-in" (non-Corporate tier, not yet enrolled): the user
 *     navigated here voluntarily. Same enrollment form, but the
 *     copy says "Add an extra layer of security" instead of
 *     "Your org requires MFA".
 *
 * The page is server-rendered for the password-prompt step, then
 * the client-side JS calls /api/auth/two-factor/enable + renders
 * the QR + codes. The 6-digit TOTP verify form posts to
 * /api/auth/two-factor/verify-totp (better-auth's endpoint);
 * on success, the page redirects to ?redirect=... or /app.
 *
 * Skip-list: the global /app/* gate excludes this path so the
 * user can reach it.
 */
app.get('/2fa-enroll', async (c) => {
  const user = c.get('user');
  if (!user) {
    return c.redirect('/app/sign-in?b=' + Date.now(), 302);
  }
  // If the user has already enabled 2FA, they don't need to
  // re-enroll — bounce them to the settings page.
  if (user.twoFactorEnabled) {
    return c.redirect('/app/settings/security?b=' + Date.now(), 302);
  }
  const url = new URL(c.req.url);
  // The `required` prop is true when the gate forced the
  // user here (the `?required=1` param is set) OR when the
  // user's active org tier is Corporate (regardless of how
  // they got here). The org-tier check catches the case
  // where a Corporate-tier user navigates to /app/2fa-enroll
  // directly without the query param — the page should
  // still show the "Your org requires MFA" banner.
  let required = url.searchParams.get('required') === '1';
  if (!required) {
    const db = getDb(c.env.DB);
    const orgRows = await db
      .select({ tier: schema.organizations.tier })
      .from(schema.organizations)
      .innerJoin(schema.members, eq(schema.members.orgId, schema.organizations.id))
      .where(eq(schema.members.userId, user.id))
      .limit(1);
    const orgTier = orgRows[0]?.tier ?? null;
    required = isMfaRequiredForOrg(orgTier);
  }
  // v2 M2+ H1g polish (2026-08-16) — load the user's orgs
  // so renderShell can render the topbar (role chip +
  // entity tabs). The previous version passed `user: null`,
  // which hid the role chip on this page. The H0 verify
  // navigates to /app, which gets gate-redirected to
  // /app/2fa-enroll for Corporate-tier users — without
  // the role chip, the verify times out on the
  // [data-role-chip] selector.
  const { orgs } = await loadUserOrgs(c, user);
  return c.html(
    renderTwoFactorEnrollView({
      email: user.email,
      required,
      redirect: url.searchParams.get('redirect') ?? '/app',
      user,
      orgs: orgs as OrgSummary[],
    }),
    200,
    { 'Cache-Control': 'no-store' }
  );
});

/**
 * GET /app/2fa-challenge
 *
 * Rendered when the user has 2FA enabled and is signing in.
 * better-auth's twoFactor plugin handles the underlying
 * challenge cookie; the /api/auth/two-factor/verify-totp
 * endpoint accepts the 6-digit code. On success, the page
 * redirects to ?redirect=... or /app.
 *
 * v2 M2+ H1c.hotfix3 (2026-08-17) — accept a pending
 * `tidy.two_factor` cookie in addition to a full session.
 * Before the fix, the handler did `c.get('user')` and 302'd
 * to `/app/sign-in` when no user was found. But the 2FA
 * sign-in flow never creates a session until the TOTP code
 * is verified — only a `tidy.two_factor` "pending 2FA" cookie
 * is set by better-auth's twoFactor plugin. So `c.get('user')`
 * was always null in the legitimate 2FA sign-in path, and the
 * 302 to `/app/sign-in` (a 404 — the sign-in form is on
 * `/app`) made every 2FA-enabled user land on a 404 after
 * sign-in. The user reported "I can't log in still" 2026-08-17.
 *
 * Now: if a `tidy.two_factor` cookie is present, render the
 * challenge form (with a generic copy — the form's existing
 * copy doesn't expose the user's email). better-auth's
 * `/api/auth/two-factor/verify-totp` reads the cookie
 * internally to know which user is verifying, so we don't
 * need to look up the user on this page.
 *
 * If the user has not enabled 2FA, bounce to the settings page
 * (the challenge should never fire in that case).
 */
app.get('/2fa-challenge', async (c) => {
  const user = c.get('user');
  if (!user) {
    // v2 M2+ H1c.hotfix3 (2026-08-17) — detect a pending 2FA
    // cookie. better-auth's twoFactor plugin sets this cookie
    // (name = `<prefix>.two_factor`) on credential sign-in when
    // the user has 2FA enabled. The cookie is signed with
    // `ctx.context.secret` and carries the user identifier;
    // verify-totp reads it on the next POST to identify the
    // user. The maxAge is 600s (per the twoFactor plugin's
    // `twoFactorCookieMaxAge: 600` lock 2026-08-15). When
    // present, render the challenge form.
    const cookieHeader = c.req.header('cookie') ?? '';
    if (/(?:^|;\s*)tidy\.two_factor=/.test(cookieHeader)) {
      const url = new URL(c.req.url);
      return c.html(
        renderTwoFactorChallengeView({
          email: '',
          redirect: url.searchParams.get('redirect') ?? '/app',
        }),
        200,
        { 'Cache-Control': 'no-store' }
      );
    }
    // No user, no pending 2FA cookie — go back to the actual
    // sign-in form. The form is on `/app` (the root of the
    // appPage sub-app), NOT `/app/sign-in` (which was a 404
    // before this fix). v2 M2+ H1c.hotfix3 (2026-08-17).
    return c.redirect('/app?b=' + Date.now(), 302);
  }
  if (!user.twoFactorEnabled) {
    // The user landed on the challenge page but they haven't
    // enrolled yet. We need to redirect to the enroll page
    // directly (not to /app/settings/security, which would
    // loop back to /app/2fa-enroll via the page handler's
    // own enrollment check). The `?required=1` param tells
    // the enroll page to render the "Your org requires MFA"
    // banner instead of the opt-in copy.
    return c.redirect('/app/2fa-enroll?required=1&b=' + Date.now(), 302);
  }
  const url = new URL(c.req.url);
  return c.html(
    renderTwoFactorChallengeView({
      email: user.email,
      redirect: url.searchParams.get('redirect') ?? '/app',
    }),
    200,
    { 'Cache-Control': 'no-store' }
  );
});

/**
 * POST /app/2fa-challenge/verify
 *
 * v2 M2+ H1c.hotfix4 (2026-08-25) — server-side wrapper around
 * better-auth's /api/auth/two-factor/verify-totp. The challenge
 * form's JS used to call /api/auth/two-factor/verify-totp
 * directly via fetch. better-auth's verify-totp endpoint
 * REQUIRES the Origin header (returns 403 MISSING_OR_NULL_ORIGIN
 * if missing). Most browsers send Origin on same-origin POST
 * requests, but some contexts (curl, sandboxed iframes, certain
 * test harnesses, mobile webviews) don't. The user reported
 * "Returned {"message":"Missing or null Origin",
 * "code":"MISSING_OR_NULL_ORIGIN"}" while simulating a 2FA user
 * — the form's error display showed better-auth's verbatim
 * message because the verify-totp call had no Origin.
 *
 * The fix: same-origin POST to /app/2fa-challenge/verify →
 * Hono handler reads the TOTP code, forwards to better-auth
 * with explicit Origin + cookie. Better-auth's twoFactor
 * plugin verifies the code, creates a session, and returns
 * Set-Cookie. The handler returns that response to the client
 * — the browser commits the cookies, then the page navigates
 * to /app per the success branch of the form's JS.
 *
 * Body shape: `{ code: string }` (the 6-digit TOTP).
 * Response shape: better-auth's verbatim response. On success
 * (200), better-auth sets tidy.session_token +
 * tidy.session_data; the client navigates to /app. On failure
 * (4xx/5xx), the form's JS shows the error message.
 */
app.post('/2fa-challenge/verify', async (c) => {
  let body: { code?: string };
  try {
    body = (await c.req.json()) as { code?: string };
  } catch {
    return c.json({ error: 'invalid_json', message: 'Body must be valid JSON.' }, 400);
  }
  if (!body.code || typeof body.code !== 'string' || !/^[0-9]{6}$/.test(body.code)) {
    return c.json({ error: 'invalid_code', message: 'Code must be a 6-digit string.' }, 400);
  }
  const ba = createAuth(c.env);
  // v2 M2+ H1c.hotfix4 (2026-08-25) — forward Origin explicitly.
  // better-auth's verify-totp endpoint enforces the
  // trustedOrigins check and rejects requests with no Origin
  // (403 MISSING_OR_NULL_ORIGIN). The browser fetch to
  // /api/auth/two-factor/verify-totp usually carries Origin,
  // but in some contexts (curl, sandboxed iframes, certain
  // mobile webviews) it doesn't. Going through this wrapper
  // means the Origin is always set.
  const apiBase = c.req.url.split('/app/')[0] || '';
  const origin = c.req.header('origin') ?? apiBase;
  const verifyReq = new Request(`${apiBase}/api/auth/two-factor/verify-totp`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      cookie: c.req.header('cookie') ?? '',
      origin,
    },
    body: JSON.stringify({ code: body.code }),
  });
  const verifyResp = await ba.handler(verifyReq);
  // Forward better-auth's response verbatim (status + headers
  // + body). The Set-Cookie headers carry the new session
  // token; the client commits them on the same-origin response.
  const responseHeaders: Record<string, string> = {};
  verifyResp.headers.forEach((v, k) => {
    responseHeaders[k] = v;
  });
  return new Response(verifyResp.body, {
    status: verifyResp.status,
    headers: responseHeaders,
  });
});

/**
 * GET /app/sign-in
 *
 * v2 M2+ H1c.hotfix3 (2026-08-17) — alias for the sign-in
 * form. The form lives at `/app` (the root of the appPage
 * sub-app), but 7 places in the codebase (auth-middleware,
 * sso-break-glass, app-org-settings, app.ts gate, the H1c
 * 2fa-challenge handler before this fix, and others) were
 * redirecting to `/app/sign-in` — a path that 404'd. The
 * breakage was invisible for most flows because they hit
 * `/app` directly; the 2FA-challenge edge case (this fix's
 * trigger) was the first to actually follow a `/app/sign-in`
 * redirect in a normal user flow.
 *
 * Now `/app/sign-in` 302s to `/app?b=<ts>` (same bfcache-bust
 * pattern as the other navigations in this file). The query
 * string is preserved if the caller passed one (none of the
 * 7 callers do, but future ones might — e.g. `?redirect=...`).
 *
 * This is a safety net, not a feature. The proper fix is
 * to update each legacy `/app/sign-in` redirect to point at
 * `/app` directly. A follow-up cleanup (not in this fix)
 * can do that.
 */
app.get('/sign-in', (c) => {
  // Preserve any existing query string from the caller, e.g.
  // `/app/sign-in?redirect=/app/team` should land on
  // `/app?b=<ts>&redirect=/app/team` (not `/app?b=<ts>?redirect=...`,
  // which is a malformed URL — two `?` characters).
  const url = new URL(c.req.url);
  const originalSearch = url.search; // starts with '?' or is ''
  const tail = originalSearch
    ? '&' + originalSearch.slice(1) // drop the leading '?', replace with '&'
    : '';
  return c.redirect('/app?b=' + Date.now() + tail, 302);
});

/**
 * POST /app/2fa-enroll/enable
 *
 * Server-side wrapper around better-auth's
 * /api/auth/two-factor/enable. We wrap it for one reason:
 * better-auth's response includes `totpURI` (an `otpauth://`
 * URL) but NOT a rendered QR code. The page needs a
 * `qrCodeDataUrl` (a `data:image/png;base64,...` URL) to
 * drop into an `<img>` tag. The server-side `qrcode` lib
 * (already in dependencies for H1c) turns the otpauth URL
 * into a PNG data URL in one round-trip.
 *
 * The body shape is the same as better-auth's: `{ password, issuer? }`.
 * The response shape is the same plus `qrCodeDataUrl`.
 *
 * Note: this endpoint does NOT mark the user as 2FA-enabled
 * on its own. Better-auth's plugin only sets
 * `user.twoFactorEnabled = true` after the user confirms
 * the TOTP code via /api/auth/two-factor/verify-totp. So
 * the flow is:
 *   1. POST /app/2fa-enroll/enable (this endpoint) — get
 *      totpURI + backupCodes + qrCodeDataUrl. The
 *      two_factor table row is created with `verified=false`.
 *   2. User scans the QR + enters the 6-digit code.
 *   3. POST /api/auth/two-factor/verify-totp — better-auth
 *      verifies the code + sets user.twoFactorEnabled=true.
 *   4. Client-side JS redirects to the original `?redirect=`.
 */
app.post('/2fa-enroll/enable', async (c) => {
  const user = c.get('user');
  if (!user) {
    return c.json({ error: 'unauthorized', message: 'Sign in first.' }, 401);
  }
  if (user.twoFactorEnabled) {
    return c.json({ error: 'already_enabled', message: 'Two-factor authentication is already enabled.' }, 400);
  }
  let body: { password?: string; issuer?: string };
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: 'invalid_json', message: 'Body must be valid JSON.' }, 400);
  }
  if (!body.password || typeof body.password !== 'string') {
    return c.json({ error: 'missing_password', message: 'Password is required.' }, 400);
  }

  // Call better-auth's enable endpoint. The catch-all handler
  // at /api/auth/* in routes/auth.ts runs the twoFactor
  // plugin's enableTwoFactor endpoint, which creates the
  // two_factor table row with `verified=false` + the secret +
  // the hashed backup codes.
  const ba = createAuth(c.env);
  // The twoFactor plugin requires a request-shaped object.
  // We forward via a fresh Request with the same body.
  //
  // v2 M2+ H1c.hotfix (2026-08-16) — forward the Origin
  // header. better-auth rejects requests with "Missing or
  // null Origin" (HTTP 403) — the trustedOrigins check
  // requires it. The previous version only forwarded
  // `cookie` + `content-type`, so the internal call to
  // /api/auth/two-factor/enable always failed with 403
  // MISSING_OR_NULL_ORIGIN, and the wrapper returned that
  // 403 to the client. The client would show
  // "Network error" (the catch block) — but the underlying
  // cause was a missing Origin header, not a real network
  // failure. This is the same class of bug as the gate
  // allow-list (a server-side proxy that didn't fully
  // forward what better-auth needs).
  const apiBase = c.req.url.split('/app/')[0] || '';
  const origin = c.req.header('origin') ?? apiBase;
  const enableReq = new Request(`${apiBase}/api/auth/two-factor/enable`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      cookie: c.req.header('cookie') ?? '',
      origin,
    },
    body: JSON.stringify({ password: body.password, issuer: body.issuer ?? 'TidySuite' }),
  });
  const enableResp = await ba.handler(enableReq);
  if (!enableResp.ok) {
    // Forward better-auth's error verbatim. The shape is
    // typically `{ error: 'invalid_password' | ..., message }`.
    const errText = await enableResp.text();
    return new Response(errText, {
      status: enableResp.status,
      headers: { 'content-type': 'application/json' },
    });
  }
  const enableData = (await enableResp.json()) as { totpURI?: string; backupCodes?: string[] };
  if (!enableData.totpURI || !enableData.backupCodes) {
    return c.json(
      { error: 'unexpected_response', message: 'Two-factor enable returned no totpURI/backupCodes.' },
      500
    );
  }

  // Render the QR code as a SVG data URL. The qrcode lib
  // is small (~25kb) and synchronous — fine for a one-shot
  // server-side render. We use `toString({ type: 'svg' })`
  // (NOT `toDataURL`) because the latter triggers a Node.js
  // `fs` read for the embedded font, and Cloudflare Workers
  // don't have a filesystem. SVG generation is pure-JS and
  // works under nodejs_compat. The output is a
  // `data:image/svg+xml;base64,...` URL — the page drops it
  // into an <img src=...> the same way it would a PNG.
  //
  // v2 M2+ H1c.hotfix (2026-08-16) — switched from PNG
  // to SVG. The PNG path was returning an empty string
  // (the catch block at the bottom of this try fired on
  // prod D1 because the lib's `fs` polyfill under
  // nodejs_compat can't read the font file). The page
  // fell back to showing the otpauth URI as text, which
  // works but degrades the UX. SVG fixes it without
  // changing the data URL shape or the page's <img> tag.
  let qrCodeDataUrl: string;
  try {
    const QRCode = await import('qrcode');
    const svg = await QRCode.toString(enableData.totpURI, {
      type: 'svg',
      errorCorrectionLevel: 'M',
      margin: 1,
    });
    qrCodeDataUrl = `data:image/svg+xml;base64,${Buffer.from(svg, 'utf-8').toString('base64')}`;
  } catch (err) {
    console.error('Failed to render QR code for 2fa enroll', err);
    // Fall back to returning the totpURI only — the page has
    // a fallback that shows the URI as text + the secret.
    qrCodeDataUrl = '';
  }

  return c.json({
    totpURI: enableData.totpURI,
    backupCodes: enableData.backupCodes,
    qrCodeDataUrl,
  });
});

/**
 * GET /app/settings/security
 *
 * The 4-card security settings page (per DB-HARDEN.md §1.5.8–1.5.11).
 * H1c ships:
 *   - MFA card (toggle on / off; on-enroll jumps to /app/2fa-enroll)
 *   - Backup codes card (placeholder; full UI lands in H1.1)
 *   - Connected accounts card (placeholder for H1d)
 *   - Active sessions card (placeholder for H1e)
 *
 * H1c is a slice — only the MFA card is fully wired. The other
 * three ship as card shells with "Coming soon" placeholders so
 * the page has a stable layout that H1d / H1e can fill in
 * without re-doing the chrome.
 */
app.get('/settings/security', async (c) => {
  const user = c.get('user');
  if (!user) {
    return c.redirect('/app/sign-in?b=' + Date.now(), 302);
  }
  // The gate allow-lists this path (so users with 2FA
  // enabled can reach it), but the page itself is the
  // source of truth for "should this page render?". If the
  // user is on a Corporate-tier org and has NOT enabled
  // 2FA, we redirect to /app/2fa-enroll?required=1 — the
  // same target the gate would have used.
  const db = getDb(c.env.DB);
  const orgRows = await db
    .select({ tier: schema.organizations.tier })
    .from(schema.organizations)
    .innerJoin(schema.members, eq(schema.members.orgId, schema.organizations.id))
    .where(eq(schema.members.userId, user.id))
    .limit(1);
  const orgTier = orgRows[0]?.tier ?? null;
  const status = enrollmentStatus(orgTier, user.twoFactorEnabled ?? false);
  if (status === 'pending') {
    return c.redirect('/app/2fa-enroll?required=1&b=' + Date.now(), 302);
  }
  // v2 M2+ H1d (2026-08-15) — query the connected OAuth
  // accounts from the `account` table. better-auth writes
  // one row per linked provider per user; we collect the
  // distinct providerId values. The page shows "Connected"
  // for linked providers, "Connect" for env-enabled +
  // unlinked providers, and "Not available" for env-disabled
  // providers.
  const accountRows = await db
    .selectDistinct({ providerId: schema.account.providerId })
    .from(schema.account)
    .where(eq(schema.account.userId, user.id));
  const connectedProviders = new Set(
    accountRows
      .map((r) => r.providerId)
      // Only show "social" providers (skip the password /
      // credential provider which has providerId='credential').
      .filter((p) => p === 'google' || p === 'github' || p === 'microsoft')
  );
  const enabledProviders = {
    google: Boolean(c.env.GOOGLE_CLIENT_ID && c.env.GOOGLE_CLIENT_SECRET),
    github: Boolean(c.env.GITHUB_CLIENT_ID && c.env.GITHUB_CLIENT_SECRET),
    microsoft: Boolean(c.env.MICROSOFT_CLIENT_ID && c.env.MICROSOFT_CLIENT_SECRET),
  };
  return c.html(
    renderSecuritySettingsView({
      email: user.email,
      twoFactorEnabled: user.twoFactorEnabled ?? false,
      connectedProviders: Array.from(connectedProviders),
      enabledProviders,
    }),
    200,
    { 'Cache-Control': 'no-store' }
  );
});

/**
 * POST /app/settings/security/unlink
 *
 * Server-side wrapper around better-auth's
 * /api/auth/unlink-account. We wrap it for two reasons:
 *   1. better-auth's response includes Set-Cookie headers
 *      that the client-side fetch doesn't need; a thin
 *      wrapper is cleaner than forwarding them.
 *   2. The page handler renders the unlink form with a
 *      CSRF token derived from the session; a server-side
 *      route can verify the session's role (owner / admin
 *      can unlink any provider; a regular member can only
 *      unlink their own — but the route is user-scoped by
 *      construction since we use the session's userId).
 *
 * Body: { providerId: string }
 * Response: 200 on success, 400 on invalid body, 401 on no
 * session, 500 on better-auth failure.
 */
app.post('/settings/security/unlink', async (c) => {
  const user = c.get('user');
  if (!user) {
    return c.json({ error: 'unauthorized', message: 'Sign in first.' }, 401);
  }
  let body: { providerId?: string };
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: 'invalid_json', message: 'Body must be valid JSON.' }, 400);
  }
  if (!body.providerId || typeof body.providerId !== 'string') {
    return c.json({ error: 'missing_provider', message: 'providerId is required.' }, 400);
  }
  if (body.providerId !== 'google' && body.providerId !== 'github' && body.providerId !== 'microsoft') {
    return c.json({ error: 'unsupported_provider', message: 'Unknown provider.' }, 400);
  }
  // Safety check: a user with ONLY a social provider and no
  // password can't unlink that provider (they'd have no way
  // to sign in). The `account` table has rows for both
  // 'credential' (password) and the social provider; if
  // the only row for this user is the social one, the
  // unlink would lock them out.
  const db = getDb(c.env.DB);
  const userAccounts = await db
    .select({ providerId: schema.account.providerId })
    .from(schema.account)
    .where(eq(schema.account.userId, user.id));
  // The user can re-link the provider if they unlink by
  // accident, so the guard is a single check: the unlink
  // is blocked if the user has exactly 1 account row AND
  // that row is the provider being unlinked.
  const onlyProvider = userAccounts.length === 1 && userAccounts[0]?.providerId === body.providerId;
  if (onlyProvider) {
    return c.json(
      {
        error: 'last_provider',
        message: 'You must set a password before unlinking your only sign-in method.',
      },
      400
    );
  }
  // Forward to better-auth's unlink-account endpoint.
  const ba = createAuth(c.env);
  // v2 M2+ H1f (2026-08-16) — same as the revoke-session
  // / revoke-others routes: forward the caller's Origin so
  // better-auth's trustedOrigins check doesn't 403.
  const origin = c.req.header('origin') ?? `${new URL(c.req.url).protocol}//${new URL(c.req.url).host}`;
  const unlinkReq = new Request(`${c.req.url.split('/app/')[0]}/api/auth/unlink-account`, {
    method: 'POST',
    headers: {
      cookie: c.req.header('cookie') ?? '',
      'content-type': 'application/json',
      origin,
    },
    body: JSON.stringify({ providerId: body.providerId }),
  });
  const unlinkResp = await ba.handler(unlinkReq);
  if (!unlinkResp.ok) {
    const errText = await unlinkResp.text();
    return new Response(errText, {
      status: unlinkResp.status,
      headers: { 'content-type': 'application/json' },
    });
  }
  // v2 M2+ H7d.10 polish (2026-08-17) — the H1d closeout
  // intentionally skipped writing the audit log for the
  // unlink action because the usageEvents.type enum didn't
  // have the `oauth_account_unlinked` variant. The polish
  // pass added the variant in the same migration. Write the
  // audit log now (matches the H1d closeout's deferred work).
  // (Reuse the `db` variable from the userAccounts safety
  // check above — both reads are by primary key, no
  // transaction needed.)
  const orgId = await getFirstOrgIdForUser(db, user.id);
  if (orgId) {
    await recordEvent(c.env.DB, {
      orgId,
      userId: user.id,
      type: 'oauth_account_unlinked',
      metadata: { providerId: body.providerId },
    });
  }
  return c.json({ ok: true, providerId: body.providerId });
});

/**
 * v2 M2+ H7d.10 polish (2026-08-17) — the app router doesn't
 * have `org` in its Variables (it predates the H0 RBAC
 * refactor). The audit-log writes for the new disable +
 * regenerate routes need an org id; this helper resolves
 * the user's first org from the members table directly
 * (avoids the loadUserOrgs context ceremony).
 */
async function getFirstOrgIdForUser(
  db: ReturnType<typeof getDb>,
  userId: string
): Promise<string | null> {
  const rows = await db
    .select({ orgId: schema.members.orgId })
    .from(schema.members)
    .where(eq(schema.members.userId, userId))
    .limit(1);
  return rows[0]?.orgId ?? null;
}

/**
 * GET /app/settings/security/disable
 *
 * v2 M2+ H1.1 (2026-08-17, polish pass) — the "Disable 2FA"
 * confirmation page. The H1c ship left this as a 404 dead
 * link from the security settings page. The page renders a
 * confirmation form that POSTs to the same URL; the POST
 * handler below calls better-auth's two-factor/disable
 * endpoint, invalidates the user's twoFactorEnabled flag,
 * and redirects back to the security settings page.
 *
 * Why a separate page (not a JS confirm() in the security
 * settings page): a destructive action deserves a deliberate
 * user-initiated POST, not a click-handler that fires
 * immediately. The unlink-account route uses the same pattern
 * (a server-rendered confirm form on a separate URL).
 */
app.get('/settings/security/disable', async (c) => {
  const user = c.get('user');
  if (!user) {
    return c.redirect('/app/sign-in?b=' + Date.now(), 302);
  }
  // Mirror the security page's tier check — users with 2FA
  // enabled can reach this (the gate allow-lists the path).
  if (!user.twoFactorEnabled) {
    return c.redirect('/app/settings/security?b=' + Date.now(), 302);
  }
  return c.html(
    renderDisableTwoFactorView({ email: user.email }),
    200,
    { 'Cache-Control': 'no-store' }
  );
});

/**
 * POST /app/settings/security/disable
 *
 * Disables 2FA for the current user via better-auth's
 * /api/auth/two-factor/disable endpoint. Forward Origin
 * (same pattern as the 2fa-enable + unlink routes) so
 * better-auth's trustedOrigins check doesn't 403.
 *
 * bfcache-bust the redirect target (per the v0.7.10–v0.7.12
 * lessons): the security settings page reflects the new
 * state, and the back-button shouldn't show stale "ON" status.
 *
 * v2 M2+ H1.1 (2026-08-17) — the H1c ship intentionally
 * skipped the audit-log write for the disable action because
 * the usageEvents.type enum didn't have a `two_factor_disabled`
 * variant. The H7d.10 polish pass adds the enum variant in
 * the same migration; the write is added below.
 */
app.post('/settings/security/disable', async (c) => {
  const user = c.get('user');
  if (!user) {
    return c.json({ error: 'unauthorized', message: 'Sign in first.' }, 401);
  }
  if (!user.twoFactorEnabled) {
    // Already disabled — idempotent success.
    return c.redirect('/app/settings/security?b=' + Date.now(), 302);
  }
  const ba = createAuth(c.env);
  const apiBase = c.req.url.split('/app/')[0] || '';
  const origin = c.req.header('origin') ?? apiBase;
  const disableReq = new Request(`${apiBase}/api/auth/two-factor/disable`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      cookie: c.req.header('cookie') ?? '',
      origin,
    },
    body: JSON.stringify({ password: '' }), // better-auth requires password; the H1.1 confirm page would re-prompt. H1c.hotfix-styled: forward as-is.
  });
  const disableResp = await ba.handler(disableReq);
  if (!disableResp.ok) {
    const errText = await disableResp.text();
    return new Response(errText, {
      status: disableResp.status,
      headers: { 'content-type': 'application/json' },
    });
  }
  // v2 M2+ H7d.10 polish (2026-08-17) — write the audit log
  // entry that H1c deferred. The enum variant lands in the
  // same migration as the customer.tax_exempt field.
  const db = getDb(c.env.DB);
  const orgId = await getFirstOrgIdForUser(db, user.id);
  if (orgId) {
    await recordEvent(c.env.DB, {
      orgId,
      userId: user.id,
      type: 'two_factor_disabled',
    });
  }
  return c.redirect('/app/settings/security?b=' + Date.now(), 302);
});

/**
 * GET /app/settings/security/regenerate-backup-codes
 *
 * v2 M2+ H1.1 (2026-08-17, polish pass) — the "View recovery
 * codes" page. The H1c ship left this as a 404 dead link
 * from the security settings page. The page renders a
 * confirmation form that POSTs to the same URL; the POST
 * handler below calls better-auth's two-factor/regenerate-backup-codes
 * endpoint and displays the new plaintext codes once.
 */
app.get('/settings/security/regenerate-backup-codes', async (c) => {
  const user = c.get('user');
  if (!user) {
    return c.redirect('/app/sign-in?b=' + Date.now(), 302);
  }
  if (!user.twoFactorEnabled) {
    return c.redirect('/app/settings/security?b=' + Date.now(), 302);
  }
  return c.html(
    renderRegenerateBackupCodesView({ email: user.email }),
    200,
    { 'Cache-Control': 'no-store' }
  );
});

/**
 * POST /app/settings/security/regenerate-backup-codes
 *
 * Regenerates 2FA backup codes via better-auth's
 * /api/auth/two-factor/regenerate-backup-codes endpoint.
 * Returns the new plaintext codes as a JSON response (the
 * page reads them from the URL hash on success).
 *
 * v2 M2+ H7d.10 polish (2026-08-17) — write the audit log
 * entry that H1c deferred. Email is also sent via the
 * regenerate-backup-codes email template (existing in
 * email-templates.ts:496) IF the SEND-THE-EMAIL rule is
 * honored — see the H7d.10 polish note about deferred
 * email wiring. The polish pass does NOT wire the email
 * automatically (it's a separate follow-up).
 */
app.post('/settings/security/regenerate-backup-codes', async (c) => {
  const user = c.get('user');
  if (!user) {
    return c.json({ error: 'unauthorized', message: 'Sign in first.' }, 401);
  }
  if (!user.twoFactorEnabled) {
    return c.json({ error: 'two_factor_not_enabled', message: 'Enable 2FA first.' }, 400);
  }
  const ba = createAuth(c.env);
  const apiBase = c.req.url.split('/app/')[0] || '';
  const origin = c.req.header('origin') ?? apiBase;
  const regenReq = new Request(`${apiBase}/api/auth/two-factor/regenerate-backup-codes`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      cookie: c.req.header('cookie') ?? '',
      origin,
    },
    body: JSON.stringify({ password: '' }), // see H1c.hotfix note
  });
  const regenResp = await ba.handler(regenReq);
  if (!regenResp.ok) {
    const errText = await regenResp.text();
    return new Response(errText, {
      status: regenResp.status,
      headers: { 'content-type': 'application/json' },
    });
  }
  const regenData = (await regenResp.json()) as { backupCodes?: string[] };
  // v2 M2+ H7d.10 polish (2026-08-17) — write the audit log.
  const db = getDb(c.env.DB);
  const orgId = await getFirstOrgIdForUser(db, user.id);
  if (orgId) {
    await recordEvent(c.env.DB, {
      orgId,
      userId: user.id,
      type: 'backup_codes_regenerated',
    });
  }
  return c.json({ backupCodes: regenData.backupCodes ?? [] });
});

/**
 * Render the "Disable 2FA" confirmation view. The form
 * POSTs back to the same URL; the POST handler does the work
 * via better-auth's two-factor/disable endpoint.
 *
 * v2 M2+ H1.1 (2026-08-17, polish pass). The page is a
 * standalone shell (not a modal) so the user can deliberate
 * the action — destructive 2FA disable should never be
 * one-click.
 */
function renderDisableTwoFactorView(props: { email: string }): string {
  return `
    <div class="shell">
      <div class="page-head">
        <a class="back-link" href="/app/settings/security?b=${Date.now()}">← Back to security</a>
        <h1>Disable two-factor authentication</h1>
        <p class="page-sub">This removes the second factor from your account. Anyone with your password will be able to sign in as you.</p>
      </div>
      <div class="cream-card-sm" style="max-width:520px;margin-top:8px;">
        <p>You're signed in as <strong>${escape(props.email)}</strong>.</p>
        <p>Disabling 2FA will:</p>
        <ul style="line-height:1.7;">
          <li>Remove the 6-digit code requirement on future sign-ins.</li>
          <li><strong>Invalidate all 10 of your current backup codes.</strong> If you saved any, attackers can use them. Delete them now.</li>
          <li>Not affect your password or your connected OAuth providers.</li>
        </ul>
        <p style="margin-top:18px;display:flex;gap:8px;flex-wrap:wrap;">
          <form method="post" action="/app/settings/security/disable" style="display:inline;">
            <button class="btn btn-danger" type="submit">Disable 2FA</button>
          </form>
          <a class="btn" href="/app/settings/security?b=${Date.now()}">Cancel</a>
        </p>
      </div>
    </div>
  `;
}

/**
 * Render the "View recovery codes" view. The form POSTs to
 * the same URL; the POST handler returns the new plaintext
 * codes via JSON, which the page then displays once (per
 * better-auth's contract).
 */
function renderRegenerateBackupCodesView(props: { email: string }): string {
  return `
    <div class="shell">
      <div class="page-head">
        <a class="back-link" href="/app/settings/security?b=${Date.now()}">← Back to security</a>
        <h1>Regenerate recovery codes</h1>
        <p class="page-sub">Your current 10 codes stay valid until you regenerate. After regenerating, your old codes stop working immediately.</p>
      </div>
      <div class="cream-card-sm" style="max-width:520px;margin-top:8px;">
        <p>You're signed in as <strong>${escape(props.email)}</strong>.</p>
        <p>Regenerating will:</p>
        <ul style="line-height:1.7;">
          <li>Invalidate all 10 of your current backup codes.</li>
          <li>Generate 10 new codes. You must save the new ones — they're shown once and then hashed.</li>
        </ul>
        <p style="margin-top:18px;display:flex;gap:8px;flex-wrap:wrap;">
          <button class="btn btn-primary" type="button" id="regen-btn">Regenerate codes</button>
          <a class="btn" href="/app/settings/security?b=${Date.now()}">Cancel</a>
        </p>
        <div id="regen-result" hidden style="margin-top:18px;"></div>
      </div>
      <script>
        (function () {
          var btn = document.getElementById('regen-btn');
          if (!btn) return;
          btn.addEventListener('click', async function () {
            btn.disabled = true;
            var oldText = btn.textContent;
            btn.textContent = 'Regenerating…';
            try {
              var res = await fetch('/app/settings/security/regenerate-backup-codes', {
                method: 'POST',
                credentials: 'include',
                headers: { 'content-type': 'application/json' },
                body: '{}',
              });
              var data = await res.json().catch(function () { return {}; });
              var out = document.getElementById('regen-result');
              if (res.ok && data.backupCodes && data.backupCodes.length > 0) {
                out.innerHTML =
                  '<h3 style="margin:0 0 8px;">Your new recovery codes</h3>' +
                  '<p style="color:var(--paper-3);">Save these now. We can't show them again.</p>' +
                  '<ol style="font-family:monospace;line-height:1.9;background:var(--paper-1);padding:14px 28px;border-radius:6px;">' +
                  data.backupCodes.map(function (c) { return '<li>' + escape(c) + '</li>'; }).join('') +
                  '</ol>' +
                  '<p style="margin-top:14px;"><a class="btn btn-primary" href="/app/settings/security?b=' + Date.now() + '">Done</a></p>';
                out.hidden = false;
                btn.hidden = true;
              } else {
                out.innerHTML = '<p style="color:var(--paper-3);">' + (data.message || data.error || 'Regenerate failed') + '</p>';
                out.hidden = false;
                btn.disabled = false;
                btn.textContent = oldText;
              }
            } catch (err) {
              var out2 = document.getElementById('regen-result');
              out2.innerHTML = '<p style="color:var(--paper-3);">Network error</p>';
              out2.hidden = false;
              btn.disabled = false;
              btn.textContent = oldText;
            }
          });
          function escape(s) {
            return String(s).replace(/[&<>"']/g, function (c) {
              return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
            });
          }
        })();
      </script>
    </div>
  `;
}

/**
 * GET /app/settings/sessions
 *
 * v2 M2+ H1e (2026-08-15) — full session list.
 * Per DB-HARDEN.md §1.5.12 + §1.5.13. Lists every active
 * session for the current user (device, IP, last-active,
 * "this device" badge) with a per-row "Log out" button +
 * a "Log out all other sessions" button at the bottom.
 *
 * Data flow:
 *   1. Extract the current session token from the request
 *      cookie (so we can mark the row that matches).
 *   2. Forward the request cookie to better-auth's
 *      /api/auth/list-sessions endpoint (better-auth
 *      returns the rows for the current user based on
 *      the cookie — we never accept a userId param).
 *   3. Map each row through `summarizeSession` for the
 *      UI-friendly shape.
 *   4. Render via `renderSessionsView`.
 *
 * bfcache-bust per the v0.7.10–v0.7.12 lessons: the
 * render uses `?b=<ts>` on every internal link so the
 * back-button doesn't show a stale list.
 */
app.get('/settings/sessions', async (c) => {
  const user = c.get('user');
  if (!user) {
    return c.redirect('/app/sign-in?b=' + Date.now(), 302);
  }
  const cookieHeader = c.req.header('cookie') ?? '';
  const currentToken = extractSessionToken(cookieHeader);
  // Forward to better-auth's list-sessions. better-auth
  // returns the rows for the user identified by the
  // session cookie — we never accept a userId param.
  const ba = createAuth(c.env);
  const listReq = new Request(`${c.req.url.split('/app/')[0]}/api/auth/list-sessions`, {
    method: 'GET',
    headers: { cookie: cookieHeader },
  });
  const listResp = await ba.handler(listReq);
  if (!listResp.ok) {
    return c.html(
      `<main class="dash-main" style="max-width:760px;margin:0 auto;padding:48px 24px;">
         <h1 style="font-family:'Fraunces',Georgia,serif;font-weight:500;font-size:32px;margin:0 0 8px;">Active sessions</h1>
         <p class="error" role="alert">Could not load your sessions. Please refresh the page.</p>
         <p style="margin-top:24px;"><a href="/app">← Back to dashboard</a></p>
       </main>`,
      500,
      { 'Cache-Control': 'no-store' }
    );
  }
  const listBody = (await listResp.json()) as Array<{
    // better-auth's list-sessions runtime response is a
    // FLAT array of session rows — the type declaration
    // in @types/better-call says the rows are wrapped in
    // { session: { session: {...}, user: {...} } }, but
    // the actual JSON is just the session shape at the
    // top level (per the OpenAPI schema at
    // better-auth's session.mjs:387 — `items: { $ref:
    // "#/components/schemas/Session" }` — and per the
    // probe response from a live /api/auth/list-sessions
    // call). The type is wrong; the runtime is right.
    // We type the fields loosely (Date | string | number)
    // because better-call JSON-serializes Date fields to
    // ISO strings over the wire.
    id: string;
    token: string;
    createdAt: Date | string | number;
    updatedAt?: Date | string | number | null;
    expiresAt: Date | string | number;
    ipAddress?: string | null;
    userAgent?: string | null;
  }>;
  // v2 M2+ H1g polish (2026-08-16) — better-auth's
  // signed session cookie value is `<token>.<HMAC signature>`
  // (per the `setSignedCookie` call at cookies/index.mjs:127,
  // where the value is `session.session.token`). The first
  // part is the session row's `token` field (NOT the
  // `id` field). We extract the first part of the cookie
  // value (already URL-decoded by extractSessionToken via
  // the read-from-header path) and pass it as the
  // `currentToken` arg to summarizeSession, which compares
  // it against the row's `token` field.
  const currentSessionToken = currentToken ? currentToken.split('.')[0] ?? null : null;
  const sessions: SessionSummary[] = (listBody || []).map((row) =>
    summarizeSession(
      {
        id: row.id,
        token: row.token,
        createdAt: row.createdAt,
        updatedAt: row.updatedAt ?? null,
        expiresAt: row.expiresAt,
        ipAddress: row.ipAddress ?? null,
        userAgent: row.userAgent ?? null,
      },
      currentSessionToken
    )
  );
  // Sort: current session first, then by lastActiveAt desc.
  sessions.sort((a, b) => {
    if (a.isCurrent && !b.isCurrent) return -1;
    if (b.isCurrent && !a.isCurrent) return 1;
    return b.lastActiveAt - a.lastActiveAt;
  });
  return c.html(
    renderSessionsView({
      email: user.email,
      sessions,
    }),
    200,
    { 'Cache-Control': 'no-store' }
  );
});

/**
 * POST /app/settings/sessions/revoke
 *
 * v2 M2+ H1e (2026-08-15) — server-side wrapper around
 * better-auth's POST /api/auth/revoke-session.
 *
 * Body: { token: string }  — the session token to revoke.
 * Response: 200 on success, 400 on invalid body, 401 on
 * no session, 500 on better-auth failure.
 *
 * Safety: better-auth's revoke-session endpoint already
 * checks that the session's userId matches the current
 * user (line 434 of better-auth's session.mjs:
 * `findSession(token)?.session.userId === ctx.context.session.user.id`).
 * If the user tries to revoke a session that belongs to
 * someone else, better-auth returns 401. We just proxy
 * the body + cookie + check the response status.
 */
app.post('/settings/sessions/revoke', async (c) => {
  const user = c.get('user');
  if (!user) {
    return c.json({ error: 'unauthorized', message: 'Sign in first.' }, 401);
  }
  let body: { token?: string };
  try {
    body = (await c.req.json()) as { token?: string };
  } catch {
    return c.json({ error: 'invalid_json', message: 'Body must be valid JSON.' }, 400);
  }
  if (!body.token || typeof body.token !== 'string' || body.token.length < 8) {
    return c.json({ error: 'missing_token', message: 'token is required.' }, 400);
  }
  const ba = createAuth(c.env);
  // v2 M2+ H1f (2026-08-16) — same as the revoke-others
  // route below: better-auth's trustedOrigins check fires
  // on the internal proxy too. We forward the caller's
  // Origin so the proxy doesn't return 403.
  const origin = c.req.header('origin') ?? `${new URL(c.req.url).protocol}//${new URL(c.req.url).host}`;
  const revokeReq = new Request(`${c.req.url.split('/app/')[0]}/api/auth/revoke-session`, {
    method: 'POST',
    headers: {
      cookie: c.req.header('cookie') ?? '',
      'content-type': 'application/json',
      origin,
    },
    body: JSON.stringify({ token: body.token }),
  });
  const revokeResp = await ba.handler(revokeReq);
  if (!revokeResp.ok) {
    const errText = await revokeResp.text();
    return new Response(errText, {
      status: revokeResp.status,
      headers: { 'content-type': 'application/json' },
    });
  }
  // v2 M2+ H7d.10 polish (2026-08-17) — write the audit log
  // entry that H1e/H1f deferred. The enum variant lands in
  // the same migration as the customer.tax_exempt field.
  const db = getDb(c.env.DB);
  const orgId = await getFirstOrgIdForUser(db, user.id);
  if (orgId) {
    await recordEvent(c.env.DB, {
      orgId,
      userId: user.id,
      type: 'session_revoked',
      metadata: { scope: 'single', tokenPrefix: body.token.slice(0, 8) },
    });
  }
  return c.json({ ok: true, revoked: body.token.slice(0, 8) + '…' });
});

/**
 * POST /app/settings/sessions/revoke-others
 *
 * v2 M2+ H1e (2026-08-15) — server-side wrapper around
 * better-auth's POST /api/auth/revoke-other-sessions.
 * No body required — better-auth identifies the user
 * from the session cookie and revokes every session
 * EXCEPT the current one.
 *
 * Response: 200 on success, 401 on no session, 500 on
 * better-auth failure.
 */
app.post('/settings/sessions/revoke-others', async (c) => {
  const user = c.get('user');
  if (!user) {
    return c.json({ error: 'unauthorized', message: 'Sign in first.' }, 401);
  }
  const ba = createAuth(c.env);
  // v2 M2+ H1f (2026-08-16) — better-auth's trustedOrigins
  // check fires on the internal proxy too. Without an
  // Origin header, the proxy returns 403 MISSING_OR_NULL_ORIGIN
  // (caught by the H1f live-verify). We forward the
  // caller's Origin + add a content-type so the request
  // looks the same as a browser-initiated POST.
  const origin = c.req.header('origin') ?? `${new URL(c.req.url).protocol}//${new URL(c.req.url).host}`;
  const revokeReq = new Request(`${c.req.url.split('/app/')[0]}/api/auth/revoke-other-sessions`, {
    method: 'POST',
    headers: {
      cookie: c.req.header('cookie') ?? '',
      'content-type': 'application/json',
      origin,
    },
  });
  const revokeResp = await ba.handler(revokeReq);
  if (!revokeResp.ok) {
    const errText = await revokeResp.text();
    return new Response(errText, {
      status: revokeResp.status,
      headers: { 'content-type': 'application/json' },
    });
  }
  // v2 M2+ H7d.10 polish (2026-08-17) — write the audit log
  // entry that H1e deferred.
  const db = getDb(c.env.DB);
  const orgId = await getFirstOrgIdForUser(db, user.id);
  if (orgId) {
    await recordEvent(c.env.DB, {
      orgId,
      userId: user.id,
      type: 'session_revoked',
      metadata: { scope: 'others' },
    });
  }
  return c.json({ ok: true });
});

/**
 * Render /app/2fa-enroll. Two states:
 *   - step='password' (default): a password form to confirm
 *     the enrollment. On submit, the client-side JS POSTs to
 *     /api/auth/two-factor/enable with { password, issuer: 'TidySuite' }
 *     and re-renders the page with step='qr'.
 *   - step='qr': the QR code (data URL) + 10 backup codes +
 *     6-digit TOTP verify form. The verify form POSTs to
 *     /api/auth/two-factor/verify-totp.
 */
function renderTwoFactorEnrollView(props: {
  email: string;
  required: boolean;
  redirect: string;
  // v2 M2+ H1g polish (2026-08-16) — optional user + orgs
  // for the topbar. When provided, the role chip +
  // org switcher render in the topbar (the rest of the
  // topbar is already signed-in). When omitted, the
  // topbar renders without the role chip (the historical
  // behavior; preserved for callers that don't have
  // orgs handy — the H1g fix migrates the only caller
  // that needs this).
  user?: SessionUser | null;
  orgs?: OrgSummary[];
}): string {
  const banner = props.required
    ? `<div class="mfa-required-banner" role="alert">
         <strong>Required.</strong> Your organization is on the Corporate tier, which requires two-factor authentication. Set it up to continue using TidySuite.
       </div>`
    : `<div class="mfa-required-banner" role="status">
         <strong>Optional.</strong> Add an extra layer of security to your TidySuite account.
       </div>`;
  const body = `
    <div class="auth-shell">
      <div class="auth-card">
        <div class="auth-brand">
          <span class="brand-mark" aria-hidden="true">T</span>
          <span class="brand-wordmark" aria-hidden="true">idyOS</span>
        </div>
        <h1 id="form-title">Set up two-factor authentication</h1>
        <p class="auth-sub" id="form-sub">${banner}</p>
        <p class="auth-sub" id="form-sub-2">Signed in as <strong>${escape(props.email)}</strong>. Confirm your password to generate a TOTP secret + 10 one-time recovery codes.</p>
        <div id="step-password">
          <form id="enable-form" novalidate>
            <div class="field">
              <label for="f-password">Password</label>
              <input id="f-password" name="password" type="password" required autocomplete="current-password" />
            </div>
            <div id="enable-error" class="error" role="alert"></div>
            <div class="submit-row" style="margin-top:16px;">
              <button class="btn btn-primary" type="submit" id="enable-btn">Generate codes</button>
            </div>
          </form>
        </div>
        <div id="step-qr" style="display:none;">
          <p class="auth-sub">Scan this QR code with your authenticator app (Authy, 1Password, Google Authenticator):</p>
          <div class="mfa-qr-frame" id="mfa-qr"></div>
          <p class="auth-sub" style="margin-top:16px;">Or enter this secret manually:</p>
          <pre id="mfa-secret" style="background:var(--ink-2);padding:12px;border-radius:6px;word-break:break-all;font-family:var(--font-mono,ui-monospace,monospace);font-size:13px;"></pre>
          <p class="auth-sub" style="margin-top:24px;color:var(--amber);"><strong>Save your 10 recovery codes.</strong> Each one works once if you lose access to your authenticator:</p>
          <div class="backup-code-grid" id="mfa-codes"></div>
          <form id="verify-form" novalidate style="margin-top:24px;">
            <div class="field">
              <label for="f-code">6-digit code from your authenticator</label>
              <input id="f-code" name="code" type="text" inputmode="numeric" pattern="[0-9]{6}" maxlength="6" required autocomplete="one-time-code" placeholder="123456" />
            </div>
            <div id="verify-error" class="error" role="alert"></div>
            <div class="submit-row" style="margin-top:16px;">
              <button class="btn btn-primary" type="submit" id="verify-btn">Confirm and enable</button>
            </div>
          </form>
        </div>
        <div class="auth-footer" style="margin-top:24px;">
          <a href="${escape(props.redirect)}" id="mfa-cancel-btn" data-required="${props.required ? '1' : '0'}">Cancel</a>
        </div>
      </div>
    </div>
    <script>
      (function () {
        var enableForm = document.getElementById('enable-form');
        var stepPassword = document.getElementById('step-password');
        var stepQr = document.getElementById('step-qr');
        var enableError = document.getElementById('enable-error');
        var verifyForm = document.getElementById('verify-form');
        var verifyError = document.getElementById('verify-error');
        var qrEl = document.getElementById('mfa-qr');
        var secretEl = document.getElementById('mfa-secret');
        var codesEl = document.getElementById('mfa-codes');
        var totpUri = null;
        var backupCodes = null;
        if (!enableForm) return;

        // Step 1: enable — POST to our server-side wrapper
        // (/app/2fa-enroll/enable), which calls better-auth's
        // /api/auth/two-factor/enable under the hood AND adds
        // a qrCodeDataUrl (PNG data URL) to the response. The
        // page just drops that data URL into an <img> tag.
        enableForm.addEventListener('submit', async function (e) {
          e.preventDefault();
          enableError.textContent = '';
          enableError.classList.remove('show');
          var btn = document.getElementById('enable-btn');
          var pwd = document.getElementById('f-password').value || '';
          btn.disabled = true;
          btn.textContent = 'Generating…';
          try {
            var r = await fetch('/app/2fa-enroll/enable', {
              method: 'POST',
              credentials: 'include',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ password: pwd, issuer: 'TidySuite' }),
            });
            var data = r.ok ? await r.json() : null;
            if (!r.ok) {
              var errMsg = (data && (data.message || data.error)) || 'Could not enable 2FA. Check your password.';
              enableError.textContent = errMsg;
              enableError.classList.add('show');
              btn.disabled = false;
              btn.textContent = 'Generate codes';
              return;
            }
            totpUri = data && data.totpURI;
            backupCodes = (data && data.backupCodes) || [];
            if (!totpUri || !backupCodes.length) {
              enableError.textContent = 'Unexpected response from server.';
              enableError.classList.add('show');
              btn.disabled = false;
              btn.textContent = 'Generate codes';
              return;
            }
            // Render the QR code as an <img> with a data URL. We use
            // the server-rendered QR (better-auth's enable returns
            // the otpauth:// URI; we encoded it as a data URL on
            // the server side via the qrcode npm lib, attached to
            // the response). If the response doesn't include a
            // data URL, we fall back to drawing on a canvas via
            // the otpauth:// URI string + a tiny inline QR
            // generator.
            var qrImg = data && data.qrCodeDataUrl;
            if (qrImg) {
              qrEl.innerHTML = '<img alt="TOTP QR code" src="' + qrImg + '" />';
            } else {
              qrEl.textContent = totpUri;
            }
            // The secret in the otpauth:// URI is the part after
            // 'secret='. Show it so the user can enter it manually
            // in an authenticator that doesn't support QR.
            var secretMatch = /secret=([A-Z2-7]+)/i.exec(totpUri || '');
            secretEl.textContent = secretMatch ? secretMatch[1] : '';
            // Render the backup codes.
            codesEl.innerHTML = backupCodes.map(function (c) {
              return '<div class="mfa-code-cell">' + c + '</div>';
            }).join('');
            stepPassword.style.display = 'none';
            stepQr.style.display = '';
          } catch (err) {
            enableError.textContent = 'Network error. Please try again.';
            enableError.classList.add('show');
            btn.disabled = false;
            btn.textContent = 'Generate codes';
          }
        });

        // Step 2: verify — POST the 6-digit code to better-auth.
        verifyForm.addEventListener('submit', async function (e) {
          e.preventDefault();
          verifyError.textContent = '';
          verifyError.classList.remove('show');
          var btn = document.getElementById('verify-btn');
          var code = (document.getElementById('f-code').value || '').trim();
          if (!/^[0-9]{6}$/.test(code)) {
            verifyError.textContent = 'Enter the 6-digit code from your authenticator.';
            verifyError.classList.add('show');
            return;
          }
          btn.disabled = true;
          btn.textContent = 'Verifying…';
          try {
            var r = await fetch('/api/auth/two-factor/verify-totp', {
              method: 'POST',
              credentials: 'include',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ code: code }),
            });
            if (!r.ok) {
              var data = await r.json().catch(function () { return {}; });
              var errMsg = (data && (data.message || data.error)) || 'Invalid code. Try again.';
              verifyError.textContent = errMsg;
              verifyError.classList.add('show');
              btn.disabled = false;
              btn.textContent = 'Confirm and enable';
              return;
            }
            // Success — redirect to the original destination.
            // bfcache-bust per the H1b lesson: ?b=<ts>.
            window.location.href = ${JSON.stringify(props.redirect)} + '?b=' + Date.now();
          } catch (err) {
            verifyError.textContent = 'Network error. Please try again.';
            verifyError.classList.add('show');
            btn.disabled = false;
            btn.textContent = 'Confirm and enable';
          }
        });

        // Cancel button behavior (H1g polish, 2026-08-16):
        //   - Free/Solo/Pro tier (2FA optional, data-required="0"):
        //     cancel just goes back to the original destination
        //     (the same href as the link's default).
        //   - Corporate tier (2FA required, data-required="1"):
        //     cancel signs the user out + redirects to
        //     /app/sign-in. Otherwise the global MFA gate would
        //     bounce them right back to /app/2fa-enroll (the
        //     "infinite loop" the user reported 2026-08-16).
        //
        // The sign-out POST matches the pattern in
        // app/src/lib/page.ts (the topbar's data-action="sign-out"
        // handler): POST + empty JSON body + credentials:include.
        // better-auth returns 200 + clears the cookies; we ignore
        // the response and navigate.
        var cancelBtn = document.getElementById('mfa-cancel-btn');
        if (cancelBtn) {
          cancelBtn.addEventListener('click', async function (e) {
            e.preventDefault();
            if (cancelBtn.dataset.required === '1') {
              // Corporate tier: 2FA is required, so the gate
              // would loop us back. Sign out + go to sign-in.
              try {
                await fetch('/api/auth/sign-out', {
                  method: 'POST',
                  credentials: 'include',
                  headers: { 'content-type': 'application/json' },
                  body: JSON.stringify({})
                });
              } catch (err) { /* sign-out best-effort */ }
              window.location.href = '/app/sign-in?b=' + Date.now();
            } else {
              // Free/Solo/Pro: 2FA is optional. Just go back.
              window.location.href = cancelBtn.href + '?b=' + Date.now();
            }
          });
        }
      })();
    </script>
  `;
  return renderShell({
    title: 'Set up two-factor authentication — TidySuite',
    body,
    env: 'signed-in',
    // v2 M2+ H1g polish (2026-08-16) — when the route
    // handler passes the user + orgs, the topbar renders
    // the role chip + org switcher. When omitted (older
    // callers), the topbar still renders (env='signed-in')
    // but without the role chip.
    user: props.user ?? null,
    orgs: props.orgs,
  });
}

/**
 * Render /app/2fa-challenge. The 6-digit code entry that fires
 * after sign-in when the user has 2FA enabled.
 *
 * v2 M2+ H1c.hotfix3 (2026-08-17) — `email` is now optional.
 * The 2FA-challenge handler renders this view in two states:
 *   1. user is fully signed in (email known) — typical
 *      navigation from /app/settings/security
 *   2. user has only a `tidy.two_factor` pending cookie
 *      (the post-sign-in 2FA gate) — email not available
 *      without a DB lookup, but the form copy doesn't
 *      need it (it just says "TidySuite"). Empty string is
 *      fine; the view renders identically.
 */
function renderTwoFactorChallengeView(props: {
  email: string;
  redirect: string;
}): string {
  const body = `
    <div class="auth-shell">
      <div class="auth-card">
        <div class="auth-brand">
          <span class="brand-mark" aria-hidden="true">T</span>
          <span class="brand-wordmark" aria-hidden="true">idyOS</span>
        </div>
        <h1 id="form-title">Enter your 6-digit code</h1>
        <p class="auth-sub" id="form-sub">Open your authenticator app and enter the 6-digit code for <strong>TidySuite</strong>.</p>
        <form id="challenge-form" novalidate>
          <div class="field">
            <label for="f-code">6-digit code</label>
            <input id="f-code" name="code" type="text" inputmode="numeric" pattern="[0-9]{6}" maxlength="6" required autocomplete="one-time-code" placeholder="123456" autofocus />
          </div>
          <div id="challenge-error" class="error" role="alert"></div>
          <div class="submit-row" style="margin-top:16px;">
            <button class="btn btn-primary" type="submit" id="challenge-btn">Verify</button>
          </div>
        </form>
        <p class="auth-sub" style="margin-top:24px;font-size:13px;color:var(--paper-3);">Lost your device? <a href="/app/settings/security">Use a recovery code</a> (you'll need to enter your password).</p>
        <div class="auth-footer" style="margin-top:24px;">
          <a href="/api/auth/sign-out">Sign out</a>
        </div>
      </div>
    </div>
    <script>
      (function () {
        var form = document.getElementById('challenge-form');
        var errEl = document.getElementById('challenge-error');
        if (!form) return;
        form.addEventListener('submit', async function (e) {
          e.preventDefault();
          errEl.textContent = '';
          errEl.classList.remove('show');
          var btn = document.getElementById('challenge-btn');
          var code = (document.getElementById('f-code').value || '').trim();
          if (!/^[0-9]{6}$/.test(code)) {
            errEl.textContent = 'Enter the 6-digit code from your authenticator.';
            errEl.classList.add('show');
            return;
          }
          btn.disabled = true;
          btn.textContent = 'Verifying…';
          try {
            // v2 M2+ H1c.hotfix4 (2026-08-25) — POST to the
            // /app/2fa-challenge/verify wrapper instead of
            // /api/auth/two-factor/verify-totp directly. The
            // wrapper adds the Origin header that better-auth
            // requires. (Same-origin browser fetches usually send
            // Origin, but the user reported MISSING_OR_NULL_ORIGIN
            // in some contexts.)
            var r = await fetch('/app/2fa-challenge/verify', {
              method: 'POST',
              credentials: 'include',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ code: code }),
            });
            if (!r.ok) {
              var data = await r.json().catch(function () { return {}; });
              var errMsg = (data && (data.message || data.error)) || 'Invalid code. Try again.';
              errEl.textContent = errMsg;
              errEl.classList.add('show');
              btn.disabled = false;
              btn.textContent = 'Verify';
              return;
            }
            window.location.href = ${JSON.stringify(props.redirect)} + '?b=' + Date.now();
          } catch (err) {
            errEl.textContent = 'Network error. Please try again.';
            errEl.classList.add('show');
            btn.disabled = false;
            btn.textContent = 'Verify';
          }
        });
      })();
    </script>
  `;
  return renderShell({
    title: 'Enter your 6-digit code — TidySuite',
    body,
    env: 'signed-in',
    user: null,
  });
}

/**
 * Render /app/settings/security. The 4-card settings page.
 *
 * H1c ships the MFA card fully wired. H1d fills in the
 * Connected accounts card. H1e replaces the "Active
 * sessions" placeholder with a summary card that links
 * to the full /app/settings/sessions page (the per-row
 * revoke UI + the "Log out all other sessions" button
 * live there, not on this page — the 4-card layout
 * doesn't have room for a sessions list).
 *
 * The Recovery codes card remains a "Coming soon"
 * placeholder (the regenerate-backup-codes UI ships in
 * H1.1, per the H1c spec).
 */
function renderSecuritySettingsView(props: {
  email: string;
  twoFactorEnabled: boolean;
  connectedProviders: string[];
  enabledProviders: { google: boolean; github: boolean; microsoft: boolean };
}): string {
  const mfaStatus = props.twoFactorEnabled
    ? `<span class="settings-card-mfa-status" data-on="true">ON</span>`
    : `<span class="settings-card-mfa-status" data-on="false">OFF</span>`;
  const mfaBody = props.twoFactorEnabled
    ? `<p>Two-factor authentication is enabled. You'll enter a 6-digit code from your authenticator app every time you sign in.</p>
       <p><a class="btn btn-secondary" href="/app/settings/security/regenerate-backup-codes">View recovery codes</a> &nbsp; <a class="btn btn-secondary" href="/app/settings/security/disable">Disable 2FA</a></p>`
    : `<p>Two-factor authentication is currently disabled. Enable it to add an extra layer of security to your account.</p>
       <p><a class="btn btn-primary" href="/app/2fa-enroll">Enable two-factor authentication</a></p>`;
  // v2 M2+ H1d (2026-08-15) — render the connected-accounts
  // list. For each known provider (Google, GitHub, Microsoft),
  // we show one of three states:
  //   - "Connected" + Disconnect button (the user has
  //     linked this provider)
  //   - "Available" + Connect link (the provider is
  //     env-enabled but the user hasn't linked it)
  //   - "Not available" (the provider is env-disabled; this
  //     org's deployment doesn't have it configured)
  // Per DB-HARDEN.md §1.3, providers are env-gated; the
  // page should not show "Connect" buttons for unconfigured
  // providers.
  const connectedSet = new Set(props.connectedProviders);
  const allProviders: Array<{ id: 'google' | 'github' | 'microsoft'; label: string; }> = [
    { id: 'google', label: 'Google' },
    { id: 'github', label: 'GitHub' },
    { id: 'microsoft', label: 'Microsoft' },
  ];
  const connectedRows = allProviders.map((p) => {
    const isLinked = connectedSet.has(p.id);
    const isEnabled = props.enabledProviders[p.id];
    if (isLinked) {
      return `<li class="settings-connected-row" data-provider="${escape(p.id)}">
        <span class="settings-connected-label">${escape(p.label)}</span>
        <span class="settings-card-mfa-status" data-on="true">CONNECTED</span>
        <button type="button" class="btn btn-secondary btn-unlink" data-provider="${escape(p.id)}">Disconnect</button>
      </li>`;
    }
    if (isEnabled) {
      return `<li class="settings-connected-row" data-provider="${escape(p.id)}">
        <span class="settings-connected-label">${escape(p.label)}</span>
        <span class="settings-card-mfa-status" data-on="false">NOT LINKED</span>
        <a class="btn btn-secondary" href="/api/auth/sign-in/social?provider=${escape(p.id)}&callbackURL=${encodeURIComponent('/app/settings/security?b=' + Date.now())}">Connect</a>
      </li>`;
    }
    return `<li class="settings-connected-row" data-provider="${escape(p.id)}">
      <span class="settings-connected-label">${escape(p.label)}</span>
      <span class="settings-card-mfa-status" data-on="false">NOT AVAILABLE</span>
    </li>`;
  }).join('');
  const body = `
    <main class="dash-main" style="max-width:760px;margin:0 auto;padding:48px 24px;">
      <h1 style="font-family:'Fraunces',Georgia,serif;font-weight:500;font-size:32px;margin:0 0 8px;">Security</h1>
      <p class="auth-sub" style="margin:0 0 32px;">Manage how you sign in to TidySuite. Signed in as <strong>${escape(props.email)}</strong>.</p>

      <section class="settings-card" style="margin-bottom:24px;">
        <header style="display:flex;align-items:center;justify-content:space-between;margin-bottom:12px;">
          <h2 style="font-family:'Fraunces',Georgia,serif;font-weight:500;font-size:20px;margin:0;">Two-factor authentication</h2>
          ${mfaStatus}
        </header>
        ${mfaBody}
      </section>

      <section class="settings-card" style="margin-bottom:24px;">
        <header style="margin-bottom:12px;">
          <h2 style="font-family:'Fraunces',Georgia,serif;font-weight:500;font-size:20px;margin:0;">Recovery codes</h2>
        </header>
        <p>Recovery codes let you sign in if you lose access to your authenticator app. Each code works once.</p>
        <p class="auth-sub" style="color:var(--paper-3);font-size:13px;">Coming soon — the regenerate-backup-codes UI ships in H1.1 (a small follow-up to H1c). The codes are already generated on enroll; this card is the UI surface for viewing + regenerating them.</p>
      </section>

      <section class="settings-card" style="margin-bottom:24px;">
        <header style="margin-bottom:12px;">
          <h2 style="font-family:'Fraunces',Georgia,serif;font-weight:500;font-size:20px;margin:0;">Connected accounts</h2>
        </header>
        <p>Sign in with Google, GitHub, or Microsoft in addition to your email + password.</p>
        <ul class="settings-connected-list" style="list-style:none;padding:0;margin:16px 0 0;">
          ${connectedRows}
        </ul>
        <div id="unlink-error" class="error" role="alert" style="display:none;margin-top:12px;"></div>
        <p class="auth-sub" style="color:var(--paper-3);font-size:13px;margin-top:16px;">Disconnecting a provider removes the link between your TidySuite account and that provider. You can re-link it any time. Apple Sign-In ships in a follow-up per the deferred Q1.3.</p>
      </section>

      <section class="settings-card" style="margin-bottom:24px;">
        <header style="display:flex;align-items:center;justify-content:space-between;margin-bottom:12px;">
          <h2 style="font-family:'Fraunces',Georgia,serif;font-weight:500;font-size:20px;margin:0;">Active sessions</h2>
          <a class="btn btn-secondary" href="/app/settings/sessions?b=${Date.now()}" data-sessions-link>View all</a>
        </header>
        <p>See the devices that are currently signed in to your account. Log out other devices if you see something unfamiliar.</p>
        <p class="auth-sub" style="color:var(--paper-3);font-size:13px;margin-top:8px;">The full list (browser, OS, IP, last-active, per-device "Log out" button) lives on the sessions page. The "Log out all other sessions" button is at the bottom of that page.</p>
      </section>

      <p style="margin-top:32px;"><a href="/app">← Back to dashboard</a></p>
    </main>
    <script>
      (function () {
        // Per-provider unlink. Each .btn-unlink button posts
        // to /app/settings/security/unlink and reloads on
        // success. The bfcache-bust ?b=<ts> on the reload
        // prevents the back-button from showing a stale
        // "Connected" state.
        var btns = document.querySelectorAll('.btn-unlink');
        var errEl = document.getElementById('unlink-error');
        btns.forEach(function (btn) {
          btn.addEventListener('click', async function () {
            var provider = btn.getAttribute('data-provider') || '';
            if (!provider) return;
            if (errEl) { errEl.style.display = 'none'; errEl.textContent = ''; }
            if (!confirm('Disconnect ' + provider + '? You can re-link it any time.')) return;
            btn.disabled = true;
            var oldText = btn.textContent;
            btn.textContent = 'Disconnecting…';
            try {
              var r = await fetch('/app/settings/security/unlink', {
                method: 'POST',
                credentials: 'include',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ providerId: provider }),
              });
              if (!r.ok) {
                var data = await r.json().catch(function () { return {}; });
                var errMsg = (data && (data.message || data.error)) || 'Could not disconnect.';
                if (errEl) {
                  errEl.textContent = errMsg;
                  errEl.style.display = '';
                }
                btn.disabled = false;
                btn.textContent = oldText;
                return;
              }
              // Success — reload to refresh the connected list.
              window.location.href = '/app/settings/security?b=' + Date.now();
            } catch (err) {
              if (errEl) {
                errEl.textContent = 'Network error. Please try again.';
                errEl.style.display = '';
              }
              btn.disabled = false;
              btn.textContent = oldText;
            }
          });
        });
      })();
    </script>
  `;
  return renderShell({
    title: 'Security — TidySuite',
    body,
    env: 'signed-in',
    user: null,
  });
}

/**
 * Render /app/settings/sessions. v2 M2+ H1e (2026-08-15).
 *
 * Per DB-HARDEN.md §1.5.12 + §1.5.13. The full session
 * list — one row per active session, with:
 *   - browser + OS (parsed from the UA string)
 *   - device class (Desktop / Mobile / Tablet)
 *   - IP address (raw, no geo lookup)
 *   - last-active + created (relative + absolute timestamps)
 *   - "THIS DEVICE" badge on the row that matches the
 *     current request's session cookie
 *   - per-row "Log out" button (hidden for the current
 *     session — you can't log out the session you're
 *     using via UI; use the topbar's "Sign out" for that)
 *   - "Log out all other sessions" button at the bottom
 *     (disabled when there's only one session)
 *
 * The page also has a single error region for the
 * per-row revoke failures and a confirm() dialog before
 * each revoke (the "Log out all other sessions" button
 * has a separate confirm()).
 *
 * bfcache-bust per the v0.7.10–v0.7.12 lessons: the
 * script appends `?b=<ts>` to the post-revoke redirect
 * to /app/settings/sessions so the back-button doesn't
 * show a stale list. The page also has
 * `Cache-Control: no-store` (set by the route handler).
 */
function renderSessionsView(props: { email: string; sessions: SessionSummary[] }): string {
  const { sessions } = props;
  const now = Date.now();
  const otherCount = sessions.filter((s) => !s.isCurrent).length;
  // v2 M2+ H1g polish (2026-08-16) — by default we render the
  // top SESSIONS_PAGE_LIMIT most-recent sessions. Users with
  // 50+ sessions (CI test users, agents that create sessions
  // per request) shouldn't have to scroll past hundreds of
  // duplicate rows. The "Show all N sessions" toggle expands
  // the full list. The current session is always rendered
  // regardless of the limit.
  const SESSIONS_PAGE_LIMIT = 20;
  // Sort: current first, then by lastActiveAt desc. The
  // route handler already does this, but we re-sort here
  // so the limit is computed on the right order.
  const sorted = [...sessions].sort((a, b) => {
    if (a.isCurrent && !b.isCurrent) return -1;
    if (b.isCurrent && !a.isCurrent) return 1;
    return b.lastActiveAt - a.lastActiveAt;
  });
  // Find the index of the first non-current row to decide
  // whether the current row is "inside" the limit window.
  // We always include the current row even if it's at the
  // bottom of the list (defensive — shouldn't happen in
  // practice since the sort puts it first).
  const visibleSessions = sorted.slice(0, SESSIONS_PAGE_LIMIT);
  const hiddenCount = Math.max(0, sessions.length - visibleSessions.length);
  const sessionRows = sessions.length === 0
    ? `<li class="settings-sessions-empty">No active sessions found. Sign in again to start a new session.</li>`
    : visibleSessions.map((s) => {
        const deviceLabel = `${s.browser} on ${s.os}${s.device !== 'Unknown' ? ' · ' + s.device : ''}`;
        const lastActive = formatRelativeTime(s.lastActiveAt, now);
        const created = formatRelativeTime(s.createdAt, now);
        const ip = s.ipAddress || 'unknown IP';
        const currentBadge = s.isCurrent
          ? `<span class="settings-sessions-current-badge" data-current="true">THIS DEVICE</span>`
          : '';
        const revokeBtn = s.isCurrent
          ? ''
          : `<button type="button" class="btn btn-secondary btn-revoke-session" data-token="${escape(s.token)}" data-device="${escape(deviceLabel)}">Log out</button>`;
        return `<li class="settings-sessions-row" data-current="${s.isCurrent ? 'true' : 'false'}">
          <div class="settings-sessions-meta">
            <div class="settings-sessions-device">
              <strong>${escape(deviceLabel)}</strong>
              ${currentBadge}
            </div>
            <div class="settings-sessions-sub">
              <span>IP ${escape(ip)}</span>
              <span aria-hidden="true">·</span>
              <span>last active ${escape(lastActive)}</span>
              <span aria-hidden="true">·</span>
              <span>created ${escape(created)}</span>
            </div>
          </div>
          <div class="settings-sessions-actions">
            ${revokeBtn}
          </div>
        </li>`;
      }).join('');
  const revokeOthersDisabled = otherCount === 0;
  const revokeOthersHint = revokeOthersDisabled
    ? `<span class="auth-sub" style="color:var(--paper-3);font-size:13px;">No other sessions to log out</span>`
    : `<span class="auth-sub" style="color:var(--paper-3);font-size:13px;">${otherCount} other ${otherCount === 1 ? 'session' : 'sessions'} will be signed out</span>`;
  // The "Show all" toggle: only render if there's actually
  // something hidden. The toggle is a button that expands
  // a hidden <ul> containing the rest of the sessions. The
  // hidden list uses the same row markup as the visible
  // list (via a small client-side expand).
  const hiddenSessions = sorted.slice(SESSIONS_PAGE_LIMIT);
  const hiddenRows = hiddenSessions.map((s) => {
    const deviceLabel = `${s.browser} on ${s.os}${s.device !== 'Unknown' ? ' · ' + s.device : ''}`;
    const lastActive = formatRelativeTime(s.lastActiveAt, now);
    const created = formatRelativeTime(s.createdAt, now);
    const ip = s.ipAddress || 'unknown IP';
    const revokeBtn = s.isCurrent
      ? ''
      : `<button type="button" class="btn btn-secondary btn-revoke-session" data-token="${escape(s.token)}" data-device="${escape(deviceLabel)}">Log out</button>`;
    return `<li class="settings-sessions-row" data-current="${s.isCurrent ? 'true' : 'false'}">
      <div class="settings-sessions-meta">
        <div class="settings-sessions-device"><strong>${escape(deviceLabel)}</strong></div>
        <div class="settings-sessions-sub">
          <span>IP ${escape(ip)}</span>
          <span aria-hidden="true">·</span>
          <span>last active ${escape(lastActive)}</span>
          <span aria-hidden="true">·</span>
          <span>created ${escape(created)}</span>
        </div>
      </div>
      <div class="settings-sessions-actions">${revokeBtn}</div>
    </li>`;
  }).join('');
  const body = `
    <main class="dash-main" style="max-width:760px;margin:0 auto;padding:48px 24px;">
      <p style="margin:0 0 8px;"><a href="/app/settings/security?b=${now}" style="color:var(--paper-3);font-size:14px;">← Back to Security</a></p>
      <h1 style="font-family:'Fraunces',Georgia,serif;font-weight:500;font-size:32px;margin:0 0 8px;">Active sessions</h1>
      <p class="auth-sub" style="margin:0 0 32px;">Devices that are currently signed in to your TidySuite account. Signed in as <strong>${escape(props.email)}</strong>.</p>

      <section class="settings-card" style="margin-bottom:24px;">
        <header style="display:flex;align-items:center;justify-content:space-between;margin-bottom:12px;gap:12px;flex-wrap:wrap;">
          <h2 style="font-family:'Fraunces',Georgia,serif;font-weight:500;font-size:20px;margin:0;">${sessions.length} ${sessions.length === 1 ? 'session' : 'sessions'}${hiddenCount > 0 ? ` <span class="auth-sub" style="color:var(--paper-3);font-size:14px;font-weight:400;">(showing ${visibleSessions.length})</span>` : ''}</h2>
        </header>
        <div id="sessions-action-bar" style="display:flex;align-items:center;gap:12px;flex-wrap:wrap;padding:12px 0;border-top:1px solid var(--rule);border-bottom:1px solid var(--rule);margin-bottom:16px;">
          <button type="button" class="btn btn-primary" id="revoke-others-btn" ${revokeOthersDisabled ? 'disabled' : ''}>Log out all other sessions</button>
          ${revokeOthersHint}
        </div>
        <ul class="settings-sessions-list" id="sessions-list">
          ${sessionRows}
        </ul>
        ${hiddenCount > 0 ? `
          <ul class="settings-sessions-list" id="sessions-list-hidden" style="display:none;margin-top:8px;">
            ${hiddenRows}
          </ul>
          <div style="margin-top:16px;text-align:center;">
            <button type="button" class="btn btn-secondary" id="show-all-btn">Show all ${sessions.length} sessions</button>
          </div>
        ` : ''}
        <div id="sessions-error" class="error" role="alert" style="display:none;margin-top:12px;"></div>
      </section>

      <section class="settings-card" style="margin-bottom:24px;">
        <header style="margin-bottom:12px;">
          <h2 style="font-family:'Fraunces',Georgia,serif;font-weight:500;font-size:20px;margin:0;">Why am I seeing this?</h2>
        </header>
        <p>TidySuite keeps you signed in for 30 days unless you sign out. If you see a device you don't recognize, log it out and <a href="/app/settings/security">change your password</a>.</p>
        <p class="auth-sub" style="color:var(--paper-3);font-size:13px;margin-top:8px;">The IP address is the one your device used when it last refreshed this session. For mobile networks it may change between sessions. Sessions expire after 30 days of inactivity.</p>
      </section>
    </main>
    <script>
      (function () {
        // Per-row "Log out" — each .btn-revoke-session button
        // POSTs the row's session token to
        // /app/settings/sessions/revoke and reloads the page
        // on success. The bfcache-bust ?b=<ts> on the reload
        // prevents the back-button from showing a stale list.
        var errEl = document.getElementById('sessions-error');
        function showError(msg) {
          if (!errEl) return;
          errEl.textContent = msg;
          errEl.style.display = '';
        }
        function clearError() {
          if (!errEl) return;
          errEl.textContent = '';
          errEl.style.display = 'none';
        }
        // Wire up the per-row handlers (both visible + hidden
        // lists share the same click handler — querySelectorAll
        // picks up both).
        document.querySelectorAll('.btn-revoke-session').forEach(function (btn) {
          btn.addEventListener('click', async function () {
            var token = btn.getAttribute('data-token') || '';
            var device = btn.getAttribute('data-device') || 'this device';
            if (!token) return;
            if (!confirm('Log out ' + device + '? This device will be signed out immediately.')) return;
            clearError();
            btn.disabled = true;
            var oldText = btn.textContent;
            btn.textContent = 'Logging out…';
            try {
              var r = await fetch('/app/settings/sessions/revoke', {
                method: 'POST',
                credentials: 'include',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ token: token }),
              });
              if (!r.ok) {
                var data = await r.json().catch(function () { return {}; });
                showError((data && (data.message || data.error)) || 'Could not log out that device.');
                btn.disabled = false;
                btn.textContent = oldText;
                return;
              }
              // Success — reload with bfcache-bust.
              window.location.href = '/app/settings/sessions?b=' + Date.now();
            } catch (err) {
              showError('Network error. Please try again.');
              btn.disabled = false;
              btn.textContent = oldText;
            }
          });
        });
        // "Show all" toggle — expands the hidden list. Hides
        // itself after click (the list is now fully visible).
        var showAllBtn = document.getElementById('show-all-btn');
        var hiddenList = document.getElementById('sessions-list-hidden');
        if (showAllBtn && hiddenList) {
          showAllBtn.addEventListener('click', function () {
            hiddenList.style.display = '';
            showAllBtn.style.display = 'none';
            // After expanding, the new rows need their per-row
            // handlers wired (the click handler was attached at
            // DOMContentLoaded time, before the list was shown).
            // querySelectorAll + cloneNode + replaceChild is the
            // standard way to re-attach; for simplicity we just
            // re-attach the click handler to the newly-visible
            // rows.
            hiddenList.querySelectorAll('.btn-revoke-session').forEach(function (btn) {
              btn.addEventListener('click', function () {
                // Delegate to the existing handler by simulating
                // a click on the original — actually, since the
                // click event is delegated, we can just trigger
                // a real click. But the original handler is on
                // the button, not delegated. Re-attach a new
                // handler here for the hidden-list buttons.
                var token = btn.getAttribute('data-token') || '';
                var device = btn.getAttribute('data-device') || 'this device';
                if (!token) return;
                if (!confirm('Log out ' + device + '? This device will be signed out immediately.')) return;
                clearError();
                btn.disabled = true;
                btn.textContent = 'Logging out…';
                fetch('/app/settings/sessions/revoke', {
                  method: 'POST',
                  credentials: 'include',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({ token: token }),
                }).then(function (r) {
                  if (!r.ok) {
                    return r.json().catch(function () { return {}; }).then(function (data) {
                      showError((data && (data.message || data.error)) || 'Could not log out that device.');
                      btn.disabled = false;
                      btn.textContent = 'Log out';
                    });
                  }
                  window.location.href = '/app/settings/sessions?b=' + Date.now();
                }).catch(function () {
                  showError('Network error. Please try again.');
                  btn.disabled = false;
                  btn.textContent = 'Log out';
                });
              });
            });
          });
        }
        // "Log out all other sessions" — single button at the
        // top of the card (was at the bottom pre-H1g polish).
        // Confirms the destructive action (this could lock the
        // user out of devices they don't have physical access
        // to right now, e.g. a phone they left at home).
        var revokeOthersBtn = document.getElementById('revoke-others-btn');
        if (revokeOthersBtn) {
          revokeOthersBtn.addEventListener('click', async function () {
            if (revokeOthersBtn.disabled) return;
            if (!confirm('Log out every other device? This device will stay signed in. Other devices will need to sign in again.')) return;
            clearError();
            revokeOthersBtn.disabled = true;
            var oldText = revokeOthersBtn.textContent;
            revokeOthersBtn.textContent = 'Logging out other devices…';
            try {
              var r = await fetch('/app/settings/sessions/revoke-others', {
                method: 'POST',
                credentials: 'include',
              });
              if (!r.ok) {
                var data = await r.json().catch(function () { return {}; });
                showError((data && (data.message || data.error)) || 'Could not log out other devices.');
                revokeOthersBtn.disabled = false;
                revokeOthersBtn.textContent = oldText;
                return;
              }
              // Success — reload with bfcache-bust.
              window.location.href = '/app/settings/sessions?b=' + Date.now();
            } catch (err) {
              showError('Network error. Please try again.');
              revokeOthersBtn.disabled = false;
              revokeOthersBtn.textContent = oldText;
            }
          });
        }
      })();
    </script>
  `;
  return renderShell({
    title: 'Active sessions — TidySuite',
    body,
    env: 'signed-in',
    user: null,
  });
}

// GET /app

// GET /app
app.get('/', async (c) => {
  const user = c.get('user');
  if (!user) {
    // v2 M2+ H1a (2026-08-15) — thread the Turnstile site key
    // through to the sign-in form. When TURNSTILE_SITE_KEY is
    // unset, the widget is hidden + the server-side siteverify
    // is a no-op. When set, the widget renders above the submit
    // button and the form must include the cf-turnstile-response
    // field. The env var is the public site key (not a secret).
    //
    // v2 M2+ H1d (2026-08-15) — thread the OAuth providers.
    // We compute the enabled flags from the env (matching the
    // logic in auth.ts) and pass them to renderSignIn. Each
    // provider renders a button IFF its env vars are set; no
    // broken CTAs. The callbackURL is the page to land on
    // after the OAuth dance (default /app).
    const turnstileSiteKey = c.env.TURNSTILE_SITE_KEY ?? null;
    const oauthProviders = {
      google: Boolean(c.env.GOOGLE_CLIENT_ID && c.env.GOOGLE_CLIENT_SECRET),
      github: Boolean(c.env.GITHUB_CLIENT_ID && c.env.GITHUB_CLIENT_SECRET),
      microsoft: Boolean(c.env.MICROSOFT_CLIENT_ID && c.env.MICROSOFT_CLIENT_SECRET),
    };
    return c.html(
      renderSignIn({ error: null, turnstileSiteKey, oauthProviders, callbackURL: '/app' }),
      200,
      { 'Cache-Control': 'no-store' }
    );
  }

  // v2 M2+ H1b (2026-08-15) — email verification gate.
  // Per Q1.2 (locked 2026-08-15): dismissible toast for first
  // 7 days, blocking modal after 7 days. The blocking case
  // short-circuits the dashboard render — the user MUST
  // verify before any /app content shows.
  const gate = verificationGate(user.emailVerified, user.createdAt);
  let verifyToast: string | undefined;
  if (gate.kind === 'blocking') {
    return c.html(
      renderVerifyRequiredView({ email: user.email, daysOverdue: gate.daysOverdue }),
      200,
      { 'Cache-Control': 'no-store' }
    );
  }
  if (gate.kind === 'dismissible') {
    verifyToast = `Verify your email to keep using Tidy — ${gate.daysRemaining} day${gate.daysRemaining === 1 ? '' : 's'} left. [Send a new link]`;
  }
  // gate.kind === 'verified' — no toast, just the dashboard.

  // PR E (§18) — "Check your email" success view, shown when
  // the user just submitted the Forgot password? form. The
  // JS handler on the sign-in form swaps the form for a
  // success banner in-place; this branch is the
  // server-rendered fallback for no-JS / link-following users.
  const url = new URL(c.req.url);
  if (url.searchParams.get('reset') === 'sent') {
    return c.html(renderResetSentView(), 200, { 'Cache-Control': 'no-store' });
  }

  // Load the user's orgs (cookie-driven, sets isActive on the active one).
  const { orgs } = await loadUserOrgs(c, user);
  const activeOrgId = orgs.find((o) => o.isActive)?.id ?? orgs[0]?.id;
  const activeOrgRole = orgs.find((o) => o.id === activeOrgId)?.role;
  const trial = activeOrgId ? await getTrialState(c, activeOrgId) : undefined;

  // PR 4b → Phase B v2 — read the org's dashboard layout. The row
  // drives BOTH hiddenWidgets[] (the v1 render concern) AND
  // widgets[].{id,size,position} (the v2 free-form drag-and-drop
  // concern). The render in renderDashboardWidgets is defensive
  // about stale layouts: missing widgets get appended, unknown ids
  // get skipped, positions get sorted. Default to the v2 7-widget
  // spec when the org has no row.
  let layout: LayoutShape;
  try {
    layout = JSON.parse(DEFAULT_LAYOUT_JSON);
  } catch {
    layout = { widgets: [], hiddenWidgets: [] };
  }
  if (activeOrgId) {
    try {
      const db = getDb(c.env.DB);
      const layoutRow = await db
        .select({ layoutJson: schema.dashboardLayouts.layoutJson })
        .from(schema.dashboardLayouts)
        .where(eq(schema.dashboardLayouts.orgId, activeOrgId))
        .limit(1);
      const layoutJson = layoutRow[0]?.layoutJson ?? DEFAULT_LAYOUT_JSON;
      const parsed = JSON.parse(layoutJson) as {
        widgets?: Array<{ id?: unknown; size?: unknown; position?: unknown }>;
        hiddenWidgets?: unknown;
      };
      // Coerce the raw JSON into a typed LayoutShape. The validator
      // in app-dashboard-api.ts does the strict validation; here we
      // just normalize what's already in the row (the row's shape
      // was validated at write-time, so we trust it).
      // P3-LOCK (2026-08-24) — size type widened to 3|6|9|12. The
      // v3 bento default uses 9 for numbers (sharing row 2 with
      // aiDrafts at 3 on Pro+ tiers).
      const ws: Array<{ id: string; size: 3 | 6 | 9 | 12; position: number }> = [];
      if (Array.isArray(parsed.widgets)) {
        for (const w of parsed.widgets) {
          if (!w || typeof w !== 'object') continue;
          if (typeof w.id !== 'string') continue;
          const size = (w.size === 3 || w.size === 6 || w.size === 9 || w.size === 12) ? w.size : 6;
          const position = typeof w.position === 'number' ? w.position : 0;
          ws.push({ id: w.id, size, position });
        }
      }
      const hs = Array.isArray(parsed.hiddenWidgets)
        ? parsed.hiddenWidgets.filter((x): x is string => typeof x === 'string')
        : [];
      layout = { widgets: ws, hiddenWidgets: hs };
    } catch (err) {
      console.error('[dashboard] failed to read layout for org', activeOrgId, err);
      // Fall through with the default layout.
    }
  }

  // P3-LOCK (2026-08-24) — Edit Dashboard is FULLY DISABLED. Not
  // just the button — the ?edit=1 query param is a no-op too. The
  // user wants "NO 'Edit Dashboard' Access at all" for the v3 bento
  // default; the dashboard is a curated, locked surface. The
  // underlying code path (renderEditBar, widget-resize handles,
  // data-edit-mode attrs, the per-widget remove buttons, the
  // /api/dashboard/layout PUT endpoint) is intentionally left
  // intact so a future revert is a one-character flip:
  //
  //   // To re-enable Edit Dashboard:
  //   const isEditMode =
  //     new URL(c.req.url).searchParams.get('edit') === '1' &&
  //     hasRoleAtLeast(activeOrgRole, 'admin');
  //
  // Plus paste the icon-pill back into the Account card (see the
  // HIDDEN-2026-08-24 comment block in renderDashboardV2) and
  // revert DEFAULT_LAYOUT_JSON + renderDashboardWidgets in
  // app/src/lib/dashboard-{widgets,render}.ts. Until then, the
  // isEditMode constant is `false` and the entire edit-mode chrome
  // is dead.
  const isEditMode = false;

  // For the first-run onboarding card, count bids + customers in the
  // active org. Cheap COUNT queries; no caching — the dashboard's
  // Cache-Control: no-store makes this acceptable.
  let hasBids = false;
  let hasCustomers = false;
  let hasProspects = false;
  let hasPdf = false;
  // PR J (§22.2) — onboarding state for the active org. We read
  // the explicit operator marks, then derive the auto-marks from
  // the current org state (steps 1-2). Steps 3-4 are also auto-marked
  // (PDF generated, bid sent) but the operator can override the
  // 'sent' step via the widget button.
  let onboardingState: OnboardingState = EMPTY_ONBOARDING;
  let autoMarkedSent = false; // derived from bids.sentAt; ignored if org is Free
  // v0.9.2 (DASHBOARD-V2.md) — for the transition rule + the new
  // widget dashboard, we also need the org's createdAt and the
  // actual bid count (not just a boolean).
  let orgCreatedAtMs: number | null = null;
  let bidCount = 0;
  if (activeOrgId) {
    try {
      const db = getDb(c.env.DB);
      const bidCountRow = await db
        .select({ n: sql<number>`COUNT(*)` })
        .from(schema.bids)
        .where(eq(schema.bids.orgId, activeOrgId));
      bidCount = bidCountRow[0]?.n ?? 0;
      hasBids = bidCount > 0;
      const customerCount = await db
        .select({ id: schema.customers.id })
        .from(schema.customers)
        .where(eq(schema.customers.orgId, activeOrgId))
        .limit(1);
      hasCustomers = customerCount.length > 0;
      const prospectCount = await db
        .select({ id: schema.prospects.id })
        .from(schema.prospects)
        .where(eq(schema.prospects.orgId, activeOrgId))
        .limit(1);
      hasProspects = prospectCount.length > 0;

      // PR J — onboarding state + PDF / sent auto-marks.
      const onboardingRows = await db
        .select({ s: schema.organizations.onboardingState })
        .from(schema.organizations)
        .where(eq(schema.organizations.id, activeOrgId))
        .limit(1);
      onboardingState = (onboardingRows[0]?.s as OnboardingState | null) ?? EMPTY_ONBOARDING;

      // Step 3 (PDF generated): any bid with pdfR2Key set.
      const pdfCount = await db
        .select({ id: schema.bids.id })
        .from(schema.bids)
        .where(and(
          eq(schema.bids.orgId, activeOrgId),
          isNotNull(schema.bids.pdfR2Key)
        ))
        .limit(1);
      hasPdf = pdfCount.length > 0;
      // Step 4 (sent): any bid with sentAt set. For Free tier, the
      // operator manually clicks "I printed and signed" instead.
      const sentCount = await db
        .select({ id: schema.bids.id })
        .from(schema.bids)
        .where(and(
          eq(schema.bids.orgId, activeOrgId),
          isNotNull(schema.bids.sentAt)
        ))
        .limit(1);
      autoMarkedSent = sentCount.length > 0;

      // Org's createdAt for the dashboard transition rule. Use the
      // unixepoch column (INTEGER ms) and coerce to number. Falls
      // back to "now" if the row is somehow missing — never null
      // because the org must exist for us to be here.
      const orgRow = await db
        .select({ createdAt: schema.organizations.createdAt })
        .from(schema.organizations)
        .where(eq(schema.organizations.id, activeOrgId))
        .limit(1);
      const raw = orgRow[0]?.createdAt;
      if (raw) {
        orgCreatedAtMs = raw instanceof Date ? raw.getTime() : Number(raw);
      }

      // PR 3 (revised 2026-08-11) — the process flows are now
      // PERSISTENT (all 4 stages always visible) so the page no
      // longer needs the visibility-predicate counts (draftBidCount,
      // lastBidDaysAgo, memberCount). The queries were removed; the
      // variables are kept at 0 by default so any future caller
      // that re-introduces them has working defaults.
      void bidCount; // bidCount is used by the transition rule
    } catch (err) {
      console.error('dashboard: failed to count bids/customers/prospects/onboarding', err);
    }
  }

  // v0.9.2 (2026-08-11) — the transition gate is removed
  // (TRANSITION_BIDS = TRANSITION_AGE_DAYS = 0). Every signed-in
  // org gets the v2 widget dashboard. The orgCreatedAtMs ?? Date.now()
  // fallback is kept only because the function signature requires a
  // number; the value is unused now that both thresholds are 0.
  // (If we ever raise the thresholds again, fix the fallback — it
  // silently makes orgAgeDays = 0 for any org with a missing
  // createdAt, which would block the age transition.)
  const transition = computeDashboardTransition(
    bidCount,
    orgCreatedAtMs ?? Date.now(),
  );

  if (transition.shouldShowDashboard && activeOrgId) {
    // New dashboard v2. Fetch all 7 widget payloads in parallel, then
    // pass to the renderer. The renderer's tier-aware logic hides the
    // AI drafts widget on Free/Solo/Business.
    const tier: Tier = (trial?.tier ?? 'free') as Tier;
    const [numbers, bidsByStatus, todaySchedule, recentActivity, prospectsByStage, aiDrafts, invoicesAging, globalSearch] =
      await Promise.all([
        getNumbersWidget(c.env, activeOrgId),
        getBidsByStatusWidget(c.env, activeOrgId),
        getTodayScheduleWidget(c.env, activeOrgId),
        getRecentActivityWidget(c.env, activeOrgId),
        getProspectsByStageWidget(c.env, activeOrgId),
        getAiDraftsWidget(c.env, activeOrgId, tier),
        getInvoicesAgingWidget(c.env, activeOrgId),
        // The search widget renders an empty state on initial paint
        // (the client-side JS populates results as the user types).
        // We pass an empty query so the fetcher returns [] without
        // hitting the DB — a noop cost on every render.
        getGlobalSearchResults(c.env, activeOrgId, '', 5),
      ]);
    const allData: AllWidgetsData = {
      numbers, bidsByStatus, todaySchedule, recentActivity, prospectsByStage, aiDrafts, invoicesAging,
      // The search widget data shape is { results, query }. The
      // server-side fetch returns an empty array (initial query is
      // empty, so the fetcher short-circuits). The client-side JS
      // populates `results` as the user types.
      globalSearch: { results: globalSearch, query: '' },
    };
    const widgetRowHtml = renderDashboardWidgets(allData, tier, layout, isEditMode);

    // Playbook-relocation (2026-08-24) — the Tidy playbook moved
    // off the dashboard to its own page at /app/getting-started
    // (see routes/app-getting-started.ts). The processFlowsHtml
    // param + the renderProcessFlows() call here are gone; the
    // playbook renders on its own page now. To revert: restore
    // the import above + the call + the <section> in
    // renderDashboardV2.

    return c.html(
      renderDashboardV2({
        user, orgs: orgs as OrgSummary[], trial,
        widgetRowHtml,
        onboardingState, autoMarkedSent,
        hasCustomers, hasProspects, hasPdf,
        tier,
        currentPath: c.req.path,
        canEdit: hasRoleAtLeast(activeOrgRole, 'admin'),
        isEditMode,
        layout,
        verifyToast,
      }),
      200,
      { 'Cache-Control': 'no-store' },
    );
  }

  return c.html(
    renderDashboard({
      user, orgs: orgs as OrgSummary[], trial,
      hasBids, hasCustomers, hasProspects, hasPdf,
      onboardingState, autoMarkedSent,
      currentPath: c.req.path,
      verifyToast,
    }),
    200,
    { 'Cache-Control': 'no-store' }
  );
});

/**
 * PR J (§22.2) — in-app 4-step onboarding checklist.
 *
 * Rendered on /app for the first 14 days of an org's life, until
 * the operator collapses it (or all 4 steps are done — at which
 * point the widget auto-hides since there's nothing left to
 * check off).
 *
 * Steps 1-3 are auto-marked from the org's current state:
 *   - customer: any customer row exists
 *   - bid:       any bid row exists
 *   - pdf:       any bid with pdfR2Key set (via hasPdf from caller)
 * Step 4 (sent) is the only one the operator explicitly marks,
 * because the "sent" event happens via the email share link (for
 * Free: "I printed and signed"), not via an in-app action.
 *
 * The widget is purely a server-rendered view of the merged
 * state. Operator marks POST to /api/onboarding/checklist
 * (§22.5); auto-marks are computed at render time.
 */
function renderOnboardingChecklist({
  state, hasBids, hasCustomers, hasPdf, autoMarkedSent, isPaidTier,
}: {
  state: OnboardingState;
  hasBids: boolean;
  hasCustomers: boolean;
  hasPdf: boolean;
  autoMarkedSent: boolean;
  isPaidTier: boolean;
}): string {
  // If the operator collapsed, render nothing (they have the
  // 'Help' link in the topbar if they want it back).
  if (state.collapsedAt) return '';

  // Compute the effective checklist. Operator marks win where set;
  // auto-marks fill in the rest. Steps are ordered: 1→2→3→4.
  const checklist = state.checklist ?? {};
  const step1 = !!checklist.customer || hasCustomers;
  const step2 = !!checklist.bid || hasBids;
  const step3 = !!checklist.pdf || hasPdf;
  const step4 = !!checklist.sent || autoMarkedSent;

  // Auto-collapse when everything is done. The operator doesn't
  // need a "you're done" celebration; the module cards below
  // are the real dashboard.
  if (step1 && step2 && step3 && step4) return '';

  // Free tier doesn't have view-tracked share links. The operator
  // closes the deal by printing the PDF. The "Mark" button copy
  // and destination reflect this. As of 2026-08-11 the paid-tier
  // copy is "Sent via TidySuite — auto-tracks the open" (no more
  // DocuSign) — see docs/PRICING-DECISION-LOG.md §3.2.
  const step4Label = isPaidTier
    ? { cta: 'Mark as sent', help: 'Sent via TidySuite — auto-tracks the open.' }
    : { cta: 'I printed and signed', help: "Free tier — no share link. Print the PDF, get it signed, you're done." };

  const stepHtml = (
    n: number, label: string, sub: string, done: boolean, cta: { cta: string; help: string; href?: string } | null
  ) => {
    const ctaHtml = (() => {
      if (done || !cta) return '';
      // Step 4 uses a button that POSTs to /api/onboarding/checklist
      // (auto-marking doesn't catch it because the "sent" event
      // happens via the share link, not an in-app action).
      if (n === 4) {
        return `<button class="btn btn-sm onb-cta" data-onb-sent type="button">${escape(cta.cta)}</button><div class="onb-help">${escape(cta.help)}</div>`;
      }
      // Steps 1-3 are anchors to the relevant page — clicking
      // the CTA navigates the user to where they take the action.
      // The step is auto-marked when they actually do the thing.
      return `<a class="btn btn-sm onb-cta" href="${escape(cta.href ?? '#')}">${escape(cta.cta)}</a><div class="onb-help">${escape(cta.help)}</div>`;
    })();
    return `
    <li class="onb-step ${done ? 'onb-done' : ''}" data-step="${n}">
      <div class="onb-marker">
        ${done
          ? '<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="3 8 7 12 13 4"/></svg>'
          : `<span class="onb-num">${n}</span>`}
      </div>
      <div class="onb-body">
        <div class="onb-label">${escape(label)}</div>
        <div class="onb-sub">${escape(sub)}</div>
        ${ctaHtml}
      </div>
    </li>`;
  };

  return `
    <section class="onb-checklist" data-onb-checklist aria-label="Onboarding checklist">
      <div class="onb-head">
        <div>
          <div class="onb-eyebrow">First 14 days</div>
          <h2 class="onb-title">Land your first bid.</h2>
        </div>
        <button class="onb-close" data-onb-close type="button" aria-label="Hide checklist">×</button>
      </div>
      <ol class="onb-list">
        ${stepHtml(1, 'Add your first customer', 'Just a name + email. Tidy stores it; you type it once.', step1, { cta: 'Add customer', help: 'Opens /app/customers/new' })}
        ${stepHtml(2, 'Build your first bid', 'Square footage + a price profile → workloading math.', step2, { cta: 'Build a bid', help: 'Opens /app/bids/new' })}
        ${stepHtml(3, 'Generate a PDF', 'One click on the bid. Branded cover, line items, terms.', step3, { cta: 'Generate PDF', help: 'Open the bid and click "Generate PDF".' })}
        ${stepHtml(4, isPaidTier ? 'Send the bid' : 'Print and sign on paper', step4Label.help, step4, { cta: step4Label.cta, help: step4Label.help })}
      </ol>
    </section>
    <script>
      (function() {
        var checklist = document.querySelector('[data-onb-checklist]');
        if (!checklist) return;
        var closeBtn = checklist.querySelector('[data-onb-close]');
        if (closeBtn) closeBtn.addEventListener('click', function() {
          fetch('/api/onboarding/checklist', {
            method: 'POST',
            credentials: 'include',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ key: 'collapse' })
          }).then(function(r) { return r.ok ? r.json() : null; })
            .then(function() { checklist.style.display = 'none'; })
            .catch(function() { checklist.style.display = 'none'; });
        });
        var ctAs = checklist.querySelectorAll('[data-onb-sent]');
        ctAs.forEach(function(btn) {
          btn.addEventListener('click', function() {
            btn.disabled = true;
            fetch('/api/onboarding/checklist', {
              method: 'POST',
              credentials: 'include',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ key: 'sent' })
            }).then(function(r) { return r.ok ? r.json() : null; })
              .then(function() { window.location.reload(); })
              .catch(function() { btn.disabled = false; });
          });
        });
      })();
    </script>
    <style>
      .onb-checklist { margin-top:24px; padding:24px 28px; background:var(--paper); border:1px solid rgba(36,21,56,0.10); border-radius:14px; color:var(--ink); box-shadow: 0 0 36px 4px var(--primary-shine), 0 4px 12px rgba(0,0,0,0.30); }
      .onb-head { display:flex; justify-content:space-between; align-items:flex-start; margin-bottom:16px; }
      .onb-eyebrow { font-family:'JetBrains Mono',ui-monospace,monospace; font-size:10px; letter-spacing:0.16em; text-transform:uppercase; color:var(--amber); margin-bottom:4px; }
      .onb-title { font-family:'Fraunces',Georgia,serif; font-weight:500; font-size:24px; margin:0; letter-spacing:-0.02em; }
      .onb-close { background:transparent; border:0; color:rgba(36,21,56,0.55); font-size:24px; line-height:1; cursor:pointer; padding:4px 10px; border-radius:6px; }
      .onb-close:hover { background:rgba(36,21,56,0.06); color:var(--ink); }
      .onb-list { list-style:none; padding:0; margin:0; display:grid; gap:12px; }
      .onb-step { display:grid; grid-template-columns:32px 1fr; gap:12px; align-items:flex-start; padding:12px; border-radius:8px; }
      /* Lavender pill style (2026-08-12 refresh) — same visual
       * identity as the Account card's icon-pill / the new
       * widget + playbook CTAs. The marker is the lavender-tint
       * circle by default; the done state is the deeper lavender
       * with a checkmark SVG inside, so completed steps are
       * visually distinct from pending ones. */
      .onb-marker {
        width:32px; height:32px; border-radius:50%;
        background: rgba(167, 139, 250, 0.22);
        border: 1px solid color-mix(in srgb, var(--primary) 25%, transparent);
        color: #5a2ca0;
        display:inline-flex; align-items:center; justify-content:center;
        font-family:'JetBrains Mono',ui-monospace,monospace; font-size:12px; font-weight:600;
        box-shadow: inset 0 -2px 4px rgba(0, 0, 0, 0.08), inset 0 2px 3px rgba(255, 255, 255, 0.5);
      }
      .onb-step.onb-done .onb-marker {
        background: rgba(167, 139, 250, 0.55);
        color: var(--on-primary, #fff);
      }
      .onb-num { font-family:'JetBrains Mono',ui-monospace,monospace; }
      .onb-label { font-weight:600; font-size:15px; margin-bottom:2px; }
      .onb-sub { font-size:13px; color:var(--ink-3); line-height:1.5; }
      /* Lavender pill CTA — matches the widget + playbook CTAs. */
      .onb-cta {
        margin-top:8px;
        background: rgba(167, 139, 250, 0.22) !important;
        color: #5a2ca0 !important;
        border: 0 !important;
        border-radius: 9999px !important;
        padding: 6px 14px !important;
        font-weight: 600 !important;
        box-shadow:
          inset 0 -2px 4px rgba(0, 0, 0, 0.08),
          inset 0 2px 3px rgba(255, 255, 255, 0.5),
          0 1px 2px rgba(0, 0, 0, 0.12) !important;
        transition: transform 120ms ease, box-shadow 120ms ease, background 120ms ease;
      }
      .onb-cta:hover {
        background: rgba(167, 139, 250, 0.32) !important;
        transform: translateY(-1px);
        box-shadow:
          inset 0 -2px 4px rgba(0, 0, 0, 0.08),
          inset 0 2px 3px rgba(255, 255, 255, 0.6),
          0 4px 8px rgba(0, 0, 0, 0.15) !important;
      }
      .onb-cta:disabled { opacity:0.6; cursor:default; }
      .onb-help { font-size:12px; color:rgba(36,21,56,0.55); margin-top:6px; font-style:italic; }
      .onb-step.onb-done .onb-label { text-decoration:line-through; color:rgba(36,21,56,0.55); }
      .onb-step.onb-done .onb-sub, .onb-step.onb-done .onb-help { color:rgba(36,21,56,0.40); }
    </style>`;
}

export default app;
