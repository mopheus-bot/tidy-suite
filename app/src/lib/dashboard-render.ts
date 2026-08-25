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
import {
  WIDGET_IDS,
} from './dashboard-widgets';
import type {
  NumbersWidget,
  BidsByStatusWidget,
  TodayScheduleWidget,
  TodayScheduleItem,
  RecentActivityWidget,
  RecentActivityItem,
  ProspectsByStageWidget,
  AiDraftsWidget,
  InvoicesAgingWidget,
  GlobalSearchWidget,
  WidgetPayload,
  WidgetId,
} from './dashboard-widgets';
import type { LayoutShape } from '../routes/app-dashboard-api';

// ---------------------------------------------------------------------------
// Widget card shell — wraps every widget in the 12-col + hover pattern.
// Exported so the per-widget refresh endpoint can wrap a body the
// same way the page render does, and so tests can verify shell +
// body separately.
// ---------------------------------------------------------------------------

export type WidgetSize = 3 | 6 | 9 | 12;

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
  /** Phase A v2 — when true, the section is rendered as a "click
   *  to restore" placeholder. The CSS at `.dash-widget[data-hidden="1"]`
   *  hides the body/footer/eyebrow/title and shows a centered
   *  "Widget hidden — click to restore" hint. The section stays
   *  in the grid so the operator can see what they removed and
   *  click anywhere to bring the widget back. */
  hidden?: boolean;
};

/** Per-widget shell metadata. The renderXxxWidget functions return
 *  the body only; `renderDashboardWidgets` uses this table to wrap
 *  each body in the shell. PR 4 split this so the per-widget
 *  refresh endpoint can return just the body (no shell) and the
 *  client does an innerHTML replace. */
export const WIDGET_META: Record<WidgetId, { size: WidgetSize; eyebrow: string; title: string }> = {
  numbers:         { size: 12, eyebrow: 'Snapshot',   title: 'Where you are right now' },
  bidsByStatus:    { size: 6,  eyebrow: 'Bids',       title: 'Bids by status' },
  todaySchedule:   { size: 6,  eyebrow: 'Today',      title: 'Today’s schedule' },
  recentActivity:  { size: 6,  eyebrow: 'Activity',   title: 'Recent activity' },
  prospectsByStage: { size: 3, eyebrow: 'Prospects',  title: 'Prospects by stage' },
  aiDrafts:        { size: 3,  eyebrow: 'AI',         title: 'AI drafts this month' },
  invoicesAging:   { size: 6,  eyebrow: 'Invoices',   title: 'Invoices aging' },
  globalSearch:    { size: 12, eyebrow: 'Global search', title: 'Global search' },
};

