-- Migration uses ALTER TABLE statements (no CREATE).
-- Idempotent: the runner script (scripts/idempotent-migrate.ts)
-- handles ALTER idempotency by catching "duplicate column name"
-- errors and treating them as success.

-- Migration 0031: Add `notes` column to `bids` for chat pre-fill
-- (2026-08-13).
--
-- The chat's "Anything else?" question captures operator notes.
-- Previously the chat bundled them into `cover_subtitle` (the
-- customer-facing PDF cover copy) so the workspace had no place
-- to surface them. With the workspace's pre-fill from
-- `?from=<bid_id>` (commit 2e78f42), the chat's notes need their
-- own home on the bid row so the workspace's separate "Notes
-- (internal)" textarea can pre-fill from them.
--
-- `cover_subtitle` stays as the customer-facing line; `notes` is
-- the internal notes textarea. Chat commits now write:
--   cover_subtitle = "Add-ons: <labels>."  (or null)
--   notes          = <operator notes>          (or null)
--
-- 2000 chars matches the workspace's maxlength on the notes
-- textarea (app/src/routes/app-bid-workspace.ts:353).

ALTER TABLE `bids` ADD COLUMN `notes` text;
