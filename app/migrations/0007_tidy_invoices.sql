-- Migration uses ALTER TABLE statements (no CREATE).
-- Idempotent: the runner script (scripts/idempotent-migrate.ts)
-- handles ALTER idempotency by catching "duplicate column name"
-- errors and treating them as success.

-- Migration 0007: week 9 invoicing engine
--
-- The original invoices table (migration 0004) was a thin shell — the
-- operator's UI needs two more columns that the schema forgot:
--
--   notes (text, nullable)        — free-form note shown on the PDF
--                                   ("Net 30", "Thanks for the Q3 work",
--                                   etc.). Capped at 2000 chars in the API.
--   pdf_r2_key (text, nullable)   — pointer to the generated PDF in R2.
--                                   Same pattern as `bids.pdf_r2_key`.
--
-- No index changes; we already index (org_id, status) and (org_id, due_date)
-- which cover the invoice list queries.

ALTER TABLE invoices ADD COLUMN notes TEXT;
ALTER TABLE invoices ADD COLUMN pdf_r2_key TEXT;
