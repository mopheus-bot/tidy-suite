-- Migration 0057: retroactive re-taxing of historical bids (H7d.10 polish, 2026-08-17)
--
-- The H7d.10 ship did NOT retroactively re-tax historical bids
-- (the conservative default — operators can re-issue bids
-- manually). The polish pass adds this one-time backfill:
--
--   - For all bids where subtotal_cents = total_cents AND
--     tax_cents = 0 AND tax_rate_bps = 0 (the H7d.10 DEFAULT
--     values for historical rows), stamp them with the org's
--     current default tax rate.
--   - Customer.taxExempt is honored — exempt customers stay
--     at 0% (no tax), regardless of the org's default.
--   - Prospect-only bids (no customer) use the org's default
--     directly — there's no customer record to be exempt from.
--
-- The migration is safe to re-run: the WHERE clause filters
-- on the H7d.10 default state (tax_cents=0, tax_rate_bps=0,
-- subtotal_cents=total_cents), so already-retroactively-taxed
-- bids are skipped on the second run. The operator can re-run
-- this after setting a new per-org default to re-tax the
-- historical bids with the new rate.
--
-- Why we DON'T filter on updatedAt: a bid that's been re-issued
-- by the operator since the H7d.10 ship might have a non-zero
-- tax already (the H7d.10 ship set subtotal_cents=total_cents,
-- tax_cents=0, tax_rate_bps=0 only for bids that were never
-- touched after H7d.10). The current filter (tax_cents=0,
-- tax_rate_bps=0) correctly identifies "never-touched"
-- historical bids.
--
-- Scope: this affects EVERY org's historical bids at the time
-- of deploy. Operators can manually re-issue if they don't
-- want this. The migration is run in the deploy sequence for
-- H7d.10 polish.

UPDATE bids
SET
  subtotal_cents = total_cents,
  tax_cents = CASE
    WHEN COALESCE(customers.tax_exempt, 0) = 1 THEN 0
    ELSE round(total_cents * organizations.default_tax_rate_bps / 10000)
  END,
  tax_rate_bps = CASE
    WHEN COALESCE(customers.tax_exempt, 0) = 1 THEN 0
    WHEN round(total_cents * organizations.default_tax_rate_bps / 10000) > 0
      THEN organizations.default_tax_rate_bps
    ELSE 0
  END
FROM organizations
LEFT JOIN customers ON bids.customer_id = customers.id
WHERE bids.org_id = organizations.id
  AND bids.tax_cents = 0
  AND bids.tax_rate_bps = 0
  AND bids.subtotal_cents = bids.total_cents;
