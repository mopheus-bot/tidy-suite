-- Migration hardened with IF NOT EXISTS guards (2026-08-19).
-- Idempotent: re-running against a DB with the schema already applied
-- is a no-op. See scripts/idempotent-migrate.ts for the runner.

-- Migration 0053: Service Provider notes + photos
--                  v2 M2+ H2f.2 (SP notes + photos + R2 stream, 2026-08-16)
--
-- Per DB-HARDEN.md §2.16.2 (H2f plan, locked 2026-08-16):
--   H2f.2 closes the SP feature surface. After H2f.1 the
--   SP can clock in / clock out / mark a job complete.
--   H2f.2 adds:
--     - service_provider_notes — free-form notes on a job
--     - service_provider_photos — uploaded photos of a job
--       (R2-streamed, not pre-signed; see lib/r2.ts)
--
-- Why two new tables (not on existing schedule_entries /
-- bids tables):
--   - SPs and members are different roles writing to
--     different note/photo streams. The operator's
--     schedule_entries.notes is for internal planning
--     ("customer has 2 dogs, please bring extra bags").
--     The SP's note is for what THEY observed
--     ("front door lock was jammed, told customer").
--     Conflating them would leak the SP's voice into
--     the operator's planning view.
--   - Notes + photos live on the ASSIGNMENT (polymorphic
--     job reference: cleaning / maintenance / etc.), not
--     on the schedule_entry or bid directly. Same pattern
--     as service_provider_clock_events.
--
-- Why photos has a `status` column even though v1 is
-- always 'uploaded':
--   The future pre-signed URL flow (post-H2, for the AR
--   spatial scanner) needs a 2-step lifecycle: the row
--   is created as 'pending' (URL presigned) and flipped
--   to 'uploaded' when the browser finishes PUT'ing to
--   R2. The H2f.2 streaming flow always writes
--   'uploaded' in one step, but keeping the column now
--   means no schema migration when AR lands.
--
-- Why denormalize org_id on both:
--   Same H3 hot-path argument as clock_events. "Show me
--   every note / photo this org has" is a single-table
--   scan, not a 4-table JOIN.

-- ============================================================================
-- service_provider_notes
-- ============================================================================

CREATE TABLE IF NOT EXISTS service_provider_notes (
  id TEXT PRIMARY KEY,
  service_provider_id TEXT NOT NULL REFERENCES service_providers(id) ON DELETE CASCADE,
  service_provider_assignment_id TEXT NOT NULL REFERENCES service_provider_assignments(id) ON DELETE CASCADE,
  -- Denormalized for fast org-scoped queries. Resolved at
  -- insert time from the assignment → service_provider join.
  org_id TEXT NOT NULL,
  -- The note body. 1-2000 chars (enforced at the route layer;
  -- the schema doesn't enforce a length so we can change the
  -- limit without a migration).
  body TEXT NOT NULL,
  created_at INTEGER NOT NULL DEFAULT (unixepoch() * 1000)
);

-- "Show me all notes for this SP" hot path.
-- Used by the H3 activity views (future).
CREATE INDEX IF NOT EXISTS service_provider_notes_sp_id_idx
  ON service_provider_notes (service_provider_id);

-- "Latest notes for this assignment" hot path.
-- Used by the GET /api/sp/jobs/:id endpoint.
CREATE INDEX IF NOT EXISTS service_provider_notes_assignment_id_idx
  ON service_provider_notes (service_provider_assignment_id);

-- "Per-org per-day notes" H3 hot path.
-- Used by the H3 activity page (post-H2f.2).
CREATE INDEX IF NOT EXISTS service_provider_notes_org_created_idx
  ON service_provider_notes (org_id, created_at);

-- ============================================================================
-- service_provider_photos
-- ============================================================================

CREATE TABLE IF NOT EXISTS service_provider_photos (
  id TEXT PRIMARY KEY,
  service_provider_id TEXT NOT NULL REFERENCES service_providers(id) ON DELETE CASCADE,
  service_provider_assignment_id TEXT NOT NULL REFERENCES service_provider_assignments(id) ON DELETE CASCADE,
  -- Denormalized for fast org-scoped queries. Resolved at
  -- insert time from the assignment → service_provider join.
  org_id TEXT NOT NULL,
  -- Canonical R2 path: `sp-photos/{orgId}/{spId}/{photoId}-{filename}`.
  -- The public URL is built from this via lib/r2.ts (getPhotoUrl).
  r2_key TEXT NOT NULL,
  -- Original filename from the upload (for display in the UI).
  -- Nullable: a curl-based upload might not include a filename.
  filename TEXT,
  -- Content-Type the SP uploaded (e.g. "image/jpeg", "image/png").
  -- Nullable: same reason as filename.
  content_type TEXT,
  -- File size in bytes. Nullable: the streaming flow may not know
  -- the exact size in advance (it reads from the request body).
  -- The route handler reads c.req.raw.body and uses body.byteLength
  -- after the read completes.
  size_bytes INTEGER,
  -- Upload lifecycle. 'pending' is reserved for the future
  -- pre-signed AR flow; v1 always writes 'uploaded' in one step.
  status TEXT NOT NULL DEFAULT 'uploaded' CHECK (status IN ('pending', 'uploaded')),
  -- When the bytes hit R2. Same as created_at in v1 (the streaming
  -- flow uploads + writes in one step). Kept separate so the
  -- future pre-signed flow can record "presigned at" vs "actually
  -- uploaded at" distinctly without a schema migration.
  uploaded_at INTEGER,
  created_at INTEGER NOT NULL DEFAULT (unixepoch() * 1000)
);

-- "Show me all photos for this SP" hot path.
-- Used by the H3 activity views (future).
CREATE INDEX IF NOT EXISTS service_provider_photos_sp_id_idx
  ON service_provider_photos (service_provider_id);

-- "Latest photos for this assignment" hot path.
-- Used by the GET /api/sp/jobs/:id endpoint.
CREATE INDEX IF NOT EXISTS service_provider_photos_assignment_id_idx
  ON service_provider_photos (service_provider_assignment_id);

-- "Per-org per-day photos" H3 hot path.
-- Used by the H3 activity page (post-H2f.2).
CREATE INDEX IF NOT EXISTS service_provider_photos_org_created_idx
  ON service_provider_photos (org_id, created_at);
