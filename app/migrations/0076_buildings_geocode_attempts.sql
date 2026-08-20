-- Migration 0076: buildings.geocode_attempts (JSON backoff metadata)
--                  + 0071 drift repair (geocoded_at column + index)
--                  (M3.5 field-ops Task #2, shipped 2026-08-20)
--
-- Per M3.5-FIELD-OPS.md §3.3 (buildings.geocode_attempts) + §6 Task #2
-- (geocode backfill cron), this migration:
--
--   1. Adds `buildings.geocode_attempts` (TEXT, JSON shape) for the
--      retry-cadence metadata. The shape:
--        { count: number, lastAttemptAt: number, nextRetryAt: number|null,
--          provider: 'mapbox'|'nominatim'|null, lastError?: string }
--      The cadence is 30/60/120/240/365 days then stops (5 retries,
--      ~2.25 years total). If the operator edits the building
--      (updatedAt advances), the counter resets (a fresh address
--      usually fixes the failure).
--
--   2. Adds `idx_buildings_org_geocode_attempts` (org, column) so
--      the cron's query "WHERE json_extract(geocode_attempts,
--      '$.nextRetryAt') <= ?" stays fast.
--
--   3. REPAIRS the 0071 drift: migration 0071_buildings_geocoded_at.sql
--      was recorded in d1_migrations but the ALTER TABLE never
--      actually landed on prod (per verification 2026-08-20:
--      `SELECT sql FROM sqlite_master WHERE name='buildings'`
--      shows no geocoded_at column). This migration re-applies
--      the column add + the index creation. D1 doesn't support
--      `ALTER TABLE ADD COLUMN IF NOT EXISTS`, but the runner
--      catches "duplicate column name" as an idempotency violation
--      (= success). On a DB where 0071 actually applied (a greenfield
--      dev DB), the ALTER no-ops cleanly.
--
-- Why hand-written (not `pnpm db:generate`):
--   The Drizzle schema in src/db/schema.ts declares the column +
--   index forward-compatibly; a re-run of `pnpm db:generate` would
--   produce a near-identical migration. Hand-written because the
--   drift-repair pattern is non-trivial and benefits from being
--   documented in-line.

-- (1) The drift repair — run first so the cron's query can refer to
-- geocoded_at. The order inside a transaction doesn't matter for
-- D1 (single-statement migrations are implicitly atomic), but the
-- "repair then add" order reads better.

-- 1a. Repair the geocoded_at column.
ALTER TABLE buildings ADD COLUMN geocoded_at INTEGER;
-- 1b. Repair the geocoded_at index.
CREATE INDEX IF NOT EXISTS idx_buildings_org_geocoded_at
  ON buildings (org_id, geocoded_at);
-- Both statements may throw "duplicate column name" /
-- "index X already exists" on a DB where 0071 actually applied.
-- The idempotent runner classifies those as success (see
-- scripts/idempotent-migrate.ts IDEMPOTENT_ERROR_PATTERNS).

-- (2) The new backoff-metadata column. JSON-shaped so the schema
-- can evolve without migrations.

ALTER TABLE buildings ADD COLUMN geocode_attempts TEXT;
-- geocode_attempts is the backoff metadata for the geocode cron.
-- NULL = never attempted OR a previous success cleared it.
-- After a failure: { count, lastAttemptAt, nextRetryAt, provider, lastError }.

CREATE INDEX IF NOT EXISTS idx_buildings_org_geocode_attempts
  ON buildings (org_id, geocode_attempts);
-- The cron's per-org scoping + the JSON column for the
-- "nextRetryAt <= now" filter.
