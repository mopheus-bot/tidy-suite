/**
 * Dashboard v2 — process flows row (DASHBOARD-V2.md §PR 3).
 *
 * The "Playbook" — a vertical stack of workflow stages with ↓
 * arrows between them. Each stage is a card with evenly-spaced
 * horizontal steps. The whole playbook is PERSISTENT (always
 * visible) — it's the "where am I in the Tidy journey" map, not
 * a one-time onboarding checklist.
 *
 * 4 stages in v1 (revised after user feedback on 2026-08-11):
 *   1. Set up your workspace — prereqs for the bid calculator
 *      (price profile, building, customer)
 *   2. Build your bid — open the calculator
 *   3. Send the bid — tier-aware: "Print + sign" on Free,
 *      "Send via TidySuite" on Pro+
 *   4. Track & close — pipeline views, mark won/lost
 *
 * The stepper inside each stage uses flex layout: each step
 * gets flex: 1 (equal width), arrows are flex: 0 0 24px (fixed).
 * Result: steps are evenly distributed across the card's width
 * regardless of step count, with arrows sitting between them.
 *
 * Tier-aware step rendering: same pattern as the existing
 * onboarding checklist in `app.ts:485-501`. The "Send" stage's
 * step label changes based on the org's tier.
 */

import type { Tier } from './auth-middleware';

// ---------------------------------------------------------------------------
// Step + Stage types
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
   *  same stage renders different step copy on Free vs Pro+. */
  steps: (tier: Tier) => FlowStep[];
  /** Where the primary CTA links to (the first step's href by
   *  default). */
  ctaHref: string;
};

// ---------------------------------------------------------------------------
// The 4 stages (v2 catalog — revised 2026-08-11)
// ---------------------------------------------------------------------------

/** Stage 1: Set up your workspace. The prerequisites for the bid
 *  calculator. These are the data the calculator needs to do its
 *  work (price per sqft, building geometry, customer contact). */
const flowSetup: ProcessFlow = {
  id: 'setup',
  title: 'Set up your workspace',
  subhead: '3 prereqs · before you can build a bid',
  steps: () => [
    { label: 'Add a price profile', href: '/app/profiles/new',  help: 'Templates for the type of work' },
    { label: 'Add a building',        href: '/app/buildings/new', help: 'Address + sqft + rooms' },
    { label: 'Add a customer',        href: '/app/customers/new', help: 'Name + email + phone' },
  ],
  ctaHref: '/app/profiles/new',
};

/** Stage 2: Build your bid. The main action — open the
 *  calculator. The calculator pulls from the 3 prereqs you set
 *  up in Stage 1. */
const flowBuild: ProcessFlow = {
  id: 'build',
  title: 'Build your bid',
  subhead: '1 step · the workloading math',
  steps: () => [
    { label: 'Open the bid calculator', href: '/app/bids/new', help: 'Workloading math' },
  ],
  ctaHref: '/app/bids/new',
};

/** Stage 3: Send the bid. Tier-aware — Free is print+sign on
 *  paper (no share link), Pro+ is the TidySuite-tracked send with
 *  view notifications. */
const flowSend: ProcessFlow = {
  id: 'send',
  title: 'Send the bid',
  subhead: '1 step · close the loop',
  steps: (tier) => tier === 'free'
    ? [
        { label: 'Print + sign on paper', href: '/app/bids', help: 'Free tier — no share link' },
      ]
    : [
        { label: 'Send via TidySuite', href: '/app/bids', help: 'Customer gets a tracked link' },
      ],
  ctaHref: '/app/bids',
};

/** Stage 4: Track & close. The follow-through — watch the
 *  pipeline for views, mark the bid as won or lost. */
const flowTrack: ProcessFlow = {
  id: 'track',
  title: 'Track & close',
  subhead: '2 steps · see views, mark outcomes',
  steps: () => [
    { label: 'Watch the pipeline',  href: '/app/pipeline', help: 'See who opened your bid' },
    { label: 'Mark as won or lost',  href: '/app/bids',    help: 'Close the loop' },
  ],
  ctaHref: '/app/pipeline',
};

export const PROCESS_FLOWS: ReadonlyArray<ProcessFlow> = [
  flowSetup,
  flowBuild,
  flowSend,
  flowTrack,
];

// ---------------------------------------------------------------------------
// Renderer
// ---------------------------------------------------------------------------

function stepHtml(step: FlowStep, index: number, total: number): string {
  const isLast = index === total - 1;
  return `<li class="dash-flow-step${isLast ? ' dash-flow-step-last' : ''}">
    <a class="dash-flow-step-link" href="${escapeAttr(step.href)}">
      <div class="dash-flow-num">${index + 1}</div>
      <div class="dash-flow-body">
        <div class="dash-flow-label">${escape(step.label)}</div>
        ${step.help ? `<div class="dash-flow-help">${escape(step.help)}</div>` : ''}
      </div>
    </a>
  </li>`;
}

function stageCardHtml(flow: ProcessFlow, tier: Tier, isLast: boolean): string {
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
      <a class="dash-btn dash-flow-cta" href="${escapeAttr(flow.ctaHref)}">${escape(firstStepLabel(flow, tier))} →</a>
    </div>
  </div>${isLast ? '' : '<div class="dash-flow-divider" aria-hidden="true">↓</div>'}`;
}

/** The CTA label is the first step's label so the CTA reads
 *  naturally: "Add a price profile →", "Open the bid calculator →",
 *  "Print + sign on paper →", "Watch the pipeline →". */
function firstStepLabel(flow: ProcessFlow, tier: Tier): string {
  return flow.steps(tier)[0]?.label ?? 'Start';
}

/** Render the full playbook. All 4 stages render, in order,
 *  separated by ↓ dividers. The render is the same for every
 *  org — no visibility predicates, no "you've completed this"
 *  collapsing (that's a future polish item). */
export function renderProcessFlows(
  tier: Tier,
  flows: ReadonlyArray<ProcessFlow> = PROCESS_FLOWS,
): string {
  if (flows.length === 0) return '';
  const items = flows.map((f, i) => stageCardHtml(f, tier, i === flows.length - 1)).join('');
  return `<section class="dash-flow-grid" aria-label="Tidy playbook">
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
