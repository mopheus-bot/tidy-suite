/**
 * /app/prospects/templates — V3 Prospects > Bid Templates.
 *
 * Per archive/IA-V3.md §3.2 + §9.5 PR-E (2026-08-14): the V3 surfaces
 * for bid templates. Lists the org's bid templates (per
 * bid_templates in src/db/schema.ts) and lets the user create a
 * new one via the V3 popup pattern (`?new=1`).
 *
 * The popup is simple in this first cut: name + a JSON textarea
 * for line items. Future: line-items-by-row form (one input per
 * line). For now, the JSON textarea is functional and the user
 * can apply templates from the bid workspace.
 *
 * Subtab: `Bid Templates` in the Prospects popup — was marked
 * `future: true` per §14.4, now un-flagged since this page ships.
 */
import { Hono } from 'hono';
import { and, desc, eq } from 'drizzle-orm';
import { getDb } from '../db/client';
import * as schema from '../db/schema';
import type { Env } from '../lib/env';
import { loadUserOrgs, getTrialState, hasTierAtLeast, type Tier } from '../lib/auth-middleware';
import { escape, renderShell, type SessionUser } from '../lib/page';
import { renderUpgradeStub } from '../lib/upgrade-stub';

const appProspectsTemplates = new Hono<{
  Bindings: Env;
  Variables: { user: SessionUser | null };
}>();

// IA-V3 PR-B (2026-08-14): sub-app middleware scoped to `/` (not
// `*`) so V3 sub-paths under this surface fall through to the
// parent's notFound handler. See archive/IA-V3.md §14.3 for the rationale.
appProspectsTemplates.use('/', async (c, next) => {
  const user = c.get('user');
  if (!user) return c.redirect('/');
  await next();
});

