/**
 * v2 M2+ H5.7.1 (2026-08-17) — Topbar pill toast fan-out tests.
 *
 * Per DB-HARDEN.md §5.24 (H5.7.1 spec — topbar pill toast
 * fan-out): the topbar "Live" pill subscribes to the SSE stream
 * and shows a brief `tidyToast` for every event the DO
 * broadcasts. The fan-out fires on EVERY signed-in /app/* page,
 * including pages without a per-page realtime subscription
 * (the vast majority of /app/* — profile, org-settings,
 * billing, customers-overview, prospects-overview, etc.). On
 * the 5 H5.2-H5.6 pages that have their own per-page handler,
 * the per-page handler sets `window.__realtimePageHandled =
 * true` after init; the topbar toast fan-out checks this flag
 * and SKIPS the event on those pages to avoid duplicate toasts.
 *
 * The fan-out covers all 10 event types in the
 * `RealtimeEventType` union (4 from H5.2-H5.5 + 2 from H5.6
 * + 4 additional types from the H5 series). Unknown event
 * types are silently skipped (forward compat).
 *
 * Test categories:
 *   1. renderShell inline <script> — the H5.7 IIFE has a
 *      'message' event listener that calls a fanoutToast
 *      helper.
 *   2. fanoutToast — checks window.__realtimePageHandled
 *      and skips events on pages that handle them.
 *   3. fanoutToast — shows toasts for all 10 event types.
 *   4. fanoutToast — uses window.tidyToast (the standard
 *      toast helper); silent no-op if not defined.
 *   5. fanoutToast — silently skips unknown event types
 *      (forward compat).
 *   6. H5.2-H5.6 page-level handlers — each IIFE sets
 *      window.__realtimePageHandled = true at the top.
 *
 * Per the §5.24 spec, this file has ~10 source-read tests.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const APP_DIR = join(import.meta.dirname, '..', '..');

const PAGE_TS = readFileSync(join(APP_DIR, 'src/lib/page.ts'), 'utf-8');
const REALTIME_CLIENT_TS = readFileSync(
  join(APP_DIR, 'src/lib/realtime-client.ts'),
  'utf-8'
);

// ============================================================================
// Helpers
// ============================================================================

// v2 M2+ H5.7.3 (2026-08-17) — the topbar pill IIFE was
// extracted to `topbarPillScript()` in lib/realtime-client.ts.
// The H5.7.1 tests now read the function body from
// realtime-client.ts (where the IIFE is the single source
// of truth for the office + SP + customer portal topbar
// pills). The renderShell call site is `${topbarPillScript()}`
// (asserted in a separate test in the H5.7 test file).
function getTopbarPillScriptBody(): string {
  const fnIdx = REALTIME_CLIENT_TS.indexOf('export function topbarPillScript(): string {');
  if (fnIdx < 0) throw new Error('topbarPillScript function not found');
  const backtickStart = REALTIME_CLIENT_TS.indexOf('`', fnIdx);
  if (backtickStart < 0) throw new Error('template literal start not found');
  const closeIdx = REALTIME_CLIENT_TS.indexOf('`', backtickStart + 1);
  if (closeIdx < 0) throw new Error('template literal end not found');
  return REALTIME_CLIENT_TS.substring(backtickStart + 1, closeIdx);
}

const scriptBody = getTopbarPillScriptBody();

// ============================================================================
// §1. renderShell inline <script> — H5.7 IIFE has a 'message' listener
// ============================================================================

describe('H5.7.1 — Topbar pill IIFE listens to SSE messages for the toast fan-out', () => {
  it('the IIFE adds a "message" event listener to the EventSource', () => {
    expect(scriptBody).toMatch(
      /addEventListener\(\s*['"]message['"]/
    );
  });

  it('the message handler parses the JSON payload (e.data) before dispatching', () => {
    expect(scriptBody).toMatch(
      /addEventListener\(\s*['"]message['"][\s\S]{0,1000}?JSON\.parse\(\s*data\s*\)/
    );
  });

  it('the message handler calls a fanoutToast helper with the parsed event', () => {
    expect(scriptBody).toMatch(
      /addEventListener\(\s*['"]message['"][\s\S]{0,1200}?fanoutToast\(\s*ev\s*\)/
    );
  });
});

// ============================================================================
// §2. fanoutToast — checks window.__realtimePageHandled
// ============================================================================

describe('H5.7.1 — fanoutToast checks window.__realtimePageHandled to skip duplicate toasts', () => {
  it('the fanoutToast function is defined inside the H5.7 IIFE', () => {
    expect(scriptBody).toMatch(/function\s+fanoutToast\s*\(\s*ev\s*\)/);
  });

  it('fanoutToast returns early if window.__realtimePageHandled === true', () => {
    // The H5.7.1 spec: on the 5 H5.2-H5.6 pages, the per-page
    // handler sets the flag, and the topbar toast fan-out
    // skips the event. This avoids duplicate toasts on the
    // realtime-enabled pages.
    expect(scriptBody).toMatch(
      /function\s+fanoutToast[\s\S]{0,400}?window\.__realtimePageHandled\s*===\s*true/
    );
  });
});

// ============================================================================
// §3. fanoutToast — shows toasts for all 10 event types
// ============================================================================

describe('H5.7.1 — fanoutToast shows a toast for every recognized event type', () => {
  const eventTypes = [
    'crew_clock_in',
    'crew_clock_out',
    'bid_created',
    'bid_status_changed',
    'prospect_created',
    'prospect_updated',
    'contract_created',
    'contract_renewed',
    'crew_member_added',
    'crew_member_removed',
  ];
  for (const t of eventTypes) {
    it(`fanoutToast handles "${t}"`, () => {
      // Each event type is a case in a switch statement inside
      // fanoutToast. The case sets a `msg` variable (and
      // optionally a `kind`); the toast is fired after the
      // switch.
      expect(scriptBody).toMatch(new RegExp(`case\\s+['"]${t}['"]`));
    });
  }
});

// ============================================================================
// §4. fanoutToast — uses window.tidyToast
// ============================================================================

describe('H5.7.1 — fanoutToast uses window.tidyToast (the standard toast helper)', () => {
  it('fanoutToast checks for window.tidyToast and no-ops if it is not a function', () => {
    expect(scriptBody).toMatch(
      /function\s+fanoutToast[\s\S]{0,800}?window\.tidyToast\s*!==\s*['"]function['"]/
    );
  });

  it('fanoutToast calls window.tidyToast(msg, kind) for each recognized event', () => {
    expect(scriptBody).toMatch(/window\.tidyToast\(\s*msg\s*,\s*kind\s*\)/);
  });
});

// ============================================================================
// §5. fanoutToast — silently skips unknown event types
// ============================================================================

describe('H5.7.1 — fanoutToast is forward-compatible (unknown event types are silently skipped)', () => {
  it('fanoutToast has a default case in the switch that returns early', () => {
    // v2 M2+ H5.7.3 (2026-08-17) — the IIFE is now in
    // topbarPillScript() in lib/realtime-client.ts. The
    // default case comment is slightly different in the
    // extracted version (no comment, just `default: return;`).
    expect(scriptBody).toMatch(/default:\s*return\s*;/);
  });
});

// ============================================================================
// §6. H5.2-H5.6 page-level handlers — set window.__realtimePageHandled = true
// ============================================================================

describe('H5.7.1 — H5.2-H5.6 page-level handlers set window.__realtimePageHandled = true', () => {
  // Each IIFE lives inside its `export function XxxRealtimeScript(): string`
  // body. The flag is set as the first line of the IIFE (right
  // after the function comment). We anchor on the function
  // definition + look for the flag within ~1500 chars (the
  // H5.7.1 comment block + the H5.X.1 comment block can add
  // up to 1000+ chars before the flag).
  function iifeBody(name: string, sliceLen = 1500): string {
    const fnIdx = REALTIME_CLIENT_TS.indexOf(`export function ${name}(): string {`);
    expect(fnIdx, `function ${name} not found`).toBeGreaterThan(0);
    return REALTIME_CLIENT_TS.substring(fnIdx, fnIdx + sliceLen);
  }

  it('the dispatchRealtimeScript IIFE (H5.2) sets the flag', () => {
    const body = iifeBody('dispatchRealtimeScript');
    expect(body).toMatch(/window\.__realtimePageHandled\s*=\s*true/);
  });

  it('the bidsRealtimeScript IIFE (H5.3) sets the flag', () => {
    const body = iifeBody('bidsRealtimeScript');
    expect(body).toMatch(/window\.__realtimePageHandled\s*=\s*true/);
  });

  it('the prospectsRealtimeScript IIFE (H5.4) sets the flag', () => {
    const body = iifeBody('prospectsRealtimeScript');
    expect(body).toMatch(/window\.__realtimePageHandled\s*=\s*true/);
  });

  it('the customersRealtimeScript IIFE (H5.5) sets the flag', () => {
    const body = iifeBody('customersRealtimeScript');
    expect(body).toMatch(/window\.__realtimePageHandled\s*=\s*true/);
  });

  it('the crewsRealtimeScript IIFE (H5.6) sets the flag', () => {
    const body = iifeBody('crewsRealtimeScript');
    expect(body).toMatch(/window\.__realtimePageHandled\s*=\s*true/);
  });
});
