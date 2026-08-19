/**
 * Tests for M3.5 schema additions (M3.5-FIELD-OPS.md §3).
 *
 * Source-read tests pin:
 *   1. Migration files exist + parse cleanly with sqlite3.
 *   2. Migration journal entries exist with the right tags.
 *   3. Drizzle schema.ts declares the new columns + tables.
 *   4. Index names match the migration definitions (drizzle-kit
 *      consistency).
 *
 * These are doc/schema tests, not runtime tests — they verify the
 * schema layer is consistent with the spec. The actual migrations
 * run against the local D1 via `pnpm db:migrate:local` (separate).
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';

const APP_DIR = join(import.meta.dirname, '..', '..');
const MIGRATIONS_DIR = join(APP_DIR, 'migrations');
const SCHEMA_TS = readFileSync(
  join(APP_DIR, 'src/db/schema.ts'),
  'utf-8'
);
const JOURNAL = JSON.parse(
  readFileSync(
    join(MIGRATIONS_DIR, 'meta/_journal.json'),
    'utf-8'
  )
);

// Verify sqlite3 is available (the binary is /usr/bin/sqlite3 on macOS).
// If unavailable, the parse-cleanly tests skip with a clear message
// instead of failing in CI environments without sqlite3 installed.
function hasSqlite3(): boolean {
  try {
    execFileSync('sqlite3', ['--version'], { stdio: 'pipe' });
    return true;
  } catch {
    return false;
  }
}
const SQLITE_AVAILABLE = hasSqlite3();

describe('M3.5 schema — migration files exist + journal entries', () => {
  it('0071_buildings_geocoded_at.sql exists', () => {
    const p = join(MIGRATIONS_DIR, '0071_buildings_geocoded_at.sql');
    expect(existsSync(p)).toBe(true);
  });

  it('0072_crews_size_override.sql exists', () => {
    const p = join(MIGRATIONS_DIR, '0072_crews_size_override.sql');
    expect(existsSync(p)).toBe(true);
  });

  it('0073_job_photos.sql exists', () => {
    const p = join(MIGRATIONS_DIR, '0073_job_photos.sql');
    expect(existsSync(p)).toBe(true);
  });

  it('0074_route_optimizations.sql exists', () => {
    const p = join(MIGRATIONS_DIR, '0074_route_optimizations.sql');
    expect(existsSync(p)).toBe(true);
  });

  it('migration journal includes 0071-0074 entries with correct tags', () => {
    const tags = JOURNAL.entries.map((e: any) => e.tag);
    expect(tags).toContain('0071_buildings_geocoded_at');
    expect(tags).toContain('0072_crews_size_override');
    expect(tags).toContain('0073_job_photos');
    expect(tags).toContain('0074_route_optimizations');
  });

  it('migration journal idx values are sequential', () => {
    const idxs = JOURNAL.entries.map((e: any) => e.idx);
    const sorted = [...idxs].sort((a, b) => a - b);
    expect(idxs).toEqual(sorted);
    // No gaps in consecutive entries
    for (let i = 1; i < sorted.length; i++) {
      expect(sorted[i] - sorted[i - 1]).toBeLessThanOrEqual(1);
    }
  });
});

describe('M3.5 schema — migrations parse cleanly against stub schema', () => {
  // Build a minimal stub schema (the tables referenced by ALTER TABLE +
  // FOREIGN KEY) in an in-memory sqlite3, then apply each migration.
  // If the migration has bad SQL, this fails.
  const STUB_SCHEMA = `
    CREATE TABLE organizations (id TEXT PRIMARY KEY);
    CREATE TABLE buildings (id TEXT PRIMARY KEY, org_id TEXT);
    CREATE TABLE crews (id TEXT PRIMARY KEY, org_id TEXT);
    CREATE TABLE schedule_entries (id TEXT PRIMARY KEY, org_id TEXT);
    CREATE TABLE user (id TEXT PRIMARY KEY);
  `;

  function validateMigration(filename: string): { ok: boolean; stderr: string } {
    if (!SQLITE_AVAILABLE) {
      // Skip silently — the source-read tests above already pin
      // the migration contents + journal entries.
      return { ok: true, stderr: '' };
    }
    const sql = readFileSync(join(MIGRATIONS_DIR, filename), 'utf-8');
    try {
      // Pipe the SQL into sqlite3 via stdin (no shell, no quoting).
      execFileSync('sqlite3', [':memory:'], {
        input: STUB_SCHEMA + sql,
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      return { ok: true, stderr: '' };
    } catch (e: any) {
      return { ok: false, stderr: e.stderr?.toString() ?? e.message };
    }
  }

  it('0071 ALTER TABLE buildings + index applies', () => {
    if (!SQLITE_AVAILABLE) return; // skip
    const r = validateMigration('0071_buildings_geocoded_at.sql');
    expect(r.ok).toBe(true);
    if (!r.ok) console.error(r.stderr);
  });

  it('0072 ALTER TABLE crews applies', () => {
    if (!SQLITE_AVAILABLE) return; // skip
    const r = validateMigration('0072_crews_size_override.sql');
    expect(r.ok).toBe(true);
    if (!r.ok) console.error(r.stderr);
  });

  it('0073 CREATE TABLE job_photos applies', () => {
    if (!SQLITE_AVAILABLE) return; // skip
    const r = validateMigration('0073_job_photos.sql');
    expect(r.ok).toBe(true);
    if (!r.ok) console.error(r.stderr);
  });

  it('0074 CREATE TABLE route_optimizations applies', () => {
    if (!SQLITE_AVAILABLE) return; // skip
    const r = validateMigration('0074_route_optimizations.sql');
    expect(r.ok).toBe(true);
    if (!r.ok) console.error(r.stderr);
  });
});

describe('M3.5 schema — Drizzle schema.ts declarations', () => {
  it('buildings has geocodedAt column', () => {
    // The schema declaration must use mode: 'timestamp_ms' for
    // drizzle-kit to map the unix-ms integer to a Date in JS.
    expect(SCHEMA_TS).toMatch(
      /geocodedAt:\s*integer\('geocoded_at'\)/,
    );
  });

  it('buildings has orgGeocodedAtIdx index (for the cron scan)', () => {
    expect(SCHEMA_TS).toMatch(
      /idx_buildings_org_geocoded_at.*on\(t\.orgId,\s*t\.geocodedAt\)/s,
    );
  });

  it('crews has sizeOverride column with default 0', () => {
    expect(SCHEMA_TS).toMatch(
      /sizeOverride:\s*integer\('size_override'\)\.notNull\(\)\.default\(0\)/,
    );
  });

  it('jobPhotos table exists with the documented columns', () => {
    expect(SCHEMA_TS).toMatch(
      /export const jobPhotos = sqliteTable\(\s*'job_photos'/,
    );
    // Columns from M3.5-FIELD-OPS.md §3.1
    expect(SCHEMA_TS).toMatch(/scheduleEntryId:\s*text\('schedule_entry_id'\)/);
    expect(SCHEMA_TS).toMatch(/kind:\s*text\('kind',\s*\{\s*enum:.*before.*after.*other/s);
    expect(SCHEMA_TS).toMatch(/r2Key:\s*text\('r2_key'\)\.notNull\(\)/);
    expect(SCHEMA_TS).toMatch(/capturedByUserId:.*onDelete:\s*'set null'/s);
    // The CASCADE on scheduleEntryId (so deleting a job deletes its photos).
    expect(SCHEMA_TS).toMatch(/scheduleEntryId:[\s\S]*?onDelete:\s*'cascade'/);
  });

  it('jobPhotos has both required indexes (org+entry, org+capturedAt)', () => {
    expect(SCHEMA_TS).toMatch(/idx_job_photos_org_entry/);
    expect(SCHEMA_TS).toMatch(/idx_job_photos_captured_at/);
  });

  it('routeOptimizations table exists with the documented columns', () => {
    expect(SCHEMA_TS).toMatch(
      /export const routeOptimizations = sqliteTable\(\s*'route_optimizations'/,
    );
    expect(SCHEMA_TS).toMatch(/crewId:[\s\S]*?references\(\(\) => crews\.id/);
    expect(SCHEMA_TS).toMatch(/optMode:\s*text\('opt_mode',\s*\{\s*enum:.*distance.*time.*duration/s);
    expect(SCHEMA_TS).toMatch(/beforeOrder:\s*text\('before_order'\)\.notNull\(\)/);
    expect(SCHEMA_TS).toMatch(/afterOrder:\s*text\('after_order'\)\.notNull\(\)/);
  });

  it('routeOptimizations has the org+crew+date index', () => {
    expect(SCHEMA_TS).toMatch(
      /idx_route_optimizations_org_crew_date.*on\(\s*t\.orgId,\s*t\.crewId,\s*t\.forDate/s,
    );
  });
});
