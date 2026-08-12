/**
 * /app/prospects — Prospect list + create + convert.
 *
 * Server-rendered HTML. List of prospects (leads) with status filter
 * pills. The "+ New prospect" button shows an inline create form. Each
 * row has a "Convert to customer" button that posts to /api/prospects/:id/convert
 * and redirects to the new customer's row.
 *
 * v0.8 (week 8): first cut of the prospect pipeline. No kanban yet —
 * the dataset is small and a list with status filters is the right v1
 * shape. Kanban can land when we have 50+ prospects per org and the
 * filter-by-status approach stops being the fastest way to see "what's
 * stuck in 'contacted'".
 *
 * Per-row status transitions: click the status pill to open a small
 * dropdown with the allowedNext transitions. Picks POST to
 * /api/prospects/:id (PATCH status).
 */
import { Hono } from 'hono';
import { and, asc, desc, eq, like, or } from 'drizzle-orm';
import { getDb } from '../db/client';
import { createAuth } from '../lib/auth';
import * as schema from '../db/schema';
import type { Env } from '../lib/env';
import { loadUserOrgs, getTrialState } from '../lib/auth-middleware';
import { escape, renderShell, APP_TOPNAV, type SessionUser, type OrgSummary } from '../lib/page';
import { readListParams, searchForm, buildHref, sortDropdown as sharedSortDropdown } from '../lib/list';
import { PROSPECT_STATUS_TRANSITIONS, type ProspectStatus } from './prospects';
import { renderEntityPopup, entityPopupScript, entityPopupCss, type EntityPopupConfig } from '../lib/entity-popup';

const appProspects = new Hono<{
  Bindings: Env;
  Variables: { user: SessionUser | null };
}>();

appProspects.use('*', async (c, next) => {
  try {
    const ba = createAuth(c.env);
    const session = await ba.api.getSession({ headers: c.req.raw.headers });
    c.set('user', (session?.user as SessionUser) ?? null);
  } catch {
    c.set('user', null);
  }
  await next();
});

const PROSPECT_SORT_OPTIONS = [
  { value: 'updated-desc', label: 'Recently updated' },
  { value: 'updated-asc', label: 'Least recently updated' },
  { value: 'created-desc', label: 'Newest first' },
  { value: 'created-asc', label: 'Oldest first' },
  { value: 'name-asc', label: 'Name A–Z' },
  { value: 'name-desc', label: 'Name Z–A' },
  { value: 'status-asc', label: 'Status (A–Z)' },
] as const;
const PROSPECT_SORT_DEFAULT = 'updated-desc';

function sortDropdown(qs: URLSearchParams, base: string): string {
  return sharedSortDropdown(qs, base, PROSPECT_SORT_OPTIONS, PROSPECT_SORT_DEFAULT);
}

const PROSPECT_STATUSES: ProspectStatus[] = ['new', 'contacted', 'quoted', 'won', 'lost'];

const SOURCE_LABELS: Record<string, string> = {
  web_form: 'Web form',
  referral: 'Referral',
  manual: 'Manual',
  import: 'Import',
};

function formatDate(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (isNaN(d.getTime())) return '—';
  return d.toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' });
}

