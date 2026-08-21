/**
 * Tests for v2 M2+ H7d.5 (2026-08-16) — Password login form
 * + account locked UX on /portal/login.
 *
 * Per DB-HARDEN.md §7.13 (H7d plan) + §7.12 gap #10:
 *   H7d.5 adds a "Sign in with password" form to
 *   /portal/login (below the magic-link form, separated
 *   by an "or" divider). The form posts to the H7b
 *   /api/customer/login endpoint. The lockout UX surfaces
 *   the 429 account_locked response with a friendly
 *   "Your account is temporarily locked. Try again in N
 *   minutes" message (uses the response's retryAfterMs).
 *
 * H7d.5 test scope (~7 new tests, target 1405 -> 1412):
 *   - 1 source-read on portal.ts: the password form
 *     renders below the magic-link form with the
 *     "or" divider
 *   - 1 source-read on portal.ts: the password form
 *     posts to /api/customer/login
 *   - 1 source-read on portal.ts: the 429 account_locked
 *     response surfaces the "Try again in N minutes"
 *     message
 *   - 1 source-read on portal.ts: the 401 no_password
 *     response surfaces the magic-link-suggestion message
 *   - 1 source-read on portal.ts: the email field is
 *     shared between the magic-link + password forms
 *   - 1 source-read on portal-render.ts: the .login-divider
 *     CSS exists
 *   - 1 source-read on DB-HARDEN.md: §7.13.5 H7d.5 closeout
 */

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const APP_DIR = join(import.meta.dirname, '..', '..');
const PORTAL_TS = readFileSync(join(APP_DIR, 'src/routes/portal.ts'), 'utf-8');
const PORTAL_RENDER_TS = readFileSync(
  join(APP_DIR, 'src/lib/portal-render.ts'),
  'utf-8'
);
// DB-HARDEN.md canonical + the per-PR implementation log archive.
// PR 3 (2026-08-19) moved the SHIPPED closeout sections into the
// archive; tests that pin the closeout content read both files so
// the canonical-trim doesn't break the source-read assertions.
const DB_HARDEN_MD = readFileSync(
  join(APP_DIR, '..', 'docs/archive/2026-08-closed-sessions/DB-HARDEN.md'),
  'utf-8'
);
const DB_HARDEN_IMPL_LOG = readFileSync(
  join(APP_DIR, '..', 'docs/archive/2026-08-closed-sessions/DB-HARDEN-implementation-log.md'),
  'utf-8'
);

