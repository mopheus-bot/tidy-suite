/**
 * Dashboard v2 — process flows row (DASHBOARD-V2.md §PR 3).
 *
 * 3 flow cards, one per workflow:
 *   1. Create your next bid (4 steps)
 *   2. Send your first bid (3 steps, tier-aware step 2)
 *   3. Add your team (2 steps)
 *
 * Each card is a horizontal stepper with numbered nodes and arrows
 * between. The card has a primary CTA at the end (the first step's
 * link) and a "Dismiss" affordance. The card collapses to a small
 * "Done" pill when the operator marks the flow complete (or when
 * the visibility predicate says it's no longer relevant).
 *
 * Visibility rules (DASHBOARD-V2.md §"Process flow catalog v1"):
 *   - "Create your next bid" — visible when org has <10 bids OR last
 *     bid was >7 days ago. Collapsed when the operator dismisses.
 *   - "Send your first bid" — visible when any draft bid exists.
 *     Collapsed after first sent.
 *   - "Add your team" — visible when count(members) == 1. Collapsed
 *     after 2nd member added.
 *
 * Tier-aware step rendering: a Flow's `steps` is a function of
 * `tier` so the same flow can render different step copy (e.g.
 * "Mark as sent" on Pro+ vs "I printed and signed" on Free). The
 * pattern is reused from the existing onboarding checklist in
 * `app.ts:485-501`.
 */

import type { Tier } from './auth-middleware';

// ---------------------------------------------------------------------------
// Step + Flow types
// ---------------------------------------------------------------------------

export type FlowStep = {
  label: string;
  /** Where the step links to. */
  href: string;
  /** Optional small-print helper text shown under the label. */
  help?: string;
};

export type ProcessFlow = {
  id: string;
  /** Card title. */
  title: string;
  /** One-line card subhead. */
  subhead: string;
  /** Tier-aware step list. Called with the org's tier so the
   *  same flow renders different step copy on Free vs Pro+. */
  steps: (tier: Tier) => FlowStep[];
  /** Should this flow show for this org? Pure predicate on the
   *  org's state — visibility logic lives here, not in the
   *  caller. */
  visible: (org: {
    bidCount: number;
    draftBidCount: number;
    sentBidCount: number;
    lastBidDaysAgo: number;
    memberCount: number;
  }) => boolean;
  /** Where the primary CTA links to (the first step's href by
   *  default). */
  ctaHref: string;
};

// ---------------------------------------------------------------------------
// The 3 flows (v1 catalog)
// ---------------------------------------------------------------------------

/** Flow 1: "Create your next bid" — 4 steps. Always available
 *  until the org has ≥10 bids AND last bid was <7 days ago. */
const flowCreateBid: ProcessFlow = {
  id: 'create-bid',
  title: 'Create your next bid',
  subhead: '4 steps · 5 minutes',
  steps: () => [
    { label: 'Pick a price profile', href: '/app/profiles',      help: 'Open /app/profiles' },
    { label: 'Add a building',       href: '/app/buildings/new', help: 'Address + sqft' },
    { label: 'Add a customer',       href: '/app/customers/new', help: 'Name + email' },
    { label: 'Open the calculator',  href: '/app/bids/new',     help: 'Workloading math' },
  ],
  visible: (org) => org.bidCount < 10 || org.lastBidDaysAgo > 7,
  ctaHref: '/app/bids/new',
};

/** Flow 2: "Send your first bid" — 3 steps, tier-aware step 2. */
const flowSendBid: ProcessFlow = {
  id: 'send-bid',
  title: 'Send your first bid',
  subhead: '3 steps · 2 minutes',
  steps: (tier) => {
    // Step 2 changes based on tier. The "mark sent" action on
    // Free is "I printed and signed" (no share link, no view
    // tracking). On Pro+ it's the TidySuite-tracked send.
    const step2: FlowStep = tier === 'free'
      ? { label: 'Print and sign on paper', href: '/app/bids', help: 'Free tier — no share link' }
      : { label: 'Send via TidySuite',         href: '/app/bids', help: 'Customer gets a tracked link' };
    return [
      { label: 'Review the PDF',   href: '/app/bids',  help: 'Open the draft bid' },
      step2,
      { label: 'Track the open',   href: '/app/pipeline', help: tier === 'free' ? 'Manual follow-up' : 'Tidy logs the view' },
    ];
  },
  visible: (org) => org.draftBidCount > 0,
  ctaHref: '/app/bids',
};

/** Flow 3: "Add your team" — 2 steps. Only when the org is solo. */
const flowAddTeam: ProcessFlow = {
  id: 'add-team',
  title: 'Add your team',
  subhead: '2 steps · 30 seconds',
  steps: () => [
    { label: 'Invite your first teammate', href: '/app/team', help: 'Email + role' },
    { label: 'Pick their role',            href: '/app/team', help: 'Member or admin' },
  ],
  visible: (org) => org.memberCount === 1,
  ctaHref: '/app/team',
};

export const PROCESS_FLOWS: ReadonlyArray<ProcessFlow> = [
  flowCreateBid,
  flowSendBid,
  flowAddTeam,
];

// ---------------------------------------------------------------------------
// Renderer
// ---------------------------------------------------------------------------

function stepHtml(step: FlowStep, index: number, total: number): string {
  const isLast = index === total - 1;
  return `<li class="dash-flow-step">
    <div class="dash-flow-num">${index + 1}</div>
    <div class="dash-flow-body">
      <div class="dash-flow-label">${escape(step.label)}</div>
      ${step.help ? `<div class="dash-flow-help">${escape(step.help)}</div>` : ''}
    </div>
    ${!isLast ? '<div class="dash-flow-arrow" aria-hidden="true">→</div>' : ''}
  </li>`;
}

function flowCardHtml(flow: ProcessFlow, tier: Tier): string {
  const steps = flow.steps(tier);
  return `<div class="dash-flow-card" data-flow-id="${flow.id}">
    <div class="dash-flow-head">
      <h3 class="dash-flow-title">${escape(flow.title)}</h3>
      <div class="dash-flow-subhead">${escape(flow.subhead)}</div>
    </div>
    <ol class="dash-flow-steps" role="list">
      ${steps.map((s, i) => stepHtml(s, i, steps.length)).join('')}
    </ol>
    <div class="dash-flow-actions">
      <a class="dash-flow-cta" href="${escapeAttr(flow.ctaHref)}">Start →</a>
      <button type="button" class="dash-flow-dismiss" data-flow-dismiss="${flow.id}" aria-label="Dismiss ${escape(flow.title)}">Dismiss</button>
    </div>
  </div>`;
}

/** Render the row of process flows that are visible for the given
 *  org + tier. Hidden flows are filtered out (their visibility()
 *  returns false). Flows that have been dismissed by the operator
 *  are filtered by the client-side JS that owns the dismissal
 *  cookie; v1 doesn't persist dismissal yet. */
export function renderProcessFlows(
  tier: Tier,
  org: {
    bidCount: number;
    draftBidCount: number;
    sentBidCount: number;
    lastBidDaysAgo: number;
    memberCount: number;
  },
  flows: ReadonlyArray<ProcessFlow> = PROCESS_FLOWS,
): string {
  const visible = flows.filter((f) => f.visible(org));
  if (visible.length === 0) return '';
  const items = visible.map((f) => flowCardHtml(f, tier)).join('');
  return `<section class="dash-flow-grid" aria-label="Process flows">
    ${items}
  </section>`;
}

// ---------------------------------------------------------------------------
// escape
// ---------------------------------------------------------------------------

function escape(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string);
}

function escapeAttr(s: string): string {
  return s.replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
