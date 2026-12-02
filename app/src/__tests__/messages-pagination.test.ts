/**
 * Tests for v2 M2+ H7d.2 (2026-08-16) — /portal/messages
 * pagination.
 *
 * Per docs/SPEC.md §7.13 + §7.12 gap #5:
 *   H7d.2 adds cursor-based pagination to /portal/messages
 *   with both "Load older" + "Load newer" buttons. The
 *   listMessagesForCustomer helper (H7c.2b) only supports
 *   forward pagination (cursor = "newer than this"); for
 *   the portal page, the user needs both directions
 *   (the thread is shown oldest-first).
 *
 *   H7d.2 ships:
 *     - A new listMessagesPage helper that takes
 *       { before, after, limit } and returns
 *       { messages, hasMoreOlder, hasMoreNewer }
 *     - The /portal/messages route uses it, parses
 *       ?before=<sentAt> + ?after=<sentAt> query params,
 *       renders the "Load older" + "Load newer" buttons
 *     - The .messages-nav CSS (a pill button between the
 *       list + the v1 read-only disclaimer)
 *     - The audit log includes the cursor + hasMore flags
 *
 * H7d.2 test scope (~4 new tests, target 1389 -> 1393):
 *   - 1 source-read on portal-messages.ts: the new
 *     listMessagesPage helper signature + return type
 *   - 1 source-read on portal.ts: the route uses the
 *     helper + parses before/after + renders the nav
 *   - 1 source-read on portal-render.ts: the .messages-nav
 *     CSS exists
 *   - 1 source-read on docs/SPEC.md: §7.13.2 H7d.2
 *     closeout exists
 */

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const APP_DIR = join(import.meta.dirname, '..', '..');
const PORTAL_MESSAGES_TS = readFileSync(
  join(APP_DIR, 'src/lib/portal-messages.ts'),
  'utf-8'
);
const PORTAL_TS = readFileSync(join(APP_DIR, 'src/routes/portal.ts'), 'utf-8');
const PORTAL_RENDER_TS = readFileSync(
  join(APP_DIR, 'src/lib/portal-render.ts'),
  'utf-8'
);
// The public specification. The tests below read it and assert that
// it says what the code does -- the spec and the code are checked
// against each other.
const SPEC_MD = readFileSync(
  join(APP_DIR, '..', 'docs/SPEC.md'),
  'utf-8'
);

