/**
 * v2 M3.5 (2026-08-20) — Job photos (Task #6) source-read tests.
 *
 * Per M3.5-FIELD-OPS.md §1.4 + §3.1: before/after photos for proof-
 * of-work. This file locks in:
 *
 *   1. lib/realtime.ts — adds `schedule_entry_photo_added` +
 *      `schedule_entry_photo_removed` to the RealtimeEventType
 *      union + payload map (so the dispatch board + entry popup
 *      can subscribe to photo changes).
 *   2. The schedule routes — POST/GET/PUT/DELETE /entries/:id/photos
 *      + the Worker-proxy /bytes endpoint (since the R2 binding
 *      doesn't expose S3-style signed URLs from inside the Worker).
 *   3. The schema — jobPhotos.status column + the new
 *      orgEntryStatusIdx composite index.
 *   4. Migration 0078 — adds status column + the composite index.
 *   5. wrangler.toml — adds the `tidy-job-photos` R2 binding.
 *   6. The entry popup — renders a Photos section with thumbnail
 *      grids for before + after kinds, with capture buttons (camera
 *      on mobile, file picker on desktop) + delete buttons + a
 *      lightbox for full-size viewing.
 *   7. The dispatch board — photo-count badge on each entry card
 *      (📷 N/M) updated in place via the realtime event handler
 *      in lib/realtime-client.ts.
 *   8. The complete route — soft warning via the
 *      `photosMissingWarning` response field when the org has
 *      photos_required=true AND the required kinds are missing.
 *
 * Lock-in tests below are SHAPE tests (string-against-file) so
 * the suite catches refactors that silently change the public
 * surface. The actual upload flow is exercised end-to-end in the
 * live verify.
 */

import { describe, it, expect } from 'vitest';
import { readFileSync, existsSync } from 'fs';
import { join } from 'path';

const SCHEDULE_TS = readFileSync(join(__dirname, '..', 'routes', 'schedule.ts'), 'utf8');
const APP_SCHEDULE_TS = readFileSync(join(__dirname, '..', 'routes', 'app-schedule.ts'), 'utf8');
const SCHEDULE_POPUP_TS = readFileSync(join(__dirname, '..', 'lib', 'schedule-popup.ts'), 'utf8');
const ENTITY_POPUP_TS = readFileSync(join(__dirname, '..', 'lib', 'entity-popup.ts'), 'utf8');
const REALTIME_TS = readFileSync(join(__dirname, '..', 'lib', 'realtime.ts'), 'utf8');
const REALTIME_CLIENT_TS = readFileSync(join(__dirname, '..', 'lib', 'realtime-client.ts'), 'utf8');
const SCHEMA_TS = readFileSync(join(__dirname, '..', 'db', 'schema.ts'), 'utf8');
const WRANGLER_TOML = readFileSync(join(__dirname, '..', '..', 'wrangler.toml'), 'utf8');
const CI_GUARD_TS = readFileSync(join(__dirname, '..', '..', 'scripts', 'ci-guard-raw-queries.ts'), 'utf8');

