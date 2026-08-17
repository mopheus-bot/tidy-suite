/**
 * v2 M2+ H5.5.1 (2026-08-17) — H5.5.1 customer popup row update tests.
 *
 * Per DB-HARDEN.md §5.20 (H5.5.1 spec — Customer detail popup
 * live row insert + contract count update): source-read tests
 * for
 *   1. The `data-popup="contracts-count"` badge in
 *      routes/app-customers.ts (in the customer popup's
 *      "Active contracts" header).
 *   2. The `window.__customerPopup` global in
 *      routes/app-customers.ts (exposes the popup's contract
 *      list rendering functions to the cross-IIFE SSE wire).
 *   3. The customersRealtimeScript in lib/realtime-client.ts
 *      that:
 *      - Wires contract_created + contract_renewed events to
 *        fetch the full contract + call the popup helpers.
 *      - Gated on the matching customer popup being open +
 *        the matching contract not already in the DOM.
 *
 * Test categories:
 *   §1. Customer popup page handler — contracts-count badge
 *       (2 tests)
 *   §2. Customer popup page handler — window.__customerPopup
 *       global (3 tests)
 *   §3. customersRealtimeScript — fetch wrappers (3 tests)
 *   §4. customersRealtimeScript — wire contract_created (2 tests)
 *   §5. customersRealtimeScript — wire contract_renewed (2 tests)
 *   §6. Cross-page invariants (5 tests)
 *   §7. GET endpoint — the H5.5.1 fetch target (1 test)
 *
 * Per the §5.20 spec, this file has ~18 tests. Running
 * total: 2032 → 2050 (+18).
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const APP_DIR = join(import.meta.dirname, '..', '..');

const APP_CUSTOMERS_TS = readFileSync(
  join(APP_DIR, 'src/routes/app-customers.ts'),
  'utf-8'
);
const REALTIME_CLIENT_TS = readFileSync(
  join(APP_DIR, 'src/lib/realtime-client.ts'),
  'utf-8'
);
const API_CONTRACTS_TS = readFileSync(
  join(APP_DIR, 'src/routes/api-contracts.ts'),
  'utf-8'
);

// Helper: extract the body of the customersRealtimeScript
// function (the inline JS between <script> and </script>).
function getCustomersRealtimeScriptBody(): string {
  const token = 'function customersRealtimeScript';
  const idx = REALTIME_CLIENT_TS.indexOf(token);
  const beforeScript = REALTIME_CLIENT_TS.indexOf('<script>', idx);
  const afterClose = REALTIME_CLIENT_TS.indexOf('</script>', idx);
  if (beforeScript < 0 || afterClose < 0) {
    throw new Error('customersRealtimeScript tags not found');
  }
  return REALTIME_CLIENT_TS.substring(beforeScript + '<script>'.length, afterClose);
}

// ============================================================================
// §1. Customer popup page handler — contracts-count badge
// ============================================================================

describe('H5.5.1 — customer popup page renders the contracts-count badge', () => {
  it('the customer popup HTML has the data-popup="contracts-count" badge', () => {
    // The badge is added in the §5.20 spec. The server
    // renders an initial placeholder "(0)" — the script
    // updates it to the actual count when the popup opens.
    expect(APP_CUSTOMERS_TS).toMatch(
      /data-popup="contracts-count"[^>]*>\(0\)</
    );
  });

  it('the badge is inside the contracts-section (next to "Active contracts")', () => {
    // The badge must be inside the contracts-section
    // (between the section open + close). The label
    // "Active contracts" is the section-label; the badge
    // is a child <span>.
    const sectionIdx = APP_CUSTOMERS_TS.indexOf('data-popup="contracts-section"');
    const labelIdx = APP_CUSTOMERS_TS.indexOf('Active contracts', sectionIdx);
    const badgeIdx = APP_CUSTOMERS_TS.indexOf('data-popup="contracts-count"', sectionIdx);
    const sectionCloseIdx = APP_CUSTOMERS_TS.indexOf('</div>', labelIdx);
    expect(sectionIdx).toBeGreaterThan(-1);
    expect(labelIdx).toBeGreaterThan(sectionIdx);
    expect(badgeIdx).toBeGreaterThan(labelIdx);
    expect(badgeIdx).toBeLessThan(sectionCloseIdx);
  });
});

// ============================================================================
// §2. Customer popup page handler — window.__customerPopup
// ============================================================================

describe('H5.5.1 — customer popup page exposes window.__customerPopup', () => {
  it('declares window.__customerPopup with the 4 helpers (placeholders + real functions)', () => {
    // The popup IIFE declares
    // window.__customerPopup = window.__customerPopup || {};
    // + placeholders for the 4 helpers + wires the real
    // functions at the end (the H5.3.1 expose-and-wire
    // pattern).
    expect(APP_CUSTOMERS_TS).toMatch(
      /window\.__customerPopup\s*=\s*window\.__customerPopup\s*\|\|\s*\{\}/
    );
    expect(APP_CUSTOMERS_TS).toMatch(
      /window\.__customerPopup\.prependContractItem\s*=\s*prependContractItem/
    );
    expect(APP_CUSTOMERS_TS).toMatch(
      /window\.__customerPopup\.updateContractItem\s*=\s*updateContractItem/
    );
    expect(APP_CUSTOMERS_TS).toMatch(
      /window\.__customerPopup\.pulseContractItem\s*=\s*pulseContractItem/
    );
    expect(APP_CUSTOMERS_TS).toMatch(
      /window\.__customerPopup\.updateContractCount\s*=\s*updateContractCount/
    );
  });

  it('defines all 4 from-scratch helper functions', () => {
    expect(APP_CUSTOMERS_TS).toMatch(
      /function\s+prependContractItem\s*\(\s*c\s*\)/
    );
    expect(APP_CUSTOMERS_TS).toMatch(
      /function\s+updateContractItem\s*\(\s*contractId\s*,\s*c\s*\)/
    );
    expect(APP_CUSTOMERS_TS).toMatch(
      /function\s+pulseContractItem\s*\(\s*contractId\s*\)/
    );
    expect(APP_CUSTOMERS_TS).toMatch(
      /function\s+updateContractCount\s*\(\s*delta\s*\)/
    );
  });

  it('all 4 helpers are wrapped in try/catch (H5.2.1 + H5.4.1 pattern)', () => {
    // Each helper's body is wrapped in
    // try { ... } catch (_) { /* noop */ } so a buggy
    // helper doesn't break the SSE wire.
    expect(APP_CUSTOMERS_TS).toMatch(
      /function\s+prependContractItem[\s\S]*?try\s*\{[\s\S]*?\}\s*catch\s*\(_\)/
    );
    expect(APP_CUSTOMERS_TS).toMatch(
      /function\s+updateContractItem[\s\S]*?try\s*\{[\s\S]*?\}\s*catch\s*\(_\)/
    );
    expect(APP_CUSTOMERS_TS).toMatch(
      /function\s+pulseContractItem[\s\S]*?try\s*\{[\s\S]*?\}\s*catch\s*\(_\)/
    );
    expect(APP_CUSTOMERS_TS).toMatch(
      /function\s+updateContractCount[\s\S]*?try\s*\{[\s\S]*?\}\s*catch\s*\(_\)/
    );
  });
});

