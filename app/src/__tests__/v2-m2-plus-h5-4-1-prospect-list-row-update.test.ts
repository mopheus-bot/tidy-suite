/**
 * v2 M2+ H5.4.1 (2026-08-17) — H5.4.1 prospect list row update tests.
 *
 * Per DB-HARDEN.md §5.19 (H5.4.1 spec — Prospect list live row
 * insert + row update + "Last bid" callout + overview
 * dashboard): source-read tests for
 *   1. The window.__prospectsListContext global in
 *      routes/app-prospects.ts (inlines the filter / search /
 *      sort state so the prospectsRealtimeScript IIFE can read it).
 *   2. The window.__prospectsOverviewContext global in
 *      routes/app-prospects-overview.ts (inlines the initial
 *      funnel counts + active/recent bid IDs so the
 *      prospectsOverviewRealtimeScript IIFE can read it).
 *   3. The prospectsRealtimeScript in lib/realtime-client.ts
 *      that:
 *      - Defines 6 helpers (buildRowHtml, prependNewRow,
 *        insertNewRowSorted, updateExistingRow,
 *        updateLatestBidForProspect, fetchProspectAndUpdate,
 *        fetchBidAndUpdateLatest).
 *      - Wires 4 event types (prospect_created,
 *        prospect_updated, bid_created, bid_status_changed).
 *      - Mirrors the server-side render template in
 *        routes/app-prospects.ts:226-258 (the same
 *        data-entity-* attributes).
 *   4. The prospectsOverviewRealtimeScript in
 *      lib/realtime-client.ts that updates the funnel counts +
 *      the active-bids + recent-activity lists on bid events.
 *
 * Test categories:
 *   §1. Prospect list page handler — window.__prospectsListContext
 *       global (3 tests)
 *   §2. Prospect overview page handler —
 *       window.__prospectsOverviewContext global + .realtime-status
 *       pill (3 tests)
 *   §3. prospectsRealtimeScript — 6 helpers (6 tests)
 *   §4. prospectsRealtimeScript — 4 event wires (4 tests)
 *   §5. prospectsRealtimeScript — buildRowHtml mirrors the
 *       server-side render (1 test)
 *   §6. prospectsRealtimeScript — insertNewRowSorted sort keys
 *       (4 tests)
 *   §7. prospectsRealtimeScript — updateExistingRow updates
 *       all visible attrs (4 tests)
 *   §8. prospectsRealtimeScript — updateLatestBidForProspect
 *       (3 tests)
 *   §9. prospectsRealtimeScript — fetch wrappers (3 tests)
 *   §10. prospectsOverviewRealtimeScript — funnel + lists
 *        updates (5 tests)
 *   §11. Cross-page invariants (4 tests)
 *   §12. GET endpoints (2 tests)
 *
 * Per the §5.19 spec, this file has ~40 tests. Running
 * total: 1990 → 2030 (+40).
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const APP_DIR = join(import.meta.dirname, '..', '..');

const APP_PROSPECTS_TS = readFileSync(
  join(APP_DIR, 'src/routes/app-prospects.ts'),
  'utf-8'
);
const APP_PROSPECTS_OVERVIEW_TS = readFileSync(
  join(APP_DIR, 'src/routes/app-prospects-overview.ts'),
  'utf-8'
);
const REALTIME_CLIENT_TS = readFileSync(
  join(APP_DIR, 'src/lib/realtime-client.ts'),
  'utf-8'
);
const PROSPECTS_TS = readFileSync(
  join(APP_DIR, 'src/routes/prospects.ts'),
  'utf-8'
);
const BIDS_TS = readFileSync(join(APP_DIR, 'src/routes/bids.ts'), 'utf-8');

// Helper: extract the body of the prospectsRealtimeScript
// function (the inline JS between <script> and </script>).
function getProspectsRealtimeScriptBody(): string {
  const token = 'function prospectsRealtimeScript';
  const idx = REALTIME_CLIENT_TS.indexOf(token);
  const beforeScript = REALTIME_CLIENT_TS.indexOf('<script>', idx);
  const afterClose = REALTIME_CLIENT_TS.indexOf('</script>', idx);
  if (beforeScript < 0 || afterClose < 0) {
    throw new Error('prospectsRealtimeScript tags not found');
  }
  return REALTIME_CLIENT_TS.substring(beforeScript + '<script>'.length, afterClose);
}

// Helper: extract the body of the prospectsOverviewRealtimeScript
// function (the inline JS between <script> and </script>).
function getProspectsOverviewRealtimeScriptBody(): string {
  const token = 'function prospectsOverviewRealtimeScript';
  const idx = REALTIME_CLIENT_TS.indexOf(token);
  const beforeScript = REALTIME_CLIENT_TS.indexOf('<script>', idx);
  const afterClose = REALTIME_CLIENT_TS.indexOf('</script>', idx);
  if (beforeScript < 0 || afterClose < 0) {
    throw new Error('prospectsOverviewRealtimeScript tags not found');
  }
  return REALTIME_CLIENT_TS.substring(beforeScript + '<script>'.length, afterClose);
}

// ============================================================================
// §1. Prospect list page handler — window.__prospectsListContext
// ============================================================================

describe('H5.4.1 — prospect list page inlines window.__prospectsListContext', () => {
  it('declares window.__prospectsListContext with the right shape', () => {
    // The actual code uses a TS template literal:
    //   window.__prospectsListContext = ${JSON.stringify({ ... })};
    // The regex must match `${JSON.stringify(` (the
    // template-literal interpolation).
    expect(APP_PROSPECTS_TS).toMatch(
      /window\.__prospectsListContext\s*=\s*\$\{JSON\.stringify\(\s*\{[\s\S]*?hasStatusFilter[\s\S]*?hasSearch[\s\S]*?sort/
    );
  });

  it('the page inlines the context BEFORE the prospectsRealtimeScript() call', () => {
    // The IIFE reads window.__prospectsListContext; the page
    // must inline it BEFORE the script call. The H5.2.1
    // dispatch pill pattern. We look for the call site
    // (the `${prospectsRealtimeScript()}` template literal,
    // not the comment reference at line 273).
    const ctxIdx = APP_PROSPECTS_TS.indexOf('window.__prospectsListContext =');
    const scriptCallIdx = APP_PROSPECTS_TS.indexOf('${prospectsRealtimeScript()}');
    expect(ctxIdx).toBeGreaterThan(-1);
    expect(scriptCallIdx).toBeGreaterThan(-1);
    expect(ctxIdx).toBeLessThan(scriptCallIdx);
  });

  it('the sort field is `${sort}-${dir}` (the readListParams output shape)', () => {
    // The page uses readListParams to parse sort + dir, then
    // formats as `${sort}-${dir}` for the context global.
    // The whole context line is one TS template literal
    // interpolation, so we match the literal string shape.
    expect(APP_PROSPECTS_TS).toContain("sort: `${sort}-${dir}`");
  });
});

// ============================================================================
// §2. Prospect overview page handler — window.__prospectsOverviewContext
// ============================================================================

describe('H5.4.1 — prospect overview page inlines window.__prospectsOverviewContext', () => {
  it('declares window.__prospectsOverviewContext with the right shape', () => {
    // Same template-literal interpolation as the prospect
    // list page (§1).
    expect(APP_PROSPECTS_OVERVIEW_TS).toMatch(
      /window\.__prospectsOverviewContext\s*=\s*\$\{JSON\.stringify\(\s*\{[\s\S]*?funnelCounts[\s\S]*?activeBidIds[\s\S]*?recentBidIds/
    );
  });

  it('the overview page renders a .realtime-status pill in the header', () => {
    expect(APP_PROSPECTS_OVERVIEW_TS).toMatch(
      /<span\s+class="realtime-status"\s+data-state="connecting"/
    );
  });

  it('the overview page mounts prospectsOverviewRealtimeScript()', () => {
    expect(APP_PROSPECTS_OVERVIEW_TS).toMatch(
      /prospectsOverviewRealtimeScript\(\)/
    );
  });
});

// ============================================================================
// §3. prospectsRealtimeScript — 6 helpers
// ============================================================================

describe('H5.4.1 — prospectsRealtimeScript defines 6 helpers', () => {
  const scriptBody = getProspectsRealtimeScriptBody();

  it('defines buildRowHtml(p)', () => {
    expect(scriptBody).toMatch(/function\s+buildRowHtml\s*\(\s*p\s*\)/);
  });

  it('defines prependNewRow(p)', () => {
    expect(scriptBody).toMatch(/function\s+prependNewRow\s*\(\s*p\s*\)/);
  });

  it('defines insertNewRowSorted(p, sortKey)', () => {
    expect(scriptBody).toMatch(/function\s+insertNewRowSorted\s*\(\s*p\s*,\s*sortKey\s*\)/);
  });

  it('defines updateExistingRow(prospectId, p)', () => {
    expect(scriptBody).toMatch(/function\s+updateExistingRow\s*\(\s*prospectId\s*,\s*p\s*\)/);
  });

  it('defines updateLatestBidForProspect(prospectId, bid)', () => {
    expect(scriptBody).toMatch(
      /function\s+updateLatestBidForProspect\s*\(\s*prospectId\s*,\s*bid\s*\)/
    );
  });

  it('defines fetchProspectAndUpdate + fetchBidAndUpdateLatest fetch wrappers', () => {
    expect(scriptBody).toMatch(/function\s+fetchProspectAndUpdate\s*\(/);
    expect(scriptBody).toMatch(/function\s+fetchBidAndUpdateLatest\s*\(/);
  });
});

// ============================================================================
// §4. prospectsRealtimeScript — 4 event wires
// ============================================================================

describe('H5.4.1 — prospectsRealtimeScript wires 4 event types', () => {
  const scriptBody = getProspectsRealtimeScriptBody();

  it('handles prospect_created', () => {
    expect(scriptBody).toMatch(/ev\.type\s*===\s*['"]prospect_created['"]/);
  });

  it('handles prospect_updated', () => {
    expect(scriptBody).toMatch(/ev\.type\s*===\s*['"]prospect_updated['"]/);
  });

  it('handles bid_created', () => {
    expect(scriptBody).toMatch(/ev\.type\s*===\s*['"]bid_created['"]/);
  });

  it('handles bid_status_changed', () => {
    expect(scriptBody).toMatch(/ev\.type\s*===\s*['"]bid_status_changed['"]/);
  });
});

// ============================================================================
// §5. prospectsRealtimeScript — buildRowHtml mirrors the server-side render
// ============================================================================

describe('H5.4.1 — buildRowHtml mirrors the server-side render', () => {
  const scriptBody = getProspectsRealtimeScriptBody();

  it('the JS buildRowHtml sets the same data-entity-* attributes as the server template', () => {
    // The server template at app-prospects.ts:226-258 sets
    // these attrs: data-entity-card, data-entity-id,
    // data-entity-name, data-entity-contactName,
    // data-entity-contactEmail, data-entity-contactPhone,
    // data-entity-status, data-entity-source,
    // data-entity-notes, data-entity-updated,
    // data-prospect-latest-bid-id,
    // data-prospect-latest-bid-status,
    // data-prospect-latest-bid-amount,
    // data-prospect-latest-bid-updated.
    // The JS buildRowHtml must set ALL of these. This is
    // the "mirroring the server render" mitigation test
    // (the §5.19 spec, under the buildRowHtml comment).
    const attrs = [
      'data-entity-card="prospect"',
      'data-entity-id="',
      'data-entity-name="',
      'data-entity-contactName="',
      'data-entity-contactEmail="',
      'data-entity-contactPhone="',
      'data-entity-status="',
      'data-entity-source="',
      'data-entity-notes="',
      'data-entity-updated="',
      'data-prospect-latest-bid-id="',
      'data-prospect-latest-bid-status="',
      'data-prospect-latest-bid-amount="',
      'data-prospect-latest-bid-updated="',
    ];
    for (const attr of attrs) {
      expect(scriptBody, `buildRowHtml must set ${attr}`).toContain(attr);
    }
  });
});

// ============================================================================
// §6. prospectsRealtimeScript — insertNewRowSorted sort keys
// ============================================================================

describe('H5.4.1 — insertNewRowSorted handles all 4 sort orders', () => {
  const scriptBody = getProspectsRealtimeScriptBody();

  it('handles name-asc + name-desc (case-insensitive string compare)', () => {
    expect(scriptBody).toMatch(
      /sortKey\s*===\s*['"]name-asc['"][\s\S]*?\.toLowerCase\(\)/
    );
    expect(scriptBody).toMatch(
      /sortKey\s*===\s*['"]name-desc['"][\s\S]*?\.toLowerCase\(\)/
    );
  });

  it('handles updated-asc (string compare on the ISO timestamp)', () => {
    expect(scriptBody).toMatch(/sortKey\s*===\s*['"]updated-asc['"]/);
  });

  it('handles status-asc (alphabetic on the status value)', () => {
    expect(scriptBody).toMatch(/sortKey\s*===\s*['"]status-asc['"]/);
  });

  it('uses a stable sort (inserts AFTER the last equal element)', () => {
    // The ties handling: when cmp === 0, the code does NOT
    // break out of the loop (it skips past). This means
    // ties are inserted AFTER the last equal element.
    expect(scriptBody).toMatch(/cmp\s*===\s*0/);
  });
});

// ============================================================================
// §7. prospectsRealtimeScript — updateExistingRow updates all visible attrs
// ============================================================================

describe('H5.4.1 — updateExistingRow updates all visible attrs', () => {
  const scriptBody = getProspectsRealtimeScriptBody();

  it('finds the matching card via [data-entity-card="prospect"][data-entity-id="<prospectId>"]', () => {
    expect(scriptBody).toMatch(
      /data-entity-card="prospect"\]\[data-entity-id="'\s*\+\s*prospectId/
    );
  });

  it('updates the data-entity-* attributes (name, status, contactName, contactEmail, contactPhone, source, notes, updated)', () => {
    const attrs = [
      'data-entity-name',
      'data-entity-status',
      'data-entity-contactName',
      'data-entity-contactEmail',
      'data-entity-contactPhone',
      'data-entity-source',
      'data-entity-notes',
      'data-entity-updated',
    ];
    for (const attr of attrs) {
      expect(scriptBody, `updateExistingRow must update ${attr}`).toContain(attr);
    }
  });

  it('updates the .prospect-name + .prospect-status-pill + .prospect-contact text', () => {
    expect(scriptBody).toContain('querySelector(\'.prospect-name\')');
    expect(scriptBody).toContain('querySelector(\'.prospect-status-pill\')');
    expect(scriptBody).toContain('querySelector(\'.prospect-contact\')');
  });

  it('adds .live-pulse with the reflow trick', () => {
    expect(scriptBody).toContain("classList.remove('live-pulse')");
    expect(scriptBody).toContain('void card.offsetWidth');
    expect(scriptBody).toContain("classList.add('live-pulse')");
  });
});

// ============================================================================
// §8. prospectsRealtimeScript — updateLatestBidForProspect
// ============================================================================

describe('H5.4.1 — updateLatestBidForProspect updates the "Last bid" callout', () => {
  const scriptBody = getProspectsRealtimeScriptBody();

  it('finds the matching card via [data-entity-card="prospect"][data-entity-id="<prospectId>"]', () => {
    // Same pattern as updateExistingRow (the matching is
    // by prospectId, not bidId — the helper updates the
    // PROSPECT card's bid callout attrs).
    expect(scriptBody).toMatch(
      /data-entity-card="prospect"\]\[data-entity-id="'\s*\+\s*prospectId/
    );
  });

  it('updates the data-prospect-latest-bid-* attributes (id, status, amount, updated)', () => {
    const attrs = [
      'data-prospect-latest-bid-id',
      'data-prospect-latest-bid-status',
      'data-prospect-latest-bid-amount',
      'data-prospect-latest-bid-updated',
    ];
    for (const attr of attrs) {
      expect(scriptBody, `updateLatestBidForProspect must update ${attr}`).toContain(attr);
    }
  });

  it('pulses the card so the user sees the "Last bid" callout update', () => {
    expect(scriptBody).toContain("classList.remove('live-pulse')");
    expect(scriptBody).toContain('void card.offsetWidth');
    expect(scriptBody).toContain("classList.add('live-pulse')");
  });
});

// ============================================================================
// §9. prospectsRealtimeScript — fetch wrappers
// ============================================================================

describe('H5.4.1 — fetch wrappers hit the right endpoints', () => {
  const scriptBody = getProspectsRealtimeScriptBody();

  it('fetchProspectAndUpdate fetches GET /api/prospects/:id and calls updateExistingRow', () => {
    expect(scriptBody).toMatch(
      /fetchProspectAndUpdate[\s\S]*?fetch\(\s*['"]\/api\/prospects\/'\s*\+\s*encodeURIComponent\(\s*prospectId\s*\)/
    );
    expect(scriptBody).toMatch(
      /fetchProspectAndUpdate[\s\S]*?updateExistingRow\(\s*prospectId\s*,\s*data\.prospect\s*\)/
    );
  });

  it('fetchProspectAndUpdate is best-effort (logs + no-op on fetch error)', () => {
    // The wrapper logs to console.warn + returns early on
    // !res.ok (the H5.3.1 pattern). The try/catch in the
    // .catch() branch is the H5.2.1 pattern.
    expect(scriptBody).toMatch(
      /fetchProspectAndUpdate[\s\S]*?console\.warn\(\s*['"]\[H5\.4\.1\]\s*GET/
    );
    expect(scriptBody).toMatch(
      /fetchProspectAndUpdate[\s\S]*?\.catch\(/
    );
  });

  it('fetchBidAndUpdateLatest fetches GET /api/bids/:id and calls updateLatestBidForProspect', () => {
    expect(scriptBody).toMatch(
      /fetchBidAndUpdateLatest[\s\S]*?fetch\(\s*['"]\/api\/bids\/'\s*\+\s*encodeURIComponent\(\s*bidId\s*\)/
    );
    expect(scriptBody).toMatch(
      /fetchBidAndUpdateLatest[\s\S]*?updateLatestBidForProspect\(\s*bid\.prospectId\s*,\s*bid\s*\)/
    );
  });
});

// ============================================================================
// §10. prospectsOverviewRealtimeScript — funnel + lists updates
// ============================================================================

describe('H5.4.1 — prospectsOverviewRealtimeScript updates the funnel + lists', () => {
  const scriptBody = getProspectsOverviewRealtimeScriptBody();

  it('opens an EventSource to /api/realtime/stream', () => {
    expect(scriptBody).toMatch(/new\s+EventSource\(\s*['"]\/api\/realtime\/stream['"]\s*\)/);
  });

  it('subscribes to bid_created + bid_status_changed', () => {
    expect(scriptBody).toMatch(/ev\.type\s*===\s*['"]bid_created['"]/);
    expect(scriptBody).toMatch(/ev\.type\s*===\s*['"]bid_status_changed['"]/);
  });

  it('updates the funnel count on bid events (decrement old + increment new)', () => {
    expect(scriptBody).toMatch(/updateFunnelCount/);
    expect(scriptBody).toMatch(/updateFunnelCount\(\s*oldStatus\s*,\s*-1\s*\)/);
    expect(scriptBody).toMatch(/updateFunnelCount\(\s*bid\.status\s*,\s*1\s*\)/);
  });

  it('updates the matching overview row (active-bids or recent-activity) on bid events', () => {
    // The findOverviewRow helper extracts the bid ID from
    // the href query param + compares to bid.id.
    expect(scriptBody).toMatch(/findOverviewRow/);
    expect(scriptBody).toMatch(/updateOverviewRow/);
  });

  it('closes the EventSource on pagehide (bfcache safety)', () => {
    expect(scriptBody).toMatch(/pagehide/);
    expect(scriptBody).toMatch(/es\.close/);
  });
});

// ============================================================================
// §11. Cross-page invariants — no regression on H5.2.1 / H5.3.1 / H5.4 v1
// ============================================================================

describe('H5.4.1 — no regression on the H5.2.1 / H5.3.1 / H5.4 v1 surfaces', () => {
  const scriptBody = getProspectsRealtimeScriptBody();

  it('the v1 tidyToast on prospect_created still fires', () => {
    expect(scriptBody).toMatch(/tidyToast\(['"]New prospect: /);
  });

  it('the v1 tidyToast on prospect_updated still fires', () => {
    expect(scriptBody).toMatch(/tidyToast\(['"]Prospect updated: /);
  });

  it('the .realtime-status pill state update is preserved (no regression on H5.4 v1)', () => {
    expect(scriptBody).toMatch(/realtime-status/);
    expect(scriptBody).toMatch(/setState/);
  });

  it('the EventSource closes on pagehide (no regression on H5.4 v1 bfcache safety)', () => {
    expect(scriptBody).toMatch(/pagehide/);
    expect(scriptBody).toMatch(/es\.close/);
  });
});

// ============================================================================
// §12. GET endpoints — the H5.4.1 fetch targets
// ============================================================================

describe('H5.4.1 — GET endpoints exist for the H5.4.1 fetch targets', () => {
  it('the GET /api/prospects/:id route exists in routes/prospects.ts', () => {
    // The H5.4.1 row insert + row update fetch GET
    // /api/prospects/:id (the §5.19 spec). The route is
    // registered at prospects.ts:185-199.
    expect(PROSPECTS_TS).toMatch(/prospects\.get\(['"]\/:id['"]/);
  });

  it('the GET /api/bids/:id route exists in routes/bids.ts', () => {
    // The H5.4.1 "Last bid" callout update + the overview
    // dashboard update both fetch GET /api/bids/:id. The
    // route is registered at bids.ts:791 (per the H5.3.1
    // spec).
    expect(BIDS_TS).toMatch(/bids\.get\(['"]\/:id['"]/);
  });
});
