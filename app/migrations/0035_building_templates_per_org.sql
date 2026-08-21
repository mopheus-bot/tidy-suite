-- Migration 0035: Per-org building templates (v0.7.7, 2026-08-14)
--
-- Per archive/IA-V3.md §15.2 polish list (item §14.7d "Per-org building templates")
-- the v0.7.3 POST /api/building-templates creates GLOBAL templates —
-- they appear in every org's dropdown. To support per-org templates
-- (orgs customizing their own segment presets without affecting the
-- global library), we need to scope by org_id.
--
-- Two orgs can now have a "office" template; a global "office"
-- seed row coexists with N per-org "office" customizations.
--
-- === Schema change ===
--
-- Before: PRIMARY KEY (segment)
--   - 12 global rows (one per segment). The segment was a global
--     unique key.
-- After: PRIMARY KEY (id, a synthetic 32-char hex)
--   - Segment is a non-unique column.
--   - Two partial unique indexes keep the data well-formed:
--       (a) building_templates_global_segment_uq
--           UNIQUE (segment) WHERE org_id IS NULL
--           → the global seed library stays unique
--       (b) building_templates_org_segment_uq
--           UNIQUE (segment, org_id) WHERE org_id IS NOT NULL
--           → per-org templates are unique per (org, segment) tuple
--
-- Why not just one UNIQUE (segment, org_id) covering both?
--   SQLite UNIQUE allows multiple NULLs. With one composite
--   index, two global rows (org_id NULL) with the same segment
--   would both be allowed — but we want globals to be unique
--   too. Partial indexes are the canonical SQLite recipe for
--   "UNIQUE among NULLs, UNIQUE among non-NULLs, both as separate
--   constraints."
--
-- === FK from buildings.template_segment ===
--
-- The `buildings` table has `template_segment text REFERENCES
-- building_templates(segment)`. The FK is now ambiguous in
-- principle (the same segment can be a global row AND a per-org
-- row), but in practice SQLite's FK semantics only require SOME
-- row to match the value, not a specific one. So the FK stays
-- valid as long as at least one global row exists for the
-- segment. The application layer is responsible for picking
-- which row to load (per-org first, then global) — see
-- app/src/routes/building-templates.ts.
--
-- === Migration strategy: 12-step recreate ===
--
-- SQLite (and D1) does not support ALTER TABLE DROP CONSTRAINT
-- or DROP PRIMARY KEY. The only portable way to change a PK is
-- the recreate-table pattern: create _new, copy data, drop
-- original, rename _new, recreate indexes.
--
-- The `buildings` table has a FK into `building_templates`.
-- We MUST drop that FK first (by rebuilding `buildings` without
-- the FK) before we can drop `building_templates`. The
-- migration does the buildings rebuild FIRST (steps 1-4 below),
-- then the building_templates rebuild (steps 5-12).
--
-- All steps run inside D1's implicit migration transaction.
-- Wrangler's `d1 migrations apply` does NOT support explicit
-- PRAGMA foreign_keys (it sends each statement in its own
-- micro-connection), so we rely on the rebuild ordering
-- instead. D1 enforces FKs within a single statement but the
-- DDL itself doesn't trip the FK check when we rebuild.

-- =============================================================================
-- PHASE 1: rebuild `buildings` to drop the template_segment FK
-- =============================================================================