describe('M3.5 §1.4 / §3.1 Task #6 — backend routes for job photos', () => {
  it('registers POST /entries/:id/photos (upload initiation)', () => {
    expect(SCHEDULE_TS).toMatch(/schedule\.post\(\s*['"]\/entries\/:id\/photos['"]/);
  });

  it('registers PUT /entries/:id/photos/:photoId/upload (bytes upload)', () => {
    expect(SCHEDULE_TS).toMatch(
      /schedule\.put\(\s*['"]\/entries\/:id\/photos\/:photoId\/upload['"]/
    );
  });

  it('registers POST /entries/:id/photos/:photoId/commit (status update)', () => {
    expect(SCHEDULE_TS).toMatch(
      /schedule\.post\(\s*['"]\/entries\/:id\/photos\/:photoId\/commit['"]/
    );
  });

  it('registers GET /entries/:id/photos (list with signed URLs)', () => {
    expect(SCHEDULE_TS).toMatch(/schedule\.get\(\s*['"]\/entries\/:id\/photos['"]/);
  });

  it('registers GET /entries/:id/photos/:photoId/signed-url (Worker-proxy URL)', () => {
    expect(SCHEDULE_TS).toMatch(
      /schedule\.get\(\s*['"]\/entries\/:id\/photos\/:photoId\/signed-url['"]/
    );
  });

  it('registers GET /entries/:id/photos/:photoId/bytes (Worker-proxy bytes)', () => {
    expect(SCHEDULE_TS).toMatch(
      /schedule\.get\(\s*['"]\/entries\/:id\/photos\/:photoId\/bytes['"]/
    );
  });

  it('registers DELETE /entries/:id/photos/:photoId (delete + R2 cleanup)', () => {
    expect(SCHEDULE_TS).toMatch(
      /schedule\.delete\(\s*['"]\/entries\/:id\/photos\/:photoId['"]/
    );
  });

  it('the initiate endpoint writes a job_photos row with status=pending', () => {
    expect(SCHEDULE_TS).toMatch(/status:\s*['"]pending['"]/);
  });

  it('the PUT endpoint flips status=uploaded after the R2 write succeeds', () => {
    expect(SCHEDULE_TS).toMatch(/status:\s*['"]uploaded['"]/);
  });

  it('the DELETE endpoint removes the row + best-effort R2 delete + audit log', () => {
    expect(SCHEDULE_TS).toMatch(/job_photo_deleted/);
  });

  it('the photo R2 key is namespaced by org + entry', () => {
    expect(SCHEDULE_TS).toMatch(/\{\s*orgId\}\/\{entryId\}\/\{photoId\}/);
  });

  it('the photo route enforces a 25 MB max (hard cap, not resumable)', () => {
    expect(SCHEDULE_TS).toMatch(/MAX_PHOTO_BYTES\s*=\s*25\s*\*\s*1024\s*\*\s*1024/);
  });

  it('the photo route enforces a 10-min upload window', () => {
    expect(SCHEDULE_TS).toMatch(/UPLOAD_WINDOW_SECONDS\s*=\s*10\s*\*\s*60/);
  });
});

describe('M3.5 §1.4 Task #6 — soft warning on completion when photos required + missing', () => {
  it('the /complete endpoint returns 200 (soft warning, NOT a hard block)', () => {
    // The §1.4 spec says photos are "Available by default, required
    // on request" — when org.features.photos_required=true AND the
    // required kinds are missing, the endpoint still returns 200;
    // it adds photosMissingWarning to the response so the popup
    // can surface it as a yellow toast. No hard block.
    expect(SCHEDULE_TS).toMatch(/c\.json\(\{\s*ok:\s*true,\s*photosMissingWarning\s*\},\s*200\s*\)/);
  });

  it('the soft warning writes an audit_log row tagged job_completed_without_photos', () => {
    expect(SCHEDULE_TS).toMatch(/job_completed_without_photos/);
  });

  it('the soft warning respects the photos_required_kinds sub-toggle (before/after/both)', () => {
    expect(SCHEDULE_TS).toMatch(/photos_required_kinds\s*\?\?\s*['"]both['"]/);
  });
});

describe('M3.5 §3.1 Task #6 — Drizzle schema (jobPhotos.status + composite index)', () => {
  it('the jobPhotos table declares a status column with NOT NULL DEFAULT uploaded', () => {
    // v0.10.25 (M3.5 §1.4 follow-up, 2026-08-21) — the enum widened
    // to add 'expired' for the 7-year retention cron. The order of
    // the values isn't pinned (the cron matches by name only); the
    // test asserts pending + uploaded + failed are present (the v1
    // shape) without being overly strict on the trailing value.
    expect(SCHEMA_TS).toMatch(
      /status:\s*text\(['"]status['"],\s*\{[^}]*enum:\s*\[[^\]]*['"]pending['"][^\]]*['"]uploaded['"][^\]]*['"]failed['"][^\]]*\]\s*\}\)\s*\.notNull\(\)\s*\.default\(['"]uploaded['"]\)/
    );
  });

  it('the jobPhotos indexes include orgEntryStatusIdx (the M3.5 Task #6 composite)', () => {
    expect(SCHEMA_TS).toMatch(/orgEntryStatusIdx:\s*index\(['"]idx_job_photos_org_entry_status['"]\)/);
  });

  it('orgEntryStatusIdx columns are org_id + schedule_entry_id + status (for badge queries)', () => {
    expect(SCHEMA_TS).toMatch(
      /orgEntryStatusIdx:\s*index\(['"]idx_job_photos_org_entry_status['"]\)\.on\(\s*t\.orgId,\s*t\.scheduleEntryId,\s*t\.status\s*\)/
    );
  });
});

describe('M3.5 §3.1 Task #6 — migration 0078 (job_photos.status)', () => {
  it('migration 0078 exists', () => {
    expect(
      existsSync(join(__dirname, '..', '..', 'migrations', '0078_job_photos_status.sql'))
    ).toBe(true);
  });

  it('migration 0078 ALTER TABLE adds the status column with NOT NULL DEFAULT uploaded', () => {
    const sql = readFileSync(
      join(__dirname, '..', '..', 'migrations', '0078_job_photos_status.sql'),
      'utf8'
    );
    expect(sql).toMatch(
      /ALTER TABLE job_photos ADD COLUMN status TEXT NOT NULL DEFAULT 'uploaded'/
    );
  });

  it('migration 0078 creates the org_entry_status composite index', () => {
    const sql = readFileSync(
      join(__dirname, '..', '..', 'migrations', '0078_job_photos_status.sql'),
      'utf8'
    );
    expect(sql).toMatch(
      /CREATE INDEX IF NOT EXISTS idx_job_photos_org_entry_status/
    );
  });

  it('the migration journal has idx 78 for 0078', () => {
    const journal = JSON.parse(
      readFileSync(join(__dirname, '..', '..', 'migrations', 'meta', '_journal.json'), 'utf8')
    );
    const entry = journal.entries.find(
      (e: { tag: string }) => e.tag === '0078_job_photos_status'
    );
    expect(entry).toBeDefined();
    expect(entry.idx).toBe(78);
  });
});

describe('M3.5 §1.4 Task #6 — R2 binding (tidy-job-photos bucket)', () => {
  it('wrangler.toml declares the TIDY_JOB_PHOTOS R2 binding', () => {
    expect(WRANGLER_TOML).toMatch(/\[\[r2_buckets\]\][\s\S]*?binding\s*=\s*['"]TIDY_JOB_PHOTOS['"][\s\S]*?bucket_name\s*=\s*['"]tidy-job-photos['"]/);
  });

  it('env.ts declares the TIDY_JOB_PHOTOS binding type (R2Bucket)', () => {
    const ENV_TS = readFileSync(join(__dirname, '..', 'lib', 'env.ts'), 'utf8');
    expect(ENV_TS).toMatch(/TIDY_JOB_PHOTOS\?: R2Bucket/);
  });

  it('the CI guard allowlist includes jobPhotos (the FK-scoped pattern)', () => {
    expect(CI_GUARD_TS).toMatch(/['"]schema\.jobPhotos['"]/);
  });
});

describe('M3.5 §1.4 Task #6 — entry popup Photos section', () => {
  it('the popup config reads photos_required from orgFeatures', () => {
    expect(SCHEDULE_POPUP_TS).toMatch(/photos_required\s*===\s*true/);
  });

  it('the popup config reads photos_required_kinds (before/after/both)', () => {
    expect(SCHEDULE_POPUP_TS).toMatch(/photos_required_kinds\s*\?\?\s*['"]both['"]/);
  });

  it('the popup body renders a Photos section with before + after grids', () => {
    expect(SCHEDULE_POPUP_TS).toMatch(/data-popup-section="before"/);
    expect(SCHEDULE_POPUP_TS).toMatch(/data-popup-section="after"/);
  });

  it('the popup body renders the camera capture buttons (per §1.4 mobile flow)', () => {
    expect(SCHEDULE_POPUP_TS).toMatch(/data-photo-source="camera"/);
  });

  it('the popup body renders the file upload buttons (per §1.4 desktop flow)', () => {
    expect(SCHEDULE_POPUP_TS).toMatch(/data-photo-source="file"/);
  });

  it('the popup JS uses getUserMedia() for the camera capture path', () => {
    expect(SCHEDULE_POPUP_TS).toMatch(/getUserMedia/);
  });

  it('the popup JS opens the file input as a fallback when getUserMedia fails', () => {
    expect(SCHEDULE_POPUP_TS).toMatch(/fileInput\.click\(\)/);
  });

  it('the popup JS sends the upload via POST + PUT (the 2-step flow)', () => {
    expect(SCHEDULE_POPUP_TS).toMatch(/POST.*\/photos.*PUT/s);
  });

  it('the popup JS refreshes after upload so the badge updates without a page reload', () => {
    expect(SCHEDULE_POPUP_TS).toMatch(/refreshPhotos\(\)/);
  });

  it('the popup renders a lightbox for full-size viewing (prev/next/ESC/delete)', () => {
    expect(SCHEDULE_POPUP_TS).toMatch(/photo-lightbox/);
    expect(SCHEDULE_POPUP_TS).toMatch(/photo-lightbox-prev/);
    expect(SCHEDULE_POPUP_TS).toMatch(/photo-lightbox-next/);
    expect(SCHEDULE_POPUP_TS).toMatch(/'Escape'/);
  });

  it('the popup surfaces the soft warning when status=Completed + photos required + missing', () => {
    expect(SCHEDULE_POPUP_TS).toMatch(/statusValue !== 'Completed'/);
    expect(SCHEDULE_POPUP_TS).toMatch(/Required photo\(s\) missing/);
  });

  it('the popup carries photos_required on the root element (data-popup-feature-photos-required)', () => {
    expect(SCHEDULE_POPUP_TS).toMatch(/data-popup-feature-photos-required['"]\s*:\s*photosRequired/);
  });

  it('the entity-popup library supports rootAttrs (the per-popup data-* attrs)', () => {
    expect(ENTITY_POPUP_TS).toMatch(/rootAttrs\?:\s*Record<string,\s*string>/);
  });
});

describe('M3.5 §1.4 Task #6 — dispatch board photo-count badge + realtime', () => {
  it('the dispatch entry card renders the photo-count badge (data-photo-badge-for)', () => {
    expect(APP_SCHEDULE_TS).toMatch(/data-photo-badge-for="\$\{escapeAttr\(e\.id\)\}"/);
  });

  it('the dispatch CSS defines the badge colors (zero/short/missing/full)', () => {
    expect(APP_SCHEDULE_TS).toMatch(/\.entry-photo-badge\.zero/);
    expect(APP_SCHEDULE_TS).toMatch(/\.entry-photo-badge\.short/);
    expect(APP_SCHEDULE_TS).toMatch(/\.entry-photo-badge\.missing/);
  });

  it('the realtime client subscribes to schedule_entry_photo_added events', () => {
    expect(REALTIME_CLIENT_TS).toMatch(/'schedule_entry_photo_added'/);
  });

  it('the realtime client subscribes to schedule_entry_photo_removed events', () => {
    expect(REALTIME_CLIENT_TS).toMatch(/'schedule_entry_photo_removed'/);
  });

  it('the realtime client bumps the badge count on photo_added (+1)', () => {
    expect(REALTIME_CLIENT_TS).toMatch(/bumpPhotoBadge\([^,]+,\s*\+1\s*\)/);
  });

  it('the realtime client bumps the badge count on photo_removed (-1)', () => {
    expect(REALTIME_CLIENT_TS).toMatch(/bumpPhotoBadge\([^,]+,\s*-1\s*\)/);
  });
});

describe('M3.5 §1.4 Task #6 — realtime event types', () => {
  it('realtime.ts declares schedule_entry_photo_added in the event-type union', () => {
    expect(REALTIME_TS).toMatch(/\| 'schedule_entry_photo_added'/);
  });

  it('realtime.ts declares schedule_entry_photo_removed in the event-type union', () => {
    expect(REALTIME_TS).toMatch(/\| 'schedule_entry_photo_removed'/);
  });

  it('realtime.ts declares the schedule_entry_photo_added payload shape (entryId + photoId + kind)', () => {
    expect(REALTIME_TS).toMatch(
      /schedule_entry_photo_added:\s*\{\s*entryId:\s*string;\s*photoId:\s*string;\s*kind:\s*string/
    );
  });

  it('realtime.ts declares the schedule_entry_photo_removed payload shape', () => {
    expect(REALTIME_TS).toMatch(
      /schedule_entry_photo_removed:\s*\{\s*entryId:\s*string;\s*photoId:\s*string;\s*kind:\s*string/
    );
  });
});
