/**
 * Shared helpers for list pages: sort + search + filter URL handling.
 *
 * Used by /app/bids, /app/prospects, /app/customers, /app/buildings,
 * /app/invoices, /app/profiles, /app/team. The same shape (URL params
 * + table rendering + filter bar) is reused everywhere; only the column
 * definitions change per-page.
 *
 * URL shape (consistent across all list pages):
 *   ?q=search          — text search, case-insensitive LIKE %q%
 *   ?sort=<field>      — sort by this column (whitelisted per page)
 *   ?dir=asc|desc      — sort direction
 *   ?status=<value>    — status filter (page-specific, free-form)
 */
import { asc, desc, type SQL } from 'drizzle-orm';
import { escape } from './page';

export type SortDir = 'asc' | 'desc';

/**
 * Read a sort key + dir from a URLSearchParams. Falls back to defaults
 * if the values are missing or the field isn't whitelisted.
 *
 * @param qs         the page's URLSearchParams
 * @param allowed    set of legal sort fields for this page
 * @param defaults   [field, dir] to use when none is provided
 */
export function readSort<F extends string>(
  qs: URLSearchParams,
  allowed: readonly F[],
  defaults: readonly [F, SortDir]
): { sort: F; dir: SortDir } {
  const rawSort = (qs.get('sort') ?? '').toLowerCase();
  const rawDir = (qs.get('dir') ?? '').toLowerCase();
  const sort = (allowed as readonly string[]).includes(rawSort) ? (rawSort as F) : defaults[0];
  const dir: SortDir = rawDir === 'asc' || rawDir === 'desc' ? (rawDir as SortDir) : defaults[1];
  return { sort, dir };
}

/**
 * Build the SQL ORDER BY for a sort. Whitelisted fields map to their
 * pre-resolved columns (passed in so callers can decide asc/desc on
 * their own drizzle column reference, e.g. to break ties).
 */
export function applySort<F extends string>(
  sortCol: SQL,
  dir: SortDir
): SQL {
  return dir === 'asc' ? asc(sortCol) : desc(sortCol);
}

/**
 * Sanitize a search query for a SQL LIKE. Strips wildcards the user
 * might have typed so a search for "10%" doesn't match everything,
 * and caps the length to prevent abuse.
 */
export function sanitizeQuery(q: string | null | undefined, maxLen = 200): string {
  if (!q) return '';
  return q.trim().slice(0, maxLen).replace(/[\\%_]/g, (c) => '\\' + c);
}

/**
 * Read a query string and return the cleaned search + sort. This is the
 * one-stop helper most list routes call at the top of their handler.
 */
export function readListParams<F extends string>(
  qs: URLSearchParams,
  allowedSortFields: readonly F[],
  defaultSort: readonly [F, SortDir]
): { q: string; sort: F; dir: SortDir; qs: URLSearchParams } {
  return {
    q: sanitizeQuery(qs.get('q')),
    ...readSort(qs, allowedSortFields, defaultSort),
    qs,
  };
}

/**
 * Build a link that toggles the sort on `field`, preserving every
 * other query param (q, status, dir for non-target columns, etc.).
 *
 *   - First click on a new column: ASC for text, DESC for dates/numbers
 *   - Click again: toggle to the other direction
 *
 * Returns { href, arrow }. Arrow is "↑" / "↓" / "" (empty if not
 * currently sorted by this field).
 */
export function sortLink<F extends string>(
  qs: URLSearchParams,
  field: F,
  currentSort: F,
  currentDir: SortDir,
  numericFields: readonly F[] = []
): { href: string; arrow: string } {
  const next = new URLSearchParams(qs);
  let nextDir: SortDir;
  if (currentSort === field) {
    // Toggle.
    nextDir = currentDir === 'asc' ? 'desc' : 'asc';
  } else {
    nextDir = numericFields.includes(field) ? 'desc' : 'asc';
  }
  next.set('sort', field);
  next.set('dir', nextDir);
  const arrow = currentSort === field ? (currentDir === 'asc' ? '↑' : '↓') : '';
  return { href: `?${next.toString()}`, arrow };
}

/**
 * Render the column header for a sortable column. Returns a `<th>`
 * element with a link inside, an aria-sort attribute, and an arrow
 * indicator. Right-align is supported for number columns.
 *
 * @param base  URL prefix for the link (e.g. '/app/pipeline/bids'). The sort
 *              query string is appended to this.
 */
export function sortTh<F extends string>(
  field: F,
  label: string,
  currentSort: F,
  currentDir: SortDir,
  qs: URLSearchParams,
  numericFields: readonly F[] = [],
  align: 'left' | 'right' = 'left',
  base: string = '/app/pipeline/bids'
): string {
  const link = sortLink(qs, field, currentSort, currentDir, numericFields);
  const cls = ['sort-th', align === 'right' ? 'sort-th-right' : ''].filter(Boolean).join(' ');
  const ariaSort = currentSort === field ? (currentDir === 'asc' ? 'ascending' : 'descending') : 'none';
  return `<th class="${cls}" aria-sort="${ariaSort}"><a href="${base}${link.href}">${escape(label)}<span class="sort-arrow">${link.arrow}</span></a></th>`;
}

