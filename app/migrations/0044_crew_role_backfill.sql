-- Migration uses ALTER TABLE statements (no CREATE).
-- Idempotent: the runner script (scripts/idempotent-migrate.ts)
-- handles ALTER idempotency by catching "duplicate column name"
-- errors and treating them as success.

-- Migration 0044: Backfill (role='member', type='crew') → role='crew'
--                  (v2 M2+ H0 — RBAC refactor, 2026-08-15)
--
-- Per RBAC.md §1.3:
--   Migration 0043 expanded the role enum from 3 values to 7. It
--   preserved every existing row's role value (no data change).
--   This migration does the data change: every existing
--   (role='member', type='crew') row gets role='crew' (a full
--   role in the new 7-role model, not a type tag on the
--   'member' role).
--
-- Why this backfill is needed:
--   The 2-axis model (role × type) was ambiguous. The
--   capability matrix in RBAC.md §1.4 treats 'crew' as a
--   full role with its own capabilities
--   ('crew.clock_in_out', 'schedules.update', 'crews.read'
--   — and notably NOT 'customers.read' or 'bids.read').
--   Under the old model, a 'member'+'crew' user had the
--   MEMBER capabilities PLUS the crew surface. Under the new
--   model, a 'crew' user has ONLY the crew capabilities.
--   This is a NARROWING of access for crew users — the right
--   default, because crew members shouldn't see customer data
--   or bid pricing (privacy + commercial sensitivity).
--
-- Why the type column is KEPT:
--   Even after this backfill, the type column is still useful
--   for the /app/crew vs /app surface split (the rendering
--   checks type='crew' to know which dashboard to show). The
--   capability check uses role='crew' (via can()); the
--   surface check uses type='crew' (via the page render). The
--   two are denormalized but not conflicting.
--   Future v3 PR drops the type column.
--
-- What this migration does NOT do:
--   - Does NOT touch the `type` column. It stays as 'office' or
--     'crew' for backwards compat.
--   - Does NOT add the 'manager', 'accountant', or 'viewer'
--     roles to any existing row. Those roles are NEW and
--     are added by org admins via the role-change modal
--     (post-H0 UI).
--   - Does NOT change the 'owner' or 'admin' rows. They keep
--     their existing role values.
--
-- Verification:
--   - 4 schema-read tests assert the backfill ran
--   - 8 route smoke tests assert crew users have the right
--     capabilities (clock in/out allowed, customer read denied)

UPDATE members
SET role = 'crew',
    updated_at = CAST(strftime('%s', 'now') AS INTEGER) * 1000
WHERE role = 'member' AND type = 'crew';
