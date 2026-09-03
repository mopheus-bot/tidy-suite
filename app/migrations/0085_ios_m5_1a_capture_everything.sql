-- Migration 0085: iOS M5.1a — "Capture everything" AR scanner
--                  (v2 M4 iOS Phase 2, 2026-09-03,
--                  https://docs/M4-IOS-M5-CAPTURE-EVERYTHING.md)
--
-- Per M4-IOS-M5-CAPTURE-EVERYTHING.md §3 (the data model):
--   - building_measurements gains 4 new TEXT columns (JSON-encoded
--     per the existing D1 SQLite pattern) and 3 scalar columns.
--   - captured_objects: array of {id, category, confidence, dimensions,
--     transform, attributes, story, parentIdentifier} — one per
--     RoomPlan Object (chair, table, sink, etc., 16 categories).
--   - sections: array of {label, center, story} — one per RoomPlan
--     Section (kitchen, bedroom, etc., 6 labels).
--   - room_identifier: the top-level CapturedRoom.identifier UUID.
--     The cross-reference key for the M5.4 building cache.
--   - story: the CapturedRoom.story int (iOS 17+). Multi-floor.
--   - schema_version: the CapturedRoom.version int (iOS 17+). Forward
--     compat.
--   - measurement_payload: sidecar JSON for future fields. Anything
--     we add to ScanResult in the future that doesn't justify a
--     dedicated column lands here. The "now" shape includes
--     surfaceConfidence (per-surface high/medium/low) + doorIsOpenCount
--     (number of doors currently open) — both are too granular for
--     a column but useful for the M5.2 review UI.
--
-- Backward compatibility:
--   - All new columns have sensible defaults (empty array, null). Old
--     iOS clients posting to this endpoint still work (they don't
--     send the new fields, the server ignores them, the columns
--     keep their defaults).
--   - Old clients reading from this endpoint get the new fields
--     added to the response (with defaults). They ignore the extras.
--
-- Why a sidecar instead of just adding more columns:
--   - The schema may grow by another 5-10 fields in M5.2 / M5.3 / M5.4.
--     - per-object pricing rules (M5.3)
--     - polygonCorners (M5.1b)
--     - completedEdges (M5.2)
--     - parentIdentifier (M5.2)
--     - curve (M5.1b)
--   - Adding a column per field means a migration per field. The
--     measurement_payload sidecar keeps the schema stable for
--     forward-compat additions.

ALTER TABLE building_measurements ADD COLUMN captured_objects TEXT NOT NULL DEFAULT '[]';
ALTER TABLE building_measurements ADD COLUMN sections TEXT NOT NULL DEFAULT '[]';
ALTER TABLE building_measurements ADD COLUMN room_identifier TEXT;
ALTER TABLE building_measurements ADD COLUMN story INTEGER;
ALTER TABLE building_measurements ADD COLUMN schema_version INTEGER;
ALTER TABLE building_measurements ADD COLUMN measurement_payload TEXT NOT NULL DEFAULT '{}';

-- The room_identifier lookup is for the M5.4 building cache ("this
-- building's last measurement had identifier X — match on the next
-- scan"). The index speeds up "find the measurement with identifier X"
-- without scanning the whole table.
CREATE INDEX IF NOT EXISTS idx_building_measurements_room_identifier
  ON building_measurements (room_identifier)
  WHERE room_identifier IS NOT NULL;