/**
 * Render a search form. GET method so URLs are shareable. Preserves
 * the other params (status, sort, dir) as hidden inputs.
 */
export function searchForm(qs: URLSearchParams, base: string, opts: { placeholder?: string; clearHref?: string } = {}): string {
  const q = qs.get('q') ?? '';
  const status = qs.get('status');
  const sort = qs.get('sort');
  const dir = qs.get('dir');
  const hidden: string[] = [];
  if (status) hidden.push(`<input type="hidden" name="status" value="${escape(status)}" />`);
  if (sort) hidden.push(`<input type="hidden" name="sort" value="${escape(sort)}" />`);
  if (dir) hidden.push(`<input type="hidden" name="dir" value="${escape(dir)}" />`);
  return `<form class="search-form" method="get" action="${base}" role="search">
    <input class="form-search" type="search" name="q" value="${escape(q)}" placeholder="${escape(opts.placeholder ?? 'Search…')}" aria-label="Search" autocomplete="off" />
    ${hidden.join('\n    ')}
    <button class="btn" type="submit">Search</button>
    ${q ? `<a class="btn" href="${opts.clearHref ?? buildHref(base, qs, { q: '' })}">Clear</a>` : ''}
  </form>`;
}

/**
 * Build a URL with one or more query params changed/removed. Used
 * for filter links that need to clear a specific param (e.g. status=)
 * while keeping everything else.
 */
export function buildHref(base: string, qs: URLSearchParams, changes: Record<string, string | null>): string {
  const next = new URLSearchParams(qs);
  for (const [k, v] of Object.entries(changes)) {
    if (v === null || v === '') next.delete(k);
    else next.set(k, v);
  }
  const s = next.toString();
  return `${base}${s ? '?' + s : ''}`;
}

/**
 * Sort option shape for `sortDropdown` — a label and a value
 * formatted as `${field}-${dir}` so the URL stays compact.
 */
export type SortOption = { value: string; label: string };

/**
 * Render the sort dropdown for the list filter bar. Every list page
 * that wants sort UI calls this with its own `options` (the
 * category fields it allows sorting on, each paired with the
 * direction that makes sense for that field).
 *
 * The dropdown is a `<select>` inside a `<form method="get">` that
 * submits on change. The select's value is `${field}-${dir}`;
 * an inline `<script>` translates that into the separate `sort` +
 * `dir` hidden inputs the server reads.
 *
 * Existing query params (q, status, etc.) are preserved as hidden
 * inputs so the user doesn't lose their filter when re-sorting.
 *
 * Default sort key: if the user hasn't picked one, the dropdown
 * shows the first option as selected AND the URL has no ?sort=
 * (so the server uses its own DEFAULT_SORT constant — they MUST
 * match, otherwise the user sees one label selected but the page
 * is sorted by something else).
 */
export function sortDropdown(
  qs: URLSearchParams,
  base: string,
  options: readonly SortOption[],
  defaultValue: string
): string {
  // Resolve the currently-selected value. The URL's ?sort= + ?dir=
  // are the source of truth. If absent, fall back to defaultValue.
  const sortRaw = qs.get('sort');
  const dirRaw = qs.get('dir');
  const current = sortRaw
    ? `${sortRaw}-${dirRaw ?? 'asc'}`
    : defaultValue;
  // Hidden inputs preserve the other query params (q, status, etc.)
  // so a re-sort doesn't drop the user's filter.
  const hidden: string[] = [];
  for (const [k, v] of qs.entries()) {
    if (k === 'sort' || k === 'dir') continue;
    hidden.push(`<input type="hidden" name="${escape(k)}" value="${escape(v)}" />`);
  }
  return `<form class="sort-form" method="get" action="${base}">
    ${hidden.join('\n    ')}
    <label class="sort-label">Sort</label>
    <select name="sort-pair" aria-label="Sort order" onchange="this.form.submit()">
      ${options.map((o) => `<option value="${escape(o.value)}"${o.value === current ? ' selected' : ''}>${escape(o.label)}</option>`).join('')}
    </select>
    <input type="hidden" name="sort" value="" id="sort-pair-sort" />
    <input type="hidden" name="dir" value="" id="sort-pair-dir" />
  </form>
  <script>
    (function () {
      // Translate "sort-pair" value into separate sort/dir hidden
      // inputs before the form submits. The select itself only
      // carries the combined key; the server reads sort + dir
      // individually.
      var form = document.querySelector('form.sort-form');
      if (!form) return;
      function sync() {
        var pair = form.querySelector('select[name="sort-pair"]').value;
        var parts = pair.split('-');
        form.querySelector('#sort-pair-sort').value = parts[0] || 'created';
        form.querySelector('#sort-pair-dir').value = parts[1] || 'desc';
      }
      form.addEventListener('submit', sync);
      form.querySelector('select[name="sort-pair"]').addEventListener('change', sync);
    })();
  </script>`;
}
