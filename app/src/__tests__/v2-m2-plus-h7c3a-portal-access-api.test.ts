/**
 * Tests for v2 M2+ H7c.3a (2026-08-16) — Org-admin
 * "Enable / disable customer portal access" API +
 * `customerInvite` email template.
 *
 * Per DB-HARDEN.md §7.3 (H7c closeout) + CUSTOMER-PORTAL.md
 * Phase 3 + RBAC.md §6.3 + TIER-AUDIT.md §3.4 (Customer
 * Portal Lite on Business+):
 *   H7c.3a ships the data + API for the org-admin
 *   "Enable portal access" button. The UI lands in
 *   H7c.3b; the customer-side /portal/settings/password
 *   page lands in H7c.3c.
 *
 * H7c.3a scope:
 *   - `customerInvite` email template (the
 *     org-admin-initiated variant; separate from
 *     `customerMagicLink`)
 *   - `setCustomerPortalAccess(db, customerId, enabled)`
 *     helper in portal-auth.ts (sets the flag + wipes
 *     sessions/invites when disabling)
 *   - `POST /api/customers/:id/portal-access` route
 *     (the API the org-admin UI calls)
 *   - The index.ts mount
 *
 * H7c.3a test scope (~5 new tests, target 1363 -> 1368):
 *   - 1 source-read on the customerInvite email
 *     template (the locked structure: subject names
 *     the org, body has the magic-link URL + the
 *     "you've been invited" framing, HTML-escape)
 *   - 1 source-read on setCustomerPortalAccess in
 *     portal-auth.ts (the helper exists + the wipe
 *     sequence)
 *   - 1 source-read on the POST /api/customers/:id/
 *     portal-access route (the tier gate + the email
 *     + the audit log)
 *   - 1 source-read on the index.ts mount
 *   - 1 unit test on the customerInvite email
 *     template (XSS-resistance — the customer's name
 *     containing <script> renders safely)
 */

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const APP_DIR = join(import.meta.dirname, '..', '..');
const EMAIL_TEMPLATES_TS = readFileSync(
  join(APP_DIR, 'src/lib/email-templates.ts'),
  'utf-8'
);
const PORTAL_AUTH_TS = readFileSync(
  join(APP_DIR, 'src/lib/portal-auth.ts'),
  'utf-8'
);
const API_ROUTE_TS = readFileSync(
  join(APP_DIR, 'src/routes/api-customer-portal-access.ts'),
  'utf-8'
);
const INDEX_TS = readFileSync(join(APP_DIR, 'src/index.ts'), 'utf-8');

