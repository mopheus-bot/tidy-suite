/**
 * /app/customers/building-templates — V3 Customers > Building Templates.
 *
 * Per IA-V3.md §3.2 + §9.5 PR-E (2026-08-14): the V3 surface
 * for the global building-template library. Building templates
 * are SEED data, not per-org (per LLM-SHIFT-PLAN.md §Level 2
 * and the doc comment on `app/src/routes/building-templates.ts`).
 * Editing is admin-only via the seed script; the v3 page is
 * READ-ONLY — the user browses the library, sees the area
 * defaults, and learns what each segment looks like.
 *
 * The V3 popup pattern doesn't apply here (no editable entity,
 * no per-org state). The page IS the experience: a card grid
 * of every segment, each card showing label + description +
 * area defaults + the bid-form "Use template" hint.
 *
 * Subtab: `Building Templates` in the Customers popup — was
 * marked `future: true` per §14.4, now un-flagged since this
 * page ships.
 */
import { Hono } from 'hono';
import { asc, eq, isNull, or } from 'drizzle-orm';
import { getDb } from '../db/client';
import { safeJson } from '../lib/safe-json';
import * as schema from '../db/schema';
import type { Env } from '../lib/env';
import { loadUserOrgs, getTrialState, hasRoleAtLeast } from '../lib/auth-middleware';
import { escape, renderShell, type SessionUser } from '../lib/page';
import { renderEntityPopup, entityPopupScript } from '../lib/entity-popup';

const appCustomersBuildingTemplates = new Hono<{
  Bindings: Env;
  Variables: { user: SessionUser | null };
}>();

// IA-V3 PR-B (2026-08-14): sub-app middleware scoped to `/` (not
// `*`) so V3 sub-paths under this surface fall through to the
// parent's notFound handler. See IA-V3.md §14.3 for the rationale.
appCustomersBuildingTemplates.use('/', async (c, next) => {
  const user = c.get('user');
  if (!user) return c.redirect('/');
  await next();
});

// =============================================================================
// View-model + presenters
// =============================================================================

type AreaDefault = {
  name: string;
  pct: number;
  task?: string;
  sort_order?: number;
};

type TemplateRow = {
  id: string;
  segment: string;
  label: string;
  description: string | null;
  appliesTo: 'commercial' | 'residential' | 'both';
  // `areaDefaults` is a TEXT column in D1 (notNull) — but the
  // Drizzle schema types it as `unknown` (JSON-encoded text).
  // The actual read is always a string; cast on entry.
  areaDefaults: string;
  hint: string | null;
  // NULL = global seed; set = per-org customization (v0.7.7).
  orgId: string | null;
};

type ViewModel = {
  id: string;
  segment: string;
  label: string;
  description: string;
  appliesTo: 'commercial' | 'residential' | 'both';
  appliesToLabel: string;
  hint: string;
  areas: AreaDefault[];
  areaSummary: string;
  // Per-org customs get a "Custom" badge so the operator can
  // distinguish their org's overrides from the global seed.
  isCustom: boolean;
};

function toViewModel(t: TemplateRow): ViewModel {
  const raw = safeJson(t.areaDefaults);
  const areas: AreaDefault[] = Array.isArray(raw) ? (raw as AreaDefault[]) : [];
  const sorted = [...areas].sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0));
  const areaSummary = sorted.length === 0
    ? 'No area defaults'
    : sorted.map((a) => a.name + (typeof a.pct === 'number' ? ' (' + a.pct + '%)' : '')).join(' · ');
  const appliesToLabel = t.appliesTo === 'both' ? 'Commercial + Residential' : t.appliesTo === 'commercial' ? 'Commercial' : 'Residential';
  return {
    id: t.id,
    segment: t.segment,
    label: t.label,
    description: t.description ?? '',
    appliesTo: t.appliesTo,
    appliesToLabel,
    hint: t.hint ?? '',
    areas: sorted,
    areaSummary,
    isCustom: t.orgId !== null,
  };
}

