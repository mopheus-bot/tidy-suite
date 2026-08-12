/**
 * Tests for the shared list-page helpers (sort + search + filter URL
 * handling) used by /app/bids, /app/prospects, /app/customers,
 * /app/buildings, /app/invoices, /app/team.
 *
 * These are pure-string helpers that turn URLSearchParams into hrefs
 * and <th> markup. The behavior that matters for the MVP-grade UX is:
 *   - readSort rejects unknown fields, falls back to defaults
 *   - sortLink toggles on the same field, picks the right initial dir
 *     (DESC for numeric/date, ASC for text)
 *   - sortTh emits the aria-sort attribute + arrow
 *   - searchForm preserves other params as hidden inputs
 *   - sanitizeQuery escapes LIKE wildcards
 *   - buildHref changes one param without disturbing the rest
 */
import { describe, it, expect } from 'vitest';
import {
  readSort,
  sanitizeQuery,
  readListParams,
  sortLink,
  sortTh,
  searchForm,
  buildHref,
} from '../list';

describe('list helpers — sanitizeQuery', () => {
  it('returns empty for null/undefined/empty', () => {
    expect(sanitizeQuery(null)).toBe('');
    expect(sanitizeQuery(undefined)).toBe('');
    expect(sanitizeQuery('')).toBe('');
  });

  it('trims and caps length', () => {
    const long = 'x'.repeat(500);
    expect(sanitizeQuery(long, 50)).toBe('x'.repeat(50));
    expect(sanitizeQuery('  hello  ')).toBe('hello');
  });

  it('escapes LIKE wildcards so user input does not match everything', () => {
    expect(sanitizeQuery('100%')).toBe('100\\%');
    expect(sanitizeQuery('foo_bar')).toBe('foo\\_bar');
    expect(sanitizeQuery('back\\slash')).toBe('back\\\\slash');
  });
});

describe('list helpers — readSort', () => {
  const allowed = ['title', 'created'] as const;

  it('uses defaults when params are missing', () => {
    const qs = new URLSearchParams('');
    const r = readSort(qs, allowed, ['created', 'desc']);
    expect(r).toEqual({ sort: 'created', dir: 'desc' });
  });

  it('uses defaults when sort field is not whitelisted (preserves a valid dir)', () => {
    const qs = new URLSearchParams('sort=evil&dir=asc');
    const r = readSort(qs, allowed, ['created', 'desc']);
    // sort falls back to default; dir=asc is a valid direction so it's kept
    expect(r.sort).toBe('created');
    expect(r.dir).toBe('asc');
  });

  it('rejects an unknown direction', () => {
    const qs = new URLSearchParams('sort=title&dir=sideways');
    const r = readSort(qs, allowed, ['created', 'desc']);
    expect(r.sort).toBe('title');
    expect(r.dir).toBe('desc');
  });

  it('accepts a whitelisted field and dir', () => {
    const qs = new URLSearchParams('sort=title&dir=asc');
    const r = readSort(qs, allowed, ['created', 'desc']);
    expect(r).toEqual({ sort: 'title', dir: 'asc' });
  });
});

describe('list helpers — sortLink', () => {
  it('toggles ASC → DESC on the same field', () => {
    const qs = new URLSearchParams('sort=title&dir=asc');
    const r = sortLink(qs, 'title', 'title', 'asc');
    expect(r.arrow).toBe('↑');
    expect(r.href).toContain('sort=title');
    expect(r.href).toContain('dir=desc');
  });

  it('toggles DESC → ASC on the same field', () => {
    const qs = new URLSearchParams('sort=title&dir=desc');
    const r = sortLink(qs, 'title', 'title', 'desc');
    expect(r.arrow).toBe('↓');
    expect(r.href).toContain('dir=asc');
  });

  it('picks DESC first for a numeric field not currently sorted', () => {
    const qs = new URLSearchParams('');
    const r = sortLink(qs, 'per_visit', 'title', 'asc', ['per_visit']);
    expect(r.arrow).toBe('');
    expect(r.href).toContain('sort=per_visit');
    expect(r.href).toContain('dir=desc');
  });

  it('picks ASC first for a text field not currently sorted', () => {
    const qs = new URLSearchParams('');
    const r = sortLink(qs, 'title', 'created', 'desc');
    expect(r.arrow).toBe('');
    expect(r.href).toContain('sort=title');
    expect(r.href).toContain('dir=asc');
  });

  it('preserves other query params (q, status) when changing sort', () => {
    const qs = new URLSearchParams('q=tower&status=draft&sort=created&dir=desc');
    const r = sortLink(qs, 'title', 'created', 'desc');
    expect(r.href).toContain('q=tower');
    expect(r.href).toContain('status=draft');
    expect(r.href).toContain('sort=title');
    expect(r.href).toContain('dir=asc');
  });
});

