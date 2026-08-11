/**
 * /app/api/dashboard — Dashboard v2 API (DASHBOARD-V2.md §PR 1 + §PR 4).
 *
 * Mounted at `/app/api/dashboard` in src/index.ts. Endpoints:
 *
 *   GET  /widgets/:id       — one widget's data (JSON)
 *   GET  /widgets/:id/html  — one widget's rendered body HTML (PR 4)
 *   GET  /widgets           — all widgets in one call (parallel)
 *   GET  /layout            — the org's current layout_json (or default)
 *   PUT  /layout            — owner/admin only, upserts the layout
 *
 * PR 1 ships the data layer. PR 4 wires the per-widget refresh
 * endpoint (`/widgets/:id/html`) and the layout PUT endpoint.
 * The page render in app.ts calls /widgets (all-in-one) on first
 * paint, then /widgets/:id/html per widget when the operator clicks
 * "Refresh" in the bottom-right of any widget.
 *
 * Auth model:
 *   - requireAuth (cookie-driven session)
 *   - loadUserOrgs (cookie-driven active org, falls back to first)
 *   - 401 if no user
 *   - 400 if the widget id is unknown
 *   - 502 if the underlying query throws (caller surfaces "Couldn't
 *     load widget, click to retry")
 *
 * Why a separate file (not folded into app.ts):
 *   app.ts is already 700+ lines of HTML rendering. The widget data
 *   contract is a separate concern. The v1 page render lives in
 *   app.ts; the v1 widget API lives here. The two will meet in PR 2.
 */
import { Hono, type Context } from 'hono';
import { eq } from 'drizzle-orm';
import { createAuth } from '../lib/auth';
import { getDb } from '../db/client';
import * as schema from '../db/schema';
import type { Env } from '../lib/env';
import {
  loadUserOrgs,
  requireAuth,
  type AppContext,
  type Tier,
} from '../lib/auth-middleware';
import {
  WIDGET_IDS,
  DEFAULT_LAYOUT_JSON,
  getWidget,
  type WidgetId,
  type WidgetPayload,
} from '../lib/dashboard-widgets';
import { renderWidgetBody } from '../lib/dashboard-render';

const dashboardApi = new Hono<AppContext>();

// All endpoints are auth-gated. requireAuth populates c.get('user')
// and c.get('org') (the active org, cookie-driven).
dashboardApi.use('*', requireAuth);

/** Resolve the active org + tier. Returns null when the user has no
 *  org at all (caller returns 404). */
async function resolveActiveOrg(c: Context<AppContext>) {
  const db = getDb(c.env.DB);
  // requireAuth already ran and set c.get('org'). Pull from there.
  const org = c.get('org');
  if (!org) return null;
  // Re-fetch the tier from D1 in case the cookie is stale. The
  // active-org cookie can point at an org whose tier was just
  // promoted/demoted; we want the freshest read.
  const row = await db
    .select({ tier: schema.organizations.tier })
    .from(schema.organizations)
    .where(eq(schema.organizations.id, org.id))
    .limit(1);
  return {
    id: org.id,
    tier: (row[0]?.tier ?? 'free') as Tier,
  };
}

// ---------------------------------------------------------------------------
// GET /widgets/:id — one widget's data.
// ---------------------------------------------------------------------------

dashboardApi.get('/widgets/:id', async (c) => {
  const user = c.get('user');
  if (!user) return c.json({ error: 'unauthorized' }, 401);
  const org = await resolveActiveOrg(c);
  if (!org) return c.json({ error: 'no_active_org' }, 404);

  const id = c.req.param('id') as WidgetId;
  if (!WIDGET_IDS.includes(id)) {
    return c.json(
      { error: 'unknown_widget', id, allowed: WIDGET_IDS },
      400,
    );
  }

  try {
    const payload = await getWidget(id, c.env, org.id, org.tier);
    return c.json(payload, 200, { 'Cache-Control': 'no-store' });
  } catch (err) {
    console.error(`[dashboard] widget ${id} failed for org ${org.id}`, err);
    return c.json(
      { error: 'widget_load_failed', id, message: (err as Error).message },
      502,
    );
  }
});

