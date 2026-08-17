/**
 * v2 M2+ H3b (2026-08-16) — CSV export helper tests.
 *
 * Per DB-HARDEN.md §3.2 (H3 plan, locked 2026-08-16):
 *   The activity page needs an "Export to CSV" button that
 *   exports the filtered result to a CSV file. The CSV is
 *   built client-side from the /api/team/activity JSON
 *   response (the existing endpoint; no new server round-
 *   trip). This test exercises the testable CSV helper
 *   (src/lib/csv.ts); the page's inline <script> embeds a
 *   minimal copy of the same logic (server-rendered inline
 *   scripts can't import modules — per the topbar-JS-trap
 *   rule in app/AGENTS.md). The page's embed is verified by
 *   a separate source-read test in the H3b page test.
 */
import { describe, it, expect } from 'vitest';
import {
  csvEscape,
  ACTIVITY_CSV_COLUMNS,
  activityRowToCsvCells,
  buildCsv,
  buildExportFilename,
} from '../lib/csv';

describe('v2 M2+ H3b — CSV escape (RFC 4180)', () => {
  it('passes plain strings through unchanged', () => {
    expect(csvEscape('hello')).toBe('hello');
    expect(csvEscape('Acme Janitorial')).toBe('Acme Janitorial');
    expect(csvEscape('2026-08-16')).toBe('2026-08-16');
  });

  it('returns empty string for null and undefined', () => {
    expect(csvEscape(null)).toBe('');
    expect(csvEscape(undefined)).toBe('');
  });

  it('coerces non-strings via String()', () => {
    expect(csvEscape(42)).toBe('42');
    expect(csvEscape(true)).toBe('true');
    expect(csvEscape(false)).toBe('false');
    expect(csvEscape(0)).toBe('0');
  });

  it('wraps values containing comma in double-quotes', () => {
    expect(csvEscape('Acme, Inc.')).toBe('"Acme, Inc."');
  });

  it('wraps values containing newline in double-quotes', () => {
    expect(csvEscape('line1\nline2')).toBe('"line1\nline2"');
    expect(csvEscape('line1\r\nline2')).toBe('"line1\r\nline2"');
  });

  it('doubles embedded double-quotes (the RFC 4180 escape rule)', () => {
    expect(csvEscape('she said "hi"')).toBe('"she said ""hi"""');
  });
});

describe('v2 M2+ H3b — activityRowToCsvCells', () => {
  it('produces 6 cells (one per ACTIVITY_CSV_COLUMNS entry)', () => {
    const cells = activityRowToCsvCells({
      timestamp: Date.parse('2026-08-16T23:25:00Z'),
      userName: 'Morgan',
      source: 'user',
      type: 'customer_created',
    });
    expect(cells).toHaveLength(ACTIVITY_CSV_COLUMNS.length);
    expect(ACTIVITY_CSV_COLUMNS).toHaveLength(6);
  });

  it('formats the timestamp as UTC ISO 8601', () => {
    const cells = activityRowToCsvCells({
      timestamp: Date.parse('2026-08-16T23:25:00.123Z'),
      userName: 'Morgan',
      source: 'user',
      type: 'customer_created',
    });
    expect(cells[0]).toBe('2026-08-16T23:25:00.123Z');
  });

  it('falls back to userId when userName is null', () => {
    const cells = activityRowToCsvCells({
      timestamp: Date.now(),
      userName: null,
      userId: 'usr_abc123',
      source: 'user',
      type: 'login_returned',
    });
    expect(cells[1]).toBe('usr_abc123');
  });

  it('uses typeLabel when provided (the human-readable form)', () => {
    const cells = activityRowToCsvCells({
      timestamp: Date.now(),
      userName: 'Morgan',
      source: 'user',
      type: 'customer_created',
      typeLabel: 'Created customer',
    });
    expect(cells[3]).toBe('Created customer');
  });

  it('falls back to type when typeLabel is missing', () => {
    const cells = activityRowToCsvCells({
      timestamp: Date.now(),
      userName: 'Morgan',
      source: 'user',
      type: 'unknown_event',
    });
    expect(cells[3]).toBe('unknown_event');
  });

  it('serializes metadata as a JSON string', () => {
    const cells = activityRowToCsvCells({
      timestamp: Date.now(),
      userName: 'Morgan',
      source: 'user',
      type: 'bid_sent',
      metadata: { bidId: 'bid_xyz', amount: 1234 },
    });
    expect(cells[5]).toBe('{"bidId":"bid_xyz","amount":1234}');
  });

  it('leaves the target column empty when both label and type are null', () => {
    const cells = activityRowToCsvCells({
      timestamp: Date.now(),
      userName: 'Morgan',
      source: 'system',
      type: 'crew_invited',
    });
    expect(cells[4]).toBe('');
  });
});

