/**
 * /app/bids/new — Bid builder with live preview.
 *
 * Server-rendered HTML + progressive enhancement JS. The form posts to
 * /api/bids/calculate on every change (debounced) to render a live preview.
 * "Save as draft" posts to /api/bids and redirects to /app/bids/:id.
 *
 * v1 scope:
 *   - title, customer (optional), building (optional), profile, visitsPerMonth
 *   - areas[] (name, sqft, task) — add/remove rows
 *   - live preview: per-visit total, monthly total, line items, warnings
 *
 * Future (v2): side-by-side compare, templates dropdown, AI bid review.
 */
import { Hono } from 'hono';
import { and, asc, eq } from 'drizzle-orm';
import { getDb } from '../db/client';
import { createAuth } from '../lib/auth';
import * as schema from '../db/schema';
import type { Env } from '../lib/env';
import { escape, renderShell, type SessionUser, type OrgSummary } from '../lib/page';
import { loadUserOrgs, getTrialState } from '../lib/auth-middleware';
import { safeJsonParse } from '../lib/safe-json';
import { computeBidTotals, lookupInitialTaxRateBps } from '../lib/bid-tax';
import { queryByOrg } from '../lib/db-safety';

const appBidsNew = new Hono<{
  Bindings: Env;
  Variables: { user: SessionUser | null };
}>();

// Level 2: safeJsonParse lives in src/lib/safe-json.ts so it can be
// shared across routes (used here for building_templates.area_defaults).

