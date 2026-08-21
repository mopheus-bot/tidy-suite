/**
 * Tests for v2 M2+ H7d.4 (2026-08-16) — /portal/settings
 * sub-nav + active sessions page.
 *
 * Per DB-HARDEN.md §7.13 (H7d plan) + §7.12 gaps #6 + #9:
 *   H7d.4 ships:
 *     - A new /portal/settings overview page with a sub-nav
 *     - The sub-nav links to: Overview, Password, Active
 *       sessions (live), Email preferences (soon),
 *       Notifications (soon), Account (soon)
 *     - A new /portal/settings/sessions page that lists
 *       the customer's active sessions with a "THIS
 *       DEVICE" badge on the current row
 *     - A new POST /portal/settings/sessions/revoke
 *       endpoint that revokes a non-current session
 *     - The H7c.3c /portal/settings/password page gets
 *       the sub-nav (it was the only settings page
 *       before H7d.4)
 *     - The dashboard's "Settings" link (was: "Set a
 *       password") points to /portal/settings (the
 *       overview)
 *
 * H7d.4 test scope (~6 new tests, target 1399 -> 1405):
 *   - 1 source-read on portal-auth.ts: the new
 *     listCustomerPortalSessions + revokeCustomerPortalSession
 *     helpers exist
 *   - 1 source-read on portal.ts: the new /portal/settings
 *     + /portal/settings/sessions + /portal/settings/sessions/revoke
 *     routes
 *   - 1 source-read on portal.ts: the settings sub-nav
 *     is rendered on all 3 settings pages
 *   - 1 source-read on portal.ts: the dashboard "Settings"
 *     link now points to /portal/settings (was:
 *     /portal/settings/password)
 *   - 1 source-read on portal-render.ts: the .settings-nav
 *     + .settings-list + .sessions-list + .session-row CSS
 *   - 1 source-read on DB-HARDEN.md: §7.13.4 H7d.4 closeout
 */

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const APP_DIR = join(import.meta.dirname, '..', '..');
const PORTAL_AUTH_TS = readFileSync(
  join(APP_DIR, 'src/lib/portal-auth.ts'),
  'utf-8'
);
const PORTAL_TS = readFileSync(join(APP_DIR, 'src/routes/portal.ts'), 'utf-8');
const PORTAL_RENDER_TS = readFileSync(
  join(APP_DIR, 'src/lib/portal-render.ts'),
  'utf-8'
);
const DB_HARDEN_MD = readFileSync(
  join(APP_DIR, '..', 'docs/archive/2026-08-closed-sessions/DB-HARDEN.md'),
  'utf-8'
);

