/**
 * Tests for v2 M2+ H7d.9 (2026-08-16) — H7 polish pass
 * before H2 revisit.
 *
 * The H7 polish pass ships 4 surfaces:
 *   1. Pay button on /portal/invoices (per
 *      CUSTOMER-PORTAL.md Phase 3 — "invoices have a
 *      Pay button that hits Stripe's payment link")
 *   2. Per-bid detail page at /portal/bids/:id (the
 *      H7c.4 deferred "polish pass may add a per-bid
 *      detail popup" comment, resolved)
 *   3. Dashboard action row — Settings moved out of
 *      the signout <form> + given its own .dashboard-action
 *      class (the old .signout-btn class made it visually
 *      identical to the Sign out button)
 *   4. Tidy-branded 404 for unknown /portal/* paths
 *      (was a generic Hono 404 before)
 *
 * Plus a new helper `getBidForCustomer` in
 * portal-messages.ts (the data source for the bid
 * detail page + the PDF download route).
 *
 * Test scope (~7 new tests, target 1433 -> 1440):
 *   - 1 source-read on portal-messages.ts: the
 *     `getBidForCustomer` export + the customerId
 *     filter (the auth boundary)
 *   - 1 source-read on portal.ts: the Pay button
 *     render in the /portal/invoices route
 *   - 1 source-read on portal.ts: the /portal/bids/:id
 *     detail route + the link from the list
 *   - 1 source-read on portal.ts: the dashboard
 *     action row (Settings out of form + the new
 *     .dashboard-action class)
 *   - 1 source-read on portal.ts: the Tidy-branded
 *     404 catch-all
 *   - 1 source-read on portal-render.ts: the new
 *     polish CSS classes (.row-pay + .bid-detail-*
 *     + .dashboard-action* + .portal-404-actions)
 *   - 1 source-read on portal.ts: the PDF download
 *     route at /portal/bids/:id/pdf
 */

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const APP_DIR = join(import.meta.dirname, '..', '..');
const PORTAL_TS = readFileSync(join(APP_DIR, 'src/routes/portal.ts'), 'utf-8');
const PORTAL_MESSAGES_TS = readFileSync(
  join(APP_DIR, 'src/lib/portal-messages.ts'),
  'utf-8'
);
const PORTAL_RENDER_TS = readFileSync(
  join(APP_DIR, 'src/lib/portal-render.ts'),
  'utf-8'
);