function buildTemplateCard(vm: ViewModel): string {
  const segmentId = 'bldgtpl-' + escape(vm.segment);
  // The "Custom" badge on per-org cards. v0.7.7 — distinguishes
  // the org's overrides from the global seed library. Amber pill
  // (the brand's "this is YOUR thing" voice), uppercase
  // monospace label, mirrors the visual language of the
  // .bldgtpl-segment-pill but in amber.
  const customBadge = vm.isCustom
    ? ' <span class="bldgtpl-custom-badge" title="This is a per-org template — visible only to your org.">Custom</span>'
    : '';
  const areaList = vm.areas.length === 0
    ? '<div class="bldgtpl-areas-empty">No area defaults — this template starts blank.</div>'
    : '<ul class="bldgtpl-areas">' + vm.areas.map((a) => {
        const pct = typeof a.pct === 'number' ? a.pct + '%' : '—';
        const task = a.task ? ' <span class="bldgtpl-task">' + escape(a.task) + '</span>' : '';
        return '<li class="bldgtpl-area"><span class="bldgtpl-area-name">' + escape(a.name) + '</span>'
          + '<span class="bldgtpl-area-pct">' + pct + '</span>' + task + '</li>';
      }).join('') + '</ul>';
  return '<article class="bldgtpl-card" id="' + segmentId + '" data-segment="' + escape(vm.segment) + '" data-template-id="' + escape(vm.id) + '">'
    + '<header class="bldgtpl-head">'
    + '<div class="bldgtpl-head-left">'
    + '<span class="bldgtpl-eyebrow">' + escape(vm.appliesToLabel) + '</span>'
    + '<h3 class="bldgtpl-title">' + escape(vm.label) + customBadge + '</h3>'
    + '</div>'
    + '<span class="bldgtpl-segment-pill" title="Template key">' + escape(vm.segment) + '</span>'
    + '</header>'
    + (vm.description ? '<p class="bldgtpl-desc">' + escape(vm.description) + '</p>' : '')
    + '<div class="bldgtpl-areas-wrap">'
    + '<div class="bldgtpl-areas-label">Area defaults</div>'
    + areaList
    + '<div class="bldgtpl-areas-summary">' + escape(vm.areaSummary) + '</div>'
    + '</div>'
    + (vm.hint ? '<div class="bldgtpl-hint">'
      + '<span class="bldgtpl-hint-label">In the bid form</span>'
      + '<p class="bldgtpl-hint-body">' + escape(vm.hint) + '</p>'
      + '</div>' : '')
    + '</article>';
}

function buildPageBody(opts: { rowsCount: number; cardsHtml: string; stylesHtml: string; canCreate: boolean }): string {
  const { rowsCount, cardsHtml, stylesHtml, canCreate } = opts;
  const pageSub = rowsCount === 0
    ? 'The building-template library is empty. Add a template with the + New button, or ask the Tidy team to run the seed script.'
    : rowsCount + ' ' + (rowsCount === 1 ? 'template' : 'templates') + ' · global seed library + your org\'s per-org customizations. Used as area defaults when you create a building. Owner-only writes.';
  // v0.7.3 (2026-08-14, user direction): added a "+ New building
  // template" button. The button is owner-only (POST /api/building-templates
  // is owner-only). When the operator isn't an owner, the button
  // is disabled with a "Owner role required" hint so they know
  // why the action is unavailable.
  const newBtn = canCreate
    ? '<a class="btn btn-primary" href="#" data-entity-new="building-template">+ New building template</a>'
    : '<a class="btn btn-primary" href="#" data-entity-new="building-template" aria-disabled="true" title="Owner role required" style="opacity:0.55;cursor:not-allowed;">+ New building template</a>';
  return '<div class="shell">'
    + '<div class="page-head">'
    + '<div>'
    + '<span class="eyebrow">Customers</span>'
    + '<h1 style="margin-top:8px;">Building Templates</h1>'
    + '<p class="page-sub">' + escape(pageSub) + '</p>'
    + '</div>'
    + '<div class="action-bar">' + newBtn + '</div>'
    + '</div>'
    + '<div class="bldgtpl-grid" style="margin-top:24px;">' + cardsHtml + '</div>'
    + '</div>'
    + renderBuildingTemplatePopup()
    + renderBuildingTemplatePopupScript(canCreate)
    + stylesHtml;
}