export function widgetShell(opts: WidgetShellOpts): string {
  // PR 4b — the remove button only renders in edit mode. When
  // present, the section carries `data-edit-mode="1"` so the
  // CSS can show the button (otherwise it's `display: none`).
  const editAttrs = opts.isEditMode ? ' data-edit-mode="1"' : '';
  // Phase A v2 — when the widget is hidden, the section carries
  // `data-hidden="1"` so the existing CSS placeholder rule kicks
  // in on first paint. The client JS toggles this attribute on
  // click; we set it on render so the section looks right before
  // any user interaction.
  const hiddenAttr = opts.hidden ? ' data-hidden="1"' : '';
  const removeBtn = opts.isEditMode
    ? `<button type="button" class="dash-widget-remove" data-widget-remove="${escape(opts.id)}" aria-label="Remove ${escape(opts.title)} widget">×</button>`
    : '';
  // Resize handle — visible only in edit mode. The user drags this
  // to change the widget's column span AND/OR height. The JS
  // snaps the width to {3, 6, 12} (clamped to [3, 12]) and the
  // height to {short, medium, tall} so the layout stays pretty.
  // The default size for the widget is in WIDGET_META; the
  // resize is a per-widget override that's persisted in the
  // layout. The handle is in the bottom-right corner with
  // cursor: nwse-resize so the user can drag diagonally to
  // resize both axes, or mostly horizontal/vertical to resize
  // just one.
  const resizeHandle = opts.isEditMode && !opts.hidden
    ? `<div class="dash-widget-resize" data-widget-resize="${escape(opts.id)}" role="button" tabindex="0" aria-label="Resize ${escape(opts.title)} widget width" title="Drag to resize width"></div>`
    : '';
  return `<section class="dash-widget" data-widget-id="${escape(opts.id)}" data-widget-size="${opts.size}" data-widget-height="medium"${editAttrs}${hiddenAttr}>
    <header class="dash-widget-head">
      <div class="dash-widget-eyebrow">${escape(opts.eyebrow)}</div>
      <!-- v0.12.23 (Pass 6 a11y) — h3 → h2. The page h1 is the
           dashboard title; widget titles are top-level sections
           of the dashboard, so h2 is the correct level. The
           previous h3 skipped from h1 to h3, which fails
           heading-order on /app. -->
      <h2 class="dash-widget-title">${escape(opts.title)}</h2>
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
    ${resizeHandle}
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

export function renderNumbersWidget(
  data: NumbersWidget,
  opts: { size?: 3 | 6 | 9 | 12; height?: 'short' | 'medium' | 'tall' } = {},
): string {
  const isEmpty = data.openBids === 0 && data.mtdRevenueCents === 0 && data.wonThisMonth === 0;
  // Compact tier (size 3) — drop the sub-line on each tile. The
  // 3-tile row is too narrow to fit eyebrow + value + sub without
  // wrapping. The sub is helpful at 6+ (the normal viewing width)
  // and is "redundant" at 3 because the eyebrow already names the
  // metric.
  const compact = opts.size === 3;
  // Expanded tier (size >= 9) — add a "vs last month" delta chip
  // under each value + a revenue sparkline below the three tiles.
  // The endpoint populates mtdRevenueDaily + mtdRevenueLastMonthCents
  // when size >= 9; the sparkline falls back to "no trend data"
  // when the series is empty.
  const expanded = (opts.size ?? 0) >= 9;
  // Hero tier (size 12) — additionally render the "Top 3 won
  // this month" list to the right of the tiles. The endpoint
  // populates `topWonBids` only at size 12.
  const hero = opts.size === 12;
  const openBidsDelta = expanded ? renderDelta(data.openBids, 0 /* openBids has no prior-month counterpart in v1; show flat */) : '';
  const revenueDelta = expanded && data.mtdRevenueLastMonthCents !== undefined
    ? renderDelta(data.mtdRevenueCents, data.mtdRevenueLastMonthCents)
    : '';
  const wonDelta = expanded ? renderDelta(data.wonThisMonth, 0) : '';
  // Sparkline: 30-day MTD revenue. Compute startDay from the
  // earliest series point (or today-29 if empty).
  const now = Date.now();
  const todayDay = Math.floor(now / 86400000);
  let sparklineHtml = '';
  if (expanded) {
    const series = (data.mtdRevenueDaily ?? []).map((d) => ({ day: d.day, value: d.cents }));
    const startDay = series.length > 0 ? series[0]!.day : todayDay - 29;
    sparklineHtml = series.length > 0
      ? renderSparkline(series, { startDay, points: 30, today: todayDay })
      : '<div class="dash-spark" style="display:flex;align-items:center;justify-content:center;color:var(--text-muted);font-size:11px;font-style:italic;">no paid revenue yet</div>';
  }
  // §P2 hero-tier top-list. Built only at size 12; the
  // main body is the existing tiles + sparkline.
  let topListHtml = '';
  if (hero) {
    const wonBids = data.topWonBids ?? [];
    const items: TopListItem[] = wonBids.map((b) => ({
      title: b.title,
      amount: formatCentsServer(b.totalCents),
      meta: `${b.customerName} · ${topListRelative(b.decidedAt, now)}`,
      // V3 popup pattern — deep-link to the bid detail.
      href: `/app/prospects/bids?bid=${encodeURIComponent(b.id)}`,
    }));
    topListHtml = renderTopList('Top 3 won this month', items, 'No bids won this month yet.');
  }
  const body = isEmpty
    ? `<div class="dash-empty">
        <p>No active work yet.</p>
        <a class="dash-btn dash-empty-cta" href="/app/pipeline/bids/generator">Build your first bid →</a>
      </div>`
    : `<div class="dash-numbers">
        <div class="dash-num">
          <div class="dash-num-eyebrow">Open bids</div>
          <div class="dash-num-value">${data.openBids.toLocaleString('en-US')}</div>
          ${openBidsDelta}
          ${compact ? '' : '<div class="dash-num-sub">drafts + sent + viewed</div>'}
        </div>
        <div class="dash-num">
          <div class="dash-num-eyebrow">Revenue this month</div>
          <div class="dash-num-value">${escape(formatCentsServer(data.mtdRevenueCents))}</div>
          ${revenueDelta}
          ${compact ? '' : `<div class="dash-num-sub">paid invoices in ${new Date().toLocaleDateString('en-US', { month: 'long' })}</div>`}
        </div>
        <div class="dash-num">
          <div class="dash-num-eyebrow">Won this month</div>
          <div class="dash-num-value">${data.wonThisMonth.toLocaleString('en-US')}</div>
          ${wonDelta}
          ${compact ? '' : `<div class="dash-num-sub">bids closed in ${new Date().toLocaleDateString('en-US', { month: 'long' })}</div>`}
        </div>
      </div>
      ${sparklineHtml}`;
  // Hero tier wraps the body in a 2-col flex so the
  // top-list sits to the right. Non-hero tiers return the
  // body verbatim (the existing layout).
  return hero
    ? `<div class="dash-hero-row" data-hero-row>
        <div class="dash-hero-main" data-hero-main>${body}</div>
        <div class="dash-hero-side" data-hero-side>${topListHtml}</div>
      </div>`
    : body;
}

// ---------------------------------------------------------------------------
// Widget 2: bids by status (hand-rolled SVG bar chart)
// ---------------------------------------------------------------------------

export function renderBidsByStatusWidget(
  data: BidsByStatusWidget,
  opts: { size?: 3 | 6 | 9 | 12; height?: 'short' | 'medium' | 'tall' } = {},
): string {
  const isEmpty = data.total === 0;
  if (isEmpty) {
    return `<div class="dash-empty">
        <p>No bids yet.</p>
        <a class="dash-btn dash-empty-cta" href="/app/pipeline/bids/generator">Create a bid →</a>
      </div>`;
  }
  const buckets: Array<{ key: 'draft' | 'sent' | 'viewed' | 'won' | 'lost'; label: string; tone: string }> = [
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

  const expanded = (opts.size ?? 0) >= 9;
  // Expanded tier (size >= 9) — add a "Conversion" stat to the
  // right of the chart: % sent→won (last 30d) with a delta vs
  // the prior 30d, plus an "Avg N days to close" line. Falls
  // back to a flat stat if the endpoint didn't populate the
  // expanded fields (size=9 but the enrichment didn't run, e.g.
  // from the full-dashboard render path).
  const conversionHtml = expanded
    ? `<div class="dash-conversion">
        <div class="dash-conversion-num">${escape(formatPct(data.conversionRate ?? 0))}</div>
        <div class="dash-conversion-sub">sent → won (30d)${data.conversionDelta !== undefined
          ? ` · ${data.conversionDelta >= 0 ? '↑' : '↓'} ${escape(formatPct(Math.abs(data.conversionDelta)))} vs prior`
          : ''}</div>
        ${data.avgDaysToClose !== undefined
          ? `<div class="dash-conversion-sub" style="margin-top:8px;">Avg ${data.avgDaysToClose} days to close</div>`
          : ''}
      </div>`
    : '';
  return `<div class="dash-bars-row" style="display:flex; align-items:stretch; gap: 0;">
    <div class="dash-bars" style="flex:1; min-width: 0;">
      <svg viewBox="0 -${headroom} ${svgW} ${svgH + headroom}" width="100%" height="${svgH}" role="img" aria-label="Bids by status: ${buckets.map((b) => `${b.label} ${data[b.key]}`).join(', ')}">
        <line x1="${padX}" y1="${totalH + 10}" x2="${svgW - padX}" y2="${totalH + 10}" stroke="rgba(36,21,56,0.12)" stroke-width="1" />
        ${bars}
      </svg>
      <div class="dash-bars-foot">
        <span class="dash-bars-total">${data.total} total</span>
        <a class="dash-bars-cta" href="/app/pipeline">View pipeline →</a>
      </div>
    </div>
    ${conversionHtml}
  </div>`;
}

// ---------------------------------------------------------------------------
// Widget 3: today's schedule
// ---------------------------------------------------------------------------

export function renderTodayScheduleWidget(
  data: TodayScheduleWidget,
  opts: { size?: 3 | 6 | 9 | 12; height?: 'short' | 'medium' | 'tall' } = {},
): string {
  const isEmpty = data.items.length === 0;
  if (isEmpty) {
    return `<div class="dash-empty">
        <p>${data.totalToday === 0 ? 'Nothing on the schedule today.' : `${data.totalToday} cancelled or skipped — no active visits.`}</p>
        <a class="dash-btn dash-empty-cta" href="/app/team/schedule/new">Schedule a visit →</a>
      </div>`;
  }
  // SIZE-FIT: if the actual data has fewer items than the
  // density cap, show ALL of them. Prevents the
  // "showing 5 but counting 8 with white space" symptom.
  const cap = itemCountOf(densityOf(opts));
  const count = Math.min(cap, data.items.length);
  const size = opts.size ?? 6;
  // Per-size column profile. Larger widgets show more columns
  // per row (the data-status column is hidden at size 3, the
  // address line is shown at size 9+, and at size 12 we
  // prepend a "hours per crew" bar chart so the wider widget
  // has more value than just more rows).
  const crewChart = size === 12
    ? renderScheduleHoursChart(data.items)
    : '';
  const items = data.items.slice(0, count).map((it) => {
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
  return `<div class="dash-sched" data-size="${size}" data-height="${opts.height ?? 'medium'}">
    ${crewChart}
    <ul class="dash-sched-list" role="list">${items}</ul>
    <div class="dash-bars-foot">
      <span class="dash-bars-total">${data.items.length} of ${data.totalToday} today</span>
      <a class="dash-bars-cta" href="/app/team/schedule">View schedule →</a>
    </div>
  </div>`;
}

// ---------------------------------------------------------------------------
// Schedule hours chart — only rendered at size 12. Sums the
// hours each crew has scheduled today, then draws a small
// horizontal bar chart. The "what does a bigger widget look
// like" upgrade.
// ---------------------------------------------------------------------------

function renderScheduleHoursChart(items: TodayScheduleItem[]): string {
  // Aggregate hours by crew.
  const crewHours = new Map<string, number>();
  for (const it of items) {
    const hours = Math.max(0, (it.endAt - it.startAt) / (60 * 60 * 1000));
    crewHours.set(it.crewName, (crewHours.get(it.crewName) ?? 0) + hours);
  }
  if (crewHours.size === 0) return '';
  const sorted = Array.from(crewHours.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 4); // top 4 crews
  const maxH = Math.max(0.1, ...sorted.map(([, h]) => h));
  const rows = sorted.map(([name, hours], i) => {
    const pct = Math.round((hours / maxH) * 100);
    return `<div class="dash-sched-chart-row" data-rank="${i + 1}">
      <span class="dash-sched-chart-name">${escape(name)}</span>
      <span class="dash-sched-chart-bar"><span style="width:${pct}%"></span></span>
      <span class="dash-sched-chart-hours">${hours.toFixed(1)}h</span>
    </div>`;
  }).join('');
  return `<div class="dash-sched-chart" aria-label="Hours per crew today">
    <span class="dash-sched-chart-label">Hours by crew</span>
    ${rows}
  </div>`;
}

// ---------------------------------------------------------------------------
// Widget 4: recent activity
// ---------------------------------------------------------------------------

export function renderRecentActivityWidget(
  data: RecentActivityWidget,
  opts: { size?: 3 | 6 | 9 | 12; height?: 'short' | 'medium' | 'tall' } = {},
): string {
  const isEmpty = data.items.length === 0;
  if (isEmpty) {
    return `<div class="dash-empty">
        <p>No activity yet.</p>
        <a class="dash-btn dash-empty-cta" href="/app/import">Import Data</a>
      </div>`;
  }
  // Compact / normal / expanded data hint from the widget's
  // current size + height. See densityOf for the matrix.
  //
  // SIZE-FIT DEFAULT: if the actual data has fewer items than
  // the density cap, show ALL of them. This prevents the
  // "showing 5 but counting 8 with a lot of white space"
  // symptom — the widget is sized to its content, not to a
  // fixed number, so showing fewer than the cap is the
  // correct behavior.
  const cap = itemCountOf(densityOf(opts));
  const count = Math.min(cap, data.items.length);
  // Per-size column profile. Larger widgets get more columns
  // per item, so a 3-col widget shows just the label while a
  // 12-col widget shows the full meta + a deep link. The
  // data-density-mods class is used by the CSS to flip the
  // grid columns per size.
  const size = opts.size ?? 6;
  const mods = `data-size="${size}" data-height="${opts.height ?? 'medium'}"`;
  // Activity timeline (last 7 days). Only render at size 12
  // (the "expanded" view) — the chart is the "what does a
  // bigger widget look like" upgrade. We bucket events by
  // day (oldest first) and emit a 7-bar sparkline SVG.
  const timeline = size === 12
    ? renderActivityTimeline(data.items)
    : '';
  const items = data.items.slice(0, count).map((it) => {
    // Per-size column data. We render the same DOM and let
    // the CSS pick which columns are visible. This keeps the
    // server render pure-string.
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
  return `<div class="dash-activity" ${mods}>
    ${timeline}
    <ul class="dash-activity-list" role="list">${items}</ul>
    <div class="dash-bars-foot">
      <span class="dash-bars-total">Last ${data.items.length} events</span>
      <a class="dash-bars-cta" href="/app/audit">View audit log →</a>
    </div>
  </div>`;
}

// ---------------------------------------------------------------------------
// Activity timeline (sparkline). 7 bars, oldest on the left,
// height proportional to the event count for that day. Only
// rendered at size 12 (the "expanded" view). Pure SVG, no JS.
// ---------------------------------------------------------------------------

function renderActivityTimeline(items: RecentActivityItem[]): string {
  const now = Date.now();
  const day = 24 * 60 * 60 * 1000;
  // 7 buckets: [6 days ago ... today]. We compute the count
  // for each, then normalize against the max so the tallest
  // bar fills ~70% of the 32px height.
  const buckets = new Array(7).fill(0);
  for (const it of items) {
    const d = Math.floor((now - it.ts) / day);
    if (d >= 0 && d < 7) buckets[6 - d]!++;
  }
  const max = Math.max(1, ...buckets);
  const w = 100; // SVG width units (viewBox)
  const h = 32;  // SVG height units
  const barGap = 4;
  const barW = (w - 6 * barGap) / 7;
  const bars = buckets.map((c, i) => {
    const bh = Math.max(2, (c / max) * (h - 4));
    const x = i * (barW + barGap);
    const y = h - bh;
    return `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${barW.toFixed(1)}" height="${bh.toFixed(1)}" rx="2" fill="var(--primary)" fill-opacity="${0.35 + 0.45 * (c / max)}" />`;
  }).join('');
  const today = new Date(now);
  const labels: string[] = [];
  for (let i = 6; i >= 0; i--) {
    const d = new Date(today.getTime() - i * day);
    labels.push(d.toLocaleDateString('en-US', { weekday: 'short' }).slice(0, 1));
  }
  const labelEls = labels.map((lbl, i) => {
    const x = i * (barW + barGap) + barW / 2;
    return `<text x="${x.toFixed(1)}" y="${(h + 10).toFixed(1)}" text-anchor="middle" font-family="'JetBrains Mono', monospace" font-size="8" fill="var(--text-muted)">${lbl}</text>`;
  }).join('');
  return `<div class="dash-activity-timeline" aria-label="Last 7 days of activity">
    <span class="dash-activity-timeline-label">Last 7 days</span>
    <svg class="dash-activity-timeline-svg" viewBox="0 0 ${w} ${h + 12}" preserveAspectRatio="none" role="img" aria-hidden="true">${bars}${labelEls}</svg>
  </div>`;
}

