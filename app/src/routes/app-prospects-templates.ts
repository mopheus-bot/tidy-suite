/**
 * /app/prospects/templates — V3 Prospects > Bid Templates.
 *
 * Per IA-V3.md §3.2 + §9.5 PR-E (2026-08-14): the V3 surfaces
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

const appProspectsTemplates = new Hono<{
  Bindings: Env;
  Variables: { user: SessionUser | null };
}>();

// IA-V3 PR-B (2026-08-14): sub-app middleware scoped to `/` (not
// `*`) so V3 sub-paths under this surface fall through to the
// parent's notFound handler. See IA-V3.md §14.3 for the rationale.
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

type LineItem = { description?: unknown; task?: unknown; hoursX100?: unknown };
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
    return '<li class="bid-template-item">'
      + '<a class="bid-template-row" href="#" aria-label="Open ' + escape(r.name) + '">'
      + '<div class="bid-template-body">'
      + '<div class="bid-template-name">' + escape(r.name) + '</div>'
      + '<div class="bid-template-meta">' + pill + ' <span class="bid-template-updated" title="' + escape(String(updatedAt)) + '">Updated ' + escape(formatRelativeDate(updatedAt)) + '</span></div>'
      + '</div>'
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
    + '.bid-template-row { display: block; padding: 14px 12px; text-decoration: none; color: var(--ink); transition: background 150ms ease; }'
    + '.bid-template-row:hover { background: rgba(102, 51, 153, 0.04); }'
    + '.bid-template-name { font-family: ui-monospace, "JetBrains Mono", monospace; font-size: 14px; font-weight: 600; color: var(--ink); margin-bottom: 4px; }'
    + '.bid-template-meta { display: flex; align-items: center; gap: 10px; font-size: 12px; color: rgba(0, 0, 0, 0.55); }'
    + '.bid-template-pill { display: inline-block; font-family: ui-monospace, "JetBrains Mono", monospace; font-size: 10px; font-weight: 600; letter-spacing: 0.10em; text-transform: uppercase; padding: 2px 8px; border-radius: 999px; background: color-mix(in srgb, var(--primary, #663399) 12%, transparent); color: var(--primary, #663399); }'
    + '.bid-template-updated { color: rgba(0, 0, 0, 0.45); }'
    + '</style>';
}

function buildCreateBody(): string {
  return '<form class="entity-popup-create-form" id="bid-template-create-form" data-entity-popup-form>'
    + '<div class="form-section">'
    + '<label class="form-label" for="bt-name">Name</label>'
    + '<input class="form-input" id="bt-name" name="name" required maxlength="120" placeholder="e.g. 3-bed deep clean" />'
    + '</div>'
    + '<div class="form-section">'
    + '<label class="form-label" for="bt-lineItems">Line items (JSON)</label>'
    + '<textarea class="form-textarea" id="bt-lineItems" name="lineItems" required rows="10" placeholder=\'[{"description":"Kitchen","task":"Deep clean","hoursX100":300,"rateCentsPerHour":5500,"totalCents":16500}]\'></textarea>'
    + '<p class="form-hint">Each line: <code>{description, task, hoursX100, rateCentsPerHour, totalCents}</code>. hoursX100 is hours × 100 (e.g. 3.5h = 350).</p>'
    + '</div>'
    + '<div class="form-footer">'
    + '<div class="form-footer-right">'
    + '<button type="button" class="btn btn-ghost" data-entity-popup-close>Cancel</button>'
    + '<button type="submit" class="btn btn-primary" id="bt-submit">Create template</button>'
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
          + '<div class="cream-card" style="padding:32px;text-align:center;">'
          + '<h2 style="margin:0 0 8px;font-size:22px;">Bid templates are a Solo feature</h2>'
          + '<p style="margin:0 0 20px;color:rgba(0,0,0,0.65);">Upgrade to Solo to save and reuse bid templates — your most common room + task + rate combinations, ready to drop into a new bid.</p>'
          + '<a class="btn btn-cta" href="/app/billing" style="display:inline-block;text-decoration:none;">View plans</a>'
          + '</div></div>',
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

  // Build the create popup (only when ?new=1 is in the URL).
  const showCreate = c.req.query('new') === '1';
  let popupHtml = '';
  if (showCreate) {
    // Inline the entity-popup infra — just the dialog wrapper + the form.
    popupHtml = '<div class="entity-popup" id="entityPopup_bidTemplate" data-entity-popup="bidTemplate" data-entity-query-param="new" aria-hidden="true" role="dialog" aria-modal="true" aria-labelledby="entityPopup_bidTemplateTitle" hidden>'
      + '<div class="entity-popup-backdrop" data-entity-popup-close></div>'
      + '<div class="entity-popup-card">'
      + '<div class="entity-popup-head">'
      + '<div class="entity-popup-name"><h2 id="entityPopup_bidTemplateTitle">New bid template</h2></div>'
      + '<button type="button" class="entity-popup-close" aria-label="Close" data-entity-popup-close>×</button>'
      + '</div>'
      + '<div class="entity-popup-body" data-entity-popup-body="create">' + buildCreateBody() + '</div>'
      + '</div>'
      + '</div>'
      + '<style>.entity-popup { position: fixed; inset: 0; z-index: 2000; display: flex; align-items: center; justify-content: center; }'
      + '.entity-popup[aria-hidden="false"] { display: flex; }'
      + '.entity-popup-backdrop { position: absolute; inset: 0; background: rgba(0, 0, 0, 0.7); backdrop-filter: blur(8px); }'
      + '.entity-popup-card { position: relative; max-width: 640px; width: calc(100vw - 48px); max-height: calc(100vh - 48px); overflow: auto; background: var(--cream-1, #F5EFE6); color: var(--ink, #241538); border: 1px solid #d4af37; border-radius: 20px; padding: 28px 32px; }'
      + '.entity-popup-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; margin-bottom: 16px; padding-bottom: 12px; border-bottom: 1px solid rgba(0, 0, 0, 0.08); }'
      + '.entity-popup-name h2 { margin: 0; font-size: 18px; font-weight: 600; font-family: "Fraunces", Georgia, serif; }'
      + '.entity-popup-close { background: transparent; border: 0; font-size: 24px; line-height: 1; cursor: pointer; color: var(--ink); padding: 4px 8px; border-radius: 6px; }'
      + '.entity-popup-close:hover { background: rgba(0, 0, 0, 0.06); }'
      + '.form-section { margin-bottom: 16px; }'
      + '.form-label { display: block; font-size: 13px; font-weight: 500; color: var(--ink); margin-bottom: 6px; }'
      + '.form-input, .form-textarea { width: 100%; padding: 8px 12px; border: 1px solid rgba(0, 0, 0, 0.18); border-radius: 8px; font-family: inherit; font-size: 14px; background: rgba(255, 255, 255, 0.6); box-sizing: border-box; }'
      + '.form-textarea { font-family: ui-monospace, "JetBrains Mono", monospace; font-size: 12px; resize: vertical; }'
      + '.form-hint { font-size: 11px; color: rgba(0, 0, 0, 0.55); margin: 4px 0 0; }'
      + '.form-footer { display: flex; justify-content: flex-end; gap: 8px; margin-top: 20px; padding-top: 16px; border-top: 1px solid rgba(0, 0, 0, 0.08); }'
      + '</style>'
      + '<script>(function(){var p=document.getElementById("entityPopup_bidTemplate");if(!p)return;var f=p.querySelector("form");f&&f.addEventListener("submit",function(ev){ev.preventDefault();var b=f.querySelector("#bt-submit");if(b){b.disabled=true;b.textContent="Creating…";}var fd=new FormData(f);var body={};fd.forEach(function(v,k){if(typeof v==="string")body[k]=v;});try{body.lineItems=JSON.parse(body.lineItems);}catch(e){alert("Line items must be valid JSON");if(b){b.disabled=false;b.textContent="Create template";}return;}fetch("/api/bid-templates",{method:"POST",credentials:"include",headers:{"Content-Type":"application/json",Accept:"application/json"},body:JSON.stringify(body)}).then(function(r){if(!r.ok)return r.text().then(function(t){throw new Error(t||("HTTP "+r.status));});return r.json();}).then(function(data){window.location.href="/app/prospects/templates";}).catch(function(e){alert("Create failed: "+(e&&e.message||"unknown"));if(b){b.disabled=false;b.textContent="Create template";}});});p.querySelectorAll("[data-entity-popup-close]").forEach(function(el){el.addEventListener("click",function(){window.location.href="/app/prospects/templates";});});if(window.location.search.indexOf("new=1")!==-1){p.hidden=false;p.setAttribute("aria-hidden","false");document.body.style.overflow="hidden";}})();</script>';
  }

  const body = buildPageBody({
    rowsCount: rows.length,
    listHtml,
    stylesHtml,
  }) + popupHtml;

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
