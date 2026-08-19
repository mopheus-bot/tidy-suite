-- Migration hardened with IF NOT EXISTS guards (2026-08-19).
-- Idempotent: re-running against a DB with the schema already applied
-- is a no-op. See scripts/idempotent-migrate.ts for the runner.

-- Migration 0041: schedule_entries.contract_id FK (v2 M1 PR4, 2026-08-15)
--
-- Per V2-M1.md §5.3 (locked 2026-08-14): the existing
-- schedule_entries.contract_id column is TEXT without a FK. Per
-- the docstring on the schema (line 1276 in src/db/schema.ts):
--
--   "FK to contracts (M1). String for now, FK added later."
--
-- This migration lands the FK. SQLite doesn't support ADDing a
-- FK constraint to an existing column, so the standard pattern
-- is rename → add → copy → drop:
--
--   1. Rename the existing column to *_old (preserves data)
--   2. Add a new column with the FK constraint
--   3. UPDATE from *_old → new (handles existing rows)
--   4. DROP *_old
--   5. Add an index on the new column
--
-- The new column uses ON DELETE SET NULL (per the doc's
-- recommendation). When a contract is deleted, the schedule
-- entries that referenced it stay — they just have contract_id
-- = NULL. The dispatch UI then shows the schedule entry
-- without a contract link.
--
-- === Pre-state check ===
-- Before this migration, the column is just TEXT (no FK). After,
-- it's TEXT with a FK to contracts(id) ON DELETE SET NULL.
-- Existing rows with non-NULL contract_id get the FK applied
-- (the contracts table is empty on a fresh PR4 deploy, so all
-- existing contract_id values are NULL — no FK violation).
--
-- If a future migration backfills contracts for existing won
-- bids, the schedule_entries.contract_id backfill would need a
-- JOIN to the backfilled contracts table. That's a separate
-- concern, not part of PR4.1.
--
-- Index: idx_schedule_entries_contract on (contract_id). The
-- per-contract schedule list (the contract detail popup's
-- "this week's visits" section) reads with
--   WHERE contract_id = ? AND start_at BETWEEN ? AND ?
-- so a (contract_id, start_at) composite would be ideal — but
-- the existing (org_id, start_at) index from migration 0007
-- already covers the per-day view; the FK index is enough for
-- the per-contract lookup.

ALTER TABLE schedule_entries RENAME COLUMN contract_id TO contract_id_old;
ALTER TABLE schedule_entries ADD COLUMN contract_id TEXT REFERENCES contracts(id) ON DELETE SET NULL;
UPDATE schedule_entries SET contract_id = contract_id_old WHERE contract_id_old IS NOT NULL;
ALTER TABLE schedule_entries DROP COLUMN contract_id_old;
CREATE INDEX IF NOT EXISTS idx_schedule_entries_contract ON schedule_entries (contract_id);
