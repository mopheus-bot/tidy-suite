/**
 * v2 M2+ H5.5 (2026-08-17) — H5.5 customer detail realtime tests.
 *
 * Per DB-HARDEN.md §5.14 (H5.5 spec — Customer detail popup
 * realtime): source-read tests for the publish wiring in the
 * contract create + renewal-proposal routes + the customer
 * list's useRealtime subscription.
 *
 * Test categories:
 *   1. Contract create route (routes/api-contracts.ts POST /)
 *      — source-read assertions that publishRealtimeEvent is
 *      called with type='contract_created' + the right payload.
 *   2. Contract renewal-proposal route (routes/api-contracts.ts
 *      POST /:id/renewal-proposal) — same for
 *      type='contract_renewed'.
 *   3. Customer list page (routes/app-customers.ts) —
 *      source-read assertions that the .realtime-status pill
 *      is rendered, the customersRealtimeScript is mounted,
 *      and the script subscribes to both event types.
 *   4. customersRealtimeScript (lib/realtime-client.ts) —
 *      source-read assertions that the helper emits a string
 *      of inline JS that opens an EventSource + subscribes to
 *      the right types + closes on pagehide.
 *
 * Per the §5.14 spec, this file has ~10-14 tests. Running
 * total: 1913 → 1929 (+16).
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const APP_DIR = join(import.meta.dirname, '..', '..');

const API_CONTRACTS_TS = readFileSync(
  join(APP_DIR, 'src/routes/api-contracts.ts'),
  'utf-8'
);
const APP_CUSTOMERS_TS = readFileSync(
  join(APP_DIR, 'src/routes/app-customers.ts'),
  'utf-8'
);
const REALTIME_CLIENT_TS = readFileSync(
  join(APP_DIR, 'src/lib/realtime-client.ts'),
  'utf-8'
);
const REALTIME_TS = readFileSync(join(APP_DIR, 'src/lib/realtime.ts'), 'utf-8');

// ============================================================================
// §1. Contract create route (routes/api-contracts.ts POST /)
// ============================================================================

describe('H5.5 — Contract create publishes contract_created', () => {
  it('imports publishRealtimeEvent from lib/realtime', () => {
    expect(API_CONTRACTS_TS).toMatch(/import\s*\{\s*publishRealtimeEvent\s*\}\s*from\s*['"]\.\.\/lib\/realtime['"]/);
  });

  it('calls publishRealtimeEvent with type: "contract_created" inside the create handler', () => {
    // The create handler is contractsApi.post('/', ...). The
    // publish call should be inside the handler body, after
    // the contract INSERT, with type='contract_created' + the
    // right payload (contractId, customerId, customerName).
    expect(API_CONTRACTS_TS).toMatch(
      /contractsApi\.post\(\s*['"]\/['"][\s\S]*?publishRealtimeEvent\([\s\S]*?type:\s*['"]contract_created['"]/
    );
  });

  it('passes the Hono c (Context) so the publish is waitUntil\'d', () => {
    expect(API_CONTRACTS_TS).toMatch(/publishRealtimeEvent\([\s\S]{0,500}?,\s*\n?\s*c\s*\)/);
  });

  it('publishes AFTER the contract INSERT (so list sees the post-write state)', () => {
    const insertIdx = API_CONTRACTS_TS.indexOf('db.insert(schema.contracts).values');
    const publishIdx = API_CONTRACTS_TS.indexOf("type: 'contract_created'");
    expect(insertIdx).toBeGreaterThan(0);
    expect(publishIdx).toBeGreaterThan(0);
    expect(publishIdx).toBeGreaterThan(insertIdx);
  });

  it('payload includes contractId, customerId, customerName (per EventPayloadMap)', () => {
    // The H5.1 EventPayloadMap requires these 3 fields for
    // contract_created. The publish helper enforces the type.
    expect(REALTIME_TS).toMatch(
      /contract_created:\s*\{\s*contractId:\s*string;\s*customerId:\s*string;\s*customerName:\s*string\s*\}/
    );
    expect(REALTIME_TS).toMatch(
      /contract_renewed:\s*\{\s*contractId:\s*string;\s*customerId:\s*string;\s*customerName:\s*string\s*\}/
    );
  });
});

// ============================================================================
// §2. Contract renewal-proposal route (routes/api-contracts.ts POST /:id/renewal-proposal)
// ============================================================================

describe('H5.5 — Contract renewal-proposal publishes contract_renewed', () => {
  it('calls publishRealtimeEvent with type: "contract_renewed" inside the renewal handler', () => {
    expect(API_CONTRACTS_TS).toMatch(
      /contractsApi\.post\(\s*['"]\/:id\/renewal-proposal['"][\s\S]*?publishRealtimeEvent\([\s\S]*?type:\s*['"]contract_renewed['"]/
    );
  });

  it('passes the Hono c (Context) so the publish is waitUntil\'d', () => {
    expect(API_CONTRACTS_TS).toMatch(/publishRealtimeEvent\([\s\S]{0,500}?,\s*\n?\s*c\s*\)/);
  });

  it('publishes AFTER the createRenewalBid helper succeeds', () => {
    // The renewal-proposal handler calls createRenewalBid.
    // The publish must come AFTER the createRenewalBid call.
    const helperIdx = API_CONTRACTS_TS.indexOf('await createRenewalBid(');
    const publishIdx = API_CONTRACTS_TS.indexOf("type: 'contract_renewed'");
    expect(helperIdx).toBeGreaterThan(0);
    expect(publishIdx).toBeGreaterThan(0);
    expect(publishIdx).toBeGreaterThan(helperIdx);
  });
});

// ============================================================================
// §3. Customer list page (routes/app-customers.ts)
// ============================================================================

describe('H5.5 — Customer list page renders the realtime status pill', () => {
  it('imports customersRealtimeScript from lib/realtime-client', () => {
    expect(APP_CUSTOMERS_TS).toMatch(
      /import\s*\{\s*customersRealtimeScript\s*\}\s*from\s*['"]\.\.\/lib\/realtime-client['"]/
    );
  });

  it('renders a .realtime-status element with data-state="connecting" initially', () => {
    expect(APP_CUSTOMERS_TS).toMatch(
      /<span\s+class="realtime-status"\s+data-state="connecting"/
    );
  });

  it('mounts customersRealtimeScript() in the body', () => {
    expect(APP_CUSTOMERS_TS).toMatch(/\$\{customersRealtimeScript\(\)\}/);
  });
});

// ============================================================================
// §4. customersRealtimeScript (lib/realtime-client.ts)
// ============================================================================

describe('H5.5 — customersRealtimeScript emits the right inline JS', () => {
  it('exports a function named customersRealtimeScript that returns a string', () => {
    expect(REALTIME_CLIENT_TS).toMatch(
      /export\s+function\s+customersRealtimeScript\s*\(\s*\)\s*:\s*string/
    );
  });

  it('opens an EventSource to /api/realtime/stream', () => {
    expect(REALTIME_CLIENT_TS).toMatch(
      /customersRealtimeScript[\s\S]*?new\s+EventSource\(['"]\/api\/realtime\/stream['"]\)/
    );
  });

  it('handles BOTH contract_created AND contract_renewed events', () => {
    expect(REALTIME_CLIENT_TS).toMatch(/customersRealtimeScript[\s\S]*?'contract_created'/);
    expect(REALTIME_CLIENT_TS).toMatch(/customersRealtimeScript[\s\S]*?'contract_renewed'/);
  });

  it('updates the .realtime-status pill on open/error events', () => {
    expect(REALTIME_CLIENT_TS).toMatch(
      /customersRealtimeScript[\s\S]*?setState\(['"]open['"]\)/
    );
    expect(REALTIME_CLIENT_TS).toMatch(
      /customersRealtimeScript[\s\S]*?setState\(['"]closed['"]\)/
    );
  });

  it('closes the EventSource on pagehide (bfcache safety per the H1c bfcache lesson)', () => {
    expect(REALTIME_CLIENT_TS).toMatch(
      /customersRealtimeScript[\s\S]*?addEventListener\(['"]pagehide['"][\s\S]*?es\.close/
    );
  });

  it('pulses the matching [data-entity-card="customer"] element on contract_renewed', () => {
    expect(REALTIME_CLIENT_TS).toMatch(
      /customersRealtimeScript[\s\S]*?document\.querySelector\([\s\S]*?data-entity-card="customer"[\s\S]*?data-entity-id/
    );
    expect(REALTIME_CLIENT_TS).toMatch(
      /customersRealtimeScript[\s\S]*?classList\.add\(['"]live-pulse['"]\)/
    );
  });
});
