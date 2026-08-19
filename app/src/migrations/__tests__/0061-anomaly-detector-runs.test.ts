/**
 * v2 M2+ H6.1 (2026-08-17) — source-read tests for the anomaly_detector_runs
 * migration (app/migrations/0061_anomaly_detector_runs.sql).
 *
 * Per DB-HARDEN.md §6.6 (H6.1 spec — Audit log anomaly detector + nightly
 * cron wire): The detector persists its run result to a dedicated table.
 * The table is the audit trail of "the detector ran on date X, found N
 * findings, did/did not email the user."
 *
 * The 4 tests:
 *   1. The migration creates the anomaly_detector_runs table with the
 *      10 expected columns.
 *   2. The table has the started_at_idx index (the "show me recent runs"
 *      hot path).
 *   3. The table has the findings_count_idx partial index (the
 *      "show me runs that found anomalies" hot path with WHERE
 *      findings_count > 0).
 *   4. The migration comment references the H6.1 spec + the Q6.2
 *      decision (email on a hit).
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const MIGRATION_PATH = resolve(
  __dirname,
  '../../../migrations/0061_anomaly_detector_runs.sql'
);

const EXPECTED_COLUMNS = [
  'id',
  'started_at',
  'finished_at',
  'window_hours',
  'findings_count',
  'email_sent',
  'email_recipient',
  'findings_json',
  'error',
  'created_at',
];

describe('H6.1 — anomaly_detector_runs migration', () => {
  it('creates the table with the 10 expected columns', () => {
    const sql = readFileSync(MIGRATION_PATH, 'utf-8');
    const tableMatch = sql.match(
      /CREATE TABLE (IF NOT EXISTS)? anomaly_detector_runs \(([\s\S]*?)\)/s,
    );
    expect(tableMatch).not.toBeNull();
    const columns = tableMatch![2];
    for (const col of EXPECTED_COLUMNS) {
      // Match the column name as a word boundary at the start of a line.
      const colRegex = new RegExp(`^\\s*${col}\\s+`, 'm');
      expect(columns, `expected column "${col}" in the table`).toMatch(colRegex);
    }
  });

  it('creates the started_at_idx index for the "recent runs" hot path', () => {
    const sql = readFileSync(MIGRATION_PATH, 'utf-8');
    expect(sql).toMatch(
      /CREATE INDEX (IF NOT EXISTS)? anomaly_detector_runs_started_at_idx ON anomaly_detector_runs\(started_at\)/,
    );
  });

  it('creates the findings_count_idx partial index (WHERE findings_count > 0)', () => {
    const sql = readFileSync(MIGRATION_PATH, 'utf-8');
    expect(sql).toMatch(
      /CREATE INDEX (IF NOT EXISTS)? anomaly_detector_runs_findings_count_idx ON anomaly_detector_runs\(findings_count\) WHERE findings_count > 0/,
    );
  });

  it('references the H6.1 spec + the email-on-hit decision in the comment', () => {
    const sql = readFileSync(MIGRATION_PATH, 'utf-8');
    expect(sql).toContain('H6.1');
    expect(sql).toContain('§6.6');
    // The Q6.2 lock-in is documented in the doc; verify the migration
    // references the email-on-hit path (the email_sent column + the
    // email_recipient column).
    expect(sql).toContain('email_sent');
    expect(sql).toContain('email_recipient');
  });
});
