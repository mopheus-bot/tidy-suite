/**
 * Tests for v0.7.7 per-org building templates (migration 0035).
 *
 * The previous v0.7.3 implementation had the `building_templates`
 * table scoped to global seed data only — every template was visible
 * to every org. Per the IA-V3 §15.2 polish list, the v0.7.7 migration
 * adds an `org_id` column so operators can customize a segment for
 * their own org without affecting the global library.
 *
 * These tests verify:
 *   1. The schema has the new `id` PK + `orgId` column.
 *   2. The two partial unique indexes are declared (global segment
 *      uniqueness + per-org segment uniqueness).
 *   3. The migration file exists and contains the expected SQL.
 *   4. The journal entry for migration 0035 is correct.
 *   5. The GET route filters by `org_id IS NULL OR org_id = activeOrg`.
 *   6. The POST route sets `org_id = activeOrg.id` (per-org by default).
 *
 * Why source-read tests: the per-org behavior is a SQL contract
 * more than a unit-testable behavior. The DB layer is the source
 * of truth; these tests lock the SQL shape so a refactor that
 * silently drops the filter or the per-org insert fails fast.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const SCHEMA_PATH = join(__dirname, '..', 'db', 'schema.ts');
const ROUTE_PATH = join(__dirname, '..', 'routes', 'building-templates.ts');
const MIGRATION_PATH = join(__dirname, '..', '..', 'migrations', '0035_building_templates_per_org.sql');
const JOURNAL_PATH = join(__dirname, '..', '..', 'migrations', 'meta', '_journal.json');

describe('v0.7.7 — per-org building templates', () => {
  const schemaSource = readFileSync(SCHEMA_PATH, 'utf-8');
  const routeSource = readFileSync(ROUTE_PATH, 'utf-8');
  const migrationSource = readFileSync(MIGRATION_PATH, 'utf-8');
  const journal = JSON.parse(readFileSync(JOURNAL_PATH, 'utf-8')) as {
    entries: Array<{ idx: number; tag: string; when: number }>;
  };

  describe('schema (app/src/db/schema.ts)', () => {
    it('declares `id` as the primary key on buildingTemplates', () => {
      // The previous v0.7.3 schema had `segment: text(\'segment\').primaryKey()`.
      // The new schema must have `id` as the PK so multiple rows can
      // share a segment (one global + N per-org customizations).
      expect(schemaSource).toMatch(
        /export const buildingTemplates[\s\S]*?id:\s*text\('id'\)\.primaryKey\(\)/,
      );
    });

    it('declares `orgId` as a nullable text column referencing organizations.id', () => {
      // The new column. Nullable so global seed rows keep org_id = NULL.
      // FK to organizations(id) with ON DELETE CASCADE so per-org
      // customizations go away with the org.
      expect(schemaSource).toMatch(
        /orgId:\s*text\('org_id'\)\.references\(\(\)\s*=>\s*organizations\.id,\s*\{\s*onDelete:\s*'cascade'\s*\}\)/,
      );
    });

    it('declares segment as NOT NULL but NOT the primary key', () => {
      // The segment is the logical key; it's not unique by itself
      // any more. The two partial unique indexes below enforce the
      // actual uniqueness constraints.
      const block = schemaSource.match(
        /export const buildingTemplates[\s\S]*?\}\),?\s*$/m,
      );
      expect(block, 'buildingTemplates declaration not found').not.toBeNull();
      if (block) {
        // `segment: text('segment').notNull()` — present, but no `.primaryKey()`
        expect(block[0]).toMatch(/segment:\s*text\('segment'\)\.notNull\(\)/);
        expect(block[0]).not.toMatch(/segment:\s*text\('segment'\)\.primaryKey\(\)/);
      }
    });

    it('declares the global-segment partial unique index', () => {
      // `WHERE org_id IS NULL` keeps the global seed library unique.
      expect(schemaSource).toMatch(
        /uniqueIndex\('building_templates_global_segment_uq'\)[\s\S]*?\.on\(t\.segment\)[\s\S]*?\.where\(sql`[^`]*orgId[^`]*IS NULL`\)/,
      );
    });

    it('declares the per-org-segment partial unique index', () => {
      // `WHERE org_id IS NOT NULL` keeps per-org (segment, org_id) unique.
      expect(schemaSource).toMatch(
        /uniqueIndex\('building_templates_org_segment_uq'\)[\s\S]*?\.on\(t\.segment,\s*t\.orgId\)[\s\S]*?\.where\(sql`[^`]*orgId[^`]*IS NOT NULL`\)/,
      );
    });
  });

  describe('migration 0035', () => {
    it('creates a new table with `id` PK + `org_id` column', () => {
      // The recreate-table pattern (12-step, hand-written). The
      // migration file is the source of truth for the prod schema.
      expect(migrationSource).toMatch(/CREATE TABLE (IF NOT EXISTS)?`building_templates_new`/);
      expect(migrationSource).toMatch(/`id`\s+text\s+PRIMARY KEY\s+NOT NULL/);
      expect(migrationSource).toMatch(/`org_id`\s+text\s+REFERENCES\s+organizations\(id\)\s+ON DELETE CASCADE/);
    });

    it('drops the old table and renames the new one', () => {
      // The 12-step recreate pattern.
      expect(migrationSource).toMatch(/DROP TABLE\s+`building_templates`/);
      expect(migrationSource).toMatch(/ALTER TABLE\s+`building_templates_new`\s+RENAME TO\s+`building_templates`/);
    });

    it('rebuilds the `buildings` table before building_templates (FK ordering trap)', () => {
      // The `buildings` table has a FK pointing to building_templates.
      // SQLite won't let us drop the parent table while a child FK is
      // in scope. The migration works around this by rebuilding
      // `buildings` FIRST (dropping the FK), then rebuilding
      // `building_templates`. The order matters — verify the
      // buildings_new block appears before building_templates_new
      // in the migration source.
      const buildingsIdx = migrationSource.indexOf('CREATE TABLE `buildings_new`');
      const btIdx = migrationSource.indexOf('CREATE TABLE `building_templates_new`');
      expect(buildingsIdx, 'buildings_new block not found').toBeGreaterThan(0);
      expect(btIdx, 'building_templates_new block not found').toBeGreaterThan(0);
      expect(buildingsIdx, 'buildings must be rebuilt BEFORE building_templates (FK ordering)').toBeLessThan(btIdx);
    });

    it('rebuilds the `buildings` table without the template_segment FK', () => {
      // After the migration, `segment` is no longer UNIQUE in
      // building_templates, so the existing FK from
      // buildings.template_segment is invalid. The migration
      // rebuilds `buildings` without that FK.
      expect(migrationSource).toMatch(/CREATE TABLE (IF NOT EXISTS)?`buildings_new`/);
      expect(migrationSource).toMatch(/ALTER TABLE\s+`buildings_new`\s+RENAME TO\s+`buildings`/);
      // The new buildings table does NOT have a FK on template_segment.
      // Check by looking for the FOREIGN KEY block: it should reference
      // organizations + customers, NOT building_templates.
      const buildingsNewBlock = migrationSource.match(/CREATE TABLE (IF NOT EXISTS)?`buildings_new`[\s\S]*?FOREIGN KEY \(`org_id`\) REFERENCES `organizations`[\s\S]*?FOREIGN KEY \(`customer_id`\) REFERENCES `customers`/);
      expect(buildingsNewBlock, 'buildings_new should FK organizations + customers only').not.toBeNull();
    });

    it('adds the two partial unique indexes + the org_id lookup index', () => {
      expect(migrationSource).toMatch(/CREATE UNIQUE INDEX (IF NOT EXISTS)?\s*`building_templates_global_segment_uq`/);
      expect(migrationSource).toMatch(/CREATE UNIQUE INDEX (IF NOT EXISTS)?\s*`building_templates_org_segment_uq`/);
      expect(migrationSource).toMatch(/CREATE INDEX (IF NOT EXISTS)?\s*`building_templates_org_id_idx`/);
    });

    it('backfills the 12 global rows with random hex ids + org_id NULL', () => {
      // The INSERT ... SELECT from the old table.
      expect(migrationSource).toMatch(/INSERT INTO\s+`building_templates_new`/);
      // randomblob(16) → 32 hex chars → same shape as generateId().
      // Use a string match (not a regex with literal parens) to
      // sidestep the regex escape issues with balanced parens.
      expect(migrationSource).toContain('lower(hex(randomblob(16)))');
      // The existing globals get org_id = NULL (per the migration).
      expect(migrationSource).toMatch(/NULL\s+AS\s+`org_id`/);
    });
  });

  describe('migration journal (meta/_journal.json)', () => {
    it('has an entry for migration 0035 with idx 32', () => {
      // The journal must reference 0035 so drizzle-kit / wrangler
      // picks it up. The AGENTS.md convention: hand-add a new entry
      // when writing a new migration. Missing the entry means
      // `pnpm db:migrate:prod` won't apply the migration.
      const entry = journal.entries.find((e) => e.tag === '0035_building_templates_per_org');
      expect(entry, 'migration 0035 not in journal').toBeDefined();
      if (entry) {
        expect(entry.idx).toBeGreaterThan(31);
      }
    });
  });

  describe('route (app/src/routes/building-templates.ts)', () => {
    it('GET filters by `org_id IS NULL OR org_id = activeOrg`', () => {
      // The filter is the heart of the per-org behavior — every
      // org sees globals + their own customs, no one else's.
      // We look for both branches of the OR in the GET handler.
      expect(routeSource).toMatch(/isNull\(schema\.buildingTemplates\.orgId\)/);
      expect(routeSource).toMatch(/eq\(schema\.buildingTemplates\.orgId,\s*activeOrg\.id\)/);
    });

    it('GET serializes orgId on each template so the client can badge customs', () => {
      // The serialize() helper exposes orgId so the page can show
      // a "Custom" badge on per-org cards.
      expect(routeSource).toMatch(/orgId:\s*t\.orgId/);
    });

    it('POST sets orgId = activeOrg.id (per-org by default, not global)', () => {
      // The previous v0.7.3 behavior was to create a GLOBAL template
      // (visible to every org). The v0.7.7 fix is to always create
      // a per-org template (orgId = activeOrg.id). The comment in
      // the route file explains why — globals are seed-only.
      expect(routeSource).toMatch(/orgId:\s*activeOrg\.id/);
    });

    it('POST generates a new id with generateId()', () => {
      // The id is generated at the app layer, matching the shape
      // of the migration's randomblob(16) ids. The POST must call
      // generateId() and pass the result as `id` in the insert.
      expect(routeSource).toMatch(/const id = generateId\(\)/);
      expect(routeSource).toMatch(/\.values\(\{[\s\S]*?id,[\s\S]*?segment,[\s\S]*?\}\)/);
    });

    it('POST uniqueness check is per-(segment, org_id), not per-segment', () => {
      // The old check was "no global has this segment yet". The
      // new check is "this org doesn't already have a per-org
      // row for this segment". Two globals with the same segment
      // is fine; a per-org with the same segment as a global is
      // fine (and is the whole point).
      // The check should be: WHERE segment = ? AND org_id = activeOrg.id
      expect(routeSource).toMatch(
        /and\(\s*eq\(schema\.buildingTemplates\.segment,\s*segment\),\s*eq\(schema\.buildingTemplates\.orgId,\s*activeOrg\.id\)/,
      );
    });
  });

  describe('buildings.ts — template lookup on PATCH /api/buildings/:id', () => {
    const buildingsSource = readFileSync(
      join(__dirname, '..', 'routes', 'buildings.ts'),
      'utf-8',
    );

    it('looks up per-org first, then falls back to global', () => {
      // When applying a template to a building, the per-org
      // customization wins. If none, the global is used.
      // The lookup must be in this order so the org's
      // customization shadows the global.
      const perOrgIdx = buildingsSource.indexOf('eq(schema.buildingTemplates.orgId, orgId)');
      const globalIdx = buildingsSource.indexOf('isNull(schema.buildingTemplates.orgId)');
      expect(perOrgIdx).toBeGreaterThan(0);
      expect(globalIdx).toBeGreaterThan(0);
      expect(perOrgIdx, 'per-org lookup must come before the global fallback').toBeLessThan(globalIdx);
    });
  });

  describe('schema — buildings.templateSegment FK is dropped', () => {
    it('schema.ts does NOT reference buildingTemplates.segment from templateSegment', () => {
      // v0.7.7: the FK is dropped because segment is no longer
      // UNIQUE. The application layer is responsible for
      // validating the segment at write time.
      const templateSegmentBlock = schemaSource.match(
        /templateSegment:[\s\S]*?notes: text/,
      );
      expect(templateSegmentBlock, 'templateSegment declaration not found').not.toBeNull();
      if (templateSegmentBlock) {
        expect(templateSegmentBlock[0]).not.toMatch(/references\(/);
        expect(templateSegmentBlock[0]).not.toMatch(/onDelete/);
        expect(templateSegmentBlock[0]).toMatch(/text\('template_segment'\)/);
      }
    });
  });
});
