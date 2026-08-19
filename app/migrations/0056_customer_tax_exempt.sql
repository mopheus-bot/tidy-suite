-- Migration uses ALTER TABLE statements (no CREATE).
-- Idempotent: the runner script (scripts/idempotent-migrate.ts)
-- handles ALTER idempotency by catching "duplicate column name"
-- errors and treating them as success.

-- Migration 0056: per-customer tax exemption (H7d.10 polish, 2026-08-17)
--
-- Per DB-HARDEN.md §7.15 H7d.10 polish pass:
--   The H7d.10 ship included a per-org default tax rate
--   (organizations.default_tax_rate_bps) + a per-bid tax rate
--   override (Quick Edit). The remaining polish item: a
--   per-customer stored exemption for tax-exempt customers
--   (e.g. nonprofits, government agencies, resale
--   certificate holders).
--
-- When a bid is created for a customer with taxExempt=1, the
-- bid's tax_rate_bps is forced to 0 regardless of the org's
-- default. The bid is the source of truth — stamping 0 at
-- create time is consistent with how the H7d.10 base flow
-- works.
--
-- The operator can still override per-bid via Quick Edit (a
-- tax-exempt customer who later provides a certificate is
-- just a 0→X% change in Quick Edit). The reverse is also
-- true: a non-exempt customer who becomes exempt requires
-- re-issuing the bid, not flipping a flag — the bid carries
-- its own rate.
--
-- Backfill: DEFAULT 0 covers every existing row. No customer
-- is implicitly tax-exempt.
--
-- Stored as INTEGER 0/1 (the existing portalAccessEnabled
-- pattern). The Drizzle schema uses `mode: 'boolean'` so the
-- app code reads/writes it as a real boolean.

ALTER TABLE customers
  ADD COLUMN tax_exempt INTEGER NOT NULL DEFAULT 0;
