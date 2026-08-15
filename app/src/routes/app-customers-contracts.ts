/**
 * /app/customers/contracts — V3 Customers > Contracts (v2 M1 PR4, 2026-08-15).
 *
 * Per V2-M1.md §5.2 (locked 2026-08-14): a real contracts entity.
 * A contract is the work agreement that follows a won bid. This
 * page is a single-page directory with status-grouped sections
 * (Active / Expiring in 30d / Expired / Cancelled) — the
 * user-locked shape from the 2026-08-15 design call. The
 * "Expiring" group is a windowed view of "Active" (end_date <
 * now+30d), not a peer status.
 *
 * Page structure:
 *   - Page-head: eyebrow + h1 + sub + "+ New contract" CTA
 *   - 3-cell stats banner (Active / Expiring in 30d / Expired)
 *     — always visible regardless of filter
 *   - Filter pills (All / Active / Expiring / Expired / Cancelled)
 *     — narrows the visible status groups; default = All
 *   - 4 status-grouped sections (cream-section each, eyebrow label)
 *   - Per-contract card uses .overview-row primitives
 *
 * Tier gate: Pro+ (per V2-M1.md §0.5.8 + design doc §6.1: Solo 1 /
 * Pro 50 / Business 250 / Corporate 1000+). Solo + Free see the
 * upgrade stub.
 *
 * The contract detail popup is rendered inline at the bottom of
 * the page body (hidden by default; opened by clicking a contract
 * card). The popup follows the §5.1c form-parity pattern (720px
 * default, .entity-popup-card). The "Generate renewal proposal"
 * action calls POST /api/contracts/:id/renewal-proposal and
 * navigates to the new DRAFT bid.
 *
 * Subtab: `Contracts` in the Customers popup — was the stub
 * before PR4. The stub CSS classes (.contracts-stub-*) are GONE.
 * The new page renders real contracts from the `contracts` table
 * (migration 0040).
 */
import { Hono } from 'hono';
import { and, asc, desc, eq, isNotNull, lte, sql, isNull } from 'drizzle-orm';
import type { Env } from '../lib/env';
import { requireAuth, loadUserOrgs, getTrialState, hasTierAtLeast, type AppContext } from '../lib/auth-middleware';
import { escape, renderShell, type SessionUser } from '../lib/page';
import { getDb } from '../db/client';
import * as schema from '../db/schema';

const appCustomersContracts = new Hono<{ Bindings: Env; Variables: { user: SessionUser | null } }>();

// Sub-app middleware scoped to `/` (V3 convention, per IA-V3 §14.3).
appCustomersContracts.use('/', requireAuth);

function renderStatsBanner(stats: { active: number; expiring: number; expired: number }): string {
  return `<div class="cream-section" style="margin-bottom: 24px;">
    <div class="team-stats-grid" style="grid-template-columns: repeat(3, 1fr); gap: 16px;">
      <div class="team-stat-cell">
        <div class="team-stat-label">Active</div>
        <div class="team-stat-value" style="color: ${stats.active > 0 ? 'var(--success)' : 'var(--text-muted)'};">${escape(String(stats.active))}</div>
      </div>
      <div class="team-stat-cell">
        <div class="team-stat-label">Expiring in 30 days</div>
        <div class="team-stat-value" style="color: ${stats.expiring > 0 ? 'var(--amber)' : 'var(--text-muted)'};">${escape(String(stats.expiring))}</div>
      </div>
      <div class="team-stat-cell">
        <div class="team-stat-label">Expired</div>
        <div class="team-stat-value" style="color: ${stats.expired > 0 ? 'var(--danger)' : 'var(--text-muted)'};">${escape(String(stats.expired))}</div>
      </div>
    </div>
  </div>`;
}

/** Filter pill row. The active pill is highlighted; the rest are ghost-style links. */
function renderFilterPills(currentFilter: string, counts: Record<string, number>): string {
  const filters: Array<{ key: string; label: string }> = [
    { key: 'all', label: 'All' },
    { key: 'active', label: 'Active' },
    { key: 'expiring', label: 'Expiring in 30d' },
    { key: 'expired', label: 'Expired' },
    { key: 'cancelled', label: 'Cancelled' },
  ];
  const pills = filters.map((f) => {
    const isActive = f.key === currentFilter;
    const count = counts[f.key] ?? 0;
    const cls = isActive ? 'filter-pill active' : 'filter-pill';
    const href = f.key === 'all' ? '/app/customers/contracts' : `/app/customers/contracts?status=${f.key}`;
    return `<a class="${cls}" href="${href}">${escape(f.label)} <span class="filter-pill-count">${count}</span></a>`;
  }).join('');
  return `<div class="contracts-filter-pills">${pills}</div>`;
}