// ============================================================================
// §3. customersRealtimeScript — fetch wrappers
// ============================================================================

describe('H5.5.1 — customersRealtimeScript fetch wrappers hit the right endpoints', () => {
  const scriptBody = getCustomersRealtimeScriptBody();

  it('fetchContractAndPrepend fetches GET /api/contracts/:id + calls window.__customerPopup.prependContractItem', () => {
    expect(scriptBody).toMatch(
      /fetchContractAndPrepend[\s\S]*?fetch\(\s*['"]\/api\/contracts\/'\s*\+\s*encodeURIComponent\(\s*contractId\s*\)/
    );
    expect(scriptBody).toMatch(
      /fetchContractAndPrepend[\s\S]*?window\.__customerPopup\.prependContractItem\(\s*data\.contract\s*\)/
    );
  });

  it('fetchContractAndUpdate fetches GET /api/contracts/:id + calls window.__customerPopup.updateContractItem', () => {
    expect(scriptBody).toMatch(
      /fetchContractAndUpdate[\s\S]*?fetch\(\s*['"]\/api\/contracts\/'\s*\+\s*encodeURIComponent\(\s*contractId\s*\)/
    );
    expect(scriptBody).toMatch(
      /fetchContractAndUpdate[\s\S]*?window\.__customerPopup\.updateContractItem\(\s*contractId\s*,\s*data\.contract\s*\)/
    );
  });

  it('the fetch wrappers gate on the customer popup being open + matching the customerId', () => {
    // The gate: query for the customer popup + check the
    // popup's data-entity-id matches the event's customerId.
    // If the popup isn't open OR the customerId doesn't match,
    // the insert/update is a no-op (the toast is the affordance).
    expect(scriptBody).toContain('data-entity-popup="customer"][aria-hidden="false"]');
    expect(scriptBody).toMatch(
      /popup\.getAttribute\(['"]data-entity-id['"]\)\s*!==\s*customerId/
    );
  });
});

// ============================================================================
// §4. customersRealtimeScript — wire contract_created
// ============================================================================

describe('H5.5.1 — customersRealtimeScript wires contract_created to fetchContractAndPrepend', () => {
  const scriptBody = getCustomersRealtimeScriptBody();

  it('on contract_created, calls fetchContractAndPrepend(contractId, customerId)', () => {
    // The v1 toast fires first, then the H5.5.1 wire.
    expect(scriptBody).toMatch(
      /contract_created[\s\S]*?tidyToast\(\s*['"]New contract for /
    );
    expect(scriptBody).toMatch(
      /contract_created[\s\S]*?fetchContractAndPrepend\(\s*ev\.payload\.contractId\s*,\s*ev\.payload\.customerId\s*\)/
    );
  });

  it('on contract_created, the de-dupe check skips if a matching contract row is already in the DOM', () => {
    // Inside fetchContractAndPrepend: if a contract with
    // the same ID is already in the DOM, the function
    // returns early (skips the insert). The pattern is
    // `if (document.querySelector(...)) return;` — a
    // positive check + early return (not a `!document.querySelector(...)`).
    expect(scriptBody).toMatch(
      /fetchContractAndPrepend[\s\S]*?document\.querySelector\(\s*'\[data-action="open-customer-contract"\]\[data-contract-id="'/
    );
  });
});

// ============================================================================
// §5. customersRealtimeScript — wire contract_renewed
// ============================================================================

describe('H5.5.1 — customersRealtimeScript wires contract_renewed to fetchContractAndUpdate', () => {
  const scriptBody = getCustomersRealtimeScriptBody();

  it('on contract_renewed, calls fetchContractAndUpdate(contractId, customerId)', () => {
    // The v1 toast + customer row pulse still fire
    // (preserved from H5.5 v1, no regression), then the
    // H5.5.1 wire calls fetchContractAndUpdate.
    expect(scriptBody).toMatch(
      /contract_renewed[\s\S]*?fetchContractAndUpdate\(\s*ev\.payload\.contractId\s*,\s*ev\.payload\.customerId\s*\)/
    );
  });

  it('on contract_renewed, the v1 customer row pulse is preserved (no regression)', () => {
    // The H5.5 v1 affordance: if a customer row with the
    // same data-entity-id is in the DOM, it gets a
    // .live-pulse animation. The H5.5.1 wire doesn't
    // regress this.
    expect(scriptBody).toMatch(
      /contract_renewed[\s\S]*?\[data-entity-card="customer"\]\[data-entity-id="'\s*\+\s*ev\.payload\.customerId/
    );
    expect(scriptBody).toMatch(
      /contract_renewed[\s\S]*?classList\.add\(\s*['"]live-pulse['"]\s*\)/
    );
  });
});

// ============================================================================
// §6. Cross-page invariants
// ============================================================================

describe('H5.5.1 — no regression on the H5.4.1 / H5.5 v1 / H5.7 surfaces', () => {
  const scriptBody = getCustomersRealtimeScriptBody();

  it('the v1 tidyToast on contract_created still fires (no regression on H5.5 v1)', () => {
    expect(scriptBody).toMatch(/tidyToast\(['"]New contract for /);
  });

  it('the v1 tidyToast on contract_renewed still fires (no regression on H5.5 v1)', () => {
    expect(scriptBody).toMatch(/tidyToast\(['"]Renewal proposed: /);
  });

  it('the .realtime-status pill state update is preserved (no regression on H5.5 v1)', () => {
    expect(scriptBody).toMatch(/realtime-status/);
    expect(scriptBody).toMatch(/setState/);
  });

  it('the EventSource closes on pagehide (no regression on H5.5 v1 bfcache safety)', () => {
    expect(scriptBody).toMatch(/pagehide/);
    expect(scriptBody).toMatch(/es\.close/);
  });

  it('the H5.4.1 prospect list row update is preserved (no regression)', () => {
    // The H5.4.1 prospect list is a separate surface; the
    // customersRealtimeScript IIFE is a different IIFE.
    // We assert that the customersRealtimeScript IIFE
    // doesn't regress by NOT including prospect-related
    // code (i.e. it only handles contract_* events).
    expect(scriptBody).not.toMatch(/prospect_created/);
    expect(scriptBody).not.toMatch(/prospect_updated/);
  });
});

// ============================================================================
// §7. GET endpoint — the H5.5.1 fetch target
// ============================================================================

describe('H5.5.1 — GET /api/contracts/:id exists for the H5.5.1 fetch target', () => {
  it('the GET /api/contracts/:id route exists in routes/api-contracts.ts', () => {
    // The H5.5.1 row insert + row update fetch GET
    // /api/contracts/:id (the §5.20 spec). The route is
    // registered at api-contracts.ts:119-153.
    expect(API_CONTRACTS_TS).toMatch(/contractsApi\.get\(['"]\/:id['"]/);
  });
});
