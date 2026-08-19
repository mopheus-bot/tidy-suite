-- Migration hardened with IF NOT EXISTS guards (2026-08-19).
-- Idempotent: re-running against a DB with the schema already applied
-- is a no-op. See scripts/idempotent-migrate.ts for the runner.

-- Migration 0064: usage_events.type enum extension (H8.3.x polish — 2026-08-17)
--
-- Per DB-HARDEN.md §7.10 (H8.3.x polish — metadata column + post-send
-- hooks):
--   The `lostBidReengage` post-send hook writes a `reengage_sent`
--   usage event when the lost-bid re-engagement email is sent.
--   The event lets the trial-health score differentiate "operator
--   re-engaged a lost bid" from "operator sent a bid" (the
--   existing `bid_sent` event).
--
-- The H8.1 migration 0062 already added the `email_composed |
-- email_sent | email_cancelled | email_drafted` values. The
-- H8.3.x polish adds `reengage_sent` to the same enum.
--
-- The SQLite CHECK constraint mirrors the Drizzle schema enum
-- (in `db/schema.ts:usageEvents`). When the schema enum is
-- extended, the CHECK constraint must be updated too — SQLite
-- enforces CHECK constraints on INSERT/UPDATE.
--
-- Why a new migration (not extending 0062):
--   0062 was already applied to prod (the H8.1 deploy turn).
--   Re-running it would fail (the `outbound_emails` table
--   already exists). A new migration is the right shape.
--
-- Why a DROP+CREATE pattern (not an ALTER):
--   SQLite doesn't support ALTER CHECK on an existing table.
--   The standard workaround is to:
--     1. Create the new table with the new CHECK constraint.
--     2. Copy the data from the old table.
--     3. Drop the old table.
--     4. Rename the new table.
--   SQLite 3.25+ (which Cloudflare D1 uses) supports a more
--   lightweight "alter table rename + recreate" pattern via
--   the `sqlite_schema` table. The migration below uses the
--   DROP+CREATE pattern for compatibility.

-- v2 M2+ H8.3.x polish (2026-08-17) — recreate the
-- usage_events table with the new CHECK constraint that
-- includes `reengage_sent`.

PRAGMA foreign_keys=OFF;

CREATE TABLE IF NOT EXISTS usage_events_new (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  org_id TEXT NOT NULL,
  type TEXT NOT NULL CHECK (type IN (
    'signup', 'login_returned',
    'profile_created', 'customer_created', 'building_created',
    'bid_created', 'bid_pdf_generated', 'bid_shared', 'bid_status_changed',
    'llm_bid_draft', 'bid_sent',
    'oauth_account_unlinked', 'session_revoked', 'two_factor_disabled', 'backup_codes_regenerated',
    'email_composed', 'email_sent', 'email_cancelled', 'email_drafted',
    'reengage_sent'
  )),
  metadata TEXT,
  created_at INTEGER NOT NULL DEFAULT (unixepoch() * 1000),
  FOREIGN KEY (org_id) REFERENCES organizations(id) ON DELETE CASCADE,
  FOREIGN KEY (user_id) REFERENCES user(id) ON DELETE RESTRICT
);

INSERT INTO usage_events_new (id, user_id, org_id, type, metadata, created_at)
SELECT id, user_id, org_id, type, metadata, created_at FROM usage_events;

DROP TABLE usage_events;

ALTER TABLE usage_events_new RENAME TO usage_events;

-- Recreate the indexes (the table rename doesn't carry them).
CREATE INDEX IF NOT EXISTS usage_events_org_id_idx ON usage_events(org_id);
CREATE INDEX IF NOT EXISTS usage_events_user_id_idx ON usage_events(user_id);
CREATE INDEX IF NOT EXISTS usage_events_type_idx ON usage_events(type);
CREATE INDEX IF NOT EXISTS usage_events_created_at_idx ON usage_events(created_at);

PRAGMA foreign_keys=ON;
