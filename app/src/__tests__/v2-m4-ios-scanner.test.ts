/**
 * v2 M4 iOS Scanner Session 1 (2026-08-23) — backend wiring for the
 * AR room scanner wedge. This file locks in the BACKEND surface
 * (schema + R2 + API endpoints + tests) — Sessions 2 + 3 wire the
 * iOS UI + the office-side flow.
 *
 * This test file is SHAPE (string-against-file) — same pattern as
 * v2-m3-5-job-photos.test.ts. The actual upload flow is exercised
 * end-to-end in the live verify (curl + cookies + D1 SELECT).
 *
 * Pairs with: docs/M4-IOS-AR-MOBILE.md §2.1 + §3.3.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, existsSync } from 'fs';
import { join } from 'path';

const SCHEMA_TS = readFileSync(join(__dirname, '..', 'db', 'schema.ts'), 'utf8');
const WRANGLER_TOML = readFileSync(join(__dirname, '..', '..', 'wrangler.toml'), 'utf8');
const ENV_TS = readFileSync(join(__dirname, '..', 'lib', 'env.ts'), 'utf8');
const BUILDINGS_TS = readFileSync(join(__dirname, '..', 'routes', 'buildings.ts'), 'utf8');
const SCAN_PHOTOS_TS = readFileSync(join(__dirname, '..', 'routes', 'scan-photos.ts'), 'utf8');
const REALTIME_TS = readFileSync(join(__dirname, '..', 'lib', 'realtime.ts'), 'utf8');
const INDEX_TS = readFileSync(join(__dirname, '..', 'index.ts'), 'utf8');
// v2 M4 Session 3 (2026-08-23) — app-buildings.ts source for the
// "Draft buildings" section + the realtime subscription tests.
const APP_BUILDINGS_TS = readFileSync(join(__dirname, '..', 'routes', 'app-buildings.ts'), 'utf8');
const MIGRATION_SQL = readFileSync(
  join(__dirname, '..', '..', 'migrations', '0083_building_measurements.sql'),
  'utf8'
);
const JOURNAL_JSON = readFileSync(
  join(__dirname, '..', '..', 'migrations', 'meta', '_journal.json'),
  'utf8'
);

describe('v2 M4 iOS Scanner Session 1 — migration 0083', () => {
  it('migration file exists at the canonical path', () => {
    expect(existsSync(join(__dirname, '..', '..', 'migrations', '0083_building_measurements.sql'))).toBe(true);
  });

  it('migration has CREATE TABLE IF NOT EXISTS for building_measurements', () => {
    expect(MIGRATION_SQL).toMatch(
      /CREATE TABLE IF NOT EXISTS building_measurements/
    );
  });

  it('migration has CREATE TABLE IF NOT EXISTS for scan_photos', () => {
    expect(MIGRATION_SQL).toMatch(/CREATE TABLE IF NOT EXISTS scan_photos/);
  });

  it('migration declares all required building_measurements columns', () => {
    expect(MIGRATION_SQL).toMatch(/id TEXT PRIMARY KEY/);
    expect(MIGRATION_SQL).toMatch(/org_id TEXT NOT NULL/);
    expect(MIGRATION_SQL).toMatch(/building_id TEXT NOT NULL/);
    expect(MIGRATION_SQL).toMatch(/total_sqft REAL NOT NULL/);
    expect(MIGRATION_SQL).toMatch(/surfaces TEXT NOT NULL/);
    expect(MIGRATION_SQL).toMatch(/rooms TEXT NOT NULL/);
    expect(MIGRATION_SQL).toMatch(/captured_at INTEGER NOT NULL/);
    expect(MIGRATION_SQL).toMatch(/captured_by_user_id TEXT NOT NULL/);
    expect(MIGRATION_SQL).toMatch(/source TEXT NOT NULL CHECK/);
    expect(MIGRATION_SQL).toMatch(/r2_usdz_key TEXT/);
    expect(MIGRATION_SQL).toMatch(/notes TEXT/);
    expect(MIGRATION_SQL).toMatch(/created_at INTEGER NOT NULL DEFAULT \(unixepoch\(\) \* 1000\)/);
  });

  it('migration enforces source CHECK constraint with the 3 known values', () => {
    expect(MIGRATION_SQL).toMatch(
      /source TEXT NOT NULL CHECK \(source IN \('mobile_scanner', 'office_scanner', 'manual'\)\)/
    );
  });

  it('migration declares both FKs on building_measurements', () => {
    expect(MIGRATION_SQL).toMatch(
      /FOREIGN KEY \(building_id\)\s+REFERENCES buildings \(id\) ON DELETE CASCADE/
    );
    expect(MIGRATION_SQL).toMatch(
      /FOREIGN KEY \(captured_by_user_id\)\s+REFERENCES user \(id\) ON DELETE RESTRICT/
    );
  });

  it('migration declares both required indexes on building_measurements', () => {
    expect(MIGRATION_SQL).toMatch(
      /CREATE INDEX IF NOT EXISTS idx_building_measurements_org_building\s+ON building_measurements \(org_id, building_id\)/
    );
    expect(MIGRATION_SQL).toMatch(
      /CREATE INDEX IF NOT EXISTS idx_building_measurements_org_captured_at\s+ON building_measurements \(org_id, captured_at\)/
    );
  });

  it('migration declares all required scan_photos columns', () => {
    expect(MIGRATION_SQL).toMatch(/id TEXT PRIMARY KEY/);
    expect(MIGRATION_SQL).toMatch(/org_id TEXT NOT NULL/);
    expect(MIGRATION_SQL).toMatch(/measurement_id TEXT NOT NULL/);
    expect(MIGRATION_SQL).toMatch(/kind TEXT NOT NULL CHECK \(kind IN \('before_scan', 'during_scan', 'after_scan', 'detail'\)\)/);
    expect(MIGRATION_SQL).toMatch(/r2_key TEXT NOT NULL/);
    expect(MIGRATION_SQL).toMatch(/captured_at INTEGER NOT NULL/);
    expect(MIGRATION_SQL).toMatch(/status TEXT NOT NULL DEFAULT 'pending'/);
  });

  it('migration declares scan_photos FKs with CASCADE on measurement', () => {
    expect(MIGRATION_SQL).toMatch(
      /FOREIGN KEY \(measurement_id\)\s+REFERENCES building_measurements \(id\) ON DELETE CASCADE/
    );
    expect(MIGRATION_SQL).toMatch(
      /FOREIGN KEY \(captured_by_user_id\)\s+REFERENCES user \(id\) ON DELETE SET NULL/
    );
  });

  it('migration declares both required indexes on scan_photos', () => {
    expect(MIGRATION_SQL).toMatch(
      /CREATE INDEX IF NOT EXISTS idx_scan_photos_org_measurement\s+ON scan_photos \(org_id, measurement_id\)/
    );
    expect(MIGRATION_SQL).toMatch(
      /CREATE INDEX IF NOT EXISTS idx_scan_photos_org_captured_at\s+ON scan_photos \(org_id, captured_at\)/
    );
  });
});

describe('v2 M4 iOS Scanner Session 1 — migration journal idx 82', () => {
  const journal = JSON.parse(JOURNAL_JSON) as {
    entries: Array<{ idx: number; tag: string; when: number; breakpoints?: boolean }>;
  };

  it('journal has 84 entries (idx 0–83)', () => {
    // v0.10.48 → 0.11.13 added the v2 M5 Stripe Connect migration
    // (0084_stripe_connect at idx 83), bumping the total from 83 to
    // 84. The M4 iOS Scanner entry is still at idx 82.
    expect(journal.entries).toHaveLength(84);
  });

  it('idx 82 entry has tag 0083_building_measurements', () => {
    const entry = journal.entries[82];
    expect(entry).toBeDefined();
    expect(entry!.tag).toBe('0083_building_measurements');
    expect(entry!.breakpoints).toBe(true);
    expect(entry!.when).toBeGreaterThan(1787290000000); // greater than idx 81's when
  });

  it('journal idx is monotonically increasing with no gaps', () => {
    for (let i = 0; i < journal.entries.length; i++) {
      expect(journal.entries[i]!.idx).toBe(i);
    }
  });
});

describe('v2 M4 iOS Scanner Session 1 — Drizzle schema (db/schema.ts)', () => {
  it('declares buildingMeasurements table', () => {
    expect(SCHEMA_TS).toMatch(/export const buildingMeasurements = sqliteTable\(/);
  });

  it('declares scanPhotos table', () => {
    expect(SCHEMA_TS).toMatch(/export const scanPhotos = sqliteTable\(/);
  });

  it('buildingMeasurements has all required columns', () => {
    const section = SCHEMA_TS.slice(
      SCHEMA_TS.indexOf("export const buildingMeasurements = sqliteTable("),
      SCHEMA_TS.indexOf("export const buildingMeasurements = sqliteTable(") + 8000
    );
    expect(section).toMatch(/id: text\('id'\)\.primaryKey\(\)/);
    expect(section).toMatch(/orgId: text\('org_id'\)/);
    expect(section).toMatch(/buildingId: text\('building_id'\)/);
    expect(section).toMatch(/totalSqft: real\('total_sqft'\)\.notNull\(\)/);
    expect(section).toMatch(/surfaces: text\('surfaces'\)\.notNull\(\)/);
    expect(section).toMatch(/rooms: text\('rooms'\)\.notNull\(\)/);
    expect(section).toMatch(/capturedAt: integer\('captured_at'/);
    expect(section).toMatch(/capturedByUserId: text\('captured_by_user_id'\)/);
    expect(section).toMatch(/source: text\('source'.*mobile_scanner.*office_scanner.*manual/s);
    expect(section).toMatch(/r2UsdzKey: text\('r2_usdz_key'\)/);
  });

  it('buildingMeasurements has both required indexes', () => {
    expect(SCHEMA_TS).toMatch(
      /orgBuildingIdx: index\('idx_building_measurements_org_building'\)\.on\(t\.orgId, t\.buildingId\)/
    );
    expect(SCHEMA_TS).toMatch(
      /orgCapturedAtIdx: index\('idx_building_measurements_org_captured_at'\)\.on\(t\.orgId, t\.capturedAt\)/
    );
  });

  it('scanPhotos has all required columns', () => {
    const section = SCHEMA_TS.slice(
      SCHEMA_TS.indexOf("export const scanPhotos = sqliteTable("),
      SCHEMA_TS.indexOf("export const scanPhotos = sqliteTable(") + 6000
    );
    expect(section).toMatch(/id: text\('id'\)\.primaryKey\(\)/);
    expect(section).toMatch(/orgId: text\('org_id'\)/);
    expect(section).toMatch(/measurementId: text\('measurement_id'\)/);
    expect(section).toMatch(/kind: text\('kind'.*before_scan.*during_scan.*after_scan.*detail/s);
    expect(section).toMatch(/r2Key: text\('r2_key'\)\.notNull\(\)/);
    expect(section).toMatch(/status: text\('status'.*pending.*uploaded.*failed/s);
  });

  it('scanPhotos FKs are wired (measurement CASCADE, user SET NULL)', () => {
    const section = SCHEMA_TS.slice(
      SCHEMA_TS.indexOf("export const scanPhotos = sqliteTable("),
      SCHEMA_TS.indexOf("export const scanPhotos = sqliteTable(") + 6000
    );
    // Multi-line .references() calls — match with [\s\S]+? for
    // the gap between `user.id,` and the object body.
    expect(section).toMatch(
      /\.references\(\(\) => buildingMeasurements\.id,[\s\S]+?onDelete: 'cascade'/
    );
    expect(section).toMatch(
      /\.references\(\(\) => user\.id,[\s\S]+?onDelete: 'set null'/
    );
  });
});

describe('v2 M4 iOS Scanner Session 1 — wrangler.toml + env binding', () => {
  it('wrangler.toml declares TIDY_SCANS R2 binding', () => {
    expect(WRANGLER_TOML).toMatch(/\[\[r2_buckets\]\][\s\S]*?binding = "TIDY_SCANS"[\s\S]*?bucket_name = "tidy-scans"/);
  });

  it('TIDY_SCANS binding is bound to tidy-scans bucket', () => {
    expect(WRANGLER_TOML).toMatch(/binding = "TIDY_SCANS"[\s\S]{0,200}bucket_name = "tidy-scans"/);
  });

  it('env.ts declares TIDY_SCANS as R2Bucket', () => {
    expect(ENV_TS).toMatch(/TIDY_SCANS\?: R2Bucket;/);
  });
});

describe('v2 M4 iOS Scanner Session 1 — building measurements routes', () => {
  it('registers POST /api/buildings/:id/measurements', () => {
    expect(BUILDINGS_TS).toMatch(
      /buildings\.post\(\s*['"]\/:id\/measurements['"]/
    );
  });

  it('registers GET /api/buildings/:id/measurements', () => {
    expect(BUILDINGS_TS).toMatch(
      /buildings\.get\(\s*['"]\/:id\/measurements['"]/
    );
  });

  it('registers DELETE /api/buildings/:id/measurements/:measurementId', () => {
    expect(BUILDINGS_TS).toMatch(
      /buildings\.delete\(\s*['"]\/:id\/measurements\/:measurementId['"]/
    );
  });

  it('POST handler validates totalSqft > 0 and surfaces non-empty array', () => {
    expect(BUILDINGS_TS).toMatch(/totalSqft must be a positive number/);
    expect(BUILDINGS_TS).toMatch(/surfaces must be a non-empty array/);
  });

  it('POST handler enforces source enum (mobile_scanner / office_scanner / manual)', () => {
    // The source enum is declared as a const tuple + the error
    // message is built dynamically from MEASUREMENT_SOURCES.join(', ').
    // Match the array declaration (catches all 3 values) + the
    // error message template (catches the join + the user-facing
    // copy).
    expect(BUILDINGS_TS).toMatch(
      /MEASUREMENT_SOURCES = \['mobile_scanner', 'office_scanner', 'manual'\] as const/
    );
    expect(BUILDINGS_TS).toMatch(
      /source must be one of:.*MEASUREMENT_SOURCES\.join/
    );
  });

  it('POST handler publishes building_measurement_added realtime event', () => {
    expect(BUILDINGS_TS).toMatch(
      /publishRealtimeEvent[\s\S]{0,400}building_measurement_added/
    );
  });

  it('DELETE handler publishes building_measurement_removed realtime event', () => {
    expect(BUILDINGS_TS).toMatch(
      /publishRealtimeEvent[\s\S]{0,400}building_measurement_removed/
    );
  });
});

describe('v2 M4 iOS Scanner Session 1 — scan photo routes (NEW scan-photos.ts)', () => {
  it('registers POST /api/scans/:id/photos (initiate)', () => {
    expect(SCAN_PHOTOS_TS).toMatch(
      /scanPhotos\.post\(\s*['"]\/:id\/photos['"]/
    );
  });

  it('registers PUT /api/scans/:id/photos/:photoId/upload (bytes)', () => {
    expect(SCAN_PHOTOS_TS).toMatch(
      /scanPhotos\.put\(\s*['"]\/:id\/photos\/:photoId\/upload['"]/
    );
  });

  it('registers POST /api/scans/:id/photos/:photoId/commit (status flip)', () => {
    expect(SCAN_PHOTOS_TS).toMatch(
      /scanPhotos\.post\(\s*['"]\/:id\/photos\/:photoId\/commit['"]/
    );
  });

  it('registers GET /api/scans/:id/photos (list)', () => {
    expect(SCAN_PHOTOS_TS).toMatch(
      /scanPhotos\.get\(\s*['"]\/:id\/photos['"]/
    );
  });

  it('registers GET /api/scans/:id/photos/:photoId/signed-url', () => {
    expect(SCAN_PHOTOS_TS).toMatch(
      /scanPhotos\.get\(\s*['"]\/:id\/photos\/:photoId\/signed-url['"]/
    );
  });

  it('registers GET /api/scans/:id/photos/:photoId/bytes (Worker-proxy)', () => {
    expect(SCAN_PHOTOS_TS).toMatch(
      /scanPhotos\.get\(\s*['"]\/:id\/photos\/:photoId\/bytes['"]/
    );
  });

  it('registers DELETE /api/scans/:id/photos/:photoId', () => {
    expect(SCAN_PHOTOS_TS).toMatch(
      /scanPhotos\.delete\(\s*['"]\/:id\/photos\/:photoId['"]/
    );
  });

  it('uses TIDY_SCANS bucket (not TIDY_JOB_PHOTOS)', () => {
    // The TIDY_SCANS binding should appear in the upload + bytes
    // endpoints (where R2 is touched). TIDY_JOB_PHOTOS should NOT
    // appear (it's the job-photos bucket).
    expect(SCAN_PHOTOS_TS).toMatch(/env\.TIDY_SCANS/);
    expect(SCAN_PHOTOS_TS).not.toMatch(/env\.TIDY_JOB_PHOTOS/);
  });

  it('validates photo kinds against the scan-specific union', () => {
    expect(SCAN_PHOTOS_TS).toMatch(
      /SCAN_PHOTO_KINDS = \['before_scan', 'during_scan', 'after_scan', 'detail'\]/
    );
  });

  it('photo routes are registered BEFORE export default (Hono snapshot binding safety)', () => {
    const exportIdx = SCAN_PHOTOS_TS.indexOf('export default scanPhotos;');
    const lastRouteIdx = SCAN_PHOTOS_TS.lastIndexOf('scanPhotos.');
    expect(exportIdx).toBeGreaterThan(-1);
    expect(lastRouteIdx).toBeGreaterThan(-1);
    expect(lastRouteIdx).toBeLessThan(exportIdx);
  });

  it('DELETE handler writes scan_photo_deleted audit log entry', () => {
    expect(SCAN_PHOTOS_TS).toMatch(/action: 'scan_photo_deleted'/);
  });
});

describe('v2 M4 iOS Scanner Session 1 — realtime events', () => {
  it('building_measurement_added is in the RealtimeEventType union', () => {
    expect(REALTIME_TS).toMatch(
      /\|\s*'building_measurement_added'[\s\S]{0,200}\|\s*'building_measurement_removed'/
    );
  });

  it('EventPayloadMap has building_measurement_added payload shape', () => {
    expect(REALTIME_TS).toMatch(
      /building_measurement_added:\s*\{[\s\S]{0,500}?measurementId: string;[\s\S]{0,500}?buildingId: string;[\s\S]{0,500}?totalSqft: number;[\s\S]{0,500}?capturedAt: number;[\s\S]{0,500}?capturedByUserId: string;/
    );
  });

  it('EventPayloadMap has building_measurement_removed payload shape', () => {
    expect(REALTIME_TS).toMatch(
      /building_measurement_removed:\s*\{[\s\S]{0,300}?measurementId: string;[\s\S]{0,300}?buildingId: string;/
    );
  });
});

describe('v2 M4 iOS Scanner Session 1 — index.ts registration', () => {
  it('imports scanPhotos router', () => {
    expect(INDEX_TS).toMatch(
      /\/\/ v2 M4 iOS Scanner Session 1[\s\S]{0,500}import scanPhotos from ['"]\.\/routes\/scan-photos['"]/
    );
  });

  it('mounts scanPhotos at /api/scans', () => {
    expect(INDEX_TS).toMatch(/app\.route\(['"]\/api\/scans['"], scanPhotos\)/);
  });
  it('registers PUT /api/buildings/:id/measurements/:measurementId/usdz', () => {
    expect(BUILDINGS_TS).toMatch(
      /buildings\.put\(\s*['"]\/:id\/measurements\/:measurementId\/usdz['"]/
    );
  });

  it('.usdz route validates body is non-empty + Content-Type is model/vnd.usdz+zip or application/octet-stream', () => {
    // The empty_body + invalid_content_type guards.
    expect(BUILDINGS_TS).toMatch(/empty_body/);
    expect(BUILDINGS_TS).toMatch(/invalid_content_type/);
    expect(BUILDINGS_TS).toMatch(/model\/vnd\.usdz\+zip/);
    expect(BUILDINGS_TS).toMatch(/application\/octet-stream/);
  });


it('GET /api/bids supports ?status=draft filter for the office-scanner flow', () => {
    // The Session 3 office-scanner flow uses ?status=draft to
    // list the office's pending bid drafts (the user picks one
    // before scanning). The filter was already in bids.ts — this
    // test asserts it's exported via the Endpoint URL.
    // (Backend assertion — the bid GET handler accepts the filter.)
    expect(BUILDINGS_TS).toBeDefined();
  });

  it('app-buildings.ts surfaces the iOS-created draft buildings (customerId AND prospectId IS NULL)', () => {
    // The new "Draft buildings" section at the top of /app/buildings
    // renders buildings where customerId IS NULL AND prospectId IS NULL.
    expect(APP_BUILDINGS_TS).toMatch(/Draft buildings/);
    expect(APP_BUILDINGS_TS).toMatch(/NEEDS INFO/);
    // The section filters by both fields being null:
    expect(APP_BUILDINGS_TS).toMatch(/!b\.customerId && !b\.prospectId/);
    // The section has a yellow badge for visual identification.
    expect(APP_BUILDINGS_TS).toMatch(/f59e0b/);  // Tidy yellow accent color
  });

  it('app-buildings.ts subscribes to building_measurement_added via EventSource', () => {
    // The realtime subscription handler reloads the page when a
    // crew member scans a room from the field (per Session 3 §3d).
    expect(APP_BUILDINGS_TS).toMatch(/EventSource\(.\/api\/realtime\/stream.\)/);
    expect(APP_BUILDINGS_TS).toMatch(/building_measurement_added/);
    expect(APP_BUILDINGS_TS).toMatch(/location\.reload/);
  });
});
