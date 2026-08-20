/**
 * Tests for v2 M2+ H7d.8 (2026-08-16) — H7d session
 * closeout.
 *
 * Per DB-HARDEN.md §7.13.8 (H7d.8 closeout, locked
 * 2026-08-16):
 *   H7d.8 is the H7d session closeout. The actual
 *   feature tests are in the 7 prior sub-slices (H7d.1
 *   → H7d.7 = 41 tests). H7d.8's 2 tests pin the closeout
 *   artifacts:
 *     - The version bump in app/package.json (was 0.9.7
 *       after H7c.4 → 0.9.8 after H7d.8 → 0.9.9 after
 *       H7d.9).
 *     - The 4 new H7d assertions in
 *       app/scripts/verify-h7c-full.cjs (the H7d.4
 *       sessions page badge + the H7d.6 forgot-email +
 *       the H7d.5 password form + the H7d.3 customer
 *       reply endpoint).
 *
 * H7d.8 test scope (~2 new tests, target 1419 -> 1421):
 *   - 1 source-read on app/package.json: the version is
 *     bumped to 0.9.8.
 *   - 1 source-read on app/scripts/verify-h7c-full.cjs:
 *     the 4 new H7d-specific assertions are present.
 */

import { describe, it, expect } from 'vitest';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const APP_DIR = join(import.meta.dirname, '..', '..');
const PACKAGE_JSON = readFileSync(join(APP_DIR, 'package.json'), 'utf-8');
const VERIFY_SCRIPT = join(APP_DIR, 'scripts/verify-h7c-full.cjs');

describe('v2 M2+ H7d.8 — H7d session closeout (2026-08-16)', () => {
  // ------------------------------------------------------------------
  // §1. app/package.json — version bump
  // ------------------------------------------------------------------
  describe('app/package.json — version is bumped to 0.10.13 (was 0.9.7 after H7c.4)', () => {
      it('the version field is "0.10.16" (chain: 0.9.7 H7c.4 → 0.9.8 H7d.8 → 0.9.9 H7d.9 → 0.10.0 H2d → 0.10.1 H1c.hotfix → 0.10.2 H2e → 0.10.3 H2f.1 → 0.10.4 H2f.2 → 0.10.5 H3a → 0.10.6 H8 closeout → 0.10.7 H9 closeout → 0.10.8 prod-runner route fix → 0.10.9 M3.5 field-ops layer → 0.10.10 M3.5 Task #5 route optimization → 0.10.11 M3.5 Task #2 geocode backfill cron → 0.10.12 M3.5 schedule/dispatch rebuild → 0.10.13 Optimize button prod bugfix (D1 batch `this`-binding) → 0.10.14 M3.5 §12.4 polish (save-as-draft + Optimize all + multi-day range opt) → 0.10.15 M3.5 Task #6 before/after photos → 0.10.16 M3.5 §1.5 Task #7 GPS check-in + geofence + soft override)', () => {
      // v2 M2+ version chain (each closeout bumps):
      //   - 0.9.7 after H7c.4
      //   - 0.9.8 after H7d.8
      //   - 0.9.9 after H7d.9
      //   - 0.10.0 after H2d (SP org-admin UI)
      //   - 0.10.1 after H1c.hotfix (2FA enable gate +
      //     Origin forward + QR fix — see DB-HARDEN.md §1.18)
      //   - 0.10.2 after H2e (SP-facing UI: onboard
      //     page + dashboard + /api/sp/jobs endpoint +
      //     4 new brand CSS classes — see DB-HARDEN.md §2.14)
      //   - 0.10.3 after H2f.1 (SP job detail + clock +
      //     complete — see DB-HARDEN.md §2.17)
      //   - 0.10.4 after H2f.2 (SP notes + photos + R2
      //     stream — see DB-HARDEN.md §2.18)
      //   - 0.10.5 after H3a (activity feed + page +
      //     1 new index — see DB-HARDEN.md §3.1)
      //   - 0.10.6 after H8 closeout (email preview)
      //   - 0.10.7 after H9 closeout (notifications)
      //   - 0.10.8 after prod-runner route fix (db:migrate:prod
//   - 0.10.9 after M3.5 field-ops layer (4 PRs + future polish)
//   - 0.10.10 after M3.5 Task #5 route optimization
//     (per-crew Optimize button + 30s undo toast on the dispatch
//     day view; lib/optimizer.ts (NN + 2-opt, "Tightest" single
//     mode per user direction 2026-08-20); POST /api/dispatch/
//     optimize apply + POST /api/schedule/optimize/revert undo;
//     migration 0074 route_optimizations applied via the runner;
//     audit_log row (action=route_optimized + symmetric
//     route_optimization_reverted); per-entry before-snapshot in
//     audit metadata; 30 source-read lock-in tests in
//     v2-m3-5-route-optimization.test.ts)
//   - 0.10.11 after M3.5 Task #2 geocode backfill cron
//     (lib/geocode.ts — Mapbox primary + Nominatim fallback provider
//     chain, 1.1s throttle, 30/60/120/240/365-day backoff cadence;
//     POST-free geocode cron in cron.ts that processes up to 60
//     buildings per 02:00 UTC tick; migration 0076 (applied via
//     wrangler d1 execute --file= directly because the runner
//     would skip it as the 0071 drift was already "recorded" in
//     d1_migrations); added buildings.geocode_attempts JSON column
//     for the backoff metadata; wrangler.toml new GEOCODE_* vars +
//     a separate 0 2 * * * cron slot; 32 source-read lock-in tests
//     in v2-m3-5-geocode-backfill.test.ts)
      //     now invokes scripts/idempotent-migrate.ts --remote;
      //     runner records into d1_migrations + skips already-
      //     recorded migrations — see app/migrations/AGENTS.md)
      //
      // Future version bumps need to update this test.
      const packageJson = JSON.parse(PACKAGE_JSON);
      expect(packageJson.version).toBe('0.10.16');
    });
  });

  // ------------------------------------------------------------------
  // §2. app/scripts/verify-h7c-full.cjs — 4 new H7d assertions
  // ------------------------------------------------------------------
  describe('app/scripts/verify-h7c-full.cjs — 4 new H7d-specific assertions are present', () => {
    it('the script has 4 new H7d-specific assertions (H7d.3 + H7d.4 + H7d.5 + H7d.6)', () => {
      // The script exists.
      expect(existsSync(VERIFY_SCRIPT), 'verify-h7c-full.cjs must exist').toBe(true);
      const script = readFileSync(VERIFY_SCRIPT, 'utf-8');
      // The H7d.3 customer-reply assertion.
      expect(script, 'verify-h7c-full.cjs must assert the H7d.3 customer reply').toMatch(/H7d\.3/);
      // The H7d.4 sessions page assertion.
      expect(script, 'verify-h7c-full.cjs must assert the H7d.4 sessions page').toMatch(/H7d\.4/);
      // The H7d.5 password form assertion.
      expect(script, 'verify-h7c-full.cjs must assert the H7d.5 password form').toMatch(/H7d\.5/);
      // The H7d.6 forgot-email assertion.
      expect(script, 'verify-h7c-full.cjs must assert the H7d.6 forgot-email').toMatch(/H7d\.6/);
      // The script's summary line was updated to mention H7d.
      expect(script, 'verify-h7c-full.cjs summary must mention H7d').toMatch(/H7c \+ H7d FULL live-verify/);
    });
  });
});
