/**
 * Dashboard v2 — widget renderers (DASHBOARD-V2.md §PR 2).
 *
 * Server-rendered HTML for each of the 6 widgets. The page render in
 * `src/routes/app.ts` calls the data layer (`src/lib/dashboard-widgets.ts`),
 * passes the typed payloads here, and gets back HTML strings to slot
 * into the page. The same shape is also used by the per-widget refresh
 * endpoint so the client can replace a single widget's inner HTML
 * without re-rendering the whole page.
 *
 * Visual language (DASHBOARD-V2.md §"Data widget row"):
 *   - 12-col grid, 28px gap.
 *   - Each widget: 14-16px padding, 12-14px border-radius, paper bg,
 *     soft 36px purple-shine shadow.
 *   - Header: eyebrow (JetBrains Mono 10px, uppercase, amber) + title
 *     (Fraunces 18px serif, weight 500).
 *   - Body: tabular numerics for KPIs (JetBrains Mono 13px weight 600).
 *   - Data viz: 4-color brand palette (purple primary, amber secondary,
 *     success green, danger red).
 *   - Hover: 1px translateY lift, shadow softens.
 *   - Per-widget refresh: small "Updated Xm ago · Refresh" affordance
 *     in bottom-right. Client-side JS hooks the click and fetches
 *     /app/api/dashboard/widgets/:id, then swaps the widget's content.
 */
import { escape } from './page';
import type { Tier } from './auth-middleware';
import {
  isAiDraftingAvailableForTier,
} from './usage-events';
import type {
  NumbersWidget,
  BidsByStatusWidget,
  TodayScheduleWidget,
  RecentActivityWidget,
  ProspectsByStageWidget,
  AiDraftsWidget,
  InvoicesAgingWidget,
  WidgetPayload,
  WidgetId,
} from './dashboard-widgets';

// ---------------------------------------------------------------------------
// Widget card shell — wraps every widget in the 12-col + hover pattern.
// Exported so the per-widget refresh endpoint can wrap a body the
// same way the page render does, and so tests can verify shell +
// body separately.
// ---------------------------------------------------------------------------

export type WidgetSize = 3 | 6 | 12;

export type WidgetShellOpts = {
  id: string;
  size: WidgetSize;
  eyebrow: string;
  title: string;
  body: string;
  /** Empty-state flag — used by the per-widget refresh JS to skip the
   *  "Updated Xm ago" timestamp when there's nothing to refresh. */
  isEmpty?: boolean;
  /** PR 4b — when true, render a remove button (×) in the widget
   *  header. The button is hidden by default (CSS), shown only
   *  in edit mode. Clicking it toggles the widget's hidden state
   *  in the local edit-mode DOM; the save button commits. */
  isEditMode?: boolean;
};

/** Per-widget shell metadata. The renderXxxWidget functions return
 *  the body only; `renderDashboardWidgets` uses this table to wrap
 *  each body in the shell. PR 4 split this so the per-widget
 *  refresh endpoint can return just the body (no shell) and the
 *  client does an innerHTML replace. */
export const WIDGET_META: Record<string, { size: WidgetSize; eyebrow: string; title: string }> = {
  numbers:         { size: 12, eyebrow: 'Snapshot',   title: 'Where you are right now' },
  bidsByStatus:    { size: 6,  eyebrow: 'Bids',       title: 'Bids by status' },
  todaySchedule:   { size: 6,  eyebrow: 'Today',      title: 'Today’s schedule' },
  recentActivity:  { size: 6,  eyebrow: 'Activity',   title: 'Recent activity' },
  prospectsByStage: { size: 3, eyebrow: 'Prospects',  title: 'Prospects by stage' },
  aiDrafts:        { size: 3,  eyebrow: 'AI',         title: 'AI drafts this month' },
  invoicesAging:   { size: 6,  eyebrow: 'Invoices',   title: 'Invoices aging' },
};