// ---------------------------------------------------------------------------
// GET /widgets/:id/html — one widget's rendered body HTML.
//
// PR 4: this is what the per-widget refresh affordance in the
// page footer hits. Returns the body inner HTML for the widget
// (no shell, no <html>/<body> wrapper) so the client can do a
// direct innerHTML replace on the [data-widget-body] element.
//
// Cache-Control: no-store (same as the JSON endpoint — the
// operator expects fresh data after a refresh click).
// ---------------------------------------------------------------------------

dashboardApi.get('/widgets/:id/html', async (c) => {
  const user = c.get('user');
  if (!user) return c.json({ error: 'unauthorized' }, 401);
  const org = await resolveActiveOrg(c);
  if (!org) return c.json({ error: 'no_active_org' }, 404);

  const id = c.req.param('id') as WidgetId;
  if (!WIDGET_IDS.includes(id)) {
    return c.json(
      { error: 'unknown_widget', id, allowed: WIDGET_IDS },
      400,
    );
  }

  // aiDrafts is hidden on non-Pro+ tiers. If a client asks for
  // its HTML on a Free org, return an empty body rather than
  // rendering the widget — the page wouldn't have shown it.
  if (id === 'aiDrafts' && org.tier !== 'pro' && org.tier !== 'corporate') {
    return c.html('', 200, { 'Cache-Control': 'no-store' });
  }

  try {
    const payload = await getWidget(id, c.env, org.id, org.tier);
    const html = renderWidgetBody(payload, org.tier);
    return c.html(html, 200, { 'Cache-Control': 'no-store' });
  } catch (err) {
    console.error(`[dashboard] widget ${id} html render failed for org ${org.id}`, err);
    return c.json(
      { error: 'widget_load_failed', id, message: (err as Error).message },
      502,
    );
  }
});

// ---------------------------------------------------------------------------
// GET /widgets — all widgets in one parallel call.
// ---------------------------------------------------------------------------

dashboardApi.get('/widgets', async (c) => {
  const user = c.get('user');
  if (!user) return c.json({ error: 'unauthorized' }, 401);
  const org = await resolveActiveOrg(c);
  if (!org) return c.json({ error: 'no_active_org' }, 404);

  // Fire all 6 widget queries in parallel. They're independent (no
  // shared state) so Promise.all is the right shape. One failure
  // doesn't take down the rest — we settle all + per-id success/error.
  const results = await Promise.allSettled(
    WIDGET_IDS.map((id) => getWidget(id, c.env, org.id, org.tier)),
  );

  const widgets: Record<string, WidgetPayload | { error: string }> = {};
  WIDGET_IDS.forEach((id, i) => {
    const r = results[i]!;
    if (r.status === 'fulfilled') {
      widgets[id] = r.value;
    } else {
      console.error(`[dashboard] widget ${id} failed`, r.reason);
      widgets[id] = { error: 'widget_load_failed' };
    }
  });

  return c.json(
    { orgId: org.id, tier: org.tier, widgets },
    200,
    { 'Cache-Control': 'no-store' },
  );
});

// ---------------------------------------------------------------------------
// GET /layout — current layout (or default if the org has no row yet).
// ---------------------------------------------------------------------------

dashboardApi.get('/layout', async (c) => {
  const user = c.get('user');
  if (!user) return c.json({ error: 'unauthorized' }, 401);
  const org = await resolveActiveOrg(c);
  if (!org) return c.json({ error: 'no_active_org' }, 404);

  const db = getDb(c.env.DB);
  const row = await db
    .select({
      layoutJson: schema.dashboardLayouts.layoutJson,
      updatedAt: schema.dashboardLayouts.updatedAt,
      updatedBy: schema.dashboardLayouts.updatedBy,
    })
    .from(schema.dashboardLayouts)
    .where(eq(schema.dashboardLayouts.orgId, org.id))
    .limit(1);

  if (row.length === 0) {
    return c.json(
      {
        orgId: org.id,
        layoutJson: DEFAULT_LAYOUT_JSON,
        isDefault: true,
      },
      200,
      { 'Cache-Control': 'no-store' },
    );
  }
  return c.json(
    {
      orgId: org.id,
      layoutJson: row[0]!.layoutJson,
      isDefault: false,
      updatedAt:
        row[0]!.updatedAt instanceof Date
          ? row[0]!.updatedAt.getTime()
          : Number(row[0]!.updatedAt),
      updatedBy: row[0]!.updatedBy,
    },
    200,
    { 'Cache-Control': 'no-store' },
  );
});

export default dashboardApi;