// =============================================================================
// + New building template popup (v0.7.3)
// =============================================================================
//
// The entity-popup infra handles the chrome (open/close, URL state,
// bfcache-bust). The page-side script below handles the bespoke
// bits: the JSON areaDefaults textarea (a dynamic row editor is a
// future PR per IA-V3 §14.7d — the JSON textarea is a v1.0
// shortcut), the form submit (POST to /api/building-templates), the
// success toast, and the card grid refresh.
//
// The popup is render-only; the entity-popup script does the
// hydration on page load if the URL has ?new=1 (it doesn't, but
// the user can click the + New button to open it programmatically).
const BUILDING_TEMPLATE_POPUP_CONFIG: import('../lib/entity-popup').EntityPopupConfig = {
  entityName: 'building-template',
  queryParam: 'bt-new',
  apiPrefix: '/api/building-templates',
  supportsCreate: true,
  renderBody: ({ mode }) => {
    if (mode === 'create') {
      return `
        <form class="entity-popup-create-form" id="building-template-create-form" data-entity-popup-form>
          <div class="form-grid">
            <div class="form-row" data-form-field="segment">
              <span class="form-label">Segment <span class="form-required" aria-label="required">*</span></span>
              <div data-form-mode="create">
                <input class="form-input mono" data-entity-field="segment" name="segment" required maxlength="64" pattern="[a-z0-9_-]+" placeholder="e.g. retail-showroom" />
              </div>
            </div>
            <div class="form-row" data-form-field="label">
              <span class="form-label">Label <span class="form-required" aria-label="required">*</span></span>
              <div data-form-mode="create">
                <input class="form-input" data-entity-field="label" name="label" required maxlength="100" placeholder="e.g. Retail showroom" />
              </div>
            </div>
            <div class="form-row" data-form-field="appliesTo">
              <span class="form-label">Applies to <span class="form-required" aria-label="required">*</span></span>
              <div data-form-mode="create">
                <select class="form-input" data-entity-field="appliesTo" name="appliesTo" required>
                  <option value="commercial">Commercial</option>
                  <option value="residential">Residential</option>
                  <option value="both" selected>Both</option>
                </select>
              </div>
            </div>
          </div>
          <div class="form-section">
            <div class="form-section-label">Area defaults <span class="form-required" aria-label="required">*</span></div>
            <p class="form-section-hint" style="margin:0 0 8px;">JSON array of { name, pct?, task?, sort_order? }. One row per default area. Example: <code class="mono">[{"name":"Reception","pct":20,"task":"vacuum"}]</code></p>
            <textarea class="form-input mono" data-entity-field="areaDefaults" name="areaDefaults" required rows="6" style="width:100%;font-family:ui-monospace,monospace;font-size:13px;line-height:1.5;" placeholder='[{"name":"Reception","pct":20,"task":"vacuum"}]'></textarea>
          </div>
          <div class="form-section">
            <div class="form-section-label">Description</div>
            <textarea class="form-input" data-entity-field="description" name="description" maxlength="2000" rows="2" placeholder="Short description (optional)" style="width:100%;"></textarea>
          </div>
          <div class="form-section">
            <div class="form-section-label">Hint</div>
            <textarea class="form-input" data-entity-field="hint" name="hint" maxlength="500" rows="2" placeholder="Hint shown in the bid form (optional)" style="width:100%;"></textarea>
          </div>
          <div class="form-section" data-popup="create-error" hidden>
            <div class="form-section-label" style="color:var(--danger);">Error</div>
            <p class="form-section-hint" data-popup="create-error-msg" style="color:var(--danger);margin:0;"></p>
          </div>
          <div class="form-footer">
            <div class="form-footer-right">
              <button type="button" class="btn btn-ghost" data-entity-popup-close>Cancel</button>
              <button type="submit" class="btn btn-cta" data-popup="create-submit">Create template</button>
            </div>
          </div>
        </form>
      `;
    }
    // View mode — not used (the building template popup is create-only).
    return '<div data-form-mode="view"></div>';
  },
  renderActions: () => '',
};

function renderBuildingTemplatePopup(): string {
  return renderEntityPopup(BUILDING_TEMPLATE_POPUP_CONFIG);
}