export function widgetShell(opts: WidgetShellOpts): string {
  // PR 4b — the remove button only renders in edit mode. When
  // present, the section carries `data-edit-mode="1"` so the
  // CSS can show the button (otherwise it's `display: none`).
  const editAttrs = opts.isEditMode ? ' data-edit-mode="1"' : '';
  const removeBtn = opts.isEditMode
    ? `<button type="button" class="dash-widget-remove" data-widget-remove="${escape(opts.id)}" aria-label="Remove ${escape(opts.title)} widget">×</button>`
    : '';
  return `<section class="dash-widget" data-widget-id="${escape(opts.id)}" data-widget-size="${opts.size}"${editAttrs}>
    <header class="dash-widget-head">
      <div class="dash-widget-eyebrow">${escape(opts.eyebrow)}</div>
      <h3 class="dash-widget-title">${escape(opts.title)}</h3>
      ${removeBtn}
    </header>
    <div class="dash-widget-body" data-widget-body>
      ${opts.body}
    </div>
    <footer class="dash-widget-foot">
      <span class="dash-widget-ts" data-widget-ts>just now</span>
      <button type="button" class="dash-btn dash-btn-sm dash-widget-refresh" data-widget-refresh="${escape(opts.id)}" aria-label="Refresh ${escape(opts.title)} widget">
        <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M14 8a6 6 0 1 1-1.76-4.24"/><polyline points="14 2 14 5 11 5"/>
        </svg>
        <span>Refresh</span>
      </button>
    </footer>
  </section>`;
}

// ---------------------------------------------------------------------------
// Formatting helpers
// ---------------------------------------------------------------------------

function formatCentsServer(cents: number): string {
  const sign = cents < 0 ? '-' : '';
  const abs = Math.abs(cents);
  const d = Math.floor(abs / 100);
  const c = abs - d * 100;
  return `${sign}$${d.toLocaleString('en-US')}.${(c < 10 ? '0' : '') + c}`;
}

function formatTimeOfDay(epochMs: number): string {
  const d = new Date(epochMs);
  return d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', timeZone: 'America/New_York' });
}

function relativeTime(epochMs: number, now: number = Date.now()): string {
  const diff = now - epochMs;
  const sec = Math.floor(diff / 1000);
  if (sec < 60) return 'just now';
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}m ago`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr}h ago`;
  const day = Math.floor(hr / 24);
  if (day < 7) return `${day}d ago`;
  return new Date(epochMs).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

function statusLabel(s: string): string {
  return s.replace(/_/g, ' ');
}

// ---------------------------------------------------------------------------
// Widget 1: numbers strip (3 KPIs in a row, spans 12 cols)
// ---------------------------------------------------------------------------

export function renderNumbersWidget(data: NumbersWidget): string {
  const isEmpty = data.openBids === 0 && data.mtdRevenueCents === 0 && data.wonThisMonth === 0;
  return isEmpty
    ? `<div class="dash-empty">
        <p>No active work yet.</p>
        <a class="dash-btn dash-empty-cta" href="/app/bids/new">Build your first bid →</a>
      </div>`
    : `<div class="dash-numbers">
        <div class="dash-num">
          <div class="dash-num-eyebrow">Open bids</div>
          <div class="dash-num-value">${data.openBids.toLocaleString('en-US')}</div>
          <div class="dash-num-sub">drafts + sent + viewed</div>
        </div>
        <div class="dash-num">
          <div class="dash-num-eyebrow">Revenue this month</div>
          <div class="dash-num-value">${escape(formatCentsServer(data.mtdRevenueCents))}</div>
          <div class="dash-num-sub">paid invoices in ${new Date().toLocaleDateString('en-US', { month: 'long' })}</div>
        </div>
        <div class="dash-num">
          <div class="dash-num-eyebrow">Won this month</div>
          <div class="dash-num-value">${data.wonThisMonth.toLocaleString('en-US')}</div>
          <div class="dash-num-sub">bids closed in ${new Date().toLocaleDateString('en-US', { month: 'long' })}</div>
        </div>
      </div>`;
}