describe('list helpers — sortTh', () => {
  it('emits a th with aria-sort="none" when not the current sort column', () => {
    const qs = new URLSearchParams('sort=created&dir=desc');
    const html = sortTh('title', 'Title', 'created', 'desc', qs);
    expect(html).toMatch(/<th[^>]+class="sort-th"/);
    expect(html).toMatch(/aria-sort="none"/);
    expect(html).toContain('>Title<');
    expect(html).toContain('href="/app/pipeline/bids?sort=title&dir=asc"');
  });

  it('emits aria-sort="ascending" + up arrow when sorted ASC', () => {
    const qs = new URLSearchParams('sort=title&dir=asc');
    const html = sortTh('title', 'Title', 'title', 'asc', qs);
    expect(html).toContain('aria-sort="ascending"');
    expect(html).toContain('↑');
  });

  it('emits aria-sort="descending" + down arrow when sorted DESC', () => {
    const qs = new URLSearchParams('sort=title&dir=desc');
    const html = sortTh('title', 'Title', 'title', 'desc', qs);
    expect(html).toContain('aria-sort="descending"');
    expect(html).toContain('↓');
  });

  it('honors the base URL prefix (e.g. /app/team)', () => {
    const qs = new URLSearchParams('sort=name&dir=asc');
    const html = sortTh('name', 'Person', 'name', 'asc', qs, [], 'left', '/app/team');
    expect(html).toContain('href="/app/team?');
  });

  it('adds sort-th-right class for right-aligned columns', () => {
    const qs = new URLSearchParams('');
    const html = sortTh('total', 'Total', 'created', 'desc', qs, [], 'right');
    expect(html).toContain('sort-th-right');
  });
});

describe('list helpers — searchForm', () => {
  it('renders a search input with the current q value', () => {
    const qs = new URLSearchParams('q=tower');
    const html = searchForm(qs, '/app/bids');
    expect(html).toContain('name="q"');
    expect(html).toContain('value="tower"');
    expect(html).toContain('action="/app/bids"');
  });

  it('preserves status, sort, dir as hidden inputs', () => {
    const qs = new URLSearchParams('q=foo&status=draft&sort=title&dir=asc');
    const html = searchForm(qs, '/app/bids');
    expect(html).toContain('<input type="hidden" name="status" value="draft" />');
    expect(html).toContain('<input type="hidden" name="sort" value="title" />');
    expect(html).toContain('<input type="hidden" name="dir" value="asc" />');
  });

  it('renders a Clear button only when q is present', () => {
    const withQ = searchForm(new URLSearchParams('q=x'), '/app/bids');
    expect(withQ).toContain('>Clear<');
    const withoutQ = searchForm(new URLSearchParams(''), '/app/bids');
    expect(withoutQ).not.toContain('>Clear<');
  });

  it('escapes quotes and angle brackets in the search value to prevent HTML injection', () => {
    const qs = new URLSearchParams('q="<script>');
    const html = searchForm(qs, '/app/bids');
    expect(html).not.toContain('<script>');
    expect(html).toContain('&quot;');
    expect(html).toContain('&lt;script&gt;');
  });
});

describe('list helpers — buildHref', () => {
  it('updates a single param and preserves the rest', () => {
    const qs = new URLSearchParams('q=tower&status=draft&sort=title&dir=asc');
    const href = buildHref('/app/bids', qs, { status: 'sent' });
    expect(href).toContain('q=tower');
    expect(href).toContain('status=sent');
    expect(href).toContain('sort=title');
    expect(href).toContain('dir=asc');
  });

  it('removes a param when given an empty string or null', () => {
    const qs = new URLSearchParams('q=tower&status=draft');
    expect(buildHref('/app/bids', qs, { q: '' })).not.toContain('q=');
    expect(buildHref('/app/bids', qs, { status: null })).not.toContain('status=');
  });

  it('returns just the base when all params are removed', () => {
    const qs = new URLSearchParams('q=tower&status=draft');
    const href = buildHref('/app/bids', qs, { q: '', status: '' });
    expect(href).toBe('/app/bids');
  });
});

describe('list helpers — readListParams (one-stop)', () => {
  it('returns q (sanitized), sort, dir, and qs together', () => {
    const qs = new URLSearchParams('q=100%25&sort=title&dir=asc');
    const r = readListParams(qs, ['title', 'created'] as const, ['created', 'desc']);
    expect(r.q).toBe('100\\%');
    expect(r.sort).toBe('title');
    expect(r.dir).toBe('asc');
    expect(r.qs).toBe(qs);
  });

  it('falls back to defaults when params are missing or invalid', () => {
    const qs = new URLSearchParams('q=hello');
    const r = readListParams(qs, ['title', 'created'] as const, ['created', 'desc']);
    expect(r.sort).toBe('created');
    expect(r.dir).toBe('desc');
    expect(r.q).toBe('hello');
  });
});