describe('/portal/messages pagination (2026-08-16)', () => {
  // ------------------------------------------------------------------
  // Portal-messages.ts — listMessagesPage helper
  // ------------------------------------------------------------------
  describe('portal-messages.ts — listMessagesPage helper', () => {
    it('exports listMessagesPage(db, customerId, opts) returning { messages, hasMoreOlder, hasMoreNewer }', () => {
      // The new helper. The opts take before + after + limit.
      // Exactly one of before/after is set; the helper
      // resolves the conflict in favor of "before".
      expect(PORTAL_MESSAGES_TS).toMatch(
        /export async function listMessagesPage\([\s\S]*?opts: \{ before\?: number; after\?: number; limit\?: number \} = \{\}/,
      );
      // The return type is a tagged object with both flags.
      expect(PORTAL_MESSAGES_TS).toMatch(
        /Promise<MessagesPage>/
      );
      // The MessagesPage type has the 3 fields.
      expect(PORTAL_MESSAGES_TS).toMatch(
        /export type MessagesPage = \{[\s\S]*?hasMoreOlder: boolean;[\s\S]*?hasMoreNewer: boolean;/
      );
    });

    it('the query supports both directions (sent_at < before for older, sent_at > after for newer)', () => {
      // The "older" direction: sent_at < before. The
      // conditions array gets pushed with the < operator
      // when before is set. The literal in the file is
      // `${schema.customerMessages.sentAt} < ${new Date(before)...}`
      // (the `}` is between `sentAt` and `<`).
      expect(PORTAL_MESSAGES_TS).toMatch(
        /sentAt\} < \$\{new Date\(before\)/
      );
      // The "newer" direction: sent_at > after.
      expect(PORTAL_MESSAGES_TS).toMatch(
        /sentAt\} > \$\{new Date\(after\)/
      );
      // The default (no cursor) returns the oldest 50.
      expect(PORTAL_MESSAGES_TS).toMatch(
        /\.orderBy\(asc\(schema\.customerMessages\.sentAt\)\)\s*\.limit\(limit\)/
      );
    });
  });

  // ------------------------------------------------------------------
  // Portal.ts — the route uses the helper + renders the nav
  // ------------------------------------------------------------------
  describe('portal.ts — /portal/messages route uses listMessagesPage + renders pagination', () => {
    it('the route reads ?before + ?after query params + passes them to listMessagesPage', () => {
      // The query-param parsing.
      expect(PORTAL_TS).toMatch(
        /portal\.get\(['"]\/messages['"],\s*requireCustomer[\s\S]*?const beforeStr = c\.req\.query\(['"]before['"]\)/
      );
      expect(PORTAL_TS).toMatch(
        /const afterStr = c\.req\.query\(['"]after['"]\)/
      );
      // The call to listMessagesPage.
      expect(PORTAL_TS).toMatch(
        /listMessagesPage\([\s\S]*?before, after, limit: 50/
      );
      // The destructured return.
      expect(PORTAL_TS).toMatch(
        /const \{ messages, hasMoreOlder, hasMoreNewer \} = await listMessagesPage/
      );
    });

    it('renders the "Load older" + "Load newer" buttons based on hasMoreOlder + hasMoreNewer', () => {
      // The "Load older" button (above the list).
      expect(PORTAL_TS).toMatch(
        /hasMoreOlder[\s\S]*?\/portal\/messages\?before=/
      );
      expect(PORTAL_TS).toMatch(/Load older messages/);
      // The "Load newer" button (below the list).
      expect(PORTAL_TS).toMatch(
        /hasMoreNewer[\s\S]*?\/portal\/messages\?after=/
      );
      expect(PORTAL_TS).toMatch(/Load newer messages/);
    });

    it('includes the cursor + hasMore flags in the message_viewed audit log metadata', () => {
      // The audit metadata now includes the cursor info.
      expect(PORTAL_TS).toMatch(
        /action:\s*['"]message_viewed['"][\s\S]*?hasMoreOlder/
      );
      expect(PORTAL_TS).toMatch(
        /action:\s*['"]message_viewed['"][\s\S]*?hasMoreNewer/
      );
      expect(PORTAL_TS).toMatch(
        /cursor: before !== undefined \? `before:\$\{before\}` : after !== undefined \? `after:\$\{after\}` : 'page1'/
      );
    });
  });

  // ------------------------------------------------------------------
  // Portal-render.ts — the .messages-nav CSS
  // ------------------------------------------------------------------
  describe('portal-render.ts — the .messages-nav CSS', () => {
    it('exports the .messages-nav style (a full-width purple pill button between the list + the disclaimer)', () => {
      // The new class.
      expect(PORTAL_RENDER_TS).toMatch(/\.messages-nav\s*\{/);
      // It's a block-level element (not a flex item).
      expect(PORTAL_RENDER_TS).toMatch(/\.messages-nav[\s\S]*?display:\s*block/);
      // It uses the brand's primary (purple) for the bg.
      expect(PORTAL_RENDER_TS).toMatch(
        /\.messages-nav[\s\S]*?background:\s*rgba\(102, 51, 153,/
      );
    });
  });

  // ------------------------------------------------------------------
  // Docs/SPEC.md — the closeout
  // ------------------------------------------------------------------
  describe('Docs/SPEC.md — the closeout', () => {
    it('Has the closeout + mentions listMessagesPage + the "Load older" + "Load newer" buttons', () => {
      // The closeout section header.
      expect(SPEC_MD).toMatch(
        /### 7\.13\.2 Message pagination[\s\S]*?SHIPPED 2026-08-16/,
      );
      // The closeout mentions the new helper.
      expect(SPEC_MD).toMatch(/listMessagesPage/);
      // The closeout mentions the pagination buttons.
      expect(SPEC_MD).toMatch(/Load older/);
      expect(SPEC_MD).toMatch(/Load newer/);
    });
  });
});
