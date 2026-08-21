-- Migration uses ALTER TABLE statements (no CREATE).
-- Idempotent: the runner script (scripts/idempotent-migrate.ts)
-- handles ALTER idempotency by catching "duplicate column name"
-- errors and treating them as success.

-- M3 (archive/V2-M3-SCHEDULING-TIMEKEEPING.md) — per-building geofence radius.
--
-- Default 200m covers a typical commercial building footprint.
-- Office sets per-building in /app/buildings/:id; range enforced
-- at the app layer (50m–1000m; 0 = geofence disabled).
--
-- The geofence check is Haversine distance from the building's
-- stored lat/lng to the crew's clock-in GPS. Buildings don't
-- have lat/lng columns today — we use the address's geocoded
-- lat/lng stored separately in the buildings row (added as part
-- of the M3 building-edit form; see app/src/routes/app-buildings.ts).
--
-- Hand-written 2026-08-11.

ALTER TABLE buildings ADD COLUMN geofence_radius_m INTEGER NOT NULL DEFAULT 200;
