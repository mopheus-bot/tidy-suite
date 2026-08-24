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
import { eq, sql } from 'drizzle-orm';
import { createAuth } from '../lib/auth';
import { getDb } from '../db/client';
import * as schema from '../db/schema';
import type { Env } from '../lib/env';
import {
  hasRoleAtLeast,
  loadUserOrgs,
  requireAuth,
  type AppContext,
  type Tier,
} from '../lib/auth-middleware';
// v2 M2+ H0 (RBAC refactor, 2026-08-15) — capability-based
// check for the admin-only dashboard widgets. See
// CAPABILITY_MATRIX in app/src/lib/permissions.ts.
import { can } from '../lib/permissions';
import {
  WIDGET_IDS,
  DEFAULT_LAYOUT_JSON,
  getWidget,
  getGlobalSearchResults,
  enrichWidgetExpanded,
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

  // Phase B v2 — data-density hints. The client passes the
  // widget's current data-widget-size (3, 6, 9, or 12) and
  // data-widget-height (short, medium, or tall) as query
  // params, and the renderer picks compact / normal / expanded
  // data accordingly. This is how the widget "auto-updates as
  // soon as it can fit when resizing" — the user resizes, the
  // JS refetches this endpoint with the new params, the
  // body inner HTML is replaced with the new data. No
  // overflow / scrollbar — the widget body always fits.
  //
  // Phase B v2 polish: 4 sizes instead of 3. The 9-col size
  // gives finer control for widgets in the middle row (e.g.,
  // an "invoices + activity" combo) without forcing the user
  // to commit to the full 12-col width.
  const sizeParam = parseInt(c.req.query('size') || '6', 10);
  const size: 3 | 6 | 9 | 12 =
    sizeParam === 3 || sizeParam === 6 || sizeParam === 9 || sizeParam === 12
      ? sizeParam
      : 6;
  const heightParam = c.req.query('height') || 'medium';
  const height: 'short' | 'medium' | 'tall' =
    heightParam === 'short' || heightParam === 'medium' || heightParam === 'tall' ? heightParam : 'medium';

  try {
    const payload = await getWidget(id, c.env, org.id, org.tier);
    // DASHBOARD-WIDGET-DENSITY-V1.md §P1 — at size >= 9, enrich
    // the payload with the expanded-tier data (sparkline series,
    // aging buckets, conversion rates, etc.). The base fetcher
    // is unchanged; the enrichment is a no-op for size < 9 so
    // the common size-6 path pays zero extra cost.
    await enrichWidgetExpanded(payload, c.env, org.id, size);
    const html = renderWidgetBody(payload, org.tier, { size, height });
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

// ---------------------------------------------------------------------------
// PUT /layout — owner/admin only, upserts the layout_json row.
//
// PR 4b. The v1 layout shape is documented in DASHBOARD-V2.md §"Data
// model — dashboard_layouts table". v1 honors only `hiddenWidgets[]`;
// the `widgets` array (size/position) is captured in the row but
// the render still uses the hardcoded v1 layout. v2 reads/writes
// both. Forward-compatible persistence — refuse the request only
// if the shape is malformed or contains unknown widget ids.
// ---------------------------------------------------------------------------

/** The v1 layout shape. `widgets` is captured for v2 but the v1
 *  render only honors `hiddenWidgets`. Future v2: also use
 *  `widgets[].size` + `widgets[].position` to drive re-ordering. */
export type LayoutShape = {
  widgets: Array<{ id: string; size: 3 | 6 | 9 | 12; position: number }>;
  hiddenWidgets: string[];
};

/** Validate a parsed JSON body. Returns a typed LayoutShape on
 *  success, or an error string the caller can return as 400.
 *  Exported for unit testing — the route handler is the only
 *  caller in production. */
export function validateLayoutShape(input: unknown):
  | { ok: true; layout: LayoutShape }
  | { ok: false; error: string } {
  if (!input || typeof input !== 'object') {
    return { ok: false, error: 'layout must be a JSON object' };
  }
  const obj = input as Record<string, unknown>;
  if (!Array.isArray(obj.widgets)) {
    return { ok: false, error: 'layout.widgets must be an array' };
  }
  if (!Array.isArray(obj.hiddenWidgets)) {
    return { ok: false, error: 'layout.hiddenWidgets must be an array' };
  }
  // Validate every widget id. We don't reject sizes outside {3,6,12}
  // or negative positions — v1 doesn't apply them, and a future
  // editor might. Just check ids.
  for (const w of obj.widgets) {
    if (!w || typeof w !== 'object') {
      return { ok: false, error: 'layout.widgets[] must be objects' };
    }
    const id = (w as Record<string, unknown>).id;
    if (typeof id !== 'string' || !(WIDGET_IDS as readonly string[]).includes(id)) {
      return { ok: false, error: `layout.widgets[].id unknown: ${String(id)}` };
    }
  }
  for (const id of obj.hiddenWidgets) {
    if (typeof id !== 'string' || !(WIDGET_IDS as readonly string[]).includes(id)) {
      return { ok: false, error: `layout.hiddenWidgets[] unknown: ${String(id)}` };
    }
  }
  return {
    ok: true,
    layout: {
      widgets: obj.widgets as LayoutShape['widgets'],
      hiddenWidgets: obj.hiddenWidgets as string[],
    },
  };
}

// ---------------------------------------------------------------------------
// Phase B v2 — GET /search?q=...
//
// Org-wide search across customers, prospects, bids, and
// invoices. Powers the global-search dashboard widget. The
// client-side JS debounces input + calls this endpoint. Returns
// at most 5 hits per entity kind (so 20 total max) — enough to
// fill the dropdown without flooding it. Empty query → empty
// hits. Query < 2 chars → empty hits (don't LIKE on 1 char).
// ---------------------------------------------------------------------------

dashboardApi.get('/search', async (c) => {
  const user = c.get('user');
  if (!user) return c.json({ error: 'unauthorized' }, 401);
  const org = await resolveActiveOrg(c);
  if (!org) return c.json({ error: 'no_active_org' }, 404);
  const q = c.req.query('q') || '';
  const limit = Math.min(parseInt(c.req.query('limit') || '5', 10) || 5, 10);
  try {
    const hits = await getGlobalSearchResults(c.env, org.id, q, limit);
    return c.json({ q, hits }, 200, { 'Cache-Control': 'no-store' });
  } catch (err) {
    console.error('[dashboard] search failed for org', org.id, err);
    return c.json(
      { error: 'search_failed', message: (err as Error).message },
      502,
    );
  }
});

// IA-V3 PR-G (2026-08-14): GET /notifications
//
// Powers the topbar bell drawer. Returns the last 20 derived
// events for the active org, sorted by timestamp desc. The
// events are NOT stored rows — they're computed on-the-fly
// from the underlying tables (bids, invoices, customers,
// members). See src/lib/notifications.ts for the source
// mapping + the v1.1 follow-ups.
//
// v1 scope: bid_signed, invoice_paid, customer_converted,
// team_invite_accepted. v1.1 will add bid_viewed,
// invoice_overdue, schedule_reminder, chat_session_ended.
dashboardApi.get('/notifications', async (c) => {
  const user = c.get('user');
  if (!user) return c.json({ error: 'unauthorized' }, 401);
  const org = await resolveActiveOrg(c);
  if (!org) return c.json({ error: 'no_active_org' }, 404);
  const limit = Math.min(parseInt(c.req.query('limit') || '20', 10) || 20, 20);
  try {
    // v2 M2+ H9.1 (2026-08-18) — the IA-V3 PR-G derived events
    // system moved to `lib/notifications-inbox.ts` to make
    // room for the H9.1 stored notifications inbox
    // (`lib/notifications.ts`). The H9.3 bell icon (a future
    // slice) will replace this PR-G surface with the new
    // H9.1 stored notifications. Until then, the existing
    // PR-G bell drawer keeps reading from the derived
    // events.
    const { getRecentNotifications } = await import('../lib/notifications-inbox');
    const items = await getRecentNotifications(c.env, org.id, limit);
    return c.json({ items }, 200, { 'Cache-Control': 'no-store' });
  } catch (err) {
    console.error('[dashboard] notifications failed for org', org.id, err);
    return c.json(
      { error: 'notifications_failed', message: (err as Error).message },
      502,
    );
  }
});

dashboardApi.put('/layout', async (c) => {
  const user = c.get('user');
  if (!user) return c.json({ error: 'unauthorized' }, 401);
  const org = await resolveActiveOrg(c);
  if (!org) return c.json({ error: 'no_active_org' }, 404);

  // Role gate. Only owner + admin can edit the layout; member is
  // read-only per the spec. v2 M2+ H0: use 'activity.read' as the
  // forward-compat capability (when the activity page ships in H3,
  // it'll use the same gate — owner+admin only). The role lives
  // on the ActiveOrg, not the SessionUser.
  const orgRecord = c.get('org');
  if (!orgRecord || !can(orgRecord.role, 'activity.read')) {
    return c.json({ error: 'forbidden', reason: 'owner_or_admin_required' }, 403);
  }

  // Parse + validate. We accept the full v1 shape (widgets + hidden)
  // but only the `hiddenWidgets` part is applied to the render in v1.
  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: 'invalid_json' }, 400);
  }
  const result = validateLayoutShape(body);
  if (!result.ok) {
    return c.json({ error: 'invalid_layout_shape', reason: result.error }, 400);
  }
  const layout = result.layout;
  const layoutJson = JSON.stringify(layout);

  // Upsert. The `org_id` primary key gives us free conflict
  // resolution: if the org has a row, update it; if not, insert.
  const now = sql`(unixepoch() * 1000)`;
  await getDb(c.env.DB)
    .insert(schema.dashboardLayouts)
    .values({
      orgId: org.id,
      layoutJson,
      updatedBy: user.id,
      updatedAt: now,
      createdAt: now,
    })
    .onConflictDoUpdate({
      target: schema.dashboardLayouts.orgId,
      set: { layoutJson, updatedBy: user.id, updatedAt: now },
    });

  return c.json(
    { orgId: org.id, layoutJson, updatedBy: user.id },
    200,
    { 'Cache-Control': 'no-store' },
  );
});

export default dashboardApi;
