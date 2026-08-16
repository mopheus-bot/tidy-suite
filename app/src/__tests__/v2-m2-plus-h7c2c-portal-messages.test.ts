/**
 * Tests for v2 M2+ H7c.2c (2026-08-16) — Customer portal
 * /portal/messages (read-only thread) + dashboard count
 * card links.
 *
 * Per DB-HARDEN.md §7.5 + §7.6 (H7c.2 plan + H7c.2b
 * closeout, locked 2026-08-16) + CUSTOMER-PORTAL.md
 * Phase 3:
 *   H7c.2c is the messages + dashboard slice of H7c.2.
 *   H7c.2a shipped the customer_messages table; H7c.2b
 *   shipped the data-view helpers + the GET
 *   /api/customer/messages API + the 3 read-only data
 *   pages (bids, invoices, services). H7c.2c adds:
 *     - GET /portal/messages (read-only thread; calls
 *       markCustomerMessagesRead on page load; fires
 *       'message_viewed' audit)
 *     - The H7c.1 dashboard's count cards become clickable
 *       links to the per-section pages (4 cards: bids +
 *       invoices + services + messages — the 4th Messages
 *       card is new in H7c.2c)
 *
 * H7c.2c test scope (~3 new tests, target 1357 -> 1360):
 *   - 1 source-read on the /portal/messages route +
 *     the dashboard 4-card update
 *   - 1 source-read on portal-render.ts new message
 *     styles + .count-link + the 4-col grid
 *   - 1 unit test on the message rendering (escapeHtml of
 *     body + newlines preserved + the locked "Replying
 *     from the portal is coming soon" note)
 *
 * Why mostly source-read (vs route smoke):
 *   The H7c.2c live-verify (verify-h7c2c-portal-messages.cjs)
 *   walks the full thread + dashboard flow against
 *   tidyhq.app. The in-session tests here are the
 *   unit-level contract: the file structure, the route
 *   shape, the XSS-resistance, the "all 4 count cards are
 *   clickable" lock-in.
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

describe('v2 M2+ H7c.2c — portal/messages (read-only) + dashboard links (2026-08-16)', () => {
  // ------------------------------------------------------------------
  // §1. /portal/messages route
  // ------------------------------------------------------------------
  describe('/portal/messages — the read-only thread', () => {
    it('is mounted with requireCustomer + listMessagesPage (H7d.2) + markCustomerMessagesRead + the message_viewed audit', () => {
      // The H7c.2c route.
      expect(PORTAL_TS).toMatch(
        /portal\.get\(['"]\/messages['"],\s*requireCustomer/
      );
      // v2 M2+ H7d.2 (2026-08-16) — The route now uses
      // listMessagesPage (the H7d.2 pagination helper)
      // instead of listMessagesForCustomer (the H7c.2b
      // single-page helper).
      expect(PORTAL_TS).toMatch(/listMessagesPage\(/);
      // The thread-wide markCustomerMessagesRead still runs
      // on every page load (the customer's "reading" is
      // implicit in the page load).
      expect(PORTAL_TS).toMatch(/markCustomerMessagesRead\(/);
      // The 'message_viewed' audit fires on page load.
      expect(PORTAL_TS).toMatch(/action:\s*['"]message_viewed['"]/);
      // v2 M2+ H7d.3 (2026-08-16) — The v1 "Replying from
      // the portal is coming soon" disclaimer is GONE (the
      // customer can now reply via the form on the same
      // page). The page now renders the reply form instead.
      expect(PORTAL_TS).not.toMatch(/Replying from the portal is coming soon/);
      expect(PORTAL_TS).toMatch(/<form id="reply-form" class="reply-form"/);
    });

    it('the body is HTML-escaped + newlines are preserved as <br> (XSS-resistance + readable messages)', () => {
      // The page renders operator-sent body text. The text
      // MUST be escapeHtml'd (XSS-resistance per the
      // portal-render.ts pattern). The newlines are
      // converted to <br> so multi-line messages render
      // readably.
      expect(PORTAL_TS).toMatch(/escapeHtml\(m\.body\)\.replace\(/);
      expect(PORTAL_TS).toMatch(/<br>/);
    });
  });

  // ------------------------------------------------------------------
  // §2. Dashboard — the 4 count cards are clickable links
  // ------------------------------------------------------------------
  describe('dashboard — the 4 count cards are clickable links', () => {
    it('each count card is a <a class="count count-link"> with an href to the per-section page', () => {
      // The 4 cards. Each is an <a> with a .count + .count-link
      // class + an href to the per-section page.
      const cards = [
        { label: 'Bids', href: '/portal/bids' },
        { label: 'Invoices', href: '/portal/invoices' },
        { label: 'Upcoming visits', href: '/portal/services' },
        { label: 'Messages', href: '/portal/messages' },
      ];
      for (const card of cards) {
        // The card markup must include the href + the label.
        const re = new RegExp(
          `<a class="count count-link" href="${card.href.replace(/\//g, '\\/')}">` +
            `[\\s\\S]*?${card.label.replace(/ /g, '\\s')}` +
            `[\\s\\S]*?</a>`,
        );
        expect(PORTAL_TS, `Missing count card: ${card.label} → ${card.href}`).toMatch(re);
      }
    });

    it('the dashboard now counts customer_messages (4th count, the Messages card)', () => {
      // H7c.4: the dashboard's 4th count is computed by the
      // shared countMessagesForCustomer helper (not inline).
      // The helper returns { total, unread }; the dashboard
      // uses total for the count + unread for the badge.
      expect(PORTAL_TS).toMatch(/countMessagesForCustomer/);
      // The messagesCount is in the audit log metadata.
      expect(PORTAL_TS).toMatch(/messagesCount/);
      // The Messages count card has the href + the label.
      expect(PORTAL_TS).toMatch(
        /href="\/portal\/messages"[\s\S]*?Messages/
      );
    });
  });

  // ------------------------------------------------------------------
  // §3. portal-render.ts — the new message styles + .count-link + 4-col grid
  // ------------------------------------------------------------------
  describe('portal-render.ts — the new styles', () => {
    it('exports the .count-link + .messages + .message + .message-from-operator + .message-from-customer styles', () => {
      // The .count-link (the H7c.2c clickable card).
      expect(PORTAL_RENDER_TS).toMatch(/\.count-link\s*\{/);
      // The .messages + .message styles (the H7c.2c thread view).
      expect(PORTAL_RENDER_TS).toMatch(/\.messages\s*\{/);
      expect(PORTAL_RENDER_TS).toMatch(/\.message\s*\{/);
      expect(PORTAL_RENDER_TS).toMatch(/\.message-from-operator\s*\{/);
      expect(PORTAL_RENDER_TS).toMatch(/\.message-from-customer\s*\{/);
      expect(PORTAL_RENDER_TS).toMatch(/\.message-body\s*\{/);
      expect(PORTAL_RENDER_TS).toMatch(/\.message-note\s*\{/);
    });

    it('the .counts grid is 4 columns on desktop + 2x2 on mobile (responsive)', () => {
      // Desktop: 4 columns.
      expect(PORTAL_RENDER_TS).toMatch(
        /\.counts\s*\{[\s\S]*?grid-template-columns:\s*repeat\(4,\s*1fr\)/
      );
      // Mobile (max-width: 600px): 2x2 grid.
      expect(PORTAL_RENDER_TS).toMatch(
        /@media \(max-width: 600px\)[\s\S]*?\.counts\s*\{[\s\S]*?grid-template-columns:\s*1fr 1fr/
      );
    });
  });
});
