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

  const createForm = showCreate
    ? `<form class="cream-card-sm" id="prospect-create-form" style="margin-top:24px;">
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
        <div style="margin-top:16px;display:flex;gap:8px;align-items:center;">
          <button type="submit" class="btn btn-primary">Add prospect</button>
          <a class="btn btn-ghost" href="/app/prospects">Cancel</a>
        </div>
      </form>`
    : '';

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
            <li class="prospect-card" data-prospect-id="${escape(p.id)}"
                data-prospect-name="${escape(p.name)}"
                data-prospect-contact-name="${escape(p.contactName || '')}"
                data-prospect-email="${escape(p.contactEmail || '')}"
                data-prospect-phone="${escape(p.contactPhone || '')}"
                data-prospect-status="${escape(p.status)}"
                data-prospect-source="${escape(p.source)}"
                data-prospect-notes="${escape(p.notes || '')}"
                data-prospect-updated="${escape(formatDate(p.updatedAt instanceof Date ? p.updatedAt.toISOString() : p.updatedAt))}"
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
                <button class="prospect-status-pill prospect-status-${escape(p.status)}" data-action="open-status-menu" aria-haspopup="menu" aria-expanded="false">${escape(statusLabel)}</button>
                ${allowedNext.length > 0 ? `
                  <div class="status-menu" data-status-menu id="${dropdownId}" hidden role="menu">
                    ${allowedNext.map((next) => `<button type="button" class="status-menu-item" data-action="transition-status" data-next="${next}">${SOURCE_LABELS[next] ?? next}</button>`).join('')}
                  </div>
                ` : ''}
              </div>
              <div class="prospect-actions">
                <button type="button" class="prospect-action" data-action="convert" aria-label="Convert ${escape(p.name)} to customer"${p.status === 'won' || p.status === 'lost' ? ' disabled title="Re-engage or move to new first"' : ''}>Convert</button>
                <button type="button" class="prospect-action prospect-action-danger" data-action="delete" aria-label="Delete ${escape(p.name)}">×</button>
              </div>
              <button type="button" class="prospect-card-link" data-prospect-view aria-label="View ${escape(p.name)}"></button>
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
        <a class="btn btn-primary" href="/app/prospects?new=1">+ New prospect</a>
      </div>

      ${createForm}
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

    <div class="prospect-popup" id="prospectPopup" aria-hidden="true" role="dialog" aria-modal="true" aria-labelledby="prospectPopupName">
      <div class="prospect-popup-backdrop" data-prospect-popup-close></div>
      <div class="prospect-popup-card">
        <button class="prospect-popup-close" data-prospect-popup-close aria-label="Close">×</button>
        <div class="prospect-popup-header">
          <span class="prospect-popup-avatar" data-popup="avatar" aria-hidden="true"></span>
          <h2 class="prospect-popup-name" id="prospectPopupName" data-popup="name"></h2>
          <span class="prospect-popup-status" data-popup="status"></span>
        </div>
        <div class="prospect-popup-contact-name" data-popup="contact-name"></div>
        <p class="prospect-popup-line" data-popup="email"></p>
        <p class="prospect-popup-line" data-popup="phone"></p>
        <p class="prospect-popup-line" data-popup="source"></p>
        <div class="prospect-popup-divider"></div>
        <p class="prospect-popup-notes" data-popup="notes"></p>
        <div class="prospect-popup-latest-bid" data-popup="latest-bid" hidden>
          <span class="prospect-popup-latest-bid-label">Latest bid</span>
          <span class="prospect-popup-latest-bid-status" data-popup="latest-bid-status"></span>
          <span class="prospect-popup-latest-bid-amount" data-popup="latest-bid-amount"></span>
          <span class="prospect-popup-latest-bid-date" data-popup="latest-bid-date"></span>
          <a class="prospect-popup-latest-bid-link" data-popup="latest-bid-link" href="#">Open →</a>
        </div>
        <div class="prospect-popup-updated" data-popup="updated"></div>
        <div class="prospect-popup-actions" data-popup="actions" hidden>
          <button class="prospect-popup-action" type="button" data-action="popup-convert">Convert to customer</button>
          <button class="prospect-popup-action prospect-popup-action-primary" type="button" data-action="popup-reengage">Re-engage</button>
        </div>
      </div>
    </div>

    <script>
      (function () {
        // ----- Prospect detail popup -----
        var popup = document.getElementById('prospectPopup');
        if (popup) {
          function showOrHide(el, html) {
            if (html) { el.style.display = ''; el.innerHTML = html; }
            else { el.style.display = 'none'; el.innerHTML = ''; }
          }
          function setText(el, val) {
            if (val) { el.textContent = val; el.style.display = ''; }
            else { el.textContent = ''; el.style.display = 'none'; }
          }

          function openPopup(card) {
            var name = card.getAttribute('data-prospect-name') || '';
            var contactName = card.getAttribute('data-prospect-contact-name') || '';
            var email = card.getAttribute('data-prospect-email') || '';
            var phone = card.getAttribute('data-prospect-phone') || '';
            var status = card.getAttribute('data-prospect-status') || '';
            var source = card.getAttribute('data-prospect-source') || '';
            var notes = card.getAttribute('data-prospect-notes') || '';
            var updated = card.getAttribute('data-prospect-updated') || '';
            // Latest bid data — empty strings mean "no bids". The
            // popup hides the callout if there's no latest bid.
            var latestBidId = card.getAttribute('data-prospect-latest-bid-id') || '';
            var latestBidStatus = card.getAttribute('data-prospect-latest-bid-status') || '';
            var latestBidAmountCents = card.getAttribute('data-prospect-latest-bid-amount') || '';
            var latestBidUpdated = card.getAttribute('data-prospect-latest-bid-updated') || '';

            var avatar = popup.querySelector('[data-popup="avatar"]');
            avatar.textContent = (name || '?').trim().charAt(0).toUpperCase();

            setText(popup.querySelector('[data-popup="name"]'), name);
            setText(popup.querySelector('[data-popup="contact-name"]'), contactName);

            var emailEl = popup.querySelector('[data-popup="email"]');
            showOrHide(emailEl, email ? '<span class="label">Email:</span>' + escape(email) : '');
            var phoneEl = popup.querySelector('[data-popup="phone"]');
            showOrHide(phoneEl, phone ? '<span class="label">Phone:</span>' + escape(phone) : '');
            var sourceEl = popup.querySelector('[data-popup="source"]');
            showOrHide(sourceEl, source ? '<span class="label">Source:</span>' + escape(source.charAt(0).toUpperCase() + source.slice(1)) : '');

            var statusEl = popup.querySelector('[data-popup="status"]');
            statusEl.textContent = status.charAt(0).toUpperCase() + status.slice(1);
            statusEl.className = 'prospect-popup-status prospect-popup-status-' + status;

            var notesEl = popup.querySelector('[data-popup="notes"]');
            showOrHide(notesEl, notes ? '<strong>Notes:</strong> ' + escape(notes) : '');

            // Latest-bid callout. The "Open" link is the high-leverage
            // re-engage surface — one click from "this prospect passed
            // 4 months ago" to the bid detail with the "Reopen as
            // draft" button already in the action bar.
            var latestBidEl = popup.querySelector('[data-popup="latest-bid"]');
            if (latestBidId) {
              latestBidEl.hidden = false;
              var statusEl2 = popup.querySelector('[data-popup="latest-bid-status"]');
              statusEl2.textContent = latestBidStatus;
              statusEl2.className = 'prospect-popup-latest-bid-status bid-card-status-' + latestBidStatus;
              var amt = parseInt(latestBidAmountCents, 10) || 0;
              var sign = amt < 0 ? '-' : '';
              var abs = Math.abs(amt);
              var d2 = Math.floor(abs / 100);
              var c2 = abs - d2 * 100;
              popup.querySelector('[data-popup="latest-bid-amount"]').textContent =
                sign + '$' + d2.toLocaleString('en-US') + '.' + (c2 < 10 ? '0' : '') + c2;
              // Relative date — "4mo ago" style. We render the same
              // format as the bid list card so the visual rhythm
              // matches.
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
              popup.querySelector('[data-popup="latest-bid-date"]').textContent = ageStr;
              popup.querySelector('[data-popup="latest-bid-link"]').setAttribute('href', '/app/bids/' + encodeURIComponent(latestBidId));
            } else {
              latestBidEl.hidden = true;
            }

            // Action bar — Convert + Re-engage. Re-engage only
            // appears for lost prospects (it's the one-click path
            // back to "new"). Convert is hidden for terminal statuses
            // where the conversion is blocked by the API anyway
            // (already_won / lost_prospect).
            var actionsEl = popup.querySelector('[data-popup="actions"]');
            var convertBtn = actionsEl.querySelector('[data-action="popup-convert"]');
            var reengageBtn = actionsEl.querySelector('[data-action="popup-reengage"]');
            // Stash the prospect id on the actions element so the
            // click handlers know which prospect to act on.
            actionsEl.setAttribute('data-current-prospect-id', card.getAttribute('data-prospect-id') || '');
            if (status === 'lost') {
              reengageBtn.hidden = false;
              // Lost prospects can't be converted (the API rejects
              // with the lost_prospect error — operator must
              // re-engage first). Hide convert to avoid the
              // dead-end click.
              convertBtn.hidden = true;
              actionsEl.hidden = false;
            } else if (status === 'won') {
              // Already won — no actions in popup. The list row's
              // Convert button is also disabled for won/lost.
              actionsEl.hidden = true;
            } else {
              reengageBtn.hidden = true;
              convertBtn.hidden = false;
              actionsEl.hidden = false;
            }

            setText(popup.querySelector('[data-popup="updated"]'), updated ? 'Updated ' + updated : '');

            popup.setAttribute('aria-hidden', 'false');
            var closeBtn = popup.querySelector('.prospect-popup-close');
            if (closeBtn) closeBtn.focus();
          }

          function closePopup() { popup.setAttribute('aria-hidden', 'true'); }

          // Re-engage click: PATCH /api/prospects/:id with
          // {status: 'new'}. The state machine allows lost → new.
          // After success, reload the page so the row's status pill
          // updates and the popup callout shifts from "Re-engage" to
          // "Convert to customer".
          popup.addEventListener('click', async function (e) {
            var reengageBtn = e.target.closest('[data-action="popup-reengage"]');
            if (reengageBtn) {
              var actionsEl2 = reengageBtn.closest('[data-popup="actions"]');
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
            // Convert-to-customer click from the popup. Same
            // /api/prospects/:id/convert endpoint as the list row.
            var convertBtn = e.target.closest('[data-action="popup-convert"]');
            if (convertBtn) {
              var actionsEl3 = convertBtn.closest('[data-popup="actions"]');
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
                  setTimeout(function () { window.location.href = '/app/customers'; }, 500);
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
            // Backdrop + close button.
            if (e.target.closest('[data-prospect-popup-close]')) closePopup();
          });

          // Card click → open popup. Skip if click landed on a status menu button
          // or a row action (Convert / Delete) or the view-button overlay.
          document.addEventListener('click', function (e) {
            if (e.target.closest('[data-action="convert"], [data-action="delete"], [data-action="open-status-menu"], [data-action="transition-status"]')) return;
            if (e.target.closest('[data-prospect-view]')) return;
            var card = e.target.closest('.prospect-card');
            if (!card) return;
            openPopup(card);
          });

          // View-button click — also opens the popup. The overlay button
          // is a11y-sweep 2026-08-11 pass 2: provides keyboard focus
          // without nesting interactive controls inside the row.
          document.addEventListener('click', function (e) {
            var viewBtn = e.target.closest('[data-prospect-view]');
            if (!viewBtn) return;
            var card = viewBtn.closest('.prospect-card');
            if (card) openPopup(card);
          });

          // Backdrop + close button + ESC
          document.addEventListener('keydown', function (e) {
            if (e.key === 'Escape' && popup.getAttribute('aria-hidden') === 'false') closePopup();
          });
        }
      })();
    </script>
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
