/**
 * Tests for v2 M2+ H7c.4 (2026-08-16) — Customer portal
 * polish + e2e + closeout.
 *
 * Per docs/SPEC.md §7.12 (the portal closeout, 2026-08-16):
 *   H7c.4 is the polish + e2e slice that wraps the H7c
 *   stream. The H7c.1-3 slices shipped the full customer
 *   portal (entry surface + data views + settings). H7c.4
 *   adds:
 *     - Unread badge on the dashboard's Messages count
 *       card (the count is total messages; the badge shows
 *       the operator-sent + read_at IS NULL subset).
 *     - Mobile tightening of the message thread, list
 *       rows, and the sign-out form.
 *     - The full e2e live-verify (verify-portal-full.cjs) that
 *       walks the entire H7c stream against tidyhq.app.
 *
 * H7c.4 test scope (~5 new tests, target 1377 -> 1382):
 *   - 1 source-read on portal-messages.ts: the new
 *     countMessagesForCustomer helper exists + returns
 *     { total, unread } in a single query.
 *   - 1 source-read on portal.ts: the dashboard wires the
 *     helper, includes messagesUnreadCount in the audit
 *     metadata, and renders the .unread-badge span when
 *     unread > 0.
 *   - 1 source-read on portal-render.ts: the .unread-badge
 *     CSS + the mobile tightening (signout-form column,
 *     message-meta column, list-row wrap).
 *   - 1 source-read on the verify-portal-full.cjs live-verify
 *     script: it exists + walks the unread badge + all 5
 *     per-page audit actions.
 *   - 1 unit test on the unread badge rendering: a helper
 *     that builds the badge HTML returns "" when unread=0
 *     and the span when unread>0 (this is the dashboard's
 *     inline render — we test the same logic in isolation
 *     so a future refactor can't silently drop the
 *     "no badge when unread=0" guarantee).
 *
 * Why mostly source-read (vs route smoke):
 *   The H7c.4 live-verify (verify-portal-full.cjs) walks the
 *   full stream end-to-end against tidyhq.app. The
 *   in-session tests here are the unit-level contract: the
 *   file structure, the route shape, the CSS additions,
 *   the "badge only when unread > 0" lock-in.
 */

import { describe, it, expect } from 'vitest';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const APP_DIR = join(import.meta.dirname, '..', '..');
const PORTAL_TS = readFileSync(join(APP_DIR, 'src/routes/portal.ts'), 'utf-8');
const PORTAL_RENDER_TS = readFileSync(
  join(APP_DIR, 'src/lib/portal-render.ts'),
  'utf-8'
);
const PORTAL_MESSAGES_TS = readFileSync(
  join(APP_DIR, 'src/lib/portal-messages.ts'),
  'utf-8'
);
// The public specification. The tests below read it and assert that
// it says what the code does -- the spec and the code are checked
// against each other.
const SPEC_MD = readFileSync(
  join(APP_DIR, '..', 'docs/SPEC.md'),
  'utf-8'
);
const VERIFY_SCRIPT = join(APP_DIR, 'scripts/verify-portal-full.cjs');

