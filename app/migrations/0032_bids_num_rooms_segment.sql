-- Migration uses ALTER TABLE statements (no CREATE).
-- Idempotent: the runner script (scripts/idempotent-migrate.ts)
-- handles ALTER idempotency by catching "duplicate column name"
-- errors and treating them as success.

-- Migration 0032: Add `num_rooms` + `segment` columns to `bids` for
-- chat pre-fill (2026-08-13).
--
-- The chat's steps 5 (numRooms) and 6 (segment) were captured into
-- chat_sessions.answers_json but never written to the bid row on
-- commit, so the workspace's pre-fill from `?from=<bid_id>` had no
-- source for them. The workspace's main form also didn't have UI
-- for them — they lived on the buildings table only.
--
-- This migration adds the columns to bids. When the chat picks an
-- existing building, we still write numRooms/segment from the
-- chat's answers to the bid (the chat's intent is to set the bid's
-- scope, even if the source building has different values). When
-- the chat doesn't pick a building, the answers become the bid's
-- defaults that the workspace can edit.
--
-- segment is a text column with values constrained to
-- 'commercial' | 'residential' at the application layer
-- (chat's coerce step + workspace radio). DB-level enforcement
-- of the enum is in migration 0033 — a BEFORE INSERT/UPDATE
-- TRIGGER that aborts writes outside the allowed set. We
-- can't add a literal CHECK constraint without a full table
-- rebuild (which would re-coordinate FK references in
-- bid_line_items / bid_attachments / bid_followups), so the
-- trigger is the safer enforcement path.
--
-- Migration 0031 (2026-08-13) added `notes`; this is the second
-- field the chat captures that needs to survive into the bid.

ALTER TABLE `bids` ADD COLUMN `num_rooms` integer;
--> statement-breakpoint
ALTER TABLE `bids` ADD COLUMN `segment` text;
