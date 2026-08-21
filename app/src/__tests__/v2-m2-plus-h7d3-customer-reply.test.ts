/**
 * Tests for v2 M2+ H7d.3 (2026-08-16) — Customer reply
 * path on /portal/messages.
 *
 * Per DB-HARDEN.md §7.13 (H7d plan) + §7.12 gap #2:
 *   H7d.3 adds the customer's send path. The H7c.2b
 *   `createOperatorMessage` helper is the operator-side
 *   target. H7d.3 adds the parallel `createCustomerMessage`
 *   helper + a `POST /api/customer/messages` route + the
 *   reply form on /portal/messages. The v1 read-only
 *   disclaimer ("Replying from the portal is coming soon")
 *   is removed.
 *
 * H7d.3 test scope (~6 new tests, target 1393 -> 1399):
 *   - 1 source-read on portal-messages.ts: the new
 *     createCustomerMessage helper exists + sets
 *     sentBy='customer' + readAt=sentAt
 *   - 1 source-read on customer.ts: the new POST /messages
 *     route (requireCustomer, body validation, helper call,
 *     audit, response shape)
 *   - 1 source-read on portal.ts: the reply form renders
 *     (textarea + send button + inline script) + the v1
 *     disclaimer is GONE
 *   - 1 source-read on portal-render.ts: the .reply-form
 *     CSS exists
 *   - 1 source-read on customer.ts: the 'customer_replied'
 *     audit action is added
 *   - 1 source-read on DB-HARDEN.md: §7.13.3 H7d.3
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
const CUSTOMER_TS = readFileSync(join(APP_DIR, 'src/routes/customer.ts'), 'utf-8');
const PORTAL_TS = readFileSync(join(APP_DIR, 'src/routes/portal.ts'), 'utf-8');
const PORTAL_RENDER_TS = readFileSync(
  join(APP_DIR, 'src/lib/portal-render.ts'),
  'utf-8'
);
const DB_HARDEN_MD = readFileSync(
  join(APP_DIR, '..', 'docs/archive/2026-08-closed-sessions/DB-HARDEN.md'),
  'utf-8'
);

describe('v2 M2+ H7d.3 — /portal/messages customer reply (2026-08-16)', () => {
  // ------------------------------------------------------------------
  // §1. portal-messages.ts — createCustomerMessage helper
  // ------------------------------------------------------------------
  describe('portal-messages.ts — createCustomerMessage helper', () => {
    it('exports createCustomerMessage(db, input) writing sentBy=customer + readAt=sentAt', () => {
      // The new helper. Parallel to createOperatorMessage
      // but no operatorUserId.
      expect(PORTAL_MESSAGES_TS).toMatch(
        /export async function createCustomerMessage\([\s\S]*?body: string;[\s\S]*?threadId\?: string;[\s\S]*?sentAt\?: number;/
      );
      // The helper writes sentBy='customer' (the CHECK
      // constraint allows only 'customer' or 'operator').
      expect(PORTAL_MESSAGES_TS).toMatch(
        /createCustomerMessage[\s\S]*?sentBy: 'customer'/
      );
      // operatorUserId is null for customer-sent messages.
      expect(PORTAL_MESSAGES_TS).toMatch(
        /createCustomerMessage[\s\S]*?operatorUserId: null/
      );
      // readAt is set to sentAt (the customer's own
      // messages are "read" by definition; the operator
      // sees them as unread when they next open the thread).
      expect(PORTAL_MESSAGES_TS).toMatch(
        /createCustomerMessage[\s\S]*?readAt: new Date\(sentAt\)/
      );
    });
  });

  // ------------------------------------------------------------------
  // §2. customer.ts — POST /api/customer/messages
  // ------------------------------------------------------------------
  describe('customer.ts — POST /api/customer/messages', () => {
    it('exports a requireCustomer route that validates body + calls createCustomerMessage + audits customer_replied', () => {
      // The new route.
      expect(CUSTOMER_TS).toMatch(
        /customer\.post\(['"]\/messages['"],\s*requireCustomer/
      );
      // The endpoint path is correct.
      expect(CUSTOMER_TS).toMatch(
        /customer\.post\(['"]\/messages['"],\s*requireCustomer, async \(c\) => \{/
      );
      // It imports createCustomerMessage.
      expect(CUSTOMER_TS).toMatch(
        /import \{[\s\S]*?createCustomerMessage[\s\S]*?\} from ['"]\.\.\/lib\/portal-messages['"]/
      );
      // Body validation: empty body returns 400.
      expect(CUSTOMER_TS).toMatch(
        /trimmed\.length === 0[\s\S]*?error: 'empty_body'/
      );
      // Body validation: too-long body returns 400.
      expect(CUSTOMER_TS).toMatch(
        /messageBody\.length > 2000[\s\S]*?error: 'message_too_long'/
      );
      // It calls the helper.
      expect(CUSTOMER_TS).toMatch(
        /createCustomerMessage\(db, \{[\s\S]*?id: messageId,[\s\S]*?customerId: customer\.customerId,[\s\S]*?orgId: customer\.orgId,/
      );
      // The customer_replied audit action fires.
      expect(CUSTOMER_TS).toMatch(
        /action:\s*['"]customer_replied['"]/
      );
    });
  });

  // ------------------------------------------------------------------
  // §3. portal.ts — the reply form renders + the v1 disclaimer is GONE
  // ------------------------------------------------------------------
  describe('portal.ts — reply form renders + the v1 "Replying soon" disclaimer is GONE', () => {
    it('renders the reply form (textarea + send button + inline script) on /portal/messages', () => {
      // The form is in the messages card.
      expect(PORTAL_TS).toMatch(
        /<form id="reply-form" class="reply-form"/
      );
      // The textarea.
      expect(PORTAL_TS).toMatch(/<textarea id="reply-body" name="body" rows="4" maxlength="2000"/);
      // The send button.
      expect(PORTAL_TS).toMatch(/<button id="reply-submit" type="submit" class="cta">Send reply<\/button>/);
      // The inline script (the form-submit handler).
      expect(PORTAL_TS).toMatch(/document\.getElementById\('reply-form'\)[\s\S]*?form\.addEventListener\('submit'/);
      // The form posts to /api/customer/messages.
      expect(PORTAL_TS).toMatch(
        /data-msg-endpoint="\/api\/customer\/messages"/
      );
      // The page reloads on success (bfcache-bust).
      expect(PORTAL_TS).toMatch(
        /data-redirect="\/portal\/messages"/
      );
    });

    it('the v1 "Replying from the portal is coming soon" disclaimer is REMOVED', () => {
      // The H7c.2c v1 disclaimer is gone (the customer can
      // now reply).
      expect(PORTAL_TS).not.toMatch(/Replying from the portal is coming soon/);
    });
  });

  // ------------------------------------------------------------------
  // §4. portal-render.ts — the .reply-form CSS
  // ------------------------------------------------------------------
  describe('portal-render.ts — the .reply-form CSS', () => {
    it('exports the .reply-form + .reply-form-meta + .reply-form-status styles', () => {
      // The form class.
      expect(PORTAL_RENDER_TS).toMatch(/\.reply-form\s*\{/);
      // The meta row (char count + status).
      expect(PORTAL_RENDER_TS).toMatch(/\.reply-form-meta\s*\{/);
      // The status (error state).
      expect(PORTAL_RENDER_TS).toMatch(/\.reply-form-status-error\s*\{/);
    });
  });

  // ------------------------------------------------------------------
  // §5. customer.ts — the customer_replied audit action is added
  // ------------------------------------------------------------------
  describe('customer.ts — the customer_replied audit action', () => {
    it('the route writes a customer_replied audit row with ip, userAgent, messageId, sentAt, bodyLength', () => {
      // The audit metadata includes the message ID + sentAt
      // + body length (for analytics — "how long are customer
      // replies typically?").
      expect(CUSTOMER_TS).toMatch(
        /action:\s*['"]customer_replied['"][\s\S]*?messageId: result\.id/
      );
      expect(CUSTOMER_TS).toMatch(
        /action:\s*['"]customer_replied['"][\s\S]*?sentAt: result\.sentAt/
      );
      expect(CUSTOMER_TS).toMatch(
        /action:\s*['"]customer_replied['"][\s\S]*?bodyLength: messageBody\.length/
      );
    });
  });

  // ------------------------------------------------------------------
  // §6. DB-HARDEN.md — the §7.13.3 H7d.3 closeout
  // ------------------------------------------------------------------
  describe('DB-HARDEN.md — the §7.13.3 H7d.3 closeout', () => {
    it('has the §7.13.3 H7d.3 closeout + mentions createCustomerMessage + the reply form', () => {
      // The closeout section header.
      expect(DB_HARDEN_MD).toMatch(
        /### 7\.13\.3 H7d\.3[\s\S]*?SHIPPED 2026-08-16/,
      );
      // The closeout mentions the new helper.
      expect(DB_HARDEN_MD).toMatch(/createCustomerMessage/);
      // The closeout mentions the reply form.
      expect(DB_HARDEN_MD).toMatch(/reply form/);
      // The closeout mentions the operator integration
      // note (the operator notification is a separate
      // workstream).
      expect(DB_HARDEN_MD).toMatch(/operator's outbound comms/);
    });
  });
});