// ---------------------------------------------------------------------------
// Widget 2: bids by status (hand-rolled SVG bar chart)
// ---------------------------------------------------------------------------

export function renderBidsByStatusWidget(data: BidsByStatusWidget): string {
  const isEmpty = data.total === 0;
  if (isEmpty) {
    return `<div class="dash-empty">
        <p>No bids yet.</p>
        <a class="dash-btn dash-empty-cta" href="/app/bids/new">Create a bid →</a>
      </div>`;
  }
  const buckets: Array<{ key: keyof Omit<BidsByStatusWidget, 'total'>; label: string; tone: string }> = [
    { key: 'draft',  label: 'Drafts',  tone: 'var(--primary)' },
    { key: 'sent',   label: 'Sent',    tone: 'var(--amber)' },
    { key: 'viewed', label: 'Viewed',  tone: 'var(--amber)' },
    { key: 'won',    label: 'Won',     tone: 'var(--success)' },
    { key: 'lost',   label: 'Lost',    tone: 'var(--danger)' },
  ];
  const max = Math.max(1, ...buckets.map((b) => data[b.key]));
  const totalH = 80; // px
  const barW = 40;   // px
  const gap = 24;    // px
  const padX = 12;   // px
  // 18px of headroom above the tallest bar so the value label can
  // render at y - 6 with its 12px font without getting clipped by
  // the SVG viewBox. Pre-fix: numbers on the tallest bar were cut
  // off at the top.
  const headroom = 18;
  const svgW = padX * 2 + barW * buckets.length + gap * (buckets.length - 1);
  const svgH = totalH + 50; // bars + labels

  const bars = buckets.map((b, i) => {
    const v = data[b.key];
    const h = Math.max(2, Math.round((v / max) * totalH));
    const x = padX + i * (barW + gap);
    const y = totalH - h + 10;
    return `<g>
      <rect x="${x}" y="${y}" width="${barW}" height="${h}" rx="4" fill="${b.tone}" opacity="0.92" />
      <text x="${x + barW / 2}" y="${y - 6}" text-anchor="middle" class="dash-bar-num">${v}</text>
      <text x="${x + barW / 2}" y="${totalH + 28}" text-anchor="middle" class="dash-bar-label">${b.label}</text>
    </g>`;
  }).join('');

  return `<div class="dash-bars">
    <svg viewBox="0 -${headroom} ${svgW} ${svgH + headroom}" width="100%" height="${svgH}" role="img" aria-label="Bids by status: ${buckets.map((b) => `${b.label} ${data[b.key]}`).join(', ')}">
      <line x1="${padX}" y1="${totalH + 10}" x2="${svgW - padX}" y2="${totalH + 10}" stroke="rgba(36,21,56,0.12)" stroke-width="1" />
      ${bars}
    </svg>
    <div class="dash-bars-foot">
      <span class="dash-bars-total">${data.total} total</span>
      <a class="dash-bars-cta" href="/app/pipeline">View pipeline →</a>
    </div>
  </div>`;
}

// ---------------------------------------------------------------------------
// Widget 3: today's schedule
// ---------------------------------------------------------------------------