// ---------------------------------------------------------------------------
// Widget 4.5: prospects by stage (5-bar mini chart, pairs visually
// with the "Bids by status" widget — same chart family)
export function renderProspectsByStageWidget(
  data: ProspectsByStageWidget,
  opts: { size?: 3 | 6 | 9 | 12; height?: 'short' | 'medium' | 'tall' } = {},
): string {
  const isEmpty = data.total === 0;
  if (isEmpty) {
    return `<div class="dash-empty">
        <p>No prospects yet.</p>
        <a class="dash-btn dash-empty-cta" href="/app/pipeline/prospects?new=1">Add a prospect →</a>
      </div>`;
  }
  const buckets: Array<{ key: 'new' | 'contacted' | 'quoted' | 'won' | 'lost'; label: string; tone: string }> = [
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

  const expanded = (opts.size ?? 0) >= 9;
  const conversionHtml = expanded
    ? `<div class="dash-conversion">
        <div class="dash-conversion-num">${escape(formatPct(data.conversionRate ?? 0))}</div>
        <div class="dash-conversion-sub">contacted → won (30d)${data.conversionDelta !== undefined
          ? ` · ${data.conversionDelta >= 0 ? '↑' : '↓'} ${escape(formatPct(Math.abs(data.conversionDelta)))} vs prior`
          : ''}</div>
      </div>`
    : '';
  return `<div class="dash-bars-row" style="display:flex; align-items:stretch; gap: 0;">
    <div class="dash-bars" style="flex:1; min-width: 0;">
      <svg viewBox="0 -${headroom} ${svgW} ${svgH + headroom}" width="100%" height="${svgH}" role="img" aria-label="Prospects by stage: ${buckets.map((b) => `${b.label} ${data[b.key]}`).join(', ')}">
        <line x1="${padX}" y1="${totalH + 8}" x2="${svgW - padX}" y2="${totalH + 8}" stroke="rgba(36,21,56,0.12)" stroke-width="1" />
        ${bars}
      </svg>
    </div>
    ${conversionHtml}
  </div>`;
}

// Widget 5: AI drafts (Pro+ only — hidden otherwise)
// ---------------------------------------------------------------------------

export function renderAiDraftsWidget(
  data: AiDraftsWidget,
  opts: { size?: 3 | 6 | 9 | 12; height?: 'short' | 'medium' | 'tall' } = {},
): string {
  if (!data.available) {
    // Caller (renderDashboardWidgets) should NOT have invoked us on a
    // non-AI tier. If it did, return an empty string so the 3-col grid
    // doesn't have a phantom widget.
    return '';
  }
  const isEmpty = data.used === 0;
  const pct = data.limit > 0 ? Math.min(100, Math.round((data.used / data.limit) * 100)) : 0;
  // Compact tier (size 3) — drop the "drafts left" sub-line. The
  // progress bar already conveys remaining visually; the sub is
  // redundant at 3-col width and makes the card taller than it
  // needs to be.
  const compact = opts.size === 3;
  const expanded = (opts.size ?? 0) >= 9;
  // Hero tier (size 12) — add the "Top 3 users using AI" list to
  // the right of the bar. The endpoint populates `topAiUsers`
  // only at size 12 (see enrichWidgetExpanded).
  const hero = opts.size === 12;
  // Sparkline of daily AI usage for the current month. Uses
  // day-of-epoch of the 1st of the current month as startDay.
  let sparklineHtml = '';
  if (expanded) {
    const now = new Date();
    const firstOfMonth = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1);
    const startDay = Math.floor(firstOfMonth / 86400000);
    const todayDay = Math.floor(Date.now() / 86400000);
    const points = todayDay - startDay + 1;
    const series = (data.dailyUsage ?? []).map((d) => ({ day: d.day, value: d.count }));
    sparklineHtml = series.length > 0
      ? renderSparkline(series, { startDay, points, today: todayDay })
      : '<div class="dash-spark" style="display:flex;align-items:center;justify-content:center;color:var(--text-muted);font-size:11px;font-style:italic;">no AI drafts yet this month</div>';
  }
  // Hero-tier footer (size 12) — "Resets in N days". The P2
  // top-list lives separately; for now the expanded tier shows
  // the sparkline and the resets-in-days line.
  const expandedFoot = expanded && data.resetsInDays !== undefined
    ? `<div class="dash-expanded-foot"><span>Resets in ${data.resetsInDays} day${data.resetsInDays === 1 ? '' : 's'}</span></div>`
    : '';
  // §P2 hero-tier top-list. Built only at size 12. The list
  // shows top 3 users by `llm_bid_draft` event count this
  // month, with a count chip per row. (The spec originally
  // called for "top bids using AI" but the schema can't link
  // LLM events to bids — see the getTopBidsUsingAi docstring.)
  let topListHtml = '';
  if (hero) {
    const aiUsers = data.topAiUsers ?? [];
    const items: TopListItem[] = aiUsers.map((u) => ({
      title: u.userName,
      meta: `${u.count} draft${u.count === 1 ? '' : 's'} this month`,
      metaRightHtml: `<span class="dash-toplist-count">${u.count}</span>`,
    }));
    topListHtml = renderTopList('Top 3 users using AI', items, 'No AI drafts used this month yet.');
  }
  const body = isEmpty
    ? `<div class="dash-empty">
        <p>No AI drafts yet this month.</p>
        <a class="dash-btn dash-empty-cta" href="/app/pipeline/bids/generator">Open the bid calculator →</a>
      </div>`
    : `<div class="dash-ai">
        <div class="dash-ai-eyebrow">${data.used.toLocaleString('en-US')} of ${data.limit.toLocaleString('en-US')}</div>
        <div class="dash-ai-bar" role="progressbar" aria-valuenow="${data.used}" aria-valuemin="0" aria-valuemax="${data.limit}" aria-label="AI drafts used this month">
          <div class="dash-ai-bar-fill" style="width: ${pct}%;"></div>
        </div>
        ${compact ? '' : `<div class="dash-ai-sub">${data.remaining.toLocaleString('en-US')} drafts left this month</div>`}
      </div>
      ${sparklineHtml}
      ${expandedFoot}`;
  return hero
    ? `<div class="dash-hero-row" data-hero-row>
        <div class="dash-hero-main" data-hero-main>${body}</div>
        <div class="dash-hero-side" data-hero-side>${topListHtml}</div>
      </div>`
    : body;
}

