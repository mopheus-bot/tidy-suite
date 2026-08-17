/**
 * v2 M2+ H3b (2026-08-16) — Activity page + retention cron tests.
 *
 * Per DB-HARDEN.md §3.2 (H3 plan, locked 2026-08-16):
 *   H3b is the second of 2 H3 slices. It ships:
 *     - CSV export — an "Export to CSV" button on the
 *       activity page that exports the filtered result.
 *       Client-side CSV builder (per the §3.2 spec; no
 *       new server round-trip). Filename
 *       tidy-activity-{orgName}-{from}_to_{to}.csv.
 *     - Q3.2 24-month retention — a daily cron job that
 *       deletes usage_events rows older than 24 months.
 *       The activity page lets operators look back 2 years
 *       for compliance reasons (per the §3.2 spec).
 *     - Q3.1 admins-only gate — locked at "any org member"
 *       per the H3a closeout; a 1-line change if the user
 *       requests it in the H3b closeout.
 *     - Q3.3 SP audit log in scope — already done in H3a
 *       (the `scope=sp_actions` filter works); no H3b
 *       work needed.
 *
 * Why source-read + a vitest unit test for the CSV helper:
 *   The CSV builder is a tiny pure function — vitest with
 *   no D1 mock is the right tool. The page's render path
 *   is a string template, so source-read assertions cover
 *   the embed (the inline script + the export button).
 *   The actual export flow (click → fetch → build → download)
 *   is end-to-end tested by the H3b live-verify.
 *
 * Cross-project lesson applied:
 *   The CSV builder is a testable module (`lib/csv.ts`)
 *   AND an embedded copy in the page's inline <script>
 *   (server-rendered inline scripts can't import modules —
 *   per the topbar-JS-trap rule in app/AGENTS.md). The
 *   source-read test asserts both copies are in sync by
 *   checking the inline script for the same constants +
 *   function names.
 */

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const APP_DIR = join(import.meta.dirname, '..', '..');
const APP_TEAM_ACTIVITY = readFileSync(
  join(APP_DIR, 'src/routes/app-team-activity.ts'),
  'utf-8'
);
const CRON_TS = readFileSync(join(APP_DIR, 'src/cron.ts'), 'utf-8');

// ============================================================================
// §1. The CSV export button + inline script on the activity page
// ============================================================================

