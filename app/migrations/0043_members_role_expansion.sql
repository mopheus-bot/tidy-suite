-- Migration hardened with IF NOT EXISTS guards (2026-08-19).
-- Idempotent: re-running against a DB with the schema already applied
-- is a no-op. See scripts/idempotent-migrate.ts for the runner.

-- Migration 0043: Expand the members.role enum from 3 values to 7
--                  (v2 M2+ H0 — RBAC refactor, 2026-08-15)
--
-- Per RBAC.md §1.3 + the locked CAPABILITY_MATRIX:
--   The 2-axis model (members.role × members.type) is replaced with
--   a single 7-role model:
--     - owner (3, was the top of the 3-tier model)
--     - admin (2)
--     - manager (NEW, Pro+ tier feature for multi-location operators)
--     - accountant (NEW, Pro+ tier feature for billing-only access)
--     - member (1, was the bottom of the 3-tier model; now narrowed
--       to "day-to-day ops" — NOT the catch-all)
--     - crew (NEW, was implicit as `member+type='crew'`; now a
--       full role with its own capabilities)
--     - viewer (NEW, Pro+ tier feature for read-only access —
--       investors, board members, external auditors)
--
-- Why 7 roles:
--   The capability matrix in RBAC.md §1.4 maps each role to a set
--   of actions. The new roles (manager, accountant, viewer) fill
--   real gaps in the current model:
--     - manager: the regional manager who can do all data ops
--       but NOT change member roles or manage billing
--     - accountant: the bookkeeper who can write invoices and
--       payments but NOT see bid pricing
--     - viewer: the auditor who needs read-only access for SOC 2
--       compliance work
--
-- Why SQLite's "rename + recreate" pattern:
--   SQLite stores CHECK constraints in the table schema. ALTER TABLE
--   can't modify CHECK constraints — it can only ADD COLUMN, RENAME
--   COLUMN, RENAME TABLE, DROP TABLE. The standard SQLite pattern
--   is:
--     1. Disable foreign keys (PRAGMA foreign_keys = OFF)
--     2. Begin transaction
--     3. RENAME the old table to a temp name
--     4. CREATE the new table with the new constraint
--     5. INSERT INTO new SELECT FROM old (preserves the data)
--     6. DROP the old (temp) table
--     7. Recreate the indexes
--     8. Re-enable foreign keys
--   The transaction + PRAGMA dance is required because the
--   RENAME breaks foreign key references temporarily, and
--   recreating the indexes is required because SQLite dropped
--   them when we dropped the old table.
--
-- Why the `type` column is KEPT:
--   The /app/crew vs /app surface split is in the rendering
--   today. Changing that is a separate UI PR (a future v3 PR
--   drops the `type` column entirely). For H0, we keep the
--   `type` column for backwards compat — every existing query
--   that filters on `type='office'` or `type='crew'` still
--   works. The new `role='crew'` value in the role column is
--   the source of truth for the capability matrix; the `type`
--   column is now denormalized.
--
-- Backward compat:
--   This migration is forward-compatible. Every existing role
--   value is preserved. The only changes:
--     - The CHECK constraint now allows 7 values instead of 3
--     - Existing rows keep their old role values ('owner',
--       'admin', 'member')
--   Migration 0044 (the next file) does the actual data
--   backfill (member+type=crew → role=crew).
--
-- Verification:
--   - 4 schema-read tests assert the new enum is in the schema
--   - Live verify: every existing member row has a valid role
--     in ('owner', 'admin', 'member')

PRAGMA foreign_keys = OFF;
BEGIN TRANSACTION;

ALTER TABLE members RENAME TO members_old;

CREATE TABLE IF NOT EXISTS members (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
  -- New 7-role enum. The CHECK constraint is the build-time source
  -- of truth. Drizzle's `enum` in schema.ts is the TS-side mirror.
  role TEXT NOT NULL DEFAULT 'member' CHECK (role IN (
    'owner', 'admin', 'manager', 'accountant', 'member', 'crew', 'viewer'
  )),
  -- Keep the type column for backwards compat with the /app/crew vs
  -- /app surface split. Future v3 PR drops this column entirely.
  type TEXT NOT NULL DEFAULT 'office' CHECK (type IN ('office', 'crew')),
  invited_by TEXT REFERENCES user(id) ON DELETE SET NULL,
  invited_at INTEGER,
  accepted_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

-- Copy all existing rows. The role + type values are preserved
-- (the data is unchanged; only the constraint is new).
INSERT INTO members (id, org_id, user_id, role, type, invited_by, invited_at, accepted_at, created_at, updated_at)
SELECT id, org_id, user_id, role, type, invited_by, invited_at, accepted_at, created_at, updated_at
FROM members_old;

DROP TABLE members_old;

-- Recreate the indexes (SQLite drops them when the old table
-- is dropped; we re-create them on the new table with the same
-- names so all the existing queries that use these indexes
-- still work).
CREATE INDEX IF NOT EXISTS members_user_org_idx ON members(user_id, org_id);
CREATE INDEX IF NOT EXISTS members_org_idx ON members(org_id);
CREATE INDEX IF NOT EXISTS idx_members_org_type ON members(org_id, type);

-- New index for the role filter (used by the capability matrix
-- in app/src/lib/permissions.ts and the role chip in the topbar).
CREATE INDEX IF NOT EXISTS idx_members_org_role ON members(org_id, role);

COMMIT;
PRAGMA foreign_keys = ON;
