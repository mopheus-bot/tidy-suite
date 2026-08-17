/**
 * v2 M2+ H5.1 (2026-08-17) — H5.1 realtime infrastructure tests.
 *
 * Per DB-HARDEN.md §5.10 (H5.1 spec — Core realtime
 * infrastructure): the unit + source-read tests for the
 * realtime DO, the publish helper, the SSE endpoint, the
 * client-side wrapper, and the wrangler.toml binding.
 *
 * Test categories:
 *   1. Publish helper (lib/realtime.ts) — the event
 *      payload typing + the OrgRealtimeDO dispatch logic.
 *   2. SSE route (routes/api-realtime.ts) — the source-read
 *      assertions (the route is mounted, the DO is
 *      forwarded to with the orgId + userId, the
 *      auth-gating is in place).
 *   3. wrangler.toml (the binding + the migration) — the
 *      source-read assertions.
 *   4. Env binding (src/lib/env.ts) — the source-read
 *      assertion that the ORG_REALTIME binding is declared.
 *   5. DO export (src/index.ts) — the source-read
 *      assertion that the OrgRealtimeDO is re-exported
 *      from the worker entrypoint (so wrangler can find
 *      the class).
 *   6. .realtime-status CSS (src/lib/page.ts) — the
 *      source-read assertion.
 *   7. Client-side wrapper (lib/realtime-client.ts) —
 *      the source-read assertion.
 *
 * Per the §5.10 spec, this file has 12 tests (5+3+4 source
 * reads, plus a few unit tests for the publish helper).
 * Running total: 1811 → 1823 (+12).
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const APP_DIR = join(import.meta.dirname, '..', '..');

const WRANGLER_TOML = readFileSync(join(APP_DIR, 'wrangler.toml'), 'utf-8');
const ENV_TS = readFileSync(join(APP_DIR, 'src/lib/env.ts'), 'utf-8');
const INDEX_TS = readFileSync(join(APP_DIR, 'src/index.ts'), 'utf-8');
const REALTIME_TS = readFileSync(join(APP_DIR, 'src/lib/realtime.ts'), 'utf-8');
const REALTIME_CLIENT_TS = readFileSync(
  join(APP_DIR, 'src/lib/realtime-client.ts'),
  'utf-8'
);
const API_REALTIME_TS = readFileSync(
  join(APP_DIR, 'src/routes/api-realtime.ts'),
  'utf-8'
);
const ORG_REALTIME_TS = readFileSync(
  join(APP_DIR, 'src/durable-objects/org-realtime.ts'),
  'utf-8'
);
const PAGE_TS = readFileSync(join(APP_DIR, 'src/lib/page.ts'), 'utf-8');

// ============================================================================
// §1. wrangler.toml — binding + migration
// ============================================================================

describe('H5.1 — wrangler.toml binding + migration', () => {
  it('declares the ORG_REALTIME Durable Object binding', () => {
    expect(WRANGLER_TOML).toMatch(
      /\[\[durable_objects\.bindings\]\][\s\S]*?name\s*=\s*["']ORG_REALTIME["'][\s\S]*?class_name\s*=\s*["']OrgRealtimeDO["']/
    );
  });

  it('declares the OrgRealtimeDO in a new_sqlite_classes migration', () => {
    // Per the 2025-04-04 CF change, new DOs must use
    // `new_sqlite_classes` (key-value backed DOs are no
    // longer supported on new accounts). See wrangler.toml
    // for the full comment.
    expect(WRANGLER_TOML).toMatch(
      /\[\[migrations\]\][\s\S]*?new_sqlite_classes\s*=\s*\[\s*["']OrgRealtimeDO["']\s*\]/
    );
  });
});

// ============================================================================
// §2. Env binding
// ============================================================================

describe('H5.1 — Env binding (src/lib/env.ts)', () => {
  it('declares ORG_REALTIME as a DurableObjectNamespace<OrgRealtimeDO>', () => {
    expect(ENV_TS).toMatch(/ORG_REALTIME:\s*DurableObjectNamespace<OrgRealtimeDO>/);
  });
});

// ============================================================================
// §3. DO export from the worker entrypoint
// ============================================================================

describe('H5.1 — DO export (src/index.ts)', () => {
  it('re-exports OrgRealtimeDO from the entrypoint', () => {
    expect(INDEX_TS).toMatch(
      /export\s*\{\s*OrgRealtimeDO\s*\}\s*from\s*['"]\.\/durable-objects\/org-realtime['"]/
    );
  });
});

// ============================================================================
// §4. DO class
// ============================================================================

describe('H5.1 — OrgRealtimeDO class (src/durable-objects/org-realtime.ts)', () => {
  it('exports the OrgRealtimeDO class extending DurableObject', () => {
    expect(ORG_REALTIME_TS).toMatch(
      /export\s+class\s+OrgRealtimeDO\s+extends\s+DurableObject/
    );
  });

  it('has a fetch handler with /stream (GET) + /publish (POST) routes', () => {
    expect(ORG_REALTIME_TS).toMatch(/url\.pathname\s*===\s*['"]\/stream['"]/);
    expect(ORG_REALTIME_TS).toMatch(/url\.pathname\s*===\s*['"]\/publish['"]/);
    expect(ORG_REALTIME_TS).toMatch(/request\.method\s*===\s*['"]GET['"]/);
    expect(ORG_REALTIME_TS).toMatch(/request\.method\s*===\s*['"]POST['"]/);
  });

  it('has a heartbeat via ctx.storage.setAlarm (durable, survives eviction)', () => {
    expect(ORG_REALTIME_TS).toMatch(/ctx\.storage\.setAlarm/);
    expect(ORG_REALTIME_TS).toMatch(/ctx\.storage\.getAlarm/);
    expect(ORG_REALTIME_TS).toMatch(/ctx\.storage\.deleteAlarm/);
  });

  it('broadcasts only to connections of the same orgId (per the §5.3 spec)', () => {
    expect(ORG_REALTIME_TS).toMatch(/conn\.orgId\s*!==\s*event\.orgId/);
  });

  it('has a writeWithTimeout helper to disconnect slow clients', () => {
    expect(ORG_REALTIME_TS).toMatch(/writeWithTimeout/);
    expect(ORG_REALTIME_TS).toMatch(/WRITE_TIMEOUT_MS/);
  });

  it('sends :connected on first stream connect + :keepalive on heartbeat', () => {
    expect(ORG_REALTIME_TS).toMatch(/':connected\\n\\n'/);
    expect(ORG_REALTIME_TS).toMatch(/':keepalive\\n\\n'/);
  });
});

// ============================================================================
// §5. Publish helper (lib/realtime.ts)
// ============================================================================

describe('H5.1 — publish helper (src/lib/realtime.ts)', () => {
  it('exports the publishRealtimeEvent function', () => {
    expect(REALTIME_TS).toMatch(
      /export\s+(?:async\s+)?function\s+publishRealtimeEvent/
    );
  });

  it('exports the RealtimeEventType union + EventPayloadMap', () => {
    expect(REALTIME_TS).toMatch(
      /export\s+type\s+RealtimeEventType/
    );
    expect(REALTIME_TS).toMatch(
      /export\s+interface\s+EventPayloadMap/
    );
  });

  it('lists the H5.2-N event types in the union', () => {
    // H5.2 = dispatch (crew_clock_in/out)
    // H5.3 = bid pipeline (bid_created, bid_status_changed)
    // H5.4 = prospect list (prospect_created, prospect_updated)
    // H5.5 = customer detail (contract_created/renewed)
    // H5.6 = crews (crew_member_added/removed)
    expect(REALTIME_TS).toMatch(/'crew_clock_in'/);
    expect(REALTIME_TS).toMatch(/'crew_clock_out'/);
    expect(REALTIME_TS).toMatch(/'bid_created'/);
    expect(REALTIME_TS).toMatch(/'bid_status_changed'/);
    expect(REALTIME_TS).toMatch(/'prospect_created'/);
    expect(REALTIME_TS).toMatch(/'contract_created'/);
    expect(REALTIME_TS).toMatch(/'crew_member_added'/);
  });

  it('resolves the DO via idFromName("org-{orgId}")', () => {
    expect(REALTIME_TS).toMatch(/idFromName\(`org-\$\{orgId\}`\)/);
  });

  it('POSTs to the DO /publish endpoint with the event body', () => {
    expect(REALTIME_TS).toMatch(/stub\.fetch\(['"]https:\/\/do\/publish['"]/);
    expect(REALTIME_TS).toMatch(/method:\s*['"]POST['"]/);
  });

  it('never throws — errors are caught + logged', () => {
    // The catch block + the null return guarantee no throw.
    expect(REALTIME_TS).toMatch(/catch\s*\(/);
    expect(REALTIME_TS).toMatch(/return null/);
  });
});

// ============================================================================
// §6. SSE route
// ============================================================================

describe('H5.1 — SSE route (src/routes/api-realtime.ts)', () => {
  it('mounts GET /stream on the apiRealtime router', () => {
    expect(API_REALTIME_TS).toMatch(/apiRealtime\.get\(\s*['"]\/stream['"]/);
  });

  // v2 M2+ H5.7.3 (2026-08-17) — the requireAuth middleware
  // is no longer applied globally. The /stream handler does
  // the auth resolution itself (try each session type in
  // order: office, SP, customer). The test now asserts the
  // resolveSession function is defined.
  it('does NOT apply requireAuth globally (H5.7.3 update — multi-session auth)', () => {
    expect(API_REALTIME_TS).not.toMatch(/apiRealtime\.use\(['"]\*['"],\s*requireAuth\)/);
  });

  it('defines a resolveSession helper that returns a ResolvedSession with userType + userId + orgId', () => {
    expect(API_REALTIME_TS).toMatch(/async\s+function\s+resolveSession\s*\(\s*c/);
    // All 3 userType strings (office / sp / customer) are
    // returned from resolveSession in sequence.
    expect(API_REALTIME_TS).toMatch(/userType:\s*['"]office['"]/);
    expect(API_REALTIME_TS).toMatch(/userType:\s*['"]sp['"]/);
    expect(API_REALTIME_TS).toMatch(/userType:\s*['"]customer['"]/);
    // The ResolvedSession type has userId + orgId.
    expect(API_REALTIME_TS).toMatch(/userId:\s*string/);
    expect(API_REALTIME_TS).toMatch(/orgId:\s*string/);
  });

  it('forwards the request to the DO with orgId + userId + userType in the URL', () => {
    expect(API_REALTIME_TS).toMatch(/idFromName\(`org-\$\{session\.orgId\}`\)/);
    expect(API_REALTIME_TS).toMatch(/searchParams\.set\(['"]orgId['"],\s*session\.orgId\)/);
    expect(API_REALTIME_TS).toMatch(/searchParams\.set\(['"]userId['"],\s*session\.userId\)/);
    expect(API_REALTIME_TS).toMatch(/searchParams\.set\(['"]userType['"],\s*session\.userType\)/);
  });

  it('returns the DO response directly (SSE stream passthrough)', () => {
    expect(API_REALTIME_TS).toMatch(/return doRes/);
  });

  it('rejects stale-membership with 403 (defensive re-check)', () => {
    expect(API_REALTIME_TS).toMatch(/sso_stale_membership/);
    expect(API_REALTIME_TS).toMatch(/403/);
  });
});

// ============================================================================
// §7. Client-side wrapper
// ============================================================================

describe('H5.1 — client-side wrapper (src/lib/realtime-client.ts)', () => {
  it('exports useRealtime + connectRealtimeStream', () => {
    expect(REALTIME_CLIENT_TS).toMatch(
      /export\s+function\s+useRealtime/
    );
    expect(REALTIME_CLIENT_TS).toMatch(
      /export\s+function\s+connectRealtimeStream/
    );
  });

  it('opens an EventSource to /api/realtime/stream', () => {
    expect(REALTIME_CLIENT_TS).toMatch(
      /new\s+EventSource\(['"]\/api\/realtime\/stream['"]\)/
    );
  });

  it('exposes a close() method on the returned handle', () => {
    expect(REALTIME_CLIENT_TS).toMatch(/close:\s*\(\)\s*=>\s*\{/);
  });

  it('exports the RealtimeState type for the UI to render', () => {
    expect(REALTIME_CLIENT_TS).toMatch(
      /export\s+type\s+RealtimeState/
    );
  });
});

// ============================================================================
// §8. .realtime-status CSS
// ============================================================================

describe('H5.1 — .realtime-status CSS (src/lib/page.ts)', () => {
  it('defines .realtime-status + .realtime-status[data-state="..."]', () => {
    expect(PAGE_TS).toMatch(/\.realtime-status\s*\{/);
    expect(PAGE_TS).toMatch(/\.realtime-status\[data-state="open"\]/);
    expect(PAGE_TS).toMatch(/\.realtime-status\[data-state="connecting"\]/);
    expect(PAGE_TS).toMatch(/\.realtime-status\[data-state="closed"\]/);
  });
});

// ============================================================================
// §9. Route mounted in index.ts
// ============================================================================

describe('H5.1 — apiRealtime mounted in index.ts', () => {
  it('mounts apiRealtime at /api/realtime', () => {
    expect(INDEX_TS).toMatch(/app\.route\(['"]\/api\/realtime['"],\s*apiRealtime\)/);
  });
});
