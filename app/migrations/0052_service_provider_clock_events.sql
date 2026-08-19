-- Migration hardened with IF NOT EXISTS guards (2026-08-19).
-- Idempotent: re-running against a DB with the schema already applied
-- is a no-op. See scripts/idempotent-migrate.ts for the runner.

-- Migration 0052: Service Provider clock events
--                  v2 M2+ H2f.1 (SP job detail + clock + complete, 2026-08-16)
--
-- Per DB-HARDEN.md §2.16.1 (H2f plan, locked 2026-08-16):
--   H2f.1 ships the SP job detail page + the clock-in / clock-out
--   / complete actions. The clock state is stored in a new
--   service_provider_clock_events table (queryable per-job,
--   per-worker, per-day) — NOT derived from the audit log.
--
-- Why a separate clock_events table (not audit-log-derived):
--   Owners need to answer "what did Mike do on Tuesday at
--   123 Main St?" in one indexed query, not by parsing
--   JSON from the audit log. The audit log (7-year
--   retention for compliance) stays for compliance; the
--   events table is for product analytics + the operator's
--   "verify what was done" view (H3 will use it).
--
-- Why denormalize org_id + building_id:
--   - org_id: per-org + per-day queries (the H3 hot path)
--   - building_id: per-building + per-day queries (the
--     "what happened at this building" report, also H3)
--   Without the denormalization, the query would JOIN
--   through service_providers + service_provider_assignments
--   + the polymorphic job table (schedule_entries OR bids).
--   With it, the query is a single-table scan.
--
-- The partial UNIQUE index (WHERE clock_out_at IS NULL)
-- enforces "only one open clock-in per assignment." The
-- route handler catches the UNIQUE violation and surfaces
-- it as 409 (the SP already has an open clock event for
-- this assignment). This is the "double clock-in" guard.

CREATE TABLE IF NOT EXISTS service_provider_clock_events (
  id TEXT PRIMARY KEY,
  service_provider_id TEXT NOT NULL REFERENCES service_providers(id) ON DELETE CASCADE,
  service_provider_assignment_id TEXT NOT NULL REFERENCES service_provider_assignments(id) ON DELETE CASCADE,
  -- Denormalized for fast org-scoped + building-scoped queries.
  -- The route handler resolves these at insert time (lookup the
  -- assignment → resolve the job → resolve the building).
  org_id TEXT NOT NULL,
  building_id TEXT,
  -- Polymorphic job reference (mirrors service_provider_assignments).
  -- job_type + job_id together identify the job. For cleaning
  -- jobs, the job is a schedule_entry. For other types, it's a bid.
  job_type TEXT NOT NULL CHECK (job_type IN ('cleaning', 'maintenance', 'inspection', 'other')),
  job_id TEXT NOT NULL,
  -- The clock-in timestamp. Always set (rows are created at
  -- clock-in time).
  clock_in_at INTEGER NOT NULL,
  -- The clock-out timestamp. NULL while the event is open.
  clock_out_at INTEGER,
  -- Source of the event. v1 only has 'sp_manual' (the SP
  -- clicked the Clock-in button). Future 'system' (auto-clock
  -- on geofence enter) or 'admin' (org admin adjusted) are
  -- possible but not in v1.
  source TEXT NOT NULL DEFAULT 'sp_manual' CHECK (source IN ('sp_manual', 'system', 'admin')),
  created_at INTEGER NOT NULL DEFAULT (unixepoch() * 1000),
  updated_at INTEGER NOT NULL DEFAULT (unixepoch() * 1000)
);

-- Hot path: "what's the open clock event for this assignment?"
-- The partial UNIQUE enforces "only one open event per assignment"
-- (the UNIQUE catches the second clock-in attempt as a 409).
CREATE UNIQUE INDEX IF NOT EXISTS service_provider_clock_events_open_unique
  ON service_provider_clock_events (service_provider_assignment_id)
  WHERE clock_out_at IS NULL;

-- "Show me all clock events for this SP" hot path.
-- Used by the GET /api/sp/jobs/:id endpoint + future H3 activity views.
CREATE INDEX IF NOT EXISTS service_provider_clock_events_sp_id_idx
  ON service_provider_clock_events (service_provider_id);

-- "Show me all clock events for this assignment" hot path.
-- Used by the GET /api/sp/jobs/:id endpoint (latest event).
CREATE INDEX IF NOT EXISTS service_provider_clock_events_assignment_id_idx
  ON service_provider_clock_events (service_provider_assignment_id);

-- "Show me what happened at this org on this day" hot path
-- (the H3 activity page + the future per-org per-day report).
CREATE INDEX IF NOT EXISTS service_provider_clock_events_org_clock_in_idx
  ON service_provider_clock_events (org_id, clock_in_at);

-- "Show me what happened at this building on this day" hot path
-- (the per-building per-day report).
CREATE INDEX IF NOT EXISTS service_provider_clock_events_building_clock_in_idx
  ON service_provider_clock_events (building_id, clock_in_at);
