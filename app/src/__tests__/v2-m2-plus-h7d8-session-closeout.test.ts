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
  describe('app/package.json — version is bumped to 0.10.1 (was 0.9.7 after H7c.4)', () => {
    it('the version field is "0.10.1" (chain: 0.9.7 H7c.4 → 0.9.8 H7d.8 → 0.9.9 H7d.9 → 0.10.0 H2d → 0.10.1 H1c.hotfix)', () => {
      // v2 M2+ version chain (each closeout bumps):
      //   - 0.9.7 after H7c.4
      //   - 0.9.8 after H7d.8
      //   - 0.9.9 after H7d.9
      //   - 0.10.0 after H2d (the SP org-admin UI shipped
      //     with a major version bump because the operator
      //     could now actually use the H2 surface)
      //   - 0.10.1 after H1c.hotfix (this hotfix fixes the
      //     /app/2fa-enroll/enable gate that was silently
      //     breaking 2FA enrollment for Corporate-tier
      //     users — see DB-HARDEN.md §1.16)
      //
      // This test was originally written at the H7d.8
      // closeout to pin 0.9.8, then updated at H7d.9 to
      // pin 0.9.9. The H2d bump to 0.10.0 was missed (the
      // test stayed at 0.9.9). The H1c.hotfix bump to
      // 0.10.1 is the right time to fix it: 0.10.1 is the
      // current prod version after this hotfix deploys.
      // Future version bumps need to update this test.
      const packageJson = JSON.parse(PACKAGE_JSON);
      expect(packageJson.version).toBe('0.10.1');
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