describe('v2 M2+ H7d.4 — /portal/settings sub-nav + active sessions page (2026-08-16)', () => {
  // ------------------------------------------------------------------
  // §1. portal-auth.ts — listCustomerPortalSessions + revokeCustomerPortalSession
  // ------------------------------------------------------------------
  describe('portal-auth.ts — listCustomerPortalSessions + revokeCustomerPortalSession helpers', () => {
    it('exports listCustomerPortalSessions(db, customerId, currentToken) returning sessions with isCurrent flag', () => {
      // The new helper. Takes the current token to set the
      // isCurrent flag on the matching session.
      expect(PORTAL_AUTH_TS).toMatch(
        /export async function listCustomerPortalSessions\([\s\S]*?customerId: string,[\s\S]*?currentToken: string/
      );
      // The return type has the isCurrent flag.
      expect(PORTAL_AUTH_TS).toMatch(
        /export type CustomerPortalSessionRow = \{[\s\S]*?isCurrent: boolean/
      );
      // The helper filters out expired sessions. The
      // literal in the file is `expiresAt > ${new Date(now)...}`
      // (the column ref is on the same line as the >).
      expect(PORTAL_AUTH_TS).toMatch(
        /listCustomerPortalSessions[\s\S]{0,800}expiresAt\} > \$\{new Date\(now\)\.toISOString\(\)\}/
      );
      // The isCurrent is set by token comparison.
      expect(PORTAL_AUTH_TS).toMatch(
        /isCurrent: r\.token === currentToken/
      );
    });

    it('exports revokeCustomerPortalSession(db, sessionId, customerId) that deletes a single session', () => {
      // The new helper. Takes sessionId + customerId (for
      // defense in depth — the customerId filter prevents
      // a user from revoking another customer's session).
      expect(PORTAL_AUTH_TS).toMatch(
        /export async function revokeCustomerPortalSession\([\s\S]*?sessionId: string,[\s\S]*?customerId: string/
      );
      // The helper uses both the id + the customerId in
      // the WHERE clause (defense in depth).
      expect(PORTAL_AUTH_TS).toMatch(
        /revokeCustomerPortalSession[\s\S]*?customerPortalSessions\.id[\s\S]*?customerPortalSessions\.customerId/
      );
    });
  });

  // ------------------------------------------------------------------
  // §2. portal.ts — the new routes
  // ------------------------------------------------------------------
  describe('portal.ts — new /portal/settings + /portal/settings/sessions + revoke routes', () => {
    it('has GET /portal/settings (overview page)', () => {
      // The new route.
      expect(PORTAL_TS).toMatch(
        /portal\.get\(['"]\/settings['"],\s*requireCustomer/
      );
      // The overview page renders the sub-nav with 'overview' active.
      expect(PORTAL_TS).toMatch(
        /renderSettingsNav\(['"]overview['"]\)/
      );
    });

    it('has GET /portal/settings/sessions (active sessions list)', () => {
      // The new route.
      expect(PORTAL_TS).toMatch(
        /portal\.get\(['"]\/settings\/sessions['"],\s*requireCustomer/
      );
      // It calls listCustomerPortalSessions.
      expect(PORTAL_TS).toMatch(
        /listCustomerPortalSessions\(db, customer\.customerId, customer\.token\)/
      );
      // The "THIS DEVICE" badge.
      expect(PORTAL_TS).toMatch(/session-current-badge/);
      // The "Log out" button (hidden on current row).
      expect(PORTAL_TS).toMatch(/session-revoke-btn/);
      // The audit action 'sessions_viewed' fires.
      expect(PORTAL_TS).toMatch(/action:\s*['"]sessions_viewed['"]/);
    });

    it('has POST /portal/settings/sessions/revoke (revoke a non-current session)', () => {
      // The new route.
      expect(PORTAL_TS).toMatch(
        /portal\.post\(['"]\/settings\/sessions\/revoke['"],\s*requireCustomer/
      );
      // The route refuses to revoke the current session
      // (returns 403 'cannot_revoke_current').
      expect(PORTAL_TS).toMatch(
        /cannot_revoke_current/
      );
      // The route returns 404 if the session doesn't exist.
      expect(PORTAL_TS).toMatch(
        /not_found/
      );
      // The audit action 'session_revoked_other' fires.
      expect(PORTAL_TS).toMatch(/action:\s*['"]session_revoked_other['"]/);
    });
  });

  // ------------------------------------------------------------------
  // §3. portal.ts — the settings sub-nav renders on all 3 pages
  // ------------------------------------------------------------------
  describe('portal.ts — the settings sub-nav renders on all 3 settings pages', () => {
    it('the renderSettingsNav helper is called on the overview + password + sessions pages with the right active slug', () => {
      // Overview.
      expect(PORTAL_TS).toMatch(/renderSettingsNav\(['"]overview['"]\)/);
      // Password.
      expect(PORTAL_TS).toMatch(/renderSettingsNav\(['"]password['"]\)/);
      // Sessions.
      expect(PORTAL_TS).toMatch(/renderSettingsNav\(['"]sessions['"]\)/);
      // The helper has the 6 nav items.
      expect(PORTAL_TS).toMatch(
        /slug: 'overview'[\s\S]*?slug: 'password'[\s\S]*?slug: 'sessions'[\s\S]*?slug: 'email'[\s\S]*?slug: 'notifications'[\s\S]*?slug: 'delete'/
      );
    });
  });

  // ------------------------------------------------------------------
  // §4. portal.ts — the dashboard "Settings" link
  // ------------------------------------------------------------------
  describe('portal.ts — the dashboard "Settings" link now points to /portal/settings', () => {
    it('the dashboard has a Settings link to /portal/settings wrapped in a .dashboard-actions row', () => {
      // v2 M2+ H7d.9 (2026-08-16) — The Settings link
      // moved out of the signout form + dropped the
      // .signout-btn class (which made it visually
      // identical to the "Sign out" button). The link
      // now uses the .dashboard-action class + sits
      // inside a .dashboard-actions wrapper that's a
      // sibling of the signout <form>.
      expect(PORTAL_TS).toMatch(
        /class="dashboard-actions"/
      );
      expect(PORTAL_TS).toMatch(
        /class="dashboard-action"\s+href="\/portal\/settings"/
      );
      // The signout form is now its own element (not
      // wrapping the Settings link). The form has the
      // .dashboard-action-form class + action="/portal/logout".
      expect(PORTAL_TS).toMatch(
        /<form class="dashboard-action-form" method="post" action="\/portal\/logout">/
      );
      // The old .signout-form / .signout-btn classes
      // are GONE from the dashboard (they still exist
      // in the CSS for backward compat, but no route
      // renders them).
      // We assert the absence of .signout-form on the
      // dashboard by checking the dashboard content
      // (the card with the action row).
      const dashboardMarker = 'Welcome back';
      const dashboardIdx = PORTAL_TS.indexOf(dashboardMarker);
      expect(dashboardIdx).toBeGreaterThan(0);
      // Slice from the dashboard marker to the end of
      // the card div (the action row is the last child
      // of the dashboard card). 800 chars is a safe
      // window for the action row + closing tags.
      const dashboardTail = PORTAL_TS.slice(dashboardIdx, dashboardIdx + 1500);
      expect(dashboardTail).not.toMatch(/class="signout-form"/);
      expect(dashboardTail).not.toMatch(/class="signout-btn"/);
    });
  });

  // ------------------------------------------------------------------
  // §5. portal-render.ts — the .settings-nav + .sessions-list CSS
  // ------------------------------------------------------------------
  describe('portal-render.ts — the .settings-nav + .sessions-list CSS', () => {
    it('exports the .settings-nav + .settings-nav-item + .settings-list + .session-row styles', () => {
      // The sub-nav.
      expect(PORTAL_RENDER_TS).toMatch(/\.settings-nav\s*\{/);
      // The nav-item rule applies to the inner <a> tag
      // (the .settings-nav-item class is on the <li>).
      expect(PORTAL_RENDER_TS).toMatch(/\.settings-nav-item a\s*\{/);
      // The active state.
      expect(PORTAL_RENDER_TS).toMatch(/\.settings-nav-item\.active a\s*\{/);
      // The disabled state.
      expect(PORTAL_RENDER_TS).toMatch(/\.settings-nav-item-disabled\s*\{/);
      // The "soon" badge.
      expect(PORTAL_RENDER_TS).toMatch(/\.settings-nav-soon\s*\{/);
      // The settings list (overview).
      expect(PORTAL_RENDER_TS).toMatch(/\.settings-list\s*\{/);
      expect(PORTAL_RENDER_TS).toMatch(/\.settings-list-soon\s*\{/);
      // The sessions list.
      expect(PORTAL_RENDER_TS).toMatch(/\.sessions-list\s*\{/);
      expect(PORTAL_RENDER_TS).toMatch(/\.session-row\s*\{/);
      expect(PORTAL_RENDER_TS).toMatch(/\.session-row-current\s*\{/);
      expect(PORTAL_RENDER_TS).toMatch(/\.session-current-badge\s*\{/);
      expect(PORTAL_RENDER_TS).toMatch(/\.session-revoke-btn\s*\{/);
    });
  });

  // ------------------------------------------------------------------
  // §6. DB-HARDEN.md — the §7.13.4 H7d.4 closeout
  // ------------------------------------------------------------------
  describe('DB-HARDEN.md — the §7.13.4 H7d.4 closeout', () => {
    it('has the §7.13.4 H7d.4 closeout + mentions listCustomerPortalSessions + the settings sub-nav', () => {
      // The closeout section header.
      expect(DB_HARDEN_MD).toMatch(
        /### 7\.13\.4 H7d\.4[\s\S]*?SHIPPED 2026-08-16/,
      );
      // The closeout mentions the new helper.
      expect(DB_HARDEN_MD).toMatch(/listCustomerPortalSessions/);
      // The closeout mentions the sub-nav.
      expect(DB_HARDEN_MD).toMatch(/settings sub-nav/);
      // The closeout mentions the active sessions page.
      expect(DB_HARDEN_MD).toMatch(/active sessions/);
    });
  });
});