export function renderTodayScheduleWidget(data: TodayScheduleWidget): string {
  const isEmpty = data.items.length === 0;
  if (isEmpty) {
    return `<div class="dash-empty">
        <p>${data.totalToday === 0 ? 'Nothing on the schedule today.' : `${data.totalToday} cancelled or skipped — no active visits.`}</p>
        <a class="dash-btn dash-empty-cta" href="/app/team/schedule/new">Schedule a visit →</a>
      </div>`;
  }
  const items = data.items.map((it) => {
    const startStr = formatTimeOfDay(it.startAt);
    const endStr = formatTimeOfDay(it.endAt);
    const statusClass = `dash-sched-status dash-sched-status-${it.status}`;
    return `<li class="dash-sched-item" data-status="${escape(it.status)}">
      <div class="dash-sched-time">${escape(startStr)} – ${escape(endStr)}</div>
      <div class="dash-sched-body">
        <div class="dash-sched-building">${escape(it.buildingName)}</div>
        <div class="dash-sched-crew">${escape(it.crewName)}</div>
      </div>
      <div class="${statusClass}">${escape(statusLabel(it.status))}</div>
    </li>`;
  }).join('');
  return `<ul class="dash-sched-list" role="list">${items}</ul>
    <div class="dash-bars-foot">
      <span class="dash-bars-total">${data.items.length} of ${data.totalToday} today</span>
      <a class="dash-bars-cta" href="/app/team/schedule">View schedule →</a>
    </div>`;
}

// ---------------------------------------------------------------------------
// Widget 4: recent activity
// ---------------------------------------------------------------------------

export function renderRecentActivityWidget(data: RecentActivityWidget): string {
  const isEmpty = data.items.length === 0;
  if (isEmpty) {
    return `<div class="dash-empty">
        <p>No activity yet.</p>
        <a class="dash-btn dash-empty-cta" href="/app/import">Import existing bids →</a>
      </div>`;
  }
  const items = data.items.map((it) => {
    const actor = it.actorName ? `<span class="dash-activity-actor">${escape(it.actorName)}</span>` : '';
    const href = it.href
      ? `<a class="dash-activity-link" href="${escape(it.href)}" aria-label="View ${escape(it.label)}">view →</a>`
      : '';
    return `<li class="dash-activity-item">
      <div class="dash-activity-body">
        <div class="dash-activity-label">${escape(it.label)}</div>
        <div class="dash-activity-meta">${actor}<span class="dash-activity-ts">${escape(relativeTime(it.ts))}</span></div>
      </div>
      ${href}
    </li>`;
  }).join('');
  return `<ul class="dash-activity-list" role="list">${items}</ul>
    <div class="dash-bars-foot">
      <span class="dash-bars-total">Last ${data.items.length} events</span>
      <a class="dash-bars-cta" href="/app/audit">View audit log →</a>
    </div>`;
}

// ---------------------------------------------------------------------------
// Widget 4.5: prospects by stage (5-bar mini chart, pairs visually
// with the "Bids by status" widget — same chart family)
export function renderProspectsByStageWidget(data: ProspectsByStageWidget): string {
  const isEmpty = data.total === 0;
  if (isEmpty) {
    return `<div class="dash-empty">
        <p>No prospects yet.</p>
        <a class="dash-btn dash-empty-cta" href="/app/prospects/new">Add a prospect →</a>
      </div>`;
  }
  const buckets: Array<{ key: keyof Omit<ProspectsByStageWidget, 'total'>; label: string; tone: string }> = [
    { key: 'new',       label: 'New',       tone: 'var(--primary)' },
    { key: 'contacted', label: 'Contacted', tone: 'var(--primary)' },
    { key: 'quoted',    label: 'Quoted',    tone: 'var(--amber)' },
    { key: 'won',       label: 'Won',       tone: 'var(--success)' },
    { key: 'lost',      label: 'Lost',      tone: 'var(--danger)' },
  ];
  const max = Math.max(1, ...buckets.map((b) => data[b.key]));
  // Mini chart sized for 3-col: shorter bars, tighter padding, vertical labels.
  const totalH = 56;
  const barW = 22;
  const gap = 8;
  const padX = 8;
  // 16px of headroom above the tallest bar so the value label can
  // render at y - 4 with its 12px font without getting clipped by
  // the SVG viewBox. Pre-fix: numbers on the tallest bar were cut
  // off at the top.
  const headroom = 16;
  const svgW = padX * 2 + barW * buckets.length + gap * (buckets.length - 1);
  const svgH = totalH + 36;

  const bars = buckets.map((b, i) => {
    const v = data[b.key];
    const h = Math.max(2, Math.round((v / max) * totalH));
    const x = padX + i * (barW + gap);
    const y = totalH - h + 8;
    return `<g>
      <rect x="${x}" y="${y}" width="${barW}" height="${h}" rx="3" fill="${b.tone}" opacity="0.92" />
      <text x="${x + barW / 2}" y="${y - 4}" text-anchor="middle" class="dash-bar-num">${v}</text>
      <text x="${x + barW / 2}" y="${totalH + 22}" text-anchor="middle" class="dash-bar-label">${b.label}</text>
    </g>`;
  }).join('');

  return `<div class="dash-bars">
    <svg viewBox="0 -${headroom} ${svgW} ${svgH + headroom}" width="100%" height="${svgH}" role="img" aria-label="Prospects by stage: ${buckets.map((b) => `${b.label} ${data[b.key]}`).join(', ')}">
      <line x1="${padX}" y1="${totalH + 8}" x2="${svgW - padX}" y2="${totalH + 8}" stroke="rgba(36,21,56,0.12)" stroke-width="1" />
      ${bars}
    </svg>
  </div>`;
}

