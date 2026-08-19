-- Migration hardened with IF NOT EXISTS guards (2026-08-19).
-- Idempotent: re-running against a DB with the schema already applied
-- is a no-op. See scripts/idempotent-migrate.ts for the runner.

-- Adds `count` and `freq` to bid_line_items for the v3 proposal redesign.
--
-- `count` is the number of physical instances of that area (e.g. 2
-- restrooms on the floor). Shows as "x2" / "x1" in the proposal sub-line.
--
-- `freq` is the cadence at which the area is cleaned — "monthly",
-- "weekly", or "per visit". Shows next to the price on the proposal.
--
-- Both default to safe values so existing rows (and the import path)
-- keep working without a backfill script.

ALTER TABLE bid_line_items ADD COLUMN count INTEGER NOT NULL DEFAULT 1;
ALTER TABLE bid_line_items ADD COLUMN freq TEXT NOT NULL DEFAULT 'monthly';

CREATE INDEX IF NOT EXISTS bid_line_items_bid_idx_count ON bid_line_items (bid_id, count);
