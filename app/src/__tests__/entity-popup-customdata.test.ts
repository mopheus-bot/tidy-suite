/**
 * Tests for (2026-08-16) — entity-popup
 * customDataUrl hook.
 *
 * Per docs/SPEC.md (plan, locked 2026-08-16):
 * Adds a `customDataUrl` option to
 *   `EntityPopupConfig`. When the popup opens in view mode,
 *   the shared script fetches the URL, stashes the JSON
 *   response on `popup.dataset.customData`, and dispatches
 *   `entity-popup-custom-data` on the document. The page's
 *   inline scripts can listen for the event to populate
 *   bespoke UI without doing a second fetch.
 *
 * The customer-popup inline script (which used to
 *   do its own `fetch('/api/customers/:id')` to get
 *   `portalAccessEnabled`) is refactored to listen for the
 *   event. Removes the double-fetch + the 50ms setTimeout
 *   hack.
 *
 * Test scope (~5 new tests, target 1384 -> 1389):
 *   - 1 source-read on entity-popup.ts: the
 *     customDataUrl config field + the script serialization
 *     + the fetchCustomData function + the openPopup call
 *   - 1 source-read on entity-popup.ts: the
 *     'entity-popup-custom-data' document event + the
 *     '-error' variant
 *   - 1 source-read on app-customers.ts: the customer
 *     popup config wires customDataUrl + the inline script
 *     listens for the event (filters by entityId)
 *   - 1 source-read: no more double-fetch (no more
 * Fetch('/api/customers/' + ...) inside the
 *     populateFromPopup function — the shared script owns
 *     the fetch now)
 * 1 source-read on docs/SPEC.md:
 *     closeout exists
 */

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const APP_DIR = join(import.meta.dirname, '..', '..');
const ENTITY_POPUP_TS = readFileSync(
  join(APP_DIR, 'src/lib/entity-popup.ts'),
  'utf-8'
);
const APP_CUSTOMERS_TS = readFileSync(
  join(APP_DIR, 'src/routes/app-customers.ts'),
  'utf-8'
);
// The public specification. The tests below read it and assert that
// it says what the code does -- the spec and the code are checked
// against each other.
const SPEC_MD = readFileSync(
  join(APP_DIR, '..', 'docs/SPEC.md'),
  'utf-8'
);

