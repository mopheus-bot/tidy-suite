/**
 * Tests for v2 M2+ H7c.2b (2026-08-16) — Customer portal
 * data views (bids + invoices + services + messages API).
 *
 * Per DB-HARDEN.md §7.5 (H7c.2b plan, locked 2026-08-16) +
 * CUSTOMER-PORTAL.md Phase 3 + RBAC.md §6.3 (the customer
 * data scope):
 *   H7c.2b is the data-view slice of H7c.2. The H7c.2a
 *   table (customer_messages) is in place; H7c.2b adds
 *   the read APIs + the 3 portal pages that render the
 *   customer's data.
 *
 * H7c.2b ships:
 *   - src/lib/portal-messages.ts (NEW) — the data helpers
 *     (listBidsForCustomer, listInvoicesForCustomer,
 *     listServicesForCustomer, listMessagesForCustomer,
 *     markCustomerMessagesRead, createOperatorMessage)
 *     + 3 format helpers (formatCents, formatServiceDate,
 *     formatMessageTime)
 *   - GET /api/customer/messages (NEW) — paginated thread
 *     read for the customer's own messages (H7c.2c page
 *     reads this; the future customer-side SDK can too)
 *   - 3 new portal pages: /portal/bids + /portal/invoices
 *     + /portal/services (the read-only data views)
 *   - 3 new audit actions: bid_viewed + invoice_viewed +
 *     service_viewed (the page-load events)
 *   - portal-render.ts: list styles + status pills
 *
 * H7c.2b test scope (~6 new tests, target 1348 -> 1354):
 *   - 1 source-read on portal-messages.ts (the 6 helper
 *     functions exported + the 3 format helpers)
 *   - 1 source-read on the new GET /api/customer/messages
 *     route in customer.ts
 *   - 1 source-read on the 3 new portal pages in portal.ts
 *   - 1 source-read on portal-render.ts (the new list
 *     styles + the locked status-pill class set)
 *   - 1 unit test on formatCents (the locked currency
 *     display format)
 *   - 1 unit test on formatServiceDate (the locked
 *     service-list date format)
 */

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { formatCents, formatServiceDate, formatMessageTime } from '../lib/portal-messages';

const APP_DIR = join(import.meta.dirname, '..', '..');
const PORTAL_TS = readFileSync(join(APP_DIR, 'src/routes/portal.ts'), 'utf-8');
const CUSTOMER_TS = readFileSync(join(APP_DIR, 'src/routes/customer.ts'), 'utf-8');
const PORTAL_MESSAGES_TS = readFileSync(
  join(APP_DIR, 'src/lib/portal-messages.ts'),
  'utf-8'
);
const PORTAL_RENDER_TS = readFileSync(
  join(APP_DIR, 'src/lib/portal-render.ts'),
  'utf-8'
);

