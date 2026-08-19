-- Migration 0075: email_log.type — widen CHECK constraint to include
--                  'team_invite' + 'team_remove'.
--
-- Per team-invite popup fix (2026-08-19): the roster's "Invite a
-- teammate" popup on /app/team/roster was submitting via JS fetch()
-- against a route that the H8.3 call-site refactor had switched to
-- returning 303 (compose + redirect to preview page). fetch() follows
-- the 303 transparently, sees a 200, finds no JSON body, and reports
-- "Failed" — meanwhile the org_invites row was inserted but no email
-- was ever sent. The fix reverts the H8.3 swap for the team-invite
-- call site ONLY (the popup UI itself is the verification surface —
-- the operator sees email + role + explicit "Send invite" CTA, no
-- body to edit, so the preview-and-send step adds no value here).
--
-- Two new audit-log types land here for symmetry:
--   - 'team_invite' : written by POST /api/orgs/:id/invites on success
--                     (the email was sent; the invite row was created)
--   - 'team_remove' : written by DELETE /api/orgs/:id/members/:userId
--                     on success (the member was removed; this row
--                     preserves the audit trail even though no email
--                     is sent — the type tag is for the audit log's
--                     reader UI, not the email gateway)
--
-- The Drizzle schema enum in src/db/schema.ts was widened for both
-- values, but the SQLite CHECK constraint on email_log.type had to
-- be rewritten by hand because SQLite doesn't support ALTER TABLE
-- MODIFY COLUMN. The 0000_sour_alex_wilder.sql migration declared
-- email_log.type as `TEXT NOT NULL` (no CHECK constraint), but a
-- hand-applied wrangler d1 execute at some point added the CHECK
-- constraint in production without recording it in a migration.
-- This 0075 file does the work the no-op version should have done
-- (the no-op was wrong — see commit history).
--
-- Re-running 0075 on a DB where the new constraint is already in
-- place is safe: the INSERT INTO email_log_new ... FROM email_log
-- preserves the data, the DROP + RENAME replaces the table with the
-- same shape + the wider constraint. The runner's idempotency guard
-- catches the "table X already exists" / "index X already exists"
-- errors on the CREATE TABLE / CREATE INDEX statements and treats
-- them as success.
--
-- Why hand-written (not `pnpm db:generate`):
--   Drizzle-kit doesn't generate CHECK-constraint-rewrite migrations
--   from schema.ts changes (the constraint widening is invisible at
--   the ORM level). The 0028 migration is the canonical recipe for
--   "widen email_log.type" — this migration follows the same
--   pattern (table copy + DROP + RENAME).

PRAGMA foreign_keys = OFF;
CREATE TABLE IF NOT EXISTS email_log_new (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  customer_id TEXT REFERENCES customers(id) ON DELETE SET NULL,
  prospect_id TEXT REFERENCES prospects(id) ON DELETE SET NULL,
  bid_id TEXT REFERENCES bids(id) ON DELETE SET NULL,
  type TEXT NOT NULL CHECK (type IN (
    'bid_sent',
    'bid_followup',
    'reengage',
    'invoice_sent',
    'invoice_reminder',
    'welcome',
    'beta_application',
    'signature_request',
    'signature_completed',
    'team_invite',
    'team_remove'
  )),
  subject TEXT NOT NULL,
  resend_message_id TEXT,
  opened_at INTEGER,
  clicked_at INTEGER,
  sent_at INTEGER NOT NULL DEFAULT (unixepoch() * 1000)
);
INSERT INTO email_log_new
  SELECT id, org_id, customer_id, prospect_id, bid_id, type, subject,
         resend_message_id, opened_at, clicked_at, sent_at
  FROM email_log;
DROP TABLE email_log;
ALTER TABLE email_log_new RENAME TO email_log;
CREATE INDEX IF NOT EXISTS email_log_org_sent_idx ON email_log (org_id, sent_at);
-- Recreate the 2 triggers that referenced email_log and got
-- dropped when the table was dropped (SQLite doesn't preserve
-- triggers across DROP TABLE). The trigger definitions are
-- copied verbatim from migrations 0058 (insert) + 0059 (update);
-- the table-copy + DROP + RENAME pattern requires recreating
-- them after the RENAME so the `BEFORE INSERT/UPDATE ON
-- email_log` references resolve to the renamed table.
CREATE TRIGGER IF NOT EXISTS email_log_org_id_required_insert
BEFORE INSERT ON email_log
FOR EACH ROW
WHEN NEW.org_id IS NULL
BEGIN
  SELECT RAISE(ABORT, 'org_id is required for email_log');
END;
CREATE TRIGGER IF NOT EXISTS email_log_org_id_required_update
BEFORE UPDATE ON email_log
FOR EACH ROW
WHEN NEW.org_id IS NULL
BEGIN
  SELECT RAISE(ABORT, 'org_id is required for email_log');
END;
PRAGMA foreign_keys = ON;