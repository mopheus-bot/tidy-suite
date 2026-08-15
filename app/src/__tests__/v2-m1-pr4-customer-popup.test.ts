/**
 * Tests for v2 M1 PR4.3 — customer popup "Active contracts" widget
 * (2026-08-15).
 *
 * Per V2-M1.md §5.5 ("Per-customer detail widget"): the customer
 * popup on the customer list page (`/app/pipeline/customers`) gains
 * an "Active contracts" sub-section that shows the customer's
 * contracts (max 3, with a "See all →" link to
 * `/app/customers/contracts?customer=:id`). Each contract row is
 * clickable; clicking opens the contract detail popup (the same
 * popup used on the contracts page, mounted via the shared
 * `installContractPopupRenderer` helper extracted in PR4.3).
 *
 * This test file covers:
 *   - The shared contract-popup helper (`src/lib/contract-popup.ts`)
 *     — exported by PR4.3
 *   - The customer popup "Active contracts" widget — server-side
 *     data fetch, embedded data attribute, popup body markup, JS
 *     hydration
 *   - The shared status-pill CSS classes (moved to PAGE_CSS in
 *     PR4.3 so the customer popup reuses them)
 *   - The customer list page's mount of the contract popup +
 *     installer
 *
 * Why source-read tests: the page body is a template-literal
 * string. The TS compiler doesn't exercise the runtime HTML.
 * Source-read tests catch regressions that would otherwise only
 * surface as a visual UI bug on prod.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const APP_CUSTOMERS = join(__dirname, '..', 'routes', 'app-customers.ts');
const APP_CONTRACTS = join(__dirname, '..', 'routes', 'app-customers-contracts.ts');
const CONTRACT_POPUP = join(__dirname, '..', 'lib', 'contract-popup.ts');
const PAGE_TS = join(__dirname, '..', 'lib', 'page.ts');

function readFile(p: string): string {
  return readFileSync(p, 'utf8');
}

describe('v2 M1 PR4.3 — files exist', () => {
  it('src/lib/contract-popup.ts (the shared helper)', () => {
    expect(existsSync(CONTRACT_POPUP)).toBe(true);
  });
});

describe('v2 M1 PR4.3 — customer popup server side (app-customers.ts)', () => {
  const src = readFile(APP_CUSTOMERS);

  it('fetches contracts per customer (top 3 by createdAt DESC)', () => {
    // The query selects the per-customer top 3 contracts. The
    // bucketing is done in JS (we don't use a window function in
    // SQL — simpler + matches the schema indexes).
    expect(src).toMatch(/from\(schema\.contracts\)/);
    expect(src).toMatch(/orderBy\(desc\(schema\.contracts\.createdAt\)\)/);
    expect(src).toMatch(/contractsByCustomerId\[c\.customerId\]!\.length >= 3/);
  });

  it('embeds the contracts as data-customer-contracts on each customer card', () => {
    // The customer popup's JS hydrates the contracts widget from
    // this data attribute (same pattern as the buildings widget).
    expect(src).toMatch(/data-customer-contracts=/);
  });

  it('renders the contracts sub-section in the customer popup body', () => {
    // The new cream-card-sm-style sub-section is a sibling of the
    // buildings section in the popup body.
    expect(src).toMatch(/data-popup="contracts-section"/);
    expect(src).toMatch(/data-popup="contracts-list"/);
    expect(src).toMatch(/data-popup="contracts-empty"/);
    expect(src).toMatch(/data-popup="contracts-see-all"/);
  });

  it('shows the empty state when the customer has no contracts', () => {
    // The empty-state hint is "No contracts yet for this customer."
    expect(src).toMatch(/No contracts yet for this customer\./);
  });

  it('shows the "See all →" link scoped to the customer', () => {
    // The "See all" link points to the contracts page filtered
    // to this customer (?customer=:id), and the contracts page
    // supports that filter (this PR).
    expect(src).toMatch(/\/app\/customers\/contracts\?customer=/);
  });

  it('hydrates the contracts widget on entity-popup-opened', () => {
    // The JS reads data-customer-contracts from the source card
    // and renders the rows on popup open. Same pattern as the
    // buildings widget.
    expect(src).toMatch(/getAttribute\('data-customer-contracts'\)/);
    expect(src).toMatch(/customer-contracts-list/);
    expect(src).toMatch(/customer-contract-item/);
  });

  it('renders the status pill with the right tone per contract', () => {
    // The status pill set is shared (in PAGE_CSS, promoted from
    // the contracts page in PR4.3). The widget renders one of
    // the 5 contract statuses (active / open-ended / expiring /
    // expired / cancelled / renewed).
    expect(src).toMatch(/status-pill-active/);
    expect(src).toMatch(/status-pill-days-7/);
    expect(src).toMatch(/status-pill-days-30/);
    expect(src).toMatch(/status-pill-days-90/);
    expect(src).toMatch(/status-pill-cancelled/);
    expect(src).toMatch(/status-pill-renewed/);
    expect(src).toMatch(/status-pill-expired/);
  });

  it('renders the date range (start — end or "open-ended")', () => {
    // The contract meta line shows the date range. If start is
    // set and end is null, it shows "— open-ended". If both are
    // set, it shows "<start> — <end>". If neither, it shows
    // "no dates set".
    expect(src).toMatch(/open-ended/);
    expect(src).toMatch(/no dates set/);
  });

  it('opens the contract popup on row click', () => {
    // The contract row has data-action="open-customer-contract"
    // and a click handler that calls window.openContractPopup(id).
    expect(src).toMatch(/data-action="open-customer-contract"/);
    expect(src).toMatch(/window\.openContractPopup\(id\)/);
  });

  it('mounts the contract popup at the bottom of the customer page', () => {
    // The customer page renders the shared contract popup so the
    // "Active contracts" widget rows can open the same popup
    // used on the contracts page. The installer wires up the
    // form + save + cancel + renewal actions.
    expect(src).toMatch(/renderContractPopup\(\)/);
    expect(src).toMatch(/installContractPopupRenderer\(\)/);
  });
});

describe('v2 M1 PR4.3 — contracts page ?customer= + ?contract= support', () => {
  const src = readFile(APP_CONTRACTS);

  it('reads ?customer=:id and filters the WHERE clause', () => {
    // The contracts page joins contracts to customers, and when
    // ?customer=:id is set, the WHERE adds an additional
    // `eq(schema.contracts.customerId, customerFilter)`.
    expect(src).toMatch(/customerFilter = c\.req\.query\('customer'\)/);
    expect(src).toMatch(/eq\(schema\.contracts\.customerId, customerFilter\)/);
  });

  it('validates the ?customer=:id customer is in the same org (security)', () => {
    // The page must check the customer is in the org before
    // applying the filter (a malicious ?customer=OTHER_ORG_ID
    // should not work).
    expect(src).toMatch(/and\(eq\(schema\.customers\.id, customerFilter\), eq\(schema\.customers\.orgId, orgId\)\)/);
  });

  it('renders a "Showing contracts for [Customer]" banner when ?customer= is set', () => {
    expect(src).toMatch(/Showing contracts for/);
    expect(src).toMatch(/See all contracts/);
  });

  it('updates the page-sub description when filtered by customer', () => {
    // The sub changes from "Active and renewing contracts..." to
    // "Contracts for [Customer name]." when ?customer= is set.
    expect(src).toMatch(/Contracts for \$\{escape\(filteredCustomerName\)\}/);
  });

  it('reads ?contract=:id and validates it is in the same org', () => {
    expect(src).toMatch(/contractAutoOpen = c\.req\.query\('contract'\)/);
    expect(src).toMatch(/and\(eq\(schema\.contracts\.id, contractAutoOpen\), eq\(schema\.contracts\.orgId, orgId\)\)/);
  });

  it('auto-opens the contract popup on load when ?contract= is valid', () => {
    // The script tag in the page reads autoOpenContractId and
    // calls window.openContractPopup(autoOpenId) on load.
    expect(src).toMatch(/var autoOpenId =/);
    expect(src).toMatch(/window\.openContractPopup\(autoOpenId\)/);
  });
});

describe('v2 M1 PR4.3 — shared CSS in PAGE_CSS (status pills + customer-contracts-list)', () => {
  const src = readFile(PAGE_TS);

  it('adds the .customer-contracts-list class to PAGE_CSS', () => {
    // The new widget needs the cream-card-sm list + per-row
    // styling, all in the shared PAGE_CSS.
    expect(src).toMatch(/\.customer-contracts-list\s*\{/);
    expect(src).toMatch(/\.customer-contract-item\s*\{/);
    expect(src).toMatch(/\.customer-contract-name\s*\{/);
    expect(src).toMatch(/\.customer-contract-meta\s*\{/);
  });

  it('moves the status-pill-* contract status classes from the contracts page inline to PAGE_CSS', () => {
    // Per the v0.7.10 lesson: shared classes belong in PAGE_CSS,
    // not in per-page inline <style>. PR4.3 promotes them.
    for (const cls of ['status-pill-days-7', 'status-pill-days-30', 'status-pill-days-90', 'status-pill-active', 'status-pill-cancelled', 'status-pill-renewed', 'status-pill-expired']) {
      expect(src, `missing ${cls} in PAGE_CSS`).toMatch(new RegExp(`\\.${cls}\\s*\\{`));
    }
  });

  it('adds the .contract-line-items + .contract-line-item-row classes to PAGE_CSS', () => {
    // The contract detail popup's line-items display uses these
    // classes; PR4.3 moves them from the contracts page inline.
    expect(src).toMatch(/\.contract-line-items\s*\{/);
    expect(src).toMatch(/\.contract-line-item-row\s*\{/);
    expect(src).toMatch(/\.contract-line-item-amount\s*\{/);
  });

  it('the contracts page no longer inlines the status-pill CSS', () => {
    // The PR4.2 inline <style> block had 7 .status-pill-* rules
    // (now in PAGE_CSS). They must be gone from the page.
    const pageSrc = readFile(APP_CONTRACTS);
    expect(pageSrc).not.toMatch(/\.status-pill-days-7\s*\{/);
    expect(pageSrc).not.toMatch(/\.status-pill-active\s*\{/);
    expect(pageSrc).not.toMatch(/\.status-pill-cancelled\s*\{/);
  });
});