describe('v2 M2+ H3b — buildCsv', () => {
  it('renders the header + the rows with CRLF line endings (RFC 4180 / Excel-friendly)', () => {
    const csv = buildCsv(ACTIVITY_CSV_COLUMNS as unknown as string[], [
      ['2026-08-16T23:25:00Z', 'Morgan', 'user', 'customer_created', '', ''],
      ['2026-08-16T23:26:00Z', 'System', 'system', 'crew_invited', '', ''],
    ]);
    const lines = csv.split('\r\n');
    expect(lines[0]).toBe('Timestamp (UTC),User,Source,Event,Target,Metadata');
    expect(lines[1]).toBe('2026-08-16T23:25:00Z,Morgan,user,customer_created,,');
    expect(lines[2]).toBe('2026-08-16T23:26:00Z,System,system,crew_invited,,');
    expect(lines[3]).toBe(''); // trailing CRLF
  });

  it('escapes commas + quotes in the header', () => {
    const csv = buildCsv(['plain', 'has, comma', 'has "quote"'], []);
    const lines = csv.split('\r\n');
    expect(lines[0]).toBe('plain,"has, comma","has ""quote"""');
  });

  it('produces a parseable CSV when metadata contains a comma', () => {
    // Regression: a metadata value with a comma would
    // corrupt the row without escaping. This is the
    // BidGuru / ZenMaid parity case — bid metadata
    // commonly contains notes with commas.
    const csv = buildCsv(ACTIVITY_CSV_COLUMNS as unknown as string[], [
      ['2026-08-16T23:25:00Z', 'Morgan', 'user', 'bid_sent', 'Acme', 'note with, comma'],
    ]);
    const lines = csv.split('\r\n');
    expect(lines[1]).toBe(
      '2026-08-16T23:25:00Z,Morgan,user,bid_sent,Acme,"note with, comma"'
    );
  });

  it('returns header-only when there are no rows', () => {
    const csv = buildCsv(ACTIVITY_CSV_COLUMNS as unknown as string[], []);
    const lines = csv.split('\r\n');
    expect(lines).toHaveLength(2); // header + trailing empty
    expect(lines[0]).toBe('Timestamp (UTC),User,Source,Event,Target,Metadata');
    expect(lines[1]).toBe('');
  });
});

describe('v2 M2+ H3b — buildExportFilename', () => {
  it('produces a tidy-activity-{orgName}-{from}_to_{to}.csv filename', () => {
    expect(buildExportFilename('Acme Janitorial', '2026-07-17', '2026-08-16')).toBe(
      'tidy-activity-Acme-Janitorial-2026-07-17_to_2026-08-16.csv'
    );
  });

  it('replaces spaces + special chars with dashes (safe for macOS / Windows)', () => {
    // Comma + apostrophe + ampersand — the real-world "Bob's
    // Janitorial, LLC & Co." case. Spaces and special chars
    // become dashes; leading/trailing dashes are stripped.
    // Periods are allowed (safe on all OSes; "Co." stays).
    expect(buildExportFilename("Bob's Janitorial, LLC & Co.", '2026-07-17', '2026-08-16')).toBe(
      'tidy-activity-Bob-s-Janitorial-LLC-Co.-2026-07-17_to_2026-08-16.csv'
    );
  });

  it('caps the org-name segment at 60 chars (avoid Windows MAX_PATH issues)', () => {
    const longOrg = 'A'.repeat(100);
    const filename = buildExportFilename(longOrg, '2026-07-17', '2026-08-16');
    // tidy-activity-{60 As}-2026-07-17_to_2026-08-16.csv
    expect(filename).toBe(`tidy-activity-${'A'.repeat(60)}-2026-07-17_to_2026-08-16.csv`);
  });

  it('falls back to "org" when the org name has no safe chars left', () => {
    expect(buildExportFilename('!@#$%', '2026-07-17', '2026-08-16')).toBe(
      'tidy-activity-org-2026-07-17_to_2026-08-16.csv'
    );
  });
});
