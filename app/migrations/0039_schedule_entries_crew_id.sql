-- Migration hardened with IF NOT EXISTS guards (2026-08-19).
-- Idempotent: re-running against a DB with the schema already applied
-- is a no-op. See scripts/idempotent-migrate.ts for the runner.

-- Migration 0039: schedule_entries.crew_id (v2 M1 PR3, 2026-08-14)
--
-- Per V2-M1.md §10.0 Q4.2 (locked 2026-08-14): add a crew_id
-- column to schedule_entries so a job can be assigned to a CREW
-- (not just a single person). The existing `crew_user_id`
-- (single person) stays as the lead-of-that-job column; if null,
-- the dispatch UI defaults to the crew's default_lead_user_id.
--
-- The per-assignment crew-membership snapshot is rendered via a
-- range-join on `crew_membership_history` (see Q4.1a) — for each
-- schedule_entry with crew_id, the app queries history rows that
-- were active at the entry's start_at, and shows the name list
-- IN THE ORDER they were when the job was assigned.
--
-- === Schema changes ===
--
-- ALTER TABLE schedule_entries ADD COLUMN crew_id TEXT
--   - nullable TEXT (the lead-only flow is still valid for
--     solo jobs; only multi-person jobs need crew_id)
--   - no FK to crews yet — ships in this PR as a soft pointer.
--     v2 can add the FK once we're sure the migration is correct.
--   - no default (NULL for the backlog; new jobs can set it)
--
-- CREATE INDEX IF NOT EXISTS idx_schedule_entries_crew
--   - replaces the existing idx_schedule_entries_crew (which was
--     on crew_user_id) with a composite covering both columns
--   - the dispatch query: WHERE org_id = ? AND crew_id = ?
--     filters by crew; the per-day view: WHERE org_id = ? AND
--     start_at BETWEEN ? AND ? filters by date
--
-- The original idx_schedule_entries_crew is DROPPED because
-- (crew_id, start_at) also covers (crew_user_id, start_at) for
-- queries that still use the old column.
--
-- Backfill: we do NOT backfill crew_id on existing rows. The
-- backlog of schedule_entries stays as lead-only (crew_user_id
-- set, crew_id null). New jobs can set crew_id explicitly.
-- Operators can retroactively assign jobs to crews via the
-- Dispatch UI (v2 M1 PR3 work — see app-team-crews.ts).
--
-- No data migration beyond the schema changes.

ALTER TABLE schedule_entries ADD COLUMN crew_id TEXT;

DROP INDEX IF EXISTS idx_schedule_entries_crew;
CREATE INDEX IF NOT EXISTS idx_schedule_entries_crew
  ON schedule_entries (org_id, crew_id, start_at);
CREATE INDEX IF NOT EXISTS idx_schedule_entries_crew_user
  ON schedule_entries (org_id, crew_user_id, start_at);
