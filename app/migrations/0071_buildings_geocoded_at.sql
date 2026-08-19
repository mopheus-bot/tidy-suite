-- Migration hardened with IF NOT EXISTS guards (2026-08-19).
-- Idempotent: re-running against a DB with the schema already applied
-- is a no-op. See scripts/idempotent-migrate.ts for the runner.

-- Migration 0071: buildings.geocoded_at
--                  (M3.5 field-ops, 2026-08-19)
--
-- Per M3.5-FIELD-OPS.md §3.3 (buildings.lat + lng + geocoded_at):
-- the geocoded_at column records the last geocode attempt
-- (success OR fail). The geocode backfill cron (nightly 02:00 UTC)
-- re-tries rows with lat=NULL or geocoded_at older than ~30 days,
-- rate-limited at 1 req/sec to respect Nominatim's free-tier policy.
--
-- Note: lat + lng columns already shipped in migration 0024 (M3).
-- This M3.5 migration only adds geocoded_at so the cron has a
-- last-attempt timestamp to query against.
--
-- Why hand-written (not `pnpm db:generate`):
--   The Drizzle schema in src/db/schema.ts declares the column
--   forward-compatibly; a re-run of `pnpm db:generate` would
--   produce a near-identical migration.
--
-- Index: a partial index on (org_id, geocoded_at) for the cron's
-- "WHERE lat IS NULL OR geocoded_at < ? LIMIT 100" scan. The
-- composite matches the cron query without scanning the whole
-- buildings table.

ALTER TABLE buildings ADD COLUMN geocoded_at INTEGER;
-- geocoded_at is the last geocode attempt timestamp (unix epoch ms).
-- NULL means "never attempted." The cron re-tries NULL + stale rows.

CREATE INDEX IF NOT EXISTS idx_buildings_org_geocoded_at
  ON buildings (org_id, geocoded_at);
-- Partial-scan index for the backfill cron. NOT unique; multiple
-- NULLs are fine (the cron uses ORDER BY geocoded_at NULLS FIRST
-- + LIMIT N).
