/**
 * /app/pipeline/customers — Customer list + popup.
 *
 * NAV-RESTRUCTURE PR 3 (2026-08-11) — refactored to the canonical
 * popup pattern (per NAV-RESTRUCTURE.md §3). The list is the only
 * URL; the detail view AND the new-customer form are popups on that
 * URL, activated by query param:
 *
 *   /app/pipeline/customers                       — the list
 *   /app/pipeline/customers?customer=cust_123     — detail popup
 *   /app/pipeline/customers?new=1                 — create popup
 *
 * The popup server-renders a body + actions, the client hydrates the
 * body from the source card's data-entity-* attrs, and inline-edit
 * on blur PATCHes the field. Refresh restores state. Back button
 * closes. Share-link works.
 *
 * Old customer routes 301 to /app/pipeline/customers — see
 * src/index.ts:283-286.
 */
import { Hono } from 'hono';
import { and, asc, desc, eq, isNotNull, like, or, sql } from 'drizzle-orm';
import { getDb } from '../db/client';
import { createAuth } from '../lib/auth';
import * as schema from '../db/schema';
import type { Env } from '../lib/env';
import { loadUserOrgs, getTrialState } from '../lib/auth-middleware';
import { escape, renderShell, renderTabSubnav, APP_TOPNAV, type SessionUser, type OrgSummary } from '../lib/page';
import { readListParams, searchForm, buildHref, sortDropdown as sharedSortDropdown } from '../lib/list';
import { renderEntityPopup, entityPopupScript, type EntityPopupConfig } from '../lib/entity-popup';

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

