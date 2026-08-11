/**
 * Dashboard v2 — feature cards row (DASHBOARD-V2.md §PR 3).
 *
 * 2-up grid of cards, one per major feature. Each card is:
 *   - Title (Fraunces serif)
 *   - Sub-stat (paper-2 small text, optional — v1 ships without them,
 *     sub-stats come from the count queries already in the page handler)
 *   - Primary CTA ("Add New" or "Open" depending on whether the
 *     feature has a single add-form)
 *   - Secondary CTA ("See All" — the list view)
 *
 * The 11 cards cover every page in /app/* that has a real list-and-
 * create flow. Cards that don't have a single add form (Pipeline,
 * Lost, Timesheet) use "Open →" / "View →" instead of "Add New".
 *
 * The card shape itself is shared (`featureCard` helper). The
 * ordering is "what the operator needs today" — most-used first
 * (Customers, Bids), specialized last (Timesheet, Lost).
 */

// ---------------------------------------------------------------------------
// Card shape
// ---------------------------------------------------------------------------

export type FeatureCardCta = {
  /** Primary button label. */
  primaryLabel: string;
  /** Where the primary button goes. */
  primaryHref: string;
  /** Secondary button label. */
  secondaryLabel: string;
  /** Where the secondary button goes. */
  secondaryHref: string;
};

export type FeatureCard = {
  /** Stable id for tests + analytics. */
  id: string;
  /** Card title in the serif. */
  title: string;
  /** Optional small-print sub-stat (e.g. "47 active"). Empty string to hide. */
  subStat: string;
  /** The 2 buttons. */
  cta: FeatureCardCta;
};

function featureCardHtml(card: FeatureCard): string {
  return `<div class="dash-feat-card" data-feature-id="${card.id}">
    <div class="dash-feat-head">
      <h3 class="dash-feat-title">${escape(card.title)}</h3>
      ${card.subStat ? `<div class="dash-feat-sub">${escape(card.subStat)}</div>` : ''}
    </div>
    <div class="dash-feat-actions">
      <a class="dash-btn dash-feat-btn dash-feat-btn-primary" href="${escapeAttr(card.cta.primaryHref)}">${escape(card.cta.primaryLabel)}</a>
      <a class="dash-btn dash-feat-btn dash-feat-btn-secondary" href="${escapeAttr(card.cta.secondaryHref)}">${escape(card.cta.secondaryLabel)} →</a>
    </div>
  </div>`;
}

// ---------------------------------------------------------------------------
// The 11 cards (v1 catalog)
// ---------------------------------------------------------------------------

/** The 11 v1 cards in display order. v2 (drag-and-drop) can re-order
 *  these but the v1 default is fixed. */
export const FEATURE_CARDS: ReadonlyArray<FeatureCard> = [
  {
    id: 'customers',
    title: 'Customers',
    subStat: '',
    cta: { primaryLabel: '+ Add New', primaryHref: '/app/customers/new', secondaryLabel: 'See All', secondaryHref: '/app/customers' },
  },
  {
    id: 'buildings',
    title: 'Buildings',
    subStat: '',
    cta: { primaryLabel: '+ Add New', primaryHref: '/app/buildings/new', secondaryLabel: 'See All', secondaryHref: '/app/buildings' },
  },
  {
    id: 'profiles',
    title: 'Price Profiles',
    subStat: '',
    cta: { primaryLabel: '+ Add New', primaryHref: '/app/profiles/new', secondaryLabel: 'See All', secondaryHref: '/app/profiles' },
  },
  {
    id: 'prospects',
    title: 'Prospects',
    subStat: '',
    cta: { primaryLabel: '+ Add New', primaryHref: '/app/prospects/new', secondaryLabel: 'See All', secondaryHref: '/app/prospects' },
  },
  {
    id: 'bids',
    title: 'Bids',
    subStat: '',
    cta: { primaryLabel: '+ Add New', primaryHref: '/app/bids/new', secondaryLabel: 'See All', secondaryHref: '/app/bids' },
  },
  {
    id: 'invoices',
    title: 'Invoices',
    subStat: '',
    cta: { primaryLabel: '+ Add New', primaryHref: '/app/invoices', secondaryLabel: 'See All', secondaryHref: '/app/invoices' },
  },
  {
    id: 'schedule',
    title: 'Schedule',
    subStat: '',
    cta: { primaryLabel: '+ Schedule', primaryHref: '/app/schedule/new', secondaryLabel: 'See All', secondaryHref: '/app/schedule' },
  },
  {
    id: 'timesheet',
    title: 'Timesheet',
    subStat: '',
    // No "add" — the page IS the clock-in surface. Primary CTA
    // opens the page; "See all" also opens the page (the page
    // has its own timesheet history once M3 ships).
    cta: { primaryLabel: 'Clock in', primaryHref: '/app/crew', secondaryLabel: 'Open', secondaryHref: '/app/crew' },
  },
  {
    id: 'team',
    title: 'Team',
    subStat: '',
    cta: { primaryLabel: '+ Invite', primaryHref: '/app/team', secondaryLabel: 'See All', secondaryHref: '/app/team' },
  },
  {
    id: 'pipeline',
    title: 'Pipeline',
    subStat: '',
    // Pipeline IS the kanban view of bids. No add — you create a
    // bid and it shows up here. CTA is just "Open".
    cta: { primaryLabel: 'Open', primaryHref: '/app/pipeline', secondaryLabel: 'See All', secondaryHref: '/app/pipeline' },
  },
  {
    id: 'lost',
    title: 'Lost Bids',
    subStat: '',
    // Lost is a derived view of bids in status='lost'. No add —
    // you reopen a lost bid from the bid detail page.
    cta: { primaryLabel: 'Open', primaryHref: '/app/lost-bids', secondaryLabel: 'See All', secondaryHref: '/app/lost-bids' },
  },
];

// ---------------------------------------------------------------------------
// Renderer
// ---------------------------------------------------------------------------

/** Render the full row of 11 feature cards as a 2-up grid. The
 *  2-up grid handles 5 full rows of 2 + 1 single card on the
 *  6th row. CSS makes the single card take 1 column (it's
 *  half-width, the page just doesn't fill the 6th row). */
export function renderFeatureCards(
  cards: ReadonlyArray<FeatureCard> = FEATURE_CARDS,
): string {
  const items = cards.map(featureCardHtml).join('');
  return `<section class="dash-feat-grid" aria-label="Feature navigation">
    ${items}
  </section>`;
}

// ---------------------------------------------------------------------------
// escape (small, local — keeps the file self-contained)
// ---------------------------------------------------------------------------

function escape(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string);
}

function escapeAttr(s: string): string {
  return s.replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
