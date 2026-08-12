/**
 * App footer — the horizontal text-link row that lives on every
 * /app/* page (per the dashboard refresh scope, 2026-08-12).
 *
 * The footer is the operator's "quick snap to a list view" surface.
 * It replaces the 11 feature cards on the dashboard (those are
 * dead code now — see app.ts removing the renderFeatureCards call)
 * with a single, fast-scannable row of plain text links separated
 * by `|`. No buttons, no chrome, no card frames.
 *
 * Order matches the dead FEATURE_CARDS catalog
 * (lib/dashboard-feature-cards.ts) so the operator's mental model
 * stays consistent. The 11 links:
 *
 *   Customers · Buildings · Profiles · Prospects · Bids · Invoices
 *   · Schedule · Timesheet · Team · Pipeline · Lost
 *
 * Per NAV-RESTRUCTURE.md §2 (2026-08-11), the canonical URLs are
 * /app/pipeline/* for the workflow items, /app/team/* for the
 * people items, /app/outbound/* for invoicing. Schedule moved to
 * /app/team/schedule (PR 4). Timesheet stays at /app/crew for the
 * field-worker surface (the office-side timesheet at
 * /app/team/timesheet is the secondary target).
 *
 * Visual rules:
 *   - Pipe-separated text links
 *   - Single row on desktop, wraps to multiple rows on mobile
 *   - Sits below the page content, above </main>
 *   - No card chrome — just ink-colored text on cream
 *   - Hover: purple underline
 */
export type FooterLink = {
  label: string;
  href: string;
};

/** The single source of truth for the app footer's link list. The
 *  order is locked to match the legacy FEATURE_CARDS order minus
 *  the buttons; the labels are short, the URLs are the canonical
 *  per-NAV-RESTRUCTURE addresses. */
export const APP_FOOTER_LINKS: ReadonlyArray<FooterLink> = [
  { label: 'Customers',  href: '/app/pipeline/customers' },
  { label: 'Buildings',  href: '/app/pipeline/customers' },
  { label: 'Profiles',   href: '/app/pipeline/profiles' },
  { label: 'Prospects',  href: '/app/pipeline/prospects' },
  { label: 'Bids',       href: '/app/pipeline/bids' },
  { label: 'Invoices',   href: '/app/outbound/invoices' },
  { label: 'Schedule',   href: '/app/team/schedule' },
  { label: 'Timesheet',  href: '/app/crew' },
  { label: 'Team',       href: '/app/team' },
  { label: 'Pipeline',   href: '/app/pipeline' },
  { label: 'Lost',       href: '/app/pipeline/lost' },
];

/** Render the footer as a flat list of pipe-separated text links.
 *  Returns '' when the caller passes an empty list (defensive — the
 *  shell should never pass an empty list). */
export function renderAppFooter(links: ReadonlyArray<FooterLink> = APP_FOOTER_LINKS): string {
  if (links.length === 0) return '';
  const items = links.map((l, i) => {
    // The separator is rendered as its own <span> so screen readers
    // can hide it (aria-hidden) while the visual pipe stays.
    const sep = i > 0 ? `<span class="app-footer-sep" aria-hidden="true">|</span>` : '';
    return `${sep}<a class="app-footer-link" href="${escape(l.href)}">${escape(l.label)}</a>`;
  }).join('');
  return `<nav class="app-footer" aria-label="Quick navigation">
    ${items}
  </nav>`;
}

/** Local escape. Same pattern as the other lib files (avoid the
 *  page.ts circular import). */
function escape(s: string): string {
  return String(s).replace(/[&<>"']/g, (c) => {
    const m: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
    return m[c] || c;
  });
}

/** Returns the CSS for the footer. NOT wrapped in <style>; the
 *  caller embeds it in PAGE_CSS so every /app/* page gets the
 *  styles for free. */
export function appFooterCss(): string {
  return `
.app-footer {
  margin-top: 48px;
  padding: 18px 0 8px;
  border-top: 1px solid rgba(36, 21, 56, 0.10);
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px 8px;
  font-size: 13px;
}
.app-footer-link {
  color: var(--ink);
  text-decoration: none;
  font-weight: 500;
  padding: 2px 4px;
  border-radius: 4px;
  transition: color 120ms ease, background 120ms ease;
}
.app-footer-link:hover {
  color: var(--primary-deep);
  background: color-mix(in srgb, var(--primary) 8%, transparent);
  text-decoration: underline;
  text-underline-offset: 3px;
  text-decoration-color: color-mix(in srgb, var(--primary) 40%, transparent);
}
.app-footer-link:focus-visible {
  outline: 2px solid var(--primary);
  outline-offset: 2px;
}
.app-footer-sep {
  color: rgba(36, 21, 56, 0.30);
  user-select: none;
  font-weight: 400;
}
@media (max-width: 600px) {
  .app-footer {
    font-size: 14px;
    line-height: 1.8;
  }
}
`;
}
