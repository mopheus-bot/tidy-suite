-- Migration 0055: bid tax model (H7d.10 — competitive parity with BidGuru/ZenMaid)
--
-- Per DB-HARDEN.md §7.15 (H7d.10, locked 2026-08-16):
--   Bids currently only carry `total_cents`. The proposal PDF + the
--   customer portal bid detail page show a single grand total. Bidders
--   need the subtotal + tax + total breakdown to be competitive with
--   BidGuru / ZenMaid, which both show tax on the proposal (not just
--   on the invoice).
--
-- This migration adds the three columns the bid needs to carry the
-- breakdown end-to-end (stamped at bid create time, recomputed on
-- line-item edit, displayed on PDF + portal + operator popup):
--
--   bids.subtotal_cents    INTEGER NOT NULL DEFAULT 0
--     Sum of line item totals. Mirror of `invoices.subtotal_cents`.
--   bids.tax_cents         INTEGER NOT NULL DEFAULT 0
--     `subtotal * tax_rate_bps / 10000`, rounded to nearest cent.
--   bids.tax_rate_bps      INTEGER NOT NULL DEFAULT 0
--     Basis points (e.g. 825 = 8.25%). Stored on the bid so the bid
--     is self-contained — changing the org's default later doesn't
--     rewrite history, and an operator can override per-bid (e.g.
--     0% for a tax-exempt customer).
--
-- Per-org default tax rate lives on `organizations.default_tax_rate_bps`.
-- The bid generator copies the org's default onto the bid at create
-- time. The bid is the source of truth from then on.
--
-- Backfill: the DEFAULT 0 covers every existing row.
--   - subtotal_cents = 0 (we don't back-derive; historical bids keep
--     `total_cents` as the single number they had).
--   - tax_cents = 0 (no tax on historical bids).
--   - tax_rate_bps = 0 (no tax rate stored on historical bids).
-- This means existing bids render without a tax line (the "old" PDF
-- / portal behavior). Operators can re-issue a bid to populate the
-- breakdown. No retroactive re-taxing of historical bids — that's
-- explicitly out of scope for H7d.10 (deferred to a follow-up pass).

ALTER TABLE bids
  ADD COLUMN subtotal_cents   INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN tax_cents        INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN tax_rate_bps     INTEGER NOT NULL DEFAULT 0;

ALTER TABLE organizations
  ADD COLUMN default_tax_rate_bps INTEGER NOT NULL DEFAULT 0;