appBidsNew.use('*', async (c, next) => {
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
  areas: Array<{ id: string; name: string; sqft: number | null; task: string | null }>;
  // Level 2: the building's template_segment. Used to surface a
  // "Use template" prompt in the bid form when the building has no
  // areas and the operator hasn't picked a template yet.
  templateSegment: string | null;
  // The building's total sqft — used to scale the template's
  // percentage-based area defaults into real numbers.
  sqft: number | null;
};

function renderBidBuilder(opts: {
  profiles: Profile[];
  customers: Customer[];
  buildings: Building[];
  initial?: {
    title?: string;
    customerId?: string | null;
    buildingId?: string | null;
    profileId?: string | null;
    visitsPerMonth?: number;
    coverSubtitle?: string | null;
    areas?: Array<{ name: string; sqft: number; task: string }>;
  };
  submitLabel?: string;
  formAction?: string;
  prefillFromBuildingId?: string;
  /** When set, the form submits as PATCH (saves the existing bid). */
  editing?: { id: string };
  /** Level 3: when true, the "Draft with AI" section is shown and
   *  enabled. When false, the section is hidden entirely (the
   *  MMX_API_KEY isn't configured on this environment). */
  hasLlmKey?: boolean;
  /** Level 3: pre-formatted usage counter for the LLM section
   *  summary (e.g. "5 of 25 AI drafts this month"). */
  llmUsageSummary?: string;
}): string {
  const { profiles, customers, buildings, initial, submitLabel, formAction = '/app/pipeline/bids/new', editing, hasLlmKey = false, llmUsageSummary = '' } = opts;
  const isEditing = Boolean(editing);
  const finalSubmitLabel = submitLabel ?? (isEditing ? 'Save changes' : 'Save as draft');
  const pageEyebrow = isEditing ? 'Editing draft' : 'New bid';
  const pageTitle = isEditing ? 'Edit bid' : 'Build a bid';
  const pageSub = isEditing
    ? 'Changes update the original bid. Line items are recalculated when you save.'
    : 'Pick a building. Tidy fills in the areas, the title, and the total — you tweak if needed.';

  // Default profile = the isDefault one.
  const defaultProfile = profiles.find((p) => p.isDefault) ?? profiles[0];
  const profileId = initial?.profileId ?? defaultProfile?.id ?? '';

  // Collect distinct task options from all profiles' productivity maps.
  const taskOptions = new Set<string>();
  for (const p of profiles) {
    for (const t of Object.keys(p.productivity)) taskOptions.add(t);
  }
  const taskList = Array.from(taskOptions).sort();

  const profileOptions = profiles.length === 0
    ? '<option value="">— no profiles yet —</option>'
    : profiles.map((p) => `<option value="${escape(p.id)}"${p.id === profileId ? ' selected' : ''}>${escape(p.name)}${p.isDefault ? ' · default' : ''}</option>`).join('');

  const customerOptions = customers.length === 0
    ? '<option value="">— no customers yet —</option>'
    : `<option value="">— none —</option>` + customers.map((c) => `<option value="${escape(c.id)}"${c.id === (initial?.customerId ?? '') ? ' selected' : ''}>${escape(c.name)}</option>`).join('');

  const buildingOptions = buildings.length === 0
    ? '<option value="">— no buildings yet —</option>'
    : `<option value="">— none —</option>` + buildings.map((b) => `<option value="${escape(b.id)}" data-customer-id="${escape(b.customerId ?? '')}"${b.id === (initial?.buildingId ?? opts.prefillFromBuildingId ?? '') ? ' selected' : ''}>${escape(b.name)} (${b.areas.length} areas)</option>`).join('');

  // Pre-populated areas (or one empty row).
  const areas: Array<{ name: string; sqft: number; task: string }> = initial?.areas && initial.areas.length > 0
    ? initial.areas
    : [{ name: '', sqft: 0, task: taskList[0] ?? 'general' }];

  const initialAreasJson = JSON.stringify(areas).replace(/'/g, '&#39;');
  const taskOptionsJson = JSON.stringify(taskList).replace(/'/g, '&#39;');

  const body = `
    <div class="shell">
      <div class="page-head">
        <div>
          <span class="eyebrow">${escape(pageEyebrow)}</span>
          <h1>${escape(pageTitle)}</h1>
          <p class="page-sub">${escape(pageSub)}</p>
        </div>
        <a class="btn btn-ghost" href="/app/pipeline/bids">${isEditing ? '← Back to bid' : '← Back to bids'}</a>
      </div>

      <div class="cream-section" style="margin-top:24px;">
      <form id="bid-form" action="${escape(formAction)}" method="post" novalidate>
        <div class="bid-builder">
          <div>
            <div class="cream-card-sm" style="margin-bottom:24px;">
              <div class="field-row">
                <div class="field" style="flex:2;">
                  <label for="f-building">Building</label>
                  <select id="f-building" name="buildingId">
                    ${buildingOptions}
                  </select>
                  <span class="field-hint">Pick a building to load its areas and pre-fill the title.</span>
                </div>
                <div class="field" style="flex:1;">
                  <label for="f-customer">Customer</label>
                  <select id="f-customer" name="customerId">
                    ${customerOptions}
                  </select>
                </div>
              </div>
            </div>

            <div class="cream-card-sm" style="margin-bottom:24px;">
              <div class="field">
                <label for="f-title">Bid title</label>
                <input id="f-title" name="title" type="text" required maxlength="200" placeholder="e.g. Tower B — proposal" value="${escape(initial?.title ?? '')}" />
                <span class="field-hint">Auto-filled from the building name as <em style="color:#5a2ca0;font-style:italic;">[building name] — proposal</em> when you pick a building. Edit if you want a different angle.</span>
              </div>
            </div>

            <div class="cream-card">
              <details class="llm-mini" id="llm-draft-section">
                <summary>
                  <span class="llm-mini-label">✦ Try Draft with AI</span>
                  <span class="field-hint" id="llm-usage-summary">${llmUsageSummary}</span>
                </summary>
                <div class="llm-mini-body">
                  <div class="field">
                    <label for="f-llm-description">Describe the building in plain language</label>
                    <textarea id="f-llm-description" rows="4" maxlength="4000" placeholder="e.g. Tower B is a 25k sqft office, 5 floors, nightly M-F. Big glass lobby on the ground floor (~3k sqft). Open office on floors 2-4 (~6k each). Restrooms on every floor (~500 each). One small break room on floor 3."></textarea>
                    <span class="field-hint">Tidy will fill in the areas below. You review and edit any cell before saving.</span>
                  </div>
                  <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-top:8px;">
                    <button type="button" class="btn btn-secondary" id="llm-draft-btn"${hasLlmKey ? '' : ' disabled title="AI drafting is not configured on this environment"'}>
                      <span class="llm-draft-label">Draft the bid →</span>
                    </button>
                    <span class="field-hint" id="llm-draft-status"></span>
                  </div>
                  <div id="llm-draft-error" style="margin-top:10px;"></div>
                </div>
              </details>
              <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:12px;">
                <div class="card-label" style="margin:0;">Areas</div>
                <span class="field-hint" id="areas-summary">0 areas · 0 sqft</span>
              </div>
              <div class="areas-editor" id="areas-editor" data-tasks='${taskOptionsJson}'>
                <!-- area rows injected by JS -->
              </div>
              <button type="button" class="add-row" id="add-area">+ Add area</button>
            </div>

            <details class="bid-advanced" id="bid-advanced"${isEditing ? ' open' : ''}>
              <summary>
                <span class="bid-advanced-label">Advanced</span>
                <span class="field-hint">Price profile, frequency, cover subtitle</span>
              </summary>
              <div class="cream-card-sm" style="margin-top:12px;">
                <div class="field">
                  <label for="f-profile">Price profile</label>
                  <select id="f-profile" name="profileId" required>
                    ${profileOptions}
                  </select>
                  <span class="field-hint">Determines wage, overhead, profit, productivity. Default = your isDefault profile.</span>
                </div>
                <div class="field-row" style="margin-top:16px;">
                  <div class="field">
                    <label for="f-visits">Visits per month</label>
                    <input id="f-visits" name="visitsPerMonth" type="number" min="1" max="100" step="1" inputmode="numeric" value="${initial?.visitsPerMonth ?? 22}" />
                    <span class="field-hint">22 = nightly M–F. 1 = one-time. Default is nightly commercial.</span>
                  </div>
                </div>
                <div class="field" style="margin-top:16px;">
                  <label for="f-subtitle">Cover subtitle (optional)</label>
                  <input id="f-subtitle" name="coverSubtitle" type="text" maxlength="200" placeholder="e.g. Q3 2026 refresh" value="${escape(initial?.coverSubtitle ?? '')}" />
                  <span class="field-hint">A short note that shows up on the PDF cover page below the title.</span>
                </div>
              </div>
            </details>

            <div style="margin-top:24px;display:flex;gap:12px;align-items:center;">
              <button type="submit" class="btn btn-primary" id="save-btn">${escape(finalSubmitLabel)}</button>
              <a class="btn btn-ghost" href="/app/pipeline/bids">Cancel</a>
              <span class="field-hint" id="save-status"></span>
            </div>
          </div>

          <div class="preview-card" id="preview-card">
            <div class="card-label">Live preview</div>
            <h2 id="preview-title" class="preview-title">—</h2>
            <div class="preview-total mono" id="preview-total">$0.00</div>
            <div class="preview-monthly" id="preview-monthly">$0.00/month</div>
            <div class="preview-lines" id="preview-lines"></div>
            <div class="preview-breakdown" id="preview-breakdown"></div>
            <div id="preview-warnings" style="margin-top:12px;"></div>
          </div>
        </div>
        <input type="hidden" name="areasJson" id="areasJson" value='${initialAreasJson}' />
        ${isEditing ? `<input type="hidden" name="editingId" id="editingId" value="${escape(editing!.id)}" />` : ''}
      </form>
      </div>
    </div>

    <script>
      (function () {
        var form = document.getElementById('bid-form');
        var editor = document.getElementById('areas-editor');
        var areasJsonInput = document.getElementById('areasJson');
        var addBtn = document.getElementById('add-area');
        var tasks = JSON.parse(editor.getAttribute('data-tasks') || '[]');

        function uuid() {
          return 'xxxxxxxxxxxx4xxxyxxxxxxxxxxxxxxx'.replace(/[xy]/g, function (c) {
            var r = Math.random() * 16 | 0;
            return (c === 'x' ? r : (r & 0x3 | 0x8)).toString(16);
          });
        }

        function makeRow(area) {
          var id = uuid();
          var row = document.createElement('div');
          row.className = 'area-row';
          row.dataset.id = id;
          var taskOpts = tasks.map(function (t) {
            return '<option value="' + escape(t) + '"' + (t === area.task ? ' selected' : '') + '>' + escape(t) + '</option>';
          }).join('');
          row.innerHTML =
            '<input type="text" data-field="name" placeholder="Area name (e.g. Lobby)" value="' + escape(area.name || '') + '" />' +
            '<input type="number" data-field="sqft" placeholder="Sq ft" min="0" max="999999999" step="1" inputmode="numeric" value="' + (area.sqft || 0) + '" />' +
            // a11y Pass 6: the task select had no accessible name; aria-label fixes the select-name critical.
            '<select data-field="task" aria-label="Task for this area">' + (taskOpts || '<option value="general">general</option>') + '</select>' +
            '<button type="button" class="btn-remove" data-action="remove" aria-label="Remove area">×</button>';
          return row;
        }

        function escape(s) {
          return String(s).replace(/[&<>"']/g, function (c) {
            return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
          });
        }

        // Level 2: parse area_defaults from the building_templates
        // table (stored as JSON text in D1). Falls back to empty array
        // if the column is missing or malformed.
        function safeJson(s) {
          try { return JSON.parse(s || '[]'); } catch (e) { return []; }
        }

        // Level 2: when a building with no areas is picked, surface a
        // "Use template" prompt. The template is resolved against
        // window.__tidyBuildingTemplates by template_segment key.
        function maybeShowTemplatePrompt(b) {
          // Skip if the building has areas, has no template, or
          // already has rows in the editor.
          if (!b) return;
          if (b.areas && b.areas.length > 0) return;
          if (editor.querySelectorAll('.area-row').length > 0) return;
          if (!b.templateSegment) return;
          // Per-building "don't show again" — the operator opted out
          // of the prompt for this specific building. Stored in
          // localStorage so it survives reloads but never leaks to
          // other orgs / devices (the key is per-building + per-org).
          var hideKey = 'tidy:hideTemplatePrompt:' + (window.__tidyOrgId || 'default') + ':' + b.id;
          try {
            if (window.localStorage && window.localStorage.getItem(hideKey) === '1') return;
          } catch (e) { /* localStorage may be blocked; ignore */ }
          var templates = window.__tidyBuildingTemplates || [];
          var t = templates.find(function (x) { return x.segment === b.templateSegment; });
          if (!t) return;
          // The prompt lives in a dedicated card below the areas card.
          // Built on first show, replaced on subsequent shows.
          var host = document.getElementById('template-prompt-host');
          if (!host) {
            host = document.createElement('div');
            host.id = 'template-prompt-host';
            host.className = 'card template-prompt-card';
            var areasCard = editor.closest('.card');
            if (areasCard && areasCard.parentNode) {
              areasCard.parentNode.insertBefore(host, areasCard.nextSibling);
            } else {
              document.body.appendChild(host);
            }
          }
          var defaults = Array.isArray(t.areaDefaults) ? t.areaDefaults : [];
          var summary = defaults.map(function (d) { return d.name; }).slice(0, 6).join(', ') || 'areas';
          host.innerHTML =
            '<div class="card-label" style="margin:0 0 4px;">✦ ' + escape(t.label) + ' template</div>' +
            '<div class="card-sub" style="margin:0 0 12px;font-size:13px;color: #4a4458;">' + escape(t.hint || ('Pre-fill the typical ' + t.label.toLowerCase() + ' areas.')) + '</div>' +
            '<div class="template-prompt-defaults">' + escape(summary) + '</div>' +
            '<div class="template-prompt-actions" style="margin-top:14px;display:flex;gap:8px;align-items:center;flex-wrap:wrap;">' +
              '<button type="button" class="btn btn-primary btn-sm" data-action="use-template">Use template</button>' +
              '<button type="button" class="btn btn-ghost btn-sm" data-action="dismiss-template">No thanks, I\\'ll enter my own</button>' +
              '<label style="display:flex;align-items:center;gap:6px;font-size:12px;color: #4a4458;margin-left:auto;cursor:pointer;">' +
                '<input type="checkbox" data-action="hide-template-for-building" />' +
                'Do not show for this building' +
              '</label>' +
            '</div>';
        }

        function applyTemplate(t) {
          var defaults = Array.isArray(t.areaDefaults) ? t.areaDefaults : [];
          // Resolve the building's total sqft (if known) so the
          // percentage-based defaults become real numbers.
          var b = (window.__tidyBuildings || []).find(function (x) {
            return x.id === document.getElementById('f-building').value;
          });
          var totalSqft = (b && b.sqft) ? b.sqft : 0;
          // Sum the template's percentages. When the totals to ~100% of
          // the building's sqft, that's intentional (areas are exhaustive)
          // but the operator should know the pre-filled sqft exactly
          // matches the building total — easy to forget when the
          // per-area numbers are derived from the template's pct field.
          var pctSum = defaults.reduce(function (s, d) { return s + (Number(d.pct) || 0); }, 0);
          var showPctWarning = totalSqft > 0 && pctSum >= 99 && pctSum <= 101;
          editor.innerHTML = '';
          defaults.forEach(function (d) {
            var sqft = totalSqft > 0 ? Math.round(totalSqft * (Number(d.pct) || 0) / 100) : 0;
            editor.appendChild(makeRow({ name: d.name, sqft: sqft, task: d.task || (tasks[0] || 'general') }));
          });
          if (editor.querySelectorAll('.area-row').length === 0) {
            editor.appendChild(makeRow({ name: '', sqft: 0, task: tasks[0] || 'general' }));
          }
          // Surface the operator-facing notes in the existing status
          // area, not as a new card. Two cases:
          //   - No total sqft on the building: per-area sqft came out
          //     as 0, the operator must enter real numbers manually.
          //   - Pct sums to ~100%: the per-area sqft exactly matches
          //     the building total, which is usually fine but worth
          //     a one-liner reminder.
          if (status) {
            if (totalSqft <= 0) {
              status.textContent = 'Building has no total sqft — enter per-area sqft manually.';
            } else if (showPctWarning) {
              status.textContent = 'Areas total to 100% of sqft — you may want to adjust per-area.';
            } else {
              status.textContent = '';
            }
          }
          updateAreasJson();
          updateSummary();
          scheduleRecalc();
          // Mark all template-generated rows so the operator can see
          // which came from Tidy and which they typed.
          editor.querySelectorAll('.area-row').forEach(function (r) {
            r.classList.add('autofilled');
          });
        }

        function readAreas() {
          var rows = editor.querySelectorAll('.area-row');
          var areas = [];
          rows.forEach(function (r) {
            var name = r.querySelector('[data-field="name"]').value.trim();
            var sqft = parseInt(r.querySelector('[data-field="sqft"]').value, 10) || 0;
            var task = r.querySelector('[data-field="task"]').value;
            areas.push({ name: name, sqft: sqft, task: task });
          });
          return areas;
        }

        function updateAreasJson() {
          areasJsonInput.value = JSON.stringify(readAreas());
        }

        function updateSummary() {
          var areas = readAreas();
          var totalSqft = areas.reduce(function (s, a) { return s + (a.sqft || 0); }, 0);
          document.getElementById('areas-summary').textContent =
            areas.length + ' area' + (areas.length === 1 ? '' : 's') + ' · ' + totalSqft.toLocaleString('en-US') + ' sqft';
        }

        // Seed with initial areas.
        var initialAreas = JSON.parse(areasJsonInput.value || '[]');
        if (initialAreas.length === 0) initialAreas = [{ name: '', sqft: 0, task: tasks[0] || 'general' }];
        initialAreas.forEach(function (a) { editor.appendChild(makeRow(a)); });
        updateSummary();

        addBtn.addEventListener('click', function () {
          var areas = readAreas();
          areas.push({ name: '', sqft: 0, task: tasks[0] || 'general' });
          // Append a new empty row.
          var rows = editor.querySelectorAll('.area-row');
          var last = rows[rows.length - 1];
          var newRow = makeRow({ name: '', sqft: 0, task: tasks[0] || 'general' });
          editor.appendChild(newRow);
          newRow.querySelector('[data-field="name"]').focus();
          updateAreasJson();
          updateSummary();
          scheduleRecalc();
        });

        editor.addEventListener('click', function (e) {
          var t = e.target;
          if (t && t.getAttribute('data-action') === 'remove') {
            var row = t.closest('.area-row');
            if (row) {
              editor.removeChild(row);
              // Always keep at least one row visible.
              if (editor.querySelectorAll('.area-row').length === 0) {
                editor.appendChild(makeRow({ name: '', sqft: 0, task: tasks[0] || 'general' }));
              }
              updateAreasJson();
              updateSummary();
              scheduleRecalc();
            }
          }
        });

        editor.addEventListener('input', function () {
          updateAreasJson();
          updateSummary();
          scheduleRecalc();
        });

        // Other fields trigger recalc.
        ['f-profile', 'f-visits'].forEach(function (id) {
          document.getElementById(id).addEventListener('input', scheduleRecalc);
          document.getElementById(id).addEventListener('change', scheduleRecalc);
        });

        // Building picker: load areas from building AND auto-fill the title
        // and customer (Level 1 — Tidy builds for you).
        var buildingSelect = document.getElementById('f-building');
        var titleInput = document.getElementById('f-title');
        var customerSelect = document.getElementById('f-customer');
        buildingSelect.addEventListener('change', function () {
          var bid = buildingSelect.value;
          if (!bid) return;
          // Find the building and copy its areas into the editor.
          // (Areas are baked into the page via window data — see build flow below.)
          var all = window.__tidyBuildings || [];
          var found = all.find(function (b) { return b.id === bid; });
          if (!found) return;
          // Clear editor.
          editor.innerHTML = '';
          found.areas.forEach(function (a) {
            editor.appendChild(makeRow({ name: a.name, sqft: a.sqft || 0, task: a.task || (tasks[0] || 'general') }));
          });
          if (editor.querySelectorAll('.area-row').length === 0) {
            editor.appendChild(makeRow({ name: '', sqft: 0, task: tasks[0] || 'general' }));
          }
          // Auto-fill the title from the building name (only if the user
          // hasn't typed a custom one yet — never clobber a real title).
          if (titleInput && !titleInput.dataset.userEdited) {
            titleInput.value = found.name ? (found.name + ' — proposal') : '';
            // Add a subtle visual cue that Tidy set this. Cleared on first
            // user keystroke so it doesn't linger after edits.
            titleInput.classList.add('autofilled');
            titleInput.addEventListener('input', function clearAutofill() {
              titleInput.classList.remove('autofilled');
              titleInput.dataset.userEdited = '1';
              titleInput.removeEventListener('input', clearAutofill);
            });
          }
          // Auto-fill the customer from the building's customer (also
          // "soft" — won't clobber if the user picked a different one).
          if (customerSelect && found.customerId && !customerSelect.value) {
            customerSelect.value = found.customerId;
          }
          updateAreasJson();
          updateSummary();
          scheduleRecalc();
          // Level 2: if the building has no areas but has a template,
          // surface the "Use template" prompt. Only fires when the
          // building's areas list is empty (skips if the building
          // already has its own areas).
          maybeShowTemplatePrompt(found);
        });

        // Level 2: wire the "Use template" / "Dismiss" buttons inside
        // the prompt card. Delegated on document so it survives
        // re-renders of the prompt host. Also wire the "don't show
        // for this building" checkbox to persist the dismissal to
        // localStorage.
        document.addEventListener('click', function (e) {
          var btn = e.target.closest('[data-action="use-template"], [data-action="dismiss-template"]');
          if (!btn) return;
          e.preventDefault();
          var host = document.getElementById('template-prompt-host');
          if (!host) return;
          if (btn.getAttribute('data-action') === 'dismiss-template') {
            // If the operator checked "don't show for this building",
            // remember it. The checkbox is inside the same card; we
            // check on dismiss (use-template doesn't dismiss).
            var cb = host.querySelector('input[data-action="hide-template-for-building"]');
            if (cb && cb.checked) {
              var bid0 = document.getElementById('f-building').value;
              if (bid0) {
                try {
                  var key0 = 'tidy:hideTemplatePrompt:' + (window.__tidyOrgId || 'default') + ':' + bid0;
                  window.localStorage.setItem(key0, '1');
                } catch (e2) { /* ignore */ }
              }
            }
            host.parentNode && host.parentNode.removeChild(host);
            return;
          }
          var bid = document.getElementById('f-building').value;
          var b = (window.__tidyBuildings || []).find(function (x) { return x.id === bid; });
          if (!b || !b.templateSegment) return;
          var templates = window.__tidyBuildingTemplates || [];
          var t = templates.find(function (x) { return x.segment === b.templateSegment; });
          if (!t) return;
          applyTemplate(t);
          host.parentNode && host.parentNode.removeChild(host);
        });

        // Level 3: "Draft with AI" button. Sends the operator's free-form
        // description to /api/bids/draft-with-llm, which calls the
        // mmx LLM, returns a structured area list, and increments the
        // org's monthly LLM-usage counter. On success, fill the
        // editor with the returned areas (each marked .autofilled
        // so the operator can see which came from Tidy).
        var llmBtn = document.getElementById('llm-draft-btn');
        if (llmBtn) {
          // The Draft-with-AI flow has two call shapes:
          //   1. First call (part=1): operator enters a free-form
          //      description, the LLM produces the first batch of
          //      areas. The response includes isPartial: true if the
          //      LLM hit finish_reason: 'length' and we returned a
          //      truncated set.
          //   2. Continuation (part=2): the operator clicks "Fetch
          //      the rest", we re-send with the first batch as
          //      existingAreas. The LLM produces only the remaining
          //      areas, and the frontend merges them into the editor.
          // The button is disabled while either call is in flight, and
          // re-enabled when the response has been presented to the
          // operator (success or error). See the user requirement:
          // "the button should not be clickable until after the
          // current call has been completed, processed, and
          // information presented."
          llmBtn.addEventListener('click', async function () {
            await runDraftWithLlm();
          });

          // The "Fetch the rest" button is dynamically created when
          // a part=1 response comes back with isPartial: true. It
          // lives in the same status line as the other feedback.
          document.addEventListener('click', async function (e) {
            var fetchRestBtn = e.target.closest('[data-action="llm-fetch-rest"]');
            if (!fetchRestBtn) return;
            e.preventDefault();
            await runDraftWithLlm({ part: 2 });
          });
        }

        async function runDraftWithLlm(opts) {
          opts = opts || {};
          var part = opts.part || 1;
          var desc = document.getElementById('f-llm-description');
          var status = document.getElementById('llm-draft-status');
          var errBox = document.getElementById('llm-draft-error');
          var oldText = llmBtn.dataset.originalText || (llmBtn.dataset.originalText = llmBtn.textContent);
          if (part === 1) {
            if (!desc || !desc.value.trim()) {
              errBox.innerHTML = '<div style="color:var(--danger);font-size:13px;">Describe the building first.</div>';
              return;
            }
            errBox.innerHTML = '';
            llmBtn.disabled = true;
            llmBtn.textContent = 'Drafting…';
            if (status) status.textContent = 'Asking the AI (2-8s)…';
          } else {
            // part=2 — the "Fetch the rest" button is the only
            // path that gets us here. Re-disable it and update the
            // status to reflect the continuation.
            llmBtn.disabled = true;
            if (status) status.textContent = 'Fetching the rest…';
          }
          // For part=2, the existing areas are whatever the editor
          // currently shows (the first batch the LLM produced).
          // For part=1, the operator might have manually entered
          // some areas — we still pass them so the LLM doesn't
          // duplicate.
          var existing = readAreas().map(function (a) {
            return { name: a.name, sqft: a.sqft, task: a.task };
          });
          try {
            var res = await fetch('/api/bids/draft-with-llm', {
              method: 'POST',
              credentials: 'include',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({
                description: desc ? desc.value.trim() : '',
                profileId: document.getElementById('f-profile').value,
                buildingId: document.getElementById('f-building').value || undefined,
                existingAreas: existing,
                part: part,
              })
            });
            var data = await res.json().catch(function () { return {}; });
            if (!res.ok) {
              if (status) status.textContent = '';
              errBox.innerHTML = '<div style="color:var(--danger);font-size:13px;">' +
                escape(data.message || data.error || ('Failed (' + res.status + ')')) + '</div>';
              if (data.error === 'limit_reached') {
                llmBtn.disabled = true;
                llmBtn.textContent = 'Monthly limit reached';
              } else if (data.error === 'rate_limited') {
                llmBtn.disabled = true;
                llmBtn.textContent = 'Slow down — retrying…';
                setTimeout(function () {
                  llmBtn.disabled = false;
                  llmBtn.textContent = oldText;
                }, 8000);
              } else {
                llmBtn.disabled = false;
                llmBtn.textContent = oldText;
              }
              return;
            }
            var areas = data.areas || [];
            if (areas.length === 0) {
              errBox.innerHTML = '<div style="color:var(--danger);font-size:13px;">The AI returned no areas. Try adding more detail.</div>';
              llmBtn.disabled = false;
              llmBtn.textContent = oldText;
              return;
            }
            // Fill the editor. For part=1 we replace the existing
            // rows; for part=2 we APPEND (the first batch is
            // already in the editor from the part=1 call).
            if (part === 1) {
              editor.innerHTML = '';
            }
            var firstNewRow = null;
            areas.forEach(function (a) {
              var row = makeRow({ name: a.name, sqft: a.sqft, task: a.task });
              row.classList.add('autofilled');
              // Flash the row for ~1.5s so the user clearly sees what
              // the LLM added. The static gold underline is too subtle
              // to notice at a glance. Keyframes live in src/lib/page.ts
              // under the autofilled-flash class name.
              row.classList.add('autofilled-flash');
              if (!firstNewRow) firstNewRow = row;
              editor.appendChild(row);
            });
            updateAreasJson();
            updateSummary();
            scheduleRecalc();
            // Scroll the first new row into view (smooth) so the user
            // doesn't have to hunt for the AI's output, then focus the
            // name field of that row so they can immediately edit.
            if (firstNewRow) {
              try {
                firstNewRow.scrollIntoView({ behavior: 'smooth', block: 'center' });
              } catch (e) {
                // Old browsers: just scrollIntoView without options.
                firstNewRow.scrollIntoView();
              }
              setTimeout(function () {
                var nameInput = firstNewRow.querySelector('input[data-field="name"]');
                if (nameInput) nameInput.focus({ preventScroll: true });
              }, 350);
            }
            // Update the usage counter (no full reload) and surface
            // a "Fetch the rest" button if the response is partial.
            var summary = document.getElementById('llm-usage-summary');
            if (summary && data.llm) {
              if (data.llm.limit === Number.POSITIVE_INFINITY) {
                summary.textContent = 'Unlimited on ' + data.llm.tier + ' tier';
              } else {
                var now2 = new Date();
                var nextMonth2 = new Date(Date.UTC(now2.getUTCFullYear(), now2.getUTCMonth() + 1, 1));
                var dl = Math.max(0, Math.ceil((nextMonth2.getTime() - now2.getTime()) / (24 * 60 * 60 * 1000)));
                var resetSuffix = dl === 0 ? 'Resets today' : (dl === 1 ? 'Resets tomorrow' : ('Resets in ' + dl + ' days'));
                summary.textContent = data.llm.used + ' of ' + data.llm.limit + ' this month · ' + resetSuffix;
              }
            }
            // If the LLM hit length on part=1 and we auto-retried
            // to a smaller first-half response, the response has
            // isPartial: true. Surface a "Fetch the rest" button.
            if (data.isPartial) {
              if (status) status.innerHTML =
                '✓ ' + areas.length + ' area' + (areas.length === 1 ? '' : 's') + ' so far — response was truncated. ' +
                '<button type="button" class="btn btn-sm" data-action="llm-fetch-rest" style="margin-left:8px;">' +
                'Fetch the rest →</button>';
              llmBtn.disabled = false;
              llmBtn.textContent = oldText;
            } else {
              if (status) status.textContent = '✓ ' + areas.length + ' area' + (areas.length === 1 ? '' : 's') + ' filled — review and edit any cell.';
              if (data.llm && data.llm.remaining <= 0) {
                llmBtn.disabled = true;
                llmBtn.textContent = 'Monthly limit reached';
              } else {
                llmBtn.disabled = false;
                llmBtn.textContent = oldText;
              }
            }
          } catch (e) {
            errBox.innerHTML = '<div style="color:var(--danger);font-size:13px;">Network error. Try again.</div>';
            llmBtn.disabled = false;
            llmBtn.textContent = oldText;
            if (status) status.textContent = '';
          }
        }

        // Live preview.
        var debounceT;
        function scheduleRecalc() {
          clearTimeout(debounceT);
          debounceT = setTimeout(recalc, 200);
        }

        function recalc() {
          var profileId = document.getElementById('f-profile').value;
          // Default to 22 visits/mo (nightly M–F) when the advanced field
          // is empty or hidden. Level 1 default per LLM-SHIFT-PLAN.md.
          var visits = parseInt(document.getElementById('f-visits').value, 10) || 22;
          var areas = readAreas().filter(function (a) { return a.name; });

          var titleEl = document.getElementById('preview-title');
          var totalEl = document.getElementById('preview-total');
          var monthlyEl = document.getElementById('preview-monthly');
          var linesEl = document.getElementById('preview-lines');
          var breakEl = document.getElementById('preview-breakdown');
          var warnEl = document.getElementById('preview-warnings');

          if (!profileId || areas.length === 0) {
            titleEl.textContent = 'Add an area to see the total';
            totalEl.textContent = '$0.00';
            monthlyEl.textContent = '$0.00/month';
            linesEl.innerHTML = '';
            breakEl.innerHTML = '';
            warnEl.innerHTML = '';
            return;
          }

          fetch('/api/bids/calculate', {
            method: 'POST',
            credentials: 'include',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ profileId: profileId, areas: areas, visitsPerMonth: visits })
          })
            .then(function (res) { return res.json().then(function (j) { return { ok: res.ok, j: j }; }); })
            .then(function (data) {
              if (!data.ok) {
                warnEl.innerHTML = '<div class="confirm-bar error">' + escape(data.j.message || data.j.error || 'Calc failed') + '</div>';
                return;
              }
              var calc = data.j.calculation;
              titleEl.textContent = data.j.profile ? data.j.profile.name : 'Preview';
              totalEl.textContent = window.formatCents(calc.subtotals.perVisitCents);
              monthlyEl.textContent = window.formatCents(calc.subtotals.monthlyCents) + '/month';
              linesEl.innerHTML = calc.lineItems.map(function (li) {
                return '<div class="preview-line">' +
                  '<div><span class="name">' + escape(li.description) + '</span>' +
                  '<span class="meta">' + (li.sqft || 0).toLocaleString('en-US') + ' sqft · ' + (li.hoursX100 / 100).toFixed(2) + 'h</span></div>' +
                  '<span class="amount">' + window.formatCents(li.totalCents) + '</span></div>';
              }).join('');
              var s = calc.subtotals;
              breakEl.innerHTML =
                '<div class="row"><span>Labor</span><span class="mono">' + window.formatCents(s.laborCents) + '</span></div>' +
                '<div class="row"><span>Consumables</span><span class="mono">' + window.formatCents(s.consumablesCents) + '</span></div>' +
                '<div class="row"><span>Overhead</span><span class="mono">' + window.formatCents(s.overheadCents) + '</span></div>' +
                '<div class="row"><span>Profit</span><span class="mono">' + window.formatCents(s.profitCents) + '</span></div>' +
                '<div class="row total"><span>Per visit</span><span class="mono">' + window.formatCents(s.perVisitCents) + '</span></div>';
              if (calc.warnings && calc.warnings.length > 0) {
                warnEl.innerHTML = '<div class="confirm-bar" style="background:rgba(212,160,85,0.10);border-color:var(--amber);color:var(--paper);">' +
                  calc.warnings.map(escape).join('<br>') + '</div>';
              } else {
                warnEl.innerHTML = '';
              }
            })
            .catch(function (err) {
              warnEl.innerHTML = '<div class="confirm-bar error">Network error</div>';
            });
        }

        // Initial recalc.
        scheduleRecalc();

        // Form submit handler. Uses fetch (so we can show inline errors and
        // redirect without a full page reload). Falls back to native submit
        // if JS / fetch fails.
        form.addEventListener('submit', async function (e) {
          e.preventDefault();
          var titleEl = document.getElementById('f-title');
          if (!titleEl.value.trim()) {
            tidyToast('Title is required', 'error');
            titleEl.focus();
            return;
          }
          var profileId = document.getElementById('f-profile').value;
          if (!profileId) {
            tidyToast('Pick a price profile first', 'error');
            return;
          }
          var customerSelect = document.getElementById('f-customer');
          var buildingSelect = document.getElementById('f-building');
          var visits = parseInt(document.getElementById('f-visits').value, 10) || 1;
          var subtitleEl = document.getElementById('f-subtitle');
          var areas = readAreas().filter(function (a) { return a.name; });
          if (areas.length === 0) {
            tidyToast('Add at least one area', 'error');
            return;
          }
          var saveBtn = document.getElementById('save-btn');
          var status = document.getElementById('save-status');
          saveBtn.disabled = true;
          saveBtn.textContent = 'Saving…';
          status.textContent = '';
          var editingIdEl = document.getElementById('editingId');
          var isEditing = Boolean(editingIdEl && editingIdEl.value);
          var endpoint = isEditing ? '/api/bids/' + editingIdEl.value : '/api/bids';
          var method = isEditing ? 'PATCH' : 'POST';
          try {
            var res = await fetch(endpoint, {
              method: method,
              credentials: 'include',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({
                title: titleEl.value.trim(),
                profileId: profileId,
                customerId: customerSelect.value || null,
                buildingId: buildingSelect.value || null,
                visitsPerMonth: visits,
                coverSubtitle: subtitleEl ? subtitleEl.value.trim() || null : null,
                areas: areas,
              })
            });
            var data = await res.json();
            if (!res.ok) {
              tidyToast(data.message || data.error || 'Save failed', 'error');
              saveBtn.disabled = false;
              saveBtn.textContent = '${escape(finalSubmitLabel)}';
              return;
            }
            window.location.href = '/app/pipeline/bids/' + data.bid.id;
          } catch (err) {
            tidyToast('Network error', 'error');
            saveBtn.disabled = false;
            saveBtn.textContent = '${escape(finalSubmitLabel)}';
          }
        });
      })();
    </script>
  `;

  return body;
}

appBidsNew.get('/new', async (c) => {
  const user = c.get('user') as SessionUser | null;
  if (!user) return c.redirect('/app');

  const db = getDb(c.env.DB);
  const { orgs: userOrgs } = await loadUserOrgs(c, user);
  if (userOrgs.length === 0) return c.redirect('/app');
  const orgId = userOrgs.find((o) => o.isActive)?.id ?? userOrgs[0]!.id;

  // Load profiles, customers, buildings for the dropdowns.
  const profileRows = await db
    .select({
      id: schema.priceProfiles.id,
      name: schema.priceProfiles.name,
      isDefault: schema.priceProfiles.isDefault,
      productivity: schema.priceProfiles.productivity,
    })
    .from(schema.priceProfiles)
    .where(eq(schema.priceProfiles.orgId, orgId))
    .orderBy(asc(schema.priceProfiles.name));

  const customerRows = await db
    .select({ id: schema.customers.id, name: schema.customers.name })
    .from(schema.customers)
    .where(eq(schema.customers.orgId, orgId))
    .orderBy(asc(schema.customers.name));

  const buildingRows = await db
    .select({
      id: schema.buildings.id,
      name: schema.buildings.name,
      customerId: schema.buildings.customerId,
      // Level 2: pull templateSegment + sqft so the bid form can
      // offer the "Use template" prompt.
      templateSegment: schema.buildings.templateSegment,
      sqft: schema.buildings.sqft,
    })
    .from(schema.buildings)
    .where(eq(schema.buildings.orgId, orgId))
    .orderBy(asc(schema.buildings.name));

  // Load areas for each building.
  const buildingIds = buildingRows.map((b) => b.id);
  const areaRows = buildingIds.length > 0
    ? await db
        .select({
          id: schema.areas.id,
          buildingId: schema.areas.buildingId,
          name: schema.areas.name,
          sqft: schema.areas.sqft,
          task: schema.areas.task,
        })
        .from(schema.areas)
    : [];
  const areasByBuilding = new Map<string, Array<{ id: string; name: string; sqft: number | null; task: string | null }>>();
  for (const a of areaRows) {
    if (!a.buildingId) continue;
    const arr = areasByBuilding.get(a.buildingId) ?? [];
    arr.push({ id: a.id, name: a.name, sqft: a.sqft, task: a.task });
    areasByBuilding.set(a.buildingId, arr);
  }
  // Level 2: pull all building-layout templates. Used to resolve
  // the "Use template" prompt in the bid form when a building has
  // no areas and a template_segment is set.
  const templateRows = await db
    .select()
    .from(schema.buildingTemplates)
    .orderBy(asc(schema.buildingTemplates.label));
  const buildings = buildingRows.map((b) => ({
    id: b.id,
    name: b.name,
    customerId: b.customerId,
    areas: areasByBuilding.get(b.id) ?? [],
    templateSegment: b.templateSegment ?? null,
    sqft: b.sqft ?? null,
  }));

  // Editing a draft? `?from=:id` loads that bid's data into the form.
  const fromId = c.req.query('from') ?? undefined;
  let editing: { id: string } | undefined;
  let initial: {
    title?: string;
    coverSubtitle?: string | null;
    customerId?: string | null;
    buildingId?: string | null;
    profileId?: string | null;
    visitsPerMonth?: number;
    areas?: Array<{ name: string; sqft: number; task: string }>;
  } | undefined;

  if (fromId) {
    const sourceBid = await db
      .select()
      .from(schema.bids)
      .where(and(eq(schema.bids.id, fromId), eq(schema.bids.orgId, orgId)))
      .limit(1);
    if (sourceBid.length === 0) return c.text('Bid not found', 404);
    const bid = sourceBid[0]!;
    if (bid.status !== 'draft') {
      return c.text('Only draft bids can be edited in v1.', 409);
    }
    const lines = await db
      .select()
      .from(schema.bidLineItems)
      .where(eq(schema.bidLineItems.bidId, fromId));
    lines.sort((a, b) => a.sortOrder - b.sortOrder);
    // Derive areas from line items (description is "<name> — <task>", split on last " — ").
    initial = {
      title: bid.title,
      coverSubtitle: bid.coverSubtitle,
      customerId: bid.customerId,
      buildingId: bid.buildingId,
      profileId: bid.priceProfileId,
      visitsPerMonth: bid.visitsPerMonth,
      areas: lines.length > 0
        ? lines.map((li) => ({
            name: li.description.replace(/ — .*$/, '').trim(),
            sqft: li.sqft,
            task: li.task ?? 'general',
          }))
        : undefined,
    };
    editing = { id: bid.id };
  } else {
    // If the user came from a building link, prefill from it.
    const prefillBuildingId = c.req.query('buildingId') ?? undefined;
    const prefillBuilding = prefillBuildingId ? buildings.find((b) => b.id === prefillBuildingId) : undefined;
    initial = prefillBuilding
      ? {
          buildingId: prefillBuilding.id,
          customerId: prefillBuilding.customerId,
          areas: prefillBuilding.areas.map((a) => ({ name: a.name, sqft: a.sqft ?? 0, task: a.task ?? 'general' })),
        }
      : undefined;
  }

  // Level 3: check if the LLM is configured + this org's monthly
  // usage so the bid form can show the counter and disable the
  // button when over the limit. When the MMX_API_KEY is missing,
  // the section is hidden entirely (operator never sees the feature).
  const { orgs: userOrgsForLlm } = await loadUserOrgs(c, user);
  const activeOrgIdForLlm = userOrgsForLlm.find((o) => o.isActive)?.id ?? userOrgsForLlm[0]?.id;
  const hasLlmKey = Boolean((c.env as { MMX_API_KEY?: string }).MMX_API_KEY);
  let llmUsageSummary = '';
  if (hasLlmKey && activeOrgIdForLlm) {
    const { getLlmUsageThisMonth } = await import('../lib/usage-events');
    const orgRow = await db
      .select({ tier: schema.organizations.tier })
      .from(schema.organizations)
      .where(eq(schema.organizations.id, activeOrgIdForLlm))
      .limit(1);
    const tier = orgRow[0]?.tier ?? 'free';
    const usage = await getLlmUsageThisMonth(c.env.DB, activeOrgIdForLlm, tier);
    // Days left in the current month (UTC). We show "Resets in N days"
    // next to the counter so the operator knows when the cap refills.
    const now = new Date();
    const nextMonth = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
    const msPerDay = 24 * 60 * 60 * 1000;
    const daysLeft = Math.max(0, Math.ceil((nextMonth.getTime() - now.getTime()) / msPerDay));
    if (usage.limit === Number.POSITIVE_INFINITY) {
      llmUsageSummary = `Unlimited on ${tier} tier`;
    } else {
      const resetSuffix = daysLeft === 0
        ? 'Resets today'
        : daysLeft === 1
          ? 'Resets tomorrow'
          : `Resets in ${daysLeft} days`;
      llmUsageSummary = `${usage.used} of ${usage.limit} this month · ${resetSuffix}`;
    }
  }

  // Render the page + a window data script for the JS to read buildings.
  const body = renderBidBuilder({
    profiles: profileRows,
    customers: customerRows,
    buildings,
    initial,
    editing,
    hasLlmKey,
    llmUsageSummary,
  });

  // Inject window data BEFORE the closing </body>. The JS reads from
  // window.__tidyBuildings (areas + template + sqft per building) and
  // window.__tidyBuildingTemplates (Level 2 / LLM-SHIFT-PLAN.md).
  // The templates are a small fixed set; sending them all client-side
  // lets the JS resolve the "Use template" prompt without a round-trip.
  const templatesForClient = templateRows.map((t) => ({
    segment: t.segment,
    label: t.label,
    description: t.description,
    hint: t.hint,
    areaDefaults: safeJsonParse<Array<{ name: string; pct: number; task: string; sort_order: number }>>(
      t.areaDefaults,
      []
    ),
  }));
  const { orgs } = await loadUserOrgs(c, user);
  const activeOrgId = orgs.find((o) => o.isActive)?.id ?? orgs[0]?.id;
  const trial = activeOrgId ? await getTrialState(c, activeOrgId) : undefined;
  const html = renderShell({
    title: editing ? 'Edit bid · Tidy' : 'New bid · Tidy',
    body: body.replace('</main>', `
      <script>window.__tidyBuildings = ${JSON.stringify(buildings).replace(/</g, '\\u003c')};</script>
      <script>window.__tidyBuildingTemplates = ${JSON.stringify(templatesForClient).replace(/</g, '\\u003c')};</script>
      <script>window.__tidyHasLlm = ${hasLlmKey};</script>
      <script>window.__tidyOrgId = ${JSON.stringify(activeOrgId ?? '').replace(/</g, '\\u003c')};</script>
    </main>`),
    env: 'signed-in',
    user,
      currentPath: c.req.path,
    orgs: orgs as OrgSummary[],
    trial,
  });

  return c.html(html, 200, { 'Cache-Control': 'no-store' });
});

// POST /app/bids/new — handles the no-JS form submission. Calls the same
// logic as POST /api/bids (calculate + save draft) and redirects to the new
// bid's detail page. If the form includes `editingId`, it updates the
// existing bid instead (PATCH behavior).
appBidsNew.post('/new', async (c) => {
  const user = c.get('user') as SessionUser | null;
  if (!user) return c.redirect('/app');

  const db = getDb(c.env.DB);
  const { orgs: userOrgs } = await loadUserOrgs(c, user);
  if (userOrgs.length === 0) return c.redirect('/app');
  const orgId = userOrgs.find((o) => o.isActive)?.id ?? userOrgs[0]!.id;

  // Parse form data (URL-encoded).
  const form = await c.req.formData();
  const title = String(form.get('title') ?? '').trim();
  const profileId = String(form.get('profileId') ?? '');
  const customerIdRaw = String(form.get('customerId') ?? '');
  const buildingIdRaw = String(form.get('buildingId') ?? '');
  const visitsPerMonth = parseInt(String(form.get('visitsPerMonth') ?? '22'), 10) || 22;
  const coverSubtitleRaw = String(form.get('coverSubtitle') ?? '').trim();
  const coverSubtitle = coverSubtitleRaw ? coverSubtitleRaw.slice(0, 200) : null;
  const areasJson = String(form.get('areasJson') ?? '[]');
  const editingId = String(form.get('editingId') ?? '').trim();

  if (!title) return c.text('title is required', 400);
  let areas: Array<{ name: string; sqft: number; task?: string }>;
  try { areas = JSON.parse(areasJson); } catch { areas = []; }

  // Resolve the profile.
  const profileRow = profileId
    ? (await queryByOrg(db, schema.priceProfiles, orgId).where(and(eq(schema.priceProfiles.orgId, orgId), eq(schema.priceProfiles.id, profileId))).limit(1))[0]
    : (await queryByOrg(db, schema.priceProfiles, orgId).where(and(eq(schema.priceProfiles.orgId, orgId), eq(schema.priceProfiles.id, profileId))).limit(1))[0];
  if (!profileRow) return c.text('no profile', 400);

  // Run the calculator (inline import to keep this route self-contained).
  const { calculateBid } = await import('../lib/bidding/calculator');
  const calc = calculateBid({
    profile: {
      wagePerHourCents: profileRow.wagePerHourCents,
      overheadPct: profileRow.overheadPct,
      profitPct: profileRow.profitPct,
      productivity: profileRow.productivity,
      consumablesPerSqftCents: profileRow.consumablesPerSqftCents,
    },
    areas,
    visitsPerMonth,
  });

  if (editingId) {
    // PATCH path: update the existing draft bid. Verify it belongs to the org and is still a draft.
    const existing = await db
      .select()
      .from(schema.bids)
      .where(and(eq(schema.bids.id, editingId), eq(schema.bids.orgId, orgId)))
      .limit(1);
    if (existing.length === 0) return c.text('Bid not found', 404);
    if (existing[0]!.status !== 'draft') {
      return c.text('Only draft bids can be edited in v1.', 409);
    }

    await db
      .update(schema.bids)
      .set({
        title,
        coverSubtitle,
        visitsPerMonth,
        customerId: customerIdRaw || null,
        buildingId: buildingIdRaw || null,
        priceProfileId: profileRow.id,
        totalCents: calc.subtotals.perVisitCents,
        updatedAt: new Date(),
      })
      .where(eq(schema.bids.id, editingId));

    // Replace line items.
    await db.delete(schema.bidLineItems).where(eq(schema.bidLineItems.bidId, editingId));
    if (calc.lineItems.length > 0) {
      await db.insert(schema.bidLineItems).values(
        calc.lineItems.map((li) => ({
          id: crypto.randomUUID().replace(/-/g, ''),
          bidId: editingId,
          areaId: null,
          description: li.description,
          task: li.task,
          sqft: li.sqft,
          hoursX100: li.hoursX100,
          rateCentsPerHour: li.rateCentsPerHour,
          totalCents: li.totalCents,
          sortOrder: li.sortOrder,
        }))
      );
    }
    return c.redirect(`/app/bids/${editingId}`, 303);
  }

  // POST path: create a new draft.
  const now = new Date();
  const bidId = crypto.randomUUID().replace(/-/g, '');
  // H7d.10 (2026-08-16) — stamp the org's default tax rate at create.
  // H7d.10 polish (2026-08-17) — also check customer.taxExempt
  // (a tax-exempt customer forces taxRateBps=0).
  const initialTaxRateBps = await lookupInitialTaxRateBps(
    db,
    orgId,
    customerIdRaw || null
  );
  const totals = computeBidTotals(calc.subtotals.perVisitCents, initialTaxRateBps);
  await db.insert(schema.bids).values({
    id: bidId,
    orgId,
    customerId: customerIdRaw || null,
    prospectId: null,
    buildingId: buildingIdRaw || null,
    priceProfileId: profileRow.id,
    title,
    coverSubtitle,
    visitsPerMonth,
    status: 'draft',
    totalCents: totals.totalCents,
    subtotalCents: totals.subtotalCents,
    taxCents: totals.taxCents,
    taxRateBps: totals.taxCents > 0 ? initialTaxRateBps : 0,
    followUpCount: 0,
    createdAt: now,
    updatedAt: now,
  });

  if (calc.lineItems.length > 0) {
    await db.insert(schema.bidLineItems).values(
      calc.lineItems.map((li) => ({
        id: crypto.randomUUID().replace(/-/g, ''),
        bidId,
        areaId: null,
        description: li.description,
        task: li.task,
        sqft: li.sqft,
        hoursX100: li.hoursX100,
        rateCentsPerHour: li.rateCentsPerHour,
        totalCents: li.totalCents,
        sortOrder: li.sortOrder,
      }))
    );
  }

  return c.redirect(`/app/bids/${bidId}`, 303);
});

export default appBidsNew;