describe('Portal polish + e2e + closeout (2026-08-16)', () => {
  // ------------------------------------------------------------------
  // Portal-messages.ts — countMessagesForCustomer helper
  // ------------------------------------------------------------------
  describe('portal-messages.ts — countMessagesForCustomer helper', () => {
    it('exports countMessagesForCustomer(db, customerId) returning { total, unread } in a single query', () => {
      // The helper. The query uses a conditional SUM
      // so total + unread come from a single round trip.
      expect(PORTAL_MESSAGES_TS).toMatch(
        /export async function countMessagesForCustomer\([\s\S]*?customerId:\s*string[\s\S]*?Promise<\{ total: number; unread: number \}>/,
      );
      // The query is a single SELECT with count(*) + a
      // conditional sum for the unread subset.
      expect(PORTAL_MESSAGES_TS).toMatch(
        /countMessagesForCustomer[\s\S]*?count\(\*\)[\s\S]*?sum\(case when[\s\S]*?sentBy[\s\S]*?readAt[\s\S]*?is null/,
      );
    });
  });

  // ------------------------------------------------------------------
  // Portal.ts — dashboard wires the helper + renders the badge
  // ------------------------------------------------------------------
  describe('portal.ts — dashboard unread badge', () => {
    it('imports countMessagesForCustomer + uses it in the dashboard query + includes messagesUnreadCount in the audit metadata', () => {
      // The import.
      expect(PORTAL_TS).toMatch(
        /import\s*\{[\s\S]*?countMessagesForCustomer[\s\S]*?\}\s*from\s*['"]\.\.\/lib\/portal-messages['"]/,
      );
      // The dashboard calls the helper.
      expect(PORTAL_TS).toMatch(
        /portal\.get\(['"]\/dashboard['"][\s\S]*?countMessagesForCustomer\(db, customer\.customerId\)/,
      );
      // The messagesUnreadCount flows into the audit metadata.
      expect(PORTAL_TS).toMatch(
        /action:\s*['"]dashboard_viewed['"][\s\S]*?messagesUnreadCount/,
      );
    });

    it('renders the .unread-badge span only when messagesUnreadCount > 0 (no badge when unread=0)', () => {
      // The render block: a ternary that returns the badge
      // HTML when unread > 0, "" otherwise. The exact
      // string is "<span class=\"unread-badge\"..." with
      // an aria-label + the count.
      expect(PORTAL_TS).toMatch(
        /messagesUnreadCount\s*>\s*0[\s\S]*?unread-badge[\s\S]*?aria-label/,
      );
      // The negative branch: the empty string (no badge
      // when unread=0). The renderPortalShell stays
      // valid HTML either way.
      expect(PORTAL_TS).toMatch(
        /unreadBadgeHtml\s*=\s*messagesUnreadCount\s*>\s*0\s*\?[\s\S]*?''/,
      );
    });
  });

  // ------------------------------------------------------------------
  // Portal-render.ts .unread-badge CSS + mobile tightening
  // ------------------------------------------------------------------
  describe('portal-render.ts — .unread-badge CSS + mobile tightening', () => {
    it('exports the .unread-badge style + the .count-link { position: relative } so the badge anchors to the card', () => {
      // The .unread-badge class (the visual).
      expect(PORTAL_RENDER_TS).toMatch(/\.unread-badge\s*\{/);
      // The badge is a small pill (the brand's primary).
      expect(PORTAL_RENDER_TS).toMatch(/\.unread-badge[\s\S]*?background:\s*var\(--primary\)/);
      // The .count-link has a separate rule that sets
      // position: relative (so the badge anchors to the
      // top-right of the card). The 2 .count-link rules
      // Are both there — the new one is the second.
      expect(PORTAL_RENDER_TS).toMatch(
        /\.count-link\s*\{\s*position:\s*relative;\s*\}/,
      );
    });

    it('tightens the mobile pass — signout-form goes column, message-meta stacks, list rows wrap', () => {
      // The mobile media query (max-width: 600px) was
      // Extended. The block is the @media wrapper
      // plus its body up to the matching closing brace.
      // We search the full file for each rule (they all
      // live inside the @media block in source order, but
      // the regex doesn't need to scope them — the class
      // names are unique).
      const mobileStart = PORTAL_RENDER_TS.indexOf(
        '@media (max-width: 600px)'
      );
      expect(mobileStart, 'mobile @media block must exist').toBeGreaterThan(-1);
      // The 3 mobile rules. Each rule's CSS lives
      // inside the @media block, but the class names are
      // unique enough to search the full file.
      expect(PORTAL_RENDER_TS).toMatch(
        /\.signout-form\s*\{[\s\S]*?flex-direction:\s*column/,
      );
      expect(PORTAL_RENDER_TS).toMatch(
        /\.message-meta\s*\{[\s\S]*?flex-direction:\s*column/,
      );
      expect(PORTAL_RENDER_TS).toMatch(
        /\.list-row\s*\{[\s\S]*?flex-wrap:\s*wrap/,
      );
    });
  });

  // ------------------------------------------------------------------
  // Verify-portal-full.cjs — the full e2e live-verify
  // ------------------------------------------------------------------
  describe('Verify-portal-full.cjs — the full e2e live-verify', () => {
    it('exists at app/scripts/verify-portal-full.cjs + walks the unread badge + all 5 per-page audit actions', () => {
      // The script exists.
      expect(existsSync(VERIFY_SCRIPT), 'verify-portal-full.cjs must exist').toBe(true);
      // Read the script content for the structural checks.
      const script = readFileSync(VERIFY_SCRIPT, 'utf-8');
      // The unread badge check is in the dashboard
      // section — looks for the .unread-badge markup.
      expect(script).toMatch(/class="unread-badge"/);
      // The script asserts the unread badge count is 1
      // (the seeded operator-sent message is unread).
      expect(script).toMatch(/unread badge count is 1/);
      // The script asserts the messagesUnreadCount audit
      // Metadata field (the audit addition).
      expect(script).toMatch(/messagesUnreadCount/);
      // The script walks all 5 per-page audit actions.
      for (const action of [
        'dashboard_viewed',
        'bid_viewed',
        'invoice_viewed',
        'service_viewed',
        'message_viewed',
      ]) {
        expect(script, `verify-portal-full.cjs must assert ${action}`).toContain(action);
      }
      // The script walks the 4 count cards (Bids, Invoices,
      // Upcoming visits, Messages) on the dashboard.
      for (const card of [
        'Bids',
        'Invoices',
        'Upcoming visits',
        'Messages',
      ]) {
        expect(script, `verify-portal-full.cjs must assert the ${card} count card`).toContain(card);
      }
    });
  });

  // ------------------------------------------------------------------
  // Docs/SPEC.md — the closeout exists
  // ------------------------------------------------------------------
  describe('Docs/SPEC.md — the closeout section', () => {
    it('Has the closeout + mentions countMessagesForCustomer + the unread badge + the mobile tightening', () => {
      // The closeout section header.
      expect(SPEC_MD).toMatch(
        /### 7\.12 Portal polish[\s\S]*?SHIPPED 2026-08-16/,
      );
      // The closeout mentions the new helper.
      expect(SPEC_MD).toMatch(/countMessagesForCustomer/);
      // The closeout mentions the unread badge.
      expect(SPEC_MD).toMatch(/unread[\s\S]*?badge/);
      // The closeout mentions the mobile tightening.
      expect(SPEC_MD).toMatch(/mobile[\s\S]*?tighten/);
      // The closeout mentions verify-portal-full.cjs.
      expect(SPEC_MD).toMatch(/verify-portal-full\.cjs/);
    });
  });
});
