/**
 * v0.10.25 — 7-year job photo retention cron
 * (M3.5 §1.4 follow-up, 2026-08-21).
 *
 * Per the M3.5 spec §1.4: "available by default, required on
 * request" + "7-year retention" for the `tidy-job-photos` R2 bucket.
 * The retention is enforced as a Worker cron (NOT a native R2
 * lifecycle policy) because the spec requires the row to STAY in
 * D1 as an audit trail reference — the lifecycle policy would
 * expire the binary but leave the row with a dangling `r2_key`
 * pointing at a dead object. The cron handles BOTH sides: deletes
 * the R2 object + flips the row's status to 'expired'.
 *
 * Lock-in: this file pins the cron surface end-to-end so a future
 * refactor that drops the retention logic, widens/shortens the
 * 7-year window, removes the R2 delete, removes the status flip,
 * or moves the schedule off the 02:00 UTC slot fails one of these
 * tests.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const SCHEMA_TS = readFileSync(
  join(__dirname, '..', 'db', 'schema.ts'),
  'utf8'
);
const CRON_TS = readFileSync(
  join(__dirname, '..', 'cron.ts'),
  'utf8'
);
const WRANGLER_TOML = readFileSync(
  join(__dirname, '..', '..', 'wrangler.toml'),
  'utf8'
);

describe('v0.10.25 — schema widens the jobPhotos.status enum', () => {
  it("the status enum includes 'expired' (the retention cron's terminal state)", () => {
    expect(SCHEMA_TS).toMatch(
      /status:\s*text\(['"]status['"],\s*\{[^}]*enum:\s*\[[^\]]*['"]expired['"][^\]]*\]\s*\}\)\s*\.notNull\(\)/
    );
  });
});

describe('v0.10.25 — processJobPhotoRetention lives in src/cron.ts', () => {
  it('the function is declared (async, not exported — local to the file)', () => {
    expect(CRON_TS).toMatch(
      /async function processJobPhotoRetention\(env: Env, db: Db\)/
    );
  });

  it('the function bails silently when env.TIDY_JOB_PHOTOS is unset (dev safety)', () => {
    // The R2 binding is optional per env.ts (`TIDY_JOB_PHOTOS?: R2Bucket`).
    // The cron returns early when the binding is missing (rather than
    // throwing a TypeError that would kill the whole cron tick).
    expect(CRON_TS).toMatch(/const r2 = env\.TIDY_JOB_PHOTOS;/);
    expect(CRON_TS).toMatch(/if \(!r2\) \{[\s\S]*?return;/);
  });

  it('the cutoff is exactly 7 years (in ms, allowing for leap years)', () => {
    // 7 * 365.25 * 24 * 60 * 60 * 1000 — standard average-year math
    // (365.25 tolerates leap years). 7 * 365 = 2555 under-counts by
    // ~1 day per 4 years.
    expect(CRON_TS).toMatch(
      /JOB_PHOTO_RETENTION_YEARS_MS\s*=\s*7\s*\*\s*365\.25\s*\*\s*24\s*\*\s*60\s*\*\s*60\s*\*\s*1000/
    );
  });

  it('the SELECT filters by captured_at < cutoff AND status = uploaded', () => {
    expect(CRON_TS).toMatch(
      /lt\(schema\.jobPhotos\.capturedAt,\s*cutoffMs\)/
    );
    expect(CRON_TS).toMatch(
      /eq\(schema\.jobPhotos\.status,\s*['"]uploaded['"]\)/
    );
  });

  it('the SELECT is bounded by JOB_PHOTO_RETENTION_BATCH_SIZE (no full-table scan)', () => {
    expect(CRON_TS).toMatch(/\.limit\(JOB_PHOTO_RETENTION_BATCH_SIZE\)/);
    expect(CRON_TS).toMatch(/JOB_PHOTO_RETENTION_BATCH_SIZE\s*=\s*200/);
  });

  it('the loop calls env.TIDY_JOB_PHOTOS.delete(r2_key) + flips status to expired', () => {
    expect(CRON_TS).toMatch(/await r2\.delete\(row\.r2Key\)/);
    expect(CRON_TS).toMatch(
      /\.set\(\{\s*status:\s*['"]expired['"]\s*\}\)\s*\.where\(eq\(schema\.jobPhotos\.id,\s*row\.id\)\)/
    );
  });

  it('the r2_key is KEPT on the row after the binary is deleted (audit traceability)', () => {
    // The schema declares r2_key NOT NULL; the column stores the
    // historical R2 path even after the binary is gone (operators
    // can see WHERE the photo used to live). The status field is
    // the source of truth for "binary exists or not".
    expect(CRON_TS).not.toMatch(/\.set\(\{[^}]*r2Key:\s*null[^}]*\}\)/);
  });

  it('the loop catches per-row R2 errors without killing the batch', () => {
    expect(CRON_TS).toMatch(
      /try \{[\s\S]*?await r2\.delete\(row\.r2Key\)[\s\S]*?\} catch \(err\) \{[\s\S]*?console\.error/
    );
  });

  it('the cron logs a summary line on completion', () => {
    expect(CRON_TS).toMatch(
      /\[cron\] photo retention done: expired=\$\{expiredCount\} errors=\$\{errorCount\}/
    );
  });
});

describe('v0.10.25 — the retention cron runs on the 02:00 UTC slot', () => {
  it('handleScheduled() awaits processJobPhotoRetention', () => {
    expect(CRON_TS).toMatch(/await processJobPhotoRetention\(env, db\)/);
  });

  it('handleScheduled() wraps the call in try/catch with the canonical log line', () => {
    // The cron fires alongside processGeocodeBackfill, both wrapped in
    // their own try/catch. There are many try/catch blocks in
    // handleScheduled before the retention call, so we anchor on
    // the END (the "[cron] error in job photo retention:" log line
    // which is unique to this catch block) and walk backwards.
    expect(CRON_TS).toMatch(
      /try \{[\s\S]*?await processJobPhotoRetention\(env, db\)[\s\S]*?\} catch \(err\) \{[\s\S]*?error in job photo retention:/
    );
  });

  it('the cron lives AFTER processGeocodeBackfill (same data-hygiene slot)', () => {
    const idxGeocode = CRON_TS.search(/await processGeocodeBackfill\(env, db\);/);
    const idxRetention = CRON_TS.search(/await processJobPhotoRetention\(env, db\);/);
    expect(idxGeocode).toBeGreaterThan(0);
    expect(idxRetention).toBeGreaterThan(0);
    expect(idxRetention).toBeGreaterThan(idxGeocode);
  });

  it('wrangler.toml keeps the 02:00 UTC [triggers] slot for nightly crons', () => {
    expect(WRANGLER_TOML).toMatch(/crons\s*=\s*\["0 2 \* \* \*",\s*"0 14 \* \* \*"\]/);
  });
});