-- Level 2 / LLM-SHIFT-PLAN.md §Level 2: building-layout templates.
-- One row per segment (Office, Medical, School, Restaurant, ...).
-- The bid builder uses this table when an operator picks a building
-- with no areas — offers to pre-populate from `area_defaults`.
--
-- Also adds `buildings.template_segment` so existing buildings can
-- link to their layout template (nullable, no default, so existing
-- rows are not broken).
--
-- Hand-written 2026-08-09 to skip drizzle-kit's broken journal state.
-- See commit message for the journal fix.

CREATE TABLE `building_templates` (
	`segment` text PRIMARY KEY NOT NULL,
	`label` text NOT NULL,
	`description` text,
	`applies_to` text DEFAULT 'commercial' NOT NULL,
	`area_defaults` text NOT NULL,
	`hint` text,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL
);
--> statement-breakpoint
ALTER TABLE `buildings` ADD `template_segment` text REFERENCES building_templates(segment);
