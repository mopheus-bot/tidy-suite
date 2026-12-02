/**
 * Polish (2026-08-17) — shared formatting helpers for
 * the /app/* pages.
 *
 * Per docs/SECURITY-POSTURE.md (Preview page UI + history page stub):
 * The ships 2 page routes (preview + history). Both render
 *   epoch ms timestamps (created_at, sent_at, etc.) as a fixed
 *   YYYY-MM-DD HH:MM UTC string (matches the bid detail page's
 * Format). Before the polish, the formatter was duplicated
 *   in both files. This util is the single source of truth.
 */

/**
 * Format an epoch ms (or `Date`, or null/undefined) as a fixed
 * `YYYY-MM-DD HH:MM UTC` string. Matches the bid detail page's
 * format. We don't use `Intl.DateTimeFormat` because that can be
 * Locale-dependent; the spec is "show the date + time" and
 * the team uses a fixed en-US format for consistency.
 *
 * Returns `'—'` for null, undefined, or invalid Date.
 */
export function formatDateTime(ms: number | Date | null | undefined): string {
  if (ms == null) return '—';
  const d = ms instanceof Date ? ms : new Date(ms);
  if (Number.isNaN(d.getTime())) return '—';
  const yyyy = d.getUTCFullYear();
  const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(d.getUTCDate()).padStart(2, '0');
  const hh = String(d.getUTCHours()).padStart(2, '0');
  const min = String(d.getUTCMinutes()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd} ${hh}:${min} UTC`;
}
