-- Migration uses ALTER TABLE statements (no CREATE).
-- Idempotent: the runner script (scripts/idempotent-migrate.ts)
-- handles ALTER idempotency by catching "duplicate column name"
-- errors and treating them as success.

-- Building GPS coordinates.
--
-- The geofence check is Haversine distance from the building's
-- (lat, lng) to the crew's clock-in GPS. Both columns are nullable:
--   Existing buildings (created) have null lat/lng;
--     the geofence check is skipped for them (geofencePass = null,
--     "geofence not configured").
--   - The office can fill them in via /app/buildings/:id. Manual
--     Entry; auto-geocoding is a polish.
--
-- REAL type for sub-meter accuracy. The Haversine implementation in
-- src/lib/geo.ts treats these as decimal degrees.
--
-- Range: lat ∈ [-90, 90], lng ∈ [-180, 180]. App-layer validation.
--
-- Hand-written 2026-08-11.

ALTER TABLE buildings ADD COLUMN lat REAL;
ALTER TABLE buildings ADD COLUMN lng REAL;
