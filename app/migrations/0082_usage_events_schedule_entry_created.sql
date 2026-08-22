-- Migration 0081: usage_events.type enum extension (M3.5 PR 2 telemetry fix — v0.10.41)
--
-- M3.5 PR 2 ("Move to schedule", shipped 2026-08-19 as v0.10.9) added a
-- `recordEvent()` call in `routes/bids.ts:2416` with
-- `type: 'schedule_entry_created'`. The literal was added to the route
-- but BOTH the Drizzle enum (`db/schema.ts:usageEvents.type`) AND the
-- SQLite CHECK constraint on `usage_events.type` omitted it. Result:
-- every Move-to-schedule action since v0.10.9 has been silently dropping
-- this telemetry insert at the DB layer. Verified 2026-08-22: 0 rows of
-- `schedule_entry_created` exist in prod despite Move-to-schedule being
-- a shipped feature.
--
-- The fix:
--   (1) widen the Drizzle enum in `db/schema.ts` (covered by v0.10.41)
--   (2) widen the SQLite CHECK constraint via the same DROP+CREATE+RENAME
--       pattern as migration 0064 (`reengage_sent` was added the same way)
--
-- The route change is the literal `type: 'schedule_entry_created'` in
-- routes/bids.ts:2416 — already there from M3.5 PR 2; this migration
-- catches the DB side up.
--
-- Why a new migration (not extending 0064):
--   0064 was already applied to prod (the H8.3.x polish deploy).
--   Re-running it would fail (the `usage_events` table already exists).
--
-- Why a DROP+CREATE pattern (not an ALTER):
--   SQLite doesn't support ALTER CHECK on an existing table. The standard
--   workaround is to create the new table with the new CHECK constraint,
--   copy the data, drop the old table, rename the new one. This is the
--   same recipe migration 0064 used for `reengage_sent`.

-- Idempotent guards (per the 2026-08-19 hardening pass): re-running
-- against an already-migrated DB is a no-op because the wrapper
-- triggers handle the IF NOT EXISTS on the indexes.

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
    'reengage_sent',
    'sso_login', 'sso_login_failed',
    'schedule_entry_created'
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

-- Recreate the composite indexes from schema.ts (orgCreatedIdx + orgTypeIdx + userIdCreatedIdx).
CREATE INDEX IF NOT EXISTS usage_events_org_created_idx ON usage_events(org_id, created_at);
CREATE INDEX IF NOT EXISTS usage_events_org_type_idx ON usage_events(org_id, type);
CREATE INDEX IF NOT EXISTS usage_events_user_id_created_idx ON usage_events(user_id, created_at);

PRAGMA foreign_keys=ON;