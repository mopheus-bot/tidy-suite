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
import { asc } from 'drizzle-orm';
import { getDb } from '../db/client';
import { safeJson } from '../lib/safe-json';
import * as schema from '../db/schema';
import type { Env } from '../lib/env';
import { loadUserOrgs, getTrialState } from '../lib/auth-middleware';
import { escape, renderShell, type SessionUser } from '../lib/page';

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
  segment: string;
  label: string;
  description: string | null;
  appliesTo: 'commercial' | 'residential' | 'both';
  // `areaDefaults` is a TEXT column in D1 (notNull) — but the
  // Drizzle schema types it as `unknown` (JSON-encoded text).
  // The actual read is always a string; cast on entry.
  areaDefaults: string;
  hint: string | null;
};

type ViewModel = {
  segment: string;
  label: string;
  description: string;
  appliesTo: 'commercial' | 'residential' | 'both';
  appliesToLabel: string;
  hint: string;
  areas: AreaDefault[];
  areaSummary: string;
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
    segment: t.segment,
    label: t.label,
    description: t.description ?? '',
    appliesTo: t.appliesTo,
    appliesToLabel,
    hint: t.hint ?? '',
    areas: sorted,
    areaSummary,
  };
}

function buildTemplateCard(vm: ViewModel): string {
  const segmentId = 'bldgtpl-' + escape(vm.segment);
  const areaList = vm.areas.length === 0
    ? '<div class="bldgtpl-areas-empty">No area defaults — this template starts blank.</div>'
    : '<ul class="bldgtpl-areas">' + vm.areas.map((a) => {
        const pct = typeof a.pct === 'number' ? a.pct + '%' : '—';
        const task = a.task ? ' <span class="bldgtpl-task">' + escape(a.task) + '</span>' : '';
        return '<li class="bldgtpl-area"><span class="bldgtpl-area-name">' + escape(a.name) + '</span>'
          + '<span class="bldgtpl-area-pct">' + pct + '</span>' + task + '</li>';
      }).join('') + '</ul>';
  return '<article class="bldgtpl-card" id="' + segmentId + '" data-segment="' + escape(vm.segment) + '">'
    + '<header class="bldgtpl-head">'
    + '<div class="bldgtpl-head-left">'
    + '<span class="bldgtpl-eyebrow">' + escape(vm.appliesToLabel) + '</span>'
    + '<h3 class="bldgtpl-title">' + escape(vm.label) + '</h3>'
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

function buildPageBody(opts: { rowsCount: number; cardsHtml: string; stylesHtml: string }): string {
  const { rowsCount, cardsHtml, stylesHtml } = opts;
  const pageSub = rowsCount === 0
    ? 'The building-template library is empty. Ask the Tidy team to run the seed script.'
    : rowsCount + ' ' + (rowsCount === 1 ? 'segment' : 'segments') + ' · used as area defaults when you create a building. Read-only.';
  return '<div class="shell">'
    + '<div class="page-head">'
    + '<div>'
    + '<span class="eyebrow">Customers</span>'
    + '<h1 style="margin-top:8px;">Building Templates</h1>'
    + '<p class="page-sub">' + escape(pageSub) + '</p>'
    + '</div>'
    + '<div class="action-bar">'
    + '<a class="btn" href="/app/customers/list?new=1" data-entity-new="customer">+ New customer</a>'
    + '</div>'
    + '</div>'
    + '<div class="bldgtpl-grid" style="margin-top:24px;">' + cardsHtml + '</div>'
    + '</div>'
    + stylesHtml;
}

function buildStyles(): string {
  return '<style>'
    + '.bldgtpl-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(320px, 1fr)); gap: 16px; }'
    + '.bldgtpl-card { background: var(--cream-1, #F5EFE6); border: 1px solid rgba(0, 0, 0, 0.08); border-radius: 12px; padding: 20px 22px; box-shadow: 0 1px 2px rgba(0, 0, 0, 0.04); display: flex; flex-direction: column; gap: 14px; }'
    + '.bldgtpl-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; }'
    + '.bldgtpl-head-left { min-width: 0; }'
    + '.bldgtpl-eyebrow { display: inline-block; font-family: ui-monospace, "JetBrains Mono", monospace; font-size: 10px; font-weight: 600; letter-spacing: 0.12em; text-transform: uppercase; color: var(--primary, #663399); margin-bottom: 4px; }'
    + '.bldgtpl-title { margin: 0; font-family: "Fraunces", Georgia, serif; font-size: 20px; font-weight: 600; color: var(--ink, #241538); line-height: 1.2; }'
    + '.bldgtpl-segment-pill { display: inline-block; flex-shrink: 0; font-family: ui-monospace, "JetBrains Mono", monospace; font-size: 10px; font-weight: 600; padding: 3px 8px; border-radius: 999px; background: rgba(0, 0, 0, 0.06); color: rgba(0, 0, 0, 0.55); }'
    + '.bldgtpl-desc { margin: 0; font-size: 13px; line-height: 1.5; color: rgba(0, 0, 0, 0.7); }'
    + '.bldgtpl-areas-wrap { background: rgba(255, 255, 255, 0.55); border: 1px solid rgba(0, 0, 0, 0.06); border-radius: 8px; padding: 12px 14px; }'
    + '.bldgtpl-areas-label { font-family: ui-monospace, "JetBrains Mono", monospace; font-size: 10px; font-weight: 600; letter-spacing: 0.12em; text-transform: uppercase; color: rgba(0, 0, 0, 0.55); margin-bottom: 8px; }'
    + '.bldgtpl-areas { list-style: none; padding: 0; margin: 0 0 8px; display: flex; flex-direction: column; gap: 4px; }'
    + '.bldgtpl-area { display: flex; align-items: center; gap: 10px; font-size: 13px; color: var(--ink, #241538); padding: 4px 0; border-bottom: 1px solid rgba(0, 0, 0, 0.04); }'
    + '.bldgtpl-area:last-child { border-bottom: 0; }'
    + '.bldgtpl-area-name { flex: 1; font-weight: 500; }'
    + '.bldgtpl-area-pct { font-family: ui-monospace, "JetBrains Mono", monospace; font-size: 11px; font-weight: 600; color: var(--primary, #663399); padding: 2px 8px; background: color-mix(in srgb, var(--primary, #663399) 10%, transparent); border-radius: 999px; }'
    + '.bldgtpl-task { font-size: 11px; color: rgba(0, 0, 0, 0.5); font-style: italic; }'
    + '.bldgtpl-areas-empty { font-size: 12px; color: rgba(0, 0, 0, 0.45); font-style: italic; margin-bottom: 8px; }'
    + '.bldgtpl-areas-summary { font-size: 11px; color: rgba(0, 0, 0, 0.5); font-family: ui-monospace, "JetBrains Mono", monospace; padding-top: 6px; border-top: 1px solid rgba(0, 0, 0, 0.04); }'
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

  // Building templates are global seed data, NOT per-org. No tier
  // gate (the user can't edit them — read-only). Anyone signed in
  // can browse.
  const rows = await db
    .select({
      segment: schema.buildingTemplates.segment,
      label: schema.buildingTemplates.label,
      description: schema.buildingTemplates.description,
      appliesTo: schema.buildingTemplates.appliesTo,
      areaDefaults: schema.buildingTemplates.areaDefaults,
      hint: schema.buildingTemplates.hint,
    })
    .from(schema.buildingTemplates)
    .orderBy(asc(schema.buildingTemplates.label));

  const vms = (rows as TemplateRow[]).map(toViewModel);
  const cardsHtml = vms.length === 0
    ? '<div class="cream-card" style="grid-column: 1 / -1; padding: 32px; text-align: center;">'
      + '<h2 style="margin:0 0 8px;font-size:20px;">No building templates yet</h2>'
      + '<p style="margin:0;color:rgba(0,0,0,0.65);">The seed script hasn&rsquo;t run on this database. Ask the Tidy team to seed the building template library.</p>'
      + '</div>'
    : vms.map(buildTemplateCard).join('');

  const body = buildPageBody({
    rowsCount: vms.length,
    cardsHtml,
    stylesHtml: buildStyles(),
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
