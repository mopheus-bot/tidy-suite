/**
 * Tests for v2 M2+ H7d.1 (2026-08-16) — entity-popup
 * customDataUrl hook.
 *
 * Per DB-HARDEN.md §7.13 (H7d plan, locked 2026-08-16):
 *   H7d.1 adds a `customDataUrl` option to
 *   `EntityPopupConfig`. When the popup opens in view mode,
 *   the shared script fetches the URL, stashes the JSON
 *   response on `popup.dataset.customData`, and dispatches
 *   `entity-popup-custom-data` on the document. The page's
 *   inline scripts can listen for the event to populate
 *   bespoke UI without doing a second fetch.
 *
 *   The H7c.3b customer-popup inline script (which used to
 *   do its own `fetch('/api/customers/:id')` to get
 *   `portalAccessEnabled`) is refactored to listen for the
 *   event. Removes the double-fetch + the 50ms setTimeout
 *   hack.
 *
 * H7d.1 test scope (~5 new tests, target 1384 -> 1389):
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
 *     fetch('/api/customers/' + ... ) inside the H7c.3b
 *     populateFromPopup function — the shared script owns
 *     the fetch now)
 *   - 1 source-read on DB-HARDEN.md: §7.13.1 H7d.1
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
// DB-HARDEN.md canonical + the per-PR implementation log archive.
// PR 3 (2026-08-19) moved the SHIPPED closeout sections into the
// archive; tests that pin the closeout content read both files so
// the canonical-trim doesn't break the source-read assertions.
const DB_HARDEN_MD = readFileSync(
  join(APP_DIR, '..', 'docs/archive/2026-08-closed-sessions/DB-HARDEN.md'),
  'utf-8'
);
const DB_HARDEN_IMPL_LOG = readFileSync(
  join(APP_DIR, '..', 'docs/archive/2026-08-closed-sessions/DB-HARDEN-implementation-log.md'),
  'utf-8'
);

describe('v2 M2+ H7d.1 — entity-popup customDataUrl (2026-08-16)', () => {
  // ------------------------------------------------------------------
  // §1. entity-popup.ts — the customDataUrl config + script wiring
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
  // §2. app-customers.ts — the customer popup wires customDataUrl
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

    it('the H7c.3b inline script listens for entity-popup-custom-data (filtered by entityId) and calls populateFromCustomData', () => {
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
  // §3. The double-fetch is gone — only 1 fetch per popup open
  // ------------------------------------------------------------------
  describe('the H7c.3b double-fetch is gone — only 1 fetch per popup open', () => {
    it('the H7c.3b populateFromCustomData function does NOT call fetch itself', () => {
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
      // H7c.3b pattern was a 50ms hack to wait for the
      // shared script's fetch).
      expect(APP_CUSTOMERS_TS).not.toMatch(/setTimeout\(populateFromPopup, 50\)/);
      // No more standalone fetch('/api/customers/' + ...) in
      // the populateFromPopup function (the old H7c.3b
      // double-fetch). The function is renamed + takes data
      // as an arg; the old name is gone.
      expect(APP_CUSTOMERS_TS).not.toMatch(/function populateFromPopup\(/);
    });
  });

  // ------------------------------------------------------------------
  // §4. DB-HARDEN.md — the §7.13.1 H7d.1 closeout exists
  // ------------------------------------------------------------------
  describe('DB-HARDEN.md — the §7.13.1 H7d.1 closeout', () => {
    it('has the §7.13.1 H7d.1 closeout + mentions customDataUrl + the H7c.3b double-fetch', () => {
      // The closeout section header (now lives in the implementation
      // log archive after the PR 3 doc trim).
      expect(DB_HARDEN_IMPL_LOG).toMatch(
        /### 7\.13\.1 H7d\.1[\s\S]*?SHIPPED 2026-08-16/,
      );
      // The closeout mentions the customDataUrl field.
      expect(DB_HARDEN_IMPL_LOG).toMatch(/customDataUrl/);
      // The closeout mentions the H7c.3b double-fetch.
      expect(DB_HARDEN_IMPL_LOG).toMatch(/double-fetch/);
      // The closeout mentions the new events.
      expect(DB_HARDEN_IMPL_LOG).toMatch(/entity-popup-custom-data/);
    });
  });
});
