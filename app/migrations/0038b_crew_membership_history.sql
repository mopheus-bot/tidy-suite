-- Migration hardened with IF NOT EXISTS guards (2026-08-19).
-- Idempotent: re-running against a DB with the schema already applied
-- is a no-op. See scripts/idempotent-migrate.ts for the runner.

-- Migration 0038b: crew_membership_history (v2 M1 PR3, 2026-08-14)
--
-- Per V2-M1.md §10.0 Q4.1a (locked 2026-08-14): OPTION C — full
-- crew_membership_history table. Every crew add/remove writes a
-- row; the OLD crew_members row gets left_at = now() (and is
-- moved to history, not deleted) and a NEW crew_members row is
-- created for the new crew (via DELETE + INSERT since the
-- UNIQUE(user_id) constraint prevents UPDATE).
--
-- Why: a user might be on Crew A for a job, then move to Crew B.
-- The schedule entry for that job stores crew_id = A, and the
-- "who was on that crew at the time" question is answered by
-- range-joining crew_membership_history rows that overlap the
-- job's start_at. The historical record is immutable (no
-- UPDATE statements; only INSERTs).
--
-- === Schema changes ===
--
-- CREATE TABLE IF NOT EXISTS crew_membership_history
--   - id: text PK
--   - org_id: FK → organizations.id (cascade delete) — denormalized
--     for query speed (per-org queries filter directly)
--   - crew_id: FK → crews.id (set null on crew delete; we want to
--     PRESERVE history rows even when the crew itself is deleted,
--     so the FK uses SET NULL not CASCADE). The crew_id becomes
--     a soft pointer — UI queries that join history→crews need
--     to LEFT JOIN to handle the null case
--   - user_id: FK → user.id (cascade delete) — deleting a user
--     removes their history (no audit value if the user is gone)
--   - joined_at: integer (epoch ms) — the moment the user joined
--     this crew
--   - left_at: integer (epoch ms, NULLABLE) — NULL = currently
--     active membership. Otherwise, the moment they left
--   - role: text — 'lead' | 'member' (snapshot of their role at
--     the time of join; v1 doesn't track role changes mid-membership)
--
-- Indexes:
--   - idx_crew_membership_history_user: (org_id, user_id, left_at)
--     for the "where was this user on date X?" range query
--   - idx_crew_membership_history_crew: (org_id, crew_id, joined_at)
--     for the "who was on this crew at time X" range query
--
-- Note: there's NO trigger to back-populate history from
-- crew_members on migration. The crew_members table starts empty
-- (no INSERTs in migration 0038); history stays empty too. New
-- crew adds will create both rows going forward (via a single
-- transaction in the app layer).

CREATE TABLE IF NOT EXISTS crew_membership_history (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  crew_id TEXT REFERENCES crews(id) ON DELETE SET NULL,
  user_id TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
  role TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('lead', 'member')),
  joined_at INTEGER NOT NULL,
  left_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_crew_membership_history_user
  ON crew_membership_history (org_id, user_id, left_at);
CREATE INDEX IF NOT EXISTS idx_crew_membership_history_crew
  ON crew_membership_history (org_id, crew_id, joined_at);