/** Format a date as "Aug 14, 2026" (no time). NULL → "open-ended" / "—". */
function fmtDate(d: Date | null): string {
  if (!d) return '—';
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return `${months[d.getMonth()]} ${d.getDate()}, ${d.getFullYear()}`;
}

/** Build a date-range string for the contract card. */
function fmtDateRange(start: Date | null, end: Date | null): string {
  if (!start && !end) return 'no dates set';
  if (start && !end) return `${fmtDate(start)} — open-ended`;
  if (!start && end) return `— — ${fmtDate(end)}`;
  return `${fmtDate(start)} — ${fmtDate(end)}`;
}

/** Days-to-expiry badge HTML. The color follows the .status-days-{7|30|90} convention. */
function daysBadge(daysToExpiry: number | null, status: string): string {
  if (status === 'cancelled') return `<span class="status-pill status-pill-cancelled">Cancelled</span>`;
  if (status === 'renewed') return `<span class="status-pill status-pill-renewed">Renewed</span>`;
  if (daysToExpiry === null) return `<span class="status-pill status-pill-active">Open-ended</span>`;
  if (daysToExpiry < 0) return `<span class="status-pill status-pill-expired">Expired</span>`;
  if (daysToExpiry <= 7) return `<span class="status-pill status-pill-days-7">${daysToExpiry}d left</span>`;
  if (daysToExpiry <= 30) return `<span class="status-pill status-pill-days-30">${daysToExpiry}d left</span>`;
  if (daysToExpiry <= 90) return `<span class="status-pill status-pill-days-90">${daysToExpiry}d left</span>`;
  return `<span class="status-pill status-pill-active">${daysToExpiry}d</span>`;
}

/** Render a single contract card (uses .overview-row primitives). */
function renderContractCard(c: {
  id: string;
  name: string;
  customerId: string;
  customerName: string | null;
  startDate: Date | null;
  endDate: Date | null;
  status: string;
  lineItemCount: number;
  daysToExpiry: number | null;
}): string {
  const customerLabel = c.customerName ? escape(c.customerName) : '<em>Unassigned</em>';
  const lineItemLabel = c.lineItemCount === 1 ? '1 line item' : `${c.lineItemCount} line items`;
  return `<a class="overview-row" href="#" data-contract-id="${escape(c.id)}" data-action="open-contract">
    <div class="overview-row-main">
      <div class="overview-row-title">${escape(c.name)}</div>
      <div class="overview-row-meta">${customerLabel} · ${escape(fmtDateRange(c.startDate, c.endDate))} · ${escape(lineItemLabel)}</div>
    </div>
    <div class="overview-row-time">${daysBadge(c.daysToExpiry, c.status)}</div>
  </a>`;
}

/** Render a single status group (eyebrow + list of contract cards, or empty state). */
function renderStatusGroup(
  label: string,
  contracts: Array<any>,
  emptyMessage: string
): string {
  if (contracts.length === 0) {
    return `<section class="contracts-status-group">
      <div class="eyebrow">${escape(label)}</div>
      <div class="contracts-status-empty">${escape(emptyMessage)}</div>
    </section>`;
  }
  const cards = contracts.map(renderContractCard).join('');
  return `<section class="contracts-status-group">
    <div class="eyebrow">${escape(label)}</div>
    <div class="overview-list">${cards}</div>
  </section>`;
}

