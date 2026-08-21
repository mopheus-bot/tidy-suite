/**
 * /app/prospects/bids — Bid list (cream cards).
 *
 * Server-rendered HTML. List of bids with:
 *   - Text search (title contains q, case-insensitive LIKE)
 *   - Status filter (draft/sent/viewed/won/lost)
 *   - Sort (Newest / Oldest / Title A–Z / Title Z–A / Highest / Lowest)
 *
 * URL shape (V3 IA per docs/archive/IA-V3.md §7.1):
 *   /app/prospects/bids                        — list
 *   /app/prospects/bids?q=tower                — search
 *   /app/prospects/bids?status=sent            — filter
 *   /app/prospects/bids?sort=title&dir=asc     — sort
 *   /app/prospects/bids?bid=<id>               — bid detail (V3 popup pattern — opens the entity popup)
 *   /app/prospects/bids?q=tower&status=draft   — combined
 *
 * The bid detail popup uses the V3 entity-popup pattern (?bid=<id>
 * query param, same as /app/customers/list?customer=<id> and
 * /app/prospects/list?prospect=<id>). The popup body is shared
 * across the list view, the kanban view (app-bids-pipeline.ts),
 * and the re-engagement view (app-reengagement.ts) via
 * `lib/bid-popup.ts → bidPopupConfig()`. The bid builder is too
 * complex for a popup, so the create flow stays at the path-based
 * /app/prospects/bids/generator (the V3 chooser) — the popup is
 * view-only (`supportsCreate: false` per bid-popup.ts).
 *
 * The V2 path-based full-detail page is also live at
 * /app/prospects/bids/:id (the V2 app-bid-detail.ts handler
 * re-homed at the V3 path per PR-0A). The "View full bid →"
 * link in the popup points at the full-detail page.
 *
 * v0.9: redesigned from a sortable table to cream cards to match the
 * rest of the dashboard. Sort moved to a dropdown in the filter bar.
 * v0.12.14 (2026-08-13): added the entity-popup pattern — card
 * click opens the shared bid popup (lib/bid-popup.ts). The shared
 * infra handles chrome + URL state; this page's script handles the
 * bespoke bits (status pill, monthly calc, PDF row, action visibility).
 * v0.12.18 (2026-08-14): bid card href + "View full bid" link +
 * customer link all point at V3 paths (PR-0A retroactive close of
 * the §9.5.1 deferral — the V2 paths in this file used to 301 to
 * the V3 paths, now they're direct).
 */
import { Hono } from 'hono';
import { and, asc, desc, eq, like, or, type SQL } from 'drizzle-orm';
import { getDb } from '../db/client';
import { createAuth } from '../lib/auth';
import * as schema from '../db/schema';
import type { Env } from '../lib/env';
import { loadUserOrgs, getTrialState } from '../lib/auth-middleware';
import { escape, renderShell, type SessionUser, type OrgSummary } from '../lib/page';
import { readListParams, searchForm, buildHref, type SortDir, sortDropdown as sharedSortDropdown } from '../lib/list';
import { renderEntityPopup, entityPopupScript } from '../lib/entity-popup';
import { bidPopupConfig } from '../lib/bid-popup';

const appBids = new Hono<{
  Bindings: Env;
  Variables: { user: SessionUser | null };
}>();

appBids.use('*', async (c, next) => {
  try {
    const ba = createAuth(c.env);
    const session = await ba.api.getSession({ headers: c.req.raw.headers });
    c.set('user', (session?.user as SessionUser) ?? null);
  } catch {
    c.set('user', null);
  }
  await next();
});

type BidStatus = 'draft' | 'sent' | 'viewed' | 'won' | 'lost';
type SortField = 'title' | 'status' | 'per_visit' | 'created';

const STATUSES: BidStatus[] = ['draft', 'sent', 'viewed', 'won', 'lost'];
const SORT_FIELDS = ['title', 'status', 'per_visit', 'created'] as const;
const DEFAULT_SORT: readonly [SortField, SortDir] = ['created', 'desc'];
const BASE = '/app/prospects/bids';

function formatCentsServer(cents: number): string {
  const sign = cents < 0 ? '-' : '';
  const abs = Math.abs(cents);
  const d = Math.floor(abs / 100);
  const c = abs - d * 100;
  return `${sign}$${d.toLocaleString('en-US')}.${(c < 10 ? '0' : '') + c}`;
}