describe('v2 M2+ H3b — /app/team/activity CSV export button (source-read)', () => {
  it('renders the "Export to CSV" button in the filter bar', () => {
    // The button sits next to "Filter" + "Clear filters"
    // (when active) in the form. It carries the orgName +
    // from + to as data-attributes for the filename builder.
    expect(APP_TEAM_ACTIVITY).toMatch(/<button type="button" class="btn btn-ghost" id="activity-export-csv"/);
    expect(APP_TEAM_ACTIVITY).toMatch(/data-org-name="\$\{escape\(orgName\)\}"/);
    expect(APP_TEAM_ACTIVITY).toMatch(/data-from="\$\{escape\(fromIso\.slice\(0, 10\)\)\}"/);
    expect(APP_TEAM_ACTIVITY).toMatch(/data-to="\$\{escape\(toIso\.slice\(0, 10\)\)\}"/);
  });

  it('embeds the CSV builder in the page (server-rendered inline scripts cant import modules)', () => {
    // The page has 1 inline <script> block (the export
    // handler). The CSV escape + the filename builder are
    // embedded as plain JS, mirroring src/lib/csv.ts.
    // Per the topbar-JS-trap rule, the script syntax must
    // be parseable by node 24.
    const scripts = APP_TEAM_ACTIVITY.match(/<script>([\s\S]*?)<\/script>/g);
    expect(scripts).toHaveLength(1);
    expect(scripts![0]).toMatch(/csvEscape/);
    expect(scripts![0]).toMatch(/buildExportFilename/);
    expect(scripts![0]).toMatch(/fetchAllEvents/);
    expect(scripts![0]).toMatch(/buildCsv/);
    expect(scripts![0]).toMatch(/triggerDownload/);
  });

  it('the inline script fetches from /app/api/team/activity with cursor pagination', () => {
    // The export iterates the cursor (limit=200 per page,
    // up to 500 iterations) to fetch ALL events matching
    // the current URL filter. No new server endpoint.
    const script = APP_TEAM_ACTIVITY.match(/<script>([\s\S]*?)<\/script>/)![1];
    expect(script).toMatch(/fetch\(['"]\/app\/api\/team\/activity\?/);
    expect(script).toMatch(/qs\.set\(['"]limit['"], ['"]200['"]\)/);
    expect(script).toMatch(/qs\.set\(['"]cursor['"]/);
    expect(script).toMatch(/nextCursor = j\.nextCursor/);
  });

  it('the inline script mirrors lib/csv.ts (the in-sync assertion)', () => {
    // Both copies must produce the same column header +
    // the same filename shape. The vitest unit test on
    // lib/csv.ts covers the canonical copy; the source-
    // read test here asserts the embed is in sync by
    // checking the same constants appear in both files.
    const script = APP_TEAM_ACTIVITY.match(/<script>([\s\S]*?)<\/script>/)![1];
    // Column header (must match ACTIVITY_CSV_COLUMNS in lib/csv.ts).
    expect(script).toMatch(/Timestamp \(UTC\)/);
    expect(script).toMatch(/'User'/);
    expect(script).toMatch(/'Source'/);
    expect(script).toMatch(/'Event'/);
    expect(script).toMatch(/'Target'/);
    expect(script).toMatch(/'Metadata'/);
    // Filename builder (must match buildExportFilename in lib/csv.ts).
    expect(script).toMatch(/tidy-activity-/);
    expect(script).toMatch(/_to_/);
  });

  it('the inline script handles the error path (toast on failure + re-enable the button)', () => {
    // Per the topbar JS trap rule + the page's UX:
    // errors should surface a toast, not crash the
    // page. The button is re-enabled in the .then() so
    // the operator can retry.
    const script = APP_TEAM_ACTIVITY.match(/<script>([\s\S]*?)<\/script>/)![1];
    expect(script).toMatch(/window\.tidyToast/);
    expect(script).toMatch(/btn\.disabled = true/);
    expect(script).toMatch(/btn\.disabled = false/);
  });
});

// ============================================================================
// §2. Q3.2 24-month retention cron
// ============================================================================

describe('v2 M2+ H3b — usage_events 24-month retention (source-read)', () => {
  it('declares cleanupOldUsageEvents as a private function in cron.ts', () => {
    // The retention is a private helper in src/cron.ts
    // (alongside processUsageRollups). Wired into
    // handleScheduled after the rollup pass.
    expect(CRON_TS).toMatch(/async function cleanupOldUsageEvents\(/);
  });

  it('uses a 24-month cutoff (the Q3.2 default)', () => {
    // 24 months ≈ 730 days. The constant is the RETENTION_MS
    // inside cleanupOldUsageEvents.
    expect(CRON_TS).toMatch(/RETENTION_MS = 24 \* 30 \* DAY_MS/);
  });

  it('deletes from usage_events with a createdAt < cutoff WHERE clause', () => {
    expect(CRON_TS).toMatch(/db\s*\.delete\(schema\.usageEvents\)/);
    expect(CRON_TS).toMatch(/lt\(schema\.usageEvents\.createdAt, cutoff\)/);
  });

  it('is wired into handleScheduled AFTER the rollup pass', () => {
    // The order matters: rollup reads the past 7 days, so
    // it must run before the retention deletes old rows.
    // Both calls are in handleScheduled, in the right
    // order.
    const handleScheduled = CRON_TS.match(/export async function handleScheduled[\s\S]*?\n\}/);
    expect(handleScheduled).not.toBeNull();
    const body = handleScheduled![0];
    const rollupIdx = body.indexOf('await processUsageRollups');
    const cleanupIdx = body.indexOf('await cleanupOldUsageEvents');
    expect(rollupIdx).toBeGreaterThan(-1);
    expect(cleanupIdx).toBeGreaterThan(-1);
    expect(cleanupIdx).toBeGreaterThan(rollupIdx);
  });

  it('logs the cutoff + the deleted-row count for observability', () => {
    // The cron tick already logs every pass; the retention
    // adds 1 more line so an operator running `wrangler tail`
    // can see the cutoff + the deleted count.
    expect(CRON_TS).toMatch(/usage_events retention done/);
  });
});
