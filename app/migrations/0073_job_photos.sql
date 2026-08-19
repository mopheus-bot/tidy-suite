-- Migration hardened with IF NOT EXISTS guards (2026-08-19).
-- Idempotent: re-running against a DB with the schema already applied
-- is a no-op. See scripts/idempotent-migrate.ts for the runner.

-- Migration 0073: job_photos table
--                  (M3.5 field-ops, 2026-08-19)
--
-- Per M3.5-FIELD-OPS.md §3.1 (job_photos data model): one row per
-- photo taken at a job site. Captured by the crew via the mobile
-- crew app (/app/crew/today), uploaded to R2 (`tidy-job-photos`
-- bucket, lifecycle 7 years per the contracts + invoicing
-- retention), and attached to the schedule_entries row that the
-- crew is working on.
--
-- Schema:
--   id                   32-char hex PK (generateId from lib/id.ts).
--   org_id               The photo's owning org. Cross-org isolation
--                        is enforced at the route layer; the column
--                        is denormalized for index-friendly scans.
--   schedule_entry_id    FK to schedule_entries(id) ON DELETE
--                        CASCADE. Photos are job-scoped, so
--                        deleting the job deletes its photos.
--   kind                 'before' | 'after' | 'other'. Per-org
--                        toggle (org.features.photos_required_kinds)
--                        decides which kinds are required; 'other'
--                        is for damage documentation, etc.
--   r2_key               The R2 object key under
--                        `tidy-job-photos/{orgId}/{entryId}/{photoId}.jpg`.
--                        Lifecycle: 7-year retention (R2 bucket
--                        policy + a D1 cron that NULLs the r2_key
--                        after the retention expires).
--   lat                  Captured GPS lat (nullable; not every
--                        device has GPS permission, especially on
--                        desktop uploads).
--   lng                  Captured GPS lng (same nullability).
--   captured_at          When the photo was taken on the device.
--                        Server clock + device clock can drift;
--                        the captured_at is what the user saw.
--   captured_by_user_id  FK to user(id). The crew member who took
--                        the photo. ON DELETE SET NULL so a
--                        deactivated crew member doesn't cascade-
--                        delete their photos.
--   created_at           Server-side insert timestamp (unixepoch ms).
--
-- Indexes:
--   (org_id, schedule_entry_id) — the dispatch board's
--     "show me all photos for this job" query.
--   (org_id, captured_at)       — the cron that expires photos
--     older than 7 years.
--
-- Why hand-written (not `pnpm db:generate`):
--   The Drizzle schema in src/db/schema.ts declares the table
--   forward-compatibly; a re-run of `pnpm db:generate` would
--   produce a near-identical migration.

CREATE TABLE IF NOT EXISTS job_photos (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL,
  schedule_entry_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  r2_key TEXT NOT NULL,
  lat REAL,
  lng REAL,
  captured_at INTEGER NOT NULL,
  captured_by_user_id TEXT,
  created_at INTEGER NOT NULL DEFAULT (unixepoch() * 1000),
  FOREIGN KEY (schedule_entry_id)
    REFERENCES schedule_entries (id) ON DELETE CASCADE,
  FOREIGN KEY (captured_by_user_id)
    REFERENCES user (id) ON DELETE SET NULL
);

CREATE INDEX IF NOT EXISTS idx_job_photos_org_entry
  ON job_photos (org_id, schedule_entry_id);

CREATE INDEX IF NOT EXISTS idx_job_photos_captured_at
  ON job_photos (org_id, captured_at);