// Widget 5: AI drafts (Pro+ only — hidden otherwise)
// ---------------------------------------------------------------------------

export function renderAiDraftsWidget(data: AiDraftsWidget): string {
  if (!data.available) {
    // Caller (renderDashboardWidgets) should NOT have invoked us on a
    // non-AI tier. If it did, return an empty string so the 3-col grid
    // doesn't have a phantom widget.
    return '';
  }
  const isEmpty = data.used === 0;
  const pct = data.limit > 0 ? Math.min(100, Math.round((data.used / data.limit) * 100)) : 0;
  return isEmpty
    ? `<div class="dash-empty">
        <p>No AI drafts yet this month.</p>
        <a class="dash-btn dash-empty-cta" href="/app/bids/new">Open the bid calculator →</a>
      </div>`
    : `<div class="dash-ai">
        <div class="dash-ai-eyebrow">${data.used.toLocaleString('en-US')} of ${data.limit.toLocaleString('en-US')}</div>
        <div class="dash-ai-bar" role="progressbar" aria-valuenow="${data.used}" aria-valuemin="0" aria-valuemax="${data.limit}" aria-label="AI drafts used this month">
          <div class="dash-ai-bar-fill" style="width: ${pct}%;"></div>
        </div>
        <div class="dash-ai-sub">${data.remaining.toLocaleString('en-US')} drafts left this month</div>
      </div>`;
}

// ---------------------------------------------------------------------------
// Widget 6: invoices aging
// ---------------------------------------------------------------------------

export function renderInvoicesAgingWidget(data: InvoicesAgingWidget): string {
  const isEmpty = data.overdue === 0 && data.dueThisWeek === 0 && data.paidThisMonth === 0;
  return isEmpty
    ? `<div class="dash-empty">
        <p>No invoices yet.</p>
        <a class="dash-btn dash-empty-cta" href="/app/invoices">See invoices →</a>
      </div>`
    : `<div class="dash-aging">
        <a class="dash-aging-cell dash-aging-overdue" href="/app/invoices?status=overdue">
          <div class="dash-aging-eyebrow">Overdue</div>
          <div class="dash-aging-num">${data.overdue.toLocaleString('en-US')}</div>
        </a>
        <a class="dash-aging-cell dash-aging-due" href="/app/invoices?status=sent">
          <div class="dash-aging-eyebrow">Due this week</div>
          <div class="dash-aging-num">${data.dueThisWeek.toLocaleString('en-US')}</div>
        </a>
        <a class="dash-aging-cell dash-aging-paid" href="/app/invoices?status=paid">
          <div class="dash-aging-eyebrow">Paid this month</div>
          <div class="dash-aging-num">${data.paidThisMonth.toLocaleString('en-US')}</div>
        </a>
      </div>
      <div class="dash-bars-foot">
        <span class="dash-bars-total">${escape(formatCentsServer(data.outstandingCents))} outstanding</span>
        <a class="dash-bars-cta" href="/app/invoices">View invoices →</a>
      </div>`;
}

