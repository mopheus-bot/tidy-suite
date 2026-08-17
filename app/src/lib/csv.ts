/**
 * v2 M2+ H3b (2026-08-16) — CSV builder for the activity export.
 *
 * Per DB-HARDEN.md §3.2 (H3 plan, locked 2026-08-16):
 *   "Export to CSV button (top right): Exports the filtered
 *   result to a CSV file. Filename: tidy-activity-{orgName}-
 *   {dateRange}.csv. Generated client-side (no server round-
 *   trip) using a small inline CSV builder."
 *
 * The export is client-side: the browser fetches the existing
 * /app/api/team/activity JSON endpoint (paginating via the
 * cursor), builds the CSV string in memory, and triggers a
 * download via a temporary <a download> link. The server
 * doesn't see a CSV request — it only serves the JSON feed.
 *
 * This module is the testable version of the CSV builder.
 * The page's inline <script> embeds a minimal copy of the
 * same logic (per the topbar-JS-trap rule: server-rendered
 * inline scripts can't import modules; the embedded copy is
 * the page's runtime, this module is the test surface).
 * Keep the two in sync — there's a vitest suite that
 * exercises the module + a source-read test in the H3b test
 * file that verifies the page embeds the same constants.
 */

/** RFC 4180 escape: wrap in quotes if the value contains
 *  a comma, double-quote, or newline; double any embedded
 *  quotes. The common case (no special chars) is the
 *  unquoted form. */
export function csvEscape(value: unknown): string {
  if (value === null || value === undefined) return '';
  const s = String(value);
  if (/[",\n\r]/.test(s)) {
    return '"' + s.replace(/"/g, '""') + '"';
  }
  return s;
}

/** The 6 activity-CSV columns. Order matters — the
 *  client-side download uses this order. */
export const ACTIVITY_CSV_COLUMNS = [
  'Timestamp (UTC)',
  'User',
  'Source',
  'Event',
  'Target',
  'Metadata',
] as const;

/** Build one CSV row from an ActivityRow. Returns a string[]
 *  of length ACTIVITY_CSV_COLUMNS.length; the caller joins
 *  with commas + csvEscape on each cell. */
export function activityRowToCsvCells(row: {
  timestamp: number;
  userName?: string | null;
  userId?: string | null;
  source: string;
  type: string;
  typeLabel?: string | null;
  targetLabel?: string | null;
  targetType?: string | null;
  metadata?: Record<string, unknown> | null;
}): string[] {
  return [
    new Date(row.timestamp).toISOString(),
    row.userName ?? row.userId ?? '',
    row.source,
    row.typeLabel ?? row.type,
    row.targetLabel ?? row.targetType ?? '',
    row.metadata ? JSON.stringify(row.metadata) : '',
  ];
}

/** Build the full CSV string from a header + N rows. The
 *  caller passes the row cells (already extracted via
 *  activityRowToCsvCells); this joins with commas + applies
 *  csvEscape to each cell. Uses CRLF line endings per
 *  RFC 4180 (Excel-friendly). */
export function buildCsv(header: readonly string[], rowCells: string[][]): string {
  const lines = [header.map(csvEscape).join(',')];
  for (const cells of rowCells) {
    lines.push(cells.map(csvEscape).join(','));
  }
  return lines.join('\r\n') + '\r\n';
}

/** Build a safe filename for the export. The org name and
 *  date range come from URL params; both go through the same
 *  escape rule as CSV cells (commas + quotes are the risk
 *  for filenames on macOS / Windows). Format:
 *    tidy-activity-{orgName}-{from}_to_{to}.csv
 *  Example: tidy-activity-Acme-Janitorial-2026-07-17_to_2026-08-16.csv */
export function buildExportFilename(
  orgName: string,
  fromIsoDate: string,
  toIsoDate: string
): string {
  const safeOrg = orgName
    .replace(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60) || 'org';
  const safeFrom = fromIsoDate.slice(0, 10);
  const safeTo = toIsoDate.slice(0, 10);
  return `tidy-activity-${safeOrg}-${safeFrom}_to_${safeTo}.csv`;
}
