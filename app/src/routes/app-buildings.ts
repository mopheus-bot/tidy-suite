/**
 * /app/buildings — Building list (cream cards).
 *
 * Server-rendered HTML. List of buildings with name, address, customer,
 * segment, sqft, # areas. "+ New building" shows an inline create form.
 * Each card has a "+ Bid" action (pre-fills the bid builder with this
 * building) and a Delete action.
 *
 * v0.9: redesigned from a sortable table to cream cards to match the
 * dashboard. Sort moved to a dropdown in the filter bar.
 */
import { Hono } from 'hono';
import { and, asc, desc, eq, like, or, sql } from 'drizzle-orm';
import { getDb } from '../db/client';
import { createAuth } from '../lib/auth';
import * as schema from '../db/schema';
import type { Env } from '../lib/env';
import { loadUserOrgs, getTrialState } from '../lib/auth-middleware';
import { escape, renderShell, type SessionUser, type OrgSummary } from '../lib/page';
import { readListParams, searchForm, type SortDir, sortDropdown as sharedSortDropdown } from '../lib/list';

const appBuildings = new Hono<{
  Bindings: Env;
  Variables: { user: SessionUser | null };
}>();

appBuildings.use('*', async (c, next) => {
  try {
    const ba = createAuth(c.env);
    const session = await ba.api.getSession({ headers: c.req.raw.headers });
    c.set('user', (session?.user as SessionUser) ?? null);
  } catch {
    c.set('user', null);
  }
  await next();
});

type SortField = 'name' | 'address' | 'segment' | 'sqft' | 'created';
const SORT_FIELDS = ['name', 'address', 'segment', 'sqft', 'created'] as const;
// Default sort: most recent (locked 2026-08-10 — see DESIGN.md §3.5).
// The dropdown's "Newest first" is the default selection. Most users
// want to see what they just added; alphabetical is a fallback for
// when they know what they're looking for.
const DEFAULT_SORT: readonly [SortField, SortDir] = ['created', 'desc'];
// Note: the /app/buildings top-level route is killed per
// NAV-RESTRUCTURE.md §5.1 — buildings live inside customers at
// /app/pipeline/customers?building=:id. This file is no longer
// registered as a route (only imported by src/index.ts as a
// dead import). The BASE is kept here as /app/pipeline/customers
// so the page renders correctly if the route is ever revived.
const BASE = '/app/pipeline/customers';

const BUILDING_SORT_OPTIONS = [
  { value: 'created-desc', label: 'Newest first' },
  { value: 'created-asc', label: 'Oldest first' },
  { value: 'name-asc', label: 'Name A–Z' },
  { value: 'name-desc', label: 'Name Z–A' },
  { value: 'address-asc', label: 'Address (grouped by ZIP)' },
  { value: 'sqft-desc', label: 'Largest first' },
  { value: 'sqft-asc', label: 'Smallest first' },
] as const;
const BUILDING_SORT_DEFAULT = 'created-desc';

function sortDropdown(qs: URLSearchParams, base: string): string {
  return sharedSortDropdown(qs, base, BUILDING_SORT_OPTIONS, BUILDING_SORT_DEFAULT);
}

