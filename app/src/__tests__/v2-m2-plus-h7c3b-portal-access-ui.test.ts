/**
 * Tests for v2 M2+ H7c.3b (2026-08-16) — Org-admin
 * "Enable portal access" button on the customer popup.
 *
 * Per DB-HARDEN.md §7.3 (H7c closeout) + CUSTOMER-PORTAL.md
 * Phase 3 + RBAC.md §6.3:
 *   H7c.3b is the org-admin UI slice. The H7c.3a API
 *   (`POST /api/customers/:id/portal-access`) is in place;
 *   H7c.3b wires the operator-side button on the
 *   customer popup to call that API.
 *
 * H7c.3b scope:
 *   - The customer popup's view-mode body gets a new
 *     "Customer portal" form-section with the toggle
 *     + the "Send sign-in link" button
 *   - The GET /api/customers/:id response includes
 *     `portalAccessEnabled` (the UI reads it)
 *   - An inline script wires the 2 buttons to POST to
 *     the H7c.3a API
 *   - A new .portal-access-actions style (button row)
 *
 * H7c.3b test scope (~3 new tests, target 1368 -> 1371):
 *   - 1 source-read on app-customers.ts (the new section
 *     + the inline script + the 2 buttons + the data-action
 *     attributes)
 *   - 1 source-read on customers.ts (the new
 *     `portalAccessEnabled` field on the serializer)
 *   - 1 source-read on page.ts (the new
 *     `.portal-access-actions` style)
 */

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const APP_DIR = join(import.meta.dirname, '..', '..');
const APP_CUSTOMERS_TS = readFileSync(
  join(APP_DIR, 'src/routes/app-customers.ts'),
  'utf-8'
);
const CUSTOMERS_TS = readFileSync(
  join(APP_DIR, 'src/routes/customers.ts'),
  'utf-8'
);
const PAGE_TS = readFileSync(join(APP_DIR, 'src/lib/page.ts'), 'utf-8');

describe('v2 M2+ H7c.3b — portal-access UI (customer popup) (2026-08-16)', () => {
  // ------------------------------------------------------------------
  // §1. app-customers.ts — the new "Customer portal" form-section
  // ------------------------------------------------------------------
  describe('app-customers.ts — the new "Customer portal" form-section', () => {
    it('has the toggle + send-invite buttons + the inline script that wires them to the H7c.3a API', () => {
      // The new section in the view-mode body.
      expect(APP_CUSTOMERS_TS).toMatch(
        /data-popup="portal-access-section"/
      );
      // The toggle button.
      expect(APP_CUSTOMERS_TS).toMatch(
        /data-action="portal-access-toggle"/
      );
      // The send-invite button (visible only when enabled).
      expect(APP_CUSTOMERS_TS).toMatch(
        /data-action="portal-access-send-invite"/
      );
      // The status row (Enabled / Disabled).
      expect(APP_CUSTOMERS_TS).toMatch(/data-popup="portal-access-status"/);
      // The inline script wires the buttons to the H7c.3a
      // API: POST /api/customers/:id/portal-access.
      // (The actual code is a fetch() call with the
      // customerId interpolated via encodeURIComponent;
      // we just check the URL pattern + the POST method.)
      expect(APP_CUSTOMERS_TS).toMatch(
        /fetch\(['"]\/api\/customers\/['"][\s\S]*?\/portal-access/
      );
      // The method is POST (matches the H7c.3a route).
      // The actual code is:
      //   fetch('/api/customers/' + encodeURIComponent(customerId) + '/portal-access', {
      //     method: 'POST',
      //   ...so the URL appears first, then the method.
      expect(APP_CUSTOMERS_TS).toMatch(
        /\/portal-access[\s\S]*?method:\s*['"]POST['"]/
      );
      // The toggle label switches between "Enable" and
      // "Disable" based on the current state.
      expect(APP_CUSTOMERS_TS).toMatch(
        /toggleLabel\.textContent = 'Enable portal access'/
      );
      expect(APP_CUSTOMERS_TS).toMatch(
        /toggleLabel\.textContent = 'Disable portal access'/
      );
      // The send-invite button is hidden when the portal is
      // disabled (the operator can't send a link if the
      // portal is off).
      expect(APP_CUSTOMERS_TS).toMatch(
        /sendInviteBtn\.hidden = true/
      );
    });

    it('the missing-email guard prevents enabling without a contact email', () => {
      // The guard: if the customer has no contact email,
      // the toggle is hidden + a friendly hint is shown.
      expect(APP_CUSTOMERS_TS).toMatch(
        /data-popup="portal-access-missing-email"/
      );
      expect(APP_CUSTOMERS_TS).toMatch(
        /Add a contact email to this customer before enabling portal access/
      );
      // The setStatus function's "no email" branch.
      expect(APP_CUSTOMERS_TS).toMatch(
        /missingEmailEl\.hidden = false/
      );
    });

    it('the inline script listens for the shared entity-popup-custom-data event (the H7d.1 hook — replaces the H7c.3b double-fetch)', () => {
      // v2 M2+ H7d.1 (2026-08-16) — The shared entity-popup
      // script dispatches 'entity-popup-custom-data' on the
      // document when the customDataUrl fetch resolves. The
      // H7c.3b inline script listens for it (filters by
      // entityId so only the open customer popup reacts)
      // + populates the section. Replaces the H7c.3b
      // double-fetch + the 50ms setTimeout dance.
      expect(APP_CUSTOMERS_TS).toMatch(/entity-popup-custom-data/);
      // The handler filters by entityId.
      expect(APP_CUSTOMERS_TS).toMatch(
        /e\.detail\.entityId === openId/
      );
      // The customerPopupConfig wires the customDataUrl.
      expect(APP_CUSTOMERS_TS).toMatch(
        /customDataUrl:[\s\S]*?\/api\/customers\//
      );
    });
  });

  // ------------------------------------------------------------------
  // §2. customers.ts — the new portalAccessEnabled field
  // ------------------------------------------------------------------
  describe('customers.ts — the GET /api/customers/:id response now includes portalAccessEnabled', () => {
    it('the serializeCustomer helper includes portalAccessEnabled as a boolean', () => {
      // The new field in the serializer.
      expect(CUSTOMERS_TS).toMatch(
        /portalAccessEnabled: Boolean\(c\.portalAccessEnabled\)/
      );
    });
  });

  // ------------------------------------------------------------------
  // §3. page.ts — the new .portal-access-actions style
  // ------------------------------------------------------------------
  describe('page.ts — the .portal-access-actions style', () => {
    it('the new style is defined + lays out the 2 buttons side-by-side', () => {
      // The new class.
      expect(PAGE_TS).toMatch(/\.portal-access-actions\s*\{/);
      // Flex layout (the 2 buttons sit side-by-side).
      expect(PAGE_TS).toMatch(/display:\s*flex/);
    });
  });
});
