/**
 * /app/customers — Customer list + create (inline).
 *
 * Server-rendered HTML. List of customers with name, address, contact. The
 * "New customer" button shows an inline create form.
 *
 * v0.5: list + create only. Edit comes later. Per-row actions: view (no detail
 * page yet), delete.
 */
import { Hono } from 'hono';
import { and, asc, desc, eq, like, or } from 'drizzle-orm';
import { getDb } from '../db/client';
import { createAuth } from '../lib/auth';
import * as schema from '../db/schema';
import type { Env } from '../lib/env';
import { loadUserOrgs, getTrialState } from '../lib/auth-middleware';
import { escape, renderShell, APP_TOPNAV, type SessionUser, type OrgSummary } from '../lib/page';
import { readListParams, sortTh, searchForm, buildHref, type SortDir, sortDropdown as sharedSortDropdown } from '../lib/list';

const appCustomers = new Hono<{
  Bindings: Env;
  Variables: { user: SessionUser | null };
}>();

appCustomers.use('*', async (c, next) => {
  try {
    const ba = createAuth(c.env);
    const session = await ba.api.getSession({ headers: c.req.raw.headers });
    c.set('user', (session?.user as SessionUser) ?? null);
  } catch {
    c.set('user', null);
  }
  await next();
});

const CUSTOMER_SORT_OPTIONS = [
  { value: 'created-desc', label: 'Newest first' },
  { value: 'created-asc', label: 'Oldest first' },
  { value: 'name-asc', label: 'Name A–Z' },
  { value: 'name-desc', label: 'Name Z–A' },
  { value: 'address-asc', label: 'Address (grouped by ZIP)' },
  { value: 'email-asc', label: 'Email A–Z' },
] as const;
const CUSTOMER_SORT_DEFAULT = 'created-desc';

function sortDropdown(qs: URLSearchParams, base: string): string {
  return sharedSortDropdown(qs, base, CUSTOMER_SORT_OPTIONS, CUSTOMER_SORT_DEFAULT);
}

