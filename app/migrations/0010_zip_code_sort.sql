-- Migration 0010: Address sort by ZIP code (v0.8, week 10+)
--
-- The customers and buildings tables store addresses as a single free-form
-- text column (e.g. "1500 Broadway, NYC, NY 10001"). Sorting on the full
-- address string is not very useful for route planning or territory
-- management — operators want to group by neighborhood.
--
-- This migration adds a `zip_code` column to both tables and backfills
-- it from existing addresses. Future writes also populate it via
-- extractZip() in src/lib/zip.ts so the column stays in sync.
--
-- The column is nullable — addresses without an extractable zip sort to
-- the end in DESC, the start in ASC (SQLite's default null ordering).
--
-- Backfill strategy: use GLOB to detect 5-digit runs at the end of the
-- address string. Two patterns:
--   1. ZIP+4 (12345-6789) — capture the first 5 digits
--   2. Plain 5-digit zip (10001) — capture as-is
-- Anything else stays NULL.

ALTER TABLE `customers` ADD `zip_code` text;
ALTER TABLE `buildings` ADD `zip_code` text;

-- Backfill customers. The CASE picks the first matching pattern. The
-- length() + substr() trick extracts the right 5 chars from the end.
UPDATE `customers`
SET `zip_code` = CASE
  WHEN `address` GLOB '*[0-9][0-9][0-9][0-9][0-9]-[0-9][0-9][0-9][0-9]'
    THEN substr(`address`, length(`address`) - 9, 5)
  WHEN `address` GLOB '*[0-9][0-9][0-9][0-9][0-9]'
    THEN substr(`address`, length(`address`) - 4, 5)
  ELSE NULL
END
WHERE `address` IS NOT NULL;

-- Backfill buildings (same logic).
UPDATE `buildings`
SET `zip_code` = CASE
  WHEN `address` GLOB '*[0-9][0-9][0-9][0-9][0-9]-[0-9][0-9][0-9][0-9]'
    THEN substr(`address`, length(`address`) - 9, 5)
  WHEN `address` GLOB '*[0-9][0-9][0-9][0-9][0-9]'
    THEN substr(`address`, length(`address`) - 4, 5)
  ELSE NULL
END
WHERE `address` IS NOT NULL;

CREATE INDEX `customers_zip_idx` ON `customers` (`org_id`, `zip_code`);
CREATE INDEX `buildings_zip_idx` ON `buildings` (`org_id`, `zip_code`);
