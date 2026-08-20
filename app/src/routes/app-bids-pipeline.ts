/**
 * /app/bids/pipeline — Kanban-style bid lifecycle view.
 *
 * Server-rendered HTML. 5 columns: draft, sent, viewed, won, lost. Each
 * column shows the most recent 20 bids in that status (org-scoped), as
 * cards. Click a card → entity-popup with the same status-aware
 * actions as the bid detail page (Mark sent/won/lost, Reopen, Create
 * invoice, Generate/Download PDF, Share, Send for signature, Duplicate,
 * Open in builder, Delete, View full bid). The popup is the v0.12
 * standard list-view pattern (data-entity-card + data-entity-* attrs
 * on each card, renderEntityPopup shared infra, bespoke JS for the
 * status-aware actions).
 *
 * v0.12.13 (2026-08-12) — converted kanban cards to the entity-popup
 * pattern. v0.8 (week 9 polish): first cut with click-to-detail-page.
 * v0.10 (week 12): added status badges + the "Open in builder" affordance
 * for drafts. v2 can add drag-to-move when there's user demand.
 *
 * "Pipeline" vs "List": the list at /app/bids is filter-pill chronological;
 * the pipeline is grouped-by-status and shows what's stuck where. Two
 * complementary views of the same data.
 */
import { Hono } from 'hono';
import { and, desc, eq, type SQL } from 'drizzle-orm';
import { getDb } from '../db/client';
import { createAuth } from '../lib/auth';
import * as schema from '../db/schema';
import type { Env } from '../lib/env';
import { loadUserOrgs, getTrialState } from '../lib/auth-middleware';
import { escape, renderShell, type SessionUser, type OrgSummary } from '../lib/page';
import { renderEntityPopup, entityPopupCss, entityPopupScript } from '../lib/entity-popup';
import { bidPopupConfig } from '../lib/bid-popup';
import { bidsRealtimeScript } from '../lib/realtime-client';

const appBidsPipeline = new Hono<{
  Bindings: Env;
  Variables: { user: SessionUser | null };
}>();

appBidsPipeline.use('*', async (c, next) => {
  try {
    const ba = createAuth(c.env);
    const session = await ba.api.getSession({ headers: c.req.raw.headers });
    c.set('user', (session?.user as SessionUser) ?? null);
  } catch {
    c.set('user', null);
  }
  await next();
});

const COLUMNS = ['draft', 'sent', 'viewed', 'won', 'lost'] as const;
type PipelineStatus = (typeof COLUMNS)[number];

const COLUMN_META: Record<PipelineStatus, { label: string; tone: string; helper: string }> = {
  draft: { label: 'Drafts', tone: 'var(--paper-2)', helper: 'In progress — not sent yet.' },
  sent: { label: 'Sent', tone: 'var(--amber)', helper: 'Out the door. Awaiting response.' },
  viewed: { label: 'Viewed', tone: 'var(--amber)', helper: 'Customer opened the share link.' },
  won: { label: 'Won', tone: 'var(--success)', helper: 'Closed — auto-converts the prospect.' },
  lost: { label: 'Lost', tone: 'var(--danger)', helper: 'They passed. Worth a re-engage later.' },
};

function formatCentsServer(cents: number): string {
  const sign = cents < 0 ? '-' : '';
  const abs = Math.abs(cents);
  const d = Math.floor(abs / 100);
  const c = abs - d * 100;
  return `${sign}$${d.toLocaleString('en-US')}.${(c < 10 ? '0' : '') + c}`;
}

