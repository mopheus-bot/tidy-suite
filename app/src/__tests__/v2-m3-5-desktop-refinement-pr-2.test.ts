/**
 * v2 M3.5 desktop-refinement, PR-2 (2026-08-21) — per-page
 * horizontal-fit guards at the 769-880px seam.
 *
 * Audit on 2026-08-21 found that most /app/* pages already have a
 * @media (max-width: 920px) or (max-width: 720px) fallback for their
 * 2+-column grids, but 3 grids still don't have a 769-880px
 * fallback and were getting cramped at the narrow-desktop range:
 *
 *   1. .bid-chat-review-row in app-bid-chat.ts
 *      Current: grid-template-columns: 120px 1fr (sidebar 120px +
 *      main area 1fr). At 769-880px the 120px sidebar eats too much
 *      of the available width — the label column gets compressed
 *      and the value column wraps awkwardly. Fix: collapse to 1fr
 *      (stacked) at <=880px.
 *
 *   2. .quick-create-grid in app-bid-chat.ts
 *      Current: grid-template-columns: 1fr 1fr (2 cols of input
 *      pairs). At 769-880px each col is ~360px which is fine for
 *      the inputs, but at 769px the form fields get tight. The
 *      fix collapses to 1fr (single column stacked inputs) at
 *      <=880px so the inputs always have the full width.
 *
 *   3. .import-checklist in app-import.ts
 *      Current: grid-template-columns: 1fr 1fr (2-col checklist).
 *      Same shape as .quick-create-grid — collapse at <=880px.
 *
 * Each fix is locked in by source-read tests below. The behavior is
 * also worth exercising in vitest with a fake DB, but the canonical
 * mechanism on this repo is source-read tests (per the v2-m3-5
 * suite convention).
 */

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const APP_BID_CHAT_TS = readFileSync(
  join(import.meta.dirname, '..', 'routes', 'app-bid-chat.ts'),
  'utf8'
);
const APP_IMPORT_TS = readFileSync(
  join(import.meta.dirname, '..', 'routes', 'app-import.ts'),
  'utf8'
);

// =============================================================================
// §1. .bid-chat-review-row — collapse sidebar at <=880px
// =============================================================================

describe('PR-2 find #1 — .bid-chat-review-row has a 880px fallback', () => {
  it('.bid-chat-review-row declares a grid-template-columns: 120px 1fr layout', () => {
    // The grid is the sidebar + main layout on the bid chat
    // review panel. The 120px sidebar holds the label column
    // (e.g. "Building:", "Customer:", "Bid date:") and the 1fr
    // column holds the value. At wide viewports this is comfortable;
    // at narrow desktop the 120px sidebar eats too much.
    expect(APP_BID_CHAT_TS).toMatch(
      /\.bid-chat-review-row\s*\{[^}]*?grid-template-columns:\s*120px\s+1fr/
    );
  });

  it('.bid-chat-review-row has a @media (max-width: 880px) fallback to 1fr', () => {
    // The fallback collapses the sidebar into the main column at
    // <=880px so the labels stack above the values. The pattern
    // matches app-bid-workspace.ts which already does the same
    // collapse for .bid-workspace-header + .bid-workspace-header-grid.
    expect(APP_BID_CHAT_TS).toMatch(
      /@media\s*\(max-width:\s*880px\)\s*\{[^}]*?\.bid-chat-review-row\s*\{[^}]*?grid-template-columns:\s*1fr\s*;[^}]*?\}/
    );
  });
});

// =============================================================================
// §2. .quick-create-grid — collapse 2-col input pairs at <=880px
// =============================================================================

describe('PR-2 find #2 — .quick-create-grid has a 880px fallback', () => {
  it('.quick-create-grid declares a grid-template-columns: 1fr 1fr layout', () => {
    // The quick-create form has 2 input pairs side-by-side at
    // wide viewports. At <=880px they collapse to single-column
    // stacked inputs.
    expect(APP_BID_CHAT_TS).toMatch(
      /\.quick-create-grid\s*\{[^}]*?grid-template-columns:\s*1fr\s+1fr/
    );
  });

  it('.quick-create-grid has a @media (max-width: 880px) fallback to 1fr', () => {
    expect(APP_BID_CHAT_TS).toMatch(
      /@media\s*\(max-width:\s*880px\)\s*\{[^}]*?\.quick-create-grid\s*\{[^}]*?grid-template-columns:\s*1fr\s*;[^}]*?\}/
    );
  });
});

// =============================================================================
// §3. .import-checklist — collapse 2-col checklist at <=880px
// =============================================================================

describe('PR-2 find #3 — .import-checklist has a 880px fallback', () => {
  it('.import-checklist declares a grid-template-columns: 1fr 1fr layout', () => {
    // The import checklist is a 2-col grid of "yes/no" steps.
    // At <=880px the columns collapse to single-column stacked
    // list (each row spans the full width).
    expect(APP_IMPORT_TS).toMatch(
      /\.import-checklist\s*\{[^}]*?grid-template-columns:\s*1fr\s+1fr/
    );
  });

  it('.import-checklist has a @media (max-width: 880px) fallback to 1fr', () => {
    expect(APP_IMPORT_TS).toMatch(
      /@media\s*\(max-width:\s*880px\)\s*\{[^}]*?\.import-checklist\s*\{[^}]*?grid-template-columns:\s*1fr\s*;[^}]*?\}/
    );
  });
});

