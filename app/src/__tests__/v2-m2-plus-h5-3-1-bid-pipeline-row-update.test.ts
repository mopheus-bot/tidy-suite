/**
 * v2 M2+ H5.3.1 (2026-08-17) — H5.3.1 bid pipeline row update tests.
 *
 * Per DB-HARDEN.md §5.18 (H5.3.1 spec — Bid pipeline live
 * row insert + cross-column move): source-read tests for
 *   1. The window.__pipelineUpdate global in
 *      routes/app-bids-pipeline.ts (exposes the popup IIFE's
 *      moveCardToColumn + buildCardHtml + insertNewCard +
 *      column-bookkeeping helpers to the cross-IIFE SSE wire).
 *   2. The bidsRealtimeScript in lib/realtime-client.ts that
 *      calls the global helpers on bid_status_changed +
 *      bid_created events.
 *
 * Test categories:
 *   §1. Popup IIFE exposes window.__pipelineUpdate (3 tests)
 *   §2. bidsRealtimeScript calls moveCardToColumn on
 *       bid_status_changed (4 tests)
 *   §3. bidsRealtimeScript fetches + insertNewCard on
 *       bid_created (3 tests)
 *   §4. Cross-page invariants (3 tests)
 *
 * Per the §5.18 spec, this file has ~13 tests. Running
 * total: 1976 → 1989 (+13).
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const APP_DIR = join(import.meta.dirname, '..', '..');

const APP_BIDS_PIPELINE_TS = readFileSync(
  join(APP_DIR, 'src/routes/app-bids-pipeline.ts'),
  'utf-8'
);
const REALTIME_CLIENT_TS = readFileSync(
  join(APP_DIR, 'src/lib/realtime-client.ts'),
  'utf-8'
);
const BIDS_TS = readFileSync(join(APP_DIR, 'src/routes/bids.ts'), 'utf-8');

// ============================================================================
// §1. Popup IIFE exposes window.__pipelineUpdate
// ============================================================================

describe('H5.3.1 — popup IIFE exposes window.__pipelineUpdate', () => {
  it('declares window.__pipelineUpdate in the popup IIFE', () => {
    // The global is declared with placeholder functions at the
    // top of the IIFE (so the SSE script can call them even if
    // it runs before the popup IIFE finishes — unlikely, but
    // the guard is cheap), then replaced with the real
    // functions at the end of the IIFE.
    expect(APP_BIDS_PIPELINE_TS).toMatch(
      /window\.__pipelineUpdate\s*=\s*\{/
    );
  });

  it('the placeholders include moveCardToColumn, buildCardHtml, insertNewCard', () => {
    // The placeholder block has all 6 functions. The real
    // functions are wired at the end of the IIFE (the
    // "wire the IIFE-scoped helpers to the window global"
    // block). The placeholder body contains nested braces
    // (e.g. `function () { return ''; }`), so we use a
    // brace-matching scanner to extract the full block.
    const startIdx = APP_BIDS_PIPELINE_TS.indexOf('window.__pipelineUpdate = {');
    if (startIdx < 0) throw new Error('placeholder block not found');
    let depth = 0;
    let endIdx = startIdx;
    for (let i = startIdx; i < APP_BIDS_PIPELINE_TS.length; i++) {
      if (APP_BIDS_PIPELINE_TS[i] === '{') depth++;
      else if (APP_BIDS_PIPELINE_TS[i] === '}') {
        depth--;
        if (depth === 0) { endIdx = i; break; }
      }
    }
    const placeholder = APP_BIDS_PIPELINE_TS.substring(startIdx, endIdx + 1);
    expect(placeholder).toMatch(/moveCardToColumn/);
    expect(placeholder).toMatch(/buildCardHtml/);
    expect(placeholder).toMatch(/insertNewCard/);
  });

  it('wires the real functions to the global at the end of the IIFE', () => {
    // After all the helper functions are defined, the IIFE
    // re-assigns window.__pipelineUpdate.moveCardToColumn =
    // moveCardToColumn (etc.) so the global points to the
    // real implementations, not the placeholders.
    expect(APP_BIDS_PIPELINE_TS).toMatch(
      /window\.__pipelineUpdate\.moveCardToColumn\s*=\s*moveCardToColumn/
    );
    expect(APP_BIDS_PIPELINE_TS).toMatch(
      /window\.__pipelineUpdate\.buildCardHtml\s*=\s*buildCardHtml/
    );
    expect(APP_BIDS_PIPELINE_TS).toMatch(
      /window\.__pipelineUpdate\.insertNewCard\s*=\s*insertNewCard/
    );
  });
});

// ============================================================================
// §2. bidsRealtimeScript calls moveCardToColumn on bid_status_changed
// ============================================================================

describe('H5.3.1 — bidsRealtimeScript moves the card on bid_status_changed', () => {
  // Extract the bidsRealtimeScript body (the inline JS between
  // the <script> and </script> tags in the bidsRealtimeScript
  // function). Same pattern as the H5.2.1 / H5.7 source-read
  // tests.
  function getBidsRealtimeScriptBody(): string {
    const bidsToken = 'function bidsRealtimeScript';
    const bidsIdx = REALTIME_CLIENT_TS.indexOf(bidsToken);
    const beforeScript = REALTIME_CLIENT_TS.indexOf('<script>', bidsIdx);
    const afterClose = REALTIME_CLIENT_TS.indexOf('</script>', bidsIdx);
    if (beforeScript < 0 || afterClose < 0) {
      throw new Error('bidsRealtimeScript tags not found');
    }
    return REALTIME_CLIENT_TS.substring(beforeScript + '<script>'.length, afterClose);
  }

  const scriptBody = getBidsRealtimeScriptBody();

  it('on bid_status_changed, calls window.__pipelineUpdate.moveCardToColumn(card, newStatus)', () => {
    // The move happens AFTER the v1 toast + .live-pulse. The
    // card is found via [data-entity-card="bid"][data-entity-id="<bidId>"].
    // The move call is wrapped in a try/catch (the H5.2.1
    // pattern) so a buggy move function doesn't break the SSE
    // wire.
    expect(scriptBody).toMatch(
      /bid_status_changed[\s\S]*?window\.__pipelineUpdate\.moveCardToColumn\([\s\S]*?,\s*ev\.payload\.newStatus/
    );
  });

  it('the move call is guarded by a card + window.__pipelineUpdate null check', () => {
    // If the card isn't in the DOM (e.g. the user is on a
    // different week or filtered the bid out), the move is a
    // no-op. If window.__pipelineUpdate is not present (e.g.
    // a race condition where the SSE script runs before the
    // popup IIFE finishes), the move is also a no-op.
    expect(scriptBody).toMatch(
      /if\s*\(\s*card\s*&&\s*window\.__pipelineUpdate\s*&&\s*window\.__pipelineUpdate\.moveCardToColumn\s*\)/
    );
  });

  it('the move call is wrapped in a try/catch to prevent breaking the SSE wire', () => {
    // A buggy moveCardToColumn (e.g. DOM throws) should not
    // break the EventSource listener. The H5.2.1 pattern.
    expect(scriptBody).toMatch(
      /try\s*\{\s*window\.__pipelineUpdate\.moveCardToColumn\([\s\S]*?\)\s*;?\s*\}\s*catch\s*\(_\)/
    );
  });

  it('the v1 pulse (.live-pulse class with reflow trick) still fires on bid_status_changed', () => {
    // The H5.3 v1 affordance (pulse) is preserved alongside
    // the H5.3.1 move. No regression.
    expect(scriptBody).toMatch(
      /bid_status_changed[\s\S]*?card\.classList\.remove\(\s*['"]live-pulse['"]\s*\)/
    );
    expect(scriptBody).toMatch(
      /bid_status_changed[\s\S]*?void\s+card\.offsetWidth/
    );
    expect(scriptBody).toMatch(
      /bid_status_changed[\s\S]*?card\.classList\.add\(\s*['"]live-pulse['"]\s*\)/
    );
  });
});

// ============================================================================
// §3. bidsRealtimeScript fetches + insertNewCard on bid_created
// ============================================================================

describe('H5.3.1 — bidsRealtimeScript fetches + inserts a new card on bid_created', () => {
  function getBidsRealtimeScriptBody(): string {
    const bidsToken = 'function bidsRealtimeScript';
    const bidsIdx = REALTIME_CLIENT_TS.indexOf(bidsToken);
    const beforeScript = REALTIME_CLIENT_TS.indexOf('<script>', bidsIdx);
    const afterClose = REALTIME_CLIENT_TS.indexOf('</script>', bidsIdx);
    return REALTIME_CLIENT_TS.substring(beforeScript + '<script>'.length, afterClose);
  }

  const scriptBody = getBidsRealtimeScriptBody();

  it('on bid_created, de-dupe checks that no card with the same bidId is already in the DOM', () => {
    // The de-dupe check prevents the same card from appearing
    // twice (e.g. if the user just refreshed, or the SSE
    // delivered a stale event). The check is a NOT
    // document.querySelector — if no card matches, insert.
    expect(scriptBody).toMatch(
      /bid_created[\s\S]*?!document\.querySelector\(\s*['"]\[data-entity-card="bid"\]\[data-entity-id="'/
    );
  });

  it('the de-dupe check is wrapped in an if-block that calls fetchBidAndInsert(bidId)', () => {
    expect(scriptBody).toMatch(
      /if\s*\(\s*ev\.payload\.bidId\s*&&\s*!document\.querySelector\([\s\S]*?fetchBidAndInsert\(\s*ev\.payload\.bidId\s*\)/
    );
  });

  it('fetchBidAndInsert helper exists, fetches GET /api/bids/<bidId>, and calls insertNewCard(bid)', () => {
    // The helper is a fetch + then chain. The fetch URL
    // includes encodeURIComponent for the bidId. The response
    // is parsed as JSON, the bid is passed to
    // window.__pipelineUpdate.insertNewCard.
    expect(scriptBody).toMatch(
      /function\s+fetchBidAndInsert\s*\(\s*bidId\s*\)/
    );
    expect(scriptBody).toMatch(
      /fetchBidAndInsert[\s\S]*?fetch\(\s*['"]\/api\/bids\/'\s*\+\s*encodeURIComponent\(\s*bidId\s*\)/
    );
    expect(scriptBody).toMatch(
      /fetchBidAndInsert[\s\S]*?window\.__pipelineUpdate\.insertNewCard\(\s*data\.bid\s*\)/
    );
  });

  it('the GET /api/bids/:id route exists in routes/bids.ts (the H5.3.1 fetch target)', () => {
    // The H5.3.1 insert requires the GET endpoint to exist
    // + return the full bid. The route is registered at
    // bids.ts:791 (per the §5.18 spec).
    expect(BIDS_TS).toMatch(/bids\.get\(['"]\/:id['"]/);
  });
});

// ============================================================================
// §4. Cross-page invariants — no regression on H5.2.1 / H5.3 v1 / H5.7
// ============================================================================

describe('H5.3.1 — no regression on the H5.2.1 / H5.3 v1 / H5.7 surfaces', () => {
  function getBidsRealtimeScriptBody(): string {
    const bidsToken = 'function bidsRealtimeScript';
    const bidsIdx = REALTIME_CLIENT_TS.indexOf(bidsToken);
    const beforeScript = REALTIME_CLIENT_TS.indexOf('<script>', bidsIdx);
    const afterClose = REALTIME_CLIENT_TS.indexOf('</script>', bidsIdx);
    return REALTIME_CLIENT_TS.substring(beforeScript + '<script>'.length, afterClose);
  }

  function getDispatchRealtimeScriptBody(): string {
    const dispatchToken = 'function dispatchRealtimeScript';
    const dispatchIdx = REALTIME_CLIENT_TS.indexOf(dispatchToken);
    const beforeScript = REALTIME_CLIENT_TS.indexOf('<script>', dispatchIdx);
    const afterClose = REALTIME_CLIENT_TS.indexOf('</script>', dispatchIdx);
    return REALTIME_CLIENT_TS.substring(beforeScript + '<script>'.length, afterClose);
  }

  it('the v1 tidyToast on bid_created still fires (no regression on the H5.3 v1 affordance)', () => {
    const scriptBody = getBidsRealtimeScriptBody();
    expect(scriptBody).toMatch(/tidyToast\([^)]*'New bid: '/);
  });

  it('the v1 tidyToast on bid_status_changed still fires (no regression)', () => {
    const scriptBody = getBidsRealtimeScriptBody();
    // The toast concatenates bidName + oldStatus + '\\u2192'
    // (the right-arrow escape) + newStatus. The v1 affordance
    // is preserved alongside the H5.3.1 move.
    expect(scriptBody).toMatch(/tidyToast/);
    expect(scriptBody).toMatch(/oldStatus/);
    expect(scriptBody).toMatch(/' \\\\u2192 '/);
    // Confirm the 3 references are in the same function block
    // (the bid_status_changed event handler). The simplest
    // check: all 3 must appear after the bid_status_changed
    // event-type check. Use a double-escape for the unicode
    // escape sequence (the body has the LITERAL string
    // "\\u2192", not the unicode character — the script
    // is a template literal that JS evaluates to the
    // right-arrow at runtime).
    const handlerStart = scriptBody.indexOf("ev.type === 'bid_status_changed'");
    const handler = scriptBody.substring(handlerStart, handlerStart + 1000);
    expect(handler).toMatch(/tidyToast/);
    expect(handler).toMatch(/oldStatus/);
    expect(handler).toMatch(/' \\\\u2192 '/);
  });

  it('the H5.2.1 dispatch board row update is preserved (no regression)', () => {
    // The H5.2.1 flipEntryCardStatus helper + the
    // realtime-status pill state update + the bfcache
    // pagehide close — all preserved.
    const dispatchBody = getDispatchRealtimeScriptBody();
    expect(dispatchBody).toMatch(/function\s+flipEntryCardStatus/);
    expect(dispatchBody).toMatch(/window\.__scheduleStatusPill/);
    expect(dispatchBody).toMatch(/addEventListener\(\s*['"]pagehide['"]/);
  });
});