/** The contract detail popup (inline; opened by JS). Uses .entity-popup-card (720px). */
function renderContractPopup(): string {
  return `<div class="entity-popup" id="contractPopup" data-entity-popup="contract" data-entity-query-param="contract" aria-hidden="true" role="dialog" aria-modal="true" aria-labelledby="contractPopupTitle" hidden>
    <div class="entity-popup-backdrop" data-entity-popup-close></div>
    <div class="entity-popup-card" role="document">
      <button class="entity-popup-close" type="button" data-entity-popup-close aria-label="Close">&times;</button>
      <div id="contractPopupBody">
        <div class="eyebrow">Contract</div>
        <h2 id="contractPopupTitle" style="margin: 4px 0 4px; font-family: 'Fraunces', Georgia, serif; font-size: 28px;">Loading…</h2>
        <div id="contractPopupMeta" class="page-sub" style="margin-bottom: 20px;">&nbsp;</div>
        <div id="contractPopupContent">Loading contract details…</div>
      </div>
    </div>
  </div>`;
}

appCustomersContracts.get('/', async (c) => {
  const user = c.get('user');
  if (!user) return c.redirect('/');

  const { orgs } = await loadUserOrgs(c, user);
  if (orgs.length === 0) return c.redirect('/app');
  const activeOrg = orgs.find((o) => o.isActive) ?? orgs[0]!;
  const orgId = activeOrg.id;
  const trial = await getTrialState(c, orgId);

  // Load the org's tier (ActiveOrg type doesn't carry it; the
  // organizations.tier column is the source of truth).
  const db = getDb(c.env.DB);
  const orgRow = await db
    .select({ tier: schema.organizations.tier })
    .from(schema.organizations)
    .where(eq(schema.organizations.id, orgId))
    .limit(1);
  const orgTier = (orgRow[0]?.tier ?? 'free') as 'free' | 'solo' | 'pro' | 'business' | 'corporate';

  // Tier gate — Pro+ unlocks Contracts. Solo + Free see the upgrade stub.
  if (!hasTierAtLeast(orgTier, 'pro')) {
    const upgradeBody = `<div class="shell" style="max-width: 720px; margin: 0 auto;">
      <div class="page-head" style="margin-bottom: 24px;">
        <div>
          <span class="eyebrow">Customers</span>
          <h1 style="margin-top:8px;">Contracts</h1>
          <p class="page-sub">Track every contract, every renewal, and stay ahead of the at-risk queue.</p>
        </div>
      </div>
    </div>` +
      require('../lib/upgrade-stub').renderUpgradeStub({
        featureName: 'Contracts',
        requiredTier: 'pro',
        pitch: 'Active contracts with start and end dates, renewal proposals, and an at-risk queue. Auto-created when a bid wins.',
      });
    return c.html(
      renderShell({
        title: 'Contracts · ' + activeOrg.name,
        body: upgradeBody,
        env: 'signed-in',
        user,
        currentPath: c.req.path,
        orgs,
        trial,
      }),
      200,
      { 'Cache-Control': 'no-store' }
    );
  }

  // ----- Read all contracts for this org (one query, joined to customers) -----
  const now = Date.now();
  const day = 24 * 60 * 60 * 1000;
  const thirtyDaysMs = 30 * day;

  const rows = await db
    .select({
      id: schema.contracts.id,
      name: schema.contracts.name,
      customerId: schema.contracts.customerId,
      customerName: schema.customers.name,
      startDate: schema.contracts.startDate,
      endDate: schema.contracts.endDate,
      status: schema.contracts.status,
      renewalFlag: schema.contracts.renewalFlag,
      lineItems: schema.contracts.lineItems,
    })
    .from(schema.contracts)
    .leftJoin(schema.customers, eq(schema.customers.id, schema.contracts.customerId))
    .where(eq(schema.contracts.orgId, orgId))
    .orderBy(asc(schema.contracts.status), desc(schema.contracts.endDate));

  // Annotate + bucket the rows.
  const annotated = rows.map((r) => {
    let daysToExpiry: number | null = null;
    if (r.endDate) {
      daysToExpiry = Math.floor((r.endDate.getTime() - now) / day);
    }
    const lineItemCount = r.lineItems ? JSON.parse(r.lineItems).length : 0;
    return { ...r, daysToExpiry, lineItemCount };
  });

  // ----- Compute stats for the banner (always full counts, regardless of filter) -----
  const stats = {
    active: annotated.filter((c) => c.status === 'active').length,
    expiring: annotated.filter((c) => c.status === 'active' && c.daysToExpiry !== null && c.daysToExpiry <= 30 && c.daysToExpiry >= 0).length,
    expired: annotated.filter((c) => c.status === 'expired' || (c.status === 'active' && c.daysToExpiry !== null && c.daysToExpiry < 0)).length,
  };

  // ----- Filter pill counts (also always full counts) -----
  const pillCounts: Record<string, number> = {
    all: annotated.length,
    active: stats.active,
    expiring: stats.expiring,
    expired: stats.expired,
    cancelled: annotated.filter((c) => c.status === 'cancelled').length,
  };

  // ----- Apply the active filter for the visible groups -----
  const currentFilter = c.req.query('status') ?? 'all';
  const visible = annotated.filter((c) => {
    if (currentFilter === 'all') return true;
    if (currentFilter === 'active') return c.status === 'active';
    if (currentFilter === 'expiring') {
      return c.status === 'active' && c.daysToExpiry !== null && c.daysToExpiry <= 30 && c.daysToExpiry >= 0;
    }
    if (currentFilter === 'expired') {
      return c.status === 'expired' || (c.status === 'active' && c.daysToExpiry !== null && c.daysToExpiry < 0);
    }
    if (currentFilter === 'cancelled') return c.status === 'cancelled';
    return true;
  });

  // ----- Split into 4 status groups (in display order) -----
  const groupActive = visible.filter((c) => c.status === 'active' && (c.daysToExpiry === null || c.daysToExpiry > 30));
  const groupExpiring = visible.filter((c) => c.status === 'active' && c.daysToExpiry !== null && c.daysToExpiry <= 30 && c.daysToExpiry >= 0);
  const groupExpired = visible.filter((c) => c.status === 'expired' || (c.status === 'active' && c.daysToExpiry !== null && c.daysToExpiry < 0));
  const groupCancelled = visible.filter((c) => c.status === 'cancelled');

  // ----- Build the body -----
  const statsBanner = renderStatsBanner(stats);
  const filterPills = renderFilterPills(currentFilter, pillCounts);

  const groupsHtml = (() => {
    if (annotated.length === 0) {
      return `<div class="cream-section" style="text-align: center; padding: 48px 24px;">
        <h2 style="font-family: 'Fraunces', Georgia, serif; margin: 0 0 8px;">No contracts yet</h2>
        <p class="page-sub" style="max-width: 480px; margin: 0 auto 24px;">When a bid moves to <code>won</code>, a contract is auto-created here. You can also create one manually below.</p>
        <button class="btn btn-primary" data-action="new-contract">+ New contract</button>
      </div>`;
    }
    const groups: string[] = [];
    if (groupActive.length > 0) groups.push(renderStatusGroup('Active', groupActive, 'No active contracts.'));
    if (groupExpiring.length > 0) groups.push(renderStatusGroup('Expiring in 30 days', groupExpiring, 'No contracts expiring in the next 30 days.'));
    if (groupExpired.length > 0) groups.push(renderStatusGroup('Expired', groupExpired, 'No expired contracts.'));
    if (groupCancelled.length > 0) groups.push(renderStatusGroup('Cancelled', groupCancelled, 'No cancelled contracts.'));
    if (groups.length === 0) {
      return `<div class="cream-section" style="text-align: center; padding: 32px 24px;">
        <p class="page-sub">No contracts match the <strong>${escape(currentFilter)}</strong> filter.</p>
        <a class="btn" href="/app/customers/contracts">Clear filter</a>
      </div>`;
    }
    return groups.join('');
  })();

  const body = `<div class="shell" style="max-width: 1100px; margin: 0 auto;">
    <div class="page-head" style="margin-bottom: 24px;">
      <div>
        <div class="eyebrow">Customers</div>
        <h1 style="margin-top:8px;">Contracts</h1>
        <p class="page-sub">Active and renewing contracts. Renewal generation. The at-risk queue (expiring in 30 days) is on top.</p>
      </div>
      <div class="action-bar">
        <button class="dash-empty-cta" data-action="new-contract">+ New contract</button>
      </div>
    </div>

    ${statsBanner}
    ${filterPills}
    ${groupsHtml}
    ${renderContractPopup()}

    <style>
      .contracts-filter-pills { display: flex; flex-wrap: wrap; gap: 8px; margin-bottom: 20px; }
      .filter-pill { display: inline-flex; align-items: center; gap: 6px; padding: 6px 14px; border-radius: 999px; font-family: 'Inter', system-ui, sans-serif; font-size: 13px; font-weight: 500; text-decoration: none; color: var(--text-muted); background: transparent; border: 1px solid rgba(0, 0, 0, 0.08); transition: background 150ms ease, color 150ms ease, border-color 150ms ease; }
      .filter-pill:hover { background: rgba(167, 139, 250, 0.08); color: var(--primary); border-color: rgba(167, 139, 250, 0.22); }
      .filter-pill.active { background: var(--primary); color: var(--on-primary); border-color: var(--primary); }
      .filter-pill.active .filter-pill-count { background: rgba(255, 255, 255, 0.22); color: var(--on-primary); }
      .filter-pill-count { font-family: ui-monospace, 'JetBrains Mono', monospace; font-size: 11px; padding: 1px 7px; border-radius: 999px; background: rgba(0, 0, 0, 0.06); color: var(--text-muted); }
      .contracts-status-group { margin-bottom: 28px; }
      .contracts-status-empty { padding: 16px 0; color: var(--text-muted); font-size: 13px; }
      .status-pill-days-7 { background: rgba(107, 158, 110, 0.18); color: #3D6440; }
      .status-pill-days-30 { background: rgba(232, 184, 71, 0.18); color: #7A5C0F; }
      .status-pill-days-90 { background: rgba(199, 90, 60, 0.18); color: #8E3A24; }
      .status-pill-active { background: rgba(107, 158, 110, 0.12); color: #3D6440; }
      .status-pill-cancelled { background: rgba(94, 84, 105, 0.14); color: #4a4458; }
      .status-pill-renewed { background: rgba(102, 51, 153, 0.12); color: var(--primary); }
      .status-pill-expired { background: rgba(199, 90, 60, 0.18); color: #8E3A24; }
    </style>

    <script>
      (function() {
        // Open contract detail popup on card click.
        document.addEventListener('click', async function(e) {
          const target = e.target;
          if (!(target instanceof Element)) return;
          const card = target.closest('[data-action="open-contract"]');
          if (!card) return;
          e.preventDefault();
          const id = card.getAttribute('data-contract-id');
          if (!id) return;
          await openContractPopup(id);
        });
        // New contract button.
        document.addEventListener('click', function(e) {
          const target = e.target;
          if (!(target instanceof Element)) return;
          const btn = target.closest('[data-action="new-contract"]');
          if (!btn) return;
          // For now, navigate to the customer list with ?new=1 — manual
          // contract creation lands in a follow-up. The /api/contracts
          // POST endpoint is in place for the popup to call.
          window.location.href = '/app/customers/list?new=1';
        });
        async function openContractPopup(id) {
          const popup = document.getElementById('contractPopup');
          if (!popup) return;
          // Show the popup shell immediately (loading state).
          popup.removeAttribute('hidden');
          popup.setAttribute('aria-hidden', 'false');
          // Fetch the contract + render.
          try {
            const res = await fetch('/api/contracts/' + encodeURIComponent(id), { credentials: 'same-origin' });
            if (!res.ok) {
              document.getElementById('contractPopupContent').textContent = 'Failed to load contract (HTTP ' + res.status + ').';
              return;
            }
            const data = await res.json();
            renderContractDetail(data.contract);
          } catch (err) {
            document.getElementById('contractPopupContent').textContent = 'Failed to load contract.';
          }
        }
        function renderContractDetail(c) {
          const titleEl = document.getElementById('contractPopupTitle');
          const metaEl = document.getElementById('contractPopupMeta');
          const contentEl = document.getElementById('contractPopupContent');
          if (titleEl) titleEl.textContent = c.name;
          if (metaEl) {
            const customer = c.customerName || 'Unassigned';
            const dates = (c.startDate ? fmtDate(new Date(c.startDate)) : '—') + ' — ' + (c.endDate ? fmtDate(new Date(c.endDate)) : 'open-ended');
            metaEl.textContent = customer + ' · ' + dates;
          }
          let lineItemsHtml = '';
          if (c.lineItemsParsed && c.lineItemsParsed.length > 0) {
            lineItemsHtml = '<div class="eyebrow" style="margin-top: 16px;">Line items</div>' +
              '<div class="contract-line-items">' +
              c.lineItemsParsed.map(function(li) {
                return '<div class="contract-line-item-row">' +
                  '<div><strong>' + escapeHtml(li.description) + '</strong>' + (li.task ? ' — ' + escapeHtml(li.task) : '') + '</div>' +
                  '<div class="contract-line-item-amount">$' + (li.totalCents / 100).toFixed(2) + '</div>' +
                '</div>';
              }).join('') +
              '</div>';
          } else {
            lineItemsHtml = '<div class="contract-line-items" style="padding: 12px 0; color: var(--text-muted);">No line items on this contract.</div>';
          }
          const renewalFlagChecked = c.renewalFlag ? 'checked' : '';
          const autoRenewChecked = c.autoRenew ? 'checked' : '';
          const isClosed = (c.status === 'cancelled' || c.status === 'renewed');
          contentEl.innerHTML =
            '<div class="form-section">' +
              '<div class="form-section-label">Name</div>' +
              '<input class="form-value" type="text" id="contractName" value="' + escapeAttr(c.name) + '" style="width: 100%; padding: 8px 12px; border: 1px solid rgba(0, 0, 0, 0.12); border-radius: 6px; font-family: inherit; font-size: 14px;" />' +
            '</div>' +
            '<div class="form-section">' +
              '<div class="form-section-label">Start date</div>' +
              '<input class="form-value" type="date" id="contractStartDate" value="' + (c.startDate ? new Date(c.startDate).toISOString().slice(0, 10) : '') + '" style="width: 100%; padding: 8px 12px; border: 1px solid rgba(0, 0, 0, 0.12); border-radius: 6px; font-family: inherit; font-size: 14px;" />' +
            '</div>' +
            '<div class="form-section">' +
              '<div class="form-section-label">End date (leave blank for open-ended)</div>' +
              '<input class="form-value" type="date" id="contractEndDate" value="' + (c.endDate ? new Date(c.endDate).toISOString().slice(0, 10) : '') + '" style="width: 100%; padding: 8px 12px; border: 1px solid rgba(0, 0, 0, 0.12); border-radius: 6px; font-family: inherit; font-size: 14px;" />' +
            '</div>' +
            '<div class="form-section">' +
              '<div class="form-section-label">Renewal flag</div>' +
              '<label style="display: inline-flex; align-items: center; gap: 8px; cursor: ' + (isClosed ? 'not-allowed' : 'pointer') + ';">' +
                '<input type="checkbox" id="contractRenewalFlag" ' + renewalFlagChecked + ' ' + (isClosed ? 'disabled' : '') + ' />' +
                '<span>Renew this contract when it expires</span>' +
              '</label>' +
            '</div>' +
            '<div class="form-section">' +
              '<div class="form-section-label">Auto-renew</div>' +
              '<label style="display: inline-flex; align-items: center; gap: 8px; cursor: ' + (isClosed ? 'not-allowed' : 'pointer') + ';">' +
                '<input type="checkbox" id="contractAutoRenew" ' + autoRenewChecked + ' ' + (isClosed ? 'disabled' : '') + ' />' +
                '<span>Renew automatically without manual approval</span>' +
              '</label>' +
            '</div>' +
            '<div class="form-section">' +
              '<div class="form-section-label">Notes</div>' +
              '<textarea id="contractNotes" rows="3" style="width: 100%; padding: 8px 12px; border: 1px solid rgba(0, 0, 0, 0.12); border-radius: 6px; font-family: inherit; font-size: 14px;">' + escapeHtml(c.notes || '') + '</textarea>' +
            '</div>' +
            lineItemsHtml +
            '<div class="form-section" style="margin-top: 24px; padding-top: 20px; border-top: 1px solid rgba(0, 0, 0, 0.08); display: flex; flex-wrap: wrap; gap: 8px; justify-content: flex-end;">' +
              (!isClosed ? '<button class="btn btn-cta" data-action="generate-renewal">Generate renewal proposal</button>' : '') +
              (!isClosed ? '<button class="btn" data-action="save-contract">Save</button>' : '') +
              (!isClosed ? '<button class="btn btn-alternate" data-action="cancel-contract">Cancel contract</button>' : '<span class="status-pill ' + (c.status === 'cancelled' ? 'status-pill-cancelled' : 'status-pill-renewed') + '">' + escapeHtml(c.status) + '</span>') +
            '</div>';
          // Wire up the action buttons.
          if (!isClosed) {
            const saveBtn = contentEl.querySelector('[data-action="save-contract"]');
            if (saveBtn) saveBtn.addEventListener('click', function() { saveContract(c.id); });
            const renewBtn = contentEl.querySelector('[data-action="generate-renewal"]');
            if (renewBtn) renewBtn.addEventListener('click', function() { generateRenewal(c.id, c.name); });
            const cancelBtn = contentEl.querySelector('[data-action="cancel-contract"]');
            if (cancelBtn) cancelBtn.addEventListener('click', function() { cancelContract(c.id); });
          }
        }
        function fmtDate(d) {
          const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
          return months[d.getMonth()] + ' ' + d.getDate() + ', ' + d.getFullYear();
        }
        function escapeHtml(s) {
          if (s == null) return '';
          return String(s).replace(/[&<>"']/g, function(c) {
            return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
          });
        }
        function escapeAttr(s) {
          return escapeHtml(s);
        }
        async function saveContract(id) {
          const name = document.getElementById('contractName').value;
          const startDateInput = document.getElementById('contractStartDate').value;
          const endDateInput = document.getElementById('contractEndDate').value;
          const renewalFlag = document.getElementById('contractRenewalFlag').checked;
          const autoRenew = document.getElementById('contractAutoRenew').checked;
          const notes = document.getElementById('contractNotes').value;
          const body = {
            name: name,
            startDate: startDateInput ? new Date(startDateInput).getTime() : null,
            endDate: endDateInput ? new Date(endDateInput).getTime() : null,
            renewalFlag: renewalFlag,
            autoRenew: autoRenew,
            notes: notes,
          };
          const res = await fetch('/api/contracts/' + encodeURIComponent(id), {
            method: 'PATCH',
            credentials: 'same-origin',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
          });
          if (!res.ok) {
            alert('Failed to save contract (HTTP ' + res.status + ').');
            return;
          }
          // Reload the page to reflect the changes (the page is server-rendered).
          window.location.href = window.location.pathname + window.location.search;
        }
        async function generateRenewal(id, name) {
          if (!confirm('Generate a renewal proposal for "' + name + '"? A DRAFT bid will be created from the contract\'s line items.')) return;
          const res = await fetch('/api/contracts/' + encodeURIComponent(id) + '/renewal-proposal', {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({}),
          });
          if (!res.ok) {
            const data = await res.json().catch(function() { return {}; });
            alert('Failed to generate renewal: ' + (data.message || ('HTTP ' + res.status)));
            return;
          }
          const data = await res.json();
          window.location.href = '/app/prospects/bids/' + encodeURIComponent(data.bidId);
        }
        async function cancelContract(id) {
          if (!confirm('Cancel this contract? The status will change to Cancelled and the contract moves to the Cancelled filter group.')) return;
          const res = await fetch('/api/contracts/' + encodeURIComponent(id), {
            method: 'DELETE',
            credentials: 'same-origin',
          });
          if (!res.ok) {
            alert('Failed to cancel contract (HTTP ' + res.status + ').');
            return;
          }
          window.location.href = window.location.pathname + window.location.search;
        }
        // Standard popup close behavior (matches entity-popup.ts).
        document.addEventListener('click', function(e) {
          const target = e.target;
          if (!(target instanceof Element)) return;
          const closer = target.closest('[data-entity-popup-close]');
          if (!closer) return;
          const popup = closer.closest('.entity-popup');
          if (!popup) return;
          popup.setAttribute('hidden', '');
          popup.setAttribute('aria-hidden', 'true');
        });
        document.addEventListener('keydown', function(e) {
          if (e.key === 'Escape') {
            document.querySelectorAll('.entity-popup:not([hidden])').forEach(function(p) {
              p.setAttribute('hidden', '');
              p.setAttribute('aria-hidden', 'true');
            });
          }
        });
      })();
    </script>
  </div>`;

  return c.html(
    renderShell({
      title: 'Contracts · ' + activeOrg.name,
      body,
      env: 'signed-in',
      user,
      currentPath: c.req.path,
      orgs,
      trial,
    }),
    200,
    { 'Cache-Control': 'no-store' }
  );
});

export default appCustomersContracts;