function formatMonth(ms: number | Date | string | null | undefined): string {
  if (!ms) return '';
  const d = ms instanceof Date ? ms : new Date(ms);
  if (Number.isNaN(d.getTime())) return '';
  const months = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
  return months[d.getMonth()] + ' ' + d.getFullYear();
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

  // Contact filter: ?contact=all | has-email | no-contact. Same
  // shape as the prospects status filter — gives the filter row
  // a real second pill to match the visual pattern.
  const contactFilter = qs.get('contact') ?? 'all';
  const validContactFilter: 'all' | 'has-email' | 'no-contact' =
    contactFilter === 'has-email' || contactFilter === 'no-contact' ? contactFilter : 'all';

  // Search across every visible text column — name, address, contact
  // name/email/phone, notes.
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
  if (validContactFilter === 'has-email') {
    // Has at least one of email/phone/contactName (a real contact).
    filters.push(
      or(
        isNotNull(schema.customers.contactName),
        isNotNull(schema.customers.contactEmail),
        isNotNull(schema.customers.contactPhone),
      )!
    );
  } else if (validContactFilter === 'no-contact') {
    filters.push(
      sql`${schema.customers.contactName} IS NULL AND ${schema.customers.contactEmail} IS NULL AND ${schema.customers.contactPhone} IS NULL`,
    );
  }

  // Address sort uses the normalized zip_code column (extracted on
  // write via src/lib/zip.ts) so rows cluster by neighborhood.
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

  // Banner — when the user lands on this page via a 301 from
  // /app/buildings/:id, the URL carries a ?building=<id> query
  // param. Surface a banner so they understand why they were
  // redirected. (Future: the building popup will be nested inside
  // the customer popup, ?building=<id> nested inside ?customer=<id>.)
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

  // Filter pills — same pattern as the prospects status filter.
  // 3 pills: All / Has contact / No contact. The contact filter
  // matches the visual rhythm of the prospects page (which has
  // 5 status pills) without inventing a fake status field.
  const contactFilterLinks = [
    `<a href="${buildHref('/app/pipeline/customers', qs, { contact: null })}"${validContactFilter === 'all' ? ' class="active"' : ''}>All</a>`,
    `<a href="${buildHref('/app/pipeline/customers', qs, { contact: 'has-email' })}"${validContactFilter === 'has-email' ? ' class="active"' : ''}>Has contact</a>`,
    `<a href="${buildHref('/app/pipeline/customers', qs, { contact: 'no-contact' })}"${validContactFilter === 'no-contact' ? ' class="active"' : ''}>No contact</a>`,
  ].join('');

  // The list-page container pattern (locked 2026-08-12 per the
  // prospects list-page structural review): ONE outer cream card
  // that contains BOTH the filter bar at the top AND the list of
  // cards inside. The individual list-item cards (`.prospect-card`)
  // still have their own gold rim + purple halo so they pop inside
  // the parent, but the parent itself is a single cream card.
  // The prospects page follows this same pattern — the customers
  // page was the odd one out (filter card + separate list cards).
  const tableBody = customers.length === 0
    ? `<div class="cream-card-sm" style="margin-bottom:16px;">
        <div class="filter-bar">
          <h2 style="margin:0;font-size:18px;">All customers <span class="muted">(0)</span></h2>
          <div class="filter-group">
            <span class="eyebrow">Filter</span>
            ${contactFilterLinks}
          </div>
          ${sortDropdown(qs, '/app/pipeline/customers')}
          ${searchForm(qs, '/app/pipeline/customers', { placeholder: 'Search name, address, contact, email…' })}
        </div>
        <div class="table-empty" style="padding:24px 8px 8px;">
          <h2 style="margin:0 0 8px;font-size:20px;">${validContactFilter === 'no-contact' ? 'No customers without contact info yet.' : 'No customers yet'}</h2>
          <p style="margin:0 0 20px;">${validContactFilter === 'no-contact' ? 'Try a different filter or add a new customer.' : 'Add a customer to start tracking them.'}</p>
        </div>
      </div>`
    : `<div class="cream-card-sm" style="margin-bottom:16px;">
        <div class="filter-bar">
          <h2 style="margin:0;font-size:18px;">All customers <span class="muted">(${customers.length})</span></h2>
          <div class="filter-group">
            <span class="eyebrow">Filter</span>
            ${contactFilterLinks}
          </div>
          ${sortDropdown(qs, '/app/pipeline/customers')}
          ${searchForm(qs, '/app/pipeline/customers', { placeholder: 'Search name, address, contact, email…' })}
        </div>
        <ul class="prospect-list" id="customer-list" aria-label="Customers">
        ${customers.map((c2) => {
            const since = formatMonth(c2.createdAt);
            const initial = (c2.name || '?').trim().charAt(0).toUpperCase();
            const contactLine = c2.contactEmail
              ? escape(c2.contactEmail)
              : (c2.contactPhone ? escape(c2.contactPhone) : (c2.contactName ? escape(c2.contactName) : (c2.address ? escape(c2.address) : '—')));
            // Build the secondary line(s) inside .prospect-info —
            // address under the email, and a "Since <month>" tag
            // for visual weight (the prospects card has the
            // colored status pill in the same column; the customers
            // card needs SOMETHING in that slot for visual parity).
            const addressLine = c2.address
              ? `<div class="prospect-secondary">${escape(c2.address)}</div>`
              : '';
            const sinceTag = since
              ? `<span class="prospect-since" title="Customer since ${escape(since)}">${escape(since)}</span>`
              : '';
            return `
            <li class="prospect-card no-status" data-entity-card="customer" data-entity-id="${escape(c2.id)}"
                data-entity-name="${escape(c2.name)}"
                data-entity-contact-name="${escape(c2.contactName || '')}"
                data-entity-email="${escape(c2.contactEmail || '')}"
                data-entity-phone="${escape(c2.contactPhone || '')}"
                data-entity-address="${escape(c2.address || '')}"
                data-entity-notes="${escape(c2.notes || '')}"
                data-entity-since="${escape(since)}">
              <span class="prospect-avatar" aria-hidden="true">${escape(initial)}</span>
              <div class="prospect-info">
                <div class="prospect-name">${escape(c2.name)}</div>
                <div class="prospect-contact">${contactLine}</div>
                ${addressLine}
              </div>
              <div class="prospect-meta">
                ${sinceTag}
              </div>
              <div class="prospect-actions" data-entity-stop>
                <a class="prospect-action" href="/app/bids/new?customer=${encodeURIComponent(c2.id)}" aria-label="New bid for ${escape(c2.name)}" data-entity-stop>+ Bid</a>
                <button type="button" class="prospect-action prospect-action-danger" data-action="delete" aria-label="Delete ${escape(c2.name)}">×</button>
              </div>
              <button type="button" class="prospect-card-link" aria-label="View ${escape(c2.name)}"></button>
            </li>`;
          }).join('')}
        </ul>
      </div>`;

  // Popup config — same shape as prospects, just renamed for customers.
  const customerPopupConfig: EntityPopupConfig = {
    entityName: 'customer',
    queryParam: 'customer',
    apiPrefix: '/api/customers',
    supportsCreate: true,
    renderBody: ({ mode }) => {
      if (mode === 'create') {
        return `
          <form class="entity-popup-create-form" id="customer-create-form" data-entity-popup-form>
            <h2 id="entityPopup_customerTitle" class="entity-popup-create-title">New customer</h2>
            <div class="profile-grid">
              <div class="field">
                <label>Name *</label>
                <input type="text" name="name" required maxlength="200" placeholder="e.g. Tower Office Group" autofocus />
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
            <div class="entity-popup-create-actions">
              <button type="submit" class="btn btn-primary">Create customer</button>
              <button type="button" class="btn btn-ghost" data-entity-popup-close>Cancel</button>
            </div>
          </form>
        `;
      }
      // View mode — header (avatar + name) + the inline-editable
      // fields. Notes is its own wider block at the bottom.
      return `
        <div class="prospect-popup-header">
          <span class="prospect-popup-avatar" data-popup="avatar" aria-hidden="true"></span>
          <h2 class="prospect-popup-name" id="entityPopup_customerTitle" data-entity-field="name" data-popup="name"></h2>
        </div>
        <div class="entity-popup-field prospect-popup-contact-name" data-popup="contact-name">
          <span class="entity-popup-field-label">Contact</span>
          <span class="entity-popup-field-value" data-entity-field="contact-name"></span>
        </div>
        <div class="entity-popup-field prospect-popup-line" data-popup="email">
          <span class="entity-popup-field-label">Email</span>
          <span class="entity-popup-field-value" data-entity-field="email"></span>
        </div>
        <div class="entity-popup-field prospect-popup-line" data-popup="phone">
          <span class="entity-popup-field-label">Phone</span>
          <span class="entity-popup-field-value" data-entity-field="phone"></span>
        </div>
        <div class="entity-popup-field prospect-popup-line" data-popup="address">
          <span class="entity-popup-field-label">Address</span>
          <span class="entity-popup-field-value" data-entity-field="address"></span>
        </div>
        <div class="entity-popup-field prospect-popup-notes-wrap" data-popup="notes">
          <span class="entity-popup-field-label">Notes</span>
          <span class="entity-popup-field-value" data-entity-field="notes"></span>
        </div>
        <div class="prospect-popup-updated" data-popup="since"></div>
      `;
    },
    renderActions: ({ mode }) => {
      if (mode === 'create') return '';
      // View-mode: just the delete button on the right.
      return `
        <div class="entity-popup-actions">
          <button type="button" class="btn btn-ghost" style="color:var(--danger);" data-action="delete" data-entity-popup-close>Delete customer</button>
        </div>
      `;
    },
  };

  const body = `
    <div class="shell">
      <div class="page-head">
        <div>
          <span class="eyebrow">${customers.length} ${customers.length === 1 ? 'customer' : 'customers'}</span>
          <h1>Customers</h1>
          <p class="page-sub">Won bids become customers. Track contacts, notes, buildings.</p>
        </div>
        <a class="btn btn-primary" href="#" data-entity-new="customer">+ New customer</a>
      </div>

      ${renderTabSubnav(c.req.path, [
        { href: '/app/pipeline', label: 'Pipeline' },
        { href: '/app/pipeline/bids', label: 'Bids' },
        { href: '/app/pipeline/customers', label: 'Customers' },
        { href: '/app/pipeline/prospects', label: 'Prospects' },
        { href: '/app/pipeline/profiles', label: 'Profiles' },
        { href: '/app/pipeline/lost', label: 'Lost' },
      ])}

      ${buildingRedirectBanner}
      ${tableBody}
    </div>

    ${renderEntityPopup(customerPopupConfig)}

    <script>
      (function () {
        // ----- Bespoke: the avatar initial in the popup header -----
        // The shared infra hydrates data-entity-field spans; the
        // avatar is a separate element that needs the customer name's
        // first letter. Wire it up via a one-shot listener on
        // entity-popup-opened. The shared script passes the card +
        // entity via the event detail.
        document.addEventListener('entity-popup-opened', function (ev) {
          var detail = ev.detail || {};
          if (detail.mode === 'create') return;
          var card = detail.card;
          if (!card) return;
          var avatar = document.querySelector('.entity-popup-card [data-popup="avatar"]');
          if (avatar) {
            var name = card.getAttribute('data-entity-name') || '';
            avatar.textContent = (name.trim().charAt(0) || '?').toUpperCase();
          }
          var since = document.querySelector('.entity-popup-card [data-popup="since"]');
          if (since) {
            var sinceText = card.getAttribute('data-entity-since') || '';
            since.textContent = sinceText ? 'Customer since ' + sinceText : '';
            since.style.display = sinceText ? '' : 'none';
          }
        });

        // ----- Create-mode form submit (delegated; form lives inside the popup) -----
        document.addEventListener('submit', async function (e) {
          var form = e.target.closest('#customer-create-form');
          if (!form) return;
          e.preventDefault();
          var submitBtn = form.querySelector('button[type="submit"]');
          if (submitBtn) {
            submitBtn.disabled = true;
            submitBtn.textContent = 'Creating…';
          }
          var body = {};
          form.querySelectorAll('input, textarea, select').forEach(function (i) {
            if (i.name && i.value) body[i.name] = i.value;
          });
          try {
            var res = await fetch('/api/customers', {
              method: 'POST',
              credentials: 'include',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify(body),
            });
            var data = await res.json().catch(function () { return {}; });
            if (res.ok) {
              if (window.tidyToast) tidyToast('Customer created', 'success');
              var newId = (data && data.customer && data.customer.id) || '';
              var target = '/app/pipeline/customers' + (newId ? '?customer=' + encodeURIComponent(newId) : '');
              setTimeout(function () {
                // bfcache-bust per the live-state recipe
                window.location.href = target + (target.indexOf('?') === -1 ? '?' : '&') + 'b=' + Date.now();
              }, 400);
            } else {
              if (window.tidyToast) tidyToast(data.message || data.error || 'Failed', 'error');
              if (submitBtn) {
                submitBtn.disabled = false;
                submitBtn.textContent = 'Create customer';
              }
            }
          } catch (err) {
            if (window.tidyToast) tidyToast('Network error', 'error');
            if (submitBtn) {
              submitBtn.disabled = false;
              submitBtn.textContent = 'Create customer';
            }
          }
        });

        // ----- Delete (list row + popup action) -----
        document.addEventListener('click', async function (e) {
          var btn = e.target.closest('[data-action="delete"]');
          if (!btn) return;
          // Skip if the click is on the popup's "Delete customer"
          // action — the shared script's data-entity-popup-close
          // will close the popup; we still need to do the delete.
          var id = '';
          var card = e.target.closest('[data-entity-card="customer"]');
          if (card) {
            id = card.getAttribute('data-entity-id') || '';
          } else {
            // The popup's delete button — find the active entity
            // from the shared script's currently-open popup state.
            var popup = document.querySelector('.entity-popup[aria-hidden="false"]');
            if (popup) {
              // The shared script sets data-entity-id on the popup
              // (or we read from the URL query param).
              id = popup.getAttribute('data-entity-id') || '';
              if (!id) {
                var sp = new URLSearchParams(window.location.search);
                id = sp.get('customer') || '';
              }
            }
          }
          if (!id) return;
          if (!confirm('Delete this customer? This cannot be undone.')) return;
          btn.disabled = true;
          try {
            var res = await fetch('/api/customers/' + encodeURIComponent(id), {
              method: 'DELETE', credentials: 'include',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({}),
            });
            if (res.ok) {
              if (window.tidyToast) tidyToast('Customer deleted', 'success');
              setTimeout(function () {
                window.location.href = '/app/pipeline/customers?b=' + Date.now();
              }, 400);
            } else {
              var data = await res.json().catch(function () { return {}; });
              if (window.tidyToast) tidyToast(data.message || 'Failed', 'error');
              btn.disabled = false;
            }
          } catch (err) {
            if (window.tidyToast) tidyToast('Network error', 'error');
            btn.disabled = false;
          }
        });
      })();
    </script>
    ${entityPopupScript(customerPopupConfig)}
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