function formatRelativeDate(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (isNaN(d.getTime())) return '—';
  const now = Date.now();
  const diff = now - d.getTime();
  const day = 24 * 60 * 60 * 1000;
  if (diff < 0) {
    const future = Math.abs(diff);
    if (future < day) return 'in a few hours';
    if (future < 7 * day) return `in ${Math.floor(future / day)}d`;
    return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  }
  if (diff < 60 * 60 * 1000) return 'just now';
  if (diff < day) return `${Math.floor(diff / (60 * 60 * 1000))}h ago`;
  if (diff < 7 * day) return `${Math.floor(diff / day)}d ago`;
  if (diff < 30 * day) return `${Math.floor(diff / (7 * day))}w ago`;
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

function formatAbsoluteDate(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (isNaN(d.getTime())) return '—';
  return d.toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' });
}

/**
 * Sort options for /app/bids. The dropdown is the standard one from
 * `lib/list.sortDropdown` — this list just enumerates which category
 * fields the bids table allows sorting on, paired with the direction
 * that makes sense for each.
 *
 *   created-desc (newest, default)   → sort=created, dir=desc
 *   created-asc  (oldest)            → sort=created, dir=asc
 *   title-asc    (A–Z)               → sort=title,   dir=asc
 *   title-desc   (Z–A)               → sort=title,   dir=desc
 *   per_visit-desc (highest)         → sort=per_visit, dir=desc
 *   per_visit-asc  (lowest)          → sort=per_visit, dir=asc
 */
const BID_SORT_OPTIONS = [
  { value: 'created-desc', label: 'Newest first' },
  { value: 'created-asc', label: 'Oldest first' },
  { value: 'title-asc', label: 'Title A–Z' },
  { value: 'title-desc', label: 'Title Z–A' },
  { value: 'per_visit-desc', label: 'Highest amount' },
  { value: 'per_visit-asc', label: 'Lowest amount' },
] as const;
const BID_SORT_DEFAULT = 'created-desc';

function sortDropdown(qs: URLSearchParams, base: string): string {
  return sharedSortDropdown(qs, base, BID_SORT_OPTIONS, BID_SORT_DEFAULT);
}

function renderBidsList(
  opts: {
    bids: Array<typeof schema.bids.$inferSelect>;
    status: BidStatus | null;
    q: string;
    sort: SortField;
    dir: SortDir;
    qs: URLSearchParams;
    customerNameById: Record<string, string>;
    prospectNameById: Record<string, string>;
    buildingNameById: Record<string, string>;
    profileNameById: Record<string, string>;
    lineItemCountById: Record<string, number>;
  }
): string {
  const { bids, status, q, qs, customerNameById, prospectNameById, buildingNameById, profileNameById, lineItemCountById } = opts;

  const filterLinks = [
    `<a href="${buildHref(BASE, qs, { status: null })}"${status === null ? ' class="active"' : ''}>All</a>`,
    ...STATUSES.map((s) => `<a href="${buildHref(BASE, qs, { status: s })}"${status === s ? ' class="active"' : ''}>${s.charAt(0).toUpperCase() + s.slice(1)}</a>`),
  ].join('');

  const filterBar = `<div class="filter-bar">
        <h2 style="margin:0;font-size:18px;">All bids <span class="muted">(${bids.length})</span></h2>
        <div class="filter-group">
          <span class="eyebrow">Filter</span>
          ${filterLinks}
        </div>
        ${sortDropdown(qs, BASE)}
        ${searchForm(qs, BASE, { placeholder: 'Search title or subtitle…' })}
      </div>`;

  const body = bids.length === 0
    ? `<div class="cream-card-sm" style="margin-bottom:16px;">
        ${filterBar}
      </div>
      <div class="table-empty">
        <h2 style="margin:0 0 8px;font-size:20px;">${q ? 'No matches' : (status ? `No ${status} bids` : 'No bids yet')}</h2>
        <p style="margin:0 0 20px;">${q
          ? `Nothing matches &ldquo;${escape(q)}&rdquo;${status ? ` in ${status}` : ''}.`
          : 'Build your first bid to see it here — or import a sample CSV to see the full pipeline populate.'}</p>
        <div class="action-bar" style="justify-content:center;">
          <a class="btn btn-primary" href="/app/prospects/bids/generator">+ New bid</a>
          <a class="btn" href="/app/prospects/import">Import CSV</a>
          ${status === null && !q ? '<a class="btn" href="/app/pipeline">View pipeline</a>' : ''}
          ${q || status ? `<a class="btn" href="${BASE}">Clear filters</a>` : ''}
        </div>
        <p class="field-hint" style="margin-top:14px;">Sample CSV: <code class="mono">app/fixtures/sample-bids.csv</code> · 12 realistic commercial-cleaning bids across all 5 statuses.</p>
      </div>`
    : `<div class="cream-card-sm" style="margin-bottom:16px;">
        ${filterBar}
        <ul class="bid-list" aria-label="Bids">
          ${bids.map((b) => {
            const bidStatus = b.status as BidStatus;
            const visits = b.visitsPerMonth > 1 ? ` · ${b.visitsPerMonth}×/mo` : '';
            const partyName = b.customerId
              ? (customerNameById[b.customerId] ?? '—')
              : b.prospectId
                ? `${prospectNameById[b.prospectId] ?? '—'} (prospect)`
                : '—';
            const viewedAtIso = b.viewedAt
              ? (b.viewedAt instanceof Date ? b.viewedAt.toISOString() : b.viewedAt)
              : null;
            const viewedLine = viewedAtIso
              ? `<div class="bid-card-viewed" title="Last viewed ${escape(formatAbsoluteDate(viewedAtIso))}">👁 viewed ${escape(formatRelativeDate(viewedAtIso))}</div>`
              : '';
            const updatedAtMs = b.updatedAt instanceof Date ? b.updatedAt.getTime() : Number(b.updatedAt);
            // v0.12.14 — entity-popup pattern. The card carries every
            // field the popup body needs as data-entity-* attrs, so
            // the shared infra hydrates the popup on open without a
            // separate fetch. Click opens the shared bid popup
            // (lib/bid-popup.ts) — same body as the pipeline view,
            // same bespoke status transitions + PDF / share / invoice
            // / send-for-signature actions. The href stays for
            // right-click / screen readers — the shared click handler
            // calls preventDefault.
            // V3 popup pattern (IA-V3 §3, §7.1): the bid card href
            // points at the V3 list with ?bid=<id> so right-click
            // "open in new tab" lands on the popup (the shared
            // click handler preventDefaults the click and calls
            // setQueryParam to put the URL in the same shape).
            // The path-based /app/prospects/bids/:id route still
            // works as the full-detail fallback (V2→V3 redirects
            // catch stale /app/pipeline/bids/<id> links).
            return `<li><a class="bid-card" href="/app/prospects/bids?bid=${encodeURIComponent(b.id)}"
              aria-label="Open ${escape(b.title)}"
              data-entity-card="bid"
              data-entity-id="${escape(b.id)}"
              data-entity-name="${escape(b.title)}"
              data-entity-customerId="${escape(b.customerId ?? '')}"
              data-entity-customerName="${escape(partyName)}"
              data-entity-profileId="${escape(b.priceProfileId ?? '')}"
              data-entity-profileName="${escape(profileNameById[b.priceProfileId ?? ''] ?? '')}"
              data-entity-buildingId="${escape(b.buildingId ?? '')}"
              data-entity-buildingName="${escape(buildingNameById[b.buildingId ?? ''] ?? '')}"
              data-entity-status="${escape(bidStatus)}"
              data-entity-totalCents="${b.totalCents}"
              data-entity-subtotalCents="${b.subtotalCents}"
              data-entity-taxCents="${b.taxCents}"
              data-entity-taxRateBps="${b.taxRateBps}"
              data-entity-visitsPerMonth="${b.visitsPerMonth}"
              data-entity-lineItemCount="${lineItemCountById[b.id] ?? 0}"
              data-entity-hasPdf="${b.pdfR2Key ? '1' : '0'}"
              data-entity-updatedAt="${updatedAtMs}">
              <div class="bid-card-info">
                <div class="bid-card-title">${escape(b.title)}</div>
                <div class="bid-card-customer">${escape(partyName)}${escape(visits)}</div>
              </div>
              <span class="bid-card-status bid-card-status-${escape(bidStatus)}">${bidStatus}</span>
              <div>
                <div class="bid-card-money">${formatCentsServer(b.totalCents)}</div>
                <div class="bid-card-date" title="${escape(formatAbsoluteDate(b.updatedAt instanceof Date ? b.updatedAt.toISOString() : b.updatedAt))}">${escape(formatRelativeDate(b.updatedAt instanceof Date ? b.updatedAt.toISOString() : b.updatedAt))}</div>
                ${viewedLine}
              </div>
            </a></li>`;
          }).join('')}
        </ul>
      </div>`;

  return `
    <div class="shell">
      <a class="back-link" href="/app/pipeline">← Back to Pipeline</a>
      <div class="page-head">
        <div>
          <span class="eyebrow">${bids.length} ${bids.length === 1 ? 'bid' : 'bids'}${q ? ` matching &ldquo;${escape(q)}&rdquo;` : ''}${status ? ` · ${status}` : ''}</span>
          <h1>Bids</h1>
          <p class="page-sub">Build, save, and send bids to prospects.</p>
        </div>
        <div class="action-bar">
          <a class="btn btn-primary" href="/app/prospects/bids/generator">+ New bid</a>
          <a class="btn" href="/app/prospects/import">Import CSV</a>
        </div>
      </div>
      ${body}
    </div>

    ${renderEntityPopup(bidPopupConfig())}

    ${entityPopupScript(bidPopupConfig())}

    <script>
      (function () {
        // ---------------------------------------------------------------
        // Bid-popup bespoke bits (v0.12.14). The shared entity-popup
        // infra handles the chrome (open/close, URL state, click-
        // to-edit). This page-side script hydrates the data-popup
        // hooks in the bid popup body:
        //   - title (id is the same, the body uses form-name-static)
        //   - status pill (color + label)
        //   - per-visit + monthly formatting
        //   - PDF link actions (Download / Open / Generate)
        //   - action visibility per status
        //   - status transitions (Mark sent/won/lost, Reopen)
        //   - create-invoice + share + send-for-signature + duplicate
        // The list view updates the source card in place after a
        // status change (move it to the right filter-pill group, or
        // hide it if a status filter is active and the new status
        // doesn't match).
        // ---------------------------------------------------------------
        var popup = document.getElementById('entityPopup_bid');
        if (!popup) return;

        var STATUS_LABELS = { draft: 'Draft', sent: 'Sent', viewed: 'Viewed', won: 'Won', lost: 'Lost' };
        var STATUS_BG = {
          draft:  'rgba(0, 0, 0, 0.10)',
          sent:   'rgba(212, 175, 55, 0.30)',
          viewed: 'rgba(167, 139, 250, 0.55)',
          won:    'rgba(111, 191, 115, 0.40)',
          lost:   'rgba(199, 90, 60, 0.28)',
        };
        var STATUS_FG = {
          draft:  'rgba(0, 0, 0, 0.78)',
          sent:   '#6b4f00',
          viewed: '#3d1a7a',
          won:    '#1f5a2a',
          lost:   '#6b0000',
        };

        function formatMoney(c) {
          if (c == null || c === '') return '—';
          var n = Number(c);
          if (!isFinite(n)) return '—';
          var sign = n < 0 ? '-' : '';
          var abs = Math.abs(n);
          var d = Math.floor(abs / 100);
          var ce = abs - d * 100;
          return sign + '$' + d.toLocaleString('en-US') + '.' + (ce < 10 ? '0' : '') + ce;
        }

        function setBusy(action, on) {
          var btn = popup.querySelector('[data-action="' + action + '"]');
          if (!btn) return;
          if (on) {
            btn.dataset._oldText = btn.textContent;
            btn.disabled = true;
            btn.textContent = 'Working…';
          } else {
            btn.disabled = false;
            if (btn.dataset._oldText) {
              btn.textContent = btn.dataset._oldText;
              delete btn.dataset._oldText;
            }
          }
        }

        // ----- View-mode hydration -----
        // v0.12.23 (2026-08-13) — migrated to the form-parity
        // structure used by the profile / customer / prospect
        // popups. The data-popup attrs are now the field names
        // (camelCase, matching renderEntityFieldRow's output) —
        // "status-pill" is still the wrapper for the bid-card-
        // status pill (form-value wrapper around an inner
        // colored pill), but the inner element gets the
        // bg/color; "per-visit" → "totalCents", "monthly" →
        // "monthlyCents", "pdf-status" → "pdfStatus",
        // "line-item-count" → "lineItemCount", "customer-link"
        // → "customerName". The hydration logic otherwise is
        // unchanged.
        popup.addEventListener('entity-popup-opened', function (ev) {
          if (!ev.detail || ev.detail.mode !== 'view') return;
          var card = ev.detail.card;
          if (!card) return;
          var status = card.getAttribute('data-entity-status') || 'draft';
          var totalCents = card.getAttribute('data-entity-totalCents') || '0';
          // H7d.10 (2026-08-16) — proposal-level tax breakdown.
          var subtotalCents = parseInt(card.getAttribute('data-entity-subtotalCents') || '0', 10) || 0;
          var taxCents = parseInt(card.getAttribute('data-entity-taxCents') || '0', 10) || 0;
          var taxRateBps = parseInt(card.getAttribute('data-entity-taxRateBps') || '0', 10) || 0;
          var visits = parseInt(card.getAttribute('data-entity-visitsPerMonth') || '1', 10) || 1;
          var hasPdf = card.getAttribute('data-entity-hasPdf') === '1';
          var updatedAt = card.getAttribute('data-entity-updatedAt') || '';
          var customerId = card.getAttribute('data-entity-customerId') || '';
          var profileId = card.getAttribute('data-entity-profileId') || '';
          var buildingId = card.getAttribute('data-entity-buildingId') || '';

          // Status pill — the form-value WRAPPER (data-popup=
          // "status-pill") keeps the form-parity gray pill. The
          // inner bid-card-status element gets the per-status
          // bg + fg. The shared infra's hydration updates the
          // inner's textContent (from data-entity-field=
          // "status"); we override bg/fg here. (The list view
          // is the only place that uses inline style.bg/fg —
          // the pipeline view uses the .bid-card-status-{status}
          // class for parity with the kanban card. v0.12.13
          // noted this inconsistency. The list view's inline
          // styles stay because the list view doesn't have the
          // CSS classes — keeping the visual identical to the
          // pre-form-parity version is the safest path for v1.)
          var statusWrap = popup.querySelector('[data-popup="status-pill"]');
          if (statusWrap) {
            var statusInner = statusWrap.querySelector('.bid-card-status');
            if (statusInner) {
              statusInner.textContent = STATUS_LABELS[status] || status;
              statusInner.style.background = STATUS_BG[status] || '';
              statusInner.style.color = STATUS_FG[status] || '';
            }
          }

          // Per-visit: from totalCents. Monthly: per-visit × visits.
          // Visits: "22 / month" or "1 (one-time)" — matches the
          // pipeline view's rehydrateFromCard formatter so the
          // list and pipeline popups read identically.
          var perVisitEl = popup.querySelector('[data-popup="totalCents"]');
          if (perVisitEl) perVisitEl.textContent = formatMoney(totalCents);
          var monthlyEl = popup.querySelector('[data-popup="monthlyCents"]');
          if (monthlyEl) monthlyEl.textContent = formatMoney(Math.round(Number(totalCents) * visits));
          var visitsEl = popup.querySelector('[data-popup="visitsPerMonth"]');
          if (visitsEl) visitsEl.textContent = visits === 1 ? '1 (one-time)' : visits + ' / month';

          // PDF row: "Ready" + download link, or "Not generated"
          var pdfEl = popup.querySelector('[data-popup="pdfStatus"]');
          if (pdfEl) {
            pdfEl.textContent = hasPdf ? 'Ready' : 'Not generated';
            pdfEl.style.color = hasPdf ? '#1f5a2a' : 'rgba(0,0,0,0.55)';
          }

          // Line item count (pretty: "3 line items" / "1 line item" / "0 line items")
          var lineCount = parseInt(card.getAttribute('data-entity-lineItemCount') || '0', 10) || 0;

          // H7d.10 (2026-08-16) — Subtotal + Tax rows in the pricing
          // sub-section. Hide both rows when the bid carries no tax
          // (historical bids + tax-exempt customers). Format the tax
          // rate the same way the PDF + portal do.
          var subEl = popup.querySelector('[data-popup="subtotalCents"]');
          var taxEl = popup.querySelector('[data-popup="taxCents"]');
          var subRow = subEl ? subEl.closest('[data-form-field]') : null;
          var taxRow = taxEl ? taxEl.closest('[data-form-field]') : null;
          if (subRow) subRow.style.display = taxCents > 0 ? '' : 'none';
          if (taxRow) taxRow.style.display = taxCents > 0 ? '' : 'none';
          if (subEl && taxCents > 0) subEl.textContent = formatMoney(subtotalCents);
          if (taxEl && taxCents > 0) {
            var pct = (taxRateBps / 100).toFixed(2).replace(/\.?0+$/, '') + '%';
            var taxLabelEl = taxRow ? taxRow.querySelector('.form-label') : null;
            if (taxLabelEl) taxLabelEl.textContent = 'Tax (' + pct + ')';
            taxEl.textContent = formatMoney(taxCents);
          }
          var lineEl = popup.querySelector('[data-popup="lineItemCount"]');
          if (lineEl) {
            lineEl.textContent = lineCount + (lineCount === 1 ? ' line item' : ' line items');
          }

          // M3.5 PR 2 (2026-08-19) — hydrate the Move to schedule
          // form. The form is rendered on won only (the visibility
          // matrix gates the button). The form is hidden by default
          // (the popup body has data-action="popup-move-to-schedule-form"
          // hidden); we reveal it on won and seed the date/time
          // defaults.
          var moveForm = popup.querySelector('[data-action="popup-move-to-schedule-form"]');
          if (moveForm) {
            moveForm.hidden = (status !== 'won');
            if (status === 'won') {
              var startEl = moveForm.querySelector('[data-entity-field="startAt"]');
              var endEl = moveForm.querySelector('[data-entity-field="endAt"]');
              if (startEl && endEl) {
                var now = new Date();
                var start = new Date(now);
                start.setHours(9, 0, 0, 0);
                var end = new Date(start);
                end.setHours(11, 0, 0, 0);
                function toLocalIso(d) {
                  var pad = function (n) { return n < 10 ? '0' + n : '' + n; };
                  return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) +
                    'T' + pad(d.getHours()) + ':' + pad(d.getMinutes());
                }
                if (!startEl.value) startEl.value = toLocalIso(start);
                if (!endEl.value) endEl.value = toLocalIso(end);
              }
            }
          }

          // Customer link: bind to the V3 customers list with
          // ?customer=<id> popup pattern. The customers list at
          // /app/customers/list reads ?customer and opens the
          // customer popup. (Was /app/pipeline/customers/<id>
          // in V2; the V2→V3 301 redirect catches stale links.)
          var custLink = popup.querySelector('[data-popup="customerName"]');
          if (custLink) {
            if (customerId) {
              custLink.setAttribute('href', '/app/customers/list?customer=' + encodeURIComponent(customerId));
              custLink.style.color = 'var(--primary)';
            } else {
              custLink.removeAttribute('href');
            }
          }

          // Updated: "Updated Aug 12, 5h ago"
          var updEl = popup.querySelector('[data-popup="updated"]');
          if (updEl) {
            updEl.textContent = updatedAt ? ('Updated ' + new Date(Number(updatedAt)).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })) : 'Updated —';
          }

          // Action visibility per status
          var bidId = card.getAttribute('data-entity-id');
          // "View full bid →"
          var viewFull = popup.querySelector('[data-popup="action-view-full"]');
          // "View full bid →" — the V3 path-based full-detail
          // page (the popup shows the same info but as a
          // compact popup; the full-detail page at /:id has the
          // Quick Edit panel for drafts and the longer status
          // history).
          if (viewFull) viewFull.setAttribute('href', '/app/prospects/bids/' + encodeURIComponent(bidId));
          // "Open in builder" — drafts only
          var openBuilder = popup.querySelector('[data-popup="action-open-builder"]');
          if (openBuilder) {
            // "Open in builder" — drafts only. The builder lives
            // at the V3 path-based /new route (the multi-step
            // form lives there; the bid popup is view-only per
            // bid-popup.ts comment because the builder is too
            // complex for a popup).
            openBuilder.setAttribute('href', '/app/prospects/bids/new?from=' + encodeURIComponent(bidId));
            openBuilder.hidden = (status !== 'draft');
          }
          // Download PDF — only if hasPdf
          var downloadEl = popup.querySelector('[data-popup="action-download-pdf"]');
          if (downloadEl) {
            downloadEl.setAttribute('href', '/api/bids/' + encodeURIComponent(bidId) + '/pdf');
            downloadEl.hidden = !hasPdf;
          }
          // Status transitions
          setActionHidden('popup-mark-sent', status !== 'draft');
          setActionHidden('popup-mark-won', status === 'won' || status === 'lost');
          setActionHidden('popup-mark-lost', status === 'lost' || status === 'won');
          setActionHidden('popup-reopen-draft', status !== 'lost' && status !== 'won');
          // PDF / share / invoice — only valid for sent+. Signature
          // also works on drafts (the route auto-promotes draft → sent
          // on success, so the operator doesn't have to do a separate
          // "mark as sent" step before sending for signature). Lost
          // bids are not allowed — sending for signature on a dead
          // bid would email the recipient about a bid the operator
          // already gave up on.
          var sentOrLater = (status === 'sent' || status === 'viewed' || status === 'won');
          var notLost = (status !== 'lost');
          setActionHidden('popup-create-invoice', !sentOrLater);
          setActionHidden('popup-generate-pdf', sentOrLater && hasPdf);
          setActionHidden('popup-create-share', !sentOrLater);
          // M3.5 PR 1 (2026-08-19) — bid-state-aware popup matrix:
          //   draft  → Send to customer
          //   sent   → Resend
          //   viewed → Resend
          //   won    → Move to schedule (PR 2 — placeholder for now)
          //   lost   → no send (reopen as draft first)
          // Duplicate + Send for signature removed.
          setActionHidden('popup-send-to-customer', status !== 'draft');
          setActionHidden('popup-resend', status !== 'sent' && status !== 'viewed');
          // M3.5 PR 2 (2026-08-19) — Move to schedule is won-only.
          setActionHidden('popup-move-to-schedule', status !== 'won');
          setActionHidden('popup-delete', status === 'won' || status === 'lost');
        });

        function setActionHidden(action, hidden) {
          var el = popup.querySelector('[data-action="' + action + '"]');
          if (el) el.hidden = hidden;
        }

        // ----- Action handlers (status transitions, PDF, share, etc.) -----
        popup.addEventListener('click', function (ev) {
          var t = ev.target.closest('[data-action]');
          if (!t || !popup.contains(t)) return;
          var action = t.getAttribute('data-action');
          if (!action) return;
          var bidId = popup.dataset.entityId;
          if (!bidId) return;
          // M3.5 PR 1 (2026-08-19): Duplicate removed (no
          // operator need); Send for signature removed (bids are
          // bait, signatures belong on contracts/invoices). The H8.3
          // /api/bids/:id/send route is wired to the popup via
          // popup-send-to-customer (drafts) + popup-resend (sent
          // + viewed). The vsibility matrix in the open-hydration
          // handler gates these per status.
          if (action === 'popup-send-to-customer' || action === 'popup-resend') {
            handleSendToCustomer(bidId, action);
          } else if (action === 'popup-move-to-schedule') {
            // M3.5 PR 2 (2026-08-19) — Move to schedule. See the
            // bid popup body for the inline form (lib/bid-popup.ts).
            // handleMoveToSchedule hides the form on non-won,
            // shows it on won, then sends POST /api/bids/:id/schedule.
            handleMoveToSchedule(bidId);
          } else if (action === 'popup-mark-sent' || action === 'popup-mark-won' || action === 'popup-mark-lost') {
            handleStatusChange(bidId, action);
          } else if (action === 'popup-reopen-draft') {
            handleStatusChange(bidId, action, 'draft');
          } else if (action === 'popup-create-invoice') {
            handleCreateInvoice(bidId, action);
          } else if (action === 'popup-generate-pdf') {
            handleGeneratePdf(bidId, action);
          } else if (action === 'popup-create-share') {
            handleCreateShare(bidId, action);
          } else if (action === 'popup-delete') {
            handleDelete(bidId, action);
          }
        });

        // M3.5 PR 1 (2026-08-19) — handleDuplicate removed.
        // The /api/bids/:id/duplicate route still exists for any
        // future programmatic use (e.g. the "renew this bid"
        // follow-up from the contract page). The UI for
        // duplicating bids is gone — operators use the bid
        // builder's "+ New bid" + copy-from-existing flow.

        function handleStatusChange(bidId, action, override) {
          var nextStatus = override || (action === 'popup-mark-sent' ? 'sent' : action === 'popup-mark-won' ? 'won' : 'lost');
          // v2 M1 PR2 (2026-08-14): the "Mark as lost" flow now
          // shows the reason picker dialog (6 reasons + Skip), per
          // V2-M1.md §10.0 Q3.2. The other transitions (mark-sent,
          // mark-won, reopen-as-draft) keep the confirm() prompt.
          if (nextStatus === 'lost' && typeof window.openMarkAsLostDialog === 'function') {
            var triggerBtn = document.querySelector('[data-action="' + action + '"]');
            window.openMarkAsLostDialog(bidId, { button: triggerBtn });
            return;
          }
          var confirmText = nextStatus === 'sent'
            ? 'Mark this bid as sent? The customer can now see the share link.'
            : nextStatus === 'won'
              ? 'Mark this bid as won? This is final — you can\u2019t undo in v1.'
              : 'Reopen this bid as a draft? The previous status is recorded in the bid history.';
          if (!confirm(confirmText)) return;
          setBusy(action, true);
          fetch('/api/bids/' + encodeURIComponent(bidId) + '/status', {
            method: 'PATCH', credentials: 'include',
            headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify({ status: nextStatus }),
          }).then(function (r) {
            if (!r.ok) return r.text().then(function (t) { throw new Error(t || ('HTTP ' + r.status)); });
            return r.json();
          }).then(function (data) {
            // Update the source card in place: flip the status pill,
            // move to a different filter group if one is active,
            // re-open the popup with the new state.
            updateCardInPlace(bidId, nextStatus, data);
            // Reopen the popup with the new card state (so the
            // user sees the updated status pill + action visibility).
            var card = document.querySelector('[data-entity-card="bid"][data-entity-id="' + bidId + '"]');
            if (card) {
              // Re-trigger the open so the bespoke listener re-runs
              // with the new attrs.
              popup.openPopup(card, false);
            }
          }).catch(function (e) {
            setBusy(action, false);
            alert('Status change failed: ' + (e && e.message || 'unknown'));
          });
        }

        function handleCreateInvoice(bidId, action) {
          if (!confirm('Create an invoice from this bid?')) return;
          setBusy(action, true);
          fetch('/api/invoices/from-bid/' + encodeURIComponent(bidId), {
            method: 'POST', credentials: 'include',
            headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
            body: '{}',
          }).then(function (r) {
            if (!r.ok) return r.text().then(function (t) { throw new Error(t || ('HTTP ' + r.status)); });
            return r.json();
          }).then(function (data) {
            var newId = data && (data.id || (data.invoice && data.invoice.id));
            if (newId) {
              window.location.href = '/app/outbound/invoices?invoice=' + encodeURIComponent(newId);
            } else {
              window.location.reload();
            }
          }).catch(function (e) {
            setBusy(action, false);
            alert('Invoice creation failed: ' + (e && e.message || 'unknown'));
          });
        }

        function handleGeneratePdf(bidId, action) {
          if (!confirm('Generate a PDF for this bid?')) return;
          setBusy(action, true);
          fetch('/api/bids/' + encodeURIComponent(bidId) + '/pdf', {
            method: 'POST', credentials: 'include',
            headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
            body: '{}',
          }).then(function (r) {
            if (!r.ok) return r.text().then(function (t) { throw new Error(t || ('HTTP ' + r.status)); });
            return r.json();
          }).then(function () {
            setBusy(action, false);
            // Reload to refresh the hasPdf attr.
            window.location.reload();
          }).catch(function (e) {
            setBusy(action, false);
            alert('PDF generation failed: ' + (e && e.message || 'unknown'));
          });
        }

        function handleCreateShare(bidId, action) {
          if (!confirm('Create a shareable link for this bid?')) return;
          setBusy(action, true);
          fetch('/api/bids/' + encodeURIComponent(bidId) + '/share', {
            method: 'POST', credentials: 'include',
            headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
            body: '{}',
          }).then(function (r) {
            if (!r.ok) return r.text().then(function (t) { throw new Error(t || ('HTTP ' + r.status)); });
            return r.json();
          }).then(function (data) {
            setBusy(action, false);
            var shareToken = data && (data.token || data.shareToken || (data.share && data.share.token));
            if (shareToken) {
              var url = window.location.origin + '/share/bid/' + encodeURIComponent(shareToken);
              navigator.clipboard && navigator.clipboard.writeText(url);
              alert('Share link copied to clipboard:\\n' + url);
            } else {
              window.location.reload();
            }
          }).catch(function (e) {
            setBusy(action, false);
            alert('Share failed: ' + (e && e.message || 'unknown'));
          });
        }

        // M3.5 PR 2 (2026-08-19) — handleMoveToSchedule. The
        // popup renders an inline date/time/duration form on won
        // bids (the markup lives in lib/bid-popup.ts). The form
        // is gated by the M3.5 bid-state-aware visibility matrix.
        // On submit, POST to /api/bids/:id/schedule with the
        // chosen startAt + endAt (epoch ms). The route:
        //   1. validates the bid is won
        //   2. converts prospect → customer + auto-creates the contract
        //   3. creates a schedule_entries row
        //   4. returns { scheduleEntryId, customerId, contractId }
        // The popup closes on success; the kanban card stays in
        // won. No redirect — the operator stays on the list view.
        function handleMoveToSchedule(bidId) {
          var form = popup.querySelector('[data-action="popup-move-to-schedule-form"]');
          if (!form) {
            alert('Schedule form not found.');
            return;
          }
          function getField(name) {
            var el = form.querySelector('[data-entity-field="' + name + '"]');
            return el ? el.value : '';
          }
          var startStr = (getField('startAt') || '').trim();
          var endStr = (getField('endAt') || '').trim();
          if (!startStr || !endStr) {
            alert('Pick a start and end time.');
            return;
          }
          var startAt = new Date(startStr).getTime();
          var endAt = new Date(endStr).getTime();
          if (!isFinite(startAt) || !isFinite(endAt)) {
            alert('Invalid date format.');
            return;
          }
          if (endAt <= startAt) {
            alert('End time must be after start time.');
            return;
          }
          var submitBtn = form.querySelector('[data-action="popup-move-to-schedule-submit"]');
          if (submitBtn) submitBtn.disabled = true;
          fetch('/api/bids/' + encodeURIComponent(bidId) + '/schedule', {
            method: 'POST', credentials: 'include',
            headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify({ startAt: startAt, endAt: endAt }),
          }).then(function (r) {
            if (submitBtn) submitBtn.disabled = false;
            if (!r.ok) {
              return r.text().then(function (t) {
                var msg;
                try { msg = JSON.parse(t).message || t; } catch (_) { msg = t; }
                alert('Could not schedule: ' + msg);
              });
            }
            return r.json().then(function () {
              // Close the popup. The card stays in 'won' (the
              // schedule entry is independent of the kanban view).
              popup.closePopup(false);
              // Reload to pick up the new schedule entry + the
              // customer row (the list view is the authority).
              window.location.reload();
            });
          }).catch(function (err) {
            if (submitBtn) submitBtn.disabled = false;
            alert('Network error: ' + (err && err.message || 'unknown'));
          });
        }

        // M3.5 PR 1 (2026-08-19) — handleSendToCustomer wires the
        // H8.3 /api/bids/:id/send route to the popup. The route
        // composes a bidSent outbound_emails row + 303s to
        // /app/outbound/confirm/:id (Free/Solo) or
        // /app/outbound/preview/:id (Pro+) based on tier. The
        // visibility matrix gates this as draft (send) OR
        // sent/viewed (resend). The fetch follows the 303
        // transparently; r.url is the confirm/preview URL after
        // the redirect. The popup closes + the operator lands on
        // the email-verification surface.
        function handleSendToCustomer(bidId, action) {
          var isResend = action === 'popup-resend';
          var confirmText = isResend
            ? 'Resend this bid? A fresh copy will be emailed to the customer.'
            : 'Send this bid to the customer? You\u2019ll review the email before it goes out.';
          if (!confirm(confirmText)) return;
          setBusy(action, true);
          fetch('/api/bids/' + encodeURIComponent(bidId) + '/send', {
            method: 'POST', credentials: 'include',
            headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
            body: '{}',
            redirect: 'follow',
          }).then(function (r) {
            if (r.redirected) {
              // The route 303'd to the H8.4 confirm/preview page.
              // The browser followed the redirect; r.url is the
              // confirm/preview URL. Navigate there directly.
              window.location.href = r.url;
              return;
            }
            if (!r.ok) return r.text().then(function (t) { throw new Error(t || ('HTTP ' + r.status)); });
            // The route always returns 303 — if we got here,
            // browser followed it but the response was 200.
            // Fall back to the toast + reload.
            setBusy(action, false);
            window.location.reload();
          }).catch(function (e) {
            setBusy(action, false);
            alert((isResend ? 'Resend' : 'Send') + ' failed: ' + (e && e.message || 'unknown'));
          });
        }

        function handleDelete(bidId, action) {
          if (!confirm('Delete this bid? This is final.')) return;
          setBusy(action, true);
          fetch('/api/bids/' + encodeURIComponent(bidId), {
            method: 'DELETE', credentials: 'include',
            headers: { Accept: 'application/json' },
          }).then(function (r) {
            if (!r.ok) return r.text().then(function (t) { throw new Error(t || ('HTTP ' + r.status)); });
            // Remove the source card from the list
            var card = document.querySelector('[data-entity-card="bid"][data-entity-id="' + bidId + '"]');
            if (card && card.parentElement) card.parentElement.remove();
            popup.closePopup(false);
          }).catch(function (e) {
            setBusy(action, false);
            alert('Delete failed: ' + (e && e.message || 'unknown'));
          });
        }

        // ----- Update card in place after a status change -----
        // The server returns the updated bid. Flip the card's
        // data-entity-status attr + the status pill's class so the
        // popup reflects the new state on re-open. If a status
        // filter is active and the new status doesn't match, the
        // list view's filter reload handles it via the URL — but
        // for a no-filter list view, the card stays in place.
        function updateCardInPlace(bidId, newStatus, data) {
          var card = document.querySelector('[data-entity-card="bid"][data-entity-id="' + bidId + '"]');
          if (!card) return;
          card.setAttribute('data-entity-status', newStatus);
          // Update the visible status pill on the card
          var pill = card.querySelector('.bid-card-status');
          if (pill) {
            pill.textContent = newStatus;
            pill.className = 'bid-card-status bid-card-status-' + newStatus;
          }
          // If a status filter is active and the new status doesn't match,
          // remove the card from the list (the user is filtering).
          var activeStatus = new URLSearchParams(window.location.search).get('status');
          if (activeStatus && activeStatus !== newStatus) {
            if (card.parentElement) card.parentElement.remove();
          }
        }
      })();
    </script>
  `;
}

appBids.get('/', async (c) => {
  const user = c.get('user');
  if (!user) return c.redirect('/app');

  const db = getDb(c.env.DB);
  const { orgs: userOrgs } = await loadUserOrgs(c, user);
  if (userOrgs.length === 0) return c.redirect('/app');
  const orgId = userOrgs.find((o) => o.isActive)?.id ?? userOrgs[0]!.id;

  const qs = new URL(c.req.url).searchParams;
  const statusRaw = qs.get('status');
  const validStatus = statusRaw && (STATUSES as string[]).includes(statusRaw) ? (statusRaw as BidStatus) : null;
  const { q, sort, dir } = readListParams(qs, SORT_FIELDS, DEFAULT_SORT);

  const filters: SQL[] = [eq(schema.bids.orgId, orgId)];
  if (validStatus) filters.push(eq(schema.bids.status, validStatus));
  if (q) {
    // Search across title + coverSubtitle. Both are operator-typed text
    // the user might search for ("Q3 2026 refresh" lives in the
    // subtitle). Status has its own filter pills.
    filters.push(
      or(
        like(schema.bids.title, `%${q}%`),
        like(schema.bids.coverSubtitle, `%${q}%`),
      )!
    );
  }

  const sortCol =
    sort === 'title' ? schema.bids.title :
    sort === 'status' ? schema.bids.status :
    sort === 'per_visit' ? schema.bids.totalCents :
    schema.bids.createdAt;
  const order = dir === 'asc' ? asc(sortCol) : desc(sortCol);

  const bids = await db
    .select()
    .from(schema.bids)
    .where(and(...filters))
    .orderBy(order)
    .limit(100);

  // Customer + prospect name lookup (batched) so the cards show real
  // names instead of "(prospect)" or "—". Also lookup building +
  // price-profile names so the popup can show them in the view body
  // (the data-entity-buildingName / profileName attrs on each card
  // are read by the shared entity-popup's hydration).
  const customerIds = Array.from(
    new Set(bids.map((b) => b.customerId).filter((id): id is string => Boolean(id)))
  );
  const prospectIds = Array.from(
    new Set(bids.map((b) => b.prospectId).filter((id): id is string => Boolean(id)))
  );
  const buildingIds = Array.from(
    new Set(bids.map((b) => b.buildingId).filter((id): id is string => Boolean(id)))
  );
  const profileIds = Array.from(
    new Set(bids.map((b) => b.priceProfileId).filter((id): id is string => Boolean(id)))
  );
  const customerNameById: Record<string, string> = {};
  const prospectNameById: Record<string, string> = {};
  const buildingNameById: Record<string, string> = {};
  const profileNameById: Record<string, string> = {};
  if (customerIds.length > 0 || prospectIds.length > 0) {
    if (customerIds.length > 0) {
      const cRows = await db
        .select({ id: schema.customers.id, name: schema.customers.name })
        .from(schema.customers)
        .where(eq(schema.customers.orgId, orgId));
      for (const c2 of cRows) customerNameById[c2.id] = c2.name;
    }
    if (prospectIds.length > 0) {
      const pRows = await db
        .select({ id: schema.prospects.id, name: schema.prospects.name })
        .from(schema.prospects)
        .where(eq(schema.prospects.orgId, orgId));
      for (const p of pRows) prospectNameById[p.id] = p.name;
    }
  }
  if (buildingIds.length > 0) {
    const bRows = await db
      .select({ id: schema.buildings.id, name: schema.buildings.name })
      .from(schema.buildings)
      .where(eq(schema.buildings.orgId, orgId));
    for (const b2 of bRows) buildingNameById[b2.id] = b2.name;
  }
  if (profileIds.length > 0) {
    const pRows = await db
      .select({ id: schema.priceProfiles.id, name: schema.priceProfiles.name })
      .from(schema.priceProfiles)
      .where(eq(schema.priceProfiles.orgId, orgId));
    for (const p2 of pRows) profileNameById[p2.id] = p2.name;
  }
  // Line item count per bid (for the popup's "Line items" field).
  // JOIN through bids to filter by orgId (bid_line_items doesn't
  // have its own org_id column — the org is via the parent bid).
  const lineItemCountById: Record<string, number> = {};
  if (bids.length > 0) {
    const liRows = await db
      .select({ bidId: schema.bidLineItems.bidId })
      .from(schema.bidLineItems)
      .innerJoin(schema.bids, eq(schema.bids.id, schema.bidLineItems.bidId))
      .where(eq(schema.bids.orgId, orgId));
    for (const li of liRows) {
      lineItemCountById[li.bidId] = (lineItemCountById[li.bidId] ?? 0) + 1;
    }
  }

  const body = renderBidsList({ bids, status: validStatus, q, sort, dir, qs, customerNameById, prospectNameById, buildingNameById, profileNameById, lineItemCountById });
  const { orgs } = await loadUserOrgs(c, user);
  const trial = await getTrialState(c, orgId);
  return c.html(
    renderShell({
      title: 'Bids · Tidy',
      body,
      env: 'signed-in',
      user,
      currentPath: c.req.path,
      orgs: orgs as OrgSummary[],
      trial,
    }),
    200,
    { 'Cache-Control': 'no-store' }
  );
});

export default appBids;
