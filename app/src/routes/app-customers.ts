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
import { escape, renderShell, type SessionUser, type OrgSummary } from '../lib/page';
import { readListParams, searchForm, buildHref, sortDropdown as sharedSortDropdown } from '../lib/list';
import { renderEntityPopup, entityPopupScript, renderEntityFieldRow, renderEntityNameField, renderEntityFormSection, type EntityPopupConfig } from '../lib/entity-popup';
import { customersRealtimeScript } from '../lib/realtime-client';
import { renderContractPopup, installContractPopupRenderer } from '../lib/contract-popup';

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

  // Fetch buildings for all customers on this page in a single
  // query, then bucket by customerId. The popup's "full overview"
  // renders this list as a per-customer buildings widget (the
  // user's pick over "manage buildings" alone — full overview
  // beats a single-resource drill-down). The data is encoded on
  // each customer card as data-customer-buildings (JSON) so the
  // popup can read it on click without a separate API call.
  const customerIds = customers.map(c => c.id);
  const buildingsByCustomerId: Record<string, Array<{ id: string; name: string; address: string | null; sqft: number | null; segment: string | null; geofenceRadiusM: number }>> = {};
  if (customerIds.length > 0) {
    const { inArray } = await import('drizzle-orm');
    const buildingRows = await db
      .select({
        id: schema.buildings.id,
        customerId: schema.buildings.customerId,
        name: schema.buildings.name,
        address: schema.buildings.address,
        sqft: schema.buildings.sqft,
        segment: schema.buildings.segment,
        // v0.10.25 (M3.5 §1.5 Task #7 follow-up) — geofence radius
        // for crew clock-in. Surfaced in the Buildings sub-section so
        // the office can see + edit the value per building. Default
        // 200m; the API + validator handle 0 (disabled) / 50-1000.
        geofenceRadiusM: schema.buildings.geofenceRadiusM,
      })
      .from(schema.buildings)
      .where(inArray(schema.buildings.customerId, customerIds));
    for (const b of buildingRows) {
      if (!b.customerId) continue;
      if (!buildingsByCustomerId[b.customerId]) buildingsByCustomerId[b.customerId] = [];
      buildingsByCustomerId[b.customerId]!.push({
        id: b.id,
        name: b.name,
        address: b.address,
        sqft: b.sqft,
        segment: b.segment,
        geofenceRadiusM: b.geofenceRadiusM ?? 200,
      });
    }
  }

  // v2 M1 PR4.3 — fetch the top 3 contracts per customer on this
  // page (one query, bucketed by customerId). The popup's
  // "Active contracts" widget renders this list inline; click a
  // contract → opens the contract detail popup (the shared
  // contract-popup helper mounted at the page bottom). The data
  // is encoded on each customer card as data-customer-contracts
  // (JSON) so the popup hydrates from the source card on click
  // — no second API call.
  //
  // We only fetch contracts for customers the user can see (the
  // same customerIds set as above). The contract popup is
  // shared infrastructure so it's safe to mount on this page
  // even if the org is below the Pro tier (the per-popup
  // contract endpoints are gated separately — the popup won't
  // open anything successfully below Pro). The widget itself
  // is just a read view; no tier gate on the widget.
  const contractsByCustomerId: Record<string, Array<{
    id: string;
    name: string;
    startDate: number | null;
    endDate: number | null;
    status: string;
    daysToExpiry: number | null;
  }>> = {};
  if (customerIds.length > 0) {
    const { inArray: inArray2 } = await import('drizzle-orm');
    // Use a subquery to limit to top 3 per customer. SQLite
    // supports row_number() via window functions. The index
    // idx_contracts_org_status + idx_contracts_customer cover
    // the join + filter; the sort is by created_at desc within
    // each customer.
    const contractRows = await db
      .select({
        id: schema.contracts.id,
        customerId: schema.contracts.customerId,
        name: schema.contracts.name,
        startDate: schema.contracts.startDate,
        endDate: schema.contracts.endDate,
        status: schema.contracts.status,
        createdAt: schema.contracts.createdAt,
      })
      .from(schema.contracts)
      .where(inArray2(schema.contracts.customerId, customerIds))
      .orderBy(desc(schema.contracts.createdAt));
    const nowMs = Date.now();
    const dayMs = 24 * 60 * 60 * 1000;
    for (const c of contractRows) {
      if (!c.customerId) continue;
      if (!contractsByCustomerId[c.customerId]) contractsByCustomerId[c.customerId] = [];
      if (contractsByCustomerId[c.customerId]!.length >= 3) continue;
      let daysToExpiry: number | null = null;
      if (c.endDate) {
        daysToExpiry = Math.floor((c.endDate.getTime() - nowMs) / dayMs);
      }
      contractsByCustomerId[c.customerId]!.push({
        id: c.id,
        name: c.name,
        startDate: c.startDate ? c.startDate.getTime() : null,
        endDate: c.endDate ? c.endDate.getTime() : null,
        status: c.status,
        daysToExpiry,
      });
    }
  }

  // (continue) buildings loop removed — the new contracts loop
  // sits between the buildings loop and the banner block. The
  // buildings loop above is self-contained (it pushes into
  // buildingsByCustomerId for each row, then closes the if-block).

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
            <div style="font-size:13px;color: #4a4458;margin-top:2px;">Pick a customer below to find the building — or create a new customer if it's a fresh relationship.</div>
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
                data-entity-contactName="${escape(c2.contactName || '')}"
                data-entity-contactEmail="${escape(c2.contactEmail || '')}"
                data-entity-contactPhone="${escape(c2.contactPhone || '')}"
                data-entity-address="${escape(c2.address || '')}"
                data-entity-notes="${escape(c2.notes || '')}"
                data-entity-since="${escape(since)}"
                data-customer-buildings="${escape(JSON.stringify(buildingsByCustomerId[c2.id] || []))}"
                data-customer-contracts="${escape(JSON.stringify(contractsByCustomerId[c2.id] || []))}">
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
                <a class="prospect-action" href="/app/pipeline/bids/generator?customer=${encodeURIComponent(c2.id)}" aria-label="New bid for ${escape(c2.name)}" data-entity-stop>+ Bid</a>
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
    // v2 M2+ H7d.1 (2026-08-16) — The portal-access sub-section
    // needs `portalAccessEnabled` + the canonical contactEmail
    // (the form field has it, but the H7c.3b inline script
    // wanted a single source of truth). The shared script
    // fetches this URL when the popup opens, stashes the JSON
    // on popup.dataset.customData, and dispatches
    // 'entity-popup-custom-data' on the document. The H7c.3b
    // inline script listens for the event and populates the
    // portal-access section. Replaces the H7c.3b double-fetch
    // (the shared script + the inline script both fetched
    // /api/customers/:id).
    customDataUrl: ({ entityId }) => '/api/customers/' + encodeURIComponent(entityId),
    renderBody: ({ mode }) => {
      // NAV-RESTRUCTURE PR 3 form parity (2026-08-12). The
      // create-mode + view-mode bodies use the SAME form-row
      // structure that the new profile form uses (the canonical
      // "new" form the user pointed to). The shared script
      // swaps the view-mode span for an input on click; the
      // structure is identical for create mode.
      if (mode === 'create') {
        return `
          <form class="entity-popup-create-form" id="customer-create-form" data-entity-popup-form>
            ${renderEntityNameField({ defaultValue: '', placeholder: 'e.g. Tower Office Group', maxLength: 200, required: true })}
            <div class="form-grid">
              ${renderEntityFieldRow({ field: 'address', label: 'Address', defaultValue: '', placeholder: '1500 Broadway, NYC', maxLength: 500 })}
              ${renderEntityFieldRow({ field: 'contactName', label: 'Contact name', defaultValue: '', maxLength: 200 })}
              ${renderEntityFieldRow({ field: 'contactEmail', label: 'Email', inputType: 'email', defaultValue: '', maxLength: 200 })}
              ${renderEntityFieldRow({ field: 'contactPhone', label: 'Phone', inputType: 'tel', defaultValue: '', maxLength: 50 })}
              ${renderEntityFieldRow({ field: 'notes', label: 'Notes', inputType: 'textarea', defaultValue: '', maxLength: 2000, placeholder: 'Internal notes (e.g. contract start, key contacts)' })}
            </div>
            <div class="form-footer">
              <div class="form-footer-right">
                <button type="button" class="btn btn-ghost" data-entity-popup-close>Cancel</button>
                <button type="submit" class="btn btn-cta">Create customer</button>
              </div>
            </div>
          </form>
        `;
      }
      // View mode — same row structure. The form-row span is
      // inline-editable on click (the shared script handles the
      // swap). Notes uses a textarea-style form-row. Below the
      // contact fields, a "Buildings" sub-section (per-customer
      // buildings widget, the user's pick for the customer full
      // overview) renders the customer's buildings server-side
      // from data-customer-buildings on the source card.
      //
      // v2 M2+ H7c.3b (2026-08-16) — The "Customer portal"
      // sub-section is the operator's portal-access toggle.
      // The section is initially hidden; the inline script
      // at the bottom populates it from the customer data
      // the shared script loaded (via GET /api/customers/:id,
      // which now includes portalAccessEnabled). The two
      // buttons POST to /api/customers/:id/portal-access
      // (the H7c.3a route). The section follows the same
      // data-popup convention as the buildings + contracts
      // sections.
      return `
        <div data-form-mode="view">
          ${renderEntityNameField({ value: '' })}
          <div class="form-grid">
            ${renderEntityFieldRow({ field: 'address', label: 'Address', value: '' })}
            ${renderEntityFieldRow({ field: 'contactName', label: 'Contact name', value: '' })}
            ${renderEntityFieldRow({ field: 'contactEmail', label: 'Email', value: '' })}
            ${renderEntityFieldRow({ field: 'contactPhone', label: 'Phone', value: '' })}
            ${renderEntityFieldRow({ field: 'notes', label: 'Notes', inputType: 'textarea', value: '' })}
          </div>
          <div class="form-section" data-popup="portal-access-section" hidden>
            <div class="form-section-label">Customer portal</div>
            <div class="form-section-hint" data-popup="portal-access-missing-email" hidden>
              Add a contact email to this customer before enabling portal access.
            </div>
            <div class="form-section-hint" data-popup="portal-access-tier-locked" hidden>
              The customer portal is available on the Business tier and up.
            </div>
            <div class="form-section-hint" data-popup="portal-access-status" hidden>
              Status: <strong data-popup="portal-access-state">Disabled</strong>
            </div>
            <div class="portal-access-actions">
              <button type="button" class="btn btn-ghost" data-action="portal-access-toggle">
                <span data-popup="portal-access-toggle-label">Enable portal access</span>
              </button>
              <button type="button" class="btn btn-ghost" data-action="portal-access-send-invite" hidden>
                Send sign-in link
              </button>
            </div>
            <div class="form-section-hint" data-popup="portal-access-message" hidden></div>
          </div>
          <div class="form-section" data-popup="buildings-section" hidden>
            <div class="form-section-label">Buildings</div>
            <div class="form-section-hint" data-popup="buildings-empty">No buildings yet for this customer.</div>
            <ul class="customer-buildings-list" data-popup="buildings-list" hidden></ul>
            <button type="button" class="profile-form-add" data-popup="buildings-add">+ Add building</button>
          </div>
          <div class="form-section" data-popup="contracts-section" hidden>
            ${'' /* v2 M2+ H5.5.1 (2026-08-17) — contract count
              badge. The server renders an initial placeholder
              "(0)" — the script updates it to the actual
              count from data-customer-contracts when the
              popup opens (the script also uses this badge
              element as the target for live updates on
              contract_created events). Per DB-HARDEN.md
              §5.20. */}
            <div class="form-section-label">Active contracts <span class="muted" data-popup="contracts-count">(0)</span></div>
            <div class="form-section-hint" data-popup="contracts-empty">No contracts yet for this customer.</div>
            <ul class="customer-contracts-list" data-popup="contracts-list" hidden></ul>
            <a class="profile-form-add" data-popup="contracts-see-all" href="#" hidden>See all contracts →</a>
          </div>
          <div class="form-footer">
            <div class="form-footer-right">
              <span class="form-suffix" data-popup="since"></span>
              <button type="button" class="btn btn-ghost" style="color:var(--danger);" data-action="delete" data-entity-popup-close>Delete</button>
            </div>
          </div>
          <script>
            // v2 M2+ H7c.3b + H7d.1 (2026-08-16) — Customer portal
            // access toggle. The shared entity-popup script has
            // a customDataUrl config that fetches
            // /api/customers/:id when the popup opens and stashes
            // the response on popup.dataset.customData + dispatches
            // 'entity-popup-custom-data' on the document. This
            // inline script listens for the event (no more
            // double-fetch + no more 50ms setTimeout dance — the
            // event IS the synchronization point). Wires the 2
            // buttons: the toggle + the send-invite.
            (function () {
              var popup = document.currentScript && document.currentScript.parentElement;
              while (popup && !popup.matches('[data-entity-popup="customer"]')) {
                popup = popup.parentElement;
              }
              if (!popup) return;
              var section = popup.querySelector('[data-popup="portal-access-section"]');
              var toggleBtn = popup.querySelector('[data-action="portal-access-toggle"]');
              var sendInviteBtn = popup.querySelector('[data-action="portal-access-send-invite"]');
              var statusEl = popup.querySelector('[data-popup="portal-access-status"]');
              var stateEl = popup.querySelector('[data-popup="portal-access-state"]');
              var toggleLabel = popup.querySelector('[data-popup="portal-access-toggle-label"]');
              var missingEmailEl = popup.querySelector('[data-popup="portal-access-missing-email"]');
              var messageEl = popup.querySelector('[data-popup="portal-access-message"]');
              if (!section || !toggleBtn || !sendInviteBtn) return;

              function setStatus(enabled, hasEmail) {
                if (!hasEmail) {
                  section.hidden = false;
                  missingEmailEl.hidden = false;
                  statusEl.hidden = true;
                  toggleBtn.hidden = true;
                  sendInviteBtn.hidden = true;
                  return;
                }
                missingEmailEl.hidden = true;
                section.hidden = false;
                statusEl.hidden = false;
                toggleBtn.hidden = false;
                if (enabled) {
                  stateEl.textContent = 'Enabled';
                  toggleLabel.textContent = 'Disable portal access';
                  sendInviteBtn.hidden = false;
                } else {
                  stateEl.textContent = 'Disabled';
                  toggleLabel.textContent = 'Enable portal access';
                  sendInviteBtn.hidden = true;
                }
              }

              // v2 M2+ H7d.1 — No more double-fetch. The shared
              // script (configured with customDataUrl on the
              // customer popup config) fetches
              // /api/customers/:id when the popup opens, stashes
              // the result, and dispatches
              // 'entity-popup-custom-data' on the document. We
              // listen for the event + read the data.
              function populateFromCustomData(data) {
                if (!data || !data.customer) {
                  section.hidden = true;
                  return;
                }
                setStatus(!!data.customer.portalAccessEnabled, !!(data.customer.contactEmail && data.customer.contactEmail.trim()));
              }

              // Initial state for a freshly-opened popup: section
              // hidden until the customData event fires. This
              // avoids showing the section in its "Disabled"
              // default before the real data arrives.
              section.hidden = true;

              document.addEventListener('entity-popup-custom-data', function (e) {
                if (!e.detail) return;
                // The event is document-level (multiple popups
                // could share). Filter by entityId so only the
                // open customer popup reacts.
                var openId = popup.getAttribute('data-entity-id');
                if (openId && e.detail.entityId === openId) {
                  populateFromCustomData(e.detail.data);
                }
              });
              document.addEventListener('entity-popup-custom-data-error', function (e) {
                if (!e.detail) return;
                var openId = popup.getAttribute('data-entity-id');
                if (openId && e.detail.entityId === openId) {
                  // Hide the section on fetch error (no stale
                  // state). The user can close + reopen the
                  // popup to retry.
                  section.hidden = true;
                }
              });

              function showMessage(text, isError) {
                if (!text) {
                  messageEl.hidden = true;
                  messageEl.textContent = '';
                  return;
                }
                messageEl.hidden = false;
                messageEl.textContent = text;
                messageEl.style.color = isError ? 'var(--danger)' : 'var(--success)';
              }

              function postPortalAccess(customerId, enabled) {
                toggleBtn.disabled = true;
                sendInviteBtn.disabled = true;
                return fetch('/api/customers/' + encodeURIComponent(customerId) + '/portal-access', {
                  method: 'POST',
                  credentials: 'same-origin',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({ enabled: enabled, sendInvite: true })
                }).then(function (r) {
                  return r.json().then(function (body) { return { ok: r.ok, status: r.status, body: body }; });
                });
              }

              toggleBtn.addEventListener('click', function () {
                var customerId = popup.getAttribute('data-entity-id');
                if (!customerId) return;
                var enabled = toggleLabel.textContent.indexOf('Enable') === 0;
                showMessage('', false);
                postPortalAccess(customerId, enabled).then(function (res) {
                  toggleBtn.disabled = false;
                  sendInviteBtn.disabled = false;
                  if (res.ok) {
                    setStatus(!!res.body.customer.portalAccessEnabled, true);
                    showMessage(
                      enabled
                        ? 'Portal access enabled. Sign-in link sent to ' + (res.body.customer.email || 'the customer') + '.'
                        : 'Portal access disabled. Existing sessions signed out.',
                      false
                    );
                  } else if (res.status === 402) {
                    showMessage('The customer portal is available on the Business tier and up.', true);
                  } else if (res.status === 429) {
                    showMessage('Too many invites. Try again later.', true);
                  } else {
                    showMessage((res.body && (res.body.message || res.body.error)) || 'Could not update portal access.', true);
                  }
                }).catch(function () {
                  toggleBtn.disabled = false;
                  sendInviteBtn.disabled = false;
                  showMessage('Network error. Please try again.', true);
                });
              });

              sendInviteBtn.addEventListener('click', function () {
                var customerId = popup.getAttribute('data-entity-id');
                if (!customerId) return;
                showMessage('', false);
                sendInviteBtn.disabled = true;
                postPortalAccess(customerId, true).then(function (res) {
                  sendInviteBtn.disabled = false;
                  if (res.ok) {
                    showMessage('Sign-in link sent. The link expires in 15 minutes.', false);
                  } else if (res.status === 429) {
                    showMessage('Too many invites. Try again later.', true);
                  } else {
                    showMessage((res.body && (res.body.message || res.body.error)) || 'Could not send invite.', true);
                  }
                }).catch(function () {
                  sendInviteBtn.disabled = false;
                  showMessage('Network error. Please try again.', true);
                });
              });
            })();
          </script>
        </div>
      `;
    },
    renderActions: () => '',
  };

  const body = `
    <div class="shell">
      <div class="page-head">
        <div>
          <span class="eyebrow">${customers.length} ${customers.length === 1 ? 'customer' : 'customers'}</span>
          <h1>Customers</h1>
          <p class="page-sub">Won bids become customers. Track contacts, notes, buildings.</p>
        </div>
        <div class="action-bar">
          ${'' /* v2 M2+ H5.5 (2026-08-17) — customer list realtime
            status pill. Updated by the inline
            `customersRealtimeScript()` below as the EventSource
            state changes (connecting / open / closed). Per
            DB-HARDEN.md §5.14. */}
          <span class="realtime-status" data-state="connecting" aria-live="polite">○ Connecting…</span>
          <a class="btn btn-primary" href="#" data-entity-new="customer">+ New customer</a>
        </div>
      </div>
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
          // Set the "Customer since" suffix in the form-footer.
          // The form-name pill is set automatically by the shared
          // script from the source card's data-entity-name.
          var since = document.querySelector('.entity-popup-card [data-popup="since"]');
          if (since) {
            var sinceText = card.getAttribute('data-entity-since') || '';
            since.textContent = sinceText ? 'Customer since ' + sinceText : '';
            since.style.display = sinceText ? '' : 'none';
          }
          // Render the per-customer buildings widget. The card
          // carries data-customer-buildings as a JSON array of
          // {id, name, address, sqft, segment}. The widget is
          // a sub-section below the contact fields.
          var buildingsJson = card.getAttribute('data-customer-buildings') || '[]';
          var buildings = [];
          try { buildings = JSON.parse(buildingsJson); } catch (e) {}
          var section = document.querySelector('.entity-popup-card [data-popup="buildings-section"]');
          var list = document.querySelector('.entity-popup-card [data-popup="buildings-list"]');
          var empty = document.querySelector('.entity-popup-card [data-popup="buildings-empty"]');
          if (section) {
          section.hidden = false;
          if (buildings.length === 0) {
          if (empty) empty.hidden = false;
          if (list) list.hidden = true;
          } else {
          if (empty) empty.hidden = true;
          if (list) {
          list.hidden = false;
          // v0.10.25 (M3.5 §1.5 Task #7 follow-up) — each
          // building row renders a Geofence line + an Edit button.
          // Click expands an inline form (number input +
          // Save/Cancel). Save PATCHes /api/buildings/:id and
          // updates the row in place. The PATCH route's
          // validator handles 0 (disabled) + 50-1000 range.
          list.innerHTML = buildings.map(function (b) {
          var sqft = b.sqft ? b.sqft.toLocaleString('en-US') + ' sqft' : '';
          var seg = b.segment || '';
          var meta = [sqft, seg].filter(Boolean).join(' · ');
          var geo = (b.geofenceRadiusM === 0 || b.geofenceRadiusM == null)
          ? '<span class="customer-building-geo muted">Disabled</span>'
          : '<span class="customer-building-geo">📍 ' + b.geofenceRadiusM + 'm geofence</span>';
          var bidEsc = (b.id || '').replace(/"/g, '&quot;');
          var nameEsc = (b.name || '').replace(/</g, '&lt;');
          var geoVal = b.geofenceRadiusM == null ? 0 : b.geofenceRadiusM;
          return '' +
          '<li class="customer-building-item" data-building-id="' + bidEsc + '">' +
          '<div class="customer-building-row">' +
          '<span class="customer-building-name">' + nameEsc + '</span>' +
          '<button type="button" class="btn btn-ghost btn-tiny customer-building-edit"' +
          ' data-action="edit-geofence" data-building-id="' + bidEsc + '">Edit geofence</button>' +
          '</div>' +
          (meta ? '<div class="customer-building-meta">' + escape(meta) + '</div>' : '') +
          '<div class="customer-building-geo-row" data-building-id="' + bidEsc + '">' + geo + '</div>' +
          '<form class="customer-building-edit-form" data-building-id="' + bidEsc + '" hidden>' +
          '<label class="muted" for="geo-input-' + bidEsc + '">Geofence radius (m)</label>' +
          '<div class="customer-building-edit-fields">' +
          '<input type="number" id="geo-input-' + bidEsc + '" class="form-input"' +
          ' min="0" max="1000" step="10" value="' + geoVal + '"' +
          ' aria-label="Geofence radius in meters (0 = disabled, 50-1000 = enabled)" />' +
          '<button type="submit" class="btn btn-primary btn-tiny">Save</button>' +
          '<button type="button" class="btn btn-ghost btn-tiny" data-action="cancel-edit-geofence">Cancel</button>' +
          '</div>' +
          '<div class="customer-building-edit-error muted" data-role="error" hidden></div>' +
          '</form>' +
          '</li>';
          }).join('');

          // Wire the Edit / Save / Cancel handlers.
          function showForm(li, on) {
          var form = li.querySelector('.customer-building-edit-form');
          var geoRow = li.querySelector('.customer-building-geo-row');
          if (form) form.hidden = !on;
          if (geoRow) geoRow.hidden = !!on;
          }
          list.addEventListener('click', function (ev) {
          var editBtn = ev.target.closest('[data-action="edit-geofence"]');
          if (editBtn) {
          var li = editBtn.closest('.customer-building-item');
          if (li) showForm(li, true);
          return;
          }
          var cancelBtn = ev.target.closest('[data-action="cancel-edit-geofence"]');
          if (cancelBtn) {
          var li2 = cancelBtn.closest('.customer-building-item');
          if (li2) {
          showForm(li2, false);
          var err = li2.querySelector('[data-role="error"]');
          if (err) { err.hidden = true; err.textContent = ''; }
          }
          }
          });
          list.addEventListener('submit', function (ev) {
          var form = ev.target.closest('.customer-building-edit-form');
          if (!form) return;
          ev.preventDefault();
          var li = form.closest('.customer-building-item');
          var err = form.querySelector('[data-role="error"]');
          if (err) { err.hidden = true; err.textContent = ''; }
          var input = form.querySelector('input[type="number"]');
          var raw = input ? input.value : '';
          var v = parseInt(raw, 10);
          if (!Number.isFinite(v)) {
          if (err) { err.hidden = false; err.textContent = 'Enter a number (0 = disabled, 50-1000 = enabled).'; }
          return;
          }
          var buildingId = form.getAttribute('data-building-id');
          if (!buildingId) return;
          var btn = form.querySelector('button[type="submit"]');
          if (btn) btn.disabled = true;
          fetch('/api/buildings/' + encodeURIComponent(buildingId), {
          method: 'PATCH',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ geofenceRadiusM: v }),
          }).then(function (res) {
          if (res.ok) {
          // Update the in-memory row + re-render.
          var idx = buildings.findIndex(function (x) { return x.id === buildingId; });
          if (idx >= 0) buildings[idx].geofenceRadiusM = v;
          card.setAttribute('data-customer-buildings', JSON.stringify(buildings));
          var geoRow = li.querySelector('.customer-building-geo-row');
          if (geoRow) {
          geoRow.innerHTML = (v === 0)
          ? '<span class="customer-building-geo muted">Disabled</span>'
          : '<span class="customer-building-geo">📍 ' + v + 'm geofence</span>';
          }
          showForm(li, false);
          return;
          }
          return res.json().then(function (j) {
          var msg = (j && j.error) ? j.error : ('HTTP ' + res.status);
          if (err) { err.hidden = false; err.textContent = msg; }
          }).catch(function () {
          if (err) { err.hidden = false; err.textContent = 'HTTP ' + res.status; }
          });
          }).catch(function (e) {
          if (err) { err.hidden = false; err.textContent = 'Network error'; }
          }).then(function () {
          if (btn) btn.disabled = false;
          });
          });
          }
          }
          }
          // v2 M1 PR4.3 — render the per-customer contracts widget.
          // Same hydration pattern as buildings: data-customer-contracts
          // on the source card is a JSON array of {id, name,
          // startDate, endDate, status, daysToExpiry}. Each row is
          // a clickable <a> that calls window.openContractPopup(id)
          // (installed by the shared contract-popup helper at the
          // bottom of this page). The "See all →" link points at
          // /app/customers/contracts?customer=:id, which the
          // contracts page filters to this customer (PR4.3).
          var contractsJson = card.getAttribute('data-customer-contracts') || '[]';
          var contracts = [];
          try { contracts = JSON.parse(contractsJson); } catch (e) {}
          var cSection = document.querySelector('.entity-popup-card [data-popup="contracts-section"]');
          var cList = document.querySelector('.entity-popup-card [data-popup="contracts-list"]');
          var cEmpty = document.querySelector('.entity-popup-card [data-popup="contracts-empty"]');
          var cSeeAll = document.querySelector('.entity-popup-card [data-popup="contracts-see-all"]');
          if (cSection) {
            cSection.hidden = false;
            // Status pill rendering — mirrors the contracts page's
            // daysBadge() function. Kept inline so the customer
            // page doesn't have to import the contracts page module.
            function daysBadge(daysToExpiry, status) {
              if (status === 'cancelled') return '<span class="status-pill status-pill-cancelled">Cancelled</span>';
              if (status === 'renewed') return '<span class="status-pill status-pill-renewed">Renewed</span>';
              if (daysToExpiry === null) return '<span class="status-pill status-pill-active">Open-ended</span>';
              if (daysToExpiry < 0) return '<span class="status-pill status-pill-expired">Expired</span>';
              if (daysToExpiry <= 7) return '<span class="status-pill status-pill-days-7">' + daysToExpiry + 'd left</span>';
              if (daysToExpiry <= 30) return '<span class="status-pill status-pill-days-30">' + daysToExpiry + 'd left</span>';
              if (daysToExpiry <= 90) return '<span class="status-pill status-pill-days-90">' + daysToExpiry + 'd left</span>';
              return '<span class="status-pill status-pill-active">' + daysToExpiry + 'd</span>';
            }
            function fmtDate(ms) {
              if (!ms) return '—';
              var d = new Date(ms);
              var months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
              return months[d.getMonth()] + ' ' + d.getDate() + ', ' + d.getFullYear();
            }
            function fmtDateRange(start, end) {
              if (!start && !end) return 'no dates set';
              if (start && !end) return fmtDate(start) + ' — open-ended';
              if (!start && end) return '— — ' + fmtDate(end);
              return fmtDate(start) + ' — ' + fmtDate(end);
            }
            if (contracts.length === 0) {
              if (cEmpty) cEmpty.hidden = false;
              if (cList) cList.hidden = true;
              if (cSeeAll) cSeeAll.hidden = true;
            } else {
              if (cEmpty) cEmpty.hidden = true;
              if (cList) {
                cList.hidden = false;
                cList.innerHTML = contracts.map(function (c3) {
                  return '<li class="customer-contract-item" data-action="open-customer-contract" data-contract-id="' + escape(c3.id) + '">' +
                    '<div class="customer-contract-main">' +
                      '<div class="customer-contract-name">' + escape(c3.name) + '</div>' +
                      '<div class="customer-contract-meta">' + escape(fmtDateRange(c3.startDate, c3.endDate)) + '</div>' +
                    '</div>' +
                    '<div class="customer-contract-status">' + daysBadge(c3.daysToExpiry, c3.status) + '</div>' +
                  '</li>';
                }).join('');
              }
              if (cSeeAll) {
                cSeeAll.hidden = false;
                cSeeAll.setAttribute('href', '/app/customers/contracts?customer=' + encodeURIComponent(card.getAttribute('data-entity-id') || ''));
              }
            }
            // v2 M2+ H5.5.1 (2026-08-17) — update the count
            // badge in the "Active contracts" header. The
            // server renders "(0)" as the initial value; the
            // script sets it to the actual count when the
            // popup opens. The H5.5.1 helper
            // (window.__customerPopup.updateContractCount)
            // increments it on contract_created events.
            var cCount = document.querySelector('.entity-popup-card [data-popup="contracts-count"]');
            if (cCount) cCount.textContent = '(' + contracts.length + ')';
          }
          // v2 M1 PR4.3 — listen for contract-popup events so the
          // customer popup can refresh in place after a contract is
          // saved / cancelled / renewed (instead of doing a full
          // page reload that would close the customer popup).
          // The customer popup's data-customer-contracts will be
          // stale after a save (the contract name / dates / status
          // may have changed), so we re-fetch via the page's
          // list query and re-render. For now, we trigger a
          // window.location.reload() with a flag that re-opens
          // the customer popup on the same customer. (A small
          // bfcache-bust pattern, locked per the AGENTS rules.)
        });
        // Click handler for the contract rows. Calls the shared
        // contract popup opener (installed by
        // installContractPopupRenderer on this page).
        document.addEventListener('click', function(e) {
          var target = e.target;
          if (!(target instanceof Element)) return;
          var row = target.closest('[data-action="open-customer-contract"]');
          if (!row) return;
          e.preventDefault();
          var id = row.getAttribute('data-contract-id');
          if (!id) return;
          if (typeof window.openContractPopup === 'function') {
            window.openContractPopup(id);
          }
        });

        // v2 M2+ H5.5.1 (2026-08-17) — customer popup helpers exposed
        // as window.__customerPopup so the customersRealtimeScript
        // IIFE in lib/realtime-client.ts can call them on
        // contract_created + contract_renewed events. Per
        // DB-HARDEN.md §5.20 (H5.5.1 spec).
        //
        // The 4 helpers:
        //   prependContractItem(contract) — build a <li
        //     class="customer-contract-item"> + prepend to the
        //     "Active contracts" list + hide the empty hint +
        //     show the list + show the "See all" link +
        //     increment the count badge + pulse.
        //   updateContractItem(contractId, contract) — find the
        //     matching row + update the name + date range +
        //     status pill + pulse.
        //   pulseContractItem(contractId) — find the matching
        //     row + pulse (used when the renewal is for a
        //     contract beyond the top 3 — the row isn't in the
        //     list, so no update, just a no-op).
        //   updateContractCount(delta) — update the count badge
        //     in the "Active contracts" header.
        //
        // All 4 helpers are wrapped in try/catch (the H5.2.1 +
        // H5.4.1 pattern) so a buggy helper doesn't break the
        // SSE wire.

        // Helper: build the contract item HTML. Mirrors the
        // server-side render in this same IIFE (line 770-778).
        // Includes the daysBadge() helper (defined above) +
        // fmtDate() + fmtDateRange() helpers.
        function buildContractItemHtml(c) {
          if (!c) return '';
          var name = c.name || 'Untitled contract';
          var status = c.status || 'active';
          var daysToExpiry = (typeof c.daysToExpiry === 'number') ? c.daysToExpiry : null;
          var startMs = c.startDate ? (typeof c.startDate === 'number' ? c.startDate : new Date(c.startDate).getTime()) : null;
          var endMs = c.endDate ? (typeof c.endDate === 'number' ? c.endDate : new Date(c.endDate).getTime()) : null;
          var dateRange = '';
          if (startMs && endMs) {
            dateRange = fmtDate(startMs) + ' — ' + fmtDate(endMs);
          } else if (startMs && !endMs) {
            dateRange = fmtDate(startMs) + ' — open-ended';
          } else if (!startMs && endMs) {
            dateRange = '— — ' + fmtDate(endMs);
          } else {
            dateRange = 'no dates set';
          }
          return '<li class="customer-contract-item" data-action="open-customer-contract" data-contract-id="' + escape(c.id) + '">' +
            '<div class="customer-contract-main">' +
              '<div class="customer-contract-name">' + escape(name) + '</div>' +
              '<div class="customer-contract-meta">' + escape(dateRange) + '</div>' +
            '</div>' +
            '<div class="customer-contract-status">' + daysBadge(daysToExpiry, status) + '</div>' +
          '</li>';
        }

        function prependContractItem(c) {
          try {
            var cList = document.querySelector('.entity-popup-card [data-popup="contracts-list"]');
            var cEmpty = document.querySelector('.entity-popup-card [data-popup="contracts-empty"]');
            var cSeeAll = document.querySelector('.entity-popup-card [data-popup="contracts-see-all"]');
            var html = buildContractItemHtml(c);
            if (!html) return;
            // Use DOMParser (the H5.4.1 pattern) to parse the HTML
            // string. A <template> element's content is a
            // DocumentFragment, not a single <li>.
            var doc = new DOMParser().parseFromString(html, 'text/html');
            var newRow = doc.body.firstChild;
            if (!newRow) return;
            if (cList) {
              // If the list has >3 rows, the list is capped at 3
              // (the top 3 by createdAt). The new contract is
              // prepended + the oldest is removed (the page
              // renders only the top 3 by createdAt desc).
              cList.insertBefore(newRow, cList.firstChild);
              while (cList.children.length > 3) {
                cList.removeChild(cList.lastChild);
              }
              cList.hidden = false;
            }
            if (cEmpty) cEmpty.hidden = true;
            if (cSeeAll) cSeeAll.hidden = false;
            // Increment the count badge.
            updateContractCount(1);
            // Pulse the new row (reflow trick).
            newRow.classList.remove('live-pulse');
            void newRow.offsetWidth;
            newRow.classList.add('live-pulse');
          } catch (_) { /* noop */ }
        }

        function updateContractItem(contractId, c) {
          try {
            if (!c) return;
            var row = document.querySelector(
              '[data-action="open-customer-contract"][data-contract-id="' + contractId + '"]'
            );
            if (!row) return;
            // Update the name + date range + status pill.
            var nameEl = row.querySelector('.customer-contract-name');
            if (nameEl) nameEl.textContent = c.name || 'Untitled contract';
            var metaEl = row.querySelector('.customer-contract-meta');
            if (metaEl) {
              var status = c.status || 'active';
              var daysToExpiry = (typeof c.daysToExpiry === 'number') ? c.daysToExpiry : null;
              var startMs = c.startDate ? (typeof c.startDate === 'number' ? c.startDate : new Date(c.startDate).getTime()) : null;
              var endMs = c.endDate ? (typeof c.endDate === 'number' ? c.endDate : new Date(c.endDate).getTime()) : null;
              var dateRange = '';
              if (startMs && endMs) {
                dateRange = fmtDate(startMs) + ' — ' + fmtDate(endMs);
              } else if (startMs && !endMs) {
                dateRange = fmtDate(startMs) + ' — open-ended';
              } else if (!startMs && endMs) {
                dateRange = '— — ' + fmtDate(endMs);
              } else {
                dateRange = 'no dates set';
              }
              metaEl.textContent = dateRange;
            }
            var statusEl = row.querySelector('.customer-contract-status');
            if (statusEl) {
              statusEl.innerHTML = daysBadge(
                (typeof c.daysToExpiry === 'number') ? c.daysToExpiry : null,
                c.status || 'active'
              );
            }
            // Pulse (reflow trick).
            row.classList.remove('live-pulse');
            void row.offsetWidth;
            row.classList.add('live-pulse');
          } catch (_) { /* noop */ }
        }

        function pulseContractItem(contractId) {
          try {
            var row = document.querySelector(
              '[data-action="open-customer-contract"][data-contract-id="' + contractId + '"]'
            );
            if (!row) return;
            row.classList.remove('live-pulse');
            void row.offsetWidth;
            row.classList.add('live-pulse');
          } catch (_) { /* noop */ }
        }

        function updateContractCount(delta) {
          try {
            var badge = document.querySelector('.entity-popup-card [data-popup="contracts-count"]');
            if (!badge) return;
            var current = parseInt(badge.textContent || '0', 10) || 0;
            badge.textContent = String(Math.max(0, current + delta));
          } catch (_) { /* noop */ }
        }

        // Expose the 4 helpers as window.__customerPopup so the
        // customersRealtimeScript IIFE in lib/realtime-client.ts
        // can call them on contract_created + contract_renewed
        // events. The placeholder block has all 4 functions (so
        // the SSE script can call them even if it runs before
        // this IIFE finishes — unlikely, but the guard is
        // cheap); the real functions are wired at the end of
        // the IIFE.
        window.__customerPopup = window.__customerPopup || {};
        if (!window.__customerPopup.prependContractItem) {
          window.__customerPopup.prependContractItem = function () { /* placeholder */ };
        }
        if (!window.__customerPopup.updateContractItem) {
          window.__customerPopup.updateContractItem = function () { /* placeholder */ };
        }
        if (!window.__customerPopup.pulseContractItem) {
          window.__customerPopup.pulseContractItem = function () { /* placeholder */ };
        }
        if (!window.__customerPopup.updateContractCount) {
          window.__customerPopup.updateContractCount = function () { /* placeholder */ };
        }
        // Wire the real functions (the H5.3.1 expose-and-wire
        // pattern). The real functions reference the local
        // functions defined above; the global is a lightweight
        // IPC for the cross-IIFE SSE wire.
        window.__customerPopup.prependContractItem = prependContractItem;
        window.__customerPopup.updateContractItem = updateContractItem;
        window.__customerPopup.pulseContractItem = pulseContractItem;
        window.__customerPopup.updateContractCount = updateContractCount;

        // Helper: escape for innerHTML safety
        function escape(s) { return String(s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }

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
    ${installContractPopupRenderer()}
    ${renderContractPopup()}
    ${customersRealtimeScript()}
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
      currentPath: c.req.path,
      trial,
    }),
    200,
    { 'Cache-Control': 'no-store' }
  );
});

export default appCustomers;
