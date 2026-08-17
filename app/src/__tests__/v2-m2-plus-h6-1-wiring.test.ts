/**
 * v2 M2+ H6.1 (2026-08-17) — Source-read tests for the H6.1 wiring.
 *
 * Per DB-HARDEN.md §6.6 (H6.1 spec — Audit log anomaly detector + nightly
 * cron wire): The detector is wired into the cron + an internal HTTP
 * endpoint. These tests verify the wiring is in place without running
 * the full end-to-end (the live-verify exercises the actual flow).
 *
 * The 4 tests:
 *   1. The cron (`src/cron.ts`) imports runAnomalyDetector + persistDetectorRun
 *      + auditLogAnomaly + the ANOMALY_EMAIL_RECIPIENT constant.
 *   2. The cron handleScheduled function calls runAnomalyDetector with
 *      windowHours: 24 + on findings, fires the email via trySendEmail
 *      + persists the run via persistDetectorRun.
 *   3. The internal HTTP endpoint is mounted at
 *      /api/_internal/anomaly-detector in `src/index.ts` + checks
 *      the X-Anomaly-Detector-Token header against the env token.
 *   4. The ANOMALY_DETECTOR_TOKEN env var is declared in `src/lib/env.ts`.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const CRON_PATH = resolve(__dirname, '../cron.ts');
const INDEX_PATH = resolve(__dirname, '../index.ts');
const ENV_PATH = resolve(__dirname, '../lib/env.ts');
const ROUTE_PATH = resolve(
  __dirname,
  '../routes/api-cron-anomaly-detector.ts',
);

describe('H6.1 — wiring source-read tests', () => {
  it('cron.ts imports the detector + email template + persist helper + the recipient', () => {
    const cron = readFileSync(CRON_PATH, 'utf-8');
    expect(cron).toMatch(/import\s*\{[^}]*runAnomalyDetector[^}]*\}\s*from\s*['"]\.\/lib\/anomaly-detector['"]/);
    expect(cron).toMatch(/import\s*\{[^}]*persistDetectorRun[^}]*\}\s*from\s*['"]\.\/lib\/anomaly-detector['"]/);
    expect(cron).toMatch(/import\s*\{[^}]*auditLogAnomaly[^}]*\}\s*from\s*['"]\.\/lib\/email-templates['"]/);
    expect(cron).toMatch(/ANOMALY_EMAIL_RECIPIENT\s*=\s*['"]tidy-test-account@proton\.me['"]/);
  });

  it('cron handleScheduled runs the detector with 24h window + emails on hit + persists the run', () => {
    const cron = readFileSync(CRON_PATH, 'utf-8');
    expect(cron).toMatch(/runAnomalyDetector\(env\.DB,\s*\{\s*windowHours:\s*24\s*\}\)/);
    // The cron only fires the email when findings.length > 0.
    expect(cron).toMatch(/result\.findings\.length\s*>\s*0/);
    // The cron persists the run unconditionally (even on 0 findings).
    expect(cron).toMatch(/persistDetectorRun\(\s*env\.DB,\s*result,/);
  });

  it('index.ts mounts the internal endpoint at /api/_internal/anomaly-detector', () => {
    const index = readFileSync(INDEX_PATH, 'utf-8');
    expect(index).toMatch(
      /app\.route\(['"]\/api\/_internal\/anomaly-detector['"],\s*apiCronAnomalyDetector\)/,
    );
    expect(index).toMatch(
      /import\s+apiCronAnomalyDetector\s+from\s+['"]\.\/routes\/api-cron-anomaly-detector['"]/,
    );
  });

  it('env.ts declares ANOMALY_DETECTOR_TOKEN (optional, string)', () => {
    const env = readFileSync(ENV_PATH, 'utf-8');
    expect(env).toMatch(/ANOMALY_DETECTOR_TOKEN\?:\s*string/);
  });

  it('the internal HTTP route checks X-Anomaly-Detector-Token + calls runAnomalyDetector + trySendEmail', () => {
    const route = readFileSync(ROUTE_PATH, 'utf-8');
    expect(route).toMatch(/X-Anomaly-Detector-Token/);
    expect(route).toMatch(/ANOMALY_DETECTOR_TOKEN/);
    expect(route).toMatch(/runAnomalyDetector/);
    expect(route).toMatch(/trySendEmail/);
    expect(route).toMatch(/persistDetectorRun/);
  });
});
