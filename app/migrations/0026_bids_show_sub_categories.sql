-- Migration uses ALTER TABLE statements (no CREATE).
-- Idempotent: the runner script (scripts/idempotent-migrate.ts)
-- handles ALTER idempotency by catching "duplicate column name"
-- errors and treating them as success.

-- Per-bid toggle for which sub-categories render in the proposal PDF.
-- v3 redesign (2026-08-11): the line-item sub-line can include
-- count · sqft · hours · rate. Operators want to hide some for
-- cleaner proposals (e.g. hide the count if a building only has
-- one of each room type; hide the rate if it's a flat-fee quote).
--
-- Stored as a JSON array text column. Allowed values: 'count',
-- 'sqft', 'hours', 'rate'. Order is preserved. NULL means "use
-- the default = all four" (backwards compatible with the v3
-- renderer).
--
-- Example: '["count","sqft","hours","rate"]' (all on)
--           '["count","rate"]' (only count + rate, hides sqft + hours)

ALTER TABLE bids ADD COLUMN show_sub_categories TEXT;
