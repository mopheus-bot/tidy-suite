-- Migration hardened with IF NOT EXISTS guards (2026-08-19).
-- Idempotent: re-running against a DB with the schema already applied
-- is a no-op. See scripts/idempotent-migrate.ts for the runner.

-- Per-org dashboard layout persistence (docs/DASHBOARD-WIDGET-DENSITY.md).
--
-- One row per org. `layout_json` is a JSON blob holding the
-- Widget arrangement + future drag-and-drop state. ships with
-- a fixed default layout (the 6 widgets in the 12-col positions
-- From docs/DASHBOARD-WIDGET-DENSITY.md and has no
-- Editor — this row exists so the editor lands without a
-- Migration. The blob shape is documented in docs/DASHBOARD-WIDGET-DENSITY.md
-- So changes are versioned.
--
-- `updated_by` is the user (member) who last edited the layout.
-- It exists even though has no editor, because the FK to
-- `user(id)` needs to be there from day one. The column is
-- Nullable so the INSERT-from-default can skip it.
--
-- Hand-written migration. The repo's drizzle-kit is in a
-- broken state (snapshots 0011/0012 are malformed; 0008-0010
-- + 0013-0026 are raw SQL without snapshots) so all migrations
-- Since 0013 have been written by hand. See commit.

CREATE TABLE IF NOT EXISTS dashboard_layouts (
  org_id        TEXT PRIMARY KEY,
  layout_json   TEXT NOT NULL,
  updated_by    TEXT,
  updated_at    INTEGER NOT NULL DEFAULT (unixepoch() * 1000),
  created_at    INTEGER NOT NULL DEFAULT (unixepoch() * 1000),
  FOREIGN KEY (org_id) REFERENCES organizations(id) ON DELETE CASCADE,
  FOREIGN KEY (updated_by) REFERENCES user(id) ON DELETE SET NULL
);

CREATE INDEX IF NOT EXISTS idx_dashboard_layouts_updated_by ON dashboard_layouts(updated_by);
