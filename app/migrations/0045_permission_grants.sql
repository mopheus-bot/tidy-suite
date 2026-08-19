-- Migration hardened with IF NOT EXISTS guards (2026-08-19).
-- Idempotent: re-running against a DB with the schema already applied
-- is a no-op. See scripts/idempotent-migrate.ts for the runner.

-- Migration 0045: Create the permission_grants table
--                  (v2 M2+ H0 — RBAC refactor, 2026-08-15)
--
-- Per RBAC.md §1.3 + the locked Q0.2 (ship the table in H0, defer
-- the UI to v3):
--   The `permission_grants` table is the escape hatch for the
--   capability matrix. Most orgs never need it — the role-based
--   defaults in CAPABILITY_MATRIX cover 99% of use cases. But
--   edge cases exist:
--     - "This admin shouldn't be able to delete customers"
--       (compliance requirement)
--     - "This member needs to manage service providers for
--       one specific account" (temporary delegation)
--     - "My intern needs to view bids but not customer data"
--       (narrow access)
--   The permission_grants table lets an owner grant or revoke
--   a specific capability for a specific user, overriding
--   their role's default.
--
-- Why ship the table in H0 (per Q0.2):
--   The table is cheap (3 indexes, 1 unique constraint, no
--   new endpoints that matter). The UI for managing grants
--   is expensive (a new page, a new permission-request flow,
--   etc.) and ships in v3. Until the UI ships, an owner can
--   set a custom grant via direct SQL — the table is
--   immediately useful for one-off compliance requirements.
--
-- Schema design:
--   - (org_id, user_id, capability) UNIQUE: one row per
--     (user, capability) per org. Updates replace.
--   - granted (1 or 0): 1 = grant (add), 0 = revoke (remove).
--     The boolean-as-integer is the Drizzle pattern.
--   - expires_at (nullable): if set, the grant auto-expires
--     at that timestamp. Used for "temporary delegation"
--     use cases (e.g. "this intern can view bids until
--     August 15").
--   - reason (nullable): a free-text audit field. Why the
--     grant was made. Surfaces in the future v3 grant UI
--     and the H3 activity log.
--   - granted_by_user_id: who made the grant. Nullable
--     because system-made grants (e.g. "this user is
--     granted bid.view because they're a contractor
--     invited by org-admin-X") need to be tracked.
--
-- How it's used:
--   The `canWithOverrides()` function in
--   app/src/lib/permissions.ts (new in H0) checks
--   permission_grants after the base role check. The flow:
--     1. Check if the role grants the capability
--        (CAPABILITY_MATRIX lookup). If yes, return true.
--     2. Check if the user has an explicit grant for the
--        capability. If yes + not expired, return the grant
--        value (1 = allow, 0 = deny — grants can also
--        REVOKE capabilities the role would otherwise grant).
--     3. If no grant, return the base role check.
--   This is the standard RBAC-with-overrides pattern.
--
-- Verification:
--   - 4 schema-read tests assert the table + indexes exist
--   - 4 security tests assert the canWithOverrides logic
--     correctly handles grants (grant allow, grant revoke,
--     grant expired, no grant = role default)

CREATE TABLE IF NOT EXISTS permission_grants (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
  -- The capability being granted or revoked. Must be a valid
  -- Capability value (enforced by the application layer; SQLite
  -- doesn't support cross-table CHECK constraints).
  capability TEXT NOT NULL,
  -- 1 = grant (add the capability), 0 = revoke (remove the
  -- capability the role would otherwise grant). The boolean-
  -- as-integer is the Drizzle pattern.
  granted INTEGER NOT NULL,
  -- Who made the grant. Nullable because system-made grants
  -- need to be tracked too. ON DELETE SET NULL so deleting
  -- the granting user doesn't lose the grant history.
  granted_by_user_id TEXT REFERENCES user(id) ON DELETE SET NULL,
  -- When the grant expires. NULL = permanent. The
  -- canWithOverrides() function checks this on every call.
  expires_at INTEGER,
  -- Free-text reason. Surfaces in the future v3 grant UI
  -- and the H3 activity log.
  reason TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  -- One row per (user, capability) per org. Updates replace.
  UNIQUE(org_id, user_id, capability)
);

-- For the canWithOverrides() hot path: look up all grants for
-- a user in an org. The (org_id, user_id) index covers the
-- "list my grants" query; the (org_id, user_id, capability)
-- UNIQUE constraint covers the "check this specific grant"
-- query.
CREATE INDEX IF NOT EXISTS permission_grants_org_user_idx ON permission_grants(org_id, user_id);

-- For the future "show all expiring grants" admin view:
-- "this grant expires in 7 days, do you want to renew?"
CREATE INDEX IF NOT EXISTS permission_grants_expires_at_idx ON permission_grants(expires_at);
