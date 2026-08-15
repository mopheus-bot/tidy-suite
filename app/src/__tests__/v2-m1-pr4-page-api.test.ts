/**
 * Tests for v2 M1 PR4.2 — contracts page + API (2026-08-15).
 *
 * Per V2-M1.md §5.5 (locked 2026-08-14): the contracts page is a
 * real single-page directory with status-grouped sections (Active /
 * Expiring in 30d / Expired / Cancelled). The stub at
 * `app-customers-contracts.ts` is REPLACED. The page calls 5 new
 * API endpoints under `/api/contracts/*`.
 *
 * This test file covers:
 *   - The new contract-renewal helper (`src/lib/contract-renewal.ts`)
 *   - The new API endpoints (5 routes)
 *   - The page render shape (page-head + stats + filter pills + 4 status groups)
 *   - The page JS (popup open/close, save, generate renewal, cancel)
 *   - The CUSTOMERS_SUBTABS description is updated
 *   - The stub CSS classes are gone
 *
 * Why source-read tests: the page body is a template-literal
 * string. The TS compiler doesn't exercise the runtime HTML.
 * Source-read tests catch regressions that would otherwise only
 * surface as a visual UI bug on prod.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const APP_CONTRACTS_PAGE = join(__dirname, '..', 'routes', 'app-customers-contracts.ts');
const API_CONTRACTS = join(__dirname, '..', 'routes', 'api-contracts.ts');
const RENEWAL_HELPER = join(__dirname, '..', 'lib', 'contract-renewal.ts');
const PAGE_TS = join(__dirname, '..', 'lib', 'page.ts');
const INDEX_TS = join(__dirname, '..', 'index.ts');

function readFile(p: string): string {
  return readFileSync(p, 'utf8');
}

describe('v2 M1 PR4.2 — files exist', () => {
  it('src/lib/contract-renewal.ts (the renewal helper)', () => {
    expect(existsSync(RENEWAL_HELPER)).toBe(true);
  });
  it('src/routes/api-contracts.ts (the API endpoints)', () => {
    expect(existsSync(API_CONTRACTS)).toBe(true);
  });
  it('app-customers-contracts.ts is REPLACED (not the stub)', () => {
    expect(existsSync(APP_CONTRACTS_PAGE)).toBe(true);
  });
});

describe('v2 M1 PR4.2 — renewal helper (contract-renewal.ts)', () => {
  const src = readFile(RENEWAL_HELPER);

  it('exports createRenewalBid', () => {
    expect(src).toMatch(/export async function createRenewalBid/);
  });

  it('rejects renewal for non-active / non-expiring contracts', () => {
    // The helper must throw contract_not_renewable for
    // cancelled / expired / renewed contracts.
    expect(src).toMatch(/throw new Error\('contract_not_renewable'\)/);
    expect(src).toMatch(/!\['active', 'expiring'\]\.includes\(contract\.status\)/);
  });

  it('rejects renewal for contracts in other orgs (security)', () => {
    // The (orgId, contractId) combo is the security check.
    expect(src).toMatch(/and\(eq\(schema\.contracts\.id, contractId\), eq\(schema\.contracts\.orgId, orgId\)\)/);
  });

  it('sets bids.source_contract_id on the new bid (Q5.5 lineage)', () => {
    expect(src).toMatch(/sourceContractId: contract\.id/);
  });

  it('clones the line items into bid_line_items (the renewal starts from the snapshot)', () => {
    expect(src).toMatch(/await db\.insert\(schema\.bidLineItems\)\.values\(/);
  });

  it('recalculates totalCents from the line items', () => {
    expect(src).toMatch(/const totalCents = lineItems\.reduce/);
  });
});

describe('v2 M1 PR4.2 — API endpoints (api-contracts.ts)', () => {
  const src = readFile(API_CONTRACTS);

  it('declares all 6 routes (5 CRUD + 1 renewal)', () => {
    // The 6 endpoints per the V2-M1.md §5.5 spec:
    expect(src).toMatch(/contractsApi\.get\('\/\',/);
    expect(src).toMatch(/contractsApi\.get\('\/:id',/);
    expect(src).toMatch(/contractsApi\.post\('\/\',/);
    expect(src).toMatch(/contractsApi\.patch\('\/:id',/);
    expect(src).toMatch(/contractsApi\.delete\('\/:id',/);
    expect(src).toMatch(/contractsApi\.post\('\/:id\/renewal-proposal',/);
  });

  it('gates every route behind the Pro tier (via requireTier)', () => {
    // Per V2-M1.md §0.5.8: Pro+ unlocks contracts. We use
    // the existing requireTier('pro') middleware (which queries
    // the org tier from the DB; the in-context org from
    // requireAuth is ActiveOrg, no tier).
    expect(src).toMatch(/requireTier\('pro'\)/);
  });

  it('uses requireAuth middleware', () => {
    expect(src).toMatch(/contractsApi\.use\('\*', requireAuth\)/);
  });

  it('GET / filters by status (including the windowed expiring view)', () => {
    expect(src).toMatch(/if \(statusFilter === 'expiring'\)/);
    expect(src).toMatch(/lte\(schema\.contracts\.endDate, new Date\(now \+ thirtyDaysMs\)\)/);
  });

  it('GET /api/contracts/:id returns 404 when contract is in another org', () => {
    expect(src).toMatch(/and\(eq\(schema\.contracts\.id, id\), eq\(schema\.contracts\.orgId, org\.id\)\)/);
  });

  it('POST /api/contracts/:id/renewal-proposal calls createRenewalBid', () => {
    expect(src).toMatch(/await createRenewalBid\(c\.env, org\.id, user\.id, id/);
  });

  it('DELETE is a soft cancel (status = cancelled, not row deletion)', () => {
    // The doc says we don't hard-delete contracts; soft
    // cancel keeps the record + handles schedule_entries.
    expect(src).toMatch(/set\(\{ status: 'cancelled', updatedAt: new Date\(\) \}\)/);
  });
});

describe('v2 M1 PR4.2 — page render (app-customers-contracts.ts)', () => {
  const src = readFile(APP_CONTRACTS_PAGE);

  it('NO LONGER renders the stub badge', () => {
    // The "Coming in v2 M1" stub is gone. A regression that
    // re-introduces the stub fails fast.
    expect(src).not.toMatch(/contracts-stub-badge/);
    expect(src).not.toMatch(/Coming in v2 M1/);
    expect(src).not.toMatch(/contracts-stub-link/);
  });

  it('renders the 3-cell stats banner (Active / Expiring / Expired)', () => {
    expect(src).toMatch(/Active/);
    expect(src).toMatch(/Expiring in 30 days/);
    expect(src).toMatch(/Expired/);
    // The .team-stats-grid recipe (same as the Crews page).
    expect(src).toMatch(/team-stats-grid/);
  });

  it('renders the 4 filter pills (All / Active / Expiring / Expired / Cancelled)', () => {
    expect(src).toMatch(/renderFilterPills/);
    for (const label of ['All', 'Active', 'Expiring in 30d', 'Expired', 'Cancelled']) {
      expect(src, `missing filter pill: ${label}`).toContain(label);
    }
  });

  it('renders 4 status-grouped sections with eyebrow labels', () => {
    // Per the user-locked design (2026-08-15): single-page
    // directory with status-grouped sections. The 4 groups
    // are ACTIVE / EXPIRING IN 30 DAYS / EXPIRED / CANCELLED.
    for (const group of ['Active', 'Expiring in 30 days', 'Expired', 'Cancelled']) {
      expect(src, `missing status group: ${group}`).toContain(group);
    }
  });

  it('reads from the contracts table (not the stub)', () => {
    // The query is db.select().from(schema.contracts)...
    expect(src).toMatch(/from\(schema\.contracts\)/);
  });

  it('gates the page behind the Pro tier (renders upgrade stub for Solo/Free)', () => {
    expect(src).toMatch(/hasTierAtLeast\(orgTier, 'pro'\)/);
    expect(src).toMatch(/renderUpgradeStub\(\{[\s\S]*featureName: 'Contracts'[\s\S]*\}\)/);
  });

  it('renders the contract detail popup (entity-popup-card, 720px default)', () => {
    // The page calls renderContractPopup() which expands to the
    // shared helper (PR4.3). The helper file is where the actual
    // .entity-popup-card markup lives.
    expect(src).toMatch(/renderContractPopup\(\)/);
    const helper = readFile(join(__dirname, '..', 'lib', 'contract-popup.ts'));
    expect(helper).toMatch(/data-entity-popup="\$\{escape\(p\)\}"/);
    expect(helper).toMatch(/class="entity-popup-card"/);
  });

  it('wires up the contract card click → fetch /api/contracts/:id', () => {
    // The JS opens the popup on data-action="open-contract"
    // and calls the shared window.openContractPopup (the actual
    // fetch lives in the contract-popup helper, installed via
    // installContractPopupRenderer() at the bottom of the page).
    expect(src).toMatch(/data-action="open-contract"/);
    expect(src).toMatch(/window\.openContractPopup/);
    expect(src).toMatch(/installContractPopupRenderer/);
  });

  it('calls installContractPopupRenderer (PR4.3 helper) at the page bottom', () => {
    // Per V2-M1.md §5.5: the contract detail popup must be openable
    // from BOTH the contracts page AND the customer popup. The
    // popup is shared infrastructure — the contracts page calls
    // installContractPopupRenderer() to wire up the form, save,
    // cancel, and renewal-generation actions.
    expect(src).toMatch(/installContractPopupRenderer\(\)/);
  });

  it('reads ?contract=:id to auto-open the popup on load', () => {
    // PR4.3 enhancement: when the customer popup's "See all →"
    // link navigates to /app/customers/contracts?customer=:id&contract=:id,
    // the page should auto-open the contract popup.
    expect(src).toMatch(/contractAutoOpen/);
    expect(src).toMatch(/window\.openContractPopup\(autoOpenId\)/);
  });

  it('reads ?customer=:id to filter the contracts list (PR4.3)', () => {
    // The customer popup's "See all →" link uses
    // ?customer=:id to scope the contracts page to that customer.
    expect(src).toMatch(/customerFilter/);
    expect(src).toMatch(/filteredCustomerName/);
    expect(src).toMatch(/customerFilterBanner/);
  });
});

// =============================================================================
// The shared contract-popup helper (extracted in PR4.3 from the
// contracts page's inline script so the customer popup can also
// mount the popup).
// =============================================================================

describe('v2 M1 PR4.3 — shared contract-popup helper (src/lib/contract-popup.ts)', () => {
  const helper = readFile(join(__dirname, '..', 'lib', 'contract-popup.ts'));

  it('exports renderContractPopup (the HTML shell)', () => {
    expect(helper).toMatch(/export function renderContractPopup/);
  });

  it('exports installContractPopupRenderer (the open/save/cancel/renewal IIFE)', () => {
    expect(helper).toMatch(/export function installContractPopupRenderer/);
  });

  it('the HTML shell uses .entity-popup-card (720px form-parity)', () => {
    expect(helper).toMatch(/class="entity-popup"/);
    expect(helper).toMatch(/class="entity-popup-card"/);
  });

  it('the installer wires the Save contract button → PATCH /api/contracts/:id', () => {
    expect(helper).toMatch(/data-contract-action="save"/);
    expect(helper).toMatch(/method: 'PATCH'/);
  });

  it('the installer wires the Cancel contract button → DELETE /api/contracts/:id', () => {
    expect(helper).toMatch(/data-contract-action="cancel"/);
    expect(helper).toMatch(/method: 'DELETE'/);
  });

  it('the installer wires the Generate renewal proposal button → POST /api/contracts/:id/renewal-proposal', () => {
    expect(helper).toMatch(/data-contract-action="generate-renewal"/);
    expect(helper).toMatch(/\/renewal-proposal'/);
  });

  it('the installer dispatches contract-popup:saved / :cancelled / :renewal-generated events', () => {
    // The custom event protocol lets pages react to popup
    // actions without coupling to the installer's internals.
    expect(helper).toMatch(/dispatchEvent\('contract-popup:saved'/);
    expect(helper).toMatch(/dispatchEvent\('contract-popup:cancelled'/);
    expect(helper).toMatch(/dispatchEvent\('contract-popup:renewal-generated'/);
  });

  it('the installer exposes window.openContractPopup + window.closeContractPopup', () => {
    // Other scripts (e.g. the customer popup's contract row click)
    // call these globals to open / close the popup from outside.
    expect(helper).toMatch(/window\.openContractPopup =/);
    expect(helper).toMatch(/window\.closeContractPopup =/);
  });

  it('the escape key closes the popup (matches the §5.1c form-parity pattern)', () => {
    expect(helper).toMatch(/if \(e\.key === 'Escape'\) closeContractPopup\(\)/);
  });
});

describe('v2 M1 PR4.2 — topbar subtab description is updated', () => {
  const src = readFile(PAGE_TS);

  it('Customers subtab "Contracts" reflects the new at-risk queue + renewal', () => {
    // Per the §0.7 rule: each subtab description is re-audited
    // when the page's content changes. The old description was
    // "Active and renewing contracts. Renewal generation." which
    // didn't mention the at-risk queue.
    expect(src).toMatch(
      /\{ label: 'Contracts',\s+href: '\/app\/customers\/contracts',\s+description: 'Active contracts, the at-risk \(expiring in 30d\) queue, and renewal proposals\.' \}/
    );
  });

  it('the old "Active and renewing contracts" description is GONE', () => {
    // A refactor that silently reverts to the old description
    // fails fast on this test.
    expect(src).not.toMatch(/description: 'Active and renewing contracts\. Renewal generation\.'/);
  });
});

describe('v2 M1 PR4.2 — index.ts mounts the new API', () => {
  const src = readFile(INDEX_TS);

  it('imports the new api-contracts module', () => {
    expect(src).toMatch(/import apiContracts from '\.\/routes\/api-contracts';/);
  });

  it('mounts the API at /api/contracts', () => {
    expect(src).toMatch(/app\.route\('\/api\/contracts', apiContracts\)/);
  });
});