function renderBuildingTemplatePopupScript(canCreate: boolean): string {
  // The shared entity-popup script handles open/close + URL state.
  // We add a custom script below for the form submit + the
  // canCreate gate (when the operator isn't an owner, the submit
  // button is disabled and shows a hint).
  return entityPopupScript(BUILDING_TEMPLATE_POPUP_CONFIG)
    + `<script>
(function () {
  var form = document.getElementById('building-template-create-form');
  if (!form) return;
  var submitBtn = form.querySelector('[data-popup="create-submit"]');
  var errorSection = form.querySelector('[data-popup="create-error"]');
  var errorMsg = form.querySelector('[data-popup="create-error-msg"]');
  ${canCreate ? '' : `  // Non-owner: disable submit and show a hint.
  if (submitBtn) { submitBtn.disabled = true; submitBtn.title = 'Owner role required'; submitBtn.textContent = 'Owner required'; }
  return;`}
  form.addEventListener('submit', function (ev) {
    ev.preventDefault();
    if (!submitBtn || submitBtn.disabled) return;
    // Client-side validation. The form fields are validated by the
    // browser (required, maxlength, pattern); the server re-validates
    // and returns { error: 'invalid', field, message } on bad input.
    submitBtn.disabled = true;
    var oldText = submitBtn.textContent;
    submitBtn.textContent = 'Working…';
    if (errorSection) errorSection.hidden = true;
    // Collect the form data. The areaDefaults textarea is parsed as
    // JSON client-side so we can give the user a helpful error
    // before the round-trip.
    var areaRaw = form.querySelector('[data-entity-field="areaDefaults"]').value.trim();
    var areaParsed;
    try { areaParsed = JSON.parse(areaRaw); }
    catch (parseErr) {
      showError('areaDefaults must be valid JSON: ' + parseErr.message);
      submitBtn.disabled = false; submitBtn.textContent = oldText;
      return;
    }
    var payload = {
      segment: form.querySelector('[data-entity-field="segment"]').value.trim(),
      label: form.querySelector('[data-entity-field="label"]').value.trim(),
      appliesTo: form.querySelector('[data-entity-field="appliesTo"]').value,
      description: form.querySelector('[data-entity-field="description"]').value.trim() || null,
      hint: form.querySelector('[data-entity-field="hint"]').value.trim() || null,
      areaDefaults: areaParsed,
    };
    fetch('/api/building-templates', {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
      body: JSON.stringify(payload),
    }).then(function (r) {
      if (!r.ok) return r.json().then(function (j) { throw new Error((j && j.message) || ('HTTP ' + r.status)); });
      return r.json();
    }).then(function (data) {
      // Success — reload the page so the new template appears in
      // the card grid. (Re-fetching the card grid client-side
      // would require a data round-trip + DOM diff; full reload
      // is simpler and the operator only creates templates
      // occasionally.)
      window.location.reload();
    }).catch(function (err) {
      showError((err && err.message) || 'Could not create template.');
      submitBtn.disabled = false; submitBtn.textContent = oldText;
    });
  });
  function showError(msg) {
    if (!errorSection || !errorMsg) { alert(msg); return; }
    errorMsg.textContent = msg;
    errorSection.hidden = false;
  }
})();
</script>`;
}

function buildStyles(): string {
  return '<style>'
    + '.bldgtpl-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(320px, 1fr)); gap: 16px; }'
    + '.bldgtpl-card { background: var(--cream-1, #F5EFE6); border: 1px solid rgba(0, 0, 0, 0.08); border-radius: 12px; padding: 20px 22px; box-shadow: 0 1px 2px rgba(0, 0, 0, 0.04); display: flex; flex-direction: column; gap: 14px; }'
    + '.bldgtpl-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; }'
    + '.bldgtpl-head-left { min-width: 0; }'
    + '.bldgtpl-eyebrow { display: inline-block; font-family: ui-monospace, "JetBrains Mono", monospace; font-size: 10px; font-weight: 600; letter-spacing: 0.12em; text-transform: uppercase; color: var(--primary, #663399); margin-bottom: 4px; }'
    + '.bldgtpl-title { margin: 0; font-family: "Fraunces", Georgia, serif; font-size: 20px; font-weight: 600; color: var(--ink, #241538); line-height: 1.2; }'
    + '.bldgtpl-segment-pill { display: inline-block; flex-shrink: 0; font-family: ui-monospace, "JetBrains Mono", monospace; font-size: 10px; font-weight: 600; padding: 3px 8px; border-radius: 999px; background: rgba(0, 0, 0, 0.06); color: #4a4458; }'
    + '.bldgtpl-custom-badge { display: inline-block; vertical-align: 2px; margin-left: 8px; font-family: ui-monospace, "JetBrains Mono", monospace; font-size: 9px; font-weight: 700; letter-spacing: 0.10em; text-transform: uppercase; padding: 2px 7px; border-radius: 3px; color: #4a4458; background: #ebe2d2; }'
    + '.bldgtpl-desc { margin: 0; font-size: 13px; line-height: 1.5; color: rgba(0, 0, 0, 0.7); }'
    + '.bldgtpl-areas-wrap { background: rgba(255, 255, 255, 0.55); border: 1px solid rgba(0, 0, 0, 0.06); border-radius: 8px; padding: 12px 14px; }'
    + '.bldgtpl-areas-label { font-family: ui-monospace, "JetBrains Mono", monospace; font-size: 10px; font-weight: 600; letter-spacing: 0.12em; text-transform: uppercase; color: #4a4458; margin-bottom: 8px; }'
    + '.bldgtpl-areas { list-style: none; padding: 0; margin: 0 0 8px; display: flex; flex-direction: column; gap: 4px; }'
    + '.bldgtpl-area { display: flex; align-items: center; gap: 10px; font-size: 13px; color: var(--ink, #241538); padding: 4px 0; border-bottom: 1px solid rgba(0, 0, 0, 0.04); }'
    + '.bldgtpl-area:last-child { border-bottom: 0; }'
    + '.bldgtpl-area-name { flex: 1; font-weight: 500; }'
    + '.bldgtpl-area-pct { font-family: ui-monospace, "JetBrains Mono", monospace; font-size: 11px; font-weight: 600; color: var(--primary, #663399); padding: 2px 8px; background: color-mix(in srgb, var(--primary, #663399) 10%, transparent); border-radius: 999px; }'
    + '.bldgtpl-task { font-size: 11px; color: #4a4458; font-style: italic; }'
    + '.bldgtpl-areas-empty { font-size: 12px; color: #4a4458; font-style: italic; margin-bottom: 8px; }'
    + '.bldgtpl-areas-summary { font-size: 11px; color: #4a4458; font-family: ui-monospace, "JetBrains Mono", monospace; padding-top: 6px; border-top: 1px solid rgba(0, 0, 0, 0.04); }'
    + '.bldgtpl-hint { background: color-mix(in srgb, var(--amber, #E8B847) 12%, transparent); border: 1px solid color-mix(in srgb, var(--amber, #E8B847) 35%, transparent); border-radius: 8px; padding: 10px 12px; }'
    + '.bldgtpl-hint-label { display: inline-block; font-family: ui-monospace, "JetBrains Mono", monospace; font-size: 10px; font-weight: 600; letter-spacing: 0.10em; text-transform: uppercase; color: #8b6914; margin-bottom: 4px; }'
    + '.bldgtpl-hint-body { margin: 0; font-size: 12px; line-height: 1.5; color: rgba(0, 0, 0, 0.75); }'
    + '@media (max-width: 640px) { .bldgtpl-grid { grid-template-columns: 1fr; } }'
    + '</style>';
}