function formatRelativeDate(iso: string | number | Date | null | undefined): string {
  if (iso === null || iso === undefined) return '—';
  const d = iso instanceof Date ? iso : new Date(iso);
  if (isNaN(d.getTime())) return '—';
  const now = Date.now();
  const diff = now - d.getTime();
  const day = 24 * 60 * 60 * 1000;
  if (diff < 0) return 'just now';
  if (diff < 60 * 60 * 1000) return Math.max(1, Math.floor(diff / (60 * 1000))) + 'm ago';
  if (diff < day) return Math.floor(diff / (60 * 60 * 1000)) + 'h ago';
  if (diff < 7 * day) return Math.floor(diff / day) + 'd ago';
  if (diff < 30 * day) return Math.floor(diff / (7 * day)) + 'w ago';
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

type LineItem = {
  description: string;
  task: string;
  hoursX100: number;
  rateCentsPerHour: number;
  totalCents: number;
  sqft?: number;
};

type BidTemplateRow = {
  id: string;
  name: string;
  lineItems: unknown;
  updatedAt: Date | number | string;
  createdAt: Date | number | string;
};

function rowLineCount(row: BidTemplateRow): number {
  if (Array.isArray(row.lineItems)) return row.lineItems.length;
  return 0;
}

function escapeAttr(s: string): string {
  return s.replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

// =============================================================================
// Page renderer
// =============================================================================

function buildTemplatesList(opts: {
  rows: BidTemplateRow[];
  basePath: string;
}): string {
  const { rows, basePath } = opts;

  if (rows.length === 0) {
    return '<div class="table-empty">'
      + '<h2 style="margin:0 0 8px;font-size:20px;">No bid templates yet</h2>'
      + '<p style="margin:0 0 20px;">Save a set of line items (rooms, tasks, hours, rates) once, then apply them to new bids to skip re-typing.</p>'
      + '<a class="btn btn-primary" href="' + basePath + '?new=1" data-entity-new="bidTemplate">+ Create your first template</a>'
      + '</div>';
  }

  const listItems = rows.map((r) => {
    const lineCount = rowLineCount(r);
    const pill = '<span class="bid-template-pill">' + lineCount + ' ' + (lineCount === 1 ? 'line' : 'lines') + '</span>';
    const updatedAt = r.updatedAt instanceof Date ? r.updatedAt.toISOString() : r.updatedAt;
    // v0.7.9: clicking a row opens the inline-edit drawer
    // (?edit=:id). The Delete button still has its own click
    // handler that stops propagation so deleting doesn't also
    // open the editor. Keyboard users can press Enter on the
    // focused row to open the editor (the row is a real link
    // now, not a role="button" placeholder).
    return '<li class="bid-template-item" data-template-id="' + escape(r.id) + '">'
      + '<a class="bid-template-row" href="/app/prospects/templates?edit=' + escapeAttr(r.id) + '" data-template-edit="' + escapeAttr(r.id) + '" aria-label="Edit template ' + escape(r.name) + '">'
      + '<div class="bid-template-body">'
      + '<div class="bid-template-name">' + escape(r.name) + '</div>'
      + '<div class="bid-template-meta">' + pill + ' <span class="bid-template-updated" title="' + escape(String(updatedAt)) + '">Updated ' + escape(formatRelativeDate(updatedAt)) + '</span></div>'
      + '</div>'
      + '<button type="button" class="bid-template-delete" data-template-delete="' + escape(r.id) + '" aria-label="Delete template ' + escape(r.name) + '" title="Delete template">×</button>'
      + '</a>'
      + '</li>';
  }).join('');

  return '<ul class="bid-template-list" aria-label="Bid templates">' + listItems + '</ul>';
}

function buildTemplatesStyles(): string {
  return '<style>'
    + '.bid-template-list { list-style: none; padding: 0; margin: 0; }'
    + '.bid-template-item { border-bottom: 1px solid rgba(0, 0, 0, 0.06); }'
    + '.bid-template-item:last-child { border-bottom: 0; }'
    + '.bid-template-name { font-family: ui-monospace, "JetBrains Mono", monospace; font-size: 14px; font-weight: 600; color: var(--ink); margin-bottom: 4px; }'
    + '.bid-template-meta { display: flex; align-items: center; gap: 10px; font-size: 12px; color: #4a4458; }'
    + '.bid-template-pill { display: inline-block; font-family: ui-monospace, "JetBrains Mono", monospace; font-size: 10px; font-weight: 600; letter-spacing: 0.10em; text-transform: uppercase; padding: 2px 8px; border-radius: 999px; background: color-mix(in srgb, var(--primary, #663399) 12%, transparent); color: var(--primary, #663399); }'
    + '.bid-template-updated { color: #4a4458; }'
    // v2 polish: the row is now an <a> with a hover background +
    // a trailing Delete button. v0.7.9: the row links to the
    // inline-edit popup (?edit=:id) so the click target is the
    // whole row body. The <a> needs text-decoration + color
    // resets to look like the v2 div did.
    + '.bid-template-row { display: flex; align-items: center; gap: 12px; padding: 14px 12px; cursor: pointer; transition: background 150ms ease; text-decoration: none; color: inherit; }'
    + '.bid-template-row:hover { background: rgba(102, 51, 153, 0.04); }'
    + '.bid-template-row:focus-visible { outline: 2px solid color-mix(in srgb, var(--primary, #663399) 60%, transparent); outline-offset: -2px; border-radius: 6px; }'
    + '.bid-template-body { flex: 1; min-width: 0; }'
    + '.bid-template-delete { background: transparent; border: 0; color: #4a4458; font-size: 18px; line-height: 1; cursor: pointer; padding: 0; width: 32px; height: 32px; border-radius: 6px; flex-shrink: 0; opacity: 0; transition: opacity 150ms ease, background 150ms ease, color 150ms ease; }'
    + '.bid-template-item:hover .bid-template-delete, .bid-template-delete:focus-visible { opacity: 1; }'
    + '.bid-template-delete:hover { background: rgba(199, 90, 60, 0.12); color: #C75A3C; }'
    + '</style>';
}

function buildCreateBody(opts: { mode: 'create' | 'edit'; template?: { id: string; name: string; lineItems: LineItem[] } }): string {
  // Structured line-item editor. v1 polish (PR-E follow-up):
  // the JSON textarea was unusable for casual users. This v2
  // gives one row per line item, with add/remove + live totals.
  // Submits to the same /api/bid-templates endpoint (the API
  // contract didn't change — just the UI form shape).
  //
  // v0.7.9: the same form is reused for inline-edit (?edit=:id).
  // In edit mode, the name + line items are prefilled, the
  // submit button says "Save" instead of "Create", and the
  // script's PATCH handler updates the existing row instead
  // of POSTing a new one.
  const { mode, template } = opts;
  const isEdit = mode === 'edit' && template;
  const initialName = isEdit ? escape(template!.name) : '';
  const submitLabel = isEdit ? 'Save changes' : 'Create template';
  const formId = 'bid-template-form';
  // The data-mode + data-template-id attributes let the script
  // detect which mode it's in and PATCH vs POST accordingly.
  const dataAttrs = isEdit
    ? ' data-mode="edit" data-template-id="' + escapeAttr(template!.id) + '"'
    : ' data-mode="create"';
  return '<form class="entity-popup-create-form" id="' + formId + '"' + dataAttrs + ' data-entity-popup-form>'
    + '<div class="form-section">'
    + '<label class="form-label" for="bt-name">Template name</label>'
    + '<input class="form-input" id="bt-name" name="name" required maxlength="120" placeholder="e.g. 3-bed deep clean" value="' + initialName + '" />'
    + '<p class="form-hint">Give it a name you&rsquo;ll recognize when applying it to a new bid.</p>'
    + '</div>'

    + '<div class="form-section">'
    + '<div class="form-label-row">'
    + '<label class="form-label" style="margin-bottom:0;">Line items</label>'
    + '<span class="form-hint" id="bt-lineCount" style="margin:0;">0 lines</span>'
    + '</div>'
    // The row editor. The IIFE below reads data-initial-rows
    // (a JSON array of {desc, task, hours, rate} objects) and
    // builds one row per item. The v2 create path uses an empty
    // array (so the user starts with 1 empty row, per the
    // addBtn handler).
    + '<div class="bt-rows" id="bt-rows" aria-label="Line items" data-initial-rows="'
    + (isEdit ? escapeAttr(JSON.stringify(template!.lineItems.map((li) => ({
        desc: li.description,
        task: li.task,
        // hoursX100 is stored as hundredths of an hour (e.g. 350 = 3.5 hr).
        // Display as decimal for the input.
        hours: (li.hoursX100 / 100).toString(),
        // rateCentsPerHour → $/hr decimal.
        rate: (li.rateCentsPerHour / 100).toFixed(2),
      })))) : '[]')
    + '"></div>'
    + '<button type="button" class="btn bt-add-row" id="bt-add-row">+ Add line item</button>'
    + '</div>'

    // Footer summary: live total of all line item totals (in $).
    + '<div class="bt-summary" id="bt-summary" aria-live="polite">'
    + '<span class="bt-summary-label">Total</span>'
    + '<span class="bt-summary-value" id="bt-total">$0.00</span>'
    + '<span class="bt-summary-hint" id="bt-hours">0.00 hrs</span>'
    + '</div>'

    + '<div class="form-footer">'
    + '<div class="form-footer-right">'
    + '<button type="button" class="btn btn-ghost" data-entity-popup-close>Cancel</button>'
    + '<button type="submit" class="btn btn-primary" id="bt-submit">' + submitLabel + '</button>'
    + '</div>'
    + '</div>'
    + '</form>';
}

function buildPageBody(opts: { rowsCount: number; listHtml: string; stylesHtml: string }): string {
  const { rowsCount, listHtml, stylesHtml } = opts;
  const pageSub = rowsCount === 0
    ? 'Save a set of line items (rooms, tasks, hours, rates) once, then apply them to new bids.'
    : rowsCount + ' ' + (rowsCount === 1 ? 'template' : 'templates') + ' saved · apply to new bids to skip re-typing.';
  return '<div class="shell">'
    + '<div class="page-head">'
    + '<div>'
    + '<span class="eyebrow">Prospects</span>'
    + '<h1 style="margin-top:8px;">Bid Templates</h1>'
    + '<p class="page-sub">' + escape(pageSub) + '</p>'
    + '</div>'
    + '<div class="action-bar">'
    + '<a class="btn btn-primary" href="/app/prospects/templates?new=1" data-entity-new="bidTemplate">+ New template</a>'
    + '</div>'
    + '</div>'
    + '<div class="cream-section" style="margin-top:24px;">' + listHtml + '</div>'
    + stylesHtml
    + '</div>';
}

// Per-row Delete handler. Wires every [data-template-delete]
// button on the list to a DELETE /api/bid-templates/:id call
// (the API route already exists per the V2 spec). On success
// the row is removed and the page refreshed. On failure, a
// toast shows the error. The Delete click stops propagation
// so the row's future "open detail" click doesn't fire.
//
// Inline JS — same TS-template-literal-trap concern as
// `popupScript`. The IIFE is built as a flat string. No
// interpolation into the script (all values are static), so
// the parser is happy.
function buildListScript(): string {
  return '<script>(function(){'
    + 'document.querySelectorAll("[data-template-delete]").forEach(function(btn){'
    + '  btn.addEventListener("click",function(ev){'
    + '    ev.stopPropagation();'
    + '    var id=btn.getAttribute("data-template-delete");'
    + '    var li=btn.closest("li");'
    + '    var name=li?li.querySelector(".bid-template-name").textContent:"";'
    + '    if(!confirm("Delete template \\u201C"+name+"\\u201D? This can\\u2019t be undone."))return;'
    + '    btn.disabled=true;'
    + '    fetch("/api/bid-templates/"+encodeURIComponent(id),{method:"DELETE",credentials:"include",headers:{Accept:"application/json"}})'
    + '      .then(function(r){'
    + '        if(!r.ok)return r.text().then(function(t){throw new Error(t||("HTTP "+r.status));});'
    + '        if(li)li.remove();'
    + '        if(window.tidyToast)window.tidyToast("Template deleted.","success");'
    + '      })'
    + '      .catch(function(e){'
    + '        if(window.tidyToast)window.tidyToast("Delete failed: "+(e&&e.message||"unknown"),"error");'
    + '        btn.disabled=false;'
    + '      });'
    + '  });'
    + '});'
    + '})();</script>';
}

// =============================================================================
// GET /
// =============================================================================

appProspectsTemplates.get('/', async (c) => {
  const user = c.get('user');
  if (!user) return c.redirect('/');

  const { orgs } = await loadUserOrgs(c, user);
  if (orgs.length === 0) return c.redirect('/app');
  const orgId = orgs.find((o) => o.isActive)?.id ?? orgs[0]!.id;
  const activeOrg = orgs.find((o) => o.isActive) ?? orgs[0]!;
  const trial = await getTrialState(c, orgId);

  const db = getDb(c.env.DB);

  // Tier gate: solo+ to manage templates. Below solo: upsell card.
  const tierRow = await db
    .select({ tier: schema.organizations.tier })
    .from(schema.organizations)
    .where(eq(schema.organizations.id, orgId))
    .limit(1);
  const tier = (tierRow[0]?.tier ?? 'free') as Tier;
  if (!hasTierAtLeast(tier, 'solo')) {
    return c.html(
      renderShell({
        title: 'Bid Templates · ' + activeOrg.name,
        body: '<div class="shell" style="max-width:720px;margin:0 auto;">'
          + '<div class="page-head" style="margin-bottom:16px;">'
          + '<div><span class="eyebrow">Prospects</span><h1 style="margin-top:8px;">Bid Templates</h1></div>'
          + '</div>'
          + renderUpgradeStub({
            featureName: 'Bid templates',
            requiredTier: 'solo',
            pitch: 'Upgrade to Solo to save and reuse bid templates — your most common room + task + rate combinations, ready to drop into a new bid.',
          })
          + '</div>',
        env: 'signed-in',
        user,
        currentPath: c.req.path,
        orgs,
        trial,
      }),
      200,
      { 'Cache-Control': 'no-store' }
    );
  }

  const rows = await db
    .select({
      id: schema.bidTemplates.id,
      name: schema.bidTemplates.name,
      lineItems: schema.bidTemplates.lineItems,
      updatedAt: schema.bidTemplates.updatedAt,
      createdAt: schema.bidTemplates.createdAt,
    })
    .from(schema.bidTemplates)
    .where(eq(schema.bidTemplates.orgId, orgId))
    .orderBy(desc(schema.bidTemplates.updatedAt))
    .limit(200);

  const listHtml = buildTemplatesList({
    rows: rows as BidTemplateRow[],
    basePath: '/app/prospects/templates',
  });
  const stylesHtml = buildTemplatesStyles();

  // Build the create / edit popup (only when ?new=1 or ?edit=:id
  // is in the URL). v0.7.9: edit mode pre-fills the form from
  // the existing row. The popup is reused for both modes — the
  // script detects the mode from data-mode + data-template-id on
  // the form, and submits to POST vs PATCH accordingly.
  const showCreate = c.req.query('new') === '1';
  const editId = c.req.query('edit') ?? '';
  let showEdit = false;
  let editTemplate: { id: string; name: string; lineItems: LineItem[] } | undefined;
  if (editId && !showCreate) {
    // Fetch the template from D1. The single GET endpoint returns
    // the row's name + lineItems; we pass them to the form builder
    // which pre-fills the inputs. If the template is not found
    // (404 or wrong org), the popup doesn't open and the user
    // sees the list — same as the v0.7.3 behavior.
    const editRow = await db
      .select({
        id: schema.bidTemplates.id,
        name: schema.bidTemplates.name,
        lineItems: schema.bidTemplates.lineItems,
      })
      .from(schema.bidTemplates)
      .where(and(eq(schema.bidTemplates.id, editId), eq(schema.bidTemplates.orgId, orgId)))
      .limit(1);
    if (editRow.length > 0) {
      const r = editRow[0]!;
      const rawItems = Array.isArray(r.lineItems) ? (r.lineItems as unknown[]) : [];
      const safeItems: LineItem[] = rawItems
        .filter((li): li is Record<string, unknown> => !!li && typeof li === 'object')
        .map((li) => ({
          description: typeof li.description === 'string' ? li.description : '',
          task: typeof li.task === 'string' ? li.task : '',
          hoursX100: typeof li.hoursX100 === 'number' ? li.hoursX100 : 0,
          rateCentsPerHour: typeof li.rateCentsPerHour === 'number' ? li.rateCentsPerHour : 0,
          totalCents: typeof li.totalCents === 'number' ? li.totalCents : 0,
        }));
      editTemplate = { id: r.id, name: r.name, lineItems: safeItems };
      showEdit = true;
    }
  }
  const showPopup = showCreate || showEdit;
  let popupHtml = '';
  if (showPopup) {
    // Pre-compute the inline popup CSS + the IIFE as plain
    // strings, then concatenate. Avoids the TypeScript
    // nested-template-literal trap (per PR-D §14.5 cleanup
    // note): when the popup HTML, the CSS, and the JS are all
    // built inside one mega-template-literal, TS gets confused
    // by the inner backticks + `${}` interpolations. Building
    // each piece as a separate string and concatenating avoids
    // the trap entirely.
    const popupCss =
      '.entity-popup { position: fixed; inset: 0; z-index: 2000; display: flex; align-items: center; justify-content: center; }'
      + '.entity-popup[aria-hidden="false"] { display: flex; }'
      + '.entity-popup-backdrop { position: absolute; inset: 0; background: rgba(0, 0, 0, 0.7); backdrop-filter: blur(8px); }'
      + '.entity-popup-card { position: relative; max-width: 720px; width: calc(100vw - 48px); max-height: calc(100vh - 48px); overflow: auto; background: var(--cream-1, #F5EFE6); color: var(--ink, #241538); border: 1px solid #d4af37; border-radius: 20px; padding: 28px 32px; }'
      + '.entity-popup-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; margin-bottom: 16px; padding-bottom: 12px; border-bottom: 1px solid rgba(0, 0, 0, 0.08); }'
      + '.entity-popup-name h2 { margin: 0; font-size: 18px; font-weight: 600; font-family: "Fraunces", Georgia, serif; }'
      + '.entity-popup-close { background: transparent; border: 0; font-size: 24px; line-height: 1; cursor: pointer; color: var(--ink); padding: 4px 8px; border-radius: 6px; }'
      + '.entity-popup-close:hover { background: rgba(0, 0, 0, 0.06); }'
      + '.form-section { margin-bottom: 16px; }'
      + '.form-label-row { display: flex; align-items: baseline; justify-content: space-between; margin-bottom: 8px; }'
      + '.form-label { display: block; font-size: 13px; font-weight: 500; color: var(--ink); margin-bottom: 6px; }'
      + '.form-input { width: 100%; padding: 8px 12px; border: 1px solid rgba(0, 0, 0, 0.18); border-radius: 8px; font-family: inherit; font-size: 14px; background: rgba(255, 255, 255, 0.6); box-sizing: border-box; color: var(--ink); }'
      + '.form-input:focus { outline: 2px solid color-mix(in srgb, var(--primary, #663399) 50%, transparent); outline-offset: -1px; border-color: var(--primary, #663399); }'
      + '.form-hint { font-size: 11px; color: #4a4458; margin: 4px 0 0; }'
      + '.form-footer { display: flex; justify-content: flex-end; gap: 8px; margin-top: 20px; padding-top: 16px; border-top: 1px solid rgba(0, 0, 0, 0.08); }'
      // Line-item row editor (v2 polish — replaces the v1 JSON textarea)
      + '.bt-rows { display: flex; flex-direction: column; gap: 6px; margin-bottom: 8px; }'
      + '.bt-row { display: grid; grid-template-columns: 1fr 1fr 70px 80px 80px 28px; gap: 6px; align-items: center; padding: 6px; background: rgba(255, 255, 255, 0.55); border: 1px solid rgba(0, 0, 0, 0.06); border-radius: 8px; }'
      + '.bt-row:hover { border-color: rgba(0, 0, 0, 0.12); }'
      + '.bt-row input { padding: 6px 8px; font-size: 13px; }'
      + '.bt-row-bt { display: flex; flex-direction: column; gap: 1px; }'
      + '.bt-row-bt input { font-family: ui-monospace, "JetBrains Mono", monospace; text-align: right; }'
      + '.bt-row-total { font-family: ui-monospace, "JetBrains Mono", monospace; font-size: 13px; font-weight: 600; text-align: right; color: var(--primary, #663399); padding: 0 8px; }'
      + '.bt-row-remove { background: transparent; border: 0; color: #4a4458; font-size: 18px; line-height: 1; cursor: pointer; padding: 0; border-radius: 4px; height: 28px; width: 28px; }'
      + '.bt-row-remove:hover { background: rgba(199, 90, 60, 0.12); color: #C75A3C; }'
      + '.bt-add-row { width: 100%; padding: 10px; background: transparent; border: 1px dashed rgba(0, 0, 0, 0.2); border-radius: 8px; color: var(--ink); font-size: 13px; cursor: pointer; transition: all 150ms ease; }'
      + '.bt-add-row:hover { background: rgba(102, 51, 153, 0.06); border-color: var(--primary, #663399); color: var(--primary, #663399); }'
      // Summary footer
      + '.bt-summary { display: flex; align-items: center; gap: 12px; padding: 12px 16px; margin-top: 12px; background: color-mix(in srgb, var(--primary, #663399) 8%, transparent); border: 1px solid color-mix(in srgb, var(--primary, #663399) 20%, transparent); border-radius: 10px; }'
      + '.bt-summary-label { font-family: ui-monospace, "JetBrains Mono", monospace; font-size: 11px; font-weight: 600; letter-spacing: 0.10em; text-transform: uppercase; color: var(--primary, #663399); }'
      + '.bt-summary-value { font-family: ui-monospace, "JetBrains Mono", monospace; font-size: 18px; font-weight: 600; color: var(--ink); flex: 1; text-align: right; }'
      + '.bt-summary-hint { font-family: ui-monospace, "JetBrains Mono", monospace; font-size: 11px; color: #4a4458; }'
      // Mobile: rows become 2-col
      + '@media (max-width: 640px) {'
      + '  .bt-row { grid-template-columns: 1fr 1fr 28px; grid-template-areas: "desc task x" "hrs rate rate"; }'
      + '  .bt-row-desc { grid-area: desc; }'
      + '  .bt-row-task { grid-area: task; }'
      + '  .bt-row-hrs { grid-area: hrs; }'
      + '  .bt-row-rate { grid-area: rate; }'
      + '  .bt-row-total { grid-area: rate; }'
      + '  .bt-row-remove { grid-area: x; }'
      + '}';

    // The IIFE wires the form: add row, remove row, live total,
    // submit as JSON. Uses the same JSON.stringify payload shape
    // the v1 textarea did (description, task, hoursX100,
    // rateCentsPerHour, totalCents) so the API contract didn't
    // change — just the UI form. v1 had a single JSON textarea
    // that was unusable for casual users; v2 has one row per
    // line item with add/remove + live totals.
    //
    // v0.7.9: the same IIFE handles both create and edit modes
    // (?new=1 vs ?edit=:id). The form's data-mode + data-template-id
    // attributes tell the script which mode it's in. In edit mode,
    // the row editor pre-builds N rows (one per existing line item)
    // from data-initial-rows, and submit() PATCHes instead of POSTs.
    const popupScript =
      '(function(){'
      + 'var p=document.getElementById("entityPopup_bidTemplate");'
      + 'if(!p)return;'
      // Wire close buttons.
      + 'p.querySelectorAll("[data-entity-popup-close]").forEach(function(el){el.addEventListener("click",function(){window.location.href="/app/prospects/templates";});});'
      // Open the popup immediately if ?new=1 or ?edit=:id is in
      // the URL. v0.7.9: edit also opens the popup.
      + 'var qs=window.location.search;'
      + 'var isCreate=qs.indexOf("new=1")!==-1;'
      + 'var isEdit=qs.indexOf("edit=")!==-1;'
      + 'if(isCreate||isEdit){p.hidden=false;p.setAttribute("aria-hidden","false");document.body.style.overflow="hidden";}'
      // The row editor.
      + 'var rows=document.getElementById("bt-rows");'
      + 'var addBtn=document.getElementById("bt-add-row");'
      + 'var lineCountEl=document.getElementById("bt-lineCount");'
      + 'var totalEl=document.getElementById("bt-total");'
      + 'var hoursEl=document.getElementById("bt-hours");'
      // Build a single row. idx is its 0-based index in the list.
      + 'function buildRow(idx,prefill){'
      + '  prefill=prefill||{desc:"",task:"",hours:"",rate:""};'
      + '  var row=document.createElement("div");'
      + '  row.className="bt-row";'
      + '  row.setAttribute("data-row",String(idx));'
      + '  row.innerHTML='
      + '    \'<div class="bt-row-bt bt-row-desc"><input class="form-input bt-input-desc" type="text" placeholder="e.g. Kitchen" maxlength="200" value="\'+escAttr(prefill.desc)+\'" aria-label="Line \'+(idx+1)+\' description" /></div>\''
      + '    +\'<div class="bt-row-bt bt-row-task"><input class="form-input bt-input-task" type="text" placeholder="e.g. Deep clean" maxlength="200" value="\'+escAttr(prefill.task)+\'" aria-label="Line \'+(idx+1)+\' task" /></div>\''
      + '    +\'<div class="bt-row-bt bt-row-hrs"><input class="form-input bt-input-hrs" type="number" min="0" step="0.25" placeholder="3.5" value="\'+escAttr(prefill.hours)+\'" aria-label="Line \'+(idx+1)+\' hours" /></div>\''
      + '    +\'<div class="bt-row-bt bt-row-rate"><input class="form-input bt-input-rate" type="number" min="0" step="0.01" placeholder="55.00" value="\'+escAttr(prefill.rate)+\'" aria-label="Line \'+(idx+1)+\' rate $/hr" /></div>\''
      + '    +\'<div class="bt-row-total" data-row-total>—</div>\''
      + '    +\'<button type="button" class="bt-row-remove" aria-label="Remove line \'+(idx+1)+\'">×</button>\';'
      + '  rows.appendChild(row);'
      + '  row.querySelector(".bt-row-remove").addEventListener("click",function(){row.remove();renumber();recalc();});'
      + '  row.querySelectorAll("input").forEach(function(inp){inp.addEventListener("input",recalc);});'
      + '  recalc();'
      + '}'
      // Escape a string for safe interpolation into an HTML attribute
      // (double-quoted) value.
      + 'function escAttr(s){return String(s==null?"":s).replace(/&/g,"&amp;").replace(/"/g,"&quot;").replace(/</g,"&lt;").replace(/>/g,"&gt;");}'
      // After add/remove, the aria-labels say "Line N" — re-number
      // so the user sees consistent labels.
      + 'function renumber(){'
      + '  rows.querySelectorAll(".bt-row").forEach(function(r,i){'
      + '    r.setAttribute("data-row",String(i));'
      + '    r.querySelectorAll("input").forEach(function(inp){'
      + '      var lbl=inp.getAttribute("aria-label")||"";'
      + '      inp.setAttribute("aria-label",lbl.replace(/Line \\d+/,"Line "+(i+1)));'
      + '    });'
      + '    var rm=r.querySelector(".bt-row-remove");'
      + '    if(rm)rm.setAttribute("aria-label","Remove line "+(i+1));'
      + '  });'
      + '}'
      // Recalc every row's total + the summary footer.
      + 'function recalc(){'
      + '  var sum=0,hrs=0,count=0;'
      + '  rows.querySelectorAll(".bt-row").forEach(function(r){'
      + '    var h=parseFloat(r.querySelector(".bt-input-hrs").value)||0;'
      + '    var rt=parseFloat(r.querySelector(".bt-input-rate").value)||0;'
      + '    var cents=Math.round(h*rt*100);'
      + '    r.querySelector("[data-row-total]").textContent=cents>0?("$"+((cents/100).toFixed(2))):"—";'
      + '    sum+=cents;'
      + '    hrs+=h;'
      + '    if(r.querySelector(".bt-input-desc").value.trim().length>0)count++;'
      + '  });'
      + '  lineCountEl.textContent=count+" "+(count===1?"line":"lines");'
      + '  totalEl.textContent="$"+(sum/100).toFixed(2);'
      + '  hoursEl.textContent=hrs.toFixed(2)+" hrs";'
      + '}'
      // v0.7.9: read the prefill rows from data-initial-rows (set
      // in edit mode by the server-rendered form HTML). If empty,
      // build a single empty starter row (create mode).
      + 'var initialRows=[];'
      + 'try{initialRows=JSON.parse(rows.getAttribute("data-initial-rows")||"[]");}catch(e){initialRows=[];}'
      + 'if(initialRows.length>0){'
      + '  initialRows.forEach(function(r,i){buildRow(i,{desc:r.desc||"",task:r.task||"",hours:r.hours||"",rate:r.rate||""});});'
      + '}else{'
      + '  buildRow(0,{desc:"",task:"",hours:"",rate:""});'
      + '}'
      // Add row. Default to 1 starter row so the form isn't
      // empty on first paint (create mode).
      + 'addBtn.addEventListener("click",function(){buildRow(rows.children.length);});'
      // Submit: assemble JSON, POST (create) or PATCH (edit),
      // redirect on success. v0.7.9: edit mode reads
      // data-template-id and PATCHes /api/bid-templates/:id
      // instead of POSTing /api/bid-templates.
      + 'var f=p.querySelector("form");'
      + 'var isFormEdit=f.getAttribute("data-mode")==="edit";'
      + 'var formTemplateId=f.getAttribute("data-template-id")||"";'
      + 'f.addEventListener("submit",function(ev){'
      + '  ev.preventDefault();'
      + '  var b=f.querySelector("#bt-submit");'
      + '  var name=f.querySelector("#bt-name").value.trim();'
      + '  if(!name){alert("Please give the template a name.");return;}'
      + '  var lineItems=[];'
      + '  var hadError=false;'
      + '  rows.querySelectorAll(".bt-row").forEach(function(r){'
      + '    var desc=r.querySelector(".bt-input-desc").value.trim();'
      + '    if(!desc)return;'
      + '    var task=r.querySelector(".bt-input-task").value.trim();'
      + '    var h=parseFloat(r.querySelector(".bt-input-hrs").value);'
      + '    var rt=parseFloat(r.querySelector(".bt-input-rate").value);'
      + '    if(isNaN(h)||h<0||isNaN(rt)||rt<0){hadError=true;return;}'
      + '    var hX100=Math.round(h*100);'
      + '    var rateCents=Math.round(rt*100);'
      + '    var totalCents=hX100*rateCents/100;'
      + '    lineItems.push({description:desc,task:task||"",hoursX100:hX100,rateCentsPerHour:rateCents,totalCents:Math.round(totalCents)});'
      + '  });'
      + '  if(hadError){alert("Every line needs valid hours and rate (>=0).");return;}'
      + '  if(lineItems.length===0){alert("Add at least one line item with a description.");return;}'
      + '  if(b){b.disabled=true;b.textContent=isFormEdit?"Saving…":"Creating…";}'
      // The submit URL + method differ between create + edit.
      + '  var url=isFormEdit?("/api/bid-templates/"+encodeURIComponent(formTemplateId)):"/api/bid-templates";'
      + '  var method=isFormEdit?"PATCH":"POST";'
      + '  fetch(url,{method:method,credentials:"include",headers:{"Content-Type":"application/json",Accept:"application/json"},body:JSON.stringify({name:name,lineItems:lineItems})})'
      + '    .then(function(r){if(!r.ok)return r.text().then(function(t){throw new Error(t||("HTTP "+r.status));});return r.json();})'
      + '    .then(function(data){window.location.href="/app/prospects/templates?saved="+encodeURIComponent(name);})'
      + '    .catch(function(e){alert((isFormEdit?"Save":"Create")+" failed: "+(e&&e.message||"unknown"));if(b){b.disabled=false;b.textContent=isFormEdit?"Save changes":"Create template";}});'
      + '});'
      + '})();';

    popupHtml =
      '<div class="entity-popup" id="entityPopup_bidTemplate" data-entity-popup="bidTemplate" data-entity-query-param="new" aria-hidden="true" role="dialog" aria-modal="true" aria-labelledby="entityPopup_bidTemplateTitle" hidden>'
      + '<div class="entity-popup-backdrop" data-entity-popup-close></div>'
      + '<div class="entity-popup-card">'
      + '<div class="entity-popup-head">'
      + '<div class="entity-popup-name"><h2 id="entityPopup_bidTemplateTitle">' + (showEdit ? 'Edit bid template' : 'New bid template') + '</h2></div>'
      + '<button type="button" class="entity-popup-close" aria-label="Close" data-entity-popup-close>×</button>'
      + '</div>'
      + '<div class="entity-popup-body" data-entity-popup-body="create">' + buildCreateBody({ mode: showEdit ? 'edit' : 'create', template: editTemplate }) + '</div>'
      + '</div>'
      + '</div>'
      + '<style>' + popupCss + '</style>'
      + '<script>' + popupScript + '</script>';
  }

  const body = buildPageBody({
    rowsCount: rows.length,
    listHtml,
    stylesHtml,
  }) + popupHtml + buildListScript();

  return c.html(
    renderShell({
      title: 'Bid Templates · ' + activeOrg.name,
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

export default appProspectsTemplates;
