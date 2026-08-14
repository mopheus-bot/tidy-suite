-- Migration 0033: Enforce bids.segment enum at the DB layer (2026-08-13)
--
-- Background: the chat's commitChatToBid silently coerced any
-- unexpected segment value to null (commit 0db47ca). To make
-- the DB the last line of defense — so a future caller can't
-- slip a third value past the chat's front-end validation or
-- the workspace's radio — this migration installs two TRIGGERS
-- that abort any INSERT or UPDATE on `bids` with a segment
-- value outside the allowed set.
--
-- Why a TRIGGER and not a literal CHECK constraint: SQLite
-- doesn't support adding a CHECK to an existing column without
-- a full table rebuild (CREATE bids_new, INSERT SELECT, DROP
-- bids, RENAME bids_new to bids), and that rebuild would force
-- us to re-coordinate the FK references in bid_line_items,
-- bid_attachments, and bid_followups. A TRIGGER gives the same
-- write-rejection guarantee with much less risk on a production
-- table — no data movement, no FK gymnastics, no index
-- recreation. The trade-off: it's enforced via a SELECT
-- RAISE(ABORT) in the trigger body, not a SQL CHECK keyword.
-- For all practical purposes (the writer gets a SQL error, the
-- row is not persisted, the error is inspectable in CF logs),
-- the behavior is identical.
--
-- To upgrade to a literal CHECK constraint later (e.g. if
-- the segment enum is ever extended and we want a real
-- schema-level guardrail):
--   1. Rebuild bids: CREATE bids_new (... CHECK (segment IS
--      NULL OR segment IN ('commercial', 'residential')));
--      INSERT INTO bids_new SELECT * FROM bids; DROP TABLE
--      bids; ALTER TABLE bids_new RENAME TO bids;
--   2. Recreate the 2 indexes (bids_org_status_idx,
--      bids_org_created_idx).
--   3. DROP the two triggers below.
--
-- To drop the triggers (e.g. if segment is extended to a
-- third value like 'industrial'):
--   DROP TRIGGER IF EXISTS bids_segment_check_insert;
--   DROP TRIGGER IF EXISTS bids_segment_check_update;

CREATE TRIGGER IF NOT EXISTS `bids_segment_check_insert`
BEFORE INSERT ON `bids`
FOR EACH ROW
WHEN NEW.segment IS NOT NULL AND NEW.segment NOT IN ('commercial', 'residential')
BEGIN
  SELECT RAISE(ABORT, 'bids.segment must be NULL, ''commercial'', or ''residential''');
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS `bids_segment_check_update`
BEFORE UPDATE ON `bids`
FOR EACH ROW
WHEN NEW.segment IS NOT NULL AND NEW.segment NOT IN ('commercial', 'residential')
BEGIN
  SELECT RAISE(ABORT, 'bids.segment must be NULL, ''commercial'', or ''residential''');
END;