describe('v2 M2+ H7d.5 — password login form + account locked UX (2026-08-16)', () => {
  // ------------------------------------------------------------------
  // §1. portal.ts — the password form renders below the magic-link form
  // ------------------------------------------------------------------
  describe('portal.ts — the password form renders below the magic-link form with the "or" divider', () => {
    it('renderLoginPage renders both forms + the divider + the password form posts to /api/customer/login', () => {
      // The magic-link form is still there.
      expect(PORTAL_TS).toMatch(/id="login-form"[\s\S]*?action="\/api\/customer\/magic-link\/request"/);
      // The "or" divider sits between the 2 forms.
      expect(PORTAL_TS).toMatch(/<div class="login-divider"><span>or<\/span><\/div>/);
      // The password form posts to /api/customer/login.
      expect(PORTAL_TS).toMatch(/<form id="password-form"[\s\S]*?action="\/api\/customer\/login"/);
      // The password form has email + password inputs.
      expect(PORTAL_TS).toMatch(/<input[\s\S]*?id="email-password"[\s\S]*?name="email"/);
      expect(PORTAL_TS).toMatch(/<input[\s\S]*?id="password"[\s\S]*?name="password"[\s\S]*?type="password"/);
      // The "Sign in with password" button.
      expect(PORTAL_TS).toMatch(/<button id="password-submit-btn" type="submit" class="cta">Sign in with password<\/button>/);
    });
  });

  // ------------------------------------------------------------------
  // §2. portal.ts — the 429 account_locked UX
  // ------------------------------------------------------------------
  describe('portal.ts — the 429 account_locked response surfaces the "Try again in N minutes" message', () => {
    it('the password-form script handles 429 + account_locked + uses retryAfterMs', () => {
      // The 429 account_locked branch. We use a more
      // specific regex that matches BOTH `429` and
      // `account_locked` on the same line (the magic-link
      // 429 branch in renderLoginPage uses a different
      // structure — this is the password-form branch).
      expect(PORTAL_TS).toMatch(
        /res\.status === 429 && res\.body && res\.body\.error === 'account_locked'/
      );
      // The "Your account is temporarily locked" message.
      expect(PORTAL_TS).toMatch(
        /Your account is temporarily locked because of too many failed sign-in attempts/
      );
      // The retryAfterMs is used.
      expect(PORTAL_TS).toMatch(
        /retryAfterMs/
      );
      // The "Try again in N minute(s)" phrasing.
      expect(PORTAL_TS).toMatch(
        /Try again in ' \+ retryMin \+ ' minute/
      );
    });
  });

  // ------------------------------------------------------------------
  // §3. portal.ts — the 401 no_password UX
  // ------------------------------------------------------------------
  describe('portal.ts — the 401 no_password response suggests the magic-link flow', () => {
    it('the password-form script handles 401 + no_password + suggests the magic-link flow', () => {
      // The 401 no_password branch.
      expect(PORTAL_TS).toMatch(
        /res\.status === 401 && res\.body && res\.body\.error === 'no_password'/
      );
      // The "No password is set" message.
      expect(PORTAL_TS).toMatch(
        /No password is set for this account/
      );
      // The "use the magic-link sign-in above" suggestion.
      expect(PORTAL_TS).toMatch(
        /Use the magic-link sign-in above/
      );
    });
  });

  // ------------------------------------------------------------------
  // §4. portal.ts — the email field is shared between forms
  // ------------------------------------------------------------------
  describe('portal.ts — the email field is shared between the magic-link + password forms', () => {
    it('the inline script syncs the email field across both forms (user types once)', () => {
      // The 2 email inputs are linked: typing in one
      // updates the other (so the user doesn't enter
      // the email twice).
      expect(PORTAL_TS).toMatch(
        /mlEmail\.addEventListener\('input'/
      );
      expect(PORTAL_TS).toMatch(
        /emailInput\.addEventListener\('input'/
      );
    });
  });

  // ------------------------------------------------------------------
  // §5. portal.ts — the password-form success handler
  // ------------------------------------------------------------------
  describe('portal.ts — the password-form success handler navigates to /portal/dashboard with bfcache-bust', () => {
    it('on success, the page navigates to /portal/dashboard?b=<ts> (bfcache-bust)', () => {
      // The success branch navigates with bfcache-bust.
      expect(PORTAL_TS).toMatch(
        /window\.location\.href = '\/portal\/dashboard\?b=' \+ Date\.now\(\)/
      );
    });
  });

  // ------------------------------------------------------------------
  // §6. portal-render.ts — the .login-divider CSS
  // ------------------------------------------------------------------
  describe('portal-render.ts — the .login-divider CSS', () => {
    it('exports the .login-divider style (a horizontal line with "or" centered between the 2 forms)', () => {
      // The class.
      expect(PORTAL_RENDER_TS).toMatch(/\.login-divider\s*\{/);
      // The horizontal line pseudo-elements.
      expect(PORTAL_RENDER_TS).toMatch(/\.login-divider::before[\s\S]*?background:/);
      expect(PORTAL_RENDER_TS).toMatch(/\.login-divider::after[\s\S]*?background:/);
    });
  });

  // ------------------------------------------------------------------
  // §7. DB-HARDEN.md — the §7.13.5 H7d.5 closeout
  // ------------------------------------------------------------------
  describe('DB-HARDEN.md — the §7.13.5 H7d.5 closeout', () => {
    it('has the §7.13.5 H7d.5 closeout + mentions the password form + the account_locked UX', () => {
      // The closeout section header (now lives in the implementation
      // log archive after the PR 3 doc trim).
      expect(DB_HARDEN_IMPL_LOG).toMatch(
        /### 7\.13\.5 H7d\.5[\s\S]*?SHIPPED 2026-08-16/,
      );
      // The closeout mentions the password form.
      expect(DB_HARDEN_IMPL_LOG).toMatch(/Sign in with password/);
      // The closeout mentions the account_locked UX.
      expect(DB_HARDEN_IMPL_LOG).toMatch(/account_locked/);
      // The closeout mentions the "or" divider.
      expect(DB_HARDEN_IMPL_LOG).toMatch(/or.*divider|divider.*or/);
    });
  });
});