appBuildings.get('/', async (c) => {
  const user = c.get('user');
  if (!user) return c.redirect('/app');

  const db = getDb(c.env.DB);
  const { orgs: userOrgs } = await loadUserOrgs(c, user);
  if (userOrgs.length === 0) return c.redirect('/app');
  const orgId = userOrgs.find((o) => o.isActive)?.id ?? userOrgs[0]!.id;

  const qs = new URL(c.req.url).searchParams;
  const { q, sort, dir } = readListParams(qs, SORT_FIELDS, DEFAULT_SORT);

  // Pull all customers for the picker.
  const customers = await db
    .select({ id: schema.customers.id, name: schema.customers.name })
    .from(schema.customers)
    .where(eq(schema.customers.orgId, orgId))
    .orderBy(asc(schema.customers.name));

  // Pull all building-layout templates (Level 2) for the "Building
  // type" dropdown. Templates are global seed data — not org-scoped.
  // Each option carries a `data-applies` attribute so the segment-
  // change handler can filter the dropdown client-side.
  const allTemplates = await db
    .select()
    .from(schema.buildingTemplates)
    .orderBy(asc(schema.buildingTemplates.label));
  const templateOptionsHtml = allTemplates
    .map((t) => `<option value="${escape(t.segment)}" data-applies="${escape(t.appliesTo)}">${escape(t.label)}</option>`)
    .join('');
  // A lookup from template_segment -> label for list-view rendering.
  const templateLabelBySegment: Record<string, string> = {};
  for (const t of allTemplates) templateLabelBySegment[t.segment] = t.label;

  // Pull all buildings with their area counts.
  const filters = [eq(schema.buildings.orgId, orgId)];
  if (q) {
    // Search across every visible text column — name, address, notes.
    filters.push(
      or(
        like(schema.buildings.name, `%${q}%`),
        like(schema.buildings.address, `%${q}%`),
        like(schema.buildings.notes, `%${q}%`),
      )!
    );
  }

  // Address sort uses the normalized zip_code column so rows cluster
  // by neighborhood. Tie-break on address for stable order when
  // multiple rows share a zip.
  const sortCol =
    sort === 'name' ? schema.buildings.name :
    sort === 'address' ? schema.buildings.zipCode :
    sort === 'segment' ? schema.buildings.segment :
    sort === 'sqft' ? schema.buildings.sqft :
    schema.buildings.createdAt;
  const order = dir === 'asc' ? asc(sortCol) : desc(sortCol);

  const buildingRows = await db
    .select({
      id: schema.buildings.id,
      name: schema.buildings.name,
      address: schema.buildings.address,
      sqft: schema.buildings.sqft,
      numRooms: schema.buildings.numRooms,
      segment: schema.buildings.segment,
      customerId: schema.buildings.customerId,
      // v2 M4 Session 3 (2026-08-23) — prospectId is needed for
      // the "Draft buildings" filter (customerId IS NULL AND
      // prospectId IS NULL is the draft signal from the iOS
      // "New building" flow).
      prospectId: schema.buildings.prospectId,
      // Level 2 / LLM-SHIFT-PLAN.md: building-layout template.
      templateSegment: schema.buildings.templateSegment,
      // Edit-form pre-fill.
      notes: schema.buildings.notes,
    })
    .from(schema.buildings)
    .where(and(...filters))
    .orderBy(order, asc(schema.buildings.address));

  // Area counts per building (single query).
  const areaCounts = new Map<string, number>();
  if (buildingRows.length > 0) {
    const counts = await db
      .select({
        buildingId: schema.areas.buildingId,
        n: sql<number>`COUNT(*)`.as('n'),
      })
      .from(schema.areas)
      .groupBy(schema.areas.buildingId);
    for (const c2 of counts) {
      if (c2.buildingId) areaCounts.set(c2.buildingId, Number(c2.n));
    }
  }

  const customerNameById = new Map(customers.map((c2) => [c2.id, c2.name]));

  const showCreate = c.req.query('new') === '1';
  const editId = c.req.query('edit');
  // Resolve the building being edited (if any) for the inline edit form.
  // The list query already loaded all buildings; we just find by id.
  const editingBuilding = editId ? buildingRows.find((b) => b.id === editId) ?? null : null;

  const customerOptions = customers.length === 0
    ? '<option value="">— no customers yet —</option>'
    : '<option value="">— none —</option>' + customers.map((c2) => `<option value="${escape(c2.id)}">${escape(c2.name)}</option>`).join('');

  const createForm = showCreate
    ? `<form class="cream-card-sm" id="building-create-form" style="margin-top:24px;">
        <div class="profile-grid">
          <div class="field">
            <label>Name *</label>
            <input type="text" name="name" required maxlength="200" placeholder="e.g. Tower B — 1500 Broadway" autocomplete="off" />
          </div>
          <div class="field">
            <label>Address</label>
            <input type="text" name="address" maxlength="500" autocomplete="street-address" />
          </div>
          <div class="field">
            <label>Customer</label>
            <select name="customerId" autocomplete="off">${customerOptions}</select>
          </div>
          <div class="field">
            <label>Segment</label>
            <select name="segment" id="building-segment" autocomplete="off">
              <option value="commercial" selected>Commercial</option>
              <option value="residential">Residential</option>
            </select>
          </div>
          <div class="field">
            <label>Building type <span class="field-hint" style="margin-left:4px;">(Level 2 template)</span></label>
            <select name="templateSegment" id="building-template-segment" autocomplete="off">
              <option value="">— none (skip template) —</option>
              ${templateOptionsHtml}
            </select>
            <span class="field-hint">Picking a type populates this building's areas from the template on save. Sqft is split across areas using each area's percentage.</span>
          </div>
          <div class="field">
            <label>Total sqft</label>
            <input type="number" name="sqft" min="0" max="999999999" step="1" inputmode="numeric" placeholder="e.g. 25000" />
          </div>
          <div class="field">
            <label># rooms</label>
            <input type="number" name="numRooms" min="0" max="999999" step="1" inputmode="numeric" placeholder="e.g. 47" />
          </div>
        </div>
        <div class="field">
          <label>Notes</label>
          <textarea name="notes" rows="3" maxlength="2000" placeholder="Internal notes" autocomplete="off"></textarea>
        </div>
        <div style="margin-top:16px;display:flex;gap:8px;align-items:center;">
          <button type="submit" class="btn btn-cta">Create building</button>
          <a class="btn btn-ghost" href="/app/pipeline/customers">Cancel</a>
          <span class="field-hint" data-status></span>
        </div>
      </form>`
    : '';

  // Inline edit form (Level 2 — re-pick template affordance for
  // existing buildings). Mirrors the create form but pre-populated
  // and POSTs to PATCH /api/buildings/:id. Triggered by ?edit=ID.
  const editForm = editingBuilding
    ? `<form class="cream-card-sm" id="building-edit-form" style="margin-top:24px;" data-building-id="${escape(editingBuilding.id)}">
        <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:12px;">
          <div>
            <div class="card-label" style="margin:0;">Edit building</div>
            <div class="card-sub">${escape(editingBuilding.name)}</div>
          </div>
          <a class="btn btn-ghost" href="/app/pipeline/customers">Cancel</a>
        </div>
        <div class="profile-grid">
          <div class="field">
            <label>Name *</label>
            <input type="text" name="name" required maxlength="200" value="${escape(editingBuilding.name)}" autocomplete="off" />
          </div>
          <div class="field">
            <label>Address</label>
            <input type="text" name="address" maxlength="500" value="${escape(editingBuilding.address ?? '')}" autocomplete="street-address" />
          </div>
          <div class="field">
            <label>Customer</label>
            <select name="customerId" autocomplete="off">${customers.length === 0
              ? '<option value="">— no customers yet —</option>'
              : '<option value="">— none —</option>' + customers.map((c2) => `<option value="${escape(c2.id)}"${c2.id === editingBuilding.customerId ? ' selected' : ''}>${escape(c2.name)}</option>`).join('')}</select>
          </div>
          <div class="field">
            <label>Segment</label>
            <select name="segment" id="building-edit-segment" autocomplete="off">
              <option value="commercial"${editingBuilding.segment === 'commercial' ? ' selected' : ''}>Commercial</option>
              <option value="residential"${editingBuilding.segment === 'residential' ? ' selected' : ''}>Residential</option>
            </select>
          </div>
          <div class="field">
            <label>Building type <span class="field-hint" style="margin-left:4px;">(Level 2 template)</span></label>
            <select name="templateSegment" id="building-edit-template-segment" autocomplete="off">
              <option value=""${!editingBuilding.templateSegment ? ' selected' : ''}>— none (skip template) —</option>
              ${allTemplates.map((t) => `<option value="${escape(t.segment)}" data-applies="${escape(t.appliesTo)}"${t.segment === editingBuilding.templateSegment ? ' selected' : ''}>${escape(t.label)}</option>`).join('')}
            </select>
            <span class="field-hint">${editingBuilding.templateSegment
              ? `Currently linked: ${escape(templateLabelBySegment[editingBuilding.templateSegment] ?? editingBuilding.templateSegment)}. Changing this will replace the building's saved areas with the new template's defaults.`
              : 'Picking a type will populate this building\'s areas from the template.'}</span>
          </div>
          <div class="field">
            <label>Total sqft</label>
            <input type="number" name="sqft" min="0" max="999999999" step="1" inputmode="numeric" value="${editingBuilding.sqft ?? ''}" />
          </div>
          <div class="field">
            <label># rooms</label>
            <input type="number" name="numRooms" min="0" max="999999" step="1" inputmode="numeric" value="${editingBuilding.numRooms ?? ''}" />
          </div>
        </div>
        <div class="field">
          <label>Notes</label>
          <textarea name="notes" rows="3" maxlength="2000" autocomplete="off">${escape(editingBuilding.notes ?? '')}</textarea>
        </div>
        <div style="margin-top:16px;display:flex;gap:8px;align-items:center;">
          <button type="submit" class="btn btn-cta">Save changes</button>
          <a class="btn btn-ghost" href="/app/pipeline/customers">Cancel</a>
          <span class="field-hint" data-status></span>
        </div>
      </form>`
    : '';

  const tableBody = buildingRows.length === 0
    ? `<div class="cream-card-sm" style="margin-bottom:16px;">
        <div class="filter-bar">
          <h2 style="margin:0;font-size:18px;">All buildings <span class="muted">(0)</span></h2>
          ${sortDropdown(qs, BASE)}
          ${searchForm(qs, BASE, { placeholder: 'Search name, address, notes…' })}
        </div>
      </div>
      <div class="table-empty">
        <h2 style="margin:0 0 8px;font-size:20px;">No buildings yet</h2>
        <p style="margin:0 0 20px;">A building is a job site — an address with rooms you can bid on.</p>
      </div>`
    : `<div class="cream-card-sm" style="margin-bottom:16px;">
        <div class="filter-bar">
          <h2 style="margin:0;font-size:18px;">All buildings <span class="muted">(${buildingRows.length})</span></h2>
          ${sortDropdown(qs, BASE)}
          ${searchForm(qs, BASE, { placeholder: 'Search name, address, notes…' })}
        </div>
      </div>
      <ul class="building-list" aria-label="Buildings">
          ${buildingRows.map((b) => {
            const customerName = b.customerId ? customerNameById.get(b.customerId) : null;
            const areaCount = areaCounts.get(b.id) ?? 0;
            const templateLabel = b.templateSegment ? templateLabelBySegment[b.templateSegment] : null;
            return `<li class="building-card" data-building-id="${escape(b.id)}">
              <div class="building-card-info">
                <div class="building-card-name">${escape(b.name)}</div>
                <div class="building-card-address">${b.address ? escape(b.address) : '<span style="color: #4a4458">—</span>'}</div>
                ${templateLabel
                  ? `<div class="building-card-template">
                       ${escape(templateLabel)} template
                       <a class="building-card-template-action" href="/app/pipeline/customers?building=${encodeURIComponent(b.id)}&edit=template" title="Change template">Change</a>
                     </div>`
                  : `<div class="building-card-template building-card-template-missing">
                       <a class="building-card-template-action" href="/app/pipeline/customers?building=${encodeURIComponent(b.id)}&edit=template" title="Pick a layout template">+ Pick template</a>
                     </div>`}
              </div>
              <div>
                <div style="text-align:center;margin-bottom:6px;">
                  <span class="building-card-segment building-card-segment-${escape(b.segment)}">${escape(b.segment)}</span>
                </div>
                <div class="building-card-stats-label" style="text-align:center;">
                  ${customerName ? escape(customerName) : '<span style="color: #4a4458">—</span>'}
                </div>
              </div>
              <div>
                <div class="building-card-stats">${b.sqft ? `${b.sqft.toLocaleString('en-US')} sqft` : '<span style="color: #4a4458">—</span>'}</div>
                <div class="building-card-stats-label">${areaCount} ${areaCount === 1 ? 'area' : 'areas'}</div>
                <div class="building-card-actions">
                  <a class="building-card-action" href="/app/pipeline/bids/generator?buildingId=${encodeURIComponent(b.id)}">+ Bid</a>
                  <a class="building-card-action" href="/app/pipeline/customers?building=${encodeURIComponent(b.id)}&edit=1">Edit</a>
                  <button type="button" class="building-card-action building-card-action-danger" data-action="delete">Delete</button>
                </div>
              </div>
            </li>`;
          }).join('')}
        </ul>

      // v2 M4 Session 3 (2026-08-23) — "Draft buildings" section.
      // Surfaces buildings where customerId IS NULL AND
      // prospectId IS NULL (the iOS "New building" flow's signal).
      // Shows up at the top of the page with a yellow badge so the
      // office knows which buildings need customer/prospect info
      // filled in.
      ${(() => {
        const draftBuildings = buildingRows.filter((b) => !b.customerId && !b.prospectId);
        if (draftBuildings.length === 0) return '';
        return `
        <div class="cream-card-sm" style="margin-bottom:16px;border-left: 4px solid #f59e0b;">
          <div class="filter-bar">
            <h2 style="margin:0;font-size:18px;">
              <span class="draft-badge" style="background:#f59e0b;color:#000;padding:2px 8px;border-radius:4px;font-size:12px;font-weight:bold;margin-right:8px;">DRAFT</span>
              Draft buildings <span class="muted">(${draftBuildings.length})</span>
            </h2>
            <span class="muted" style="font-size:13px;">Need customer + prospect filled in</span>
          </div>
          <ul class="building-list" aria-label="Draft buildings">
            ${draftBuildings.map((b) => {
              const areaCount = areaCounts.get(b.id) ?? 0;
              return `<li class="building-card" data-building-id="${escape(b.id)}">
                <div class="building-card-info">
                  <div class="building-card-name">${escape(b.name)}</div>
                  <div class="building-card-address">${b.address ? escape(b.address) : '<span style="color: #4a4458">—</span>'}</div>
                </div>
                <div>
                  <div class="building-card-stats-label" style="text-align:center;color:#f59e0b;font-weight:600;">NEEDS INFO</div>
                  <div class="building-card-actions">
                    <a class="building-card-action" href="/app/pipeline/customers?building=${encodeURIComponent(b.id)}&edit=1">Fill in</a>
                  </div>
                </div>
              </li>`;
            }).join('')}
          </ul>
        </div>
        `;
      })()}`;

  const body = `
    <div class="shell">
      <div class="page-head">
        <div>
          <span class="eyebrow">${buildingRows.length} ${buildingRows.length === 1 ? 'building' : 'buildings'}</span>
          <h1>Buildings</h1>
          <p class="page-sub">Job sites with rooms, sqft, surfaces. Use them in bids.</p>
        </div>
        <a class="btn btn-primary" href="/app/pipeline/customers?new=building">+ New building</a>
      </div>

      ${createForm}
      ${editForm}
      ${tableBody}
    </div>

    <script>
      (function () {
        // Pre-flight validation for the building create + edit forms.
        // Mirrors the server-side checks in /api/buildings (validateBuilding):
        //   - name required, ≤ 200 chars
        //   - address optional, ≤ 500 chars
        //   - sqft, numRooms: optional, non-negative integers, ≤ 9 digits
        //   - notes: optional, ≤ 2000 chars
        // Returns a list of human-readable errors. The submit handler
        // bails if any are returned.
        function validateBuildingForm(form) {
          var errors = [];
          var nameVal = (form.querySelector('input[name="name"]').value || '').trim();
          if (nameVal.length === 0) errors.push('Building name is required');
          if (nameVal.length > 200) errors.push('Building name must be ≤ 200 characters');
          var addrVal = (form.querySelector('input[name="address"]').value || '').trim();
          if (addrVal.length > 500) errors.push('Address must be ≤ 500 characters');
          var sqftRaw = form.querySelector('input[name="sqft"]').value;
          if (sqftRaw !== '' && sqftRaw !== null && sqftRaw !== undefined) {
            var sqftN = Number(sqftRaw);
            if (!Number.isFinite(sqftN) || sqftN < 0) errors.push('Total sqft must be a non-negative number');
            if (sqftN > 999999999) errors.push('Total sqft looks too large (max 9 digits)');
            if (!Number.isInteger(sqftN)) errors.push('Total sqft must be a whole number');
          }
          var roomsRaw = form.querySelector('input[name="numRooms"]').value;
          if (roomsRaw !== '' && roomsRaw !== null && roomsRaw !== undefined) {
            var roomsN = Number(roomsRaw);
            if (!Number.isFinite(roomsN) || roomsN < 0) errors.push('# rooms must be a non-negative number');
            if (roomsN > 999999) errors.push('# rooms looks too large (max 6 digits)');
            if (!Number.isInteger(roomsN)) errors.push('# rooms must be a whole number');
          }
          var notesVal = form.querySelector('textarea[name="notes"]').value || '';
          if (notesVal.length > 2000) errors.push('Notes must be ≤ 2000 characters');
          return errors;
        }

        var form = document.getElementById('building-create-form');
        if (form) {
          form.addEventListener('submit', async function (e) {
            e.preventDefault();
            var submitBtn = form.querySelector('button[type="submit"]');
            // Client-side validation. Skip the network round-trip
            // if we can see the input is bad.
            var errs = validateBuildingForm(form);
            if (errs.length > 0) {
              tidyToast(errs[0], 'error');
              return;
            }
            submitBtn.disabled = true;
            submitBtn.textContent = 'Creating…';
            // Number inputs must be parsed as numbers, not strings --
            // the server validates that r.sqft is typeof number and
            // rejects the string '25000' with "sqft must be a
            // non-negative integer" even though 25000 is a valid
            // number. Empty number inputs are dropped (the server
            // treats undefined as leave-the-column-null).
            var body = {};
            form.querySelectorAll('input, textarea, select').forEach(function (i) {
              if (!i.name) return;
              if (i.type === 'number') {
                if (i.value === '' || i.value === null || i.value === undefined) return;
                var n = Number(i.value);
                if (!Number.isFinite(n)) return;
                body[i.name] = Math.trunc(n);
              } else {
                body[i.name] = i.value;
              }
            });
            try {
              var res = await fetch('/api/buildings', {
                method: 'POST',
                credentials: 'include',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify(body)
              });
              var data = await res.json();
              if (res.ok) {
                tidyToast('Building created', 'success');
                setTimeout(function () { window.location.href = '/app/pipeline/customers'; }, 400);
              } else {
                tidyToast(data.message || data.error || 'Failed', 'error');
                submitBtn.disabled = false;
                submitBtn.textContent = 'Create building';
              }
            } catch (err) {
              tidyToast('Network error', 'error');
              submitBtn.disabled = false;
              submitBtn.textContent = 'Create building';
            }
          });
        }

        // Edit form (Level 2 — re-pick template affordance). Same
        // shape as the create form, but submits to PATCH /api/buildings/:id.
        var editForm = document.getElementById('building-edit-form');
        if (editForm) {
          editForm.addEventListener('submit', async function (e) {
            e.preventDefault();
            var submitBtn = editForm.querySelector('button[type="submit"]');
            // Same pre-flight validation as the create form.
            var errs = validateBuildingForm(editForm);
            if (errs.length > 0) {
              tidyToast(errs[0], 'error');
              return;
            }
            submitBtn.disabled = true;
            submitBtn.textContent = 'Saving…';
            var buildingId = editForm.getAttribute('data-building-id');
            var body = {};
            editForm.querySelectorAll('input, textarea, select').forEach(function (i) {
              if (!i.name) return;
              if (i.type === 'number') {
                if (i.value === '' || i.value === null || i.value === undefined) return;
                var n = Number(i.value);
                if (!Number.isFinite(n)) return;
                body[i.name] = Math.trunc(n);
              } else {
                body[i.name] = i.value;
              }
            });
            // The form collects inputs as a plain object. The
            // replaceAreas flag is set to true below if the operator
            // confirms the destructive overwrite. It's never set from
            // a form field — we add it programmatically.
            try {
              var res2 = await fetch('/api/buildings/' + buildingId, {
                method: 'PATCH',
                credentials: 'include',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify(body)
              });
              var d2 = await res2.json().catch(function () { return {}; });
              // Template behavior A: when the operator changed the
              // template AND the building has existing areas, the
              // server rejects the PATCH with 409 and asks for
              // confirmation. Show a confirm dialog; on yes, retry
              // with the replaceAreas flag set to true.
              if (res2.status === 409 && d2.error === 'areas_will_be_replaced') {
                var confirmed = confirm(
                  'This building has ' + d2.areaCount + ' saved area' + (d2.areaCount === 1 ? '' : 's') +
                  '. Replacing the template will overwrite them with the new template defaults. Continue?'
                );
                if (confirmed) {
                  body.replaceAreas = true;
                  var res3 = await fetch('/api/buildings/' + buildingId, {
                    method: 'PATCH',
                    credentials: 'include',
                    headers: { 'content-type': 'application/json' },
                    body: JSON.stringify(body)
                  });
                  var d3 = await res3.json().catch(function () { return {}; });
                  if (res3.ok) {
                    tidyToast('Building updated — areas replaced with template defaults', 'success');
                    setTimeout(function () { window.location.href = '/app/pipeline/customers'; }, 400);
                    return;
                  }
                  tidyToast((d3 && (d3.message || d3.error)) || 'Failed', 'error');
                } else {
                  tidyToast('Save canceled — template not changed', 'error');
                }
                submitBtn.disabled = false;
                submitBtn.textContent = 'Save changes';
                return;
              }
              if (res2.ok) {
                tidyToast('Building updated', 'success');
                setTimeout(function () { window.location.href = '/app/pipeline/customers'; }, 400);
              } else {
                tidyToast(d2.message || d2.error || 'Failed', 'error');
                submitBtn.disabled = false;
                submitBtn.textContent = 'Save changes';
              }
            } catch (err) {
              tidyToast('Network error', 'error');
              submitBtn.disabled = false;
              submitBtn.textContent = 'Save changes';
            }
          });

          // Same segment-driven template filter as the create form.
          var editSeg = document.getElementById('building-edit-segment');
          var editTpl = document.getElementById('building-edit-template-segment');
          function filterEditTemplates() {
            if (!editSeg || !editTpl) return;
            var seg = editSeg.value;
            editTpl.querySelectorAll('option').forEach(function (o) {
              if (!o.value) return;
              var applies = o.getAttribute('data-applies') || 'commercial';
              o.hidden = !(applies === 'both' || applies === seg);
            });
          }
          if (editSeg && editTpl) {
            editSeg.addEventListener('change', filterEditTemplates);
            filterEditTemplates();
          }
        }

        document.addEventListener('click', async function (e) {
          var btn = e.target.closest('[data-action="delete"]');
          if (!btn) return;
          var card = btn.closest('[data-building-id]');
          var id = card && card.getAttribute('data-building-id');
          if (!id) return;
          if (!confirm('Delete this building?')) return;
          btn.disabled = true;
          try {
            var res = await fetch('/api/buildings/' + id, { method: 'DELETE', credentials: 'include', headers: { 'content-type': 'application/json' }, body: JSON.stringify({}) });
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

        // Level 2: when the segment dropdown changes, filter the
        // "Building type" (template) dropdown so the operator only sees
        // templates that apply to the chosen segment. Options are
        // marked with data-applies="commercial" or "residential" or
        // "both" via the data-applies attribute set in the HTML.
        var segmentSel = document.getElementById('building-segment');
        var templateSel = document.getElementById('building-template-segment');
        function filterTemplates() {
          if (!segmentSel || !templateSel) return;
          var seg = segmentSel.value;
          var opts = templateSel.querySelectorAll('option');
          opts.forEach(function (o) {
            if (!o.value) return; // keep the "— none —" option visible
            var applies = o.getAttribute('data-applies') || 'commercial';
            o.hidden = !(applies === 'both' || applies === seg);
          });
          // If the current selection got hidden, clear it.
          var current = templateSel.querySelector('option[value="' + templateSel.value + '"]');
          if (current && current.hidden) templateSel.value = '';
        }
        if (segmentSel && templateSel) {
          segmentSel.addEventListener('change', filterTemplates);
          filterTemplates(); // run once on load
        }
      })();

      // v2 M4 Session 3 (2026-08-23) — realtime subscription.
      // When a crew member scans a room from the field, the office's
      // /app/buildings page refreshes to show the new measurement in
      // the building's measurement list. Uses EventSource to
      // subscribe to building_measurement_added events (the global
      // realtime-client already fan-outs these as toasts — this is
      // a page-specific handler that does a soft reload to update
      // the measurements list).
      (function () {
        var es = new EventSource('/api/realtime/stream');
        es.addEventListener('message', function (e) {
          try {
            var ev = JSON.parse(e.data);
            if (ev.type === 'building_measurement_added' || ev.type === 'building_measurement_removed') {
              // Reload the page (soft refresh — preserves scroll
              // position). A future polish could do per-row
              // insertion without a reload.
              location.reload();
            }
          } catch (_) { /* ignore */ }
        });
        window.addEventListener('pagehide', function () {
          try { es.close(); } catch (_) { /* noop */ }
        });
      })();
    </script>
  `;

  const { orgs } = await loadUserOrgs(c, user);
  const activeOrgId = orgs.find((o) => o.isActive)?.id ?? orgs[0]?.id;
  const trial = activeOrgId ? await getTrialState(c, activeOrgId) : undefined;
  return c.html(
    renderShell({
      title: 'Buildings · Tidy',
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

export default appBuildings;
