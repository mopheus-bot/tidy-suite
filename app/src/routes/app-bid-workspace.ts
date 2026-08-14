/**
 * /app/pipeline/bids/workspace — The Bid Generator workspace.
 *
 * PR 1a (2026-08-12) — three-column layout shell.
 * PR 1b (2026-08-12) — wire dropdowns to real data; form fields
 *   match the existing POST /app/pipeline/bids/new handler.
 * PR 1b.2 (2026-08-12) — picker popups for customer/building/price
 *   profile (HTML <dialog> with showModal), inline edit on the
 *   building/customer/title fields, and a proper add/remove-rows
 *   editor for the areas.
 * PR 1c (2026-08-12) — live PDF preview via R2-cached
 *   /api/bids/pdf/preview endpoint. See bid-pdf-preview.ts.
 * PR 1 polish (2026-08-12) — restructured to one big cream card,
 *   Recurring toggle, mono labels, blurb "✓ saved" pulse, picker
 *   buttons properly shaped, Advanced dropdown removed.
 * PR 1 polish v2 (2026-08-12) — 4 cream cards in main column
 *   (header / entry / areas / actions), inline "+ New" popups for
 *   building/customer/profile, profile picker pattern (was select),
 *   polished dialogs, wider area rows, bigger PDF frame.
 * PR 1 polish v3 (2026-08-12) — collapsed the 4 cards back into ONE
 *   big cream card with internal sections and dividers (the bid
 *   detail's "single dominant card" pattern). Fixed the Pick
 *   button — it was missing data-action, so clicks were no-ops.
 *   Fixed the quick-create dialog inputs — they were rendering
 *   dark-on-dark because the global .field input rule set a dark
 *   bg, and the dialogs weren't inside a cream-card. Fixed the
 *   picker h3 — was invisible. Bumped the PDF frame to 1000px to
 *   use the new spacing.
 * PR 1 polish v4 (2026-08-12) — nested cream cards. The whole
 *   workspace is wrapped in an outer `cream-section`; the form
 *   is `cream-card` and the PDF is `cream-card-sm`. The bid
 *   header section is a nested `cream-card-sm` inside the form
 *   (the title / cover subtitle / notes textareas in a 3-col
 *   row, taller so the notes field has room without a scrollbar).
 *   The "Pick..." button is gone — the "— pick a x —" line is
 *   itself a clickable picker trigger (styled as an on-brand
 *   form field with a chevron). The "+ New" button stays
 *   separate. Popups close on outside click via a backdrop
 *   handler. Dialog button styling was beefed up — the global
 *   .btn base style was rendering near-invisible on cream
 *   surfaces, so the dialogs now override it to a clean white
 *   surface with a purple border on hover.
 *
 * Per docs/BID-GENERATOR.md §3 (Q3) — the workspace is a single page
 * where the operator fills in each section inline. The chooser at
 * /app/pipeline/bids/generator has a v1 card that lands here.
 *
 * The form posts to /app/pipeline/bids/new (the existing handler in
 * app-bids-new.ts) which creates the bid and redirects to the
 * detail page. The PDF preview is a separate, live endpoint.
 */
import { Hono } from 'hono';
import { and, asc, eq } from 'drizzle-orm';
import { getDb } from '../db/client';
import { createAuth } from '../lib/auth';
import * as schema from '../db/schema';
import type { Env } from '../lib/env';
import { loadUserOrgs, getTrialState } from '../lib/auth-middleware';
import { escape, renderShell, APP_TOPNAV, PIPELINE_SUBNAV, type SessionUser, type OrgSummary } from '../lib/page';

const appBidWorkspace = new Hono<{
  Bindings: Env;
  Variables: { user: SessionUser | null };
}>();

appBidWorkspace.use('*', async (c, next) => {
  try {
    const ba = createAuth(c.env);
    const session = await ba.api.getSession({ headers: c.req.raw.headers });
    c.set('user', (session?.user as SessionUser) ?? null);
  } catch {
    c.set('user', null);
  }
  await next();
});

type Profile = { id: string; name: string; isDefault: boolean; productivity: Record<string, number> };
type Customer = { id: string; name: string };
type Building = {
  id: string;
  name: string;
  customerId: string | null;
  sqft: number | null;
  areaCount: number;
};

