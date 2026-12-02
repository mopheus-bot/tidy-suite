-- Migration hardened with IF NOT EXISTS guards (2026-08-19).
-- Idempotent: re-running against a DB with the schema already applied
-- is a no-op. See scripts/idempotent-migrate.ts for the runner.

-- Migration 0074: route_optimizations table
--                  (M3.5 field-ops, 2026-08-19)
--
-- Per M3.5-FIELD-OPS.md §3.5 (route_optimizations audit trail):
-- every "Optimize" click on the dispatch board generates a
-- row. The before/after order arrays + the per-leg totals let
-- the office (and future BI) answer "did the optimization
-- actually save time?"
--
-- The "Optimize" button (per §1.6) is a 3-mode toggle:
--   - distance (Haversine-only, fastest compute)
--   - time     (Haversine + per-leg avg-speed assumption; the
--               default per author direction 2026-08-19 "tightest")
--   - duration (factor in job duration to minimize total day)
-- The optimizer (greedy nearest-neighbor + 2-opt local search)
-- runs in <1ms per crew-day at our scale (≤20 stops/crew/day).
--
-- Schema:
--   id                    32-char hex PK.
--   org_id                The owning org. Denormalized for index.
--   crew_id               FK to crews(id). The crew whose day was
--                         optimized. ON DELETE CASCADE.
--   for_date              'YYYY-MM-DD' in the org's timezone.
--                         Indexed as TEXT — the optimizer's natural
--                         query is "show me optimizations for this
--                         crew + this date."
--   opt_mode              'distance' | 'time' | 'duration'.
--   before_order          JSON array of schedule_entry_ids in the
--                         order the office had them. Snapshot
--                         BEFORE the apply.
--   after_order           JSON array of schedule_entry_ids in the
--                         order the optimizer chose. Snapshot
--                         AFTER the apply.
--   before_total_seconds  The total drive-time (or distance, or
--                         duration) before the optimization. The
--                         unit matches opt_mode.
--   after_total_seconds   Same, after the optimization.
--   applied_at            Server-side timestamp (unixepoch ms) of
--                         the apply click.
--   applied_by_user_id    FK to user(id). The office user who hit
--                         "Optimize." ON DELETE SET NULL so a
--                         deactivated user doesn't cascade-delete
--                         their audit trail.
--
-- Indexes:
--   (org_id, crew_id, for_date) — the audit-log UI's natural query
--     "show me optimizations for this crew on this date."
--
-- Why hand-written (not `pnpm db:generate`):
--   The Drizzle schema in src/db/schema.ts declares the table
--   forward-compatibly; a re-run of `pnpm db:generate` would
--   produce a near-identical migration.

CREATE TABLE IF NOT EXISTS route_optimizations (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL,
  crew_id TEXT NOT NULL,
  for_date TEXT NOT NULL,
  opt_mode TEXT NOT NULL,
  before_order TEXT NOT NULL,
  after_order TEXT NOT NULL,
  before_total_seconds INTEGER NOT NULL,
  after_total_seconds INTEGER NOT NULL,
  applied_at INTEGER NOT NULL DEFAULT (unixepoch() * 1000),
  applied_by_user_id TEXT,
  FOREIGN KEY (crew_id)
    REFERENCES crews (id) ON DELETE CASCADE,
  FOREIGN KEY (applied_by_user_id)
    REFERENCES user (id) ON DELETE SET NULL
);

CREATE INDEX IF NOT EXISTS idx_route_optimizations_org_crew_date
  ON route_optimizations (org_id, crew_id, for_date);
