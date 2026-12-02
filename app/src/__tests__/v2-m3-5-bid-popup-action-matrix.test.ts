/**
 * v2 M3.5 PR 1 (2026-08-19) — bid-state-aware popup action matrix.
 *
 * Per docs/M3.5-FIELD-OPS.md §6 (PR 1) + the 2026-08-19 author direction:
 *   - draft  → Send to customer (the H8.3 compose path → 303 to
 *             /app/outbound/confirm/:id or /preview/:id)
 *   - sent   → Resend (same H8.3 path, no status flip)
 *   - viewed → Resend (same)
 *   - won    → Move to schedule (PR 2 — placeholder for now)
 *   - lost   → no send (reopen as draft first)
 *   Duplicate removed (no operator need).
 *   Send for signature removed (bids are bait; signatures belong on
 *   contracts/invoices; the /api/bids/:id/send-for-signature route
 *   is gone).
 *
 * This test verifies the SHARED popup body
 * (`app/src/lib/bid-popup.ts`) + the bid-state visibility matrix in
 * each of the 3 popup-using pages
 * (`app-bids-pipeline.ts`, `app-bids.ts`).
 *
 * The bid detail page (`app-bid-detail.ts`) is a separate surface
 * — its own source-read test (`v2-m3-5-bid-detail-action-matrix.test.ts`)
 * checks its matrix.
 *
 * Pattern: source-read (grep the source files for the per-status
 * `setActionHidden` / `if (status === ...)` blocks). Runtime
 * behavior is exercised by the migration smoke test + the
 * `verify-h7c-full.cjs` live-verify (the popup selectors).
 *
 * Lock-in: a future refactor that drops the new buttons or
 * re-adds the Send for signature / Duplicate buttons will fail
 * this test.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';

// __dirname is app/src/__tests__, so `../` is app/src/. The lib + routes
// subdirs are inside app/src/.
const BID_POPUP_BODY_PATH = resolve(__dirname, '../lib/bid-popup.ts');
const APP_BIDS_PIPELINE_PATH = resolve(__dirname, '../routes/app-bids-pipeline.ts');
const APP_BIDS_PATH = resolve(__dirname, '../routes/app-bids.ts');

describe('M3.5 PR 1 — bid popup body has the new buttons (source-read)', () => {
  const body = readFileSync(BID_POPUP_BODY_PATH, 'utf-8');

  it('renders the Send to customer button (drafts only)', () => {
    // The button is hidden by default; the visibility matrix in the
    // open-hydration handler reveals it on draft.
    expect(body).toMatch(/data-action="popup-send-to-customer" hidden>Send to customer/);
  });

  it('renders the Resend button (sent + viewed)', () => {
    expect(body).toMatch(/data-action="popup-resend" hidden>Resend/);
  });

  it('does NOT render the Send for signature button (DocuSeal removed)', () => {
    // The bid-signature route is gone (separate test asserts the
    // file is gone). The popup body must not have the button.
    expect(body).not.toMatch(/popup-send-for-signature/);
  });

  it('does NOT render the Duplicate button (no operator need)', () => {
    expect(body).not.toMatch(/popup-duplicate/);
  });
});

describe('M3.5 PR 1 — bid popup visibility matrix in app-bids-pipeline.ts (source-read)', () => {
  const src = readFileSync(APP_BIDS_PIPELINE_PATH, 'utf-8');

  it('shows Send to customer on drafts', () => {
    // The PR 1 visibility matrix: drafts → popup-send-to-customer
    // We grep for the if/else block in the open-hydration handler.
    const block = src.match(/if \(status === 'draft'\) \{[\s\S]*?popup-send-to-customer[\s\S]*?\}/);
    expect(block, 'drafts → Send to customer block not found').not.toBeNull();
  });

  it('shows Resend on sent + viewed', () => {
    const block = src.match(/else if \(status === 'sent' \|\| status === 'viewed'\) \{[\s\S]*?popup-resend[\s\S]*?\}/);
    expect(block, 'sent/viewed → Resend block not found').not.toBeNull();
  });

  it('does NOT show Send for signature (DocuSeal removed)', () => {
    expect(src).not.toMatch(/popup-send-for-signature/);
  });

  it('does NOT show Duplicate', () => {
    // The Duplicate handler is removed; the visibility call is also gone.
    expect(src).not.toMatch(/popup-duplicate/);
  });

  it('wires the popup-send-to-customer / popup-resend actions to /api/bids/:id/send', () => {
    // The handler follows the H8.3 303 redirect to the confirm/preview page.
    // The popup follows the 303 transparently via fetch's redirect: 'follow'.
    const block = src.match(/popup-send-to-customer' \|\| action === 'popup-resend'\) \{[\s\S]*?\}\s*else if/);
    expect(block, 'send-to-customer / resend handler not found').not.toBeNull();
    expect(block![0]).toMatch(/fetch\('\/api\/bids\/' \+ encodeURIComponent\(bidId\) \+ '\/send'/);
    expect(block![0]).toMatch(/redirect: 'follow'/);
  });
});

describe('M3.5 PR 1 — bid popup visibility matrix in app-bids.ts (source-read)', () => {
  const src = readFileSync(APP_BIDS_PATH, 'utf-8');

  it('shows Send to customer on drafts', () => {
    // The list view's visibility uses setActionHidden(pattern).
    expect(src).toMatch(/setActionHidden\('popup-send-to-customer', status !== 'draft'\)/);
  });

  it('shows Resend on sent + viewed', () => {
    expect(src).toMatch(/setActionHidden\('popup-resend', status !== 'sent' && status !== 'viewed'\)/);
  });

  it('does NOT show Send for signature', () => {
    expect(src).not.toMatch(/popup-send-for-signature/);
  });

  it('does NOT show Duplicate', () => {
    expect(src).not.toMatch(/popup-duplicate/);
  });

  it('has the handleSendToCustomer handler', () => {
    // The handler is called by both popup-send-to-customer and
    // popup-resend. It POSTs /api/bids/:id/send with redirect: 'follow'.
    expect(src).toMatch(/function handleSendToCustomer\(bidId, action\)/);
    const block = src.match(/function handleSendToCustomer\(bidId, action\) \{[\s\S]*?\}\s*\n\s*function/);
    expect(block, 'handleSendToCustomer body not found').not.toBeNull();
    expect(block![0]).toMatch(/fetch\('\/api\/bids\/' \+ encodeURIComponent\(bidId\) \+ '\/send'/);
    expect(block![0]).toMatch(/redirect: 'follow'/);
  });
});

describe('M3.5 PR 1 — bid-signature route + test are gone (regression guard)', () => {
  const ROUTE_PATH = resolve(__dirname, '../routes/bid-signature.ts');
  const TEST_PATH = resolve(__dirname, 'v2-m2-plus-h6-4-bid-signature-orgid.test.ts');

  it('routes/bid-signature.ts is gone (DocuSeal removed from bids)', () => {
    expect(
      existsSync(ROUTE_PATH),
      'routes/bid-signature.ts must NOT exist — DocuSeal on bids is wrong (bids are bait, signatures belong on contracts/invoices). To re-add DocuSeal to bids, write a new spec doc and get user sign-off.',
    ).toBe(false);
  });

  it('the H6.4 source-read test is gone (the route it tested is gone)', () => {
    expect(
      existsSync(TEST_PATH),
      'v2-m2-plus-h6-4-bid-signature-orgid.test.ts must NOT exist — the route it tested is gone.',
    ).toBe(false);
  });

  it('app/src/index.ts does NOT import or mount bid-signature', () => {
    const indexSrc = readFileSync(resolve(__dirname, '../index.ts'), 'utf-8');
    expect(indexSrc).not.toMatch(/from ['"]\.\/routes\/bid-signature['"]/);
    expect(indexSrc).not.toMatch(/app\.route\('\/api\/bids', bidSignature\)/);
  });
});

describe('M3.5 PR 1 — bids.ts:send route guards sent/viewed for resend', () => {
  const BIDS_PATH = resolve(__dirname, '../routes/bids.ts');
  const src = readFileSync(BIDS_PATH, 'utf-8');

  it('the status guard allows draft, sent, viewed, lost (rejecting won)', () => {
    // The post-send hook flips draft → sent. sent + viewed + lost
    // resend without a status flip. won is the only status that
    // returns 409 not_sendable (the bid is already accepted; the
    // popup's "won" actions are different — Move to schedule, etc.).
    const block = src.match(/if \(bid\.status !== 'draft' && bid\.status !== 'sent' && bid\.status !== 'viewed' && bid\.status !== 'lost'\) \{[\s\S]*?not_sendable[\s\S]*?\}/);
    expect(block, 'status guard not found in bids.ts:send').not.toBeNull();
  });
});