// ---------------------------------------------------------------------------
// Widget 6: invoices aging
// ---------------------------------------------------------------------------

export function renderInvoicesAgingWidget(
  data: InvoicesAgingWidget,
  opts: { size?: 3 | 6 | 9 | 12; height?: 'short' | 'medium' | 'tall' } = {},
): string {
  const isEmpty = data.overdue === 0 && data.dueThisWeek === 0 && data.paidThisMonth === 0;
  const expanded = (opts.size ?? 0) >= 9;
  // Hero tier (size 12) — add the "Top 3 overdue invoices" list to
  // the right of the cells. The endpoint populates `topOverdue`
  // only at size 12 (see enrichWidgetExpanded).
  const hero = opts.size === 12;
  const agingBar = expanded && data.agingBuckets
    ? renderAgingBars(data.agingBuckets)
    : '';
  // §P2 hero-tier top-list. Built only at size 12. Each row
  // shows the invoice # + amount + a "N days overdue" chip
  // colored by severity (amber for 0-30, red for 30+).
  let topListHtml = '';
  if (hero) {
    const overdue = data.topOverdue ?? [];
    const items: TopListItem[] = overdue.map((inv) => {
      const severity = inv.daysOverdue >= 30 ? 'high' : 'low';
      const daysLabel = inv.daysOverdue === 1
        ? '1 day overdue'
        : `${inv.daysOverdue} days overdue`;
      return {
        title: inv.invoiceNumber,
        amount: formatCentsServer(inv.totalCents),
        meta: `${inv.customerName} · ${daysLabel}`,
        metaRightHtml: `<span class="dash-toplist-days" data-severity="${severity}">${inv.daysOverdue}d</span>`,
        // Deep-link to the invoice detail (V3 popup pattern).
        href: `/app/customers/invoices?invoice=${encodeURIComponent(inv.id)}`,
      };
    });
    topListHtml = renderTopList('Top 3 overdue', items, 'Nothing overdue — nice.');
  }
  const body = isEmpty
    ? `<div class="dash-empty">
        <p>No invoices yet.</p>
        <a class="dash-btn dash-empty-cta" href="/app/outbound/invoices">See invoices →</a>
      </div>`
    : `<div class="dash-aging">
        <a class="dash-aging-cell dash-aging-overdue" href="/app/outbound/invoices?status=overdue">
          <div class="dash-aging-eyebrow">Overdue</div>
          <div class="dash-aging-num">${data.overdue.toLocaleString('en-US')}</div>
        </a>
        <a class="dash-aging-cell dash-aging-due" href="/app/outbound/invoices?status=sent">
          <div class="dash-aging-eyebrow">Due this week</div>
          <div class="dash-aging-num">${data.dueThisWeek.toLocaleString('en-US')}</div>
        </a>
        <a class="dash-aging-cell dash-aging-paid" href="/app/outbound/invoices?status=paid">
          <div class="dash-aging-eyebrow">Paid this month</div>
          <div class="dash-aging-num">${data.paidThisMonth.toLocaleString('en-US')}</div>
        </a>
      </div>
      ${agingBar}
      <div class="dash-bars-foot">
        <span class="dash-bars-total">${escape(formatCentsServer(data.outstandingCents))} outstanding</span>
        <a class="dash-bars-cta" href="/app/outbound/invoices">View invoices →</a>
      </div>`;
  return hero
    ? `<div class="dash-hero-row" data-hero-row>
        <div class="dash-hero-main" data-hero-main>${body}</div>
        <div class="dash-hero-side" data-hero-side>${topListHtml}</div>
      </div>`
    : body;
}