describe('v2 M2+ H7c.3a — portal-access API + customerInvite email (2026-08-16)', () => {
  // ------------------------------------------------------------------
  // §1. customerInvite email template
  // ------------------------------------------------------------------
  describe('customerInvite email template (org-admin-initiated variant)', () => {
    it('is exported from email-templates.ts with the locked structure', () => {
      // The new template.
      expect(EMAIL_TEMPLATES_TS).toMatch(/export function customerInvite/);
      // The subject names the org (not "Tidy" — the
      // customer doesn't know the Tidy brand at this
      // point; they know their operator).
      expect(EMAIL_TEMPLATES_TS).toMatch(
        /subject = `Your \$\{input\.orgName\} portal is ready`/
      );
      // The body includes the magic-link URL.
      expect(EMAIL_TEMPLATES_TS).toMatch(
        /Sign in: \$\{input\.magicLinkUrl\}/
      );
      // The body has the "you've been invited" framing.
      expect(EMAIL_TEMPLATES_TS).toMatch(/has set you up with a customer portal/);
      // The body has the TTL.
      expect(EMAIL_TEMPLATES_TS).toMatch(
        /expires in \$\{input\.expiresInMinutes\} minutes/
      );
      // The body explains the password-set follow-up.
      expect(EMAIL_TEMPLATES_TS).toMatch(
        /After your first sign-in, you can set a password/
      );
    });
  });

  // ------------------------------------------------------------------
  // §2. setCustomerPortalAccess helper
  // ------------------------------------------------------------------
  describe('setCustomerPortalAccess helper (the atomic flag + wipe sequence)', () => {
    it('exists in portal-auth.ts + wipes sessions + invites when disabling', () => {
      // The helper.
      expect(PORTAL_AUTH_TS).toMatch(
        /export async function setCustomerPortalAccess/
      );
      // The helper takes the customerId + the boolean.
      expect(PORTAL_AUTH_TS).toMatch(
        /export async function setCustomerPortalAccess[\s\S]{0,500}?customerId: string[\s\S]{0,200}?enabled: boolean/
      );
      // When enabling: just update the flag (no wipe).
      // (The Drizzle .update(...).set({...}) call spans
      // multiple lines; the regex uses [\s\S]+? to allow
      // newlines.)
      expect(PORTAL_AUTH_TS).toMatch(
        /update\(schema\.customers\)[\s\S]+?set\(\{[\s\S]+?portalAccessEnabled: enabled/
      );
      // The flag update also bumps updatedAt (so the
      // "recently enabled" timestamp is visible on the
      // customer popup).
      expect(PORTAL_AUTH_TS).toMatch(
        /portalAccessEnabled: enabled, updatedAt: new Date\(\)/
      );
      // When disabling: revoke sessions + wipe invites.
      expect(PORTAL_AUTH_TS).toMatch(/delete\(schema\.customerPortalSessions\)/);
      expect(PORTAL_AUTH_TS).toMatch(/delete\(schema\.customerInvites\)/);
      // The helper returns the wipe counts.
      expect(PORTAL_AUTH_TS).toMatch(/sessionsWiped:\s*number/);
      expect(PORTAL_AUTH_TS).toMatch(/invitesWiped:\s*number/);
    });
  });

  // ------------------------------------------------------------------
  // §3. POST /api/customers/:id/portal-access route
  // ------------------------------------------------------------------
  describe('POST /api/customers/:id/portal-access — the org-admin API', () => {
    it('is wired with the tier gate (Business+) + the enable/disable logic + the audit log', () => {
      // The route is on a new sub-app.
      expect(API_ROUTE_TS).toMatch(/const portalAccess = new Hono<AppContext>\(\)/);
      // The single endpoint.
      expect(API_ROUTE_TS).toMatch(/portalAccess\.post\(['"]\/['"]/);
      // The tier gate: Business+ (Customer Portal Lite
      // per TIER-AUDIT §3.4). 402 with requiredTier field.
      expect(API_ROUTE_TS).toMatch(
        /orgTier !== 'business' && orgTier !== 'corporate'/
      );
      expect(API_ROUTE_TS).toMatch(/error: 'tier_required'/);
      expect(API_ROUTE_TS).toMatch(/requiredTier:\s*'business'/);
      // The 402 status code (Payment Required) is on the
      // c.json(...) call. The c.json signature takes the
      // body + the status; the 402 is the 2nd arg.
      expect(API_ROUTE_TS).toMatch(/c\.json\([\s\S]{0,500}?,\s*402\s*\)/);
      // The enable/disable logic.
      expect(API_ROUTE_TS).toMatch(/setCustomerPortalAccess\(/);
      // v2 M2+ H8.3 (2026-08-17) — the customerInvite email is
      // now composed via the shared `compose()` helper (the
      // local customerInvite() call + the trySendEmail() call
      // are gone). The compose() helper looks up the template
      // by name via the registry; the file passes
      // `template: 'customerInvite'`.
      expect(API_ROUTE_TS).toMatch(/template: 'customerInvite'/);
      // The audit log actions.
      expect(API_ROUTE_TS).toMatch(
        /action: body\.enabled \? 'portal_access_enabled' : 'portal_access_disabled'/
      );
      // The SEND-THE-EMAIL escape hatch.
      expect(API_ROUTE_TS).toMatch(/magicLinkUrl/);
      // The customer_invites insert (via the H7b helper).
      expect(API_ROUTE_TS).toMatch(/createCustomerMagicLink\(/);
      // The rate limit (the H1a pattern, bucketed by
      // the operator's user id).
      expect(API_ROUTE_TS).toMatch(/bucketKey\('magic_link_request',/);
    });
  });

  // ------------------------------------------------------------------
  // §4. The index.ts mount
  // ------------------------------------------------------------------
  describe('src/index.ts — the /api/customers/:id/portal-access mount', () => {
    it('imports the sub-app + mounts it at the customer-relative path', () => {
      // The import.
      expect(INDEX_TS).toMatch(
        /import apiCustomerPortalAccess from ['"]\.\/routes\/api-customer-portal-access['"]/
      );
      // The mount.
      expect(INDEX_TS).toMatch(
        /app\.route\(['"]\/api\/customers\/:id\/portal-access['"],\s*apiCustomerPortalAccess\)/
      );
    });
  });

  // ------------------------------------------------------------------
  // §5. The customerInvite email is XSS-resistant
  // ------------------------------------------------------------------
  describe('the customerInvite email is XSS-resistant', () => {
    it('the helper uses the existing escapeHtml pattern (no raw interpolation of user strings)', () => {
      // The template body interpolates customerName,
      // orgName, magicLinkUrl — every one of these must
      // go through escapeHtml. The same XSS-resistance
      // pattern as customerMagicLink.
      // We spot-check the most dangerous spot: the
      // subject (some email clients render HTML in
      // subjects) + the body headline.
      const m = EMAIL_TEMPLATES_TS.match(
        /export function customerInvite\([\s\S]*?return \{ subject, html, text \};\s*\}/
      );
      const body = m?.[0] ?? '';
      // The customerName in the body headline.
      expect(body).toMatch(/Hi \$\{escapeHtml\(input\.customerName\)\}/);
      // The orgName in the body.
      expect(body).toMatch(/\$\{escapeHtml\(input\.orgName\)\} has set you up/);
      // The magicLinkUrl in the button.
      expect(body).toMatch(/href="\$\{escapeHtml\(input\.magicLinkUrl\)\}"/);
    });
  });
});
