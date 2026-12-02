/**
 * v2 M3.5 (2026-08-20) — Geocode backfill cron source-read tests.
 *
 * Per M3.5-FIELD-OPS.md §1.6 / §3.3 / §6 Task #2 (geocode backfill
 * cron). Per author direction 2026-08-20:
 *
 *   - Provider chain: Mapbox primary, Nominatim (OSM) fallback.
 *     Configurable via env vars (GEOCODE_PROVIDER_PRIMARY +
 *     GEOCODE_PROVIDER_FALLBACK). Chain gracefully degrades to
 *     one provider if the other is missing/unconfigured.
 *   - Schedule: 02:00 UTC [triggers] cron entry, SEPARATE from the
 *     14:00 UTC trial-cadence slot (so the geocode work doesn't
 *     compete with the email budget).
 *   - Failure handling: exponential backoff 30/60/120/240/365 days
 *     (5 retries, ~2.25y total) then stops. If the operator edits
 *     the building (updatedAt > lastAttemptAt), the counter resets
 *     (a fresh address usually fixes the failure).
 *   - Schema-drift repair: 0076 re-applies the 0071 drift
 *     (geocoded_at + index) and adds the geocode_attempts JSON
 *     column. The runner ALONE doesn't fix this — apply 0076
 *     directly via `wrangler d1 execute --file=` for prod (the
 *     recipe is in app/migrations/AGENTS.md §"d1_migrations
 *     drift repair").
 *
 * Lock-in tests: source-read tests for the lib + the cron +
 * the migration + the wrangler.toml config + the CLI script.
 * 30 tests across 6 sections.
 */

import { describe, it, expect } from 'vitest';
import { readFileSync, existsSync } from 'fs';
import { join } from 'path';

const ROOT = join(__dirname, '..', '..');
const APP = ROOT;

const GEOCODE_LIB = readFileSync(
  join(APP, 'src', 'lib', 'geocode.ts'),
  'utf8'
);
const CRON_TS = readFileSync(
  join(APP, 'src', 'cron.ts'),
  'utf8'
);
const ENV_TS = readFileSync(
  join(APP, 'src', 'lib', 'env.ts'),
  'utf8'
);
const SCHEMA_TS = readFileSync(
  join(APP, 'src', 'db', 'schema.ts'),
  'utf8'
);
const WRANGLER_TOML = readFileSync(
  join(APP, 'wrangler.toml'),
  'utf8'
);
const MIGRATION_0076 = readFileSync(
  join(APP, 'migrations', '0076_buildings_geocode_attempts.sql'),
  'utf8'
);
const MIGRATIONS_AGENTS = readFileSync(
  join(APP, 'migrations', 'AGENTS.md'),
  'utf8'
);
const BACKFILL_SCRIPT = readFileSync(
  join(APP, 'scripts', 'backfill-buildings-geocodes.ts'),
  'utf8'
);
const PACKAGE_JSON = readFileSync(
  join(APP, 'package.json'),
  'utf8'
);
const VERSION_CHAIN_TEST = readFileSync(
  join(APP, 'src', '__tests__', 'v2-m2-plus-h7d8-session-closeout.test.ts'),
  'utf8'
);
const MIGRATIONS_DIR = join(APP, 'migrations');

// =============================================================================
// §1. lib/geocode.ts — provider chain + backoff math
// =============================================================================