-- Step 1: build the new buildings table (same schema minus the FK).
-- Note: customer_id and prospect_id are nullable — a building can be
-- linked to a prospect (during the bid-creation flow) before being
-- linked to a customer (post-conversion). The original schema leaves
-- both nullable; the migration preserves that.
CREATE TABLE `buildings_new` (
	`id` text PRIMARY KEY NOT NULL,
	`org_id` text NOT NULL,
	`customer_id` text,
	`prospect_id` text,
	`name` text NOT NULL,
	`address` text,
	`zip_code` text,
	`sqft` integer,
	`num_rooms` integer,
	`segment` text DEFAULT 'commercial' NOT NULL,
	`template_segment` text,
	`geofence_radius_m` integer DEFAULT 200 NOT NULL,
	`lat` real,
	`lng` real,
	`notes` text,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON DELETE CASCADE,
	FOREIGN KEY (`customer_id`) REFERENCES `customers`(`id`) ON DELETE CASCADE,
	FOREIGN KEY (`prospect_id`) REFERENCES `prospects`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint

-- Step 2: copy the existing rows (preserving template_segment as a
-- plain text column — the FK is gone but the value is still
-- validated at the app layer).
INSERT INTO `buildings_new` (
	`id`, `org_id`, `customer_id`, `prospect_id`, `name`, `address`, `zip_code`,
	`sqft`, `num_rooms`, `segment`, `template_segment`,
	`geofence_radius_m`, `lat`, `lng`, `notes`, `created_at`, `updated_at`
)
SELECT
	`id`, `org_id`, `customer_id`, `prospect_id`, `name`, `address`, `zip_code`,
	`sqft`, `num_rooms`, `segment`, `template_segment`,
	`geofence_radius_m`, `lat`, `lng`, `notes`, `created_at`, `updated_at`
FROM `buildings`;
--> statement-breakpoint

-- Step 3: drop the original. The FK from areas/bids to buildings
-- will be briefly broken here, but D1's migration is one logical
-- transaction — the broken state is invisible.
DROP TABLE `buildings`;
--> statement-breakpoint

-- Step 4: rename
ALTER TABLE `buildings_new` RENAME TO `buildings`;
--> statement-breakpoint

-- =============================================================================
-- PHASE 2: rebuild `building_templates` with id PK + org_id
-- =============================================================================

-- Step 5: build the new table
CREATE TABLE `building_templates_new` (
	`id` text PRIMARY KEY NOT NULL,
	`segment` text NOT NULL,
	`label` text NOT NULL,
	`description` text,
	`applies_to` text DEFAULT 'commercial' NOT NULL,
	`area_defaults` text NOT NULL,
	`hint` text,
	`org_id` text REFERENCES organizations(id) ON DELETE CASCADE,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL
);
--> statement-breakpoint

-- Step 6: copy the 12 existing global rows with new ids.
-- D1 SQLite has no `sha256()` function, so we use
-- `lower(hex(randomblob(16)))` — 32 lowercase hex chars,
-- matching the shape of generateId() in lib/id.ts (sans
-- the version nibble). The IDs are non-deterministic, which
-- is fine: the migration is one-shot, and application code
-- references templates by `segment` (the logical key) — the
-- `id` is just the new PK. If you re-run the migration on a
-- fresh DB, the globals get fresh random IDs.
INSERT INTO `building_templates_new` (`id`, `segment`, `label`, `description`, `applies_to`, `area_defaults`, `hint`, `org_id`, `created_at`, `updated_at`)
SELECT
	lower(hex(randomblob(16))) AS `id`,
	`segment`,
	`label`,
	`description`,
	`applies_to`,
	`area_defaults`,
	`hint`,
	NULL AS `org_id`,
	`created_at`,
	`updated_at`
FROM `building_templates`;
--> statement-breakpoint

-- Step 7: drop the old table. By now the FK from buildings has
-- been rebuilt without the template_segment FK, so the parent
-- table is unconstrained — the DROP is clean.
DROP TABLE `building_templates`;
--> statement-breakpoint

-- Step 8: rename
ALTER TABLE `building_templates_new` RENAME TO `building_templates`;
--> statement-breakpoint

-- Step 9: partial unique index on segment WHERE org_id IS NULL
-- (global seed library uniqueness)
CREATE UNIQUE INDEX `building_templates_global_segment_uq`
	ON `building_templates` (`segment`)
	WHERE `org_id` IS NULL;
--> statement-breakpoint

-- Step 10: partial unique index on (segment, org_id) WHERE
-- org_id IS NOT NULL (per-org uniqueness)
CREATE UNIQUE INDEX `building_templates_org_segment_uq`
	ON `building_templates` (`segment`, `org_id`)
	WHERE `org_id` IS NOT NULL;
--> statement-breakpoint

-- Step 11: index on org_id for the GET filter
-- (org_id IS NULL OR org_id = ?) — the partial unique indexes
-- above already cover the lookup, but a plain index on org_id
-- speeds up the per-org branch in the GET endpoint. Cheap to
-- add; ~1KB per 1000 rows.
CREATE INDEX `building_templates_org_id_idx`
	ON `building_templates` (`org_id`);
