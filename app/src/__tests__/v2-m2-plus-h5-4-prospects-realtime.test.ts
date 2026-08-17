/**
 * v2 M2+ H5.4 (2026-08-17) — H5.4 prospect list realtime tests.
 *
 * Per DB-HARDEN.md §5.13 (H5.4 spec — Prospect list realtime):
 * source-read tests for the publish wiring in the prospect
 * create + update routes + the prospect list's useRealtime
 * subscription.
 *
 * Test categories:
 *   1. Prospect create route (routes/prospects.ts POST /) —
 *      source-read assertions that publishRealtimeEvent is
 *      called with type='prospect_created' + the right payload,
 *      after the prospect INSERT.
 *   2. Prospect update route (routes/prospects.ts PATCH /:id)
 *      — same for type='prospect_updated'.
 *   3. Prospect list page (routes/app-prospects.ts) —
 *      source-read assertions that the .realtime-status pill
 *      is rendered, the prospectsRealtimeScript is mounted,
 *      and the script subscribes to both event types.
 *   4. prospectsRealtimeScript (lib/realtime-client.ts) —
 *      source-read assertions that the helper emits a string
 *      of inline JS that opens an EventSource + subscribes to
 *      the right types + closes on pagehide.
 *
 * Per the §5.13 spec, this file has ~10-14 tests. Running
 * total: 1896 → 1912 (+16).
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const APP_DIR = join(import.meta.dirname, '..', '..');

const PROSPECTS_TS = readFileSync(join(APP_DIR, 'src/routes/prospects.ts'), 'utf-8');
const APP_PROSPECTS_TS = readFileSync(
  join(APP_DIR, 'src/routes/app-prospects.ts'),
  'utf-8'
);
const REALTIME_CLIENT_TS = readFileSync(
  join(APP_DIR, 'src/lib/realtime-client.ts'),
  'utf-8'
);
const REALTIME_TS = readFileSync(join(APP_DIR, 'src/lib/realtime.ts'), 'utf-8');

// ============================================================================
// §1. Prospect create route (routes/prospects.ts POST /)
// ============================================================================

describe('H5.4 — Prospect create publishes prospect_created', () => {
  it('imports publishRealtimeEvent from lib/realtime', () => {
    expect(PROSPECTS_TS).toMatch(/import\s*\{\s*publishRealtimeEvent\s*\}\s*from\s*['"]\.\.\/lib\/realtime['"]/);
  });

  it('calls publishRealtimeEvent with type: "prospect_created" inside the create handler', () => {
    // The create handler is prospects.post('/', ...). The publish
    // call should be inside the handler body, after the prospect
    // INSERT, with type='prospect_created' + the right payload.
    expect(PROSPECTS_TS).toMatch(
      /prospects\.post\(\s*['"]\/['"][\s\S]*?publishRealtimeEvent\([\s\S]*?type:\s*['"]prospect_created['"]/
    );
  });

  it('passes the Hono c (Context) so the publish is waitUntil\'d', () => {
    expect(PROSPECTS_TS).toMatch(/publishRealtimeEvent\([\s\S]{0,500}?,\s*\n?\s*c\s*\)/);
  });

  it('publishes AFTER the prospect INSERT (so list sees the post-write state)', () => {
    const insertIdx = PROSPECTS_TS.indexOf('db.insert(schema.prospects).values');
    const publishIdx = PROSPECTS_TS.indexOf("type: 'prospect_created'");
    expect(insertIdx).toBeGreaterThan(0);
    expect(publishIdx).toBeGreaterThan(0);
    expect(publishIdx).toBeGreaterThan(insertIdx);
  });
});

// ============================================================================
// §2. Prospect update route (routes/prospects.ts PATCH /:id)
// ============================================================================

describe('H5.4 — Prospect update publishes prospect_updated', () => {
  it('calls publishRealtimeEvent with type: "prospect_updated" inside the patch handler', () => {
    expect(PROSPECTS_TS).toMatch(
      /prospects\.patch\(\s*['"]\/:id['"][\s\S]*?publishRealtimeEvent\([\s\S]*?type:\s*['"]prospect_updated['"]/
    );
  });

  it('passes the Hono c (Context) so the publish is waitUntil\'d', () => {
    expect(PROSPECTS_TS).toMatch(/publishRealtimeEvent\([\s\S]{0,500}?,\s*\n?\s*c\s*\)/);
  });

  it('publishes AFTER the prospect UPDATE (so list sees the post-update state)', () => {
    // The update is `.update(schema.prospects).set(updates)...`
    // (the call is chained on a previous `db.` call).
    const updateIdx = PROSPECTS_TS.indexOf('.update(schema.prospects)');
    const publishIdx = PROSPECTS_TS.indexOf("type: 'prospect_updated'");
    expect(updateIdx).toBeGreaterThan(0);
    expect(publishIdx).toBeGreaterThan(0);
    expect(publishIdx).toBeGreaterThan(updateIdx);
  });

  it('payload includes prospectId + prospectName (per EventPayloadMap)', () => {
    // The H5.1 EventPayloadMap requires these 2 fields for both
    // prospect_created and prospect_updated. The publish helper
    // enforces the type.
    expect(REALTIME_TS).toMatch(
      /prospect_created:\s*\{\s*prospectId:\s*string;\s*prospectName:\s*string\s*\}/
    );
    expect(REALTIME_TS).toMatch(
      /prospect_updated:\s*\{\s*prospectId:\s*string;\s*prospectName:\s*string\s*\}/
    );
  });
});

// ============================================================================
// §3. Prospect list page (routes/app-prospects.ts)
// ============================================================================

describe('H5.4 — Prospect list page renders the realtime status pill', () => {
  it('imports prospectsRealtimeScript from lib/realtime-client', () => {
    expect(APP_PROSPECTS_TS).toMatch(
      /import\s*\{\s*prospectsRealtimeScript\s*\}\s*from\s*['"]\.\.\/lib\/realtime-client['"]/
    );
  });

  it('renders a .realtime-status element with data-state="connecting" initially', () => {
    expect(APP_PROSPECTS_TS).toMatch(
      /<span\s+class="realtime-status"\s+data-state="connecting"/
    );
  });

  it('mounts prospectsRealtimeScript() in the body', () => {
    expect(APP_PROSPECTS_TS).toMatch(/\$\{prospectsRealtimeScript\(\)\}/);
  });
});

// ============================================================================
// §4. prospectsRealtimeScript (lib/realtime-client.ts)
// ============================================================================

describe('H5.4 — prospectsRealtimeScript emits the right inline JS', () => {
  it('exports a function named prospectsRealtimeScript that returns a string', () => {
    expect(REALTIME_CLIENT_TS).toMatch(
      /export\s+function\s+prospectsRealtimeScript\s*\(\s*\)\s*:\s*string/
    );
  });

  it('opens an EventSource to /api/realtime/stream', () => {
    expect(REALTIME_CLIENT_TS).toMatch(
      /prospectsRealtimeScript[\s\S]*?new\s+EventSource\(['"]\/api\/realtime\/stream['"]\)/
    );
  });

  it('handles BOTH prospect_created AND prospect_updated events', () => {
    expect(REALTIME_CLIENT_TS).toMatch(/prospectsRealtimeScript[\s\S]*?'prospect_created'/);
    expect(REALTIME_CLIENT_TS).toMatch(/prospectsRealtimeScript[\s\S]*?'prospect_updated'/);
  });

  it('updates the .realtime-status pill on open/error events', () => {
    expect(REALTIME_CLIENT_TS).toMatch(
      /prospectsRealtimeScript[\s\S]*?setState\(['"]open['"]\)/
    );
    expect(REALTIME_CLIENT_TS).toMatch(
      /prospectsRealtimeScript[\s\S]*?setState\(['"]closed['"]\)/
    );
  });

  it('closes the EventSource on pagehide (bfcache safety per the H1c bfcache lesson)', () => {
    expect(REALTIME_CLIENT_TS).toMatch(
      /prospectsRealtimeScript[\s\S]*?addEventListener\(['"]pagehide['"][\s\S]*?es\.close/
    );
  });

  it('pulses the matching [data-entity-card="prospect"] element on prospect_updated', () => {
    expect(REALTIME_CLIENT_TS).toMatch(
      /prospectsRealtimeScript[\s\S]*?document\.querySelector\([\s\S]*?data-entity-card="prospect"[\s\S]*?data-entity-id/
    );
    expect(REALTIME_CLIENT_TS).toMatch(
      /prospectsRealtimeScript[\s\S]*?classList\.add\(['"]live-pulse['"]\)/
    );
  });
});