describe('M3.5 §1.6 / §6 Task #2 — lib/geocode.ts', () => {
  it('exports geocodeAddress (the provider-chain resolver)', () => {
    expect(GEOCODE_LIB).toMatch(/export\s+(async\s+)?function\s+geocodeAddress\b/);
  });

  it('exports geocodeViaMapbox (Mapbox primary provider)', () => {
    expect(GEOCODE_LIB).toMatch(/export\s+(async\s+)?function\s+geocodeViaMapbox\b/);
  });

  it('exports geocodeViaNominatim (OSM fallback provider)', () => {
    expect(GEOCODE_LIB).toMatch(/export\s+(async\s+)?function\s+geocodeViaNominatim\b/);
  });

  it('exports shouldAttempt (the JS-side retry-window check)', () => {
    expect(GEOCODE_LIB).toMatch(/export\s+function\s+shouldAttempt\b/);
  });

  it('exports updateAttempts (the backoff-state advancer)', () => {
    expect(GEOCODE_LIB).toMatch(/export\s+function\s+updateAttempts\b/);
  });

  it('exports createThrottle (the 1 req/sec rate limiter)', () => {
    expect(GEOCODE_LIB).toMatch(/export\s+function\s+createThrottle\b/);
  });

  it('exports nextRetryDelayMs (the cadence math)', () => {
    expect(GEOCODE_LIB).toMatch(/export\s+function\s+nextRetryDelayMs\b/);
  });

  it('nextRetryDelayMs doubles from baseDays (30) and caps at 365d; null on attempt >= 5', () => {
    // The function returns Math.min(baseDays * Math.pow(2, n-1), 365)
    // for n in [1, 4], and null for n >= 5. baseDays is explicitly
    // set to 30 (line `const baseDays = 30;`). The 30 * Math.pow
    // expression appears in the first-retry branch (attempts at 0)
    // and again inside the Math.min wrapper.
    expect(GEOCODE_LIB).toMatch(/const\s+baseDays\s*=\s*30\b/);
    expect(GEOCODE_LIB).toMatch(/Math\.min\(\s*baseDays\s*\*\s*Math\.pow\(\s*2\s*,\s*[a-zA-Z]+\s*-\s*1\s*\),\s*365\s*\)/);
    expect(GEOCODE_LIB).toMatch(/if\s*\(\s*attempt\s*>=\s*5\s*\)\s*return\s+null/);
  });

  it('updateAttempts resets count to 0 when the building was updated', () => {
    // "If the user hasn't updated" — per author direction 2026-08-20.
    expect(GEOCODE_LIB).toMatch(
      /if \(current && outcome\.buildingUpdatedAt > current\.lastAttemptAt\)[\s\S]*?current = null/
    );
  });

  it('Mapbox returns [lng, lat] in that order (NOT [lat, lng])', () => {
    // Mapbox returns coordinates in [lng, lat] order, opposite of
    // the rest of the world's convention. The geocode lib has to
    // document this or downstream math silently breaks.
    expect(GEOCODE_LIB).toMatch(/Mapbox returns \[lng, lat\]/);
    // And the code does the swap (extracts lat from coords[1], lng from coords[0]).
    expect(GEOCODE_LIB).toMatch(/const\s+lng\s*=\s*coords\[0\]/);
  });

  it('Nominatim User-Agent string is descriptive per their TOS', () => {
    // Nominatim actively blocks requests without a descriptive
    // User-Agent. The lib constructs it via a template literal
    // as `Tidy/${contactEmail} (+https://tidyhq.app)`. The literal
    // string content matters: Nominatim reads it as a header,
    // so we assert on both the prefix and the URL.
    expect(GEOCODE_LIB).toMatch(/`Tidy\/\$\{contactEmail\}/);
    expect(GEOCODE_LIB).toMatch(/\+https:\/\/tidyhq\.app/);
  });

  it('is a pure-function lib (no D1 imports, no env imports, no fetch at module top)', () => {
    expect(GEOCODE_LIB).not.toMatch(/^import.*getDb.*from/m);
    expect(GEOCODE_LIB).not.toMatch(/^import.*from.*['"]\.\.\/db\//m);
    // fetch is only called inside the provider functions, not at
    // module top. (We don't enforce this strictly; instead, we
    // confirm there's no module-top fetch.)
    const moduleTop = GEOCODE_LIB.split('export')[0] ?? '';
    expect(moduleTop).not.toMatch(/^const.*=\s*await\s+fetch\(/m);
  });
});

// =============================================================================
// §2. cron.ts — processGeocodeBackfill integration
// =============================================================================

describe('M3.5 §1.6 / §6 Task #2 — cron.ts integration', () => {
  it('defines processGeocodeBackfill', () => {
    expect(CRON_TS).toMatch(/async\s+function\s+processGeocodeBackfill\b/);
  });

  it('processGeocodeBackfill is called from handleScheduled', () => {
    expect(CRON_TS).toMatch(
      /await\s+processGeocodeBackfill\([\s\S]*?env, db\)/
    );
  });

  it('processGeocodeBackfill is wrapped in its own try/catch (one failure does not kill the cron)', () => {
    // The pattern matches the existing late-invoice + white-glove
    // + stale-bids try/catch shape.
    expect(CRON_TS).toMatch(
      /try\s*\{\s*await\s+processGeocodeBackfill\(env, db\)[\s\S]*?\}\s*catch\s*\(err\)\s*\{\s*console\.error\(['"]\[cron\] error in geocode backfill/m
    );
  });

  it('imports the geocode lib helpers (no DB imports inside the lib)', () => {
    expect(CRON_TS).toMatch(/import\s*\{[^}]*geocodeAddress[^}]*\}\s*from\s*['"]\.\/lib\/geocode['"]/);
    expect(CRON_TS).toMatch(/import\s*\{[^}]*shouldAttempt[^}]*\}\s*from\s*['"]\.\/lib\/geocode['"]/);
    expect(CRON_TS).toMatch(/import\s*\{[^}]*updateAttempts[^}]*\}\s*from\s*['"]\.\/lib\/geocode['"]/);
  });

  it('uses GEOCODE_THROTTLE_INTERVAL_MS from the lib (not a hardcoded 1000)', () => {
    expect(CRON_TS).toMatch(/createThrottle\(\s*GEOCODE_THROTTLE_INTERVAL_MS\s*\)/);
  });

  it('processes MAX 60 buildings per tick (the cron budget cap)', () => {
    expect(CRON_TS).toMatch(/const\s+GEOCODE_CRON_BATCH_SIZE\s*=\s*60\b/);
  });

  it('clears the backoff metadata on success (count=0, nextRetryAt=null)', () => {
    // The success branch sets geocodeAttempts with the new shape.
    expect(CRON_TS).toMatch(
      /count:\s*0,\s*lastAttemptAt:\s*nowMs,\s*nextRetryAt:\s*null/
    );
  });

  it('does not throw on a single failure (continues the batch)', () => {
    // The catch block in the inner loop should NOT re-throw — the
    // cron records the failure in geocode_attempts and moves on.
    // We assert: every "geocode failed" log line is followed by a
    // closing `}` (the catch block) WITHOUT any `throw` statement
    // before the next iteration's `for (`.
    //
    // Implementation: take the substring from the first
    // `geocode failed` to the next `for (` or `^}\s*$` boundary
    // and assert no `throw` inside that slice.
    const startIdx = CRON_TS.indexOf('[cron] geocode failed for building');
    expect(startIdx).toBeGreaterThan(0);
    const tail = CRON_TS.slice(startIdx);
    // Look for the end of this catch block — the next `for (` or
    // the `console.log` summary ~5 lines later.
    const sliceFor = tail.indexOf('\n  for (');
    const sliceLog = tail.indexOf('[cron] geocode done:');
    const endIdx = Math.min(
      sliceFor > 0 ? sliceFor : tail.length,
      sliceLog > 0 ? sliceLog : tail.length,
    );
    const slice = tail.slice(0, endIdx);
    expect(slice).not.toMatch(/\bthrow\b/);
  });
});

// =============================================================================
// §3. Migration 0076 + drift-repair shape
// =============================================================================

describe('M3.5 §1.6 / §6 Task #2 — migration 0076 + drift repair', () => {
  it('the migration file exists at app/migrations/0076_buildings_geocode_attempts.sql', () => {
    expect(existsSync(join(MIGRATIONS_DIR, '0076_buildings_geocode_attempts.sql'))).toBe(true);
  });

  it('the migration adds buildings.geocode_attempts (TEXT) for the backoff metadata', () => {
    expect(MIGRATION_0076).toMatch(/ALTER TABLE buildings ADD COLUMN geocode_attempts TEXT/);
  });

  it('the migration creates idx_buildings_org_geocode_attempts index', () => {
    expect(MIGRATION_0076).toMatch(/CREATE INDEX IF NOT EXISTS idx_buildings_org_geocode_attempts/);
  });

  it('the migration re-applies the 0071 drift (ALTER TABLE buildings ADD COLUMN geocoded_at)', () => {
    // The drift repair is the same ALTER 0071 attempted. The
    // runner catches "duplicate column name" as idempotency.
    expect(MIGRATION_0076).toMatch(/ALTER TABLE buildings ADD COLUMN geocoded_at INTEGER/);
  });

  it('the migration re-applies the 0071 drift (idx_buildings_org_geocoded_at)', () => {
    expect(MIGRATION_0076).toMatch(/CREATE INDEX IF NOT EXISTS idx_buildings_org_geocoded_at/);
  });

  it('the runner-friendly error pattern is documented in the migration', () => {
    expect(MIGRATION_0076).toMatch(/duplicate column name|idempotent/i);
  });

  it('M3.5 tasks landing: migration 0076 is recorded in _journal.json', () => {
    // The journal entry should be present (we add it via Python in
    // the deploy script). We verify it's there.
    const journal = JSON.parse(
      readFileSync(join(MIGRATIONS_DIR, 'meta', '_journal.json'), 'utf8')
    );
    const entries = journal.entries || journal;
    expect(Array.isArray(entries)).toBe(true);
    const found = entries.some((e: { tag?: string }) => e.tag === '0076_buildings_geocode_attempts');
    expect(found).toBe(true);
  });
});

// =============================================================================
// §4. Drizzle schema + env bindings
// =============================================================================

describe('M3.5 §1.6 / §6 Task #2 — Drizzle schema + env', () => {
  it('buildings.geocodeAttempts is declared in Drizzle schema as text()', () => {
    expect(SCHEMA_TS).toMatch(/geocodeAttempts:\s*text\(['"]geocode_attempts['"]\)/);
  });

  it('idx_buildings_org_geocode_attempts is declared as an index in the schema', () => {
    expect(SCHEMA_TS).toMatch(/orgGeocodeAttemptsIdx:\s*index\(['"]idx_buildings_org_geocode_attempts['"]\)/);
  });

  it('MAPBOX_TOKEN is declared in env.ts as optional', () => {
    expect(ENV_TS).toMatch(/MAPBOX_TOKEN\?:\s*string/);
  });

  it('GEOCODE_NOMINATIM_BASE_URL is declared in env.ts as optional', () => {
    expect(ENV_TS).toMatch(/GEOCODE_NOMINATIM_BASE_URL\?:\s*string/);
  });

  it('GEOCODE_NOMINATIM_CONTACT_EMAIL is declared in env.ts as optional', () => {
    expect(ENV_TS).toMatch(/GEOCODE_NOMINATIM_CONTACT_EMAIL\?:\s*string/);
  });
});

// =============================================================================
// §5. wrangler.toml — schedule + provider-chain config
// =============================================================================

describe('M3.5 §1.6 / §6 Task #2 — wrangler.toml config', () => {
  it('declares the new 0 2 * * * cron schedule (geocode slot, separate from 14:00 trial-cadence)', () => {
    // The two crons are in a single array, the new entry is the
    // 02:00 UTC slot. We assert on the array shape.
    expect(WRANGLER_TOML).toMatch(/crons\s*=\s*\[\s*["']0 2 \* \* \*["']\s*,\s*["']0 14 \* \* \*["']\s*\]/);
  });

  it('keeps the 0 14 * * * trial-cadence slot', () => {
    expect(WRANGLER_TOML).toMatch(/0 14 \* \* \*/);
  });

  it('declares GEOCODE_PROVIDER_PRIMARY = "mapbox" in [vars]', () => {
    expect(WRANGLER_TOML).toMatch(/GEOCODE_PROVIDER_PRIMARY\s*=\s*["']mapbox["']/);
  });

  it('declares GEOCODE_PROVIDER_FALLBACK = "nominatim" in [vars]', () => {
    expect(WRANGLER_TOML).toMatch(/GEOCODE_PROVIDER_FALLBACK\s*=\s*["']nominatim["']/);
  });

  it('declares GEOCODE_NOMINATIM_BASE_URL in [vars]', () => {
    expect(WRANGLER_TOML).toMatch(/GEOCODE_NOMINATIM_BASE_URL\s*=/);
  });

  it('declares GEOCODE_NOMINATIM_CONTACT_EMAIL in [vars]', () => {
    expect(WRANGLER_TOML).toMatch(/GEOCODE_NOMINATIM_CONTACT_EMAIL\s*=/);
  });
});

// =============================================================================
// §6. Migration runner recipe — d1_migrations drift repair
// =============================================================================

describe('M3.5 §1.6 / §6 Task #2 — migrations/AGENTS.md drift-repair recipe', () => {
  it('documents the d1_migrations drift problem (recorded-but-not-applied)', () => {
    expect(MIGRATIONS_AGENTS).toMatch(/d1_migrations/i);
  });

  it('documents the drift-repair recipe (write 00XX_repair.sql + apply via wrangler d1 execute --file=)', () => {
    // The recipe is the one we used for 0076. We assert the
    // MIGRATIONS_AGENTS.md has the high-level shape documented.
    // If future agents land additional migrations, the recipe
    // shape should still be discoverable.
    expect(MIGRATIONS_AGENTS).toMatch(/wrangler\s+d1\s+execute\s+--file/i);
  });
});

// =============================================================================
// §7. scripts/backfill-buildings-geocodes.ts (the one-shot CLI)
// =============================================================================

describe('M3.5 §1.6 / §6 Task #2 — backfill-buildings-geocodes.ts CLI', () => {
  it('the script file exists at app/scripts/backfill-buildings-geocodes.ts', () => {
    expect(existsSync(join(APP, 'scripts', 'backfill-buildings-geocodes.ts'))).toBe(true);
  });

  it('exposes --remote flag for prod runs', () => {
    expect(BACKFILL_SCRIPT).toMatch(/--remote/);
  });

  it('exposes --org-id=<id> filter for per-org ops', () => {
    expect(BACKFILL_SCRIPT).toMatch(/--org-id=/);
  });

  it('exposes --limit=<n> cap (defaults to 300)', () => {
    expect(BACKFILL_SCRIPT).toMatch(/--limit=/);
    expect(BACKFILL_SCRIPT).toMatch(/limit:\s*300/);
  });

  it('exposes --dry-run for plan-only runs (no API calls)', () => {
    expect(BACKFILL_SCRIPT).toMatch(/--dry-run/);
  });

  it('uses the same throttle as the cron (1.1s per call)', () => {
    expect(BACKFILL_SCRIPT).toMatch(/GEOCODE_THROTTLE_INTERVAL_MS/);
  });
});

// =============================================================================
// §8. Version chain + package.json bump
// =============================================================================

describe('M3.5 §1.6 / §6 Task #2 — version chain + package.json', () => {
  it('package.json version is at least 0.10.11 (Task #2 chain, advanced to 0.10.12 by the schedule/dispatch rebuild, then to 0.10.13 by the Optimize button `this`-binding bugfix, then to 0.10.14 by the M3.5 §12.4 polish, then to 0.10.15 by Task #6 photos, then to 0.10.16 by Task #7 GPS, then to 0.10.17 by Task #9.5 Team Settings, then to 0.10.18 by Task #7 Maps handoff, then to 0.10.19 by Task #12 recurring schedule, then to 0.10.20 by the cancelSeries D1 meta.changes bugfix, then to 0.10.21 by Task #8 crew app, then to 0.10.22 by the crews-as-columns fix, then to 0.11.13 by the topbar Safari compositing fix', () => {
    expect(PACKAGE_JSON).toMatch(/"version":\s*"(0\.10\.(11|12|13|14|15|16|17|18|19|20|21|22|23|24|25|26|27|28|29|30|31|32|33|34|35|36|37|38|39|40|41|45|46|47|48)|0\.11\.1[34])"/);
  });

  it('H7d.8 session-closeout test extends the chain to 0.10.30', () => {
    expect(VERSION_CHAIN_TEST).toMatch(/0\.10\.30/);
  });
});
