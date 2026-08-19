-- Migration uses ALTER TABLE statements (no CREATE).
-- Idempotent: the runner script (scripts/idempotent-migrate.ts)
-- handles ALTER idempotency by catching "duplicate column name"
-- errors and treating them as success.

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
-- Why this is a 2-step UPDATE with correlated subqueries
-- (not one big UPDATE...FROM...JOIN):
--   D1's SQLite dialect raised "no such column: bids.customer_id"
--   on the initial combined statement. The error is misleading
--   (the column exists); D1's parser doesn't handle the
--   UPDATE...FROM...LEFT JOIN pattern with table-qualified SET
--   targets. Splitting into 2 statements (UPDATE-with-WHERE-EXISTS
--   + UPDATE-with-WHERE-NOT-EXISTS) sidesteps the issue and
--   avoids the D1 "not authorized" error on CREATE TEMP TABLE
--   in a migration context.
--
-- Step 1: re-tax bids for tax-EXEMPT customers. Set tax=0
-- explicitly (the org default doesn't apply). The WHERE
-- EXISTS subquery filters to bids with a customer whose
-- tax_exempt=1.
UPDATE bids
SET subtotal_cents = total_cents,
    tax_cents = 0,
    tax_rate_bps = 0
WHERE bids.tax_cents = 0
  AND bids.tax_rate_bps = 0
  AND bids.subtotal_cents = bids.total_cents
  AND EXISTS (
    SELECT 1 FROM customers
    WHERE customers.id = bids.customer_id
      AND customers.tax_exempt = 1
  );

-- Step 2: re-tax the remaining bids (no customer, OR customer
-- without tax_exempt=1) using the org's default tax rate.
-- The subquery reads the org's default + returns 0 if NULL.
-- We only update rows where the computed tax is > 0
-- (avoids spurious 0% rows when the org's default is 0).
UPDATE bids
SET subtotal_cents = total_cents,
    tax_cents = round(
      bids.total_cents
      * COALESCE(
          (SELECT default_tax_rate_bps FROM organizations WHERE organizations.id = bids.org_id),
          0
        )
      / 10000
    ),
    tax_rate_bps = COALESCE(
      (SELECT default_tax_rate_bps FROM organizations WHERE organizations.id = bids.org_id),
      0
    )
WHERE bids.tax_cents = 0
  AND bids.tax_rate_bps = 0
  AND bids.subtotal_cents = bids.total_cents
  AND NOT EXISTS (
    SELECT 1 FROM customers
    WHERE customers.id = bids.customer_id
      AND customers.tax_exempt = 1
  )
  AND COALESCE(
    (SELECT default_tax_rate_bps FROM organizations WHERE organizations.id = bids.org_id),
    0
  ) > 0;
