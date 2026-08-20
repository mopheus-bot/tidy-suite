-- v2 M3.5 Task #6 (2026-08-20) — job_photos.status column.
--
-- The new presigned-PUT upload flow (POST /api/schedule/entries/:id/photos
-- returns a presigned URL; the client PUTs the file; then POSTs
-- /:photoId/commit) needs a 2-state row lifecycle:
--
--   pending   — row written when the upload is requested (server has
--               not yet seen the file land in R2). The dispatch board
--               shows a gray badge "Uploading…" with a progress hint.
--   uploaded  — row updated when the client confirms the PUT
--               succeeded. The badge turns green.
--
-- A 'failed' state is also possible (PUT to R2 failed + the client
-- never committed). The /commit endpoint accepts 'uploaded' OR
-- 'failed' so the badge can show the failure state.
--
-- Existing rows pre-this-migration have no status. The ALTER adds
-- the column with NOT NULL DEFAULT 'uploaded' so the existing rows
-- are treated as already-uploaded (they were the legacy
-- direct-upload flow).

ALTER TABLE job_photos ADD COLUMN status TEXT NOT NULL DEFAULT 'uploaded';
CREATE INDEX IF NOT EXISTS idx_job_photos_org_entry_status
  ON job_photos (org_id, schedule_entry_id, status);
