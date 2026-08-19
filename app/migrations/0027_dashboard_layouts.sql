-- Migration hardened with IF NOT EXISTS guards (2026-08-19).
-- Idempotent: re-running against a DB with the schema already applied
-- is a no-op. See scripts/idempotent-migrate.ts for the runner.

-- Per-org dashboard layout persistence (DASHBOARD-V2.md).
--
-- One row per org. `layout_json` is a JSON blob holding the v1
-- widget arrangement + future drag-and-drop state. v1 ships with
-- a fixed default layout (the 6 widgets in the 12-col positions
-- from DASHBOARD-V2.md §"Data widget row") and PR 1 has no
-- editor — this row exists so the v2 editor lands without a
-- migration. The blob shape is documented in DASHBOARD-V2.md
-- §"Data model" so changes are versioned.
--
-- `updated_by` is the user (member) who last edited the layout.
-- It exists even though v1 has no editor, because the FK to
-- `user(id)` needs to be there from day one. The column is
-- nullable so the v1 INSERT-from-default can skip it.
--
-- Hand-written migration. The repo's drizzle-kit is in a
-- broken state (snapshots 0011/0012 are malformed; 0008-0010
-- + 0013-0026 are raw SQL without snapshots) so all migrations
-- since 0013 have been written by hand. See PR 1 commit.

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
