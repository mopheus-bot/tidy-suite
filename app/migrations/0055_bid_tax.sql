-- Migration uses ALTER TABLE statements (no CREATE).
-- Idempotent: the runner script (scripts/idempotent-migrate.ts)
-- handles ALTER idempotency by catching "duplicate column name"
-- errors and treating them as success.

-- Migration 0055: bid tax model (H7d.10 — competitive parity with BidGuru/ZenMaid)
--
-- Per DB-HARDEN.md §7.15 (H7d.10, locked 2026-08-16):
--   Bids currently only carry `total_cents`. The proposal PDF +
--   the customer portal bid detail page show a single grand
--   total. Bidders need the subtotal + tax + total breakdown
--   to be competitive with BidGuru / ZenMaid, which both show
--   tax on the proposal (not just on the invoice).
--
-- This migration adds the three columns the bid needs to
-- carry the breakdown end-to-end (stamped at bid create time,
-- recomputed on line-item edit, displayed on PDF + portal +
-- operator popup):
--
--   bids.subtotal_cents    INTEGER NOT NULL DEFAULT 0
--     Sum of line item totals. Mirror of `invoices.subtotal_cents`.
--   bids.tax_cents         INTEGER NOT NULL DEFAULT 0
--     `subtotal * tax_rate_bps / 10000`, rounded to nearest cent.
--   bids.tax_rate_bps      INTEGER NOT NULL DEFAULT 0
--     Basis points (e.g. 825 = 8.25%). Copied from
--     `organizations.default_tax_rate_bps` at create time.
--
-- Plus the per-org default tax rate on `organizations`.
--
-- Backfill: the DEFAULT 0 covers every existing row.
--   - subtotal_cents = 0 (we don't back-derive; historical bids
--     keep `total_cents` as the single number they had).
--   - tax_cents = 0 (no tax on historical bids).
--   - tax_rate_bps = 0 (no tax rate stored on historical bids).
-- This means existing bids render without a tax line. Operators
-- can re-issue a bid to populate the breakdown. No retroactive
-- re-taxing of historical bids — that's the polish pass
-- migration 0057 (a separate one-time UPDATE).
--
-- Why 5 separate ALTERs instead of one big ALTER TABLE with
-- multiple ADD COLUMNs: SQLite (and D1's SQLite dialect) does
-- NOT support `ALTER TABLE ... ADD COLUMN a, ADD COLUMN b`
-- as a single statement. Each ADD COLUMN must be its own
-- statement. The original 0055 used the multi-column form
-- and the wrangler apply failed with a "near ','" syntax
-- error at offset 110 (the first comma). Split + retry.

ALTER TABLE bids
  ADD COLUMN subtotal_cents INTEGER NOT NULL DEFAULT 0;

ALTER TABLE bids
  ADD COLUMN tax_cents INTEGER NOT NULL DEFAULT 0;

ALTER TABLE bids
  ADD COLUMN tax_rate_bps INTEGER NOT NULL DEFAULT 0;

ALTER TABLE organizations
  ADD COLUMN default_tax_rate_bps INTEGER NOT NULL DEFAULT 0;