describe('v2 M2+ H7d.9 — H7 polish pass (2026-08-16)', () => {
  // ------------------------------------------------------------------
  // §1. portal-messages.ts — getBidForCustomer helper
  // ------------------------------------------------------------------
  describe('portal-messages.ts — getBidForCustomer helper', () => {
    it('exports getBidForCustomer with the customerId filter as the auth boundary', () => {
      // The helper exists.
      expect(PORTAL_MESSAGES_TS).toMatch(
        /export async function getBidForCustomer/
      );
      // The customerId filter is in the where clause
      // (the auth boundary — a bid that doesn't belong
      // to this customer returns null, which the route
      // renders as 404).
      expect(PORTAL_MESSAGES_TS).toMatch(
        /getBidForCustomer[\s\S]*?eq\(schema\.bids\.customerId,\s*customerId\)/
      );
      // The helper returns null on no-match (so the
      // route can render a 404).
      expect(PORTAL_MESSAGES_TS).toMatch(
        /getBidForCustomer[\s\S]*?if \(bidRows\.length === 0\) return null/
      );
    });
  });

  // ------------------------------------------------------------------
  // §2. portal.ts — Pay button on /portal/invoices
  // ------------------------------------------------------------------
  describe('portal.ts — Pay button on /portal/invoices', () => {
    it('renders a .row-pay link for each unpaid invoice, pointing to /pay/:id', () => {
      // The Pay link is rendered conditionally
      // (only for non-paid, non-void invoices).
      expect(PORTAL_TS).toMatch(
        /isPayable[\s\S]*?\/pay\/\$\{escapeHtml\(inv\.id\)\}/
      );
      // The link is tagged with the .row-pay class
      // (the CSS that styles it as a primary pill).
      expect(PORTAL_TS).toMatch(
        /class="row-pay" href="\/pay\/\$\{escapeHtml\(inv\.id\)\}"/
      );
    });
  });

  // ------------------------------------------------------------------
  // §3. portal.ts — /portal/bids/:id detail page
  // ------------------------------------------------------------------
  describe('portal.ts — /portal/bids/:id detail page', () => {
    it('defines the per-bid detail route (loose :id — the customerId filter is the auth boundary)', () => {
      // v2 M2+ H7d.9 hotfix (2026-08-16) — the route
      // pattern was loosened from 32-char hex to any
      // non-empty single segment. The customerId filter
      // inside getBidForCustomer is the real auth
      // boundary. The 32-char hex pattern was
      // overengineered (real bids have UUIDs, but test
      // data + imported data may not).
      expect(PORTAL_TS).toMatch(
        /portal\.get\('\/bids\/:id',\s*requireCustomer/
      );
    });

    it('renders the bid line items, notes, and a Download PDF link when pdfR2Key is set', () => {
      // The detail handler renders the line items.
      expect(PORTAL_TS).toMatch(
        /portal\.get\('\/bids\/:id',\s*requireCustomer,[\s\S]*?bid-detail-lines/
      );
      // The PDF link is conditional on pdfR2Key.
      expect(PORTAL_TS).toMatch(
        /bid\.pdfR2Key\s*\?[\s\S]*?\/portal\/bids\/\$\{escapeHtml\(bid\.id\)\}\/pdf/
      );
      // The 404 path uses renderPortalShell (Tidy-branded).
      expect(PORTAL_TS).toMatch(
        /if \(!bid\)[\s\S]*?renderPortalShell\(\{[\s\S]*?404/
      );
    });

    it('the /portal/bids list links each row to /portal/bids/:id', () => {
      // The bid title in the list is the primary link.
      expect(PORTAL_TS).toMatch(
        /class="list-row-link" href="\/portal\/bids\/\$\{escapeHtml\(b\.id\)\}"/
      );
      // The meta row has a small "View" link for a11y.
      expect(PORTAL_TS).toMatch(
        /class="list-row-view" href="\/portal\/bids\/\$\{escapeHtml\(b\.id\)\}"/
      );
    });
  });

  // ------------------------------------------------------------------
  // §4. portal.ts — Dashboard action row
  // ------------------------------------------------------------------
  describe('portal.ts — Dashboard action row (Settings out of form)', () => {
    it('the dashboard uses .dashboard-actions + .dashboard-action (not .signout-form)', () => {
      // The dashboard renders .dashboard-actions, not
      // .signout-form.
      expect(PORTAL_TS).toMatch(/class="dashboard-actions"/);
      // The Settings link uses .dashboard-action
      // (not .signout-btn — which made it visually
      // identical to the Sign out button).
      expect(PORTAL_TS).toMatch(
        /<a class="dashboard-action" href="\/portal\/settings">Settings<\/a>/
      );
      // The Sign out button is a separate <form>
      // (not wrapped around the Settings link).
      expect(PORTAL_TS).toMatch(
        /<form class="dashboard-action-form" method="post" action="\/portal\/logout">/
      );
      // The Sign out button uses the danger variant.
      expect(PORTAL_TS).toMatch(
        /class="dashboard-action dashboard-action-danger"/
      );
    });
  });

  // ------------------------------------------------------------------
  // §5. portal.ts — Tidy-branded 404 catch-all
  // ------------------------------------------------------------------
  describe('portal.ts — Tidy-branded 404 catch-all', () => {
    it('defines a /portal/* catch-all that returns a Tidy-branded 404 with a back link', () => {
      // The catch-all is the LAST route on the
      // portal sub-app (uses the wildcard pattern).
      expect(PORTAL_TS).toMatch(
        /portal\.get\('\*'/
      );
      // The response is 404 + a Tidy-branded page.
      expect(PORTAL_TS).toMatch(
        /portal\.get\('\*'[\s\S]*?Page not found[\s\S]*?404/
      );
      // The page links back to either /portal/dashboard
      // (if signed in) or /portal/login (if not) — the
      // check is on the tidy_customer_session cookie.
      expect(PORTAL_TS).toMatch(
        /tidy_customer_session=/
      );
      expect(PORTAL_TS).toMatch(
        /\/portal\/dashboard/
      );
      expect(PORTAL_TS).toMatch(
        /\/portal\/login/
      );
    });
  });

  // ------------------------------------------------------------------
  // §6. portal-render.ts — new polish CSS classes
  // ------------------------------------------------------------------
  describe('portal-render.ts — new polish CSS classes', () => {
    it('exports the .row-pay + .bid-detail-* + .dashboard-action* + .portal-404-actions styles', () => {
      // The Pay button style.
      expect(PORTAL_RENDER_TS).toMatch(/\.row-pay\s*\{/);
      // The bid detail styles.
      expect(PORTAL_RENDER_TS).toMatch(/\.bid-detail-back\s*\{/);
      expect(PORTAL_RENDER_TS).toMatch(/\.bid-detail-lines\s*\{/);
      expect(PORTAL_RENDER_TS).toMatch(/\.bid-detail-line\s*\{/);
      expect(PORTAL_RENDER_TS).toMatch(/\.bid-detail-totals\s*\{/);
      expect(PORTAL_RENDER_TS).toMatch(/\.bid-detail-pdf\s*\{/);
      // The list-row link styles.
      expect(PORTAL_RENDER_TS).toMatch(/\.list-row-link\s*\{/);
      expect(PORTAL_RENDER_TS).toMatch(/\.list-row-view\s*\{/);
      // The dashboard action row.
      expect(PORTAL_RENDER_TS).toMatch(/\.dashboard-actions\s*\{/);
      expect(PORTAL_RENDER_TS).toMatch(/\.dashboard-action\s*\{/);
      expect(PORTAL_RENDER_TS).toMatch(/\.dashboard-action-danger\s*\{/);
      // The 404 page style.
      expect(PORTAL_RENDER_TS).toMatch(/\.portal-404-actions\s*\{/);
    });

    it('the mobile (max-width: 600px) block tightens the dashboard action row to column', () => {
      // The .dashboard-actions mobile rule.
      expect(PORTAL_RENDER_TS).toMatch(
        /@media \(max-width: 600px\)[\s\S]*?\.dashboard-actions\s*\{[\s\S]*?flex-direction:\s*column/
      );
    });
  });

  // ------------------------------------------------------------------
  // §7. portal.ts — PDF download route at /portal/bids/:id/pdf
  // ------------------------------------------------------------------
  describe('portal.ts — PDF download route at /portal/bids/:id/pdf', () => {
    it('defines the PDF route with requireCustomer + R2 stream + application/pdf', () => {
      // v2 M2+ H7d.9 hotfix (2026-08-16) — the route
      // pattern was loosened from 32-char hex to any
      // non-empty single segment (the customerId filter
      // is the auth boundary).
      expect(PORTAL_TS).toMatch(
        /portal\.get\('\/bids\/:id\/pdf'/
      );
      // The route uses requireCustomer.
      expect(PORTAL_TS).toMatch(
        /portal\.get\('\/bids\/:id\/pdf',\s*requireCustomer/
      );
      // The route fetches from R2 (c.env.TIDY_ASSETS).
      expect(PORTAL_TS).toMatch(
        /c\.env\.TIDY_ASSETS/
      );
      // The response is application/pdf.
      expect(PORTAL_TS).toMatch(
        /'Content-Type'[\s\S]*?'application\/pdf'/
      );
    });
  });
});
