#!/usr/bin/env -S npx tsx
/**
 * v2 M2+ H6.1 (2026-08-17) — Standalone CLI for the audit log
 * anomaly detector.
 *
 * Per DB-HARDEN.md §6.6 (H6.1 spec): The detector runs nightly via
 * the cron (src/cron.ts). For ad-hoc backfills, the CLI triggers
 * the internal HTTP endpoint with a custom window.
 *
 * Usage:
 *   pnpm tsx scripts/audit-log-anomaly-detector.ts                  # 24h window
 *   pnpm tsx scripts/audit-log-anomaly-detector.ts --days=7         # 7d window
 *   pnpm tsx scripts/audit-log-anomaly-detector.ts --days=90        # 90d window (max)
 *
 * The CLI hits the internal endpoint
 *   POST /api/_internal/anomaly-detector/run
 *   Headers: X-Anomaly-Detector-Token: <env-token>
 *   Body: { windowHours: <N> }
 *
 * The endpoint requires ANOMALY_DETECTOR_TOKEN to be set as a
 * wrangler secret. The CLI reads the secret from the env or from
 * the .env file.
 *
 * Why the CLI hits the HTTP endpoint (not a direct D1 call):
 *   The detector is read-only on the source tables. The only
 *   mutation is to anomaly_detector_runs + sending the email.
 *   Going through the HTTP endpoint exercises the same code path
 *   as the live-verify + the cron, so we catch any divergence.
 *   The D1 binding is Worker-side, so a CLI can't access it
 *   directly without the wrangler subprocess overhead.
 */
import { readFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';

// Load .dev.vars for local ANOMALY_DETECTOR_TOKEN (the wrangler dev
// convention — KV-style secrets in a .gitignore'd file). We parse it
// manually because dotenv isn't in the dep tree.
const DEV_VARS_PATH = resolve(__dirname, '..', '.dev.vars');
if (existsSync(DEV_VARS_PATH) && !process.env.ANOMALY_DETECTOR_TOKEN) {
  const content = readFileSync(DEV_VARS_PATH, 'utf-8');
  for (const line of content.split('\n')) {
    const m = line.match(/^ANOMALY_DETECTOR_TOKEN\s*=\s*"?([^"\n]+)"?/);
    if (m) process.env.ANOMALY_DETECTOR_TOKEN = m[1];
  }
}

const BASE_URL = process.env.ANOMALY_DETECTOR_BASE_URL ?? 'https://tidyhq.app';
const TOKEN = process.env.ANOMALY_DETECTOR_TOKEN;

if (!TOKEN) {
  console.error(
    'ANOMALY_DETECTOR_TOKEN is not set. ' +
      'Set it via:\n' +
      '  - export ANOMALY_DETECTOR_TOKEN=<token> in your shell\n' +
      '  - or add ANOMALY_DETECTOR_TOKEN=<token> to app/.dev.vars\n' +
      '  - or use `wrangler secret put ANOMALY_DETECTOR_TOKEN` for prod',
  );
  process.exit(1);
}

const args = process.argv.slice(2);
const daysArg = args.find((a) => a.startsWith('--days='));
const days = daysArg ? parseInt(daysArg.split('=')[1] ?? '1', 10) : 1;
if (isNaN(days) || days < 1) {
  console.error('Invalid --days value. Must be a positive integer.');
  process.exit(1);
}
const windowHours = days * 24;

console.log(`Running anomaly detector with window=${windowHours}h...`);

const response = await fetch(`${BASE_URL}/api/_internal/anomaly-detector/run`, {
  method: 'POST',
  headers: {
    'X-Anomaly-Detector-Token': TOKEN,
    'Content-Type': 'application/json',
  },
  body: JSON.stringify({ windowHours }),
});

if (!response.ok) {
  const text = await response.text();
  console.error(`HTTP ${response.status}: ${text}`);
  process.exit(1);
}

const result = (await response.json()) as {
  runId: string;
  startedAt: number;
  finishedAt: number;
  windowHours: number;
  findingsCount: number;
  emailSent: boolean;
  error: string | null;
  findings: Array<{
    pattern: string;
    table: string;
    key: string;
    orgCount: number;
  }>;
};

console.log(`\n--- Detector run result ---`);
console.log(`Run id:        ${result.runId}`);
console.log(`Window:        ${result.windowHours}h`);
console.log(`Started:       ${new Date(result.startedAt).toISOString()}`);
console.log(`Finished:      ${new Date(result.finishedAt).toISOString()}`);
console.log(`Duration:      ${result.finishedAt - result.startedAt}ms`);
console.log(`Findings:      ${result.findingsCount}`);
console.log(`Email sent:    ${result.emailSent}`);
console.log(`Error:         ${result.error ?? 'none'}`);

if (result.findingsCount > 0) {
  console.log(`\n--- Findings ---`);
  for (const f of result.findings) {
    console.log(
      `  ${f.pattern} | ${f.table} | key=${f.key} | orgs=${f.orgCount}`,
    );
  }
}

process.exit(0);
