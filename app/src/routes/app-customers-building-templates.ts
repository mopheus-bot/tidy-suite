/**
 * /app/customers/building-templates — V3 Customers > Building Templates.
 *
 * Per archive/IA-V3.md §3.2 + §9.5 PR-E (2026-08-14): the V3 surface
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
// parent's notFound handler. See archive/IA-V3.md §14.3 for the rationale.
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
  // v0.7.3 (2026-08-14, author direction): added a "+ New building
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
            <p class="form-section-hint" style="margin:0 0 8px;">One row per default area. Name is required; pct and task are optional. Pct is the percentage of the building the area represents (e.g. 20% of total sqft). The total pct doesn't have to be 100% — it&rsquo;s a hint, not a constraint.</p>
            <div class="bta-rows" id="bta-rows" aria-label="Area defaults"></div>
            <button type="button" class="btn bta-add-row" id="bta-add-row">+ Add area</button>
            <input type="hidden" data-entity-field="areaDefaults" name="areaDefaults" id="bta-json" required />
          </div>
          <div class="bta-summary" id="bta-summary" aria-live="polite">
            <span class="bta-summary-label">Total pct</span>
            <span class="bta-summary-value" id="bta-total-pct">0%</span>
            <span class="bta-summary-hint" id="bta-row-count">0 rows</span>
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
  // button is disabled and shows a hint) + the v0.7.9 row editor
  // for areaDefaults (replaces the v0.7.3 JSON textarea).
  return entityPopupScript(BUILDING_TEMPLATE_POPUP_CONFIG)
    + `<script>
(function () {
  var form = document.getElementById('building-template-create-form');
  if (!form) return;
  var submitBtn = form.querySelector('[data-popup="create-submit"]');
  var errorSection = form.querySelector('[data-popup="create-error"]');
  var errorMsg = form.querySelector('[data-popup="create-error-msg"]');

  // v0.7.9: row editor for areaDefaults. Replaces the v0.7.3
  // JSON textarea. The row editor writes a JSON string to the
  // hidden #bta-json input on every change; the existing submit
  // handler reads that input and parses it.
  var rows = document.getElementById('bta-rows');
  var addBtn = document.getElementById('bta-add-row');
  var jsonInput = document.getElementById('bta-json');
  var totalPctEl = document.getElementById('bta-total-pct');
  var rowCountEl = document.getElementById('bta-row-count');

  function escAttr(s) {
    return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }
  // Build a single row. idx is its 0-based index. prefill fills
  // the inputs when present (used for the initial 1 starter row).
  function buildRow(idx, prefill) {
    prefill = prefill || { name: '', pct: '', task: '' };
    var row = document.createElement('div');
    row.className = 'bta-row';
    row.setAttribute('data-row', String(idx));
    row.innerHTML =
      '<div class="bta-row-bt bta-row-name"><input class="form-input bta-input-name" type="text" placeholder="e.g. Reception" maxlength="100" value="' + escAttr(prefill.name) + '" aria-label="Row ' + (idx + 1) + ' name" /></div>'
      + '<div class="bta-row-bt bta-row-pct"><input class="form-input bta-input-pct" type="number" min="0" max="100" step="0.5" placeholder="20" value="' + escAttr(prefill.pct) + '" aria-label="Row ' + (idx + 1) + ' percent" /></div>'
      + '<div class="bta-row-bt bta-row-task"><input class="form-input bta-input-task" type="text" placeholder="Task (optional)" maxlength="200" value="' + escAttr(prefill.task) + '" aria-label="Row ' + (idx + 1) + ' task" /></div>'
      + '<button type="button" class="bta-row-remove" aria-label="Remove row ' + (idx + 1) + '">×</button>';
    rows.appendChild(row);
    row.querySelector('.bta-row-remove').addEventListener('click', function () {
      row.remove();
      renumber();
      recalc();
    });
    row.querySelectorAll('input').forEach(function (inp) {
      inp.addEventListener('input', recalc);
    });
    recalc();
  }
  // After add/remove, the aria-labels say "Row N" — re-number so
  // the user sees consistent labels.
  function renumber() {
    rows.querySelectorAll('.bta-row').forEach(function (r, i) {
      r.setAttribute('data-row', String(i));
      r.querySelectorAll('input').forEach(function (inp) {
        var lbl = inp.getAttribute('aria-label') || '';
        inp.setAttribute('aria-label', lbl.replace(/Row \d+/, 'Row ' + (i + 1)));
      });
      var rm = r.querySelector('.bta-row-remove');
      if (rm) rm.setAttribute('aria-label', 'Remove row ' + (i + 1));
    });
  }
  // Recalc: compute the total pct across all rows with a numeric
  // pct, write the JSON array (with sort_order auto-assigned) to
  // the hidden input, and update the summary footer.
  function recalc() {
    var totalPct = 0;
    var namedCount = 0;
    rows.querySelectorAll('.bta-row').forEach(function (r) {
      var n = r.querySelector('.bta-input-name').value.trim();
      var p = parseFloat(r.querySelector('.bta-input-pct').value);
      if (n.length > 0) namedCount++;
      if (!isNaN(p) && p > 0) totalPct += p;
    });
    totalPctEl.textContent = totalPct.toFixed(1).replace(/\\.0$/, '') + '%';
    rowCountEl.textContent = namedCount + ' ' + (namedCount === 1 ? 'row' : 'rows');
    // Build the JSON array. sort_order is the row's 0-based
    // position. Skip rows without a name (empty stubs).
    var arr = [];
    rows.querySelectorAll('.bta-row').forEach(function (r, i) {
      var n = r.querySelector('.bta-input-name').value.trim();
      if (n.length === 0) return;
      var p = parseFloat(r.querySelector('.bta-input-pct').value);
      var t = r.querySelector('.bta-input-task').value.trim();
      var row = { name: n, sort_order: i };
      if (!isNaN(p) && p > 0) row.pct = p;
      if (t.length > 0) row.task = t;
      arr.push(row);
    });
    jsonInput.value = JSON.stringify(arr);
  }
  // Wire the Add button + build the first empty row. We start
  // with 1 row so the form isn't empty on first paint.
  if (addBtn && rows && jsonInput) {
    addBtn.addEventListener('click', function () { buildRow(rows.children.length); });
    buildRow(0, { name: '', pct: '', task: '' });
  }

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
    // Collect the form data. The areaDefaults hidden input holds
    // the JSON string assembled by the row editor (v0.7.9). We
    // parse it client-side so the user gets a helpful error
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
    // v0.7.9: row editor for area defaults. Replaces the v0.7.3
    // JSON textarea. Each row is a named area with optional pct
    // and task. The form's hidden #bta-json input holds the
    // serialized JSON array that the existing POST handler reads.
    + '.bta-rows { display: flex; flex-direction: column; gap: 6px; margin-bottom: 8px; }'
    + '.bta-row { display: grid; grid-template-columns: 1fr 80px 1fr 28px; gap: 6px; align-items: center; padding: 6px; background: rgba(255, 255, 255, 0.55); border: 1px solid rgba(0, 0, 0, 0.06); border-radius: 8px; }'
    + '.bta-row:hover { border-color: rgba(0, 0, 0, 0.12); }'
    + '.bta-row-bt { display: flex; flex-direction: column; gap: 1px; }'
    + '.bta-row-bt input { padding: 6px 8px; font-size: 13px; }'
    + '.bta-row-pct input { font-family: ui-monospace, "JetBrains Mono", monospace; text-align: right; }'
    + '.bta-row-remove { background: transparent; border: 0; color: #4a4458; font-size: 18px; line-height: 1; cursor: pointer; padding: 0; border-radius: 4px; height: 28px; width: 28px; }'
    + '.bta-row-remove:hover { background: rgba(199, 90, 60, 0.12); color: #C75A3C; }'
    + '.bta-add-row { width: 100%; padding: 10px; background: transparent; border: 1px dashed rgba(0, 0, 0, 0.2); border-radius: 8px; color: var(--ink); font-size: 13px; cursor: pointer; transition: all 150ms ease; }'
    + '.bta-add-row:hover { background: rgba(102, 51, 153, 0.06); border-color: var(--primary, #663399); color: var(--primary, #663399); }'
    // Summary footer: total pct (sum of all row pcts) + row count.
    + '.bta-summary { display: flex; align-items: center; gap: 12px; padding: 12px 16px; margin: 8px 0 16px; background: color-mix(in srgb, var(--primary, #663399) 8%, transparent); border: 1px solid color-mix(in srgb, var(--primary, #663399) 20%, transparent); border-radius: 10px; }'
    + '.bta-summary-label { font-family: ui-monospace, "JetBrains Mono", monospace; font-size: 11px; font-weight: 600; letter-spacing: 0.10em; text-transform: uppercase; color: var(--primary, #663399); }'
    + '.bta-summary-value { font-family: ui-monospace, "JetBrains Mono", monospace; font-size: 18px; font-weight: 600; color: var(--ink); flex: 1; text-align: right; }'
    + '.bta-summary-hint { font-family: ui-monospace, "JetBrains Mono", monospace; font-size: 11px; color: #4a4458; }'
    // Mobile: rows collapse to a 2-row grid (name + pct on row 1, task on row 2, remove on right).
    + '@media (max-width: 640px) {'
    + '  .bta-row { grid-template-columns: 1fr 80px 28px; grid-template-areas: "name pct x" "task task task"; }'
    + '  .bta-row-name { grid-area: name; }'
    + '  .bta-row-pct { grid-area: pct; }'
    + '  .bta-row-task { grid-area: task; }'
    + '  .bta-row-remove { grid-area: x; }'
    + '}'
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

  // v0.7.3 (2026-08-14, author direction): the "+ New building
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