// ---------------------------------------------------------------------------
// The full dashboard widget row — assembles the 6 widgets in the
// 12-col positions from DASHBOARD-V2.md §"Data widget row".
// ---------------------------------------------------------------------------

export type AllWidgetsData = {
  numbers: NumbersWidget;
  bidsByStatus: BidsByStatusWidget;
  todaySchedule: TodayScheduleWidget;
  recentActivity: RecentActivityWidget;
  prospectsByStage: ProspectsByStageWidget;
  aiDrafts: AiDraftsWidget;
  invoicesAging: InvoicesAgingWidget;
};

/** Render the inner body HTML for a single widget. Used by the
 *  per-widget refresh endpoint (`/widgets/:id/html`) so the client
 *  can replace just one widget's `[data-widget-body]` content
 *  without re-rendering the whole page. The widget shell
 *  (header + footer with refresh button) is stable across refreshes
 *  — only the body changes — so we keep the shell on the page and
 *  swap the body inner.
 *
 *  Pass the single widget's payload (the union member from
 *  `WidgetPayload`). The id is the discriminator; the helper
 *  unwraps `.data` and forwards to the right renderer.
 *  Unknown id throws — caller should have already validated
 *  against `WIDGET_IDS` from `dashboard-widgets.ts`.
 *  `aiDrafts` is hidden on non-Pro+ tiers; callers must not
 *  invoke for an org that shouldn't see it. */
export function renderWidgetBody(
  payload: WidgetPayload,
  tier: Tier,
): string {
  switch (payload.id) {
    case 'numbers':         return renderNumbersWidget(payload.data);
    case 'bidsByStatus':    return renderBidsByStatusWidget(payload.data);
    case 'todaySchedule':   return renderTodayScheduleWidget(payload.data);
    case 'recentActivity':  return renderRecentActivityWidget(payload.data);
    case 'prospectsByStage': return renderProspectsByStageWidget(payload.data);
    case 'aiDrafts':        return isAiDraftingAvailableForTier(tier)
                                ? renderAiDraftsWidget(payload.data)
                                : '';
    case 'invoicesAging':   return renderInvoicesAgingWidget(payload.data);
    default: {
      // Exhaustiveness — if a new id is added to WIDGET_IDS without
      // a case here, TS will fail to compile (the `as never` cast
      // is the canonical "this should be unreachable" assertion).
      throw new Error(`renderWidgetBody: unknown widget id: ${(payload as { id: string }).id}`);
    }
  }
}


/** Compose the 7 widgets in the v2 layout. `tier` controls the AI
 *  drafts visibility — if the org isn't on Pro+, that widget is
 *  hidden and the new prospects-by-stage widget takes its 3-col
 *  slot (extending to 6 cols on row 3) while invoices stays 6 cols
 *  on row 4.
 *
 *  Layout (v2):
 *    Row 1: numbers (12, full width)
 *    Row 2: bidsByStatus (6) + todaySchedule (6)
 *    Row 3-4 (single 2-row grid):
 *      - recentActivity (6 cols, spans both rows; left column)
 *      - Row 3 right: aiDrafts (3) + prospectsByStage (3)  — Pro+
 *        OR prospectsByStage (6) alone — non-Pro+
 *      - Row 4 right: invoicesAging (6, full right column)
 *
 *  The responsive 1-col stack on mobile is handled in CSS, not here. */
