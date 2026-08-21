-- Migration hardened with IF NOT EXISTS guards (2026-08-19).
-- Idempotent: re-running against a DB with the schema already applied
-- is a no-op. See scripts/idempotent-migrate.ts for the runner.

-- M3 (archive/V2-M3-SCHEDULING-TIMEKEEPING.md) — one row per scheduled
-- job instance. Recurring contracts materialize the next 30 days
-- of entries on creation + nightly cron. No full RRULE parser
-- in M3 — recurring = "every Mon/Wed/Fri at 6am" only.
--
-- Status lifecycle:
--   scheduled → in_progress → completed
--                        ↘  skipped
--                        ↘  cancelled
--
-- Foreign keys:
--   org_id        → organizations.id    (CASCADE on org delete)
--   building_id   → buildings.id        (CASCADE on building delete)
--   crew_user_id  → user.id             (RESTRICT — can't delete a user
--                                         who has schedule entries; ops
--                                         must reassign first)
--   contract_id   → deferred to M1      (no FK yet; column nullable)
--   recurring_rule_id → deferred to M3.5+ (no FK yet; column nullable)
--
-- Indexes target the common queries:
--   - "this week's schedule for org X"   → (org_id, start_at)
--   - "this week's jobs for crew X"      → (crew_user_id, start_at)
--   - "this building's history"          → (building_id, start_at)
--
-- Hand-written 2026-08-11.

CREATE TABLE IF NOT EXISTS schedule_entries (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  building_id TEXT NOT NULL REFERENCES buildings(id) ON DELETE CASCADE,
  crew_user_id TEXT NOT NULL REFERENCES user(id) ON DELETE RESTRICT,
  start_at INTEGER NOT NULL,
  end_at INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'scheduled',
  notes TEXT,
  contract_id TEXT,
  recurring_rule_id TEXT,
  created_at INTEGER NOT NULL DEFAULT (unixepoch() * 1000),
  updated_at INTEGER NOT NULL DEFAULT (unixepoch() * 1000)
);

CREATE INDEX IF NOT EXISTS idx_schedule_entries_org_date
  ON schedule_entries (org_id, start_at);

CREATE INDEX IF NOT EXISTS idx_schedule_entries_crew
  ON schedule_entries (crew_user_id, start_at);

CREATE INDEX IF NOT EXISTS idx_schedule_entries_building
  ON schedule_entries (building_id, start_at);