// =============================================================================
// §4. Regression guards — the existing per-page fallbacks stay
// =============================================================================
//
// PR-2 ONLY adds the 3 new fallbacks above. Every existing
// @media (max-width: ...) rule stays untouched. The 6 regression
// tests below pin the canonical fallbacks that are already in place.

describe('PR-2 — existing per-page fallbacks are preserved (regression guards)', () => {
  it('.detail-grid in page.ts still has @media (max-width: 920px) → 1fr', () => {
    const PAGE_TS = readFileSync(
      join(import.meta.dirname, '..', 'lib', 'page.ts'),
      'utf8'
    );
    expect(PAGE_TS).toMatch(
      /@media\s*\(max-width:\s*920px\)\s*\{\s*\.detail-grid\s*\{\s*grid-template-columns:\s*1fr\s*;/
    );
  });

  it('.bid-builder in page.ts still has @media (max-width: 920px) → 1fr', () => {
    const PAGE_TS = readFileSync(
      join(import.meta.dirname, '..', 'lib', 'page.ts'),
      'utf8'
    );
    expect(PAGE_TS).toMatch(
      /\.bid-builder\s*\{[^}]*?grid-template-columns:\s*1\.1fr\s+0\.9fr/
    );
    expect(PAGE_TS).toMatch(
      /@media\s*\(max-width:\s*920px\)\s*\{[^}]*?\.bid-builder\s*\{[^}]*?grid-template-columns:\s*1fr/
    );
  });

  it('.aging-buckets in page.ts still has @media (max-width: 700px) → 1fr', () => {
    const PAGE_TS = readFileSync(
      join(import.meta.dirname, '..', 'lib', 'page.ts'),
      'utf8'
    );
    expect(PAGE_TS).toMatch(
      /\.aging-buckets\s*\{[^}]*?grid-template-columns:\s*repeat\(3,\s*1fr\)/
    );
    expect(PAGE_TS).toMatch(
      /@media\s*\(max-width:\s*700px\)\s*\{[^}]*?\.aging-buckets\s*\{[^}]*?grid-template-columns:\s*1fr/
    );
  });

  it('.inline-edit in page.ts still has @media (max-width: 720px) → 1fr', () => {
    const PAGE_TS = readFileSync(
      join(import.meta.dirname, '..', 'lib', 'page.ts'),
      'utf8'
    );
    expect(PAGE_TS).toMatch(
      /\.inline-edit\s*\{[^}]*?grid-template-columns:\s*2fr\s+1fr/
    );
    expect(PAGE_TS).toMatch(
      /@media\s*\(max-width:\s*720px\)\s*\{[^}]*?\.inline-edit\s*\{[^}]*?grid-template-columns:\s*1fr/
    );
  });

  it('.sp-detail-grid in page.ts still has @media (max-width: 720px) → 1fr', () => {
    const PAGE_TS = readFileSync(
      join(import.meta.dirname, '..', 'lib', 'page.ts'),
      'utf8'
    );
    expect(PAGE_TS).toMatch(
      /\.sp-detail-grid\s*\{[^}]*?grid-template-columns:\s*1fr\s+1fr/
    );
    expect(PAGE_TS).toMatch(
      /@media\s*\(max-width:\s*720px\)\s*\{[^}]*?\.sp-detail-grid\s*\{[^}]*?grid-template-columns:\s*1fr/
    );
  });

  it('app-bid-workspace.ts still has the 2 existing @media (max-width: 880px) fallbacks (the canonical pattern)', () => {
    const APP_BID_WORKSPACE_TS = readFileSync(
      join(import.meta.dirname, '..', 'routes', 'app-bid-workspace.ts'),
      'utf8'
    );
    // Both .bid-workspace-header + .bid-workspace-header-grid
    // already collapse at 880px. This is the pattern PR-2 extends
    // to the 3 missing grids.
    const headerMatch = APP_BID_WORKSPACE_TS.match(
      /\.bid-workspace-header\s*\{[^}]*?grid-template-columns:\s*minmax\(0,\s*1\.1fr\)\s+minmax\(0,\s*1fr\)\s+minmax\(0,\s*1\.4fr\)/
    );
    expect(headerMatch).not.toBeNull();
    expect(APP_BID_WORKSPACE_TS).toMatch(
      /@media\s*\(max-width:\s*880px\)\s*\{[^}]*?\.bid-workspace-header\s*\{\s*grid-template-columns:\s*1fr\s*;[^}]*?\}/
    );
    expect(APP_BID_WORKSPACE_TS).toMatch(
      /@media\s*\(max-width:\s*880px\)\s*\{[^}]*?\.bid-workspace-header-grid\s*\{\s*grid-template-columns:\s*1fr\s*;[^}]*?\}/
    );
  });
});