appBidWorkspace.get('/', async (c) => {
  const user = c.get('user');
  if (!user) return c.redirect('/app');

  const db = getDb(c.env.DB);
  const { orgs: userOrgs } = await loadUserOrgs(c, user);
  if (userOrgs.length === 0) return c.redirect('/app');
  const orgId = userOrgs.find((o) => o.isActive)?.id ?? userOrgs[0]!.id;

  const trial = await getTrialState(c, orgId);

  // Pre-fill from a ?from=<bidId> query param. The chat's Review
  // step creates a bid and redirects here with the bid id so the
  // operator lands on the manual builder with their chat answers
  // already filled in. We load the bid, scope to the org, and
  // surface the picked values for the form render below.
  const fromBidId = c.req.query('from');
  type Prefill = {
    title: string;
    coverSubtitle: string;
    notes: string;
    customerId: string | null;
    customerName: string | null;
    buildingId: string | null;
    buildingName: string | null;
    priceProfileId: string | null;
    profileName: string | null;
    visitsPerMonth: number;
    numRooms: number | null;
    segment: 'commercial' | 'residential' | null;
  };
  let prefill: Prefill = {
    title: '', coverSubtitle: '', notes: '',
    customerId: null, customerName: null,
    buildingId: null, buildingName: null,
    priceProfileId: null, profileName: null,
    visitsPerMonth: 0,
    numRooms: null, segment: null,
  };
  if (fromBidId) {
    const bidRow = await db
      .select({
        id: schema.bids.id,
        orgId: schema.bids.orgId,
        title: schema.bids.title,
        coverSubtitle: schema.bids.coverSubtitle,
        customerId: schema.bids.customerId,
        buildingId: schema.bids.buildingId,
        priceProfileId: schema.bids.priceProfileId,
        visitsPerMonth: schema.bids.visitsPerMonth,
        notes: schema.bids.notes,
        numRooms: schema.bids.numRooms,
        segment: schema.bids.segment,
      })
      .from(schema.bids)
      .where(and(eq(schema.bids.id, fromBidId), eq(schema.bids.orgId, orgId)))
      .limit(1);
    const bid = bidRow[0];
    if (bid) {
      // Look up the names for the picked entities so the picker
      // triggers can show "Acme · 123 Main St" instead of "— pick
      // a customer —" on initial render. The names are also
      // available in the customerRows/buildingRows/profileRows
      // arrays below — we look them up after those load.
      prefill = {
        title: bid.title ?? '',
        coverSubtitle: bid.coverSubtitle ?? '',
        notes: bid.notes ?? '',
        customerId: bid.customerId,
        buildingId: bid.buildingId,
        priceProfileId: bid.priceProfileId,
        visitsPerMonth: bid.visitsPerMonth ?? 0,
        numRooms: bid.numRooms,
        // Narrow the segment string to the enum at the application
        // layer; the DB stores text and the chat only ever writes
        // 'commercial' | 'residential' | null.
        segment: bid.segment === 'commercial' || bid.segment === 'residential'
          ? bid.segment
          : null,
        customerName: null, buildingName: null, profileName: null,
      };
    }
  }

  // Load dropdowns from the DB.
  const profileRows = await db
    .select({
      id: schema.priceProfiles.id,
      name: schema.priceProfiles.name,
      isDefault: schema.priceProfiles.isDefault,
      productivity: schema.priceProfiles.productivity,
      wagePerHourCents: schema.priceProfiles.wagePerHourCents,
      overheadPct: schema.priceProfiles.overheadPct,
      profitPct: schema.priceProfiles.profitPct,
      consumablesPerSqftCents: schema.priceProfiles.consumablesPerSqftCents,
    })
    .from(schema.priceProfiles)
    .where(eq(schema.priceProfiles.orgId, orgId))
    .orderBy(asc(schema.priceProfiles.name));

  const customerRows = await db
    .select({
      id: schema.customers.id,
      name: schema.customers.name,
      contactName: schema.customers.contactName,
      address: schema.customers.address,
    })
    .from(schema.customers)
    .where(eq(schema.customers.orgId, orgId))
    .orderBy(asc(schema.customers.name));

  const buildingRows = await db
    .select({
      id: schema.buildings.id,
      name: schema.buildings.name,
      customerId: schema.buildings.customerId,
      customerName: schema.customers.name,
      address: schema.buildings.address,
      sqft: schema.buildings.sqft,
    })
    .from(schema.buildings)
    .leftJoin(schema.customers, eq(schema.buildings.customerId, schema.customers.id))
    .where(eq(schema.buildings.orgId, orgId))
    .orderBy(asc(schema.buildings.name));

  // Per-building area count.
  const areaCounts: Record<string, number> = {};
  for (const b of buildingRows) {
    const rows = await db
      .select({ id: schema.areas.id })
      .from(schema.areas)
      .where(eq(schema.areas.buildingId, b.id));
    areaCounts[b.id] = rows.length;
  }

  const profiles: Profile[] = profileRows;
  const customers: Customer[] = customerRows;
  const buildings: Building[] = buildingRows.map((b) => ({
    id: b.id,
    name: b.name,
    customerId: b.customerId,
    sqft: b.sqft,
    areaCount: areaCounts[b.id] ?? 0,
  }));

  const defaultProfile = profiles.find((p) => p.isDefault) ?? profiles[0];
  const defaultProfileId = defaultProfile?.id ?? '';

  // Look up the picked entity names for the ?from=<bidId> pre-fill.
  // The bid row carries the ids; the names come from the dropdown
  // rows we just loaded.
  if (prefill.customerId) {
    const c = customers.find((c) => c.id === prefill.customerId);
    prefill.customerName = c?.name ?? null;
  }
  if (prefill.buildingId) {
    const b = buildingRows.find((b) => b.id === prefill.buildingId);
    prefill.buildingName = b?.name ?? null;
  }
  if (prefill.priceProfileId) {
    const p = profiles.find((p) => p.id === prefill.priceProfileId);
    prefill.profileName = p?.name ?? null;
  }
  // If the chat set a profile and it's the default, keep the
  // default logic intact; otherwise use the picked one.
  const prefillProfileId = prefill.priceProfileId ?? defaultProfileId;

  // Collect distinct task options from all profiles' productivity maps.
  const taskSet = new Set<string>();
  for (const p of profiles) {
    for (const t of Object.keys(p.productivity)) taskSet.add(t);
  }
  const taskList = Array.from(taskSet).sort();
  if (taskList.length === 0) taskList.push('general');

  // Hidden form-data JSON (customers/buildings/profiles/tasks) so
  // the JS can render the picker lists without a second fetch.
  const dataJson = JSON.stringify({ customers, buildings, profiles, tasks: taskList });

  // The workspace's main form has SELECTs (so the form submits
  // with the right names). The picker popups update the SELECT
  // value + the visible label when the operator picks an entity.
  // The form's POST handler reads the same fields.
  const profileOptions = profiles.length === 0
    ? '<option value="">— no profiles yet —</option>'
    : profiles.map((p) => `<option value="${escape(p.id)}"${p.id === prefillProfileId ? ' selected' : ''}>${escape(p.name)}${p.isDefault ? ' · default' : ''}</option>`).join('');
  const customerOptions = customers.length === 0
    ? '<option value="">— no customers yet —</option>'
    : `<option value="">— none —</option>` + customers.map((c) => `<option value="${escape(c.id)}"${c.id === prefill.customerId ? ' selected' : ''}>${escape(c.name)}</option>`).join('');
  const buildingOptions = buildings.length === 0
    ? '<option value="">— no buildings yet —</option>'
    : `<option value="">— none —</option>` + buildings.map((b) => `<option value="${escape(b.id)}" data-customer-id="${escape(b.customerId ?? '')}" data-sqft="${b.sqft ?? 0}" data-areas="${b.areaCount}"${b.id === prefill.buildingId ? ' selected' : ''}>${escape(b.name)}${b.areaCount > 0 ? ` (${b.areaCount} areas)` : ''}</option>`).join('');

  // Picker trigger labels for pre-filled entities. The CSS uses
  // data-picked="1" to switch the label from the monospace
  // placeholder to the entity's name (semibold).
  const buildingTriggerLabel = prefill.buildingName
    ? `<span class="picker-selected-label">${escape(prefill.buildingName)}</span>`
    : '<span class="picker-selected-label">— pick a building —</span>';
  const customerTriggerLabel = prefill.customerName
    ? `<span class="picker-selected-label">${escape(prefill.customerName)}</span>`
    : '<span class="picker-selected-label">— pick a customer —</span>';
  const profileTriggerLabel = prefill.profileName
    ? `<span class="picker-selected-label">${escape(prefill.profileName)}${profiles.find((p) => p.id === prefill.priceProfileId)?.isDefault ? ' <span class="picker-selected-detail">default</span>' : ''}</span>`
    : '<span class="picker-selected-label">— pick a profile —</span>';
  const buildingPickedAttr = prefill.buildingName ? '1' : '0';
  const customerPickedAttr = prefill.customerName ? '1' : '0';
  const profilePickedAttr = prefill.profileName ? '1' : '0';
  const titlePrefill = escape(prefill.title);
  const coverSubtitlePrefill = escape(prefill.coverSubtitle);
  const notesPrefill = escape(prefill.notes);
  const visitsPrefill = String(prefill.visitsPerMonth);
  const numRoomsPrefill = prefill.numRooms != null ? String(prefill.numRooms) : '';
  const segmentPrefill: 'commercial' | 'residential' | null = prefill.segment;
  const recurringOn = prefill.visitsPerMonth > 0;
  const recurringAttr = recurringOn ? '1' : '0';
  const recurringPressed = recurringOn ? 'true' : 'false';
  const recurringStateText = recurringOn ? 'on' : 'off';
  const visitsHint = recurringOn
    ? `Recurring — ${prefill.visitsPerMonth} visits per month.`
    : 'Recurring is off — this is a one-time bid.';
  const visitsDisabled = recurringOn ? '' : ' disabled';

  const body = `
    <div class="shell bid-workspace-shell">
      <a class="back-link" href="/app/pipeline">← Back to Pipeline</a>
      <div class="page-head">
        <div>
          <span class="eyebrow">New bid</span>
          <h1>Build a bid</h1>
          <p class="page-sub">Pick a building. Tidy fills in the areas, the title, and the total — you tweak if needed.</p>
        </div>
        <!-- PR 1d: auto-save status (hidden until the first draft is created). -->
        <div class="bid-autosave" id="bid-autosave" hidden>
          <span class="bid-autosave-dot" aria-hidden="true"></span>
          <span class="bid-autosave-label" id="bid-autosave-label">Auto-saved</span>
        </div>
      </div>

      ${PIPELINE_SUBNAV(c.req.path)}

      <form id="bid-workspace-form" action="/app/pipeline/bids/new" method="post" novalidate>
        <!-- PR 1 polish v4: nested cream cards. The outer is a
             cream-section (the page-level wrapper, gold border + glow).
             Inside: the form is a cream-card and the PDF preview is a
             cream-card-sm. Each holds its own internal layout. -->
        <div class="cream-section bid-workspace-cream">
        <div class="bid-workspace-grid">
          <!-- MAIN COLUMN: ONE big cream card (the form). Internal
               <section> dividers separate the logical groups
               (header / entry / areas / actions). The bid header
               section is a nested cream-card-sm for visual depth. -->
          <section class="bid-workspace-col bid-workspace-col--build">
            <div class="cream-card bid-workspace-form-card">
              <!-- SECTION 1: BID HEADER — nested cream-card-sm. Title +
                   Cover subtitle + Notes in a horizontal row. The
                   textareas are taller (rows=6) so the notes field
                   has room to show content without a scrollbar. -->
              <section class="bid-form-section">
                <div class="cream-card-sm bid-workspace-header-card">
                  <div class="bid-form-section-label">
                    <span>Bid header</span>
                    <span class="bid-form-section-meta">shown on the PDF cover</span>
                  </div>
                  <div class="bid-workspace-header">
                    <div class="field">
                      <label for="title">
                        Bid title
                        <span class="blurb-status" id="title-status" aria-live="polite"></span>
                      </label>
                      <input id="title" name="title" type="text" required maxlength="200" placeholder="e.g. Tower B — proposal" value="${titlePrefill}" />
                    </div>
                    <div class="field">
                      <label for="coverSubtitle">
                        Cover subtitle
                        <span class="blurb-status" id="coverSubtitle-status" aria-live="polite"></span>
                      </label>
                      <textarea id="coverSubtitle" name="coverSubtitle" rows="6" maxlength="200" placeholder="e.g. Q3 2026 refresh — 5-day-a-week nightly">${coverSubtitlePrefill}</textarea>
                    </div>
                    <div class="field">
                      <label for="notes">
                        Notes (internal)
                        <span class="blurb-status" id="notes-status" aria-live="polite"></span>
                      </label>
                      <textarea id="notes" name="notes" rows="6" maxlength="2000" placeholder="e.g. Walked the building 6/14. Customer prefers non-toxic products.">${notesPrefill}</textarea>
                    </div>
                    <div class="bid-workspace-header-grid">
                      <div class="field">
                        <label for="numRooms">Rooms
                          <span class="blurb-status" id="numRooms-status" aria-live="polite"></span>
                        </label>
                        <input id="numRooms" name="numRooms" type="number" min="0" max="999" step="1" inputmode="numeric" placeholder="e.g. 8" value="${numRoomsPrefill}" />
                      </div>
                      <div class="field">
                        <label>Segment
                          <span class="blurb-status" id="segment-status" aria-live="polite"></span>
                        </label>
                        <div class="bid-segment-radio" role="radiogroup" aria-labelledby="segment-status">
                          <label class="bid-segment-radio-option${segmentPrefill === 'commercial' ? ' bid-segment-radio-option--picked' : ''}">
                            <input type="radio" name="segment" value="commercial"${segmentPrefill === 'commercial' ? ' checked' : ''} />
                            <span>Commercial</span>
                          </label>
                          <label class="bid-segment-radio-option${segmentPrefill === 'residential' ? ' bid-segment-radio-option--picked' : ''}">
                            <input type="radio" name="segment" value="residential"${segmentPrefill === 'residential' ? ' checked' : ''} />
                            <span>Residential</span>
                          </label>
                        </div>
                      </div>
                    </div>
                  </div>
                </div>
              </section>

              <hr class="bid-form-divider" />

              <!-- SECTION 2: ENTRY — Building / Customer / Profile / Frequency. -->
              <section class="bid-form-section">
                <div class="bid-form-section-label"><span>Entry</span></div>

                <!-- BUILDING field. PR 1 polish v4: the "— pick a building
                     —" line is the picker trigger itself (clickable to
                     open the dialog). The standalone "Pick…" button is
                     gone. "+ New" stays separate on the right. -->
                <div class="field">
                  <label>Building</label>
                  <div class="picker-row">
                    <button type="button" class="picker-trigger" id="building-selected" data-picker-for="buildingId" data-action="open-picker" data-picker="building" aria-haspopup="dialog" data-picked="${buildingPickedAttr}">
                      ${buildingTriggerLabel}
                    </button>
                    <button type="button" class="btn btn-sm btn-primary" data-action="open-new" data-entity="building">+ New</button>
                  </div>
                  <select id="buildingId" name="buildingId" hidden>
                    ${buildingOptions}
                  </select>
                </div>

                <!-- CUSTOMER field -->
                <div class="field">
                  <label>Customer</label>
                  <div class="picker-row">
                    <button type="button" class="picker-trigger" id="customer-selected" data-picker-for="customerId" data-action="open-picker" data-picker="customer" aria-haspopup="dialog" data-picked="${customerPickedAttr}">
                      ${customerTriggerLabel}
                    </button>
                    <button type="button" class="btn btn-sm btn-primary" data-action="open-new" data-entity="customer">+ New</button>
                  </div>
                  <select id="customerId" name="customerId" hidden>
                    ${customerOptions}
                  </select>
                </div>

                <!-- PRICE PROFILE field — same picker pattern. -->
                <div class="field">
                  <label>Price profile</label>
                  <div class="picker-row">
                    <button type="button" class="picker-trigger" id="profile-selected" data-picker-for="profileId" data-action="open-picker" data-picker="profile" aria-haspopup="dialog" data-picked="${profilePickedAttr}">
                      ${profileTriggerLabel}
                    </button>
                    <button type="button" class="btn btn-sm btn-primary" data-action="open-new" data-entity="profile">+ New</button>
                  </div>
                  <select id="profileId" name="profileId" hidden>
                    ${profileOptions}
                  </select>
                </div>

                <!-- FREQUENCY row: Recurring toggle + Visits per month -->
                <div class="bid-frequency-row">
                  <div class="field">
                    <label>Frequency</label>
                    <button type="button" class="recurring-toggle" id="recurring-toggle" data-on="${recurringAttr}" aria-pressed="${recurringPressed}">
                      <span class="recurring-dot" aria-hidden="true"></span>
                      <span class="recurring-label">Recurring</span>
                      <span class="recurring-state" id="recurring-state">${recurringStateText}</span>
                    </button>
                  </div>
                  <div class="field bid-frequency-visits">
                    <label for="visitsPerMonth">Visits per month</label>
                    <input id="visitsPerMonth" name="visitsPerMonth" type="number" min="0" max="100" step="1" inputmode="numeric" value="${visitsPrefill}"${visitsDisabled} />
                    <span class="field-hint" id="visits-hint">${visitsHint}</span>
                  </div>
                </div>
              </section>

              <hr class="bid-form-divider" />

              <!-- SECTION 3: AREAS — full-width inside the one big card, each row
                   stretches to the same width as the entry fields above. -->
              <section class="bid-form-section">
                <div class="bid-form-section-label">
                  <span>Areas</span>
                  <span class="bid-form-section-meta" id="areas-summary">0 areas · 0 sqft</span>
                </div>
                <p class="bid-form-section-help">Each row is one area. <code class="mono">name, sqft, task</code> — task is one of the profile's productivity tasks.</p>
                <div class="areas-editor" id="areas-editor">
                  <!-- area rows injected by JS -->
                </div>
                <button type="button" class="add-row" id="add-area">+ Add area</button>
                <input type="hidden" name="areasJson" id="areasJson" value="[]" />
              </section>

              <hr class="bid-form-divider" />

              <!-- SECTION 4: ACTIONS — Save as draft (primary) + Cancel. -->
              <section class="bid-form-section bid-form-section--actions">
                <div class="bid-workspace-actions">
                  <button type="submit" class="btn btn-primary bid-workspace-save">Save as draft</button>
                  <a class="btn bid-workspace-cancel" href="/app/pipeline/bids">Cancel</a>
                </div>
              </section>
            </div>
          </section>

          <!-- RIGHT COLUMN: live PDF preview (PR 1c, 2026-08-12). cream-card-sm
               sits next to the form's cream-card. The frame grew with
               the new spacing. -->
          <aside class="bid-workspace-col bid-workspace-col--pdf">
            <div class="cream-card-sm bid-workspace-form-card bid-workspace-form-card--pdf">
              <div class="bid-form-section-label" style="margin-bottom:14px;">
                <span>Live PDF preview</span>
                <span class="bid-form-section-meta" id="pdf-status">—</span>
              </div>
              <div class="bid-workspace-pdf-frame" id="pdf-frame">
                <div class="bid-workspace-pdf-empty" id="pdf-empty">
                  <div class="bid-workspace-pdf-empty-icon" aria-hidden="true">📄</div>
                  <p style="margin:8px 0 0;font-size:13px;">Preview will appear here.</p>
                </div>
                <iframe id="pdf-iframe" title="Live PDF preview" hidden></iframe>
              </div>
            </div>
          </aside>
        </div>
        </div>
      </form>

      <!-- =================================================================
           PICKER DIALOGS (HTML <dialog>, native showModal)
           Each dialog has a search input, a list of items with a Pick
           button per row, a "+ Create new" footer link, and a Cancel.
           The JS below wires open/close/pick/filter/create.
           ================================================================= -->
      <dialog id="building-picker-dialog" class="picker-dialog" data-picker-dialog="building">
        <form method="dialog" class="picker-form">
          <div class="picker-head">
            <h3>Pick a building</h3>
            <p class="muted" style="font-size:12px;margin:0;">Search by name, address, or customer</p>
          </div>
          <input type="search" class="picker-search" placeholder="Search…" data-picker-search="building" autocomplete="off" />
          <ul class="picker-list" id="building-picker-list"></ul>
          <div class="picker-foot">
            <button type="button" class="btn btn-sm btn-ghost" data-action="close-picker" data-picker="building">Cancel</button>
          </div>
        </form>
      </dialog>

      <dialog id="customer-picker-dialog" class="picker-dialog" data-picker-dialog="customer">
        <form method="dialog" class="picker-form">
          <div class="picker-head">
            <h3>Pick a customer</h3>
            <p class="muted" style="font-size:12px;margin:0;">Search by name, contact, or address</p>
          </div>
          <input type="search" class="picker-search" placeholder="Search…" data-picker-search="customer" autocomplete="off" />
          <ul class="picker-list" id="customer-picker-list"></ul>
          <div class="picker-foot">
            <button type="button" class="btn btn-sm btn-ghost" data-action="close-picker" data-picker="customer">Cancel</button>
          </div>
        </form>
      </dialog>

      <dialog id="profile-picker-dialog" class="picker-dialog" data-picker-dialog="profile">
        <form method="dialog" class="picker-form">
          <div class="picker-head">
            <h3>Pick a price profile</h3>
            <p class="muted" style="font-size:12px;margin:0;">Search by name</p>
          </div>
          <input type="search" class="picker-search" placeholder="Search…" data-picker-search="profile" autocomplete="off" />
          <ul class="picker-list" id="profile-picker-list"></ul>
          <div class="picker-foot">
            <button type="button" class="btn btn-sm btn-ghost" data-action="close-picker" data-picker="profile">Cancel</button>
          </div>
        </form>
      </dialog>

      <!-- =================================================================
           INLINE-CREATE DIALOGS (HTML <dialog>, native showModal).
           When the operator has no data and clicks "+ New" next to a
           field, these dialogs open with a quick-create form. The
           dialog stays open until the operator saves or cancels —
           the form's POST hits the existing /api/{buildings,customers,profiles}
           endpoint, the response is auto-selected into the parent
           picker, and the dialog closes. The operator never leaves
           the workspace.
           ================================================================= -->
      <dialog id="new-building-dialog" class="quick-create-dialog" data-quick-create="building">
        <form class="quick-create-form" id="new-building-form">
          <div class="picker-head">
            <h3>New building</h3>
            <p class="muted" style="font-size:12px;margin:0;">Quick create — fill the rest on the building page</p>
          </div>
          <div class="field"><label>Name *</label><input name="name" required maxlength="200" placeholder="e.g. Tower B" /></div>
          <div class="field"><label>Address</label><input name="address" maxlength="500" placeholder="123 Main St, City" /></div>
          <div class="quick-create-grid">
            <div class="field"><label>Total sqft</label><input name="sqft" type="number" min="0" step="1" placeholder="e.g. 5000" /></div>
            <div class="field"><label>Type</label>
              <select name="segment">
                <option value="commercial" selected>Commercial</option>
                <option value="residential">Residential</option>
              </select>
            </div>
          </div>
          <div class="quick-create-error" id="new-building-error" hidden></div>
          <div class="picker-foot">
            <button type="submit" class="btn btn-sm btn-primary" data-quick-create-submit="building">Create building</button>
            <button type="button" class="btn btn-sm btn-ghost" data-action="close-new" data-entity="building">Cancel</button>
          </div>
        </form>
      </dialog>

      <dialog id="new-customer-dialog" class="quick-create-dialog" data-quick-create="customer">
        <form class="quick-create-form" id="new-customer-form">
          <div class="picker-head">
            <h3>New customer</h3>
            <p class="muted" style="font-size:12px;margin:0;">Quick create — fill the rest on the customer page</p>
          </div>
          <div class="field"><label>Name *</label><input name="name" required maxlength="200" placeholder="e.g. Acme Property Mgmt" /></div>
          <div class="field"><label>Address</label><input name="address" maxlength="500" placeholder="456 Oak Ave, City" /></div>
          <div class="quick-create-grid">
            <div class="field"><label>Contact name</label><input name="contactName" maxlength="200" placeholder="e.g. Jane Doe" /></div>
            <div class="field"><label>Contact email</label><input name="contactEmail" type="email" maxlength="200" placeholder="jane@example.com" /></div>
          </div>
          <div class="field"><label>Contact phone</label><input name="contactPhone" maxlength="50" placeholder="(555) 123-4567" /></div>
          <div class="quick-create-error" id="new-customer-error" hidden></div>
          <div class="picker-foot">
            <button type="submit" class="btn btn-sm btn-primary" data-quick-create-submit="customer">Create customer</button>
            <button type="button" class="btn btn-sm btn-ghost" data-action="close-new" data-entity="customer">Cancel</button>
          </div>
        </form>
      </dialog>

      <dialog id="new-profile-dialog" class="quick-create-dialog" data-quick-create="profile">
        <form class="quick-create-form" id="new-profile-form">
          <div class="picker-head">
            <h3>New price profile</h3>
            <p class="muted" style="font-size:12px;margin:0;">Quick create — tune the productivity tasks on the profile page</p>
          </div>
          <div class="field"><label>Name *</label><input name="name" required maxlength="200" placeholder="e.g. Daytime commercials" /></div>
          <div class="quick-create-grid">
            <div class="field"><label>Wage ($/hr, cents)</label><input name="wagePerHourCents" type="number" min="0" step="1" value="2250" /></div>
            <div class="field"><label>Overhead (%)</label><input name="overheadPct" type="number" min="0" max="100" step="1" value="20" /></div>
          </div>
          <div class="quick-create-grid">
            <div class="field"><label>Profit (%)</label><input name="profitPct" type="number" min="0" max="100" step="1" value="15" /></div>
            <div class="field"><label>Consumables (¢/sqft)</label><input name="consumablesPerSqftCents" type="number" min="0" step="1" value="2" /></div>
          </div>
          <div class="quick-create-error" id="new-profile-error" hidden></div>
          <div class="picker-foot">
            <button type="submit" class="btn btn-sm btn-primary" data-quick-create-submit="profile">Create profile</button>
            <button type="button" class="btn btn-sm btn-ghost" data-action="close-new" data-entity="profile">Cancel</button>
          </div>
        </form>
      </dialog>

      <style>
        /* =================================================================
           Bid workspace — TidySuite pattern (PR 1 polish v3).
           External 2-column grid: ONE big cream card on the left (every
           form section inside it as labeled <section> blocks with
           <hr> dividers), PDF preview card on the right. Stacks to 1
           column at 1100px.
           ================================================================= */
        .bid-workspace-shell { max-width: 1380px; }
        .bid-workspace-grid {
          display: grid;
          grid-template-columns: minmax(0, 1fr) minmax(360px, 480px);
          gap: 26px;
          margin-top: 16px;
          align-items: stretch;
        }
        @media (max-width: 1100px) {
          .bid-workspace-grid { grid-template-columns: 1fr; }
        }
        .bid-workspace-col { min-width: 0; display: flex; flex-direction: column; gap: 16px; }

        /* The cream card itself uses the global .cream-card token
           (gold border + purple glow). We just override the internal
           padding so the form sections have room to breathe. The
           global cream-card has a 90px-blur purple glow at 0.4 alpha
           that overshadows the PDF preview card on the right — we
           dial it way back here. */
        .bid-workspace-form-card,
        .bid-workspace-form-card--pdf,
        .cream-section.bid-workspace-cream {
          box-shadow:
            0 0 30px 6px rgba(167, 139, 250, 0.18),
            0 8px 24px rgba(0, 0, 0, 0.35);
        }
        .bid-workspace-form-card {
          display: flex;
          flex-direction: column;
          gap: 0;
          padding: 32px 36px 28px;
        }
        /* PDF card stretches to match the form card's height so the
           PDF frame can fill all the available space (v3 polish). */
        .bid-workspace-form-card--pdf {
          padding: 28px 28px 28px;
          flex: 1;
          display: flex;
          flex-direction: column;
        }
        .bid-workspace-form-card--pdf .bid-workspace-pdf-frame { flex: 1; }

        /* v0.10 button system (2026-08-12, locked): the .btn-primary
           recipe in PAGE_CSS already handles both dark and cream
           surfaces. The earlier per-cream-surface override block
           (which forced a flat purple + white + grey text-shadow)
           was deleted as part of the project-wide button lock-in —
           it fought the new system on specificity and made the
           Save button look visually different from every other
           .btn-primary in the app. Now the workspace uses the same
           pill+glassy+glow treatment as the rest of /app. If a
           future agent needs a cream-specific tweak, add it here
           with the same recipe (translucent gradient, not a flat
           solid) so the visual identity stays consistent. */

        /* Each form section inside the one big card. */
        .bid-form-section { padding: 4px 0; }
        .bid-form-section + .bid-form-section { padding-top: 18px; }
        .bid-form-section-label {
          display: flex;
          align-items: baseline;
          justify-content: space-between;
          gap: 8px;
          margin-bottom: 14px;
        }
        .bid-form-section-label > span:first-child {
          font-family: ui-monospace, 'JetBrains Mono', monospace;
          font-size: 11px;
          letter-spacing: 0.18em;
          text-transform: uppercase;
          color: var(--ink);
          font-weight: 700;
        }
        .bid-form-section-meta {
          font-family: ui-monospace, 'JetBrains Mono', monospace;
          font-size: 10px;
          letter-spacing: 0.14em;
          text-transform: uppercase;
          color: rgba(0, 0, 0, 0.5);
          font-weight: 600;
        }
        .bid-form-section-help {
          margin: 4px 0 14px;
          font-size: 13px;
          color: rgba(0, 0, 0, 0.65);
        }
        .bid-form-section-help code.mono {
          font-family: ui-monospace, 'JetBrains Mono', monospace;
          background: rgba(0, 0, 0, 0.06);
          padding: 1px 6px;
          border-radius: 4px;
          font-size: 12px;
          color: var(--ink);
        }
        .bid-form-section--actions { padding-top: 4px; }
        .bid-form-divider {
          border: 0;
          height: 1px;
          background: rgba(0, 0, 0, 0.08);
          margin: 22px 0 18px;
        }

        /* Bid header card (PR 1 polish v4). A nested cream-card-sm
           inside the main form card. Holds the title / cover subtitle
           / notes textareas in a 3-col horizontal row. The card has
           its own internal padding + label so it reads as a
           "document header" with its own identity. The grid uses
           1.1fr / 1fr / 1.4fr so notes (the longest field) has
           more horizontal room. */
        .bid-workspace-header-card {
          padding: 18px 22px 20px;
        }
        .bid-workspace-header-card > .bid-form-section-label {
          margin-bottom: 14px;
        }
        .bid-workspace-header {
          display: grid;
          grid-template-columns: minmax(0, 1.1fr) minmax(0, 1fr) minmax(0, 1.4fr);
          gap: 16px;
          align-items: start;
        }
        @media (max-width: 880px) {
          .bid-workspace-header { grid-template-columns: 1fr; }
        }
        /* Second row in the header card: numRooms + segment.
           Migration 0032 (2026-08-13) added the columns; the workspace
           form now has a slot for them. Sits under the title/cover/
           notes row, same 3-col grid on wide viewports, stacks on
           narrow. */
        .bid-workspace-header-grid {
          display: grid;
          grid-template-columns: 1fr 2fr;
          gap: 16px;
          margin-top: 14px;
        }
        @media (max-width: 880px) {
          .bid-workspace-header-grid { grid-template-columns: 1fr; }
        }
        .bid-workspace-header-grid input[type="number"] {
          border-radius: 14px;
          padding: 12px 16px;
        }
        .bid-segment-radio {
          display: flex;
          gap: 8px;
          align-items: stretch;
        }
        .bid-segment-radio-option {
          flex: 1 1 0;
          display: flex;
          align-items: center;
          justify-content: center;
          gap: 8px;
          min-height: 48px;
          padding: 12px 16px;
          background: rgba(255, 255, 255, 0.6);
          border: 1px solid rgba(36, 21, 56, 0.18);
          border-radius: 12px;
          font-size: 14px;
          font-weight: 500;
          color: var(--ink);
          cursor: pointer;
          transition: background 150ms ease, border-color 150ms ease;
        }
        .bid-segment-radio-option:hover {
          background: #fff;
          border-color: var(--primary);
        }
        .bid-segment-radio-option input[type="radio"] {
          margin: 0;
          accent-color: var(--primary);
        }
        .bid-segment-radio-option--picked {
          background: #fff;
          border-color: var(--primary);
          box-shadow: 0 0 0 2px color-mix(in srgb, var(--primary) 22%, transparent);
        }
        /* The 3 multi-line text entries in the header (coverSubtitle,
           notes) use the canonical TidySuite form-textarea shape: 18px
           radius, generous padding, line-height 1.5, resize: vertical.
           The previous 144px-min-height override was disproportionate
           to the rest of the form — these should read as form fields,
           not stretched boxes. Specificity bumped to .bid-workspace-form-card
           to win against the form-card input/select/textarea override
           below. */
        .bid-workspace-form-card .bid-workspace-header textarea {
          border-radius: 18px;
          padding: 14px 18px;
          min-height: 84px;
          line-height: 1.5;
          resize: vertical;
          font-family: inherit;
        }
        /* The 3 fields have different content shapes (subtitle = 1-2
           lines, notes = paragraphs). Give them slightly different
           default min-heights so the row reads as 3 distinct shapes,
           not 3 identical boxes. */
        .bid-workspace-form-card .bid-workspace-header #coverSubtitle { min-height: 76px; }
        .bid-workspace-form-card .bid-workspace-header #notes { min-height: 120px; }

        /* PR 1d: auto-save status pill (top-right of the page head).
           Sits next to the title; hidden until the first draft is created. */
        .bid-autosave {
          display: inline-flex;
          align-items: center;
          gap: 8px;
          padding: 7px 14px 7px 12px;
          background: color-mix(in srgb, var(--primary) 10%, transparent);
          border: 1px solid color-mix(in srgb, var(--primary) 30%, transparent);
          border-radius: 999px;
          font-size: 12px;
          font-weight: 600;
          color: var(--primary);
          margin-bottom: 6px;
        }
        .bid-autosave[hidden] { display: none; }
        .bid-autosave-dot {
          width: 8px;
          height: 8px;
          border-radius: 50%;
          background: var(--primary);
          box-shadow: 0 0 0 3px color-mix(in srgb, var(--primary) 25%, transparent);
        }
        .bid-autosave-label {
          font-family: ui-monospace, 'JetBrains Mono', monospace;
          font-size: 11px;
          letter-spacing: 0.08em;
          text-transform: uppercase;
        }
        .bid-autosave.saving { opacity: 0.6; }
        .bid-autosave.error {
          background: rgba(199, 90, 60, 0.10);
          border-color: rgba(199, 90, 60, 0.35);
          color: #7a3520;
        }
        .bid-autosave.error .bid-autosave-dot {
          background: #c75a3c;
          box-shadow: 0 0 0 3px rgba(199, 90, 60, 0.25);
        }

        /* Every form field inside the big card: 18px top gap. */
        .bid-workspace-form-card .field + .field { margin-top: 18px; }

        /* Recurring + visits per month row. */
        .bid-frequency-row {
          display: flex;
          gap: 20px;
          align-items: flex-end;
          flex-wrap: wrap;
          margin-top: 18px;
        }
        .bid-frequency-row .field { margin: 0; }
        .bid-frequency-row .bid-frequency-visits { flex: 1 1 200px; min-width: 0; }
        .bid-frequency-row .bid-frequency-visits input { min-width: 120px; }

        /* Areas section inside the big card. Each area row reads as
           a unified form-field cluster: 3 inputs share a single
           soft-tinted row bg, with the inputs themselves transparent
           on top so the row reads as one "field" not three pills.
           Matches the canonical TidySuite cream-context area-row pattern
           (page.ts § area-row cream override) + the cream-card .field
           input rules for input/select look-and-feel. */
        .bid-workspace-form-card .areas-editor {
          display: flex;
          flex-direction: column;
          gap: 10px;
          margin-bottom: 12px;
        }
        .area-row {
          display: grid;
          grid-template-columns: minmax(0, 2.6fr) minmax(80px, 0.9fr) minmax(0, 1.4fr) auto;
          gap: 10px;
          align-items: center;
          padding: 8px 12px 8px 14px;
          background: rgba(255, 255, 255, 0.55);
          border: 1px solid rgba(0, 0, 0, 0.10);
          border-radius: 14px;
          transition: background 150ms ease, border-color 150ms ease, box-shadow 200ms ease;
        }
        .area-row:hover {
          background: rgba(255, 255, 255, 0.75);
          border-color: rgba(0, 0, 0, 0.18);
        }
        .area-row:focus-within {
          background: #fff;
          border-color: var(--primary);
          box-shadow:
            inset 0 1px 0 rgba(255, 255, 255, 0.50),
            0 0 0 3px color-mix(in srgb, var(--primary) 18%, transparent),
            0 0 18px var(--primary-glow);
        }
        .area-row input,
        .area-row select {
          padding: 10px 14px;
          font-size: 14px;
          font-family: inherit;
          color: var(--ink);
          background: rgba(255, 255, 255, 0.85);
          border: 1px solid rgba(0, 0, 0, 0.10);
          border-radius: 10px;
          outline: none;
          min-width: 0;
          transition: background 150ms ease, border-color 150ms ease, box-shadow 200ms ease;
        }
        .area-row input:hover,
        .area-row select:hover {
          background: #fff;
          border-color: color-mix(in srgb, var(--primary) 28%, transparent);
        }
        .area-row input:focus,
        .area-row select:focus {
          background: #fff;
          border-color: var(--primary);
          box-shadow:
            inset 0 1px 0 rgba(255, 255, 255, 0.50),
            0 0 0 3px color-mix(in srgb, var(--primary) 22%, transparent),
            0 0 16px var(--primary-glow);
        }
        .area-row select {
          padding-right: 36px;
          background-image: url("data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 12 8' fill='none' stroke='%235a2ca0' stroke-width='1.8' stroke-linecap='round' stroke-linejoin='round'><path d='M1 1.5l5 5 5-5'/></svg>");
          background-repeat: no-repeat;
          background-position: right 12px center;
          background-size: 11px 7px;
          cursor: pointer;
          -webkit-appearance: none;
          -moz-appearance: none;
          appearance: none;
        }
        .area-row select:focus {
          background-image: url("data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 12 8' fill='none' stroke='%235a2ca0' stroke-width='1.8' stroke-linecap='round' stroke-linejoin='round'><path d='M1 6.5l5-5 5 5'/></svg>");
        }
        .area-row .btn-remove {
          background: transparent;
          color: rgba(0, 0, 0, 0.55);
          border: 0;
          padding: 6px 10px;
          font-size: 20px;
          line-height: 1;
          cursor: pointer;
          font-family: inherit;
          border-radius: 8px;
          transition: background 150ms ease, color 150ms ease;
        }
        .area-row .btn-remove:hover {
          background: rgba(199, 90, 60, 0.10);
          color: #c75a3c;
        }
        .add-row {
          background: transparent;
          color: var(--primary);
          border: 1px dashed rgba(102, 51, 153, 0.4);
          border-radius: 10px;
          padding: 12px;
          width: 100%;
          font-size: 14px;
          font-weight: 600;
          cursor: pointer;
          font-family: inherit;
        }
        .add-row:hover {
          background: rgba(167, 139, 250, 0.08);
          border-color: var(--primary);
        }

        /* Actions footer. */
        .bid-workspace-actions {
          display: flex;
          gap: 12px;
          align-items: center;
          padding: 4px 0 0;
        }
        .bid-workspace-save {
          min-width: 200px;
          justify-content: center;
          font-size: 15px;
          padding: 13px 24px;
        }

        /* Field treatment on cream surface. The cream-card global rule
           gives inputs a 5%-black tint background. The workspace fields
           sit INSIDE a cream-card, so they inherit that — the input
           is an "inset" surface on the cream. The .field label, the
           .field-hint, etc. flip to dark via cream-card .field label. */
        .field label {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 8px;
          font-family: ui-monospace, 'JetBrains Mono', monospace;
          font-size: 11px;
          letter-spacing: 0.14em;
          text-transform: uppercase;
          color: rgba(0, 0, 0, 0.72);
          font-weight: 600;
          margin-bottom: 6px;
        }
        /* Workspace fields INSIDE the cream card: light inset bg. The
           .field-hint, .picker-selected, and area-row rules are
           re-defined for this surface to match. */
        .bid-workspace-form-card .field input[type="text"],
        .bid-workspace-form-card .field input[type="number"],
        .bid-workspace-form-card .field input[type="email"],
        .bid-workspace-form-card .field textarea,
        .bid-workspace-form-card .field select {
          padding: 12px 16px;
          font-size: 14px;
        }
        .bid-workspace-form-card .field input:disabled,
        .bid-workspace-form-card .field textarea:disabled,
        .bid-workspace-form-card .field select:disabled {
          background: rgba(0, 0, 0, 0.04) !important;
          color: rgba(0, 0, 0, 0.45) !important;
          cursor: not-allowed;
        }
        .field-hint {
          display: block;
          margin-top: 6px;
          font-size: 12px;
          color: rgba(0, 0, 0, 0.6);
        }

        /* Recurring toggle — purple pill with a moving dot. */
        .recurring-toggle {
          display: inline-flex;
          align-items: center;
          gap: 8px;
          padding: 10px 18px 10px 14px;
          font-size: 14px;
          font-weight: 600;
          font-family: inherit;
          color: var(--ink);
          background: rgba(0, 0, 0, 0.04);
          border: 1px solid rgba(0, 0, 0, 0.16);
          border-radius: 999px;
          cursor: pointer;
          transition: background 150ms ease, border-color 150ms ease, color 150ms ease;
        }
        .recurring-toggle:hover {
          background: rgba(0, 0, 0, 0.08);
          border-color: rgba(0, 0, 0, 0.3);
        }
        .recurring-toggle[aria-pressed="true"] {
          background: color-mix(in srgb, var(--primary) 14%, transparent);
          border-color: var(--primary);
          color: var(--primary);
        }
        .recurring-dot {
          width: 10px;
          height: 10px;
          border-radius: 50%;
          background: rgba(0, 0, 0, 0.3);
          transition: background 150ms ease, transform 150ms ease;
        }
        .recurring-toggle[aria-pressed="true"] .recurring-dot {
          background: var(--primary);
          box-shadow: 0 0 0 3px color-mix(in srgb, var(--primary) 22%, transparent);
        }
        .recurring-state {
          font-family: ui-monospace, 'JetBrains Mono', monospace;
          font-size: 11px;
          letter-spacing: 0.1em;
          text-transform: uppercase;
          color: rgba(0, 0, 0, 0.5);
          padding-left: 6px;
          border-left: 1px solid rgba(0, 0, 0, 0.18);
          margin-left: 4px;
        }
        .recurring-toggle[aria-pressed="true"] .recurring-state {
          color: var(--primary);
          border-left-color: color-mix(in srgb, var(--primary) 50%, transparent);
        }

        /* Picker row (PR 1 polish v4). The "— pick a x —" line is now
           a clickable <button class="picker-trigger"> that opens the
           picker dialog on click. The standalone "Pick…" button is
           gone — the trigger IS the picker. The "+ New" button stays
           separate on the right for the inline-create flow. */
        .picker-row {
          display: flex;
          gap: 8px;
          align-items: stretch;
        }
        .picker-trigger {
          flex: 1;
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 12px;
          min-height: 48px;
          padding: 13px 16px;
          background: rgba(255, 255, 255, 0.75);
          border: 1px solid rgba(36, 21, 56, 0.18);
          border-radius: 10px;
          color: var(--ink);
          font-family: inherit;
          font-size: 14px;
          text-align: left;
          cursor: pointer;
          outline: none;
          transition: background 150ms ease, border-color 150ms ease, box-shadow 150ms ease;
        }
        .picker-trigger:hover {
          background: #fff;
          border-color: var(--primary);
        }
        .picker-trigger:focus-visible {
          background: #fff;
          border-color: var(--primary);
          box-shadow: 0 0 0 3px color-mix(in srgb, var(--primary) 22%, transparent);
        }
        .picker-trigger .picker-selected-label {
          color: rgba(0, 0, 0, 0.45);
          font-weight: 500;
          font-family: ui-monospace, 'JetBrains Mono', monospace;
          font-size: 13px;
          letter-spacing: 0.02em;
        }
        .picker-trigger[data-picked="1"] .picker-selected-label {
          color: var(--ink);
          font-weight: 600;
          font-family: inherit;
          font-size: 14px;
          letter-spacing: 0;
        }
        .picker-trigger::after {
          content: '›';
          color: rgba(0, 0, 0, 0.35);
          font-size: 22px;
          font-weight: 400;
          line-height: 1;
          margin-left: auto;
          flex: 0 0 auto;
        }
        .picker-trigger:hover::after,
        .picker-trigger:focus-visible::after {
          color: var(--primary);
        }
        .picker-selected-detail {
          color: rgba(0, 0, 0, 0.55);
          font-size: 12px;
          margin-left: 8px;
        }
        /* v0.10 (2026-08-12): .btn-primary-soft was the old
           "ghost-ish primary" — translucent purple bg with purple
           text. The HTML callers ("+ New building / customer /
           profile" buttons in the picker popups) have been migrated
           to .btn-secondary (the new system) and the class is no
           longer referenced. The block is kept here as an empty
           marker for one cycle in case a future page accidentally
           reintroduces the old name; delete after PR 2 ships. */

        /* =================================================================
           PICKER DIALOG (HTML <dialog>) — bigger, more breathing room,
           items show extra context (address, contact, wage/overhead).
           The dialog has a thin padding ring so clicking the backdrop
           outside the form is a real click target (otherwise the form
           fills the dialog edge-to-edge and backdrop clicks never fire).
           ================================================================= */
        .picker-dialog {
          border: 0;
          border-radius: 18px;
          padding: 24px;
          max-width: 648px; /* 600 + 24*2 padding ring */
          width: 92vw;
          background: transparent;
          color: var(--ink);
          box-shadow: none;
        }
        .picker-dialog > .picker-form {
          border-radius: 18px;
          box-shadow: 0 32px 80px rgba(0, 0, 0, 0.55), 0 2px 8px rgba(0, 0, 0, 0.25);
          background: var(--paper);
        }
        .picker-dialog::backdrop {
          background: rgba(0, 0, 0, 0.55);
          backdrop-filter: blur(3px);
        }
        .picker-form { padding: 26px 26px 22px; }
        .picker-head { margin-bottom: 16px; }
        .picker-form h3 {
          font-family: 'Fraunces', Georgia, serif;
          font-size: 24px;
          font-weight: 600;
          margin: 0 0 4px;
          color: var(--ink) !important;
          line-height: 1.2;
        }
        .picker-form h3 .muted,
        .picker-head .muted { color: rgba(0, 0, 0, 0.6) !important; }
        .picker-search {
          width: 100%;
          padding: 12px 16px;
          font-size: 14px;
          font-family: inherit;
          color: var(--ink);
          background: #fff;
          border: 1px solid rgba(36, 21, 56, 0.18);
          border-radius: 10px;
          outline: none;
          margin-bottom: 12px;
        }
        .picker-search:focus {
          border-color: var(--primary);
          box-shadow: 0 0 0 3px color-mix(in srgb, var(--primary) 18%, transparent);
        }
        .picker-list {
          list-style: none;
          padding: 0;
          margin: 0 0 14px;
          max-height: 50vh;
          overflow-y: auto;
          border: 1px solid rgba(36, 21, 56, 0.12);
          border-radius: 12px;
          background: #fff;
        }
        .picker-list li {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 12px;
          padding: 14px 16px;
          border-bottom: 1px solid rgba(36, 21, 56, 0.06);
        }
        .picker-list li:last-child { border-bottom: 0; }
        .picker-list .picker-row-info { flex: 1 1 auto; min-width: 0; }
        .picker-list .picker-row-name {
          font-weight: 600;
          color: var(--ink);
          font-size: 15px;
        }
        .picker-list .picker-row-detail {
          font-size: 12px;
          color: rgba(0, 0, 0, 0.6);
          margin-top: 2px;
          overflow: hidden;
          text-overflow: ellipsis;
          white-space: nowrap;
        }
        .picker-list .picker-row-default {
          font-size: 10px;
          letter-spacing: 0.1em;
          text-transform: uppercase;
          font-weight: 700;
          color: var(--primary);
          background: color-mix(in srgb, var(--primary) 12%, transparent);
          padding: 3px 8px;
          border-radius: 999px;
          margin-left: 6px;
        }
        .picker-list-empty {
          padding: 28px 16px;
          text-align: center;
          color: rgba(0, 0, 0, 0.5);
          font-size: 13px;
        }
        .picker-foot {
          display: flex;
          justify-content: space-between;
          gap: 8px;
          align-items: center;
          margin-top: 4px;
        }
        .picker-foot > .btn-ghost { margin-left: auto; }
        /* All buttons inside .picker-dialog and .quick-create-dialog
           use the v0.10/v0.11 pill system via the global .btn base.
           The cream override in lib/page.ts already handles these
           dialogs (added in this pass) so .btn-ghost reads as dark
           text on cream, .btn-primary keeps its purple pill, and
           any default .btn falls back to a dark gradient. No
           surface-specific overrides needed. */

        /* =================================================================
           QUICK-CREATE DIALOG (New building/customer/profile).
           The dialog is a cream surface (not inside a cream-card), so
           .field input would default to dark-on-dark from the global
           .field rule. Override to a light inset surface like the
           workspace form. Also boost the h3 visibility.
           ================================================================= */
        .quick-create-dialog {
          border: 0;
          border-radius: 18px;
          padding: 24px;
          max-width: 588px; /* 540 + 24*2 padding ring */
          width: 92vw;
          background: transparent;
          color: var(--ink);
          box-shadow: none;
        }
        .quick-create-dialog > .quick-create-form {
          border-radius: 18px;
          box-shadow: 0 32px 80px rgba(0, 0, 0, 0.55), 0 2px 8px rgba(0, 0, 0, 0.25);
          background: var(--paper);
        }
        .quick-create-dialog::backdrop {
          background: rgba(0, 0, 0, 0.55);
          backdrop-filter: blur(3px);
        }
        .quick-create-form { padding: 26px 26px 20px; }
        .quick-create-form .picker-head { margin-bottom: 16px; }
        .quick-create-form .picker-head h3 {
          font-family: 'Fraunces', Georgia, serif;
          font-size: 24px;
          font-weight: 600;
          margin: 0 0 4px;
          color: var(--ink) !important;
        }
        .quick-create-form .field { margin-bottom: 14px; }
        .quick-create-form .field:last-of-type { margin-bottom: 0; }
        .quick-create-form .picker-foot { margin-top: 18px; }
        .quick-create-form .picker-foot > .btn-primary { margin-right: auto; }
        /* Force quick-create form fields to use the LIGHT inset bg. */
        .quick-create-dialog .field input,
        .quick-create-dialog .field select,
        .quick-create-dialog .field textarea {
          background: rgba(255, 255, 255, 0.7) !important;
          color: var(--ink) !important;
          border: 1px solid rgba(36, 21, 56, 0.18) !important;
        }
        .quick-create-dialog .field input:focus,
        .quick-create-dialog .field select:focus,
        .quick-create-dialog .field textarea:focus {
          background: #fff !important;
          border-color: var(--primary) !important;
        }
        .quick-create-dialog .field input::placeholder,
        .quick-create-dialog .field textarea::placeholder {
          color: rgba(36, 21, 56, 0.4) !important;
        }
        .quick-create-grid {
          display: grid;
          grid-template-columns: 1fr 1fr;
          gap: 12px;
        }
        .quick-create-error {
          margin: 12px 0 0;
          padding: 10px 14px;
          background: rgba(199, 90, 60, 0.10);
          border: 1px solid rgba(199, 90, 60, 0.35);
          color: #7a3520;
          border-radius: 8px;
          font-size: 13px;
        }
        .quick-create-error[hidden] { display: none; }

        /* Blurb save indicator (Cover subtitle, Notes, Bid title). */
        .blurb-status {
          font-family: ui-monospace, 'JetBrains Mono', monospace;
          font-size: 10px;
          letter-spacing: 0.14em;
          text-transform: uppercase;
          font-weight: 700;
          color: var(--primary);
          opacity: 0;
          transform: translateY(-2px);
          transition: opacity 250ms ease, transform 250ms ease;
        }
        .blurb-status.show {
          opacity: 1;
          transform: translateY(0);
        }

        /* =================================================================
           PDF preview frame — BUMPED to 1000px to use the new spacing.
           The right column grew (max 480px wide) so the iframe can show
           a full A4 page without forcing the operator to scroll. Min
           700px as a floor so it never collapses below readable size.
           ================================================================= */
        .bid-workspace-pdf-frame {
          margin-top: 0;
          position: relative;
          width: 100%;
          height: 1000px;
          flex: 1;
          min-height: 700px;
          background: rgba(0, 0, 0, 0.04);
          border: 1px solid rgba(0, 0, 0, 0.12);
          border-radius: 12px;
          overflow: hidden;
        }
        .bid-workspace-pdf-frame iframe {
          width: 100%;
          height: 100%;
          border: 0;
          background: #fff;
          display: block;
        }
        .bid-workspace-pdf-empty {
          position: absolute;
          inset: 0;
          display: flex;
          flex-direction: column;
          align-items: center;
          justify-content: center;
          text-align: center;
          color: rgba(0, 0, 0, 0.5);
        }
        .bid-workspace-pdf-empty[hidden] { display: none; }
        .bid-workspace-pdf-empty-icon {
          font-size: 48px;
          line-height: 1;
          opacity: 0.4;
        }
        .bid-workspace-pdf-loading {
          position: absolute;
          inset: 0;
          background: linear-gradient(
            100deg,
            rgba(245, 239, 230, 0.5) 30%,
            rgba(245, 239, 230, 0.85) 50%,
            rgba(245, 239, 230, 0.5) 70%
          );
          background-size: 200% 100%;
          animation: bid-pdf-shimmer 1.2s linear infinite;
          display: flex;
          align-items: center;
          justify-content: center;
          color: rgba(0, 0, 0, 0.5);
          font-size: 13px;
          font-weight: 500;
        }
        .bid-workspace-pdf-loading[hidden] { display: none; }
        @keyframes bid-pdf-shimmer {
          0% { background-position: 200% 0; }
          100% { background-position: -200% 0; }
        }
      </style>

      <script>
        (function () {
          // PR 1b.2 — picker popups + add/remove rows editor. Vanilla
          // JS, no framework. Reads the data from a hidden data
          // attribute on the form (data-cfg).

          var form = document.getElementById('bid-workspace-form');
          if (!form) return;

          var cfg = ${dataJson};
          var customers = cfg.customers || [];
          var buildings = cfg.buildings || [];
          var profiles = cfg.profiles || [];
          var tasks = cfg.tasks || [];

          // ---------- PICKER POPUPS ----------
          // Each kind (building, customer, profile) has its own dialog
          // and its own row-renderer that shows extra context per row.
          // The search field filters by name + the extra context.
          var PICKER_KINDS = {
            building: { dataFields: ['id', 'name', 'customer-id', 'sqft', 'areas'] },
            customer: { dataFields: ['id', 'name'] },
            profile:  { dataFields: ['id', 'name'] },
          };
          function itemsFor(kind) {
            if (kind === 'building') return buildings;
            if (kind === 'customer') return customers;
            if (kind === 'profile') return profiles;
            return [];
          }
          function rowDetailFor(kind, it) {
            if (kind === 'building') {
              var parts = [];
              if (it.sqft) parts.push(it.sqft.toLocaleString('en-US') + ' sqft');
              if (it.areas) parts.push(it.areas + (it.areas === 1 ? ' area' : ' areas'));
              return parts.join(' · ');
            }
            if (kind === 'customer') {
              // Build a small detail line: contact + address
              var c = [];
              if (it.contactName) c.push(it.contactName);
              if (it.address) c.push(it.address);
              return c.join(' · ');
            }
            if (kind === 'profile') {
              // Show wage + overhead + profit
              var p = [];
              if (it.wagePerHourCents != null) p.push('$' + (it.wagePerHourCents / 100).toFixed(2) + '/hr');
              if (it.overheadPct != null) p.push(it.overheadPct + '% overhead');
              if (it.profitPct != null) p.push(it.profitPct + '% profit');
              return p.join(' · ');
            }
            return '';
          }
          function rowMatches(kind, it, term) {
            if (!term) return true;
            var hay = (it.name || '').toLowerCase();
            if (kind === 'building') {
              if (it.address) hay += ' ' + it.address.toLowerCase();
              if (it.customerName) hay += ' ' + it.customerName.toLowerCase();
            } else if (kind === 'customer') {
              if (it.contactName) hay += ' ' + it.contactName.toLowerCase();
              if (it.address) hay += ' ' + it.address.toLowerCase();
            }
            return hay.indexOf(term) !== -1;
          }
          function renderPickerList(listEl, kind, searchTerm) {
            var fields = (PICKER_KINDS[kind] || {}).dataFields || ['id', 'name'];
            listEl.innerHTML = '';
            var term = (searchTerm || '').toLowerCase();
            var matches = itemsFor(kind).filter(function (it) { return rowMatches(kind, it, term); });
            if (matches.length === 0) {
              var li = document.createElement('li');
              li.className = 'picker-list-empty';
              li.innerHTML = kind === 'building' || kind === 'customer' || kind === 'profile'
                ? 'No matches. <a href="#" data-action="open-new" data-entity="' + kind + '">Create a new ' + kind + ' →</a>'
                : 'No matches.';
              listEl.appendChild(li);
              return;
            }
            matches.forEach(function (it) {
              var li = document.createElement('li');
              var info = document.createElement('div');
              info.className = 'picker-row-info';
              var name = document.createElement('div');
              name.className = 'picker-row-name';
              name.textContent = it.name;
              if (it.isDefault) {
                var pill = document.createElement('span');
                pill.className = 'picker-row-default';
                pill.textContent = 'default';
                name.appendChild(pill);
              }
              info.appendChild(name);
              var detail = rowDetailFor(kind, it);
              if (detail) {
                var d = document.createElement('div');
                d.className = 'picker-row-detail';
                d.textContent = detail;
                info.appendChild(d);
              }
              li.appendChild(info);
              var btn = document.createElement('button');
              btn.type = 'button';
              btn.className = 'btn btn-sm btn-primary picker-pick';
              btn.textContent = 'Pick';
              // PR 1 polish v3 bugfix: the Pick button needs a data-action
              // attribute for the global click handler to dispatch it
              // to pickBuilding / pickCustomer / pickProfile. Without
              // this, the button was a dead pixel — the global handler
              // bailed on the closest('[data-action]') selector.
              btn.setAttribute('data-action', 'pick-' + kind);
              fields.forEach(function (f) {
                // Normalize customer-id → customerId for the pick handler.
                var key = f.replace(/-([a-z])/g, function (_, c) { return c.toUpperCase(); });
                btn.setAttribute('data-' + key, it[key] != null ? String(it[key]) : '');
              });
              li.appendChild(btn);
              listEl.appendChild(li);
            });
          }

          function openPicker(kind) {
            var dlg = document.querySelector('[data-picker-dialog="' + kind + '"]');
            var list = dlg ? dlg.querySelector('.picker-list') : null;
            if (!dlg || !list) return;
            var search = dlg.querySelector('.picker-search');
            if (search) search.value = '';
            renderPickerList(list, kind, '');
            if (typeof dlg.showModal === 'function') dlg.showModal();
            else dlg.setAttribute('open', '');
            if (search) setTimeout(function () { search.focus(); }, 50);
          }
          function closePicker(kind) {
            var dlg = document.querySelector('[data-picker-dialog="' + kind + '"]');
            if (!dlg) return;
            if (typeof dlg.close === 'function') dlg.close();
            else dlg.removeAttribute('open');
          }

          // ---------- INLINE-CREATE DIALOGS ----------
          // The "+ New" button (and the "+ Create new X" link in the
          // picker) open a quick-create dialog. The operator fills the
          // form, submits, and the new entity is auto-selected into the
          // parent picker — without leaving the workspace.
          function openNewDialog(entity) {
            var dlg = document.querySelector('[data-quick-create="' + entity + '"]');
            if (!dlg) return;
            var form = dlg.querySelector('form');
            if (form) form.reset();
            var err = document.getElementById('new-' + entity + '-error');
            if (err) { err.hidden = true; err.textContent = ''; }
            if (typeof dlg.showModal === 'function') dlg.showModal();
            else dlg.setAttribute('open', '');
            var first = dlg.querySelector('input, select, textarea');
            if (first) setTimeout(function () { first.focus(); }, 50);
          }
          function closeNewDialog(entity) {
            var dlg = document.querySelector('[data-quick-create="' + entity + '"]');
            if (!dlg) return;
            if (typeof dlg.close === 'function') dlg.close();
            else dlg.removeAttribute('open');
          }
          function showNewError(entity, msg) {
            var err = document.getElementById('new-' + entity + '-error');
            if (!err) return;
            err.textContent = msg;
            err.hidden = false;
          }
          function submitQuickCreate(entity) {
            var dlg = document.querySelector('[data-quick-create="' + entity + '"]');
            if (!dlg) return;
            var form = dlg.querySelector('form');
            if (!form) return;
            var fd = new FormData(form);
            var body = {};
            fd.forEach(function (v, k) {
              if (typeof v === 'string') body[k] = v.trim();
            });
            if (!body.name) { showNewError(entity, 'Name is required.'); return; }
            // For profile, add the productivity map with sensible defaults.
            if (entity === 'profile') {
              body.productivity = { office: 2500, restroom: 800, general: 1500 };
              // Coerce numeric fields.
              ['wagePerHourCents', 'overheadPct', 'profitPct', 'consumablesPerSqftCents'].forEach(function (k) {
                if (body[k] !== undefined && body[k] !== '') body[k] = parseInt(body[k], 10) || 0;
                else if (k !== 'wagePerHourCents' && k !== 'consumablesPerSqftCents') body[k] = 0;
              });
            }
            // For building, coerce numeric.
            if (entity === 'building') {
              if (body.sqft !== undefined && body.sqft !== '') body.sqft = parseInt(body.sqft, 10) || 0;
              if (!body.sqft) delete body.sqft;
            }
            var btn = dlg.querySelector('[data-quick-create-submit="' + entity + '"]');
            var oldText = btn ? btn.textContent : '';
            if (btn) { btn.disabled = true; btn.textContent = 'Creating…'; }
            showNewError(entity, '');
            fetch('/api/' + (entity === 'profile' ? 'profiles' : entity + 's'), {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(body),
            }).then(function (r) {
              if (!r.ok) {
                return r.json().then(function (err) {
                  showNewError(entity, (err && (err.message || err.error)) || ('HTTP ' + r.status));
                }).catch(function () { showNewError(entity, 'HTTP ' + r.status); });
                return null;
              }
              return r.json().then(function (resp) {
                // The POST endpoints return { building/customer/profile: {...} }.
                var newEntity = resp.building || resp.customer || resp.profile;
                if (!newEntity || !newEntity.id) { showNewError(entity, 'Unexpected server response.'); return null; }
                // Add to the in-memory list, re-render the picker, select the new entity, close.
                if (entity === 'building') {
                  buildings.unshift({ id: newEntity.id, name: newEntity.name, customerId: newEntity.customerId, sqft: newEntity.sqft, areaCount: 0 });
                } else if (entity === 'customer') {
                  customers.unshift({ id: newEntity.id, name: newEntity.name });
                } else if (entity === 'profile') {
                  profiles.unshift({ id: newEntity.id, name: newEntity.name, isDefault: newEntity.isDefault, wagePerHourCents: newEntity.wagePerHourCents, overheadPct: newEntity.overheadPct, profitPct: newEntity.profitPct });
                }
                // Re-render the picker's list (if the dialog is open), then select.
                var pickerList = document.querySelector('[data-picker-dialog="' + entity + '"] .picker-list');
                if (pickerList && pickerList.offsetParent !== null) {
                  var search = document.querySelector('[data-picker-dialog="' + entity + '"] .picker-search');
                  renderPickerList(pickerList, entity, search ? search.value : '');
                }
                // Auto-select the new entity.
                if (entity === 'building') selectBuilding(newEntity.id, newEntity.name, newEntity.customerId, 0);
                else if (entity === 'customer') selectCustomer(newEntity.id, newEntity.name);
                else if (entity === 'profile') selectProfile(newEntity.id, newEntity.name);
                closeNewDialog(entity);
                schedulePdfPreview();
                return null;
              });
            }).catch(function (err) {
              showNewError(entity, (err && err.message) || 'Network error');
            }).finally(function () {
              if (btn) { btn.disabled = false; btn.textContent = oldText; }
            });
          }

          // ---------- GLOBAL CLICK HANDLER ----------
          // Picker pick, picker open/close, quick-create open/close/
          // submit, blurb discard.
          document.body.addEventListener('click', function (e) {
            var t = e.target.closest('[data-action]');
            if (!t) return;
            var action = t.getAttribute('data-action');
            if (action === 'open-picker') {
              openPicker(t.getAttribute('data-picker'));
            } else if (action === 'close-picker') {
              closePicker(t.getAttribute('data-picker'));
            } else if (action === 'open-new') {
              openNewDialog(t.getAttribute('data-entity'));
            } else if (action === 'close-new') {
              closeNewDialog(t.getAttribute('data-entity'));
            } else if (action === 'pick-building') {
              pickBuilding(t);
            } else if (action === 'pick-customer') {
              pickCustomer(t);
            } else if (action === 'pick-profile') {
              pickProfile(t);
            } else if (action === 'new-building' || action === 'new-customer') {
              // Legacy fallback (shouldn't fire — the new dialogs handle it).
              window.location.href = '/app/pipeline/customers?new=1';
            }
          });

          // PR 1 polish v4: close any open dialog when the operator
          // clicks outside the dialog content (i.e. on the backdrop).
          // Native <dialog> doesn't close on outside click by default.
          // We give the dialog a transparent padding ring so the
          // backdrop area is a real click target. The click handler
          // fires when the click target is the dialog itself (the
          // padding ring), not a child element.
          ['building', 'customer', 'profile'].forEach(function (kind) {
            var dlg = document.querySelector('[data-picker-dialog="' + kind + '"]');
            if (!dlg) return;
            dlg.addEventListener('click', function (ev) {
              // If the click landed on the dialog element ITSELF
              // (not a descendant), it's a backdrop click. Close.
              if (ev.target === dlg) {
                if (typeof dlg.close === 'function') dlg.close();
                else dlg.removeAttribute('open');
              }
            });
          });
          ['building', 'customer', 'profile'].forEach(function (entity) {
            var dlg = document.querySelector('[data-quick-create="' + entity + '"]');
            if (!dlg) return;
            dlg.addEventListener('click', function (ev) {
              if (ev.target === dlg) {
                if (typeof dlg.close === 'function') dlg.close();
                else dlg.removeAttribute('open');
              }
            });
          });
          // Quick-create form submit.
          document.body.addEventListener('submit', function (e) {
            var form = e.target.closest('[data-quick-create] form');
            if (!form) return;
            e.preventDefault();
            var entity = form.closest('[data-quick-create]').getAttribute('data-quick-create');
            submitQuickCreate(entity);
          });

          // Filter the picker list as the operator types.
          document.body.addEventListener('input', function (e) {
            if (!e.target.matches('[data-picker-search]')) return;
            var kind = e.target.getAttribute('data-picker-search');
            var dlg = document.querySelector('[data-picker-dialog="' + kind + '"]');
            var list = dlg ? dlg.querySelector('.picker-list') : null;
            if (list) renderPickerList(list, kind, e.target.value);
          });

          // Pre-render the lists on load so the dialogs open fast.
          var bList = document.getElementById('building-picker-list');
          var cList = document.getElementById('customer-picker-list');
          var pList = document.getElementById('profile-picker-list');
          if (bList) renderPickerList(bList, 'building', '');
          if (cList) renderPickerList(cList, 'customer', '');
          if (pList) renderPickerList(pList, 'profile', '');

          // ---------- PICK HANDLERS ----------
          // selectXxx set the hidden <select> value + the visible card
          // label. Used by both the picker Pick button and the quick-
          // create success path.
          function selectBuilding(id, name, customerId, areas) {
            var sel = document.getElementById('buildingId');
            var label = document.getElementById('building-selected');
            var titleEl = document.getElementById('title');
            var customerSel = document.getElementById('customerId');
            var customerLabel = document.getElementById('customer-selected');
            // Add to the select if not present (handles the
            // quick-create path where the new option isn't in the
            // original HTML).
            if (sel && !Array.prototype.find.call(sel.options, function (o) { return o.value === id; })) {
              var opt = document.createElement('option');
              opt.value = id;
              opt.textContent = name;
              opt.setAttribute('data-customer-id', customerId || '');
              opt.setAttribute('data-sqft', '0');
              opt.setAttribute('data-areas', String(areas || 0));
              sel.insertBefore(opt, sel.options[1] || null);
            }
            if (sel) sel.value = id;
            if (label) {
              label.setAttribute('data-picked', '1');
              label.innerHTML = '<span class="picker-selected-label">' +
                escapeHtml(name) + (areas > 0 ? ' <span class="picker-selected-detail">(' + areas + ' areas)</span>' : '') + '</span>';
            }
            // Pre-fill title if empty or still the placeholder pattern.
            if (titleEl && (!titleEl.value || /.+ — proposal$/.test(titleEl.value))) {
              titleEl.value = name + ' — proposal';
            }
            // Pre-fill the customer from the building's link.
            if (customerId && customerSel) {
              if (!Array.prototype.find.call(customerSel.options, function (o) { return o.value === customerId; })) {
                // Customer id from a newly-created building; we don't
                // have the name, so look it up from our in-memory list.
                var cobj = customers.find(function (c) { return c.id === customerId; });
                if (cobj) {
                  var copt = document.createElement('option');
                  copt.value = customerId;
                  copt.textContent = cobj.name;
                  customerSel.insertBefore(copt, customerSel.options[1] || null);
                }
              }
              if (Array.prototype.find.call(customerSel.options, function (o) { return o.value === customerId; })) {
                customerSel.value = customerId;
                var cname = '';
                for (var i = 0; i < customerSel.options.length; i++) {
                  if (customerSel.options[i].value === customerId) {
                    cname = customerSel.options[i].textContent;
                    break;
                  }
                }
                if (customerLabel) {
                  customerLabel.setAttribute('data-picked', '1');
                  customerLabel.innerHTML = '<span class="picker-selected-label">' + escapeHtml(cname) + '</span>';
                }
              }
            }
          }
          function selectCustomer(id, name) {
            var sel = document.getElementById('customerId');
            var label = document.getElementById('customer-selected');
            if (sel && !Array.prototype.find.call(sel.options, function (o) { return o.value === id; })) {
              var opt = document.createElement('option');
              opt.value = id;
              opt.textContent = name;
              sel.insertBefore(opt, sel.options[1] || null);
            }
            if (sel) sel.value = id;
            if (label) {
              label.setAttribute('data-picked', '1');
              label.innerHTML = '<span class="picker-selected-label">' + escapeHtml(name) + '</span>';
            }
          }
          function selectProfile(id, name) {
            var sel = document.getElementById('profileId');
            var label = document.getElementById('profile-selected');
            if (sel && !Array.prototype.find.call(sel.options, function (o) { return o.value === id; })) {
              var opt = document.createElement('option');
              opt.value = id;
              opt.textContent = name;
              sel.insertBefore(opt, sel.options[1] || null);
            }
            if (sel) sel.value = id;
            if (label) {
              label.setAttribute('data-picked', '1');
              label.innerHTML = '<span class="picker-selected-label">' + escapeHtml(name) + '</span>';
            }
          }
          function pickBuilding(btn) {
            selectBuilding(
              btn.getAttribute('data-id'),
              btn.getAttribute('data-name') || '',
              btn.getAttribute('data-customerId') || '',
              parseInt(btn.getAttribute('data-areas') || '0', 10)
            );
            closePicker('building');
            schedulePdfPreview();
          }
          function pickCustomer(btn) {
            selectCustomer(btn.getAttribute('data-id'), btn.getAttribute('data-name') || '');
            closePicker('customer');
            schedulePdfPreview();
          }
          function pickProfile(btn) {
            selectProfile(btn.getAttribute('data-id'), btn.getAttribute('data-name') || '');
            closePicker('profile');
            schedulePdfPreview();
          }
          function escapeHtml(s) {
            return String(s)
              .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
              .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
          }

          // ---------- RECURRING TOGGLE ----------
          // When OFF (default), the bid is one-time: visits per month
          // is 0 and the input is disabled. When ON, visits per month
          // is editable and defaults to 22 (nightly M–F).
          var recurringBtn = document.getElementById('recurring-toggle');
          var recurringState = document.getElementById('recurring-state');
          var visitsInput = document.getElementById('visitsPerMonth');
          var visitsHint = document.getElementById('visits-hint');
          function applyRecurringState() {
            var isOn = recurringBtn && recurringBtn.getAttribute('aria-pressed') === 'true';
            if (recurringBtn) recurringBtn.setAttribute('aria-pressed', isOn ? 'true' : 'false');
            if (recurringState) recurringState.textContent = isOn ? 'on' : 'off';
            if (visitsInput) {
              visitsInput.disabled = !isOn;
              if (!isOn) {
                visitsInput.value = '0';
                visitsInput.setAttribute('min', '0');
              } else {
                if (parseInt(visitsInput.value, 10) <= 0) visitsInput.value = '22';
                visitsInput.setAttribute('min', '1');
              }
            }
            if (visitsHint) {
              visitsHint.textContent = isOn
                ? '1 = one-time · 22 = nightly M–F · 30 = daily. Default is nightly commercial.'
                : 'Recurring is off — this is a one-time bid. Flip the switch to set a monthly schedule.';
            }
          }
          if (recurringBtn) {
            recurringBtn.addEventListener('click', function () {
              var wasOn = recurringBtn.getAttribute('aria-pressed') === 'true';
              recurringBtn.setAttribute('aria-pressed', wasOn ? 'false' : 'true');
              applyRecurringState();
              schedulePdfPreview();
            });
            applyRecurringState();
          }

          // ---------- BLURB SAVE INDICATOR + DISCARD ----------
          // Each blurb (cover subtitle, notes) shows a "✓ Saved" pulse
          // next to the label for 1.5s after blur, and has a "Discard"
          // button that resets the field to its initial value.
          function attachBlurbBehavior(name) {
            var ta = document.getElementById(name);
            var status = document.getElementById(name + '-status');
            var statusTimer = null;
            if (ta) {
              var initial = ta.value;
              ta.addEventListener('blur', function () {
                if (ta.value === initial) return;
                if (status) {
                  status.textContent = '✓ saved';
                  status.classList.add('show');
                  if (statusTimer) clearTimeout(statusTimer);
                  statusTimer = setTimeout(function () {
                    if (status) status.classList.remove('show');
                  }, 1500);
                }
                schedulePdfPreview();
              });
            }
          }
          attachBlurbBehavior('title');
          attachBlurbBehavior('coverSubtitle');
          attachBlurbBehavior('notes');
          // Discard button: clear the blurb to empty + brief "cleared" pulse.
          document.body.addEventListener('click', function (e) {
            var t = e.target.closest('[data-blurb-action="discard"]');
            if (!t) return;
            var name = t.getAttribute('data-blurb-target');
            if (!name) return;
            var ta = document.getElementById(name);
            var status = document.getElementById(name + '-status');
            if (ta) {
              ta.value = '';
              ta.focus();
              if (status) {
                status.textContent = '✓ cleared';
                status.classList.add('show');
                setTimeout(function () { if (status) status.classList.remove('show'); }, 1500);
              }
              schedulePdfPreview();
            }
          });

          // ---------- AREAS EDITOR (add/remove rows) ----------
          var editor = document.getElementById('areas-editor');
          var areasJsonInput = document.getElementById('areasJson');
          var summary = document.getElementById('areas-summary');
          var addBtn = document.getElementById('add-area');

          function makeRow(initial) {
            initial = initial || {};
            var row = document.createElement('div');
            row.className = 'area-row';
            row.innerHTML =
              '<input type="text" name="area_name" placeholder="Area name" value="' + escapeHtml(initial.name || '') + '" />' +
              '<input type="number" name="area_sqft" placeholder="Sqft" min="0" step="1" value="' + (initial.sqft || 0) + '" />' +
              '<select name="area_task">' +
                tasks.map(function (t) {
                  var sel = (initial.task && initial.task === t) ? ' selected' : '';
                  return '<option value="' + escapeHtml(t) + '"' + sel + '>' + escapeHtml(t) + '</option>';
                }).join('') +
              '</select>' +
              '<button type="button" class="btn-remove" data-action="remove-area" aria-label="Remove area">×</button>';
            editor.appendChild(row);
            syncAreasJson();
          }

          function syncAreasJson() {
            var rows = editor ? editor.querySelectorAll('.area-row') : [];
            var areas = [];
            rows.forEach(function (r) {
              var n = r.querySelector('[name="area_name"]');
              var s = r.querySelector('[name="area_sqft"]');
              var t = r.querySelector('[name="area_task"]');
              areas.push({
                name: n ? n.value.trim() : '',
                sqft: s ? parseInt(s.value, 10) || 0 : 0,
                task: t ? t.value : (tasks[0] || 'general'),
              });
            });
            if (areasJsonInput) areasJsonInput.value = JSON.stringify(areas);
            // Update the summary (count + total sqft).
            if (summary) {
              var totalSqft = areas.reduce(function (a, x) { return a + (x.sqft || 0); }, 0);
              summary.textContent = areas.length + ' area' + (areas.length === 1 ? '' : 's') + ' · ' + totalSqft.toLocaleString('en-US') + ' sqft';
            }
          }

          if (addBtn) addBtn.addEventListener('click', function () { makeRow({ task: tasks[0] || 'general' }); });
          if (editor) {
            editor.addEventListener('input', syncAreasJson);
            editor.addEventListener('click', function (e) {
              var t = e.target.closest('[data-action="remove-area"]');
              if (!t) return;
              var row = t.closest('.area-row');
              if (row) { row.parentNode.removeChild(row); syncAreasJson(); }
            });
          }
          // Pre-seed: one empty row.
          makeRow({ task: tasks[0] || 'general' });

          // ---------- LIVE PDF PREVIEW (PR 1c, 2026-08-12) ----------
          // Debounced 300ms POST to /api/bids/pdf/preview. The response
          // is application/pdf; we wrap it in a Blob URL and feed the
          // iframe. Old blob URLs are revoked to avoid leaks.
          // AbortController cancels in-flight requests when a new one
          // starts (so out-of-order responses don't overwrite the
          // latest render with an older one).
          var pdfIframe = document.getElementById('pdf-iframe');
          var pdfEmpty = document.getElementById('pdf-empty');
          var pdfStatus = document.getElementById('pdf-status');
          var pdfFrame = document.getElementById('pdf-frame');
          var pdfDebounceTimer = null;
          var pdfInFlight = null;
          var lastBlobUrl = null;

          function setPdfStatus(text) {
            if (pdfStatus) pdfStatus.textContent = text || '—';
          }
          function showPdfLoading(text) {
            if (!pdfFrame) return;
            var existing = document.getElementById('pdf-loading');
            if (existing) existing.remove();
            var overlay = document.createElement('div');
            overlay.className = 'bid-workspace-pdf-loading';
            overlay.id = 'pdf-loading';
            overlay.textContent = text || 'Rendering…';
            pdfFrame.appendChild(overlay);
          }
          function hidePdfLoading() {
            var existing = document.getElementById('pdf-loading');
            if (existing) existing.remove();
          }

          function collectPreviewPayload() {
            var areas = [];
            var rows = editor ? editor.querySelectorAll('.area-row') : [];
            rows.forEach(function (r) {
              var n = r.querySelector('[name="area_name"]');
              var s = r.querySelector('[name="area_sqft"]');
              var t = r.querySelector('[name="area_task"]');
              var name = n ? n.value.trim() : '';
              if (!name) return;
              areas.push({
                name: name,
                sqft: s ? parseInt(s.value, 10) || 0 : 0,
                task: t ? t.value : (tasks[0] || 'general'),
              });
            });
            var profileEl = document.getElementById('profileId');
            var customerEl = document.getElementById('customerId');
            var buildingEl = document.getElementById('buildingId');
            return {
              title: (document.getElementById('title') || {}).value || '',
              coverSubtitle: (document.getElementById('coverSubtitle') || {}).value || '',
              visitsPerMonth: parseInt((document.getElementById('visitsPerMonth') || {}).value || '0', 10) || 0,
              profileId: profileEl ? profileEl.value : '',
              customerId: customerEl ? customerEl.value : '',
              buildingId: buildingEl ? buildingEl.value : '',
              areas: areas,
            };
          }

          // Empty-state hint shown in the PDF frame's status pill when
          // the form isn't ready to render. Stable — only updates the
          // status text when the missing-field state actually changes
          // (profile pick, area add/remove). Doesn't flicker on every
          // keystroke in a text field while the form is still incomplete.
          var lastMissingMessage = '';
          function updateEmptyState() {
            var profileEl = document.getElementById('profileId');
            var msg;
            if (!profileEl || !profileEl.value) {
              msg = 'Pick a profile';
            } else {
              msg = 'Add an area';
            }
            if (msg !== lastMissingMessage) {
              lastMissingMessage = msg;
              setPdfStatus(msg);
            }
          }
          function isFormReady() {
            var profileEl = document.getElementById('profileId');
            if (!profileEl || !profileEl.value) return false;
            var rows = editor ? editor.querySelectorAll('.area-row') : [];
            for (var i = 0; i < rows.length; i++) {
              var n = rows[i].querySelector('[name="area_name"]');
              if (n && n.value.trim()) return true;
            }
            return false;
          }

          function renderPdfPreview() {
            if (!pdfIframe) return;
            var payload = collectPreviewPayload();
            // Gate the render on form completeness. The operator wants
            // the PDF to appear ONLY when the form is filled in (profile
            // picked + ≥1 area with a name). Before that, the empty
            // state hint is stable and doesn't flicker on every keystroke.
            if (!payload.profileId) {
              updateEmptyState();
              return;
            }
            if (payload.areas.length === 0) {
              updateEmptyState();
              return;
            }
            if (pdfInFlight) {
              try { pdfInFlight.abort(); } catch (e) { /* ignore */ }
              pdfInFlight = null;
            }
            var ctrl = new AbortController();
            pdfInFlight = ctrl;
            setPdfStatus('Rendering…');
            showPdfLoading('Rendering…');
            fetch('/api/bids/pdf/preview', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(payload),
              signal: ctrl.signal,
            }).then(function (r) {
              if (!r.ok) {
                hidePdfLoading();
                if (r.status === 401) {
                  setPdfStatus('Sign in again');
                  return null;
                }
                return r.json().then(function (err) {
                  setPdfStatus(err.message || ('HTTP ' + r.status));
                  return null;
                });
              }
              return r.blob().then(function (blob) {
                if (pdfInFlight !== ctrl) return; // a newer render is in flight
                var url = URL.createObjectURL(blob);
                if (lastBlobUrl) {
                  try { URL.revokeObjectURL(lastBlobUrl); } catch (e) { /* ignore */ }
                }
                lastBlobUrl = url;
                pdfIframe.src = url;
                pdfIframe.hidden = false;
                if (pdfEmpty) pdfEmpty.hidden = true;
                var cache = r.headers.get('X-Pdf-Cache') || 'MISS';
                var sizeKb = Math.round(blob.size / 1024);
                setPdfStatus(cache === 'HIT' ? ('Cached · ' + sizeKb + ' KB') : ('Live · ' + sizeKb + ' KB'));
                lastMissingMessage = ''; // form is complete; clear so the next incomplete state re-shows the hint
                hidePdfLoading();
                // PR 1d: a successful render is the signal to auto-save
                // the current form state. The first save creates a draft
                // bid; subsequent saves PATCH the same bid. Debounced +
                // abortable to avoid piling up requests on a fast typist.
                scheduleAutoSave();
              });
            }).catch(function (err) {
              if (err && err.name === 'AbortError') return; // superseded
              hidePdfLoading();
              setPdfStatus('Render failed');
              // eslint-disable-next-line no-console
              console.error('[pdf-preview] failed:', err);
            }).finally(function () {
              if (pdfInFlight === ctrl) pdfInFlight = null;
            });
          }

          function schedulePdfPreview() {
            if (pdfDebounceTimer) clearTimeout(pdfDebounceTimer);
            pdfDebounceTimer = setTimeout(renderPdfPreview, 300);
          }

          // Wire change listeners to every input that affects the PDF.
          form.addEventListener('input', schedulePdfPreview);
          form.addEventListener('change', schedulePdfPreview);
          // The picker popups update hidden <select> values programmatically;
          // also fire on click of the picker Pick buttons (the click handler
          // above sets the value but doesn't dispatch change).
          document.body.addEventListener('click', function (e) {
            if (!e.target.closest('.picker-pick')) return;
            schedulePdfPreview();
          });
          // Areas editor adds/removes rows — sync the JSON then schedule.
          if (editor) {
            var origSync = syncAreasJson;
            syncAreasJson = function () {
              origSync();
              schedulePdfPreview();
            };
          }

          // =================================================================
          // PR 1d (2026-08-12): AUTO-SAVE
          // =================================================================
          // On the first successful PDF render, POST the current form state
          // to /api/bids/draft-from-preview to create a draft bid. Stash the
          // returned bidId. On every subsequent render, PATCH the existing
          // bid with the new form state. AbortController cancels in-flight
          // requests on a fast typist. The page head shows a small "Auto-
          // saved" pill with a relative timestamp.
          //
          // If the operator then clicks "Save as draft" explicitly, the
          // form's action is repointed to /app/pipeline/bids/new?from=<id>
          // so the existing edit handler picks up the same draft and the
          // operator lands on the detail page of the now-explicit draft.
          var draftBidId = null;
          var autoSaveInFlight = null;
          var autoSaveDebounceTimer = null;
          var lastAutoSavedAt = 0;
          var autoSaveClockTimer = null;

          function setAutoSaveLabel(text, mode) {
            var pill = document.getElementById('bid-autosave');
            var label = document.getElementById('bid-autosave-label');
            if (!pill || !label) return;
            if (text) label.textContent = text;
            if (pill.hidden) pill.hidden = false;
            pill.classList.remove('error');
            if (mode === 'saving') pill.classList.add('saving');
            else pill.classList.remove('saving');
          }
          function setAutoSaveError(text) {
            var pill = document.getElementById('bid-autosave');
            var label = document.getElementById('bid-autosave-label');
            if (!pill || !label) return;
            if (pill.hidden) pill.hidden = false;
            label.textContent = text || 'Save failed';
            pill.classList.add('error');
            pill.classList.remove('saving');
          }
          function updateAutoSaveClock() {
            if (!lastAutoSavedAt) return;
            var pill = document.getElementById('bid-autosave');
            var label = document.getElementById('bid-autosave-label');
            if (!pill || !label) return;
            if (pill.classList.contains('saving')) return;
            var sec = Math.floor((Date.now() - lastAutoSavedAt) / 1000);
            if (sec < 5) label.textContent = 'Auto-saved';
            else if (sec < 60) label.textContent = 'Saved · ' + sec + 's ago';
            else if (sec < 3600) label.textContent = 'Saved · ' + Math.floor(sec / 60) + 'm ago';
            else label.textContent = 'Saved · ' + Math.floor(sec / 3600) + 'h ago';
          }
          if (autoSaveClockTimer) clearInterval(autoSaveClockTimer);
          autoSaveClockTimer = setInterval(updateAutoSaveClock, 5000);

          function doAutoSave() {
            if (autoSaveInFlight) {
              try { autoSaveInFlight.abort(); } catch (e) { /* ignore */ }
              autoSaveInFlight = null;
            }
            var payload = collectPreviewPayload();
            if (!payload.profileId) return; // need a profile to save
            if (payload.areas.length === 0) return; // need ≥1 area to save
            var ctrl = new AbortController();
            autoSaveInFlight = ctrl;
            setAutoSaveLabel('Saving…', 'saving');
            var url = draftBidId
              ? '/api/bids/' + encodeURIComponent(draftBidId)
              : '/api/bids/draft-from-preview';
            var method = draftBidId ? 'PATCH' : 'POST';
            fetch(url, {
              method: method,
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                title: payload.title,
                coverSubtitle: payload.coverSubtitle || null,
                visitsPerMonth: payload.visitsPerMonth || 1,
                priceProfileId: payload.profileId,
                customerId: payload.customerId || null,
                buildingId: payload.buildingId || null,
                areas: payload.areas,
              }),
              signal: ctrl.signal,
            }).then(function (r) {
              if (!r.ok) {
                if (r.status === 401) {
                  setAutoSaveError('Sign in again');
                  return null;
                }
                return r.json().then(function (err) {
                  setAutoSaveError(err.message || ('HTTP ' + r.status));
                  return null;
                });
              }
              return r.json().then(function (data) {
                if (autoSaveInFlight !== ctrl) return; // a newer save is in flight
                if (!draftBidId && data && data.bidId) {
                  draftBidId = data.bidId;
                  // Repoint the form action to the existing draft so the
                  // explicit "Save as draft" click lands on the detail
                  // page of THIS draft (not a fresh duplicate).
                  if (form) form.setAttribute('action', '/app/pipeline/bids/new?from=' + encodeURIComponent(draftBidId));
                }
                lastAutoSavedAt = Date.now();
                // Mark the save as complete: drop the saving class so
                // updateAutoSaveClock stops bailing, then update the label.
                var pillEl = document.getElementById('bid-autosave');
                if (pillEl) pillEl.classList.remove('saving');
                updateAutoSaveClock();
              });
            }).catch(function (err) {
              if (err && err.name === 'AbortError') return; // superseded
              setAutoSaveError('Save failed');
              // eslint-disable-next-line no-console
              console.error('[auto-save] failed:', err);
            }).finally(function () {
              if (autoSaveInFlight === ctrl) autoSaveInFlight = null;
            });
          }

          function scheduleAutoSave() {
            if (autoSaveDebounceTimer) clearTimeout(autoSaveDebounceTimer);
            // 800ms debounce — slower than the PDF preview (300ms) so a
            // typist's burst of keystrokes collapses into 1-2 PATCH calls
            // rather than 5+.
            autoSaveDebounceTimer = setTimeout(doAutoSave, 800);
          }
        })();
      </script>
    </div>
  `;

  const { orgs } = await loadUserOrgs(c, user);
  return c.html(
    renderShell({
      title: 'New bid · Tidy',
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

export default appBidWorkspace;
