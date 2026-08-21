-- Migration hardened with IF NOT EXISTS guards (2026-08-19).
-- Idempotent: re-running against a DB with the schema already applied
-- is a no-op. See scripts/idempotent-migrate.ts for the runner.

-- M3 (archive/V2-M3-SCHEDULING-TIMEKEEPING.md) — one row per clock-in/out
-- cycle. Created by the crew via /app/crew, optionally linked to
-- a schedule_entry (nullable: ad-hoc clock-ins are allowed for
-- off-schedule work, e.g. emergency cleanup).
--
-- GPS fields are stored as REAL for sub-meter accuracy; the
-- geofence check is Haversine on the server after the client posts
-- lat/lng. `geofence_pass` is 1 (passed) / 0 (failed) / null
-- (not checked, e.g. radius=0 / force-clock-in by office).
--
-- `photo_r2_key` is in M3 schema but M3 UI doesn't capture yet —
-- M4 (checklists + native iOS) wires the camera.
--
-- Foreign keys:
--   org_id             → organizations.id        (CASCADE)
--   schedule_entry_id  → schedule_entries.id     (SET NULL — keep
--                                                the time entry if
--                                                the schedule is
--                                                deleted)
--   user_id            → user.id                 (RESTRICT)
--   building_id        → buildings.id            (SET NULL — keep
--                                                the time entry if
--                                                the building is
--                                                deleted; the office
--                                                may want the audit
--                                                trail)
--
-- Indexes target:
--   - "this crew member's hours for payroll"   → (org_id, user_id, clock_in_at)
--   - "all time entries for a scheduled job"   → (schedule_entry_id)
--
-- Hand-written 2026-08-11.

CREATE TABLE IF NOT EXISTS time_entries (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  schedule_entry_id TEXT REFERENCES schedule_entries(id) ON DELETE SET NULL,
  user_id TEXT NOT NULL REFERENCES user(id) ON DELETE RESTRICT,
  building_id TEXT REFERENCES buildings(id) ON DELETE SET NULL,
  clock_in_at INTEGER NOT NULL,
  clock_out_at INTEGER,
  clock_in_lat REAL,
  clock_in_lng REAL,
  clock_out_lat REAL,
  clock_out_lng REAL,
  geofence_pass INTEGER,
  photo_r2_key TEXT,
  notes TEXT,
  created_at INTEGER NOT NULL DEFAULT (unixepoch() * 1000),
  updated_at INTEGER NOT NULL DEFAULT (unixepoch() * 1000)
);

CREATE INDEX IF NOT EXISTS idx_time_entries_org_user
  ON time_entries (org_id, user_id, clock_in_at);

CREATE INDEX IF NOT EXISTS idx_time_entries_schedule
  ON time_entries (schedule_entry_id);