// =============================================================================
// GET /
// =============================================================================

appCustomersBuildingTemplates.get('/', async (c) => {
  const user = c.get('user');
  if (!user) return c.redirect('/');

  const { orgs } = await loadUserOrgs(c, user);
  if (orgs.length === 0) return c.redirect('/app');
  const activeOrg = orgs.find((o) => o.isActive) ?? orgs[0]!;
  const trial = await getTrialState(c, activeOrg.id);

  const db = getDb(c.env.DB);

  // v0.7.7 (2026-08-14, migration 0035) — the table is now
  // per-org-scopeable. Show globals (org_id IS NULL) + the
  // active org's per-org customizations. The list is small
  // (~13 rows max: 12 globals + 0-1 per-org) and changes
  // rarely, so the per-org filter is cheap.
  const rows = await db
    .select({
      id: schema.buildingTemplates.id,
      segment: schema.buildingTemplates.segment,
      label: schema.buildingTemplates.label,
      description: schema.buildingTemplates.description,
      appliesTo: schema.buildingTemplates.appliesTo,
      areaDefaults: schema.buildingTemplates.areaDefaults,
      hint: schema.buildingTemplates.hint,
      orgId: schema.buildingTemplates.orgId,
    })
    .from(schema.buildingTemplates)
    .where(
      or(
        isNull(schema.buildingTemplates.orgId),
        eq(schema.buildingTemplates.orgId, activeOrg.id),
      ),
    )
    .orderBy(asc(schema.buildingTemplates.label));

  const vms = (rows as TemplateRow[]).map(toViewModel);
  const cardsHtml = vms.length === 0
    ? '<div class="cream-card" style="grid-column: 1 / -1; padding: 32px; text-align: center;">'
      + '<h2 style="margin:0 0 8px;font-size:20px;">No building templates yet</h2>'
      + '<p style="margin:0;color: #4a4458;">The seed script hasn&rsquo;t run on this database. Ask the Tidy team to seed the building template library.</p>'
      + '</div>'
    : vms.map(buildTemplateCard).join('');

  // v0.7.3 (2026-08-14, user direction): the "+ New building
  // template" button + entity-popup is owner-only (same gate as
  // POST /api/building-templates). The button is rendered for
  // owners + admins so the operator can discover the action; the
  // popup disables the submit button if the user isn't an owner.
  // We render the popup for everyone and let the client gate the
  // submit — that way the popup is visible to admins (who can see
  // it but can't submit) and the + New button can show a "needs
  // owner" hint when the operator doesn't have the role.
  const isOwner = activeOrg.role === 'owner';
  const canCreate = isOwner;

  const body = buildPageBody({
    rowsCount: vms.length,
    cardsHtml,
    stylesHtml: buildStyles(),
    canCreate,
  });

  return c.html(
    renderShell({
      title: 'Building Templates · ' + activeOrg.name,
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

export default appCustomersBuildingTemplates;
