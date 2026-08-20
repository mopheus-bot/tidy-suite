-- M3.5 §12.4 polish (2026-08-20) — add range_days column to
-- route_optimizations for multi-day optimization audit tracking.
--
-- Single-day optimizes (the /optimize endpoint) write
-- range_days=1 (the column default). Multi-day optimizes (the
-- new /optimize/range endpoint) write range_days = the window
-- size (1..7, capped at RANGE_MAX_DAYS).
--
-- The revert endpoint queries WHERE range_days = N for the
-- matching crew+fromDate to find the audit row that needs to
-- be restored.
--
-- The orgCrewRangeIdx index supports the (org_id, crew_id,
-- for_date, range_days) lookup that revert uses.
--
-- ALTER TABLE is fine — the column has a DEFAULT of 1 so
-- existing rows are populated without backfill.

ALTER TABLE route_optimizations ADD COLUMN range_days INTEGER NOT NULL DEFAULT 1;
CREATE INDEX IF NOT EXISTS idx_route_optimizations_org_crew_range ON route_optimizations (org_id, crew_id, for_date, range_days);