function formatDate(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (isNaN(d.getTime())) return '—';
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

function renderColumn(
  status: PipelineStatus,
  bids: Array<typeof schema.bids.$inferSelect>,
  customerNameById: Record<string, string>,
  buildingNameById: Record<string, string>,
  profileNameById: Record<string, string>,
  lineItemCountById: Record<string, number>
): string {
  const meta = COLUMN_META[status];
  // Count of bids + up to 5 dot indicators (3 dots for empty, fill in for non-empty)
  // Always show up to 3 dots: filled if there's at least that many bids.
  const count = bids.length;
  const filledDots = Math.min(3, count);
  const dots = Array.from({ length: 3 }).map((_, i) =>
    `<span class="pipeline-col-dot${i < filledDots ? '' : ' pipeline-col-dot-empty'}"></span>`
  ).join('');

  const cards = bids.length === 0
    ? `<div class="pipeline-bid-empty">No ${meta.label.toLowerCase()} yet.</div>`
    : bids.map((b) => {
        const customerName = customerNameById[b.customerId ?? ''] ?? (b.prospectId ? '(prospect)' : '—');
        const visits = b.visitsPerMonth > 1 ? ` · ${b.visitsPerMonth}×/mo` : '';
        const hasPdf = b.pdfR2Key ? '1' : '0';
        const lineItemCount = lineItemCountById[b.id] ?? 0;
        const updatedAtMs = b.updatedAt instanceof Date ? b.updatedAt.getTime() : Number(b.updatedAt);
        // entity-popup pattern (v0.12.13): the card carries every
        // field the popup body needs as data-entity-* attrs, so the
        // shared infra can hydrate the popup on open without a
        // separate fetch. Keep the href for right-click / screen
        // readers — the shared click handler calls preventDefault.
        return `<a class="pipeline-bid" href="/app/pipeline/bids/${escape(b.id)}"
            data-entity-card="bid"
            data-entity-id="${escape(b.id)}"
            data-entity-name="${escape(b.title)}"
            data-entity-customerId="${escape(b.customerId ?? '')}"
            data-entity-customerName="${escape(customerName)}"
            data-entity-buildingId="${escape(b.buildingId ?? '')}"
            data-entity-buildingName="${escape(buildingNameById[b.buildingId ?? ''] ?? '')}"
            data-entity-profileId="${escape(b.priceProfileId ?? '')}"
            data-entity-profileName="${escape(profileNameById[b.priceProfileId ?? ''] ?? '')}"
            data-entity-status="${escape(b.status)}"
            data-entity-totalCents="${b.totalCents}"
            data-entity-subtotalCents="${b.subtotalCents}"
            data-entity-taxCents="${b.taxCents}"
            data-entity-taxRateBps="${b.taxRateBps}"
            data-entity-visitsPerMonth="${b.visitsPerMonth}"
            data-entity-lineItemCount="${lineItemCount}"
            data-entity-hasPdf="${hasPdf}"
            data-entity-updatedAt="${updatedAtMs}">
          <div class="pipeline-bid-bar pipeline-bid-bar-${escape(status)}"></div>
          <div class="pipeline-bid-body">
            <div class="pipeline-bid-title">${escape(b.title)}</div>
            <div class="pipeline-bid-customer">${escape(customerName)}</div>
            <div class="pipeline-bid-amount">${formatCentsServer(b.totalCents)}${escape(visits)}</div>
          </div>
        </a>`;
      }).join('');

  return `<div class="pipeline-col" data-status="${escape(status)}">
    <div class="pipeline-col-header">
      <div class="pipeline-col-title">${meta.label}</div>
      <div class="pipeline-col-dots" role="img" aria-label="${count} bid${count === 1 ? '' : 's'}">${dots}</div>
    </div>
    <div class="pipeline-col-cards">${cards}</div>
  </div>`;
}

appBidsPipeline.get('/', async (c) => {
  const user = c.get('user');
  if (!user) return c.redirect('/app');

  const db = getDb(c.env.DB);
  const { orgs: userOrgs } = await loadUserOrgs(c, user);
  if (userOrgs.length === 0) return c.redirect('/app');
  const orgId = userOrgs.find((o) => o.isActive)?.id ?? userOrgs[0]!.id;

  // Fetch the most recent 20 bids per status for the active org. v1
  // loads them in a single query then partitions in memory — the dataset
  // is small. v2 can add per-status LIMIT with a UNION.
  const rows = await db
    .select()
    .from(schema.bids)
    .where(eq(schema.bids.orgId, orgId))
    .orderBy(desc(schema.bids.updatedAt))
    .limit(200);

  const byStatus: Record<PipelineStatus, Array<typeof schema.bids.$inferSelect>> = {
    draft: [], sent: [], viewed: [], won: [], lost: [],
  };
  let totalLost = 0;
  for (const b of rows) {
    const s = b.status as PipelineStatus;
    if (byStatus[s] && byStatus[s].length < 20) byStatus[s].push(b);
    if (s === 'lost') totalLost += 1;
  }

  // Customer name lookup (one batched query).
  const customerIds = Array.from(
    new Set(rows.map((b) => b.customerId).filter((id): id is string => Boolean(id)))
  );
  let customerNameById: Record<string, string> = {};
  if (customerIds.length > 0) {
    const customerRows = await db
      .select({ id: schema.customers.id, name: schema.customers.name })
      .from(schema.customers)
      .where(eq(schema.customers.orgId, orgId));
    customerNameById = Object.fromEntries(customerRows.map((c2) => [c2.id, c2.name]));
  }

  // Building + profile name lookups for the popup. We need these
  // for the popup body fields — the cards only show the customer,
  // but the popup also surfaces the linked building + profile so
  // operators can confirm what's pinned to this bid without
  // opening the detail page.
  const buildingIds = Array.from(
    new Set(rows.map((b) => b.buildingId).filter((id): id is string => Boolean(id)))
  );
  let buildingNameById: Record<string, string> = {};
  if (buildingIds.length > 0) {
    const buildingRows = await db
      .select({ id: schema.buildings.id, name: schema.buildings.name })
      .from(schema.buildings)
      .where(eq(schema.buildings.orgId, orgId));
    buildingNameById = Object.fromEntries(buildingRows.map((b2) => [b2.id, b2.name]));
  }
  const profileIds = Array.from(
    new Set(rows.map((b) => b.priceProfileId).filter((id): id is string => Boolean(id)))
  );
  let profileNameById: Record<string, string> = {};
  if (profileIds.length > 0) {
    const profileRows = await db
      .select({ id: schema.priceProfiles.id, name: schema.priceProfiles.name })
      .from(schema.priceProfiles)
      .where(eq(schema.priceProfiles.orgId, orgId));
    profileNameById = Object.fromEntries(profileRows.map((p) => [p.id, p.name]));
  }
  // Line item count per bid. The popup's "Generate PDF" button is
  // disabled when there are no line items (the PDF renderer
  // requires at least one). We surface the count in the card's
  // data attrs so the popup can decide without a second fetch.
  // Bucketing in memory is cheaper than per-bid COUNT queries.
  const lineItemCountById: Record<string, number> = {};
  if (rows.length > 0) {
    const bidIds = rows.map((b) => b.id);
    const lineRows = await db
      .select({ bidId: schema.bidLineItems.bidId })
      .from(schema.bidLineItems);
    for (const li of lineRows) {
      if (bidIds.includes(li.bidId)) {
        lineItemCountById[li.bidId] = (lineItemCountById[li.bidId] ?? 0) + 1;
      }
    }
  }

  const totalBids = rows.length;
  const totalThisWeek = rows.filter((b) => {
    const updated = b.updatedAt instanceof Date ? b.updatedAt : new Date(b.updatedAt);
    return Date.now() - updated.getTime() < 7 * 24 * 60 * 60 * 1000;
  }).length;

  const body = `
    <div class="shell pipeline-shell">
      <div class="page-head">
        <div>
          <span class="eyebrow">${totalBids} ${totalBids === 1 ? 'bid' : 'bids'} · ${totalThisWeek} updated this week</span>
          <h1>Bid pipeline</h1>
          <p class="page-sub">Click a card to open the bid. Status transitions live on the detail page.</p>
        </div>
        <div class="action-bar">
          ${'' /* v2 M2+ H5.3 (2026-08-17) — bid pipeline realtime
            status pill. Updated by the inline
            `bidsRealtimeScript()` below as the EventSource
            state changes (connecting / open / closed). Per
            DB-HARDEN.md §5.12. */}
          <span class="realtime-status" data-state="connecting" aria-live="polite">○ Connecting…</span>
          <a class="btn" href="/app/pipeline/bids">All Bids</a>
          <a class="btn" href="/app/import">Import CSV</a>
          <a class="btn btn-primary" href="/app/pipeline/bids/generator">+ New bid</a>
        </div>
      </div>
      ${totalLost > 0 ? `
      <div class="pipeline-lost-link">
        <span class="muted">${totalLost} ${totalLost === 1 ? 'bid is' : 'bids are'} lost.</span>
        <a class="pipeline-lost-cta" href="/app/pipeline/bids?status=lost">View lost bids →</a>
        <span class="muted">· lost bids can be reopened as a draft from the bid detail.</span>
      </div>
      ` : ''}
      </div>

      ${totalBids === 0 ? `
      <div class="pipeline-empty-cta">
        <div class="onboard-eyebrow" style="color:var(--amber);">
          <svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 1l1.6 4.4L13 7l-4.4 1.6L7 13l-1.6-4.4L1 7l4.4-1.6L7 1z"/></svg>
          Empty pipeline
        </div>
        <h2 style="margin:8px 0 8px; font-size:22px;">Drop in a CSV and watch the columns fill up.</h2>
        <p style="color:var(--paper-2); margin:0 0 20px; max-width:540px;">
          A sample CSV with 12 realistic commercial-cleaning bids lives at
          <code class="mono">app/fixtures/sample-bids.csv</code>. The import auto-creates the customers, buildings, and price profile as it goes.
        </p>
        <div class="action-bar">
          <a class="btn btn-primary" href="/app/import">Import sample data</a>
          <a class="btn" href="/app/pipeline/bids/generator">Or build a bid manually →</a>
        </div>
      </div>
      ` : `
      <div class="pipeline-board">
        ${(['draft', 'sent', 'viewed', 'won'] as const).map((s) => renderColumn(s, byStatus[s], customerNameById, buildingNameById, profileNameById, lineItemCountById)).join('')}
      </div>
      `}
    </div>

    ${renderEntityPopup(bidPopupConfig())}

    ${entityPopupScript(bidPopupConfig())}

    ${bidsRealtimeScript()}

    <script>
      (function () {
        // v0.12.14 — in-place updates. The popup now stays open
        // through every action: status changes move the card
        // between columns, PDF generation flips the data-entity-
        // hasPdf attr and reveals the download/share/signature
        // actions, duplicate creates a new card in Drafts,
        // delete fades the card out. The only navigations left
        // are "View full bid →" (drill into the detail page on
        // purpose) and "Open in builder" (full-page form). Every
        // other action is a local mutation + re-hydrate.
        //
        // v2 M2+ H5.3.1 (2026-08-17) — expose the column /
        // card helpers as window.__pipelineUpdate so the
        // bidsRealtimeScript (a separate IIFE in
        // lib/realtime-client.ts) can call them on the SSE
        // events (bid_created → insertNewCard,
        // bid_status_changed → moveCardToColumn). The
        // popup's local mutation handlers continue to use
        // the local function references; the global is a
        // lightweight IPC for the cross-IIFE SSE wire.
        // Per DB-HARDEN.md §5.18 (H5.3.1 spec).
        window.__pipelineUpdate = {
          // No-op placeholder — the real values are
          // assigned at the end of this IIFE (after the
          // helper functions are defined). The placeholder
          // prevents "undefined" errors if the SSE script
          // runs before the popup IIFE finishes (it
          // shouldn't, but the guard is cheap).
          moveCardToColumn: function () {},
          buildCardHtml: function () { return ''; },
          insertNewCard: function () { return null; },
          updateColumnDots: function () {},
          ensureEmptyState: function () {},
          removeEmptyState: function () {},
        };
        // other action is a local mutation + re-hydrate.
        var bidPopup = document.getElementById('entityPopup_bid');
        if (!bidPopup) return;

        // The card DOM element for the bid currently open in the
        // popup. Held at top-level scope so the action handlers
        // can move / re-insert / re-attribute it after a mutation
        // without re-querying. The reference stays valid even
        // when the card is detached (e.g. after mark-as-lost
        // removes it from the kanban) — the element is still
        // alive, just not in the visible tree.
        var currentCard = null;

        function fmtCents(c) {
          var sign = c < 0 ? '-' : '';
          var abs = Math.abs(c);
          var d = Math.floor(abs / 100);
          var cc = abs - d * 100;
          return sign + '$' + d.toLocaleString('en-US') + '.' + (cc < 10 ? '0' : '') + cc;
        }
        function fmtDate(ms) {
          if (!ms) return '—';
          var d = new Date(ms);
          if (isNaN(d.getTime())) return '—';
          return d.toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' });
        }
        function fmtAge(ms) {
          if (!ms) return '—';
          var now = Date.now();
          var diff = now - ms;
          if (diff < 60 * 60 * 1000) return Math.max(0, Math.floor(diff / (60 * 1000))) + 'm ago';
          if (diff < 24 * 60 * 60 * 1000) return Math.floor(diff / (60 * 60 * 1000)) + 'h ago';
          if (diff < 30 * 24 * 60 * 60 * 1000) return Math.floor(diff / (24 * 60 * 60 * 1000)) + 'd ago';
          if (diff < 365 * 24 * 60 * 60 * 1000) return Math.floor(diff / (30 * 24 * 60 * 60 * 1000)) + 'mo ago';
          return Math.floor(diff / (365 * 24 * 60 * 60 * 1000)) + 'y ago';
        }
        function escapeHtml(s) {
          return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
            return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
          });
        }
        function emptyStateHtml(status) {
          return '<div class="pipeline-bid-empty">No ' + status + ' yet.</div>';
        }

        // ----- Column / card helpers (the in-place update machinery) -----
        function updateColumnDots(column) {
          if (!column) return;
          var count = column.querySelectorAll(':scope > .pipeline-col-cards > .pipeline-bid').length;
          var filledDots = Math.min(3, count);
          var dotsContainer = column.querySelector('.pipeline-col-dots');
          if (dotsContainer) {
            dotsContainer.setAttribute('aria-label', count + ' bid' + (count === 1 ? '' : 's'));
            var html = '';
            for (var i = 0; i < 3; i++) {
              html += '<span class="pipeline-col-dot' + (i < filledDots ? '' : ' pipeline-col-dot-empty') + '"></span>';
            }
            dotsContainer.innerHTML = html;
          }
        }
        // Re-render the empty-state placeholder if a column has
        // no cards. Inverse of removeEmptyState.
        function ensureEmptyState(column) {
          if (!column) return;
          var cards = column.querySelector('.pipeline-col-cards');
          if (!cards) return;
          if (cards.querySelectorAll('.pipeline-bid').length === 0 && !cards.querySelector('.pipeline-bid-empty')) {
            var status = column.getAttribute('data-status') || '';
            cards.innerHTML = emptyStateHtml(status);
          }
        }
        function removeEmptyState(column) {
          if (!column) return;
          var emptyEl = column.querySelector('.pipeline-col-cards > .pipeline-bid-empty');
          if (emptyEl) emptyEl.remove();
        }
        // Move a card from its current column to the target
        // status column. "lost" is a special case: the kanban
        // has no Lost column (lost bids live on /app/pipeline/
        // lost), so a lost card is detached from the DOM (kept
        // in currentCard so reopen can re-insert it).
        function moveCardToColumn(card, newStatus) {
          if (!card) return;
          if (newStatus === 'lost') {
            // Fade out, then detach. The reference is kept in
            // currentCard for reopen-draft.
            card.style.transition = 'opacity 200ms ease, transform 200ms ease';
            card.style.opacity = '0';
            card.style.transform = 'translateY(-4px)';
            setTimeout(function () {
              var prevCol = card.closest('.pipeline-col');
              if (card.parentNode) card.parentNode.removeChild(card);
              if (prevCol) {
                updateColumnDots(prevCol);
                ensureEmptyState(prevCol);
              }
            }, 220);
            return;
          }
          // Update the bar color to match the new status.
          var bar = card.querySelector('.pipeline-bid-bar');
          if (bar) {
            bar.className = 'pipeline-bid-bar pipeline-bid-bar-' + newStatus;
          }
          var targetCol = document.querySelector('.pipeline-col[data-status="' + newStatus + '"]');
          if (!targetCol) return;
          var prevCol = card.closest('.pipeline-col');
          // Detach from previous column (if any).
          if (card.parentNode) card.parentNode.removeChild(card);
          removeEmptyState(targetCol);
          var cardsContainer = targetCol.querySelector('.pipeline-col-cards');
          if (cardsContainer) {
            // Prepend — newest activity rises to the top of
            // the column, matching the server-side ordering
            // (desc updatedAt). The duplicate handler builds
            // a new card from the response and inserts it
            // directly; everything else just moves an existing
            // card.
            cardsContainer.insertBefore(card, cardsContainer.firstChild);
          }
          updateColumnDots(targetCol);
          if (prevCol && prevCol !== targetCol) {
            updateColumnDots(prevCol);
            ensureEmptyState(prevCol);
          }
        }
        // Build a fresh card DOM from a bid object (used by
        // duplicate — the response includes the new bid's id +
        // data, and we render a new kanban card for it without
        // a server round-trip). Mirrors the server-side
        // renderColumn card HTML.
        function buildCardHtml(b) {
          var visits = b.visitsPerMonth > 1 ? ' · ' + b.visitsPerMonth + '\u00d7/mo' : '';
          var lineItemCount = (b.lineItemCount != null) ? b.lineItemCount : 0;
          var hasPdf = b.pdfR2Key ? '1' : '0';
          var updatedAtMs = (b.updatedAt instanceof Date) ? b.updatedAt.getTime() : Number(b.updatedAt || Date.now());
          return '<a class="pipeline-bid" href="/app/pipeline/bids/' + escapeHtml(b.id) + '"' +
            ' data-entity-card="bid"' +
            ' data-entity-id="' + escapeHtml(b.id) + '"' +
            ' data-entity-name="' + escapeHtml(b.title) + '"' +
            ' data-entity-customerId="' + escapeHtml(b.customerId || '') + '"' +
            ' data-entity-customerName="' + escapeHtml(b.customerName || '') + '"' +
            ' data-entity-buildingId="' + escapeHtml(b.buildingId || '') + '"' +
            ' data-entity-buildingName="' + escapeHtml(b.buildingName || '') + '"' +
            ' data-entity-profileId="' + escapeHtml(b.priceProfileId || '') + '"' +
            ' data-entity-profileName="' + escapeHtml(b.profileName || '') + '"' +
            ' data-entity-status="' + escapeHtml(b.status || 'draft') + '"' +
            ' data-entity-totalCents="' + (b.totalCents || 0) + '"' +
            ' data-entity-subtotalCents="' + (b.subtotalCents || 0) + '"' +
            ' data-entity-taxCents="' + (b.taxCents || 0) + '"' +
            ' data-entity-taxRateBps="' + (b.taxRateBps || 0) + '"' +
            ' data-entity-visitsPerMonth="' + (b.visitsPerMonth || 1) + '"' +
            ' data-entity-lineItemCount="' + lineItemCount + '"' +
            ' data-entity-hasPdf="' + hasPdf + '"' +
            ' data-entity-updatedAt="' + updatedAtMs + '">' +
            '<div class="pipeline-bid-bar pipeline-bid-bar-' + escapeHtml(b.status || 'draft') + '"></div>' +
            '<div class="pipeline-bid-body">' +
              '<div class="pipeline-bid-title">' + escapeHtml(b.title) + '</div>' +
              '<div class="pipeline-bid-customer">' + escapeHtml(b.customerName || (b.prospectId ? '(prospect)' : '\u2014')) + '</div>' +
              '<div class="pipeline-bid-amount">' + fmtCents(b.totalCents || 0) + escapeHtml(visits) + '</div>' +
            '</div>' +
          '</a>';
        }
        function insertNewCard(b) {
          // Always inserts into Drafts — duplicates are always
          // status=draft on the server.
          var draftCol = document.querySelector('.pipeline-col[data-status="draft"]');
          if (!draftCol) return null;
          removeEmptyState(draftCol);
          var cardsContainer = draftCol.querySelector('.pipeline-col-cards');
          if (!cardsContainer) return null;
          var tmp = document.createElement('div');
          tmp.innerHTML = buildCardHtml(b);
          var card = tmp.firstChild;
          if (!card) return null;
          cardsContainer.insertBefore(card, cardsContainer.firstChild);
          updateColumnDots(draftCol);
          return card;
        }
        // Re-hydrate the popup body from the current card's
        // data-entity-* attrs. Called after any in-place mutation
        // (status change, PDF generation, reopen, etc.) so the
        // popup reflects the new state without closing. Mirrors
        // the open path — runs the same visibility logic, just
        // against the live card element instead of the one the
        // user clicked.
        //
        // v0.12.23 (2026-08-13) — updated to the form-parity
        // structure. The popup body now uses renderEntityFieldRow
        // for every row, so the data-popup attrs match the field
        // names (camelCase) instead of the legacy kebab-case
        // (e.g. "profile-name" → "profileName"). The Status row's
        // form-value is now a WRAPPER around an inner bid-card-
        // status pill — the wrapper holds the form-parity gray
        // pill (min-width: 100px, right-aligned), the inner pill
        // keeps the per-status colored background. The Monthly
        // row is now a form-value with data-popup="monthlyCents"
        // (no card attr for this — the JS computes the value
        // from totalCents * visitsPerMonth and overwrites the
        // shared infra's empty hydration).
        function rehydrateFromCard(card) {
          if (!card) return;
          var bidId = card.getAttribute('data-entity-id') || '';
          var title = card.getAttribute('data-entity-name') || '';
          var customerId = card.getAttribute('data-entity-customerId') || '';
          var customerName = card.getAttribute('data-entity-customerName') || '';
          var profileName = card.getAttribute('data-entity-profileName') || '';
          var buildingName = card.getAttribute('data-entity-buildingName') || '';
          var status = card.getAttribute('data-entity-status') || 'draft';
          var totalCents = parseInt(card.getAttribute('data-entity-totalCents') || '0', 10) || 0;
          // H7d.10 (2026-08-16) — proposal-level tax breakdown. Read
          // subtotal + tax + rate from the card; render in the popup
          // when tax > 0. Historical bids (tax=0) hide the rows.
          var subtotalCents = parseInt(card.getAttribute('data-entity-subtotalCents') || '0', 10) || 0;
          var taxCents = parseInt(card.getAttribute('data-entity-taxCents') || '0', 10) || 0;
          var taxRateBps = parseInt(card.getAttribute('data-entity-taxRateBps') || '0', 10) || 0;
          var visitsPerMonth = parseInt(card.getAttribute('data-entity-visitsPerMonth') || '1', 10) || 1;
          var lineItemCount = parseInt(card.getAttribute('data-entity-lineItemCount') || '0', 10) || 0;
          var hasPdf = card.getAttribute('data-entity-hasPdf') === '1';
          var updatedAt = parseInt(card.getAttribute('data-entity-updatedAt') || '0', 10) || 0;

          // M3.5 PR 2 (2026-08-19) — hydrate the inline date/time
          // fields in the Move to schedule form. The default is
          // today at 9 AM + 2 hours (the spec default). The form
          // is rendered on won only (the visibility matrix gates
          // the button; the form section is hidden by default and
          // shown on won via the visibility block above).
          var moveForm = bidPopup.querySelector('[data-action="popup-move-to-schedule-form"]');
          if (moveForm) {
            moveForm.hidden = (status !== 'won');
            if (status === 'won') {
              var startEl = moveForm.querySelector('[data-entity-field="startAt"]');
              var endEl = moveForm.querySelector('[data-entity-field="endAt"]');
              if (startEl && endEl) {
                // Default: today at 9 AM local + 2 hours. The form
                // uses datetime-local which expects YYYY-MM-DDTHH:mm
                // in LOCAL time (the browser's tz). Compute the
                // local date/time strings from the Date object.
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

          // Title — the form-parity helper uses data-popup="name"
          // (matching the customer / prospect popups). The form-
          // name-static is the only .form-name-static inside the
          // view body, so a class selector is the most stable
          // way to find it.
          var titleEl = bidPopup.querySelector('[data-entity-popup-body="view"] .form-name-static');
          if (titleEl) titleEl.textContent = title;

          // Customer link — data-popup="customerName" matches the
          // field name (form-parity standard). The form-value is
          // an anchor (renderEntityFieldRow uses the as option set
          // to "a") so the href and textContent both live on the
          // same element.
          var customerEl = bidPopup.querySelector('[data-popup="customerName"]');
          if (customerEl) {
            customerEl.textContent = customerName || '';
            customerEl.setAttribute('href', customerId ? '/app/pipeline/customers?customer=' + encodeURIComponent(customerId) : '#');
          }
          // Profile + building — form-parity data-popup attrs.
          var profileEl = bidPopup.querySelector('[data-popup="profileName"]');
          if (profileEl) profileEl.textContent = profileName || '';
          var buildingEl = bidPopup.querySelector('[data-popup="buildingName"]');
          if (buildingEl) buildingEl.textContent = buildingName || '';

          // Status — the form-value WRAPPER (data-popup="status-
          // pill") holds the form-parity gray pill, the inner
          // bid-card-status element gets the per-status class
          // and text. The shared infra's hydration only updates
          // the inner element (because data-entity-field="status"
          // is on the inner, not the wrapper). We need to update
          // the inner's CLASS too — that's not done by the shared
          // infra. The wrapper itself never changes class.
          var statusWrapper = bidPopup.querySelector('[data-popup="status-pill"]');
          if (statusWrapper) {
            var statusInner = statusWrapper.querySelector('.bid-card-status');
            if (statusInner) {
              statusInner.textContent = status;
              statusInner.setAttribute('class', 'bid-card-status bid-card-status-' + status);
            }
          }
          // Visits / month — data-popup="visitsPerMonth" matches
          // the form-parity field name. The shared infra hydrates
          // with the raw int ("5"); we format it ("5 / month" or
          // "1 (one-time)") for human display.
          var visitsEl = bidPopup.querySelector('[data-popup="visitsPerMonth"]');
          if (visitsEl) {
            visitsEl.textContent = visitsPerMonth === 1 ? '1 (one-time)' : visitsPerMonth + ' / month';
          }
          // PDF — form-value has valueClass="bid-pdf-missing"
          // (set by renderEntityFieldRow) on top of the
          // .form-value class. We swap bid-pdf-missing →
          // bid-pdf-ready when the PDF is generated. The text
          // is "Ready" / "Not generated" — clear, scannable,
          // and matches the dashboard / bids-list "PDF" badges.
          var pdfEl = bidPopup.querySelector('[data-popup="pdfStatus"]');
          if (pdfEl) {
            pdfEl.textContent = hasPdf ? 'Ready' : 'Not generated';
            pdfEl.setAttribute('class', 'form-value' + (hasPdf ? ' bid-pdf-ready' : ' bid-pdf-missing'));
          }
          // Per visit — data-popup="totalCents" (the card stores
          // the integer cents; we format as "$X.XX" with the
          // JFM monospace for right-alignment with the
          // line-item-count + monthly values below).
          var perVisitEl = bidPopup.querySelector('[data-popup="totalCents"]');
          if (perVisitEl) perVisitEl.textContent = fmtCents(totalCents);
          // Monthly — derived from totalCents * visitsPerMonth.
          // The card has no data-entity-monthlyCents attr (the
          // shared infra sets the form-value to ""), so the JS
          // computes + formats the value. Empty when the bid is
          // one-time (visitsPerMonth === 1) to keep the row
          // honest about the schedule.
          var monthlyEl = bidPopup.querySelector('[data-popup="monthlyCents"]');
          if (monthlyEl) {
            if (visitsPerMonth > 1) monthlyEl.textContent = fmtCents(totalCents * visitsPerMonth) + ' / month';
            else monthlyEl.textContent = '— (one-time)';
          }
          // Line items — form-parity data-popup="lineItemCount".
          // The shared infra hydrates with the raw int; we format
          // with a friendly count and the "0 — generate PDF is
          // disabled" hint when there are no line items yet
          // (the Generate PDF button is also disabled in that
          // case — the message is the form-level explanation
          // that the button hover-title also surfaces).
          var lineEl = bidPopup.querySelector('[data-popup="lineItemCount"]');
          if (lineEl) {
            lineEl.textContent = lineItemCount === 0
              ? '0 — generate PDF is disabled'
              : lineItemCount + (lineItemCount === 1 ? ' line item' : ' line items');
          }
          // H7d.10 (2026-08-16) — proposal-level tax breakdown in the
          // pricing sub-section. Hide both rows when the bid carries
          // no tax (historical bids + tax-exempt customers). Format
          // the tax rate the same way the PDF + portal do.
          var subEl = bidPopup.querySelector('[data-popup="subtotalCents"]');
          var taxEl = bidPopup.querySelector('[data-popup="taxCents"]');
          var subRow = subEl ? subEl.closest('[data-form-field]') : null;
          var taxRow = taxEl ? taxEl.closest('[data-form-field]') : null;
          if (subRow) subRow.style.display = taxCents > 0 ? '' : 'none';
          if (taxRow) taxRow.style.display = taxCents > 0 ? '' : 'none';
          if (subEl && taxCents > 0) subEl.textContent = fmtCents(subtotalCents);
          if (taxEl && taxCents > 0) {
            var pct = (taxRateBps / 100).toFixed(2).replace(/\.?0+$/, '') + '%';
            var taxLabelEl = taxRow ? taxRow.querySelector('.form-label') : null;
            if (taxLabelEl) taxLabelEl.textContent = 'Tax (' + pct + ')';
            taxEl.textContent = fmtCents(taxCents);
          }
          // Updated — form-footer-left text. Same as the
          // customer popup's "Customer since <month>" pattern.
          var updatedEl = bidPopup.querySelector('[data-popup="updated"]');
          if (updatedEl) {
            if (updatedAt) updatedEl.textContent = 'Updated ' + fmtDate(updatedAt) + ' · ' + fmtAge(updatedAt);
            else updatedEl.textContent = '';
          }

          var viewFullEl = bidPopup.querySelector('[data-popup="action-view-full"]');
          if (viewFullEl) viewFullEl.setAttribute('href', '/app/pipeline/bids/' + encodeURIComponent(bidId));

          var openBuilderEl = bidPopup.querySelector('[data-popup="action-open-builder"]');
          if (openBuilderEl) {
            if (status === 'draft') {
              openBuilderEl.hidden = false;
              openBuilderEl.setAttribute('href', '/app/pipeline/bids/new?from=' + encodeURIComponent(bidId));
            } else {
              openBuilderEl.hidden = true;
            }
          }
          var downloadEl = bidPopup.querySelector('[data-popup="action-download-pdf"]');
          if (downloadEl) {
            if (hasPdf) {
              downloadEl.hidden = false;
              downloadEl.setAttribute('href', '/api/bids/' + encodeURIComponent(bidId) + '/pdf');
            } else {
              downloadEl.hidden = true;
            }
          }

          // Action visibility — set hidden=true on every popup
          // action, then reveal the ones that apply to this
          // status. Same logic as the open path.
          var allActions = bidPopup.querySelectorAll('[data-action^="popup-"]');
          allActions.forEach(function (b) { b.hidden = true; b.disabled = false; b.removeAttribute('title'); });
          // Reset the create-invoice button: it can be replaced
          // by an "Open invoice →" link after success, so we
          // need to restore the original button before re-hiding.
          var ciBtn = bidPopup.querySelector('[data-action="popup-create-invoice"]');
          if (ciBtn && ciBtn.tagName === 'A') {
            // Was converted to a link after a previous
            // create-invoice success. Recreate the button so
            // the next won-status visit shows it again. This
            // is a defensive path — typically the popup is
            // closed before the bid flips back to won.
            var btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'btn btn-primary';
            btn.setAttribute('data-action', 'popup-create-invoice');
            btn.setAttribute('hidden', '');
            btn.textContent = 'Create invoice';
            ciBtn.parentNode.replaceChild(btn, ciBtn);
          }

          var genPdfBtn = bidPopup.querySelector('[data-action="popup-generate-pdf"]');
          if (genPdfBtn) {
            if (lineItemCount > 0) {
              genPdfBtn.hidden = false;
              genPdfBtn.textContent = hasPdf ? 'Regenerate PDF' : 'Generate PDF';
            } else {
              genPdfBtn.hidden = false;
              genPdfBtn.disabled = true;
              genPdfBtn.title = 'Add line items first';
            }
          }
          // M3.5 PR 1 (2026-08-19) — bid-state-aware popup matrix.
          // The previous default-visible-Duplicate + hasPdf-gated
          // Send-for-signature is gone. The new matrix is:
          //   draft  → Send to customer
          //   sent   → Resend
          //   viewed → Resend
          //   won    → Move to schedule (PR 2 — placeholder for now)
          //   lost   → no send (reopen as draft first)
          if (status === 'draft') {
            var sendBtn = bidPopup.querySelector('[data-action="popup-send-to-customer"]');
            if (sendBtn) sendBtn.hidden = false;
            var msBtn = bidPopup.querySelector('[data-action="popup-mark-sent"]');
            if (msBtn) msBtn.hidden = false;
            var delBtn = bidPopup.querySelector('[data-action="popup-delete"]');
            if (delBtn) delBtn.hidden = false;
          } else if (status === 'sent' || status === 'viewed') {
            var resendBtn = bidPopup.querySelector('[data-action="popup-resend"]');
            if (resendBtn) resendBtn.hidden = false;
            var mwBtn = bidPopup.querySelector('[data-action="popup-mark-won"]');
            if (mwBtn) mwBtn.hidden = false;
            var mlBtn = bidPopup.querySelector('[data-action="popup-mark-lost"]');
            if (mlBtn) mlBtn.hidden = false;
          } else if (status === 'won') {
            // M3.5 PR 2 (2026-08-19) — Move to schedule button on
            // won bids. The button opens an inline date/time/duration
            // form inside the popup; POST to /api/bids/:id/schedule
            // converts the prospect → customer + creates the contract
            // + creates the schedule entry. The popup closes on
            // success; the kanban card stays in 'won' but the
            // schedule page gains a new entry.
            var moveBtn = bidPopup.querySelector('[data-action="popup-move-to-schedule"]');
            if (moveBtn) moveBtn.hidden = false;
            var ciBtn2 = bidPopup.querySelector('[data-action="popup-create-invoice"]');
            if (ciBtn2) ciBtn2.hidden = false;
          } else if (status === 'lost') {
            var rdBtn = bidPopup.querySelector('[data-action="popup-reopen-draft"]');
            if (rdBtn) rdBtn.hidden = false;
          }
          if (hasPdf) {
            var shBtn = bidPopup.querySelector('[data-action="popup-create-share"]');
            if (shBtn) shBtn.hidden = false;
          }
        }

        // ----- View popup hydration (initial open) -----
        bidPopup.addEventListener('entity-popup-opened', function (ev) {
          if (!ev.detail || ev.detail.mode !== 'view') return;
          currentCard = ev.detail.card;
          rehydrateFromCard(currentCard);
        });

        // Load-time check: if the popup is already open (e.g.
        // ?bid=ID in the URL on initial render triggered an
        // auto-open in the shared infra's <script> block that
        // runs BEFORE this IIFE), re-hydrate now. Without this,
        // the URL auto-open path shows raw card attrs (raw
        // integer cents, raw epoch ms) instead of the formatted
        // display — the entity-popup-opened event already fired
        // before this listener attached. Same fix as the invoice
        // popup (app-invoices.ts) and the re-engagement bid popup
        // (app-reengagement.ts, was app-lost-bids.ts pre-v2 M1 PR2).
        if (!bidPopup.hidden) {
          var initialSp = new URLSearchParams(window.location.search);
          var initialId = initialSp.get('bid') || '';
          if (initialId) {
            var initialCard = document.querySelector('[data-entity-card="bid"][data-entity-id="' + initialId.replace(/"/g, '\\"') + '"]');
            if (initialCard) {
              currentCard = initialCard;
              rehydrateFromCard(currentCard);
            }
          }
        }

        // Stop the shared infra's click-to-edit from activating on
        // data-entity-field elements inside the bid popup. The bid
        // popup is display-only — no inline edit (the bid PATCH
        // endpoint refuses non-draft bids anyway, and the operator
        // edits via the detail page's Quick Edit panel). Without
        // this guard, clicking the customer name or any other
        // field with data-entity-field would replace it with an
        // input and try to PATCH /api/bids/:id on blur.
        bidPopup.addEventListener('click', function (ev) {
          var field = ev.target.closest('[data-entity-field]');
          if (field) ev.stopPropagation();
        }, true); // capture phase — runs before the document-level click-to-edit handler

        // ----- Action handlers -----
        // Every action now updates the local DOM (card data
        // attrs, card position, popup body) and re-hydrates the
        // popup. No reloads, no nav. The "View full bid →" and
        // "Open in builder" links are still real navigations —
        // they're explicit user choices to drill in.
        bidPopup.addEventListener('click', async function (e) {
          // Action buttons (the popup-action div).
          var btn = e.target.closest('[data-action^="popup-"]');
          if (!btn) return;
          // "Open invoice →" (and any other post-action link
          // that lives in the actions row) carries the
          // data-action attr but should be a plain link — let
          // the browser follow the href instead of re-running
          // the create-invoice action, which would 409 on the
          // second click.
          if (btn.tagName === 'A' && btn.hasAttribute('href')) return;
          var bidId = bidPopup.dataset.entityId;
          if (!bidId) return;
          var action = btn.getAttribute('data-action');
          var oldText = btn.textContent;
          var setBusy = function (label) { btn.disabled = true; btn.textContent = label || 'Working…'; };
          var reset = function () { btn.disabled = false; btn.textContent = oldText; };
          // For create-invoice, the button is sometimes replaced
          // by an <a> link after a successful create. Make sure
          // we can find the original button for re-hydration.
          var origButton = btn.tagName === 'BUTTON' ? btn : bidPopup.querySelector('[data-action="popup-create-invoice"]');

          try {
            // M3.5 PR 1 (2026-08-19) — Duplicate action handler removed.
            // The Duplicate button was rarely used; the bid
            // pipeline + bid list both have their own "+ New bid"
            // affordance. The /api/bids/:id/duplicate route still
            // exists for any future programmatic use (e.g. the
            // "renew this bid" follow-up from the contract page).

            if (action === 'popup-mark-sent' || action === 'popup-mark-won' || action === 'popup-mark-lost') {
              var nextStatus = action === 'popup-mark-sent' ? 'sent' : action === 'popup-mark-won' ? 'won' : 'lost';
              // v2 M1 PR2 (2026-08-14): the "Mark as lost" flow now
              // shows the reason picker dialog (6 reasons + Skip), per
              // V2-M1.md §10.0 Q3.2. The other transitions (mark-sent,
              // mark-won) keep the confirm() prompt.
              if (nextStatus === 'lost' && typeof window.openMarkAsLostDialog === 'function') {
                var triggerBtn2 = document.querySelector('[data-action="' + action + '"]');
                window.openMarkAsLostDialog(bidId, { button: triggerBtn2 });
                reset();
                return;
              }
              var confirmText = nextStatus === 'sent'
                ? 'Mark this bid as sent? The customer can now see the share link.'
                : 'Mark this bid as won? This is final — you can\u2019t undo in v1.';
              if (!confirm(confirmText)) { reset(); return; }
              setBusy('Working…');
              var r2 = await fetch('/api/bids/' + encodeURIComponent(bidId) + '/status', {
                method: 'PATCH', credentials: 'include', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ status: nextStatus })
              });
              var d2 = await r2.json().catch(function () { return {}; });
              if (r2.ok) {
                tidyToast('Marked as ' + nextStatus, 'success');
                if (currentCard) {
                  currentCard.setAttribute('data-entity-status', nextStatus);
                  // Update updatedAt so the "Updated" line
                  // reflects "just now".
                  currentCard.setAttribute('data-entity-updatedAt', String(Date.now()));
                  moveCardToColumn(currentCard, nextStatus);
                }
                // Re-hydrate the popup against the (possibly
                // detached) currentCard. For lost bids the
                // card is detached but the reference is still
                // valid — the popup stays open showing the
                // lost state with "Reopen as draft".
                rehydrateFromCard(currentCard);
                reset();
              } else { tidyToast(d2.message || d2.error || 'Status change failed', 'error'); reset(); }

            } else if (action === 'popup-reopen-draft') {
              if (!confirm('Reopen this lost bid as a draft? Line items and history are preserved — you can edit and re-send.')) { reset(); return; }
              setBusy('Reopening…');
              var r3 = await fetch('/api/bids/' + encodeURIComponent(bidId) + '/status', {
                method: 'PATCH', credentials: 'include', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ status: 'draft' })
              });
              var d3 = await r3.json().catch(function () { return {}; });
              if (r3.ok) {
                tidyToast('Reopened as draft', 'success');
                if (currentCard) {
                  currentCard.setAttribute('data-entity-status', 'draft');
                  currentCard.setAttribute('data-entity-updatedAt', String(Date.now()));
                  // Re-insert the card into the Drafts
                  // column. The card is currently detached
                  // (was removed when marked as lost); this
                  // brings it back without a server reload.
                  var draftCol = document.querySelector('.pipeline-col[data-status="draft"]');
                  if (draftCol) {
                    removeEmptyState(draftCol);
                    var cardsContainer = draftCol.querySelector('.pipeline-col-cards');
                    if (cardsContainer) {
                      cardsContainer.insertBefore(currentCard, cardsContainer.firstChild);
                    }
                    updateColumnDots(draftCol);
                  }
                }
                rehydrateFromCard(currentCard);
                reset();
              } else { tidyToast(d3.message || d3.error || 'Reopen failed', 'error'); reset(); }

            } else if (action === 'popup-generate-pdf') {
              setBusy('Rendering…');
              var r4 = await fetch('/api/bids/' + encodeURIComponent(bidId) + '/pdf', {
                method: 'POST', credentials: 'include', headers: { 'content-type': 'application/json' }, body: JSON.stringify({})
              });
              var d4 = await r4.json().catch(function () { return {}; });
              if (r4.ok) {
                tidyToast('PDF generated', 'success');
                // Open the PDF in a new tab so the operator
                // can preview / save. NOT a navigation of the
                // current page — the popup stays open.
                window.open('/api/bids/' + encodeURIComponent(bidId) + '/pdf', '_blank');
                if (currentCard) {
                  currentCard.setAttribute('data-entity-hasPdf', '1');
                  currentCard.setAttribute('data-entity-updatedAt', String(Date.now()));
                }
                rehydrateFromCard(currentCard);
                reset();
              } else { tidyToast(d4.message || d4.error || 'PDF generation failed', 'error'); reset(); }

            } else if (action === 'popup-create-share') {
              setBusy('Creating link…');
              var r5 = await fetch('/api/bids/' + encodeURIComponent(bidId) + '/share', {
                method: 'POST', credentials: 'include', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ expiresInDays: 30 })
              });
              var d5 = await r5.json().catch(function () { return {}; });
              if (r5.ok) {
                try { await navigator.clipboard.writeText(d5.shareUrl); } catch (err2) {}
                tidyToast('Share link copied to clipboard', 'success');
                reset();
                // The card doesn't change — share tokens are
                // separate from the bid row. Nothing to update
                // in the kanban.
              } else { tidyToast(d5.message || 'Share link failed', 'error'); reset(); }

            } else if (action === 'popup-send-to-customer' || action === 'popup-resend') {
              // M3.5 PR 1 (2026-08-19): wire the H8.3 /api/bids/:id/send
              // route to the bid popup. The route composes a bidSent
              // outbound_emails row + 303s to /app/outbound/confirm/:id
              // (Free/Solo) or /app/outbound/preview/:id (Pro+) based
              // on tier. The popup follows the 303 transparently
              // (the JS fetch follows redirects). The send button only
              // shows on drafts (PR 1 visibility matrix); the resend
              // button shows on sent + viewed. The route's status
              // guard accepts draft (flips to sent via the post-send
              // hook) + sent/viewed (no status flip, just a fresh
              // bidSent email).
              setBusy('Sending…');
              var r6 = await fetch('/api/bids/' + encodeURIComponent(bidId) + '/send', {
                method: 'POST', credentials: 'include',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({}),
                redirect: 'follow',
              });
              if (r6.redirected) {
                // The route 303'd to the H8.4 confirm/preview page.
                // The fetch followed the redirect; r6.url is the
                // confirm/preview URL. The popup closes + the
                // operator lands on the email-verification surface.
                window.location.href = r6.url;
                return;
              }
              if (r6.ok) {
                // 200 — the route returned a redirect hint? Actually
                // the route always returns 303 with a Location header
                // (per H8.3). If we got here, the browser followed it
                // but the response was a 200. Fall back to the toast.
                tidyToast('Bid sent', 'success');
                reset();
              } else {
                var d6 = await r6.json().catch(function () { return {}; });
                tidyToast(d6.message || 'Send failed', 'error');
                reset();
              }

            } else if (action === 'popup-move-to-schedule') {
              // M3.5 PR 2 (2026-08-19): Move to schedule. The
              // button is shown on won bids only (per the PR 1
              // visibility matrix). The popup renders an inline
              // date/time/duration form (see popup-move-to-schedule-form
              // markup in lib/bid-popup.ts). On submit, POST to
              // /api/bids/:id/schedule with the operator's chosen
              // start + end. The route:
              //   1. validates the bid is won
              //   2. converts prospect → customer (auto-creates
              //      the contract if PR4.4 cascade is wired)
              //   3. creates a schedule_entries row
              //   4. returns { scheduleEntryId, customerId, contractId }
              // The popup closes on success; the kanban card stays
              // in won but the schedule page gains a new entry.
              handleMoveToSchedule(bidId);

            } else if (action === 'popup-create-invoice') {
              setBusy('Creating…');
              var r7 = await fetch('/api/invoices/from-bid/' + encodeURIComponent(bidId), {
                method: 'POST', credentials: 'include', headers: { 'content-type': 'application/json' }, body: JSON.stringify({})
              });
              var d7 = await r7.json();
              if (r7.ok) {
                tidyToast('Draft invoice created', 'success');
                // Replace the "Create invoice" button with an
                // "Open invoice →" link. The user stays on the
                // pipeline; the link is there for when they
                // want to drill in. Hitting Create a second
                // time on the same won bid would 409, so this
                // also prevents double-creates.
                if (origButton && origButton.parentNode) {
                  var link = document.createElement('a');
                  link.className = 'btn btn-primary';
                  link.setAttribute('href', '/app/outbound/invoices/' + encodeURIComponent(d7.invoice.id));
                  link.setAttribute('data-action', 'popup-create-invoice');
                  link.textContent = 'Open invoice \u2192';
                  origButton.parentNode.replaceChild(link, origButton);
                }
              } else { tidyToast(d7.message || d7.error || 'Failed', 'error'); reset(); }

            } else if (action === 'popup-delete') {
              if (!confirm('Delete this bid? This cannot be undone.')) { reset(); return; }
              setBusy('Deleting…');
              var r8 = await fetch('/api/bids/' + encodeURIComponent(bidId), {
                method: 'DELETE', credentials: 'include', headers: { 'content-type': 'application/json' }, body: JSON.stringify({})
              });
              if (r8.ok) {
                tidyToast('Deleted', 'success');
                // Fade out + remove. closePopup() runs in the
                // setTimeout so the user sees the card leave
                // the kanban before the popup disappears.
                if (currentCard) {
                  var card = currentCard;
                  card.style.transition = 'opacity 200ms ease, transform 200ms ease';
                  card.style.opacity = '0';
                  card.style.transform = 'translateY(-4px)';
                  setTimeout(function () {
                    var col = card.closest('.pipeline-col');
                    if (card.parentNode) card.parentNode.removeChild(card);
                    if (col) {
                      updateColumnDots(col);
                      ensureEmptyState(col);
                    }
                  }, 220);
                }
                // Close the popup — the entity is gone, no
                // point keeping it open. The shared infra's
                // closePopup is exposed on the element.
                setTimeout(function () {
                  if (typeof bidPopup.closePopup === 'function') bidPopup.closePopup();
                  else bidPopup.hidden = true;
                }, 260);
                // currentCard is now detached; clear the ref
                // so a re-open starts clean.
                setTimeout(function () { currentCard = null; }, 300);
              } else {
                var d8 = await r8.json().catch(function () { return {}; });
                tidyToast(d8.message || 'Delete failed', 'error');
                reset();
              }
            }
          } catch (err) {
            tidyToast('Network error', 'error');
            reset();
          }
        });

        // M3.5 PR 2 (2026-08-19) — handleMoveToSchedule. The popup
        // renders an inline date/time/duration form on the won
        // status (the markup lives in lib/bid-popup.ts). The form
        // has inputs named startAt/date, startAt/time, endAt/date,
        // endAt/time, durationHours. We compute the startAt + endAt
        // epoch ms from the form values + post the form. The
        // default values are "today at 9 AM" + 2 hours (the spec
        // default for the move-to-schedule action).
        function handleMoveToSchedule(bidId) {
          // Locate the inline form inside the popup. The form was
          // rendered (or not) by the popup body — the visibility
          // matrix gates it on 'won' status. The form is
          // data-action="popup-move-to-schedule-form" (not the
          // button itself).
          var form = popup.querySelector('[data-action="popup-move-to-schedule-form"]');
          if (!form) {
            tidyToast('Schedule form not found', 'error');
            return;
          }
          // Compute startAt + endAt from the form fields. The form
          // uses datetime-local inputs (YYYY-MM-DDTHH:MM).
          function getField(name) {
            var el = form.querySelector('[data-entity-field="' + name + '"]');
            return el ? el.value : '';
          }
          var startStr = (getField('startAt') || '').trim();
          var endStr = (getField('endAt') || '').trim();
          if (!startStr || !endStr) {
            tidyToast('Pick a start and end time.', 'error');
            return;
          }
          var startAt = new Date(startStr).getTime();
          var endAt = new Date(endStr).getTime();
          if (!isFinite(startAt) || !isFinite(endAt)) {
            tidyToast('Invalid date format.', 'error');
            return;
          }
          if (endAt <= startAt) {
            tidyToast('End time must be after start time.', 'error');
            return;
          }
          // Disable the submit button while the request is in flight.
          var submitBtn = form.querySelector('[data-action="popup-move-to-schedule-submit"]');
          if (submitBtn) submitBtn.disabled = true;
          tidyToast('Scheduling…', 'info');
          fetch('/api/bids/' + encodeURIComponent(bidId) + '/schedule', {
            method: 'POST', credentials: 'include',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ startAt: startAt, endAt: endAt }),
          }).then(function (r) {
            if (submitBtn) submitBtn.disabled = false;
            if (!r.ok) {
              return r.text().then(function (t) {
                var msg;
                try { msg = JSON.parse(t).message || t; } catch (_) { msg = t; }
                tidyToast('Could not schedule: ' + msg, 'error');
              });
            }
            return r.json().then(function (data) {
              tidyToast('Moved to schedule', 'success');
              // Close the popup. The kanban card stays in 'won' —
              // the schedule entry now lives on the schedule page.
              // The operator can navigate to /app/customers/schedule
              // (or the new /app/schedule after PR 3) to see the
              // entry. No redirect — the popup just closes, the
              // operator stays on the pipeline.
              if (typeof bidPopup.closePopup === 'function') bidPopup.closePopup();
              else bidPopup.hidden = true;
              // The pipeline card is unchanged (status is still 'won').
              // We don't reload — the kanban card already reflects
              // 'won' and the schedule entry is independent of the
              // kanban view. The realtime event will fan out to
              // other open schedule views.
              if (currentCard) {
                currentCard.setAttribute('data-entity-updatedAt', String(Date.now()));
              }
            });
          }).catch(function (err) {
            if (submitBtn) submitBtn.disabled = false;
            tidyToast('Network error: ' + (err && err.message || 'unknown'), 'error');
          });
        }

        // v2 M2+ H5.3.1 (2026-08-17) — wire the IIFE-scoped
        // helpers to the window.__pipelineUpdate global. The
        // placeholders at the top of the IIFE (moveCardToColumn,
        // buildCardHtml, insertNewCard, etc.) get replaced
        // with the real functions now that they're defined.
        // The popup's local mutation handlers continue to use
        // the local function references; the global is a
        // lightweight IPC for the cross-IIFE SSE wire in
        // bidsRealtimeScript. Per DB-HARDEN.md §5.18.
        window.__pipelineUpdate.moveCardToColumn = moveCardToColumn;
        window.__pipelineUpdate.buildCardHtml = buildCardHtml;
        window.__pipelineUpdate.insertNewCard = insertNewCard;
        window.__pipelineUpdate.updateColumnDots = updateColumnDots;
        window.__pipelineUpdate.ensureEmptyState = ensureEmptyState;
        window.__pipelineUpdate.removeEmptyState = removeEmptyState;
      })();
    </script>
  `;

  const { orgs } = await loadUserOrgs(c, user);
  const activeOrgId = orgs.find((o) => o.isActive)?.id ?? orgs[0]?.id;
  const trial = activeOrgId ? await getTrialState(c, activeOrgId) : undefined;
  return c.html(
    renderShell({
      title: 'Pipeline · Tidy',
      body,
      env: 'signed-in',
      user,
      orgs: orgs as OrgSummary[],
      currentPath: c.req.path,
      trial,
    }),
    200,
    { 'Cache-Control': 'no-store' }
  );
});

export default appBidsPipeline;