export function renderDashboardWidgets(
  data: AllWidgetsData,
  tier: Tier,
  hiddenWidgets: string[] = [],
  isEditMode: boolean = false,
): string {
  const aiVisible = isAiDraftingAvailableForTier(tier);
  const isHidden = (id: WidgetId): boolean => hiddenWidgets.includes(id);

  // Each renderXxxWidget returns just the body. Wrap each in the
  // shell using WIDGET_META (size, eyebrow, title). This split
  // (PR 4) is what lets the per-widget refresh endpoint return
  // just the body — the shell stays on the page across refreshes.
  // PR 4b: if the widget is in `hiddenWidgets`, return an empty
  // string. The grid auto-reflows the remaining items.
  const wrap = (id: WidgetId, body: string): string => {
    if (isHidden(id)) return '';
    const meta = WIDGET_META[id];
    if (!meta) return body; // shouldn't happen — caller validates
    return widgetShell({ id, size: meta.size, eyebrow: meta.eyebrow, title: meta.title, body, isEditMode });
  };

  const numbers = wrap('numbers', renderNumbersWidget(data.numbers));
  const bids = wrap('bidsByStatus', renderBidsByStatusWidget(data.bidsByStatus));
  const schedule = wrap('todaySchedule', renderTodayScheduleWidget(data.todaySchedule));
  const activity = wrap('recentActivity', renderRecentActivityWidget(data.recentActivity));
  const prospects = wrap('prospectsByStage', renderProspectsByStageWidget(data.prospectsByStage));
  const ai = aiVisible ? wrap('aiDrafts', renderAiDraftsWidget(data.aiDrafts)) : '';
  const aging = wrap('invoicesAging', renderInvoicesAgingWidget(data.invoicesAging));

  // Recent activity spans 2 rows on the left. On the right, row 3
  // has the small (3-col) widgets and row 4 has invoices (6-col,
  // matching the right column's full width).
  //
  // For non-Pro+ tiers, aiDrafts is hidden and prospectsByStage
  // takes the full 6 cols on row 3 (no 3-col split). The CSS
  // adjusts via the `dash-bottom-grid-row3-2up` modifier class.
  const row3Right = aiVisible
    ? `${ai}${prospects}`
    : `<div class="dash-prospects-wide">${prospects}</div>`;
  const row3Class = aiVisible ? 'dash-bottom-grid' : 'dash-bottom-grid dash-bottom-grid-no-ai';

  return `<div class="dash-row">${numbers}</div>
    <div class="dash-row">${bids}${schedule}</div>
    <div class="${row3Class}">
      ${activity}
      <div class="dash-bottom-grid-right">
        <div class="dash-bottom-grid-row3">${row3Right}</div>
        <div class="dash-bottom-grid-row4">${aging}</div>
      </div>
    </div>`;
}

// ---------------------------------------------------------------------------
// Transition rule — when does the new dashboard replace the
// existing module launcher?
//
// Per DASHBOARD-V2.md §"First-run transition":
//   "The new dashboard becomes the home when the org has ≥3 bids OR
//    has been alive ≥7 days. Below that threshold, the existing module
//    launcher is the home."
// ---------------------------------------------------------------------------

const DAY_MS = 24 * 60 * 60 * 1000;
const TRANSITION_BIDS = 3;
const TRANSITION_AGE_DAYS = 7;

export type TransitionState =
  | { shouldShowDashboard: true; reason: 'bids' | 'age' }
  | { shouldShowDashboard: false; reason: 'first_run'; bids: number; orgAgeDays: number };

export function computeDashboardTransition(
  bidCount: number,
  orgCreatedAtMs: number,
  now: number = Date.now(),
): TransitionState {
  const orgAgeDays = Math.floor((now - orgCreatedAtMs) / DAY_MS);
  if (bidCount >= TRANSITION_BIDS) {
    return { shouldShowDashboard: true, reason: 'bids' };
  }
  if (orgAgeDays >= TRANSITION_AGE_DAYS) {
    return { shouldShowDashboard: true, reason: 'age' };
  }
  return { shouldShowDashboard: false, reason: 'first_run', bids: bidCount, orgAgeDays };
}