appProspects.get('/', async (c) => {
  const user = c.get('user');
  if (!user) return c.redirect('/app');

  const db = getDb(c.env.DB);
  const { orgs: userOrgs } = await loadUserOrgs(c, user);
  if (userOrgs.length === 0) return c.redirect('/app');
  const orgId = userOrgs.find((o) => o.isActive)?.id ?? userOrgs[0]!.id;

  const qs = new URL(c.req.url).searchParams;
  const status = qs.get('status');
  const validStatus = status && (PROSPECT_STATUSES as string[]).includes(status)
    ? (status as ProspectStatus)
    : null;
  const { q, sort, dir } = readListParams(qs, ['name', 'status', 'source', 'contact', 'updated'] as const, ['updated', 'desc'] as const);

  const filters = [eq(schema.prospects.orgId, orgId)];
  if (validStatus) filters.push(eq(schema.prospects.status, validStatus));
  if (q) {
    // Search across every visible text column — name + the contact
    // fields + notes. The search input lives in the same card as the
    // table, and operators expect the box to match anything they can
    // see in the row.
    filters.push(
      or(
        like(schema.prospects.name, `%${q}%`),
        like(schema.prospects.contactName, `%${q}%`),
        like(schema.prospects.contactEmail, `%${q}%`),
        like(schema.prospects.contactPhone, `%${q}%`),
        like(schema.prospects.notes, `%${q}%`),
      )!
    );
  }

  const sortCol =
    sort === 'name' ? schema.prospects.name :
    sort === 'status' ? schema.prospects.status :
    sort === 'source' ? schema.prospects.source :
    sort === 'contact' ? schema.prospects.contactName :
    schema.prospects.updatedAt;
  const order = dir === 'asc' ? asc(sortCol) : desc(sortCol);

  const prospectRows = await db
    .select()
    .from(schema.prospects)
    .where(and(...filters))
    .orderBy(order)
    .limit(200);

  // Fetch the most recent bid per prospect (org-scoped). We do this
  // in one query for the whole org and bucket in memory — cheaper than
  // running N+1 queries for the popup's "Latest bid" callout. The
  // resulting Map is keyed by prospectId and points to the bid with
  // the highest updatedAt for that prospect.
  //
  // The popup uses this to surface "Last bid: Lost · $1,250 · 4mo
  // ago → open" without the operator having to navigate away — that's
  // the high-leverage re-engage surface.
  const bidRows = await db
    .select({
      id: schema.bids.id,
      prospectId: schema.bids.prospectId,
      status: schema.bids.status,
      totalCents: schema.bids.totalCents,
      visitsPerMonth: schema.bids.visitsPerMonth,
      updatedAt: schema.bids.updatedAt,
    })
    .from(schema.bids)
    .where(eq(schema.bids.orgId, orgId))
    .orderBy(desc(schema.bids.updatedAt))
    .limit(500);

  const latestBidByProspectId: Record<string, { id: string; status: string; totalCents: number; visitsPerMonth: number; updatedAt: number | string }> = {};
  for (const b of bidRows) {
    if (!b.prospectId) continue;
    if (latestBidByProspectId[b.prospectId]) continue; // already have the newest
    latestBidByProspectId[b.prospectId] = {
      id: b.id,
      status: b.status,
      totalCents: b.totalCents,
      visitsPerMonth: b.visitsPerMonth,
      updatedAt: b.updatedAt instanceof Date ? b.updatedAt.getTime() : Number(b.updatedAt),
    };
  }

  const showCreate = c.req.query('new') === '1';
  // NAV-RESTRUCTURE PR 3 (2026-08-11) — the inline create form is
  // gone. The popup's create mode (rendered by renderEntityPopup
  // below) handles the same flow. The page no longer renders a
  // separate form in the body when ?new=1; the shared popup opens
  // instead, with the form inside it.
  // showCreate is preserved as a no-op for the current request
  // (the popup's JS reads ?new=1 from the URL via the same query
  // param name and opens the popup's create mode).
  void showCreate;

  const filterLinks = [
    `<a href="${buildHref('/app/prospects', qs, { status: null })}"${validStatus === null ? ' class="active"' : ''}>All</a>`,
    ...PROSPECT_STATUSES.map(
      (s) => `<a href="${buildHref('/app/prospects', qs, { status: s })}"${validStatus === s ? ' class="active"' : ''}>${s.charAt(0).toUpperCase() + s.slice(1)}</a>`
    ),
  ].join('');

  // The list lives in a card with status filter + search at the top
  // so the filters feel like properties of the table, not separate
  // sections. Same pattern as /app/team.
  const tableBody = prospectRows.length === 0
    ? `<div class="cream-card-sm" style="margin-bottom:16px;">
        <div class="filter-bar">
          <h2 style="margin:0;font-size:18px;">All prospects <span class="muted">(0)</span></h2>
          <div class="filter-group">
            <span class="eyebrow">Filter</span>
            ${filterLinks}
          </div>
          ${sortDropdown(qs, '/app/prospects')}
          ${searchForm(qs, '/app/prospects', { placeholder: 'Search name, contact, notes…' })}
        </div>
      </div>
      <div class="table-empty">
        <h2 style="margin:0 0 8px;font-size:20px;">${validStatus ? `No ${validStatus} prospects.` : 'No prospects yet'}</h2>
        <p style="margin:0 0 20px;">${validStatus ? 'Try a different status or add a new prospect.' : 'Add your first lead to start the pipeline.'}</p>
      </div>`
    : `<div class="cream-card-sm" style="margin-bottom:16px;">
        <div class="filter-bar">
          <h2 style="margin:0;font-size:18px;">All prospects <span class="muted">(${prospectRows.length})</span></h2>
          <div class="filter-group">
            <span class="eyebrow">Filter</span>
            ${filterLinks}
          </div>
          ${sortDropdown(qs, '/app/prospects')}
          ${searchForm(qs, '/app/prospects', { placeholder: 'Search name, contact, notes…' })}
        </div>
        <ul class="prospect-list" id="prospect-list" aria-label="Prospects">
          ${prospectRows.map((p) => {
            const allowedNext = PROSPECT_STATUS_TRANSITIONS[p.status as ProspectStatus] ?? [];
            const dropdownId = `pdrop-${escape(p.id)}`;
            const initial = (p.name || '?').trim().charAt(0).toUpperCase();
            const statusLabel = p.status.charAt(0).toUpperCase() + p.status.slice(1);
            const contactLine = p.contactEmail
              ? escape(p.contactEmail)
              : (p.contactPhone ? escape(p.contactPhone) : (p.contactName ? escape(p.contactName) : '—'));
            const latestBid = latestBidByProspectId[p.id];
            // Encode the latest-bid as data attrs on the card so the
            // popup can render the "Last bid" callout without a
            // separate fetch. Empty strings = no bids. The popup's JS
            // treats empty data-prospect-latest-bid-id as "hide the
            // callout."
            return `
            <li class="prospect-card" data-entity-card="prospect" data-entity-id="${escape(p.id)}" data-prospect-id="${escape(p.id)}"
                data-entity-name="${escape(p.name)}"
                data-entity-contact-name="${escape(p.contactName || '')}"
                data-entity-email="${escape(p.contactEmail || '')}"
                data-entity-phone="${escape(p.contactPhone || '')}"
                data-entity-status="${escape(p.status)}"
                data-entity-source="${escape(p.source)}"
                data-entity-notes="${escape(p.notes || '')}"
                data-entity-updated="${escape(formatDate(p.updatedAt instanceof Date ? p.updatedAt.toISOString() : p.updatedAt))}"
                data-prospect-latest-bid-id="${escape(latestBid?.id ?? '')}"
                data-prospect-latest-bid-status="${escape(latestBid?.status ?? '')}"
                data-prospect-latest-bid-amount="${latestBid ? latestBid.totalCents : ''}"
                data-prospect-latest-bid-updated="${latestBid ? latestBid.updatedAt : ''}">
              <span class="prospect-avatar" aria-hidden="true">${escape(initial)}</span>
              <div class="prospect-info">
                <div class="prospect-name">${escape(p.name)}</div>
                <div class="prospect-contact">${contactLine}</div>
              </div>
              <div style="position:relative;display:inline-block;" data-status-wrap>
                <button class="prospect-status-pill prospect-status-${escape(p.status)}" data-action="open-status-menu" data-entity-stop aria-haspopup="menu" aria-expanded="false">${escape(statusLabel)}</button>
                ${allowedNext.length > 0 ? `
                  <div class="status-menu" data-status-menu id="${dropdownId}" hidden role="menu">
                    ${allowedNext.map((next) => `<button type="button" class="status-menu-item" data-action="transition-status" data-next="${next}">${SOURCE_LABELS[next] ?? next}</button>`).join('')}
                  </div>
                ` : ''}
              </div>
              <div class="prospect-actions" data-entity-stop>
                <button type="button" class="prospect-action" data-action="convert" aria-label="Convert ${escape(p.name)} to customer"${p.status === 'won' || p.status === 'lost' ? ' disabled title="Re-engage or move to new first"' : ''}>Convert</button>
                <button type="button" class="prospect-action prospect-action-danger" data-action="delete" aria-label="Delete ${escape(p.name)}">×</button>
              </div>
              <button type="button" class="prospect-card-link" data-entity-stop aria-label="View ${escape(p.name)}"></button>
            </li>`;
          }).join('')}
        </ul>`;

  const body = `
    <div class="shell">
      <div class="page-head">
        <div>
          <span class="eyebrow">${prospectRows.length} ${prospectRows.length === 1 ? 'prospect' : 'prospects'}</span>
          <h1>Prospects</h1>
          <p class="page-sub">Leads in the pipeline. Convert to a customer when you close the deal.</p>
        </div>
        <a class="btn btn-primary" href="#" data-entity-new="prospect">+ New prospect</a>
      </div>

      ${tableBody}
    </div>

    <style>
      .status-menu {
        position: absolute;
        top: calc(100% + 4px);
        left: 0;
        min-width: 140px;
        background: var(--ink-2);
        border: 1px solid var(--rule-strong);
        border-radius: 8px;
        padding: 4px;
        z-index: 50;
        box-shadow: 0 8px 24px rgba(0, 0, 0, 0.5);
      }
      .status-menu-item {
        display: block; width: 100%;
        padding: 7px 10px;
        background: transparent;
        border: 0;
        text-align: left;
        color: var(--paper-2);
        font-size: 13px;
        border-radius: 4px;
        cursor: pointer;
        font-family: inherit;
      }
      .status-menu-item:hover { background: var(--rule); color: var(--paper); }
    </style>

    <script>
      (function () {
        function escape(s) { return String(s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }

        var form = document.getElementById('prospect-create-form');
        if (form) {
          form.addEventListener('submit', async function (e) {
            e.preventDefault();
            var submitBtn = form.querySelector('button[type="submit"]');
            submitBtn.disabled = true;
            submitBtn.textContent = 'Adding…';
            var body = {};
            form.querySelectorAll('input, textarea, select').forEach(function (i) {
              if (i.name && i.value) body[i.name] = i.value;
            });
            try {
              var res = await fetch('/api/prospects', {
                method: 'POST',
                credentials: 'include',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify(body)
              });
              var data = await res.json();
              if (res.ok) {
                tidyToast('Prospect added', 'success');
                setTimeout(function () { window.location.href = '/app/prospects'; }, 400);
              } else {
                tidyToast(data.message || data.error || 'Failed', 'error');
                submitBtn.disabled = false;
                submitBtn.textContent = 'Add prospect';
              }
            } catch (err) {
              tidyToast('Network error', 'error');
              submitBtn.disabled = false;
              submitBtn.textContent = 'Add prospect';
            }
          });
        }

        // Status dropdown open/close.
        document.addEventListener('click', function (ev) {
          var openBtn = ev.target.closest('[data-action="open-status-menu"]');
          if (openBtn) {
            ev.stopPropagation();
            var wrap = openBtn.closest('[data-status-wrap]');
            var menu = wrap && wrap.querySelector('[data-status-menu]');
            if (!menu) return;
            // Close all other menus first.
            document.querySelectorAll('[data-status-menu]').forEach(function (m) { if (m !== menu) m.hidden = true; });
            menu.hidden = !menu.hidden;
            return;
          }
          // Click outside closes all.
          document.querySelectorAll('[data-status-menu]').forEach(function (m) { m.hidden = true; });
        });

        // Status transition pick.
        document.addEventListener('click', async function (ev) {
          var item = ev.target.closest('[data-action="transition-status"]');
          if (!item) return;
          var row = item.closest('tr[data-prospect-id]');
          if (!row) return;
          var id = row.getAttribute('data-prospect-id');
          var next = item.getAttribute('data-next');
          if (!id || !next) return;
          item.disabled = true;
          try {
            var res = await fetch('/api/prospects/' + id, {
              method: 'PATCH',
              credentials: 'include',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ status: next })
            });
            var data = await res.json().catch(function () { return {}; });
            if (res.ok) {
              tidyToast('Status updated to ' + next, 'success');
              setTimeout(function () { window.location.reload(); }, 300);
            } else {
              tidyToast(data.message || data.error || 'Failed', 'error');
              item.disabled = false;
            }
          } catch (err) {
            tidyToast('Network error', 'error');
            item.disabled = false;
          }
        });

        // Convert to customer.
        document.addEventListener('click', async function (ev) {
          var btn = ev.target.closest('[data-action="convert"]');
          if (!btn) return;
          var row = btn.closest('tr[data-prospect-id]');
          if (!row) return;
          var id = row.getAttribute('data-prospect-id');
          if (!id) return;
          if (!confirm('Convert this prospect to a customer? This will mark the prospect as Won and create a customer record.')) return;
          btn.disabled = true;
          var oldText = btn.textContent;
          btn.textContent = 'Converting…';
          try {
            var res = await fetch('/api/prospects/' + id + '/convert', {
              method: 'POST',
              credentials: 'include',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({})
            });
            var data = await res.json();
            if (res.ok) {
              tidyToast('Converted to customer', 'success');
              setTimeout(function () { window.location.href = '/app/customers'; }, 500);
            } else {
              tidyToast(data.message || data.error || 'Failed', 'error');
              btn.disabled = false;
              btn.textContent = oldText;
            }
          } catch (err) {
            tidyToast('Network error', 'error');
            btn.disabled = false;
            btn.textContent = oldText;
          }
        });

        // Delete.
        document.addEventListener('click', async function (ev) {
          var btn = ev.target.closest('[data-action="delete"]');
          if (!btn) return;
          var row = btn.closest('tr[data-prospect-id]');
          if (!row) return;
          var id = row.getAttribute('data-prospect-id');
          if (!id) return;
          if (!confirm('Delete this prospect?')) return;
          btn.disabled = true;
          try {
            var res = await fetch('/api/prospects/' + id, { method: 'DELETE', credentials: 'include', headers: { 'content-type': 'application/json' }, body: JSON.stringify({}) });
            if (res.ok) {
              tidyToast('Deleted', 'success');
              setTimeout(function () { window.location.reload(); }, 400);
            } else {
              var data = await res.json().catch(function () { return {}; });
              tidyToast(data.message || 'Failed', 'error');
              btn.disabled = false;
            }
          } catch (err) {
            tidyToast('Network error', 'error');
            btn.disabled = false;
          }
        });
      })();
    </script>

    <div class="prospect-popup-wrap">${renderEntityPopup({
      entityName: 'prospect',
      queryParam: 'prospect',
      apiPrefix: '/api/prospects',
      supportsCreate: true,
      renderBody: ({ mode, entity }) => {
        if (mode === 'create') {
          return `
            <form class="entity-popup-create-form" id="prospect-create-form" data-entity-popup-form>
              <h2 id="entityPopup_prospectTitle" class="entity-popup-create-title">New prospect</h2>
              <div class="profile-grid">
                <div class="field">
                  <label>Company / prospect name *</label>
                  <input type="text" name="name" required maxlength="200" placeholder="e.g. Tower Office Group" autofocus />
                </div>
                <div class="field">
                  <label>Source</label>
                  <select name="source">
                    <option value="manual" selected>Manual</option>
                    <option value="web_form">Web form</option>
                    <option value="referral">Referral</option>
                    <option value="import">Import</option>
                  </select>
                </div>
                <div class="field">
                  <label>Contact name</label>
                  <input type="text" name="contactName" maxlength="200" />
                </div>
                <div class="field">
                  <label>Contact email</label>
                  <input type="email" name="contactEmail" maxlength="200" />
                </div>
                <div class="field">
                  <label>Contact phone</label>
                  <input type="text" name="contactPhone" maxlength="50" />
                </div>
              </div>
              <div class="field">
                <label>Notes</label>
                <textarea name="notes" rows="3" maxlength="2000" placeholder="Internal notes (e.g. source, follow-up dates)"></textarea>
              </div>
              <div class="entity-popup-create-actions">
                <button type="submit" class="btn btn-primary">Add prospect</button>
                <button type="button" class="btn btn-ghost" data-entity-popup-close>Cancel</button>
              </div>
            </form>
          `;
        }
        // View mode — bespoke body with the existing structure (header,
        // contact, status, notes, latest-bid callout, actions). The
        // simple text fields use data-entity-field so the shared
        // script hydrates them from the source card's data-entity-*
        // attrs; the bespoke fields (avatar, status pill, latest-bid
        // callout) are populated by the page's own script block
        // below using the source card's data-prospect-latest-bid-*
        // attrs.
        return `
          <div class="prospect-popup-header">
            <span class="prospect-popup-avatar" data-popup="avatar" aria-hidden="true"></span>
            <h2 class="prospect-popup-name" id="entityPopup_prospectTitle" data-entity-field="name" data-popup="name"></h2>
            <span class="prospect-popup-status" data-popup="status"></span>
          </div>
          <div class="entity-popup-field prospect-popup-contact-name">
            <span class="entity-popup-field-label">Contact</span>
            <span class="entity-popup-field-value" data-entity-field="contact-name" data-popup="contact-name"></span>
          </div>
          <div class="entity-popup-field prospect-popup-line">
            <span class="entity-popup-field-label">Email</span>
            <span class="entity-popup-field-value" data-entity-field="email" data-popup="email"></span>
          </div>
          <div class="entity-popup-field prospect-popup-line">
            <span class="entity-popup-field-label">Phone</span>
            <span class="entity-popup-field-value" data-entity-field="phone" data-popup="phone"></span>
          </div>
          <div class="entity-popup-field prospect-popup-line">
            <span class="entity-popup-field-label">Source</span>
            <span class="entity-popup-field-value" data-entity-field="source" data-popup="source"></span>
          </div>
          <div class="entity-popup-field prospect-popup-notes-wrap">
            <span class="entity-popup-field-label">Notes</span>
            <span class="entity-popup-field-value" data-entity-field="notes" data-popup="notes"></span>
          </div>
          <div class="prospect-popup-latest-bid" data-popup="latest-bid" hidden>
            <span class="prospect-popup-latest-bid-label">Latest bid</span>
            <span class="prospect-popup-latest-bid-status" data-popup="latest-bid-status"></span>
            <span class="prospect-popup-latest-bid-amount" data-popup="latest-bid-amount"></span>
            <span class="prospect-popup-latest-bid-date" data-popup="latest-bid-date"></span>
            <a class="prospect-popup-latest-bid-link" data-popup="latest-bid-link" href="#">Open →</a>
          </div>
          <div class="prospect-popup-updated" data-popup="updated"></div>
        `;
      },
      renderActions: ({ mode }) => {
        if (mode === 'create') return '';
        // View-mode actions: Convert to customer + Re-engage. Both
        // delegate to the page's existing handlers (data-action).
        return `
          <button class="prospect-popup-action" type="button" data-action="popup-convert">Convert to customer</button>
          <button class="prospect-popup-action prospect-popup-action-primary" type="button" data-action="popup-reengage">Re-engage</button>
        `;
      },
    } satisfies EntityPopupConfig)}</div>

    <script>
      (function () {
        // NAV-RESTRUCTURE PR 3 (2026-08-11) — the popup open/close
        // is handled by the shared entity-popup infra (see
        // entity-popup.ts). The shared script also handles the
        // basic inline edit (click [data-entity-field] -> input ->
        // blur -> PATCH). The page still owns the bespoke bits:
        // the avatar (initial of name), the status pill, the
        // latest-bid callout, the re-engage + convert actions, the
        // create form submit, and the list-row status transition /
        // convert / delete.
        var popup = document.getElementById('entityPopup_prospect');
        if (!popup) return;

        // ----- Bespoke view-mode hydration -----
        // The shared infra populates the [data-entity-field] spans
        // (name, contact-name, email, phone, source, notes) from
        // the source card's data-entity-* attrs. We handle the
        // bespoke fields here: avatar initial, status pill (color
        // + label), latest-bid callout, updated line, action
        // visibility. We also hide empty rows so the popup stays
        // clean when a field is empty.
        popup.addEventListener('entity-popup-opened', function (ev) {
          if (!ev.detail || ev.detail.mode !== 'view') return;
          var card = ev.detail.card;
          var status = card.getAttribute('data-entity-status') || '';
          var latestBidId = card.getAttribute('data-prospect-latest-bid-id') || '';
          var latestBidStatus = card.getAttribute('data-prospect-latest-bid-status') || '';
          var latestBidAmountCents = card.getAttribute('data-prospect-latest-bid-amount') || '';
          var latestBidUpdated = card.getAttribute('data-prospect-latest-bid-updated') || '';
          var updated = card.getAttribute('data-entity-updated') || '';
          var name = card.getAttribute('data-entity-name') || '';

          var avatar = popup.querySelector('[data-popup="avatar"]');
          if (avatar) avatar.textContent = (name || '?').trim().charAt(0).toUpperCase();

          var statusEl = popup.querySelector('[data-popup="status"]');
          if (statusEl) {
            statusEl.textContent = status.charAt(0).toUpperCase() + status.slice(1);
            statusEl.className = 'prospect-popup-status prospect-popup-status-' + status;
          }

          // For the field rows, the shared infra set the textContent
          // of [data-entity-field]; the [data-popup="<name>"] spans
          // are the visual containers (with the label inside the
          // body HTML). We just hide rows that have an empty value.
          function hideIfEmpty(fieldName) {
            var value = (popup.querySelector('[data-entity-field="' + fieldName + '"]') || {}).textContent || '';
            var el = popup.querySelector('[data-popup="' + fieldName + '"]');
            if (!el) return;
            el.style.display = value ? '' : 'none';
          }
          hideIfEmpty('contact-name');
          hideIfEmpty('email');
          hideIfEmpty('phone');
          // Source: the value comes in lowercase ("manual"); the
          // body HTML has the uppercase label baked in. We just
          // set the textContent to the value (the [data-entity-field="source"]
          // span holds the value, the [data-popup="source"] span
          // is hidden when empty).
          var sourceEl = popup.querySelector('[data-popup="source"]');
          if (sourceEl) {
            var sVal = (popup.querySelector('[data-entity-field="source"]') || {}).textContent || '';
            sourceEl.style.display = sVal ? '' : 'none';
          }
          hideIfEmpty('notes');

          // Latest-bid callout.
          var latestBidEl = popup.querySelector('[data-popup="latest-bid"]');
          if (latestBidEl) {
            if (latestBidId) {
              latestBidEl.hidden = false;
              var statusEl2 = popup.querySelector('[data-popup="latest-bid-status"]');
              if (statusEl2) {
                statusEl2.textContent = latestBidStatus;
                statusEl2.className = 'prospect-popup-latest-bid-status bid-card-status-' + latestBidStatus;
              }
              var amt = parseInt(latestBidAmountCents, 10) || 0;
              var sign = amt < 0 ? '-' : '';
              var abs = Math.abs(amt);
              var d2 = Math.floor(abs / 100);
              var c2 = abs - d2 * 100;
              var amtEl = popup.querySelector('[data-popup="latest-bid-amount"]');
              if (amtEl) amtEl.textContent = sign + '$' + d2.toLocaleString('en-US') + '.' + (c2 < 10 ? '0' : '') + c2;
              var when = parseInt(latestBidUpdated, 10) || 0;
              var ageStr = (function () {
                if (!when) return '—';
                var now = Date.now();
                var diff = now - when;
                var day = 24 * 60 * 60 * 1000;
                if (diff < 60 * 60 * 1000) return 'just now';
                if (diff < day) return Math.floor(diff / (60 * 60 * 1000)) + 'h ago';
                if (diff < 30 * day) return Math.floor(diff / day) + 'd ago';
                if (diff < 365 * day) return Math.floor(diff / (30 * day)) + 'mo ago';
                return Math.floor(diff / (365 * day)) + 'y ago';
              })();
              var dateEl = popup.querySelector('[data-popup="latest-bid-date"]');
              if (dateEl) dateEl.textContent = ageStr;
              var linkEl = popup.querySelector('[data-popup="latest-bid-link"]');
              if (linkEl) linkEl.setAttribute('href', '/app/pipeline/bids/' + encodeURIComponent(latestBidId));
            } else {
              latestBidEl.hidden = true;
            }
          }

          // Action visibility (Convert + Re-engage).
          var actionsEl = popup.querySelector('[data-entity-popup-actions="view"]');
          if (actionsEl) {
            var convertBtn = actionsEl.querySelector('[data-action="popup-convert"]');
            var reengageBtn = actionsEl.querySelector('[data-action="popup-reengage"]');
            actionsEl.setAttribute('data-current-prospect-id', card.getAttribute('data-entity-id') || '');
            if (status === 'lost') {
              if (reengageBtn) reengageBtn.hidden = false;
              if (convertBtn) convertBtn.hidden = true;
              actionsEl.hidden = false;
            } else if (status === 'won') {
              actionsEl.hidden = true;
            } else {
              if (reengageBtn) reengageBtn.hidden = true;
              if (convertBtn) convertBtn.hidden = false;
              actionsEl.hidden = false;
            }
          }

          // Updated line.
          var updatedEl = popup.querySelector('[data-popup="updated"]');
          if (updatedEl) {
            if (updated) { updatedEl.textContent = 'Updated ' + updated; updatedEl.style.display = ''; }
            else { updatedEl.textContent = ''; updatedEl.style.display = 'none'; }
          }
        });

        // ----- Action handlers (Re-engage + Convert from the popup) -----
        popup.addEventListener('click', async function (e) {
          var reengageBtn = e.target.closest('[data-action="popup-reengage"]');
          if (reengageBtn) {
            var actionsEl2 = reengageBtn.closest('[data-entity-popup-actions="view"]');
            var pid = actionsEl2 && actionsEl2.getAttribute('data-current-prospect-id');
            if (!pid) return;
            reengageBtn.disabled = true;
            var oldText = reengageBtn.textContent;
            reengageBtn.textContent = 'Re-engaging…';
            try {
              var res = await fetch('/api/prospects/' + pid, {
                method: 'PATCH',
                credentials: 'include',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ status: 'new' })
              });
              var data = await res.json().catch(function () { return {}; });
              if (res.ok) {
                tidyToast('Re-engaged — prospect is back in the pipeline.', 'success');
                setTimeout(function () { window.location.reload(); }, 400);
              } else {
                tidyToast(data.message || data.error || 'Failed', 'error');
                reengageBtn.disabled = false;
                reengageBtn.textContent = oldText;
              }
            } catch (err) {
              tidyToast('Network error', 'error');
              reengageBtn.disabled = false;
              reengageBtn.textContent = oldText;
            }
            return;
          }
          var convertBtn = e.target.closest('[data-action="popup-convert"]');
          if (convertBtn) {
            var actionsEl3 = convertBtn.closest('[data-entity-popup-actions="view"]');
            var pid2 = actionsEl3 && actionsEl3.getAttribute('data-current-prospect-id');
            if (!pid2) return;
            if (!confirm('Convert this prospect to a customer? This will mark the prospect as Won and create a customer record.')) return;
            convertBtn.disabled = true;
            var oldText2 = convertBtn.textContent;
            convertBtn.textContent = 'Converting…';
            try {
              var res2 = await fetch('/api/prospects/' + pid2 + '/convert', {
                method: 'POST',
                credentials: 'include',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({})
              });
              var data2 = await res2.json();
              if (res2.ok) {
                tidyToast('Converted to customer', 'success');
                setTimeout(function () { window.location.href = '/app/pipeline/customers'; }, 500);
              } else {
                tidyToast(data2.message || data2.error || 'Failed', 'error');
                convertBtn.disabled = false;
                convertBtn.textContent = oldText2;
              }
            } catch (err) {
              tidyToast('Network error', 'error');
              convertBtn.disabled = false;
              convertBtn.textContent = oldText2;
            }
            return;
          }
        });

        // ----- Create form submit (delegated; form lives inside the popup) -----
        document.addEventListener('submit', async function (e) {
          var form = e.target.closest('#prospect-create-form');
          if (!form) return;
          e.preventDefault();
          var submitBtn = form.querySelector('button[type="submit"]');
          if (submitBtn) {
            submitBtn.disabled = true;
            submitBtn.textContent = 'Adding…';
          }
          var body = {};
          form.querySelectorAll('input, textarea, select').forEach(function (i) {
            if (i.name && i.value) body[i.name] = i.value;
          });
          try {
            var res = await fetch('/api/prospects', {
              method: 'POST',
              credentials: 'include',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify(body)
            });
            var data = await res.json();
            if (res.ok) {
              tidyToast('Prospect added', 'success');
              var newId = data && data.id ? data.id : '';
              setTimeout(function () { window.location.href = '/app/pipeline/prospects?prospect=' + encodeURIComponent(newId) + '&b=' + Date.now(); }, 400);
            } else {
              tidyToast(data.message || data.error || 'Failed', 'error');
              if (submitBtn) {
                submitBtn.disabled = false;
                submitBtn.textContent = 'Add prospect';
              }
            }
          } catch (err) {
            tidyToast('Network error', 'error');
            if (submitBtn) {
              submitBtn.disabled = false;
              submitBtn.textContent = 'Add prospect';
            }
          }
        });

        // ----- List-row status transition (opens the dropdown) -----
        document.addEventListener('click', function (ev) {
          var openBtn = ev.target.closest('[data-action="open-status-menu"]');
          if (openBtn) {
            ev.stopPropagation();
            var wrap = openBtn.closest('[data-status-wrap]');
            var menu = wrap && wrap.querySelector('[data-status-menu]');
            if (!menu) return;
            document.querySelectorAll('[data-status-menu]').forEach(function (m) { if (m !== menu) m.hidden = true; });
            menu.hidden = !menu.hidden;
            return;
          }
          document.querySelectorAll('[data-status-menu]').forEach(function (m) { m.hidden = true; });
        });

        document.addEventListener('click', async function (ev) {
          var item = ev.target.closest('[data-action="transition-status"]');
          if (!item) return;
          var row = item.closest('li[data-prospect-id]');
          if (!row) return;
          var id = row.getAttribute('data-prospect-id');
          var next = item.getAttribute('data-next');
          if (!id || !next) return;
          item.disabled = true;
          try {
            var res = await fetch('/api/prospects/' + id, {
              method: 'PATCH',
              credentials: 'include',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ status: next })
            });
            var data = await res.json().catch(function () { return {}; });
            if (res.ok) {
              tidyToast('Status updated to ' + next, 'success');
              setTimeout(function () { window.location.reload(); }, 300);
            } else {
              tidyToast(data.message || data.error || 'Failed', 'error');
              item.disabled = false;
            }
          } catch (err) {
            tidyToast('Network error', 'error');
            item.disabled = false;
          }
        });

        // ----- List-row Convert (one-click from the list) -----
        document.addEventListener('click', async function (ev) {
          var btn = ev.target.closest('[data-action="convert"]');
          if (!btn) return;
          var row = btn.closest('li[data-prospect-id]');
          if (!row) return;
          var id = row.getAttribute('data-prospect-id');
          if (!id) return;
          if (!confirm('Convert this prospect to a customer? This will mark the prospect as Won and create a customer record.')) return;
          btn.disabled = true;
          var oldText = btn.textContent;
          btn.textContent = 'Converting…';
          try {
            var res = await fetch('/api/prospects/' + id + '/convert', {
              method: 'POST',
              credentials: 'include',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({})
            });
            var data = await res.json();
            if (res.ok) {
              tidyToast('Converted to customer', 'success');
              setTimeout(function () { window.location.href = '/app/pipeline/customers'; }, 500);
            } else {
              tidyToast(data.message || data.error || 'Failed', 'error');
              btn.disabled = false;
              btn.textContent = oldText;
            }
          } catch (err) {
            tidyToast('Network error', 'error');
            btn.disabled = false;
            btn.textContent = oldText;
          }
        });

        // ----- List-row Delete -----
        document.addEventListener('click', async function (ev) {
          var btn = ev.target.closest('[data-action="delete"]');
          if (!btn) return;
          var row = btn.closest('li[data-prospect-id]');
          if (!row) return;
          var id = row.getAttribute('data-prospect-id');
          if (!id) return;
          if (!confirm('Delete this prospect?')) return;
          btn.disabled = true;
          try {
            var res = await fetch('/api/prospects/' + id, { method: 'DELETE', credentials: 'include', headers: { 'content-type': 'application/json' }, body: JSON.stringify({}) });
            if (res.ok) {
              tidyToast('Deleted', 'success');
              setTimeout(function () { window.location.reload(); }, 300);
            } else {
              var data = await res.json().catch(function () { return {}; });
              tidyToast(data.message || data.error || 'Failed', 'error');
              btn.disabled = false;
            }
          } catch (err) {
            tidyToast('Network error', 'error');
            btn.disabled = false;
          }
        });
      })();
    </script>
    ${entityPopupScript({ entityName: 'prospect', queryParam: 'prospect', apiPrefix: '/api/prospects', supportsCreate: true, renderBody: () => '', renderActions: () => '' } satisfies EntityPopupConfig)}
  `;

  const { orgs } = await loadUserOrgs(c, user);
  const activeOrgId = orgs.find((o) => o.isActive)?.id ?? orgs[0]?.id;
  const trial = activeOrgId ? await getTrialState(c, activeOrgId) : undefined;
  return c.html(
    renderShell({
      title: 'Prospects · Tidy',
      body,
      env: 'signed-in',
      user,
      orgs: orgs as OrgSummary[],
      topnav: APP_TOPNAV,
      currentPath: c.req.path,
      trial,
    }),
    200,
    { 'Cache-Control': 'no-store' }
  );
});

export default appProspects;
