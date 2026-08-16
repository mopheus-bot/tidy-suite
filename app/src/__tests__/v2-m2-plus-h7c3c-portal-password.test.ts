/**
 * Tests for v2 M2+ H7c.3c (2026-08-16) — Customer-facing
 * "set a password" page + API.
 *
 * Per DB-HARDEN.md §7.3 (H7c closeout) + CUSTOMER-PORTAL.md
 * Phase 3 + RBAC.md §6.3:
 *   H7c.3c is the customer-side password set surface.
 *   The H7a + H7b auth chain lets the customer sign in via
 *   magic-link. H7c.3c adds the "set a password for
 *   faster sign-in" page so the customer can opt into
 *   password sign-in after the first magic-link.
 *
 * H7c.3c scope:
 *   - POST /api/customer/password (NEW) — the customer-
 *     facing API. requireCustomer; takes {password,
 *     confirmPassword}; uses the H7b hashCustomerPassword
 *     + setCustomerPassword + checkCustomerPasswordRules
 *     helpers; audits 'password_set' on success.
 *   - GET /portal/settings/password (NEW) — the form
 *     page. requireCustomer; client-side rule checking
 *     for instant feedback; server-side enforcement
 *     (defense in depth).
 *   - Dashboard "Set a password" link (so the customer
 *     can find the page)
 *   - portal-render.ts: .password-rules styles (the 5
 *     rule indicators flip from gray to green as the
 *     customer types)
 *
 * H7c.3c test scope (~3 new tests, target 1373 -> 1376):
 *   - 1 source-read on customer.ts (the new POST /password
 *     route — requireCustomer + the 3 error paths +
 *     audit log)
 *   - 1 source-read on portal.ts (the new
 *     /portal/settings/password page + the dashboard
 *     "Set a password" link)
 *   - 1 source-read on portal-render.ts (the new
 *     .password-rules styles)
 */

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const APP_DIR = join(import.meta.dirname, '..', '..');
const CUSTOMER_TS = readFileSync(join(APP_DIR, 'src/routes/customer.ts'), 'utf-8');
const PORTAL_TS = readFileSync(join(APP_DIR, 'src/routes/portal.ts'), 'utf-8');
const PORTAL_RENDER_TS = readFileSync(
  join(APP_DIR, 'src/lib/portal-render.ts'),
  'utf-8'
);

describe('v2 M2+ H7c.3c — portal settings/password (2026-08-16)', () => {
  // ------------------------------------------------------------------
  // §1. customer.ts — the POST /api/customer/password route
  // ------------------------------------------------------------------
  describe('customer.ts — POST /api/customer/password', () => {
    it('is wired with requireCustomer + the 3 error paths + the audit log', () => {
      // The new route.
      expect(CUSTOMER_TS).toMatch(
        /customer\.post\(['"]\/password['"],\s*requireCustomer/
      );
      // The 3 error paths.
      expect(CUSTOMER_TS).toMatch(/error: 'password_mismatch'/);
      expect(CUSTOMER_TS).toMatch(/error: 'weak_password'/);
      // The complexity-rule check (uses the H7b helper).
      expect(CUSTOMER_TS).toMatch(/checkCustomerPasswordRules\(/);
      // The hash + upsert (H7b helpers).
      expect(CUSTOMER_TS).toMatch(/hashCustomerPassword\(/);
      expect(CUSTOMER_TS).toMatch(/setCustomerPassword\(/);
      // The audit log.
      expect(CUSTOMER_TS).toMatch(/action:\s*['"]password_set['"]/);
    });
  });

  // ------------------------------------------------------------------
  // §2. portal.ts — the /portal/settings/password page + the dashboard link
  // ------------------------------------------------------------------
  describe('portal.ts — /portal/settings/password + the dashboard link', () => {
    it('the page is mounted with requireCustomer + the 5 password rules + the form', () => {
      // The new page.
      expect(PORTAL_TS).toMatch(
        /portal\.get\(['"]\/settings\/password['"],\s*requireCustomer/
      );
      // The 5 rule indicators (the page renders them
      // client-side; the inline script flips them as
      // the customer types).
      expect(PORTAL_TS).toMatch(/data-rule="length"/);
      expect(PORTAL_TS).toMatch(/data-rule="upper"/);
      expect(PORTAL_TS).toMatch(/data-rule="lower"/);
      expect(PORTAL_TS).toMatch(/data-rule="number"/);
      expect(PORTAL_TS).toMatch(/data-rule="symbol"/);
      // The form posts to the H7c.3c API.
      expect(PORTAL_TS).toMatch(/fetch\(['"]\/api\/customer\/password['"]/);
      // The method is POST.
      expect(PORTAL_TS).toMatch(
        /fetch\(['"]\/api\/customer\/password['"][\s\S]*?method:\s*['"]POST['"]/
      );
    });

    it('the dashboard "Set a password" link points to /portal/settings/password', () => {
      // The dashboard now has a "Set a password" link
      // next to the "Sign out" button. The customer can
      // find the page from the home screen.
      expect(PORTAL_TS).toMatch(
        /href="\/portal\/settings\/password"/
      );
      expect(PORTAL_TS).toMatch(/Set a password/);
    });
  });

  // ------------------------------------------------------------------
  // §3. portal-render.ts — the .password-rules styles
  // ------------------------------------------------------------------
  describe('portal-render.ts — the .password-rules styles', () => {
    it('exports the .password-rules + .met styles (the rule indicators)', () => {
      // The base class.
      expect(PORTAL_RENDER_TS).toMatch(/\.password-rules\s*\{/);
      // The "met" variant (the green checkmark state).
      expect(PORTAL_RENDER_TS).toMatch(/\.password-rules li\.met\s*\{/);
      // The "before" pseudo-element for the circle/check.
      expect(PORTAL_RENDER_TS).toMatch(/::before/);
    });
  });
});
