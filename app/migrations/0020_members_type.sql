-- M3 (V2-M3-SCHEDULING-TIMEKEEPING.md) — crew member type.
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

CREATE INDEX idx_members_org_type ON members (org_id, type);