appCustomers.get('/', async (c) => {
  const user = c.get('user');
  if (!user) return c.redirect('/app');

  const db = getDb(c.env.DB);
  const { orgs: userOrgs } = await loadUserOrgs(c, user);
  if (userOrgs.length === 0) return c.redirect('/app');
  const orgId = userOrgs.find((o) => o.isActive)?.id ?? userOrgs[0]!.id;

  const qs = new URL(c.req.url).searchParams;
  // Default sort: most recent (locked 2026-08-10). Most users want
  // to see what they just added; alphabetical is a fallback for when
  // they know what they're looking for.
  const { q, sort, dir } = readListParams(qs, ['name', 'address', 'contact', 'email', 'phone', 'created'] as const, ['created', 'desc'] as const);

  // Search across every visible text column — name, address, contact
  // name/email/phone, notes. The search input lives in the same card as
  // the table, and operators expect the box to match anything they can
  // see in the row, not just the leftmost column.
  const filters = [eq(schema.customers.orgId, orgId)];
  if (q) {
    filters.push(
      or(
        like(schema.customers.name, `%${q}%`),
        like(schema.customers.address, `%${q}%`),
        like(schema.customers.contactName, `%${q}%`),
        like(schema.customers.contactEmail, `%${q}%`),
        like(schema.customers.contactPhone, `%${q}%`),
        like(schema.customers.notes, `%${q}%`),
      )!
    );
  }

  // Address sort uses the normalized zip_code column (extracted on
  // write via src/lib/zip.ts) so rows cluster by neighborhood instead
  // of by full-address string. Tie-break on address for stable order
  // when multiple rows share a zip.
  const sortCol =
    sort === 'name' ? schema.customers.name :
    sort === 'address' ? schema.customers.zipCode :
    sort === 'contact' ? schema.customers.contactName :
    sort === 'email' ? schema.customers.contactEmail :
    sort === 'phone' ? schema.customers.contactPhone :
    schema.customers.createdAt;
  const order = dir === 'asc' ? asc(sortCol) : desc(sortCol);

  const customers = await db
    .select()
    .from(schema.customers)
    .where(and(...filters))
    .orderBy(order, asc(schema.customers.address));

  const showCreate = c.req.query('new') === '1';
  // NAV-RESTRUCTURE PR 2 (2026-08-11) — when the user lands on this
  // page via a 301 redirect from /app/buildings/:id, the URL carries
  // a ?building=<id> query param. The top-level buildings list is
  // gone; buildings now live inside a customer page. We surface a
  // banner so the user understands why they were redirected. PR 3
  // (popup pattern) replaces this with a real "open the building
  // popup" path — for now, the banner is the explicit signal.
  const redirectedBuildingId = c.req.query('building');
  const buildingRedirectBanner = redirectedBuildingId
    ? `<div class="cream-card-sm" style="margin-bottom:16px;border-left:3px solid var(--amber);padding:12px 16px;">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;">
          <div>
            <div style="font-weight:600;color:var(--ink);">Building ${escape(redirectedBuildingId)} now lives inside a customer page</div>
            <div style="font-size:13px;color:rgba(0,0,0,0.65);margin-top:2px;">Pick a customer below to find the building — or create a new customer if it's a fresh relationship.</div>
          </div>
          <a class="btn btn-ghost" href="/app/pipeline/customers" style="text-decoration:none;font-size:13px;">Dismiss</a>
        </div>
      </div>`
    : '';

  const createForm = showCreate
    ? `<form class="cream-card-sm" id="customer-create-form" style="margin-top:24px;">
        <div class="profile-grid">
          <div class="field">
            <label>Name *</label>
            <input type="text" name="name" required maxlength="200" placeholder="e.g. Tower Office Group" />
          </div>
          <div class="field">
            <label>Address</label>
            <input type="text" name="address" maxlength="500" placeholder="1500 Broadway, NYC" />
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
          <textarea name="notes" rows="3" maxlength="2000" placeholder="Internal notes (e.g. contract start, key contacts)"></textarea>
        </div>
        <div style="margin-top:16px;display:flex;gap:8px;align-items:center;">
          <button type="submit" class="btn btn-primary">Create customer</button>
          <a class="btn btn-ghost" href="/app/customers">Cancel</a>
          <span class="field-hint" data-status></span>
        </div>
      </form>`
    : '';

  // The filter-bar lives in its own cream card; the list cards stand on
  // their own below it. This avoids the cream-on-cream washout of nesting
  // cream cards inside a cream wrapper, and matches the pattern used on the
  // bids/buildings/invoices lists.
  const tableBody = customers.length === 0
    ? `<div class="cream-card-sm" style="margin-bottom:16px;">
        <div class="filter-bar">
          <h2 style="margin:0;font-size:18px;">All customers <span class="muted">(0)</span></h2>
          ${sortDropdown(qs, '/app/customers')}
          ${searchForm(qs, '/app/customers', { placeholder: 'Search name, address, contact, email…' })}
        </div>
      </div>
      <div class="table-empty">
        <h2 style="margin:0 0 8px;font-size:20px;">No customers yet</h2>
        <p style="margin:0 0 20px;">Add a customer to start tracking them.</p>
      </div>`
    : `<div class="cream-card-sm" style="margin-bottom:16px;">
        <div class="filter-bar">
          <h2 style="margin:0;font-size:18px;">All customers <span class="muted">(${customers.length})</span></h2>
          ${sortDropdown(qs, '/app/customers')}
          ${searchForm(qs, '/app/customers', { placeholder: 'Search name, address, contact, email…' })}
        </div>
      </div>
      <ul class="prospect-list" id="customer-list" aria-label="Customers">
        ${customers.map((c2) => {
            const since = c2.createdAt
              ? ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'][new Date(c2.createdAt).getMonth()]
                + ' ' + new Date(c2.createdAt).getFullYear()
              : '';
            const initial = (c2.name || '?').trim().charAt(0).toUpperCase();
            const contactLine = c2.contactEmail
              ? escape(c2.contactEmail)
              : (c2.contactPhone ? escape(c2.contactPhone) : (c2.contactName ? escape(c2.contactName) : (c2.address ? escape(c2.address) : '—')));
            return `
            <li class="prospect-card no-status" data-customer-id="${escape(c2.id)}"
                data-customer-name="${escape(c2.name)}"
                data-customer-contact-name="${escape(c2.contactName || '')}"
                data-customer-email="${escape(c2.contactEmail || '')}"
                data-customer-phone="${escape(c2.contactPhone || '')}"
                data-customer-address="${escape(c2.address || '')}"
                data-customer-notes="${escape(c2.notes || '')}"
                data-customer-since="${escape(since)}">
              <span class="prospect-avatar" aria-hidden="true">${escape(initial)}</span>
              <div class="prospect-info">
                <div class="prospect-name">${escape(c2.name)}</div>
                <div class="prospect-contact">${contactLine}</div>
              </div>
              <div class="prospect-actions">
                <button type="button" class="prospect-action prospect-action-danger" data-action="delete" aria-label="Delete ${escape(c2.name)}">×</button>
              </div>
              <button type="button" class="prospect-card-link" data-customer-view aria-label="View ${escape(c2.name)}"></button>
            </li>`;
          }).join('')}
      </ul>`;

  const body = `
    <div class="shell">
      <div class="page-head">
        <div>
          <span class="eyebrow">${customers.length} ${customers.length === 1 ? 'customer' : 'customers'}</span>
          <h1>Customers</h1>
          <p class="page-sub">Won bids become customers. Track contacts, notes, buildings.</p>
        </div>
        <a class="btn btn-primary" href="/app/customers?new=1">+ New customer</a>
      </div>

      ${buildingRedirectBanner}
      ${createForm}
      ${tableBody}
    </div>

    <div class="customer-popup" id="customerPopup" aria-hidden="true" role="dialog" aria-modal="true" aria-labelledby="customerPopupName">
      <div class="customer-popup-backdrop" data-customer-popup-close></div>
      <div class="customer-popup-card">
        <button class="customer-popup-close" data-customer-popup-close aria-label="Close">×</button>
        <div class="customer-popup-avatar" aria-hidden="true">
          <svg viewBox="0 0 24 24" fill="currentColor"><circle cx="12" cy="9" r="4"/><path d="M4 21c0-4.4 3.6-7 8-7s8 2.6 8 7z"/></svg>
        </div>
        <h2 class="customer-popup-name" id="customerPopupName" data-popup="name"></h2>
        <div class="customer-popup-contact-name" data-popup="contact-name"></div>
        <p class="customer-popup-emailphone" data-popup="emailphone"></p>
        <p class="customer-popup-address" data-popup="address"></p>
        <div class="customer-popup-divider"></div>
        <p class="customer-popup-notes" data-popup="notes"></p>
        <div class="customer-popup-since" data-popup="since"></div>
      </div>
    </div>

    <script>
      (function () {
        function escape(s) { return String(s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }

        var form = document.getElementById('customer-create-form');
        if (form) {
          form.addEventListener('submit', async function (e) {
            e.preventDefault();
            var submitBtn = form.querySelector('button[type="submit"]');
            var status = form.querySelector('[data-status]');
            submitBtn.disabled = true;
            submitBtn.textContent = 'Creating…';
            var body = {};
            form.querySelectorAll('input, textarea').forEach(function (i) {
              if (i.name) body[i.name] = i.value;
            });
            try {
              var res = await fetch('/api/customers', {
                method: 'POST',
                credentials: 'include',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify(body)
              });
              var data = await res.json();
              if (res.ok) {
                tidyToast('Customer created', 'success');
                setTimeout(function () { window.location.href = '/app/customers'; }, 400);
              } else {
                tidyToast(data.message || data.error || 'Failed', 'error');
                submitBtn.disabled = false;
                submitBtn.textContent = 'Create customer';
              }
            } catch (err) {
              tidyToast('Network error', 'error');
              submitBtn.disabled = false;
              submitBtn.textContent = 'Create customer';
            }
          });
        }

        // ----- Customer detail popup -----
        var popup = document.getElementById('customerPopup');
        if (popup) {
          var popupName = popup.querySelector('[data-popup="name"]');
          var popupContactName = popup.querySelector('[data-popup="contact-name"]');
          var popupEmailphone = popup.querySelector('[data-popup="emailphone"]');
          var popupAddress = popup.querySelector('[data-popup="address"]');
          var popupNotes = popup.querySelector('[data-popup="notes"]');
          var popupSince = popup.querySelector('[data-popup="since"]');

          function showOrHide(el, html) {
            // html: the innerHTML to set when the value is non-empty, or '' to hide.
            if (html) {
              el.style.display = '';
              el.innerHTML = html;
            } else {
              el.style.display = 'none';
              el.innerHTML = '';
            }
          }

          function openPopup(row) {
            var name = row.getAttribute('data-customer-name') || '';
            var contactName = row.getAttribute('data-customer-contact-name') || '';
            var email = row.getAttribute('data-customer-email') || '';
            var phone = row.getAttribute('data-customer-phone') || '';
            var address = row.getAttribute('data-customer-address') || '';
            var notes = row.getAttribute('data-customer-notes') || '';
            var since = row.getAttribute('data-customer-since') || '';

            // Title — always present.
            popupName.textContent = name;
            // Subtitle — contact name (optional).
            showOrHide(popupContactName, contactName ? escape(contactName) : '');

            // Email + phone on one line, separated by "/".
            var ep = '';
            if (email && phone) ep = escape(email) + '<span class="sep">/</span>' + escape(phone);
            else if (email) ep = escape(email);
            else if (phone) ep = escape(phone);
            showOrHide(popupEmailphone, ep);

            // Address.
            showOrHide(popupAddress, address ? escape(address) : '');

            // Notes with bold "Notes:" prefix.
            showOrHide(popupNotes, notes ? '<strong>Notes:</strong> ' + escape(notes) : '');

            // Customer since.
            showOrHide(popupSince, since ? 'Customer since ' + escape(since) : '');

            popup.setAttribute('aria-hidden', 'false');
            var closeBtn = popup.querySelector('.customer-popup-close');
            if (closeBtn) closeBtn.focus();
          }

          function closePopup() {
            popup.setAttribute('aria-hidden', 'true');
          }

          // Row click — open the popup. Skip if the click landed on the
          // delete button (or the view-button overlay, which has its own
          // delegated handler below).
          document.addEventListener('click', function (e) {
            if (e.target.closest('[data-action="delete"]')) return;
            if (e.target.closest('[data-customer-view]')) return;
            var row = e.target.closest('[data-customer-id]');
            if (!row) return;
            openPopup(row);
          });

          // View-button click — also opens the popup. The overlay button
          // is a11y-sweep 2026-08-11 pass 2: provides keyboard focus
          // without nesting interactive controls inside the row.
          document.addEventListener('click', function (e) {
            var viewBtn = e.target.closest('[data-customer-view]');
            if (!viewBtn) return;
            var row = viewBtn.closest('[data-customer-id]');
            if (row) openPopup(row);
          });

          // Backdrop + close button + ESC
          popup.addEventListener('click', function (e) {
            if (e.target.closest('[data-customer-popup-close]')) closePopup();
          });
          document.addEventListener('keydown', function (e) {
            if (e.key === 'Escape' && popup.getAttribute('aria-hidden') === 'false') closePopup();
          });
        }

        document.addEventListener('click', async function (e) {
          var btn = e.target.closest('[data-action="delete"]');
          if (!btn) return;
          var row = btn.closest('[data-customer-id]');
          var id = row && row.getAttribute('data-customer-id');
          if (!id) return;
          if (!confirm('Delete this customer?')) return;
          btn.disabled = true;
          try {
            var res = await fetch('/api/customers/' + id, { method: 'DELETE', credentials: 'include', headers: { 'content-type': 'application/json' }, body: JSON.stringify({}) });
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
  `;

  const { orgs } = await loadUserOrgs(c, user);
  const activeOrgId = orgs.find((o) => o.isActive)?.id ?? orgs[0]?.id;
  const trial = activeOrgId ? await getTrialState(c, activeOrgId) : undefined;
  return c.html(
    renderShell({
      title: 'Customers · Tidy',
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

export default appCustomers;
