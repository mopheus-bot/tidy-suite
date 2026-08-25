-- Migration 0083: building_measurements table
--                  (v2 M4 iOS Scanner Session 1, 2026-08-23)
--
-- Per M4-IOS-AR-MOBILE.md §2.1: the AR room scanner captures a
-- building's geometry (total sqft + per-surface breakdown + .usdz
-- file) and posts the result to /api/buildings/:id/measurements.
-- This table stores the measurement rows. The .usdz file lives in
-- R2 (tidy-scans bucket) and the r2_usdz_key column references it.
--
-- Schema:
--   id                   32-char hex PK (generateId from lib/id.ts).
--   org_id               The owning org. Cross-org isolation is
--                        enforced at the route layer; the column is
--                        denormalized for index-friendly scans.
--   building_id          FK to buildings(id) ON DELETE CASCADE.
--                        Deleting a building deletes its scans.
--   total_sqft           Computed from room.floors (width × length,
--                        m² → sqft via × 10.7639). NOT NULL.
--   surfaces             JSON [{ category, sqft }]. NOT NULL (empty
--                        array is fine when the scanner couldn't
--                        classify surfaces).
--   rooms                JSON [{ label, lengthM, widthM, heightM,
--                        sqft }]. NOT NULL default '[]'. Populated
--                        in v1.1 of the iOS app when per-room
--                        detection ships.
--   captured_at          Device clock when the scan completed
--                        (unix-ms). The server uses this, NOT
--                        created_at, because the device clock is
--                        what the user saw during the scan.
--   captured_by_user_id  FK to user(id) ON DELETE RESTRICT. The crew
--                        member who captured the scan. RESTRICT
--                        because deleting a user shouldn't delete
--                        their scans (audit trail).
--   source               'mobile_scanner' (v1). Future values:
--                        'office_scanner' (estimator on-site,
--                        Session 3), 'manual' (operator entered
--                        by hand, polish).
--   r2_usdz_key          The .usdz RoomPlan file in the tidy-scans
--                        bucket. NULL until Session 2 wires the
--                        upload.
--   notes                Free text the crew can add at submit time
--                        ("loading dock 2, ask for Maria").
--   created_at           Server-side insert timestamp (unix-ms).
--
-- Indexes:
--   (org_id, building_id)  — the "show me all scans for this building"
--                            query (web app building detail page +
--                            iOS recent-scans list).
--   (org_id, captured_at)  — the recent-scans list per org (iOS
--                            Scanner tab "Recent" section, Session 2).
--
-- Why hand-written (not pnpm db:generate):
--   Follows the M3.5 / M4 precedent of hand-writing new tables so
--   the generated migration matches what we want + IF NOT EXISTS
--   guards are always present (the idempotent runner requires them
--   per app/migrations/AGENTS.md).

CREATE TABLE IF NOT EXISTS building_measurements (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL,
  building_id TEXT NOT NULL,
  total_sqft REAL NOT NULL,
  surfaces TEXT NOT NULL DEFAULT '[]',
  rooms TEXT NOT NULL DEFAULT '[]',
  captured_at INTEGER NOT NULL,
  captured_by_user_id TEXT NOT NULL,
  source TEXT NOT NULL CHECK (source IN ('mobile_scanner', 'office_scanner', 'manual')),
  r2_usdz_key TEXT,
  notes TEXT,
  created_at INTEGER NOT NULL DEFAULT (unixepoch() * 1000),
  FOREIGN KEY (building_id) REFERENCES buildings (id) ON DELETE CASCADE,
  FOREIGN KEY (captured_by_user_id) REFERENCES user (id) ON DELETE RESTRICT
);

CREATE INDEX IF NOT EXISTS idx_building_measurements_org_building
  ON building_measurements (org_id, building_id);

CREATE INDEX IF NOT EXISTS idx_building_measurements_org_captured_at
  ON building_measurements (org_id, captured_at);

-- Migration 0083 (part 2): scan_photos table
--
-- Reference photos the crew snaps during an AR scan (damage,
-- stains, special instructions). Attach to the
-- building_measurement, NOT the schedule_entry, because the
-- scan is the unit of work. Mirrors the M3.5 §1.4 job_photos
-- shape but with scan-specific kinds ('before_scan',
-- 'during_scan', 'after_scan', 'detail'). Status flow is the
-- same: 'pending' → 'uploaded' (or 'failed' if the client
-- wants to flag a broken upload).
--
-- Schema:
--   id                   32-char hex PK (generateId from lib/id.ts).
--   org_id               The owning org. Denormalized for
--                        index-friendly scans.
--   measurement_id       FK to building_measurements(id) ON DELETE
--                        CASCADE. Deleting a measurement deletes
--                        its photos.
--   kind                 'before_scan' | 'during_scan' | 'after_scan'
--                        | 'detail'. 'detail' is the default — for
--                        closeups of specific issues (damage,
--                        material type, etc.) that don't fit a
--                        before/after timeline.
--   r2_key               The R2 object key under
--                        `tidy-scans/{orgId}/{measurementId}/{photoId}.jpg`.
--                        Lifecycle: 7-year retention (R2 bucket
--                        policy + a D1 cron that NULLs the r2_key
--                        after retention expires).
--   lat                  Captured GPS lat (nullable; not every
--                        device has GPS permission).
--   lng                  Captured GPS lng (same nullability).
--   captured_at          Device clock when the photo was taken
--                        (unix-ms).
--   captured_by_user_id  FK to user(id) ON DELETE SET NULL so a
--                        deactivated crew member doesn't cascade-
--                        delete their scan photos.
--   status               'pending' (initiate only) | 'uploaded'
--                        (bytes uploaded + commit fired) | 'failed'
--                        (client flagged a broken upload).
--   created_at           Server-side insert timestamp (unix-ms).
--
-- Indexes:
--   (org_id, measurement_id) — the "show me all photos for this
--                              measurement" query (building detail
--                              page + iOS scan-result popover).
--   (org_id, captured_at)    — the retention cron + the recent
--                              scans list.

CREATE TABLE IF NOT EXISTS scan_photos (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL,
  measurement_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('before_scan', 'during_scan', 'after_scan', 'detail')),
  r2_key TEXT NOT NULL,
  lat REAL,
  lng REAL,
  captured_at INTEGER NOT NULL,
  captured_by_user_id TEXT,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'uploaded', 'failed')),
  created_at INTEGER NOT NULL DEFAULT (unixepoch() * 1000),
  FOREIGN KEY (measurement_id)
    REFERENCES building_measurements (id) ON DELETE CASCADE,
  FOREIGN KEY (captured_by_user_id)
    REFERENCES user (id) ON DELETE SET NULL
);

CREATE INDEX IF NOT EXISTS idx_scan_photos_org_measurement
  ON scan_photos (org_id, measurement_id);

CREATE INDEX IF NOT EXISTS idx_scan_photos_org_captured_at
  ON scan_photos (org_id, captured_at);
