-- Migration hardened with IF NOT EXISTS guards (2026-08-19).
-- Idempotent: re-running against a DB with the schema already applied
-- is a no-op. See scripts/idempotent-migrate.ts for the runner.

-- M3 (archive/V2-M3-SCHEDULING-TIMEKEEPING.md) — crew member type.
-- Adds `members.type` so office users and crew users can share the
-- same member table with a per-membership type discriminator.
--
-- Values: 'office' | 'crew'
-- Default 'office' preserves the existing v1 behavior — every
-- existing member is 'office' until they're invited to a crew
-- surface (M3 ships the crew invite flow separately).
--
-- The (org_id, type) index supports the common query
-- "all crew members in this org" — used by the office schedule
-- page to populate the crew dropdown.
--
-- Hand-written 2026-08-11.

ALTER TABLE members ADD COLUMN type TEXT NOT NULL DEFAULT 'office';

CREATE INDEX IF NOT EXISTS idx_members_org_type ON members (org_id, type);
