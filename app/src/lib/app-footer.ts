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

/** Render the footer as a row of ROUNDED PILL BUTTONS, centered,
 *  with gap between them, in muted grey text on cream. The buttons
 *  use the global `.btn` class so they pick up the same pill /
 *  glassy / slight-extrusion / glow system as every other button
 *  in the app (per DESIGN.md §5.1b — the .btn class is the
 *  "headline system"). A scoped override in CSS drops the text
 *  to grey (instead of cream) and the padding to a tighter rhythm
 *  so the row reads as a footer, not a CTA bar.
 *
 *  The pipe separators are gone — the gap on the flex container
 *  is the visual rhythm. The aria-label is unchanged ("Quick
 *  navigation") so screen readers still announce the nav landmark.
 *
 *  Returns '' when the caller passes an empty list (defensive —
 *  the shell should never pass an empty list). */
export function renderAppFooter(links: ReadonlyArray<FooterLink> = APP_FOOTER_LINKS): string {
  if (links.length === 0) return '';
  const items = links.map((l) =>
    `<a class="btn app-footer-link" href="${escape(l.href)}">${escape(l.label)}</a>`
  ).join('');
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
  margin-top: 56px;
  padding: 20px 0 8px;
  border-top: 1px solid rgba(36, 21, 56, 0.10);
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: center;
  gap: 10px 12px;
  font-size: 13px;
}
/* The footer button reuses the global .btn class (the pill /
 * glassy / slight-extrusion / glow system), then overrides the
 * text color to our brand grey (var(--text-muted) = #5E5469 — the
 * desaturated purple-grey used for muted text across the app,
 * from .dash-flow-subhead / .card-sub / etc). The !important is
 * a defensive override of the .btn default color: var(--paper)
 * (cream) on the dark-tinted cream-section auto-flip bg would
 * otherwise win, leaving the text invisible. We also kill the
 * dark text-shadow that the cream-section .btn rule adds so the
 * grey text reads cleanly. */
.app-footer-link {
  color: var(--text-muted) !important;
  text-shadow: none !important;
  font-weight: 500;
  font-size: 12px;
  padding: 6px 14px;
  letter-spacing: 0.01em;
}
.app-footer-link:hover {
  color: var(--ink) !important;
}
.app-footer-link:focus-visible {
  outline: 2px solid var(--primary);
  outline-offset: 2px;
}
@media (max-width: 600px) {
  .app-footer {
    gap: 8px 10px;
  }
  .app-footer-link {
    font-size: 13px;
    padding: 7px 12px;
  }
}
`;
}
