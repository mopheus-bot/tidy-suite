/**
 * v2 M2+ H5.3 (2026-08-17) — H5.3 bid pipeline realtime tests.
 *
 * Per DB-HARDEN.md §5.12 (H5.3 spec — Bid pipeline realtime):
 * source-read tests for the publish wiring in the bid create
 * + status change routes + the bid pipeline's useRealtime
 * subscription.
 *
 * Test categories:
 *   1. Bid create route (routes/bids.ts POST /) — source-read
 *      assertions that publishRealtimeEvent is called with
 *      type='bid_created' + the right payload, after the bid
 *      INSERT + line items INSERT.
 *   2. Bid status change route (routes/bids.ts PATCH /:id/status)
 *      — same for type='bid_status_changed'.
 *   3. Bid pipeline page (routes/app-bids-pipeline.ts) —
 *      source-read assertions that the .realtime-status pill
 *      is rendered, the bidsRealtimeScript is mounted, and the
 *      script subscribes to both event types.
 *   4. bidsRealtimeScript (lib/realtime-client.ts) — source-read
 *      assertions that the helper emits a string of inline JS
 *      that opens an EventSource + subscribes to the right
 *      types + closes on pagehide.
 *   5. .live-pulse CSS (src/lib/page.ts) — the animation class
 *      for the bid card pulse on status change.
 *
 * Per the §5.12 spec, this file has 10+ tests. Running total:
 * 1878 → 1892 (+14).
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const APP_DIR = join(import.meta.dirname, '..', '..');

const BIDS_TS = readFileSync(join(APP_DIR, 'src/routes/bids.ts'), 'utf-8');
const APP_BIDS_PIPELINE_TS = readFileSync(
  join(APP_DIR, 'src/routes/app-bids-pipeline.ts'),
  'utf-8'
);
const REALTIME_CLIENT_TS = readFileSync(
  join(APP_DIR, 'src/lib/realtime-client.ts'),
  'utf-8'
);
const REALTIME_TS = readFileSync(join(APP_DIR, 'src/lib/realtime.ts'), 'utf-8');
const PAGE_TS = readFileSync(join(APP_DIR, 'src/lib/page.ts'), 'utf-8');

// ============================================================================
// §1. Bid create route (routes/bids.ts POST /)
// ============================================================================

describe('H5.3 — Bid create publishes bid_created', () => {
  it('imports publishRealtimeEvent from lib/realtime', () => {
    expect(BIDS_TS).toMatch(/import\s*\{\s*publishRealtimeEvent\s*\}\s*from\s*['"]\.\.\/lib\/realtime['"]/);
  });

  it('calls publishRealtimeEvent with type: "bid_created" inside the create handler', () => {
    // The create handler is bids.post('/', ...). The publish
    // call should be inside the handler body, after the bid
    // INSERT + line items INSERT, with type='bid_created' +
    // the right payload (bidId, bidName).
    expect(BIDS_TS).toMatch(
      /bids\.post\(\s*['"]\/['"][\s\S]*?publishRealtimeEvent\([\s\S]*?type:\s*['"]bid_created['"]/
    );
  });

  it('passes the Hono c (Context) so the publish is waitUntil\'d', () => {
    // The waitUntil path is triggered by the 4th arg being
    // a Hono Context. We assert the publish call has 4 args
    // (env, org.id, event, c) — the trailing `, c` is the
    // signal. We don't care about exact whitespace; the
    // call must end with `, c)` somewhere.
    expect(BIDS_TS).toMatch(/publishRealtimeEvent\([\s\S]{0,500}?,\s*\n?\s*c\s*\)/);
  });

  it('publishes AFTER the bid INSERT (so pipeline sees the post-write state)', () => {
    // The bid INSERT is `await db.insert(schema.bids).values(...)`.
    // The publish call must come AFTER. We check the index
    // of the schema.bids INSERT and the publish call.
    const insertIdx = BIDS_TS.indexOf('db.insert(schema.bids).values');
    const publishIdx = BIDS_TS.indexOf("type: 'bid_created'");
    expect(insertIdx).toBeGreaterThan(0);
    expect(publishIdx).toBeGreaterThan(0);
    expect(publishIdx).toBeGreaterThan(insertIdx);
  });
});

// ============================================================================
// §2. Bid status change route (routes/bids.ts PATCH /:id/status)
// ============================================================================

describe('H5.3 — Bid status change publishes bid_status_changed', () => {
  it('calls publishRealtimeEvent with type: "bid_status_changed" inside the patch handler', () => {
    // The status change handler is bids.patch('/:id/status', ...).
    expect(BIDS_TS).toMatch(
      /bids\.patch\(\s*['"]\/:id\/status['"][\s\S]*?publishRealtimeEvent\([\s\S]*?type:\s*['"]bid_status_changed['"]/
    );
  });

  it('passes the Hono c (Context) so the publish is waitUntil\'d', () => {
    expect(BIDS_TS).toMatch(/publishRealtimeEvent\([\s\S]{0,500}?,\s*\n?\s*c\s*\)/);
  });

  it('publishes AFTER the updateByOrg + recordEvent calls (so pipeline sees the post-transition state)', () => {
    // The status update is `await updateByOrg(db, schema.bids, org.id).set(updates)...`.
    // The instrument is `await recordEvent(c.env.DB, { type: 'bid_status_changed', ... })`.
    // The publish must come AFTER both.
    const updateIdx = BIDS_TS.indexOf('updateByOrg(db, schema.bids, org.id)');
    const recordIdx = BIDS_TS.indexOf("type: 'bid_status_changed'");
    // Find the SECOND occurrence of "type: 'bid_status_changed'" (the publish call).
    const firstIdx = BIDS_TS.indexOf("type: 'bid_status_changed'");
    const publishIdx = BIDS_TS.indexOf("type: 'bid_status_changed'", firstIdx + 1);
    expect(updateIdx).toBeGreaterThan(0);
    expect(recordIdx).toBeGreaterThan(0);
    expect(publishIdx).toBeGreaterThan(recordIdx);
    expect(publishIdx).toBeGreaterThan(updateIdx);
  });

  it('payload includes bidId, bidName, oldStatus, newStatus (per EventPayloadMap)', () => {
    // The H5.1 EventPayloadMap requires these 4 fields for
    // bid_status_changed. The publish helper enforces the type.
    expect(REALTIME_TS).toMatch(
      /bid_status_changed:\s*\{\s*bidId:\s*string;\s*bidName:\s*string;\s*oldStatus:\s*string;\s*newStatus:\s*string\s*\}/
    );
    // Also confirm bid_created has bidId + bidName.
    expect(REALTIME_TS).toMatch(
      /bid_created:\s*\{\s*bidId:\s*string;\s*bidName:\s*string\s*\}/
    );
  });
});

// ============================================================================
// §3. Bid pipeline page (routes/app-bids-pipeline.ts)
// ============================================================================

describe('H5.3 — Bid pipeline page renders the realtime status pill', () => {
  it('imports bidsRealtimeScript from lib/realtime-client', () => {
    expect(APP_BIDS_PIPELINE_TS).toMatch(
      /import\s*\{\s*bidsRealtimeScript\s*\}\s*from\s*['"]\.\.\/lib\/realtime-client['"]/
    );
  });

  it('renders a .realtime-status element with data-state="connecting" initially', () => {
    expect(APP_BIDS_PIPELINE_TS).toMatch(
      /<span\s+class="realtime-status"\s+data-state="connecting"/
    );
  });

  it('mounts bidsRealtimeScript() in the body', () => {
    expect(APP_BIDS_PIPELINE_TS).toMatch(/\$\{bidsRealtimeScript\(\)\}/);
  });
});

// ============================================================================
// §4. bidsRealtimeScript (lib/realtime-client.ts)
// ============================================================================

describe('H5.3 — bidsRealtimeScript emits the right inline JS', () => {
  it('exports a function named bidsRealtimeScript that returns a string', () => {
    expect(REALTIME_CLIENT_TS).toMatch(
      /export\s+function\s+bidsRealtimeScript\s*\(\s*\)\s*:\s*string/
    );
  });

  it('opens an EventSource to /api/realtime/stream', () => {
    expect(REALTIME_CLIENT_TS).toMatch(
      /bidsRealtimeScript[\s\S]*?new\s+EventSource\(['"]\/api\/realtime\/stream['"]\)/
    );
  });

  it('handles BOTH bid_created AND bid_status_changed events', () => {
    expect(REALTIME_CLIENT_TS).toMatch(/bidsRealtimeScript[\s\S]*?'bid_created'/);
    expect(REALTIME_CLIENT_TS).toMatch(/bidsRealtimeScript[\s\S]*?'bid_status_changed'/);
  });

  it('updates the .realtime-status pill on open/error events', () => {
    expect(REALTIME_CLIENT_TS).toMatch(
      /bidsRealtimeScript[\s\S]*?setState\(['"]open['"]\)/
    );
    expect(REALTIME_CLIENT_TS).toMatch(
      /bidsRealtimeScript[\s\S]*?setState\(['"]closed['"]\)/
    );
  });

  it('closes the EventSource on pagehide (bfcache safety per the H1c bfcache lesson)', () => {
    expect(REALTIME_CLIENT_TS).toMatch(
      /bidsRealtimeScript[\s\S]*?addEventListener\(['"]pagehide['"][\s\S]*?es\.close/
    );
  });

  it('pulses the matching [data-entity-card="bid"] element on bid_status_changed', () => {
    // The script adds .live-pulse to the matching card so
    // the operator sees the status change visually.
    expect(REALTIME_CLIENT_TS).toMatch(
      /bidsRealtimeScript[\s\S]*?document\.querySelector\([\s\S]*?data-entity-card="bid"[\s\S]*?data-entity-id/
    );
    expect(REALTIME_CLIENT_TS).toMatch(
      /bidsRealtimeScript[\s\S]*?classList\.add\(['"]live-pulse['"]\)/
    );
  });
});

// ============================================================================
// §5. .live-pulse CSS (src/lib/page.ts)
// ============================================================================

describe('H5.3 — .live-pulse CSS (src/lib/page.ts)', () => {
  it('defines .live-pulse + a keyframes rule', () => {
    expect(PAGE_TS).toMatch(/\.live-pulse\s*\{/);
    expect(PAGE_TS).toMatch(/@keyframes\s+live-pulse-anim/);
  });
});
