-- Migration hardened with IF NOT EXISTS guards (2026-08-19).
-- Idempotent: re-running against a DB with the schema already applied
-- is a no-op. See scripts/idempotent-migrate.ts for the runner.

-- Add 'signature_request' and 'signature_completed' to the email_log.type
-- enum so DocuSeal signatures land in the same outbound log as bids /
-- invoices. The enum check constraint is rewritten with the new values;
-- no data migration is required since the existing enum values are
-- unchanged.
--
-- PR DocuSeal (2026-08-12): the Outbound section is the single source
-- of truth for "everything the office sent out." Signatures fit there
-- next to bid-sent and invoice-sent. The bid detail page links to the
-- outbound view for the bid's signature history.

-- SQLite doesn't support ALTER TABLE ... MODIFY COLUMN on an enum
-- constraint, so we recreate the table with the new constraint. The
-- row data is preserved via the temp table copy.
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
    'signature_completed'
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
PRAGMA foreign_keys = ON;