describe('v2 M2+ H7c.2b — portal data views (2026-08-16)', () => {
  // ------------------------------------------------------------------
  // §1. portal-messages.ts — the data helpers
  // ------------------------------------------------------------------
  describe('portal-messages.ts — the data helpers + format helpers', () => {
    it('exports the 6 data helpers + 3 format helpers', () => {
      // The 6 data helpers.
      expect(PORTAL_MESSAGES_TS).toMatch(
        /export async function listBidsForCustomer/
      );
      expect(PORTAL_MESSAGES_TS).toMatch(
        /export async function listInvoicesForCustomer/
      );
      expect(PORTAL_MESSAGES_TS).toMatch(
        /export async function listServicesForCustomer/
      );
      expect(PORTAL_MESSAGES_TS).toMatch(
        /export async function listMessagesForCustomer/
      );
      expect(PORTAL_MESSAGES_TS).toMatch(
        /export async function markCustomerMessagesRead/
      );
      expect(PORTAL_MESSAGES_TS).toMatch(
        /export async function createOperatorMessage/
      );
      // The 3 format helpers.
      expect(PORTAL_MESSAGES_TS).toMatch(/export function formatCents/);
      expect(PORTAL_MESSAGES_TS).toMatch(/export function formatServiceDate/);
      expect(PORTAL_MESSAGES_TS).toMatch(/export function formatMessageTime/);
    });

    it('every helper takes customerId as a hard filter (the data scope is implicit)', () => {
      // listBidsForCustomer + listInvoicesForCustomer +
      // listMessagesForCustomer all filter on customerId
      // (not orgId). The services helper JOINs through
      // buildings to scope by customerId. The implicit
      // data scope — the customer can ONLY see their
      // own data — is enforced at the query layer.
      // (The function bodies span multiple lines + have
      // nested generics; we just check the .where() /
      // .innerJoin() calls exist with the right scope.)
      expect(PORTAL_MESSAGES_TS).toMatch(
        /where\(eq\(schema\.bids\.customerId, customerId\)\)/
      );
      expect(PORTAL_MESSAGES_TS).toMatch(
        /where\(eq\(schema\.invoices\.customerId, customerId\)\)/
      );
      expect(PORTAL_MESSAGES_TS).toMatch(
        /eq\(schema\.customerMessages\.customerId, customerId\)/
      );
      // The services helper JOINs through buildings.
      expect(PORTAL_MESSAGES_TS).toMatch(/innerJoin\(/);
      expect(PORTAL_MESSAGES_TS).toMatch(
        /eq\(schema\.buildings\.customerId, customerId\)/
      );
    });
  });

  // ------------------------------------------------------------------
  // §2. customer.ts — the new GET /api/customer/messages route
  // ------------------------------------------------------------------
  describe('customer.ts — the new GET /api/customer/messages route', () => {
    it('the route is wired with requireCustomer + listMessagesForCustomer + the cursor/limit params', () => {
      // The H7c.2b route.
      expect(CUSTOMER_TS).toMatch(
        /customer\.get\(['"]\/messages['"],\s*requireCustomer/
      );
      // It calls the shared listMessagesForCustomer helper.
      expect(CUSTOMER_TS).toMatch(/listMessagesForCustomer\(/);
      // The cursor + limit params (parseInt with radix 10).
      expect(CUSTOMER_TS).toMatch(/parseInt\(cursorStr,\s*10\)/);
      expect(CUSTOMER_TS).toMatch(/parseInt\(limitStr,\s*10\)/);
      // The limit is capped at 200.
      expect(CUSTOMER_TS).toMatch(/limit\s*>\s*200/);
      // The nextCursor is the last message's sentAt (or null).
      expect(CUSTOMER_TS).toMatch(/nextCursor/);
    });
  });

  // ------------------------------------------------------------------
  // §3. portal.ts — the 3 new portal pages
  // ------------------------------------------------------------------
  describe('portal.ts — the 3 new portal pages', () => {
    it('mounts /bids + /invoices + /services with requireCustomer + the 3 audit actions', () => {
      // The 3 new routes.
      expect(PORTAL_TS).toMatch(
        /portal\.get\(['"]\/bids['"],\s*requireCustomer/
      );
      expect(PORTAL_TS).toMatch(
        /portal\.get\(['"]\/invoices['"],\s*requireCustomer/
      );
      expect(PORTAL_TS).toMatch(
        /portal\.get\(['"]\/services['"],\s*requireCustomer/
      );
      // The 3 new audit actions (page-load events).
      expect(PORTAL_TS).toMatch(/action:\s*['"]bid_viewed['"]/);
      expect(PORTAL_TS).toMatch(/action:\s*['"]invoice_viewed['"]/);
      expect(PORTAL_TS).toMatch(/action:\s*['"]service_viewed['"]/);
    });

    it('every new page sets Cache-Control: no-store (bfcache rule)', () => {
      // Find the 3 new route handlers. The bfcache-bust
      // pattern (no-store) must apply to all 3.
      // We count the no-store occurrences added by the
      // H7c.2b pages (3 new pages × 1 no-store each = 3).
      // The H7c.1 pages already had 4 no-store occurrences.
      // The total in portal.ts is 4 + 3 = 7.
      const matches = PORTAL_TS.match(/no-store/g);
      expect(matches?.length ?? 0).toBeGreaterThanOrEqual(7);
    });
  });

  // ------------------------------------------------------------------
  // §4. portal-render.ts — the new list styles
  // ------------------------------------------------------------------
  describe('portal-render.ts — the new list styles + status pills', () => {
    it('exports the list-row + status-pill styles for the data-view pages', () => {
      // The list styles (the H7c.2b pages use them).
      expect(PORTAL_RENDER_TS).toMatch(/\.list\s*\{/);
      expect(PORTAL_RENDER_TS).toMatch(/\.list-row\s*\{/);
      expect(PORTAL_RENDER_TS).toMatch(/\.list-row-title\s*\{/);
      expect(PORTAL_RENDER_TS).toMatch(/\.list-row-meta\s*\{/);
      expect(PORTAL_RENDER_TS).toMatch(/\.list-row-amount\s*\{/);
      // The status-pill base class.
      expect(PORTAL_RENDER_TS).toMatch(/\.status-pill\s*\{/);
    });

    it('the locked status-pill color set covers every enum value the pages render', () => {
      // The status enums the H7c.2b pages render:
      //   - bids.status: draft, sent, viewed, won, lost
      //   - invoices.status: draft, sent, paid, overdue, void
      //   - scheduleEntries.status: scheduled, in_progress,
      //     completed, skipped, cancelled
      // The portal-render CSS must have a status-{value}
      // class for each. We spot-check the most common ones
      // (the pages iterate the status and render the class).
      const requiredStatuses = [
        'draft',
        'sent',
        'viewed',
        'won',
        'lost',
        'paid',
        'overdue',
        'void',
        'scheduled',
        'in_progress',
        'completed',
        'skipped',
        'cancelled',
      ];
      for (const s of requiredStatuses) {
        expect(
          PORTAL_RENDER_TS,
          `Missing .status-${s} class`
        ).toMatch(new RegExp(`\\.status-${s}\\s*\\{`));
      }
    });
  });

  // ------------------------------------------------------------------
  // §5. Format helpers — the locked display formats
  // ------------------------------------------------------------------
  describe('format helpers — the locked display formats', () => {
    it('formatCents renders USD as $X,XXX.XX with 2 decimal places', () => {
      // The customer-portal currency display format.
      expect(formatCents(0)).toBe('$0.00');
      expect(formatCents(99)).toBe('$0.99');
      expect(formatCents(100)).toBe('$1.00');
      expect(formatCents(123456)).toBe('$1,234.56');
      expect(formatCents(1000000)).toBe('$10,000.00');
      expect(formatCents(-5000)).toBe('-$50.00');
    });

    it('formatServiceDate + formatMessageTime use the locked date format', () => {
      // formatServiceDate: "Mon, Aug 18 · 9:00am" (the
      // service list format). The day-of-week is included
      // (helps the customer scan a future date); the
      // month + day + 12h time follows.
      // Aug 18, 2026 is a Tuesday.
      const tueAug18_2026_9am = new Date(2026, 7, 18, 9, 0).getTime();
      expect(formatServiceDate(tueAug18_2026_9am)).toBe('Tue, Aug 18 · 9am');
      // 9:30am.
      const tueAug18_2026_9_30am = new Date(2026, 7, 18, 9, 30).getTime();
      expect(formatServiceDate(tueAug18_2026_9_30am)).toBe(
        'Tue, Aug 18 · 9:30am'
      );
      // Afternoon (1:00pm).
      const tueAug18_2026_1pm = new Date(2026, 7, 18, 13, 0).getTime();
      expect(formatServiceDate(tueAug18_2026_1pm)).toBe('Tue, Aug 18 · 1pm');
      // Midnight → 12am.
      const tueAug18_2026_midnight = new Date(2026, 7, 18, 0, 0).getTime();
      expect(formatServiceDate(tueAug18_2026_midnight)).toBe(
        'Tue, Aug 18 · 12am'
      );
      // Noon → 12pm.
      const tueAug18_2026_noon = new Date(2026, 7, 18, 12, 0).getTime();
      expect(formatServiceDate(tueAug18_2026_noon)).toBe('Tue, Aug 18 · 12pm');

      // formatMessageTime: "Aug 18, 9:00am" (no day-of-week).
      expect(formatMessageTime(tueAug18_2026_9am)).toBe('Aug 18, 9am');
      expect(formatMessageTime(tueAug18_2026_9_30am)).toBe('Aug 18, 9:30am');
      expect(formatMessageTime(tueAug18_2026_1pm)).toBe('Aug 18, 1pm');
    });
  });
});