describe('Entity-popup customDataUrl (2026-08-16)', () => {
  // ------------------------------------------------------------------
  // Entity-popup.ts — the customDataUrl config + script wiring
  // ------------------------------------------------------------------
  describe('entity-popup.ts — the customDataUrl config + script wiring', () => {
    it('EntityPopupConfig has the customDataUrl field (string or function)', () => {
      // The new field on the config. The type is a union:
      // string (static URL) or function (URL builder that
      // takes { entityId }).
      expect(ENTITY_POPUP_TS).toMatch(
        /customDataUrl\?:\s*string\s*\|\s*\([\s\S]*?entityId:\s*string[\s\S]*?\)\s*=>\s*string/,
      );
    });

    it('the shared script serializes the customDataUrl + rehydrates the function variant + calls fetchCustomData from openPopup', () => {
      // The serialization: customDataUrlSerial is JSON-stringified
      // into the script (the string variant is a string; the
      // function variant is serialized as { fnSrc }).
      expect(ENTITY_POPUP_TS).toMatch(
        /customDataUrlSerial\s*=\s*\$\{JSON\.stringify\(customDataUrlSerial\)\}/
      );
      // The function rehydration: eval('(' + fnSrc + ')') for
      // the function variant; the string variant wraps in a
      // closure that returns the string.
      expect(ENTITY_POPUP_TS).toMatch(
        /customDataUrlFn\s*=\s*eval\('\(' \+ customDataUrlSerial\.fnSrc \+ '\)'\)/
      );
      // The fetchCustomData function exists in the shared script.
      expect(ENTITY_POPUP_TS).toMatch(
        /function fetchCustomData\(entityId\)/
      );
      // The openPopup function calls fetchCustomData after
      // dispatching the existing entity-popup-opened event.
      expect(ENTITY_POPUP_TS).toMatch(
        /popup\.dispatchEvent\(new CustomEvent\('entity-popup-opened'[\s\S]*?fetchCustomData\(entity\.id\)/,
      );
    });

    it('the shared script dispatches entity-popup-custom-data on success + entity-popup-custom-data-error on failure', () => {
      // The success event.
      expect(ENTITY_POPUP_TS).toMatch(
        /document\.dispatchEvent\(new CustomEvent\('entity-popup-custom-data'/
      );
      // The success event's detail includes the data.
      expect(ENTITY_POPUP_TS).toMatch(
        /entity-popup-custom-data'[\s\S]*?detail:\s*\{ entityId: entityId, data: data \|\| \{\} \}/
      );
      // The dataset stash on success.
      expect(ENTITY_POPUP_TS).toMatch(
        /popup\.dataset\.customData\s*=\s*JSON\.stringify\(data \|\| \{\}\)/
      );
      // The error event.
      expect(ENTITY_POPUP_TS).toMatch(
        /document\.dispatchEvent\(new CustomEvent\('entity-popup-custom-data-error'/
      );
      // The error dataset marker.
      expect(ENTITY_POPUP_TS).toMatch(
        /popup\.dataset\.customDataError\s*=\s*'1'/
      );
    });
  });

  // ------------------------------------------------------------------
  // App-customers.ts — the customer popup wires customDataUrl
  // ------------------------------------------------------------------
  describe('app-customers.ts — customer popup wires customDataUrl + inline script listens for the event', () => {
    it('the customerPopupConfig declares a customDataUrl function that returns /api/customers/<id>', () => {
      // The config field.
      expect(APP_CUSTOMERS_TS).toMatch(
        /customerPopupConfig: EntityPopupConfig = \{[\s\S]*?customDataUrl:/
      );
      // The URL builder returns the GET /api/customers/:id URL.
      expect(APP_CUSTOMERS_TS).toMatch(
        /customDataUrl:\s*\(\{ entityId \}\) => ['"]\/api\/customers\/['"] \+ encodeURIComponent\(entityId\)/
      );
    });

    it('The inline script listens for entity-popup-custom-data (filtered by entityId) and calls populateFromCustomData', () => {
      // The event listener.
      expect(APP_CUSTOMERS_TS).toMatch(
        /document\.addEventListener\('entity-popup-custom-data'/
      );
      // The entityId filter (the event is document-level so
      // the inline script filters by the open popup's id).
      expect(APP_CUSTOMERS_TS).toMatch(
        /e\.detail\.entityId === openId/
      );
      // The populateFromCustomData function reads data.customer
      // (the GET /api/customers/:id response shape).
      expect(APP_CUSTOMERS_TS).toMatch(
        /populateFromCustomData\(data\)[\s\S]*?data\.customer\.portalAccessEnabled/
      );
      // The error event listener hides the section.
      expect(APP_CUSTOMERS_TS).toMatch(
        /document\.addEventListener\('entity-popup-custom-data-error'/
      );
    });
  });

  // ------------------------------------------------------------------
  // The double-fetch is gone — only 1 fetch per popup open
  // ------------------------------------------------------------------
  describe('The double-fetch is gone — only 1 fetch per popup open', () => {
    it('The populateFromCustomData function does NOT call fetch itself', () => {
      // The populateFromCustomData function takes the data as
      // an argument (no fetch inside). The shared script owns
      // the fetch via customDataUrl.
      expect(APP_CUSTOMERS_TS).toMatch(
        /function populateFromCustomData\(data\)[\s\S]*?setStatus\(/
      );
      // The populateFromCustomData function body has no fetch
      // call. (Other fetches in the file — the PATCH for
      // inline edit + the POST to /portal-access — are
      // separate from the populate function.) Use a
      // non-greedy match with [\s\S]*? — the function is
      // inside a template literal so the indentation
      // varies; we just need to find the closing `}`.
      const populateFn = APP_CUSTOMERS_TS.match(
        /function populateFromCustomData\(data\) \{[\s\S]*?\n\s+\}/
      );
      expect(populateFn, 'populateFromCustomData must exist').toBeTruthy();
      expect(populateFn![0]).not.toMatch(/fetch\(/);
      // No more setTimeout(populateFromPopup, 50) (the old
      // Pattern was a 50ms hack to wait for the
      // shared script's fetch).
      expect(APP_CUSTOMERS_TS).not.toMatch(/setTimeout\(populateFromPopup, 50\)/);
      // No more standalone fetch('/api/customers/' + ...) in
      // The populateFromPopup function (the old
      // double-fetch). The function is renamed + takes data
      // as an arg; the old name is gone.
      expect(APP_CUSTOMERS_TS).not.toMatch(/function populateFromPopup\(/);
    });
  });

  // ------------------------------------------------------------------
  // Docs/SPEC.md — the closeout exists
  // ------------------------------------------------------------------
  describe('Docs/SPEC.md — the closeout', () => {
    it('Has the closeout + mentions customDataUrl + the double-fetch', () => {
      // The closeout section header (now lives in the implementation
      // Log archive after the doc trim.
      expect(SPEC_MD).toMatch(
        /### 7\.13\.1 Entity popup custom data[\s\S]*?SHIPPED 2026-08-16/,
      );
      // The closeout mentions the customDataUrl field.
      expect(SPEC_MD).toMatch(/customDataUrl/);
      // The closeout mentions the double-fetch.
      expect(SPEC_MD).toMatch(/double-fetch/);
      // The closeout mentions the new events.
      expect(SPEC_MD).toMatch(/entity-popup-custom-data/);
    });
  });
});