// ---------------------------------------------------------------------------
// Phase B v2 — Widget 8: global search.
//
// Glassmorphic search bar that searches across customers, prospects,
// bids, and invoices. The initial server render emits the search
// input + an empty results container; the client-side JS
// (app.ts) debounces user input and fetches /app/api/dashboard/search
// to populate the results. The widget body sizes to its content
// naturally — the input + a few result rows fit without scroll.
// ---------------------------------------------------------------------------

export function renderGlobalSearchWidget(data: GlobalSearchWidget): string {
  // Render the results that the server knows about (none on
  // initial render — the JS populates them). The input is always
  // present; the results container is empty.
  const resultsHtml = data.results.length === 0
    ? `<div class="dash-search-empty" data-search-empty>Start typing to search customers, prospects, bids, invoices, crew, buildings, and price profiles.</div>`
    : data.results.map((r) => `
        <a class="dash-search-hit" href="${escape(r.href)}" data-search-kind="${escape(r.kind)}">
          <span class="dash-search-hit-kind" data-kind="${escape(r.kind)}">${escape(r.kind)}</span>
          <span class="dash-search-hit-label">${escape(r.label)}</span>
          <span class="dash-search-hit-sub">${escape(r.sublabel)}</span>
        </a>`).join('');
  return `<div class="dash-search">
    <div class="dash-search-input-wrap">
      <svg class="dash-search-icon" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <circle cx="11" cy="11" r="7"/>
        <line x1="21" y1="21" x2="16.65" y2="16.65"/>
      </svg>
      <input type="search" class="dash-search-input" data-search-input placeholder="Start typing to search…" aria-label="Search" autocomplete="off" value="${escape(data.query)}" />
    </div>
    <div class="dash-search-results" data-search-results aria-live="polite">
      ${resultsHtml}
    </div>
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
  globalSearch: GlobalSearchWidget;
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
 *  invoke for an org that shouldn't see it.
 *
 *  `opts.size` + `opts.height` are the data-density hints
 *  (see densityOf). List-based widgets honor them to pick
 *  compact / normal / expanded data. Other widgets ignore them. */

/** Density hint derived from the widget's data-widget-size +
 *  data-widget-height. Controls how much data the list-based
 *  widgets show (todaySchedule, recentActivity). The visual size
 *  of the widget is determined by its content; the density is a
 *  HINT for the renderer to pick compact / normal / expanded data.
 *
 *  - size 3 (any height)             → compact  (3 items)
 *  - size 6, height short            → compact  (3 items)
 *  - size 6, height medium (default) → normal   (6 items)
 *  - size 6, height tall             → expanded (10 items)
 *  - size 9, height short            → normal   (6 items)
 *  - size 9, height medium           → expanded (10 items)
 *  - size 9, height tall             → expanded (10 items)
 *  - size 12, height short           → normal   (6 items)
 *  - size 12, height medium          → expanded (10 items)
 *  - size 12, height tall            → expanded (10 items) */
function densityOf(opts: { size?: 3 | 6 | 9 | 12; height?: 'short' | 'medium' | 'tall' }): 'compact' | 'normal' | 'expanded' {
  const size = opts.size ?? 6;
  const height = opts.height ?? 'medium';
  if (size === 3) return 'compact';
  if (size === 6 && height === 'short') return 'compact';
  if (size === 6 && height === 'tall') return 'expanded';
  if (size === 12 && height === 'short') return 'normal';
  if (size === 12) return 'expanded';
  if (size === 9 && height === 'short') return 'normal';
  if (size === 9) return 'expanded';
  return 'normal';
}

function itemCountOf(d: 'compact' | 'normal' | 'expanded'): number {
  return d === 'compact' ? 3 : d === 'normal' ? 6 : 10;
}

// ---------------------------------------------------------------------------
// DASHBOARD-WIDGET-DENSITY-V1.md §P1 — expanded-tier helpers.
// Inline-SVG sparkline, delta chip, aging-bucket bar, conversion
// stat. The renderers branch on opts.size >= 9 to call these.
// ---------------------------------------------------------------------------

/** Build an inline-SVG sparkline. `series` is sparse data keyed by
 *  day-of-epoch (day = floor(epochMs / 86400000)). The function
 *  pads to `points` entries (oldest first) by filling gaps with
 *  the last-seen value (carries forward), so the line is
 *  continuous even when there were zero-event days. Y-axis is
 *  auto-scaled from 0 to max(values). The last point gets a
 *  small filled marker.
 *
 *  `startDay` is the day-of-epoch of the oldest point in the
 *  series (used to label the x-axis). */
function renderSparkline(
  series: Array<{ day: number; value: number }>,
  opts: { startDay: number; points: number; today: number },
): string {
  const { startDay, points, today } = opts;
  // Build a dense array of `points` values, oldest first.
  // Sparse inputs are carried forward (last seen value). Days
  // before the first data point are 0.
  const dense = new Array<number>(points).fill(0);
  let lastSeen = 0;
  // series is oldest-first; map day index relative to startDay.
  for (const { day, value } of series) {
    const idx = day - startDay;
    if (idx >= 0 && idx < points) {
      dense[idx] = value;
      lastSeen = value;
    } else if (idx < 0) {
      // Data point before our window — use it as the carry-in.
      lastSeen = value;
    }
  }
  // Carry-forward: fill trailing zeros with the last non-zero.
  for (let i = 0; i < points; i++) {
    const cur = dense[i] ?? 0;
    if (cur === 0 && i > 0) dense[i] = dense[i - 1] ?? 0;
  }
  const max = Math.max(1, ...dense);
  const w = 120, h = 36, padX = 2, padY = 4;
  const innerW = w - padX * 2;
  const innerH = h - padY * 2;
  const stepX = innerW / Math.max(1, points - 1);
  const points2 = dense.map((v, i) => {
    const x = padX + i * stepX;
    const y = padY + innerH - (v / max) * innerH;
    return [x, y] as [number, number];
  });
  const path = points2.map(([x, y], i) => `${i === 0 ? 'M' : 'L'}${x.toFixed(1)},${y.toFixed(1)}`).join(' ');
  const [lastX, lastY] = points2[points2.length - 1] ?? [padX, padY + innerH];
  // x-axis labels: 5 evenly spaced, showing day-of-epoch → "M/D".
  const labelStep = Math.max(1, Math.floor(points / 5));
  const labels: string[] = [];
  for (let i = 0; i < points; i += labelStep) {
    const dayEpoch = (startDay + i) * 86400000;
    const d = new Date(dayEpoch);
    labels.push(`${d.getUTCMonth() + 1}/${d.getUTCDate()}`);
  }
  const labelHtml = labels
    .map((l, i) => `<span>${escape(l)}</span>`)
    .join('');
  // Highlight the "today" tick if today falls within the window.
  const todayTick = today >= startDay && today < startDay + points
    ? `<line class="dash-spark-axis" x1="${padX + (today - startDay) * stepX}" y1="${padY}" x2="${padX + (today - startDay) * stepX}" y2="${padY + innerH}" />`
    : '';
  return `<svg class="dash-spark" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" aria-label="trend">
    ${todayTick}
    <path class="dash-spark-line" d="${path}" />
    <circle class="dash-spark-today" cx="${lastX.toFixed(1)}" cy="${lastY.toFixed(1)}" r="2" />
  </svg>
  <div class="dash-spark-label">${labelHtml}</div>`;
}

/** Format a ratio (0..1) as a percentage with one decimal. */
function formatPct(r: number): string {
  if (!isFinite(r) || r <= 0) return '0%';
  return `${Math.round(r * 1000) / 10}%`;
}

/** Render a "vs last month" delta chip. Returns empty string when
 *  either value is missing/zero (can't compute a meaningful
 *  delta). */
function renderDelta(thisMonth: number, lastMonth: number): string {
  if (lastMonth <= 0 || thisMonth <= 0) {
    return '<span class="dash-delta dash-delta-flat">— no prior</span>';
  }
  const delta = (thisMonth - lastMonth) / lastMonth;
  if (Math.abs(delta) < 0.005) {
    return '<span class="dash-delta dash-delta-flat">— flat</span>';
  }
  const pct = `${delta > 0 ? '+' : ''}${Math.round(delta * 1000) / 10}%`;
  const cls = delta > 0 ? 'dash-delta-up' : 'dash-delta-down';
  const arrow = delta > 0 ? '↑' : '↓';
  return `<span class="dash-delta ${cls}">${arrow} ${escape(pct)} vs last month</span>`;
}

/** Render a horizontal aging-bucket bar. Each segment's width is
 *  its cents share of the total outstanding. Segments with 0
 *  cents are omitted (the bar shows what the org actually owes
 *  and where). */
function renderAgingBars(buckets: Array<{ bucket: '0-30' | '31-60' | '61-90' | '90+'; count: number; cents: number }>): string {
  const total = buckets.reduce((s, b) => s + b.cents, 0);
  if (total === 0) {
    return '<div class="dash-aging-bars" aria-label="no outstanding invoices"><div class="dash-aging-bars-seg" data-bucket="0-30" style="flex:1; opacity:0.3;"></div></div>';
  }
  const segs = buckets
    .filter((b) => b.cents > 0)
    .map((b) => {
      const flex = b.cents / total;
      return `<div class="dash-aging-bars-seg" data-bucket="${b.bucket}" style="flex: ${flex};" title="${b.bucket} days: ${b.count} invoice${b.count === 1 ? '' : 's'}"></div>`;
    })
    .join('');
  const legend = buckets.map((b) => `<span>${b.bucket}: ${b.count}</span>`).join('');
  return `<div class="dash-aging-bars" aria-label="aging buckets by days overdue">${segs}</div>
    <div class="dash-aging-legend">${legend}</div>`;
}

// ---------------------------------------------------------------------------
// DASHBOARD-WIDGET-DENSITY-V1.md §P2 — hero-tier helpers.
// Top-3 list component shared across the 3 hero widgets
// (numbers / aiDrafts / invoicesAging). Each row is a single
// anchor wrapping a 2-col grid (title + amount) + a meta line
// below. The whole row is clickable so the click target is
// generous on touch + mouse.
// ---------------------------------------------------------------------------

/** A single top-list row. `title` is the primary label
 *  (truncated to 1 line with ellipsis). `amount` is the
 *  right-aligned secondary value (typically $X,XXX). `meta`
 *  is the small-print line below the title (customer name,
 *  relative date, days-overdue chip, etc.). `href` makes the
 *  whole row a link to the entity detail page. */
export type TopListItem = {
  title: string;
  amount?: string;
  meta?: string;
  /** HTML for the meta line right side (e.g. a "12 days" chip).
   *  Injected as raw HTML so callers can use the per-widget
   *  styling classes (`.dash-toplist-days`, `.dash-toplist-count`).
   *  All dynamic values inside the snippet MUST be escaped by
   *  the caller. */
  metaRightHtml?: string;
  href?: string;
};

/** Render the "Top N" list component. `eyebrow` is the small
 *  label above the list (e.g. "Top 3 won this month"). If
 *  `items` is empty, returns the empty state with the supplied
 *  copy. The list sits inside a `.dash-toplist` card with a
 *  subtle background so it reads as a distinct surface next
 *  to the tiles/chart. */
function renderTopList(
  eyebrow: string,
  items: TopListItem[],
  emptyCopy: string,
): string {
  const eyebrowHtml = `<div class="dash-toplist-eyebrow">${escape(eyebrow)}</div>`;
  if (items.length === 0) {
    return `<div class="dash-toplist" data-toplist>${eyebrowHtml}<div class="dash-toplist-empty">${escape(emptyCopy)}</div></div>`;
  }
  const rows = items.map((it) => {
    const titleCell = `<span class="dash-toplist-title">${escape(it.title)}</span>`;
    const amountCell = it.amount
      ? `<span class="dash-toplist-amount">${escape(it.amount)}</span>`
      : '';
    const metaLeft = it.meta
      ? `<span class="dash-toplist-meta-text">${escape(it.meta)}</span>`
      : '';
    const metaRight = it.metaRightHtml ?? '';
    const metaLine = (metaLeft || metaRight)
      ? `<div class="dash-toplist-meta">${metaLeft}${metaRight}</div>`
      : '';
    const inner = `${titleCell}${amountCell}${metaLine}`;
    if (it.href) {
      return `<a class="dash-toplist-row" href="${escape(it.href)}" data-toplist-row>${inner}</a>`;
    }
    return `<div class="dash-toplist-row" data-toplist-row>${inner}</div>`;
  }).join('');
  return `<div class="dash-toplist" data-toplist>${eyebrowHtml}${rows}</div>`;
}

/** Format a top-list "X days ago" relative timestamp. Used in
 *  the meta line of the won-bids list. Mirrors the existing
 *  `relativeTime` formatter but tuned for short windows
 *  (this month, so a single day or week is the common case). */
function topListRelative(epochMs: number, now: number = Date.now()): string {
  return relativeTime(epochMs, now);
}

export function renderWidgetBody(
  payload: WidgetPayload,
  tier: Tier,
  opts: { size?: 3 | 6 | 9 | 12; height?: 'short' | 'medium' | 'tall' } = {},
): string {
  switch (payload.id) {
    case 'numbers':         return renderNumbersWidget(payload.data, opts);
    case 'bidsByStatus':    return renderBidsByStatusWidget(payload.data, opts);
    case 'todaySchedule':   return renderTodayScheduleWidget(payload.data, opts);
    case 'recentActivity':  return renderRecentActivityWidget(payload.data, opts);
    case 'prospectsByStage': return renderProspectsByStageWidget(payload.data, opts);
    case 'aiDrafts':        return isAiDraftingAvailableForTier(tier)
                                ? renderAiDraftsWidget(payload.data, opts)
                                : '';
    case 'invoicesAging':   return renderInvoicesAgingWidget(payload.data, opts);
    case 'globalSearch':    return renderGlobalSearchWidget(payload.data);
    default: {
      // Exhaustiveness — if a new id is added to WIDGET_IDS without
      // a case here, TS will fail to compile (the `as never` cast
      // is the canonical "this should be unreachable" assertion).
      throw new Error(`renderWidgetBody: unknown widget id: ${(payload as { id: string }).id}`);
    }
  }
}


/** Compose the dashboard widget row in the v1 hand-placed
 *  12-col layout.
 *
 *  Layout (v1 + v2 widget set, see DASHBOARD-V2.md §PR 2):
 *    Row 1: numbers (12, full width)
 *    Row 2: bidsByStatus (6) + todaySchedule (6)
 *    Row 3-4: bottom grid (12-col × 2-row):
 *      - recentActivity (6 cols, spans both rows; left column)
 *      - Right side (6 cols, 2 rows):
 *          Row 3: aiDrafts (3) + prospectsByStage (3)  — Pro+
 *                 OR prospectsByStage (6) alone — non-Pro+
 *          Row 4: invoicesAging (6, full right column)
 *
 *  This is the v1 structure restored. The bottom 2-row grid is
 *  what makes the layout feel right: aiDrafts and prospectsByStage
 *  are 3-col "small" widgets stacked side-by-side, and invoicesAging
 *  is 6-col "wide" sitting perfectly underneath them. A free-form
 *  12-col auto-flowing grid can't replicate this because the
 *  asymmetric recentActivity-spans-2-rows + right-side-2-rows
 *  structure needs explicit row assignments. The CSS at
 *  .dash-bottom-grid in page.ts does that.
 *
 *  Sizes: each widget has a PREDETERMINED DEFAULT from
 *  WIDGET_META. The user CAN resize in edit mode (drag the
 *  bottom-right handle to snap to {3, 6, 12} col spans), and
 *  the resize is persisted as a per-widget override in the
 *  layout. The render honors the override when it's a valid
 *  3/6/12; otherwise it falls back to the WIDGET_META default.
 *
 *  Tier handling:
 *    - `aiDrafts` is hidden on non-Pro+ tiers. If the layout
 *      references it, we omit the cell but keep the row count
 *      consistent. The user can show it again by upgrading.
 *
 *  Hidden widgets:
 *    - Normal mode (`/app`): hidden widgets are OMITTED from the
 *      grid. Clean view.
 *    - Edit mode (`/app?edit=1`): hidden widgets render as a
 *      "click to restore" placeholder in the same grid slot
 *      (data-hidden="1"). A restore tray below the grid lists
 *      every hidden widget for quick-glance discoverability.
 *
 *  The responsive 1-col stack on mobile is handled in CSS, not here. */
export function renderDashboardWidgets(
  data: AllWidgetsData,
  tier: Tier,
  layout: LayoutShape,
  isEditMode: boolean = false,
): string {
  const aiVisible = isAiDraftingAvailableForTier(tier);
  const hiddenSet = new Set(layout.hiddenWidgets);

  // Build a Map<id, size> from the layout. The size is the user's
  // resize override if it's a valid 3/6/9/12, otherwise the
  // WIDGET_META default. Filter out unknown ids + the aiDrafts
  // cell on non-AI tiers. If a known widget is missing from the
  // layout, append it with the WIDGET_META size.
  //
  // P3-LOCK (2026-08-24) — the size type now includes 9 (was 3/6/12
  // only). The 9-col size is used by the new default bento: numbers
  // (9) shares row 2 with aiDrafts (3) on Pro+ tiers. The CSS
  // already supports 9 (`.dash-widget[data-widget-size="9"]`); the
  // per-widget refresh endpoint already accepts 9. Only this
  // coercion was lagging.
  const byId = new Map<WidgetId, 3 | 6 | 9 | 12>();
  for (const w of layout.widgets) {
    if (!(WIDGET_IDS as readonly string[]).includes(w.id)) continue;
    if (w.id === 'aiDrafts' && !aiVisible) continue;
    const meta = WIDGET_META[w.id as WidgetId];
    const size: 3 | 6 | 9 | 12 =
      (w.size === 3 || w.size === 6 || w.size === 9 || w.size === 12) ? w.size : meta.size;
    byId.set(w.id as WidgetId, size);
  }
  for (const id of WIDGET_IDS) {
    if (id === 'aiDrafts' && !aiVisible) continue;
    if (!byId.has(id)) {
      const meta = WIDGET_META[id];
      byId.set(id, meta.size);
    }
  }

  // Helper: render a widget's shell, with hidden state.
  // Hidden widgets are omitted in normal mode and rendered as a
  // "click to restore" placeholder in edit mode.
  //
  // P3-LOCK (2026-08-24) — accepts an optional size override so
  // the bento default can give numbers a 12-col hero on Free/
  // Solo/Business tiers (where aiDrafts is hidden and there's
  // nothing to share the row with) without writing a separate
  // DEFAULT_LAYOUT_JSON per tier.
  const wrap = (id: WidgetId, body: string, sizeOverride?: 3 | 6 | 9 | 12): string => {
    const meta = WIDGET_META[id];
    const size = sizeOverride ?? byId.get(id)!;
    if (hiddenSet.has(id)) {
      if (isEditMode) {
        return widgetShell({
          id, size, eyebrow: meta.eyebrow,
          title: meta.title, body: '', isEditMode, hidden: true,
        });
      }
      return '';
    }
    return widgetShell({ id, size, eyebrow: meta.eyebrow, title: meta.title, body, isEditMode });
  };

  // P3-LOCK (2026-08-24) — the v3 "bento default" structure.
  // Five .dash-row containers (12-col each), no .dash-bottom-grid.
  // The previous v2 structure (3 .dash-row + 1 .dash-bottom-grid
  // with recentActivity spanning 2 rows) is no longer emitted.
  // The CSS for the bottom-grid is left in place (page.ts
  // .dash-bottom-grid*) so a future revert is a one-renderer
  // change, not a CSS rewrite. See the v3 layout sketch in the
  // DEFAULT_LAYOUT_JSON docstring (dashboard-widgets.ts).

  // Row 1: globalSearch (12, glassmorphic, full width). The
  // search bar lives at the top of the dashboard so the user
  // can search the org without scrolling. It returns no inner
  // data from the per-widget endpoint — the search results
  // come from /app/api/dashboard/search on user input.
  const search = wrap('globalSearch', renderGlobalSearchWidget(data.globalSearch));

  // Row 2: numbers + aiDrafts (the bento moment). On Pro+ tiers
  // (aiVisible) numbers is 9 cols + aiDrafts is 3 cols, sharing
  // the row. On Free/Solo/Business (no aiDrafts) numbers fills
  // the full 12 cols as a hero. The size override is per-call
  // so the layout JSON stays tier-agnostic.
  const numbersSize: 9 | 12 = aiVisible ? 9 : 12;
  const numbers = wrap('numbers', renderNumbersWidget(data.numbers), numbersSize);
  const ai = aiVisible ? wrap('aiDrafts', renderAiDraftsWidget(data.aiDrafts)) : '';

  // Row 3: invoicesAging (6) + bidsByStatus (6).
  const aging = wrap('invoicesAging', renderInvoicesAgingWidget(data.invoicesAging));
  const bids = wrap('bidsByStatus', renderBidsByStatusWidget(data.bidsByStatus));

  // Row 4: prospectsByStage (6) + todaySchedule (6).
  const prospects = wrap('prospectsByStage', renderProspectsByStageWidget(data.prospectsByStage));
  const schedule = wrap('todaySchedule', renderTodayScheduleWidget(data.todaySchedule));

  // Row 5: recentActivity (12, full width) — the activity log
  // benefits from the full row at this width: ~10 items on
  // desktop, all timestamped, all linked. Was 6×2 in the v2
  // bottom-grid; the full-width treatment is the v3 polish.
  const activity = wrap('recentActivity', renderRecentActivityWidget(data.recentActivity));

  // Phase A v2 — restore tray (only in edit mode + hidden widgets).
  // With the Edit Dashboard affordance HIDDEN (see app.ts), edit
  // mode is unreachable from the UI, so the tray is dead code in
  // the v3 default. Kept for the future revert.
  const tray = isEditMode && layout.hiddenWidgets.length > 0
    ? renderRestoreTray(layout.hiddenWidgets)
    : '';

  return `<div class="dash-row">${search}</div>
    <div class="dash-row">${numbers}${ai}</div>
    <div class="dash-row">${aging}${bids}</div>
    <div class="dash-row">${prospects}${schedule}</div>
    <div class="dash-row">${activity}</div>
    ${tray}`;
}

/** Internal — dispatch by id to the right body renderer. Centralized
 *  here so `renderDashboardWidgets` doesn't have to repeat the switch
 *  (the existing `renderWidgetBody` already does this for the
 *  per-widget refresh endpoint, but it requires a discriminated
 *  union payload, which is awkward for the layout-driven call). */
function renderWidgetBodyById(id: WidgetId, data: AllWidgetsData): string {
  switch (id) {
    case 'numbers':          return renderNumbersWidget(data.numbers);
    case 'bidsByStatus':     return renderBidsByStatusWidget(data.bidsByStatus);
    case 'todaySchedule':    return renderTodayScheduleWidget(data.todaySchedule);
    case 'recentActivity':   return renderRecentActivityWidget(data.recentActivity);
    case 'prospectsByStage': return renderProspectsByStageWidget(data.prospectsByStage);
    case 'aiDrafts':         return renderAiDraftsWidget(data.aiDrafts);
    case 'invoicesAging':    return renderInvoicesAgingWidget(data.invoicesAging);
    case 'globalSearch':     return renderGlobalSearchWidget(data.globalSearch);
  }
}

// ---------------------------------------------------------------------------
// Phase A v2 — restore tray.
//
// Renders below the dashboard grid in edit mode when there are
// hidden widgets. Each item is a clickable card; clicking calls
// the same restore action as clicking the in-grid placeholder
// (removes data-hidden on the corresponding section). The tray
// is a discoverability aid: the operator sees at a glance that
// they have hidden widgets and how many, without scanning the
// grid for placeholder cards.
// ---------------------------------------------------------------------------

function renderRestoreTray(hiddenWidgets: string[]): string {
  // Filter to known widget ids only — `hiddenWidgets` is user-supplied
  // (from the persisted row) and could in theory contain stale ids
  // (e.g. a future widget that's been removed from WIDGET_IDS). The
  // type guard narrows the result to WidgetId so the WIDGET_META
  // access below is safe.
  const validIds = hiddenWidgets.filter((id): id is WidgetId =>
    (WIDGET_IDS as readonly string[]).includes(id),
  );
  const items = validIds
    .map((id) => {
      const meta = WIDGET_META[id];
      return `<button type="button" class="dash-tray-item" data-tray-restore="${escape(id)}" aria-label="Add ${escape(meta.title)} back to dashboard">
        <span class="dash-tray-item-eyebrow">${escape(meta.eyebrow)}</span>
        <span class="dash-tray-item-title">${escape(meta.title)}</span>
        <span class="dash-tray-item-add" aria-hidden="true">+ Add back</span>
      </button>`;
    })
    .join('');
  return `<div class="dash-tray" role="region" aria-label="Removed widgets">
    <h3 class="dash-tray-title">Removed widgets (<span data-tray-count>${validIds.length}</span>)</h3>
    <p class="dash-tray-hint">Click any widget to add it back to your dashboard, then Save layout.</p>
    <div class="dash-tray-items">${items}</div>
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
// v0.9.2 (2026-08-11) — the transition gate is removed. The new
// widget dashboard is the surface for every signed-in org, no matter
// the bid count or org age. The empty-state (no bids, no schedule,
// no activity) is the widget grid's own empty state per widget
// (".dash-empty" with the relevant CTA — "Build your first bid →",
// "Schedule a visit →", "Import existing bids →"). The old
// module-launcher (3 sections of illustration cards) is dead code
// and the renderDashboard() fallback at app.ts:1615 can be deleted
// in a follow-up.
const TRANSITION_BIDS = 0;
const TRANSITION_AGE_DAYS = 0;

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
