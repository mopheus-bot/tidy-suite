/**
 * /api/building-templates — Building-layout templates.
 *
 * Templates come in two flavors (v0.7.7, migration 0035):
 *   1. **Global** — seed data from the Tidy team (org_id IS NULL).
 *      Read-only for operators. Every org sees them.
 *   2. **Per-org** — operator customizations (org_id = activeOrg.id).
 *      Created via POST. Only the owning org sees them.
 *
 * The bid builder uses this list to:
 *   - Show a "Type" dropdown on the building create/edit form
 *   - Show a "Use template" prompt in the bid form when a building
 *     has no areas and `template_segment` is set
 *
 * GET returns: globals + the active org's per-org customs. The
 * client picks the right row when applying a template (per-org
 * first, then global — see app/src/routes/app-customers-building-templates.ts).
 *
 * POST creates a per-org template (org_id = activeOrg.id). Globals
 * are seed-only; operators can't create them via the API. An
 * operator customizing an existing global segment just creates a
 * per-org row with the same segment — the partial unique index
 * `building_templates_org_segment_uq` allows it.
 *
 * Auth:
 *   - GET: open to any signed-in user.
 *   - POST: owner role on the active org (same gate as the
 *     org-settings "billing email FROM" field).
 *
 * Migration 0035 (2026-08-14) — added the org_id column + the
 * synthetic `id` PK + the two partial unique indexes. The previous
 * POST behavior (create a GLOBAL template, visible to every org)
 * is intentionally not preserved. The tidy-test-account owner has
 * previously created test globals via the API — those stay in
 * the DB and remain visible to all orgs as before. New POSTs
 * are per-org by default.
 */
import { Hono } from 'hono';
import { and, asc, eq, isNull, or } from 'drizzle-orm';
import { getDb } from '../db/client';
import { createAuth } from '../lib/auth';
import { generateId, loadUserOrgs } from '../lib/auth-middleware';
// v2 M2+ H0 (RBAC refactor, 2026-08-15) — building templates are
// part of customer ops. The capability is 'customers.update'. The
// previous hasRoleAtLeast('owner') check was over-restrictive (a
// manager should be able to update templates for their region); the
// new gate is the right scope. Use can() (sync) for the inline
// check; requireCapability is the route-middleware variant.
import { can } from '../lib/permissions';
import { safeJson } from '../lib/safe-json';
import * as schema from '../db/schema';
import type { Env } from '../lib/env';
import type { SessionUser } from '../lib/page';

const buildingTemplates = new Hono<{ Bindings: Env; Variables: { user: SessionUser | null } }>();

// Auth middleware — resolves the session and sets `c.var.user`.
// GET is open to any signed-in user; POST additionally requires
// the owner role on the active org (enforced inside the POST
// handler). The error responses are intentionally not the same
// shape as the better-auth errors so an unauth'd POST can be
// distinguished from a forbidden one in client code.
buildingTemplates.use('*', async (c, next) => {
  const ba = createAuth(c.env);
  const session = await ba.api.getSession({ headers: c.req.raw.headers });
  if (!session) {
    return c.json({ error: 'unauthorized', message: 'Sign in first.' }, 401);
  }
  // We don't set c.var.user (this sub-app doesn't have the typed
  // Variables generic) — the handler calls loadUserOrgs to
  // resolve the user + orgs.
  await next();
});

// GET /api/building-templates — list globals + the active org's
// per-org customs. Filtered by `applies_to` if provided.
buildingTemplates.get('/', async (c) => {
  const db = getDb(c.env.DB);
  const appliesTo = c.req.query('applies_to');

  // Resolve the active org so we can include this org's
  // per-org customizations in the list.
  const ba = createAuth(c.env);
  const session = await ba.api.getSession({ headers: c.req.raw.headers });
  if (!session) return c.json({ error: 'unauthorized' }, 401);
  const su = session.user as SessionUser;
  const { orgs } = await loadUserOrgs(c, su);
  const activeOrg = orgs.find((o) => o.isActive) ?? orgs[0];
  if (!activeOrg) return c.json({ ok: true, templates: [] });

  // Filter: org_id IS NULL (globals) OR org_id = :activeOrg
  // (this org's customs). The partial unique indexes
  // (global_segment_uq, org_segment_uq) drive the lookup.
  const all = await db
    .select()
    .from(schema.buildingTemplates)
    .where(
      or(
        isNull(schema.buildingTemplates.orgId),
        eq(schema.buildingTemplates.orgId, activeOrg.id),
      ),
    )
    .orderBy(asc(schema.buildingTemplates.label));
  const filtered = appliesTo && appliesTo !== 'both'
    ? all.filter((t) => t.appliesTo === appliesTo || t.appliesTo === 'both')
    : all;
  return c.json({
    ok: true,
    templates: filtered.map((t) => ({
      id: t.id,
      segment: t.segment,
      label: t.label,
      description: t.description,
      appliesTo: t.appliesTo,
      hint: t.hint,
      // orgId is exposed so the client can tell globals from
      // per-org customs (the page can show a "Custom" badge
      // for orgId !== null).
      orgId: t.orgId,
      // area_defaults is stored as JSON text in D1; parse on read.
      areaDefaults: safeJson(t.areaDefaults),
    })),
  });
});

// GET /api/building-templates/:segment — single template.
// Returns the per-org row if one exists for the active org,
// otherwise the global row. 404 if neither exists.
buildingTemplates.get('/:segment', async (c) => {
  const db = getDb(c.env.DB);
  const segment = c.req.param('segment');

  const ba = createAuth(c.env);
  const session = await ba.api.getSession({ headers: c.req.raw.headers });
  if (!session) return c.json({ error: 'unauthorized' }, 401);
  const su = session.user as SessionUser;
  const { orgs } = await loadUserOrgs(c, su);
  const activeOrg = orgs.find((o) => o.isActive) ?? orgs[0];
  if (!activeOrg) return c.json({ error: 'not_found' }, 404);

  // Per-org first (the org's customization wins over the global),
  // then global. We run two queries instead of one because the
  // partial unique indexes don't cover this exact lookup; with
  // ~13 rows max (12 globals + 0-1 per-org) the extra round-trip
  // is fine.
  const perOrg = await db
    .select()
    .from(schema.buildingTemplates)
    .where(
      and(
        eq(schema.buildingTemplates.segment, segment),
        eq(schema.buildingTemplates.orgId, activeOrg.id),
      ),
    )
    .limit(1);
  if (perOrg.length > 0) {
    const t = perOrg[0]!;
    return c.json({
      ok: true,
      template: serialize(t),
    });
  }
  const globalRows = await db
    .select()
    .from(schema.buildingTemplates)
    .where(
      and(
        eq(schema.buildingTemplates.segment, segment),
        isNull(schema.buildingTemplates.orgId),
      ),
    )
    .limit(1);
  if (globalRows.length === 0) return c.json({ error: 'not_found' }, 404);
  return c.json({
    ok: true,
    template: serialize(globalRows[0]!),
  });
});

// POST /api/building-templates — create a PER-ORG template.
// Owner-only. The created row has org_id = activeOrg.id. To
// "customize" an existing global segment, the operator just
// sends the same segment — the partial unique index
// (segment, org_id) WHERE org_id IS NOT NULL allows two rows
// with the same segment (one global, one per-org).
//
// Body: { segment, label, description, appliesTo, areaDefaults, hint }.
// Returns the new template.
buildingTemplates.post('/', async (c) => {
  // Auth: owner role on the active org. Same gate as the
  // org-settings "billing email FROM" field. loadUserOrgs handles
  // the session lookup and active-org resolution.
  const ba = createAuth(c.env);
  const session = await ba.api.getSession({ headers: c.req.raw.headers });
  if (!session) return c.json({ error: 'unauthorized' }, 401);
  const su = session.user as SessionUser;
  const { orgs } = await loadUserOrgs(c, su);
  const activeOrg = orgs.find((o) => o.isActive) ?? orgs[0];
  if (!activeOrg) return c.json({ error: 'no_org' }, 404);
  // v2 M2+ H0: building templates are part of customer ops. The
  // gate is 'customers.update' (owner+admin+manager+member — per
  // CAPABILITY_MATRIX). The previous owner-only check was
  // over-restrictive. Managers and members can now create templates
  // for their region. Inline check (not a route gate) because
  // this endpoint has manual session lookup; use the sync can()
  // function rather than the requireCapability middleware.
  if (!can(activeOrg.role, 'customers.update')) {
    return c.json({ error: 'forbidden', message: 'Your role does not allow creating building templates.' }, 403);
  }

  // Body parse. We accept a plain JSON body; the existing
  // list / single GET endpoints return the same shape.
  let body: {
    segment?: unknown; label?: unknown; description?: unknown;
    appliesTo?: unknown; areaDefaults?: unknown; hint?: unknown;
  };
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: 'bad_json', message: 'Request body must be valid JSON.' }, 400);
  }

  // Validation. The 5 fields are: segment (required),
  // label (required), description (optional), appliesTo
  // (required, must be 'commercial' / 'residential' / 'both'),
  // areaDefaults (required, non-empty array of objects), hint
  // (optional). Reject anything else.
  const segment = typeof body.segment === 'string' ? body.segment.trim() : '';
  const label = typeof body.label === 'string' ? body.label.trim() : '';
  const description = typeof body.description === 'string' ? body.description.trim() : null;
  const appliesToRaw = typeof body.appliesTo === 'string' ? body.appliesTo : '';
  const hint = typeof body.hint === 'string' ? body.hint.trim() : null;
  // areaDefaults: accept either an array (object form) or a
  // string (JSON-encoded). The form sends a JSON string.
  let areaDefaultsArr: unknown;
  if (Array.isArray(body.areaDefaults)) {
    areaDefaultsArr = body.areaDefaults;
  } else if (typeof body.areaDefaults === 'string') {
    try { areaDefaultsArr = JSON.parse(body.areaDefaults); } catch { areaDefaultsArr = null; }
  }
  const areaDefaultsValid = Array.isArray(areaDefaultsArr) && areaDefaultsArr.length > 0
    && areaDefaultsArr.every((row) =>
      typeof row === 'object' && row !== null
      && typeof (row as { name?: unknown }).name === 'string'
      && (row as { name: string }).name.trim().length > 0
    );
  const appliesToValid = appliesToRaw === 'commercial' || appliesToRaw === 'residential' || appliesToRaw === 'both';

  if (!segment) return c.json({ error: 'invalid', field: 'segment', message: 'Segment is required.' }, 400);
  if (!/^[a-z0-9_-]+$/.test(segment)) {
    return c.json({ error: 'invalid', field: 'segment', message: 'Segment must be lowercase letters, digits, dashes, or underscores.' }, 400);
  }
  if (segment.length > 64) {
    return c.json({ error: 'invalid', field: 'segment', message: 'Segment must be 64 chars or fewer.' }, 400);
  }
  if (!label) return c.json({ error: 'invalid', field: 'label', message: 'Label is required.' }, 400);
  if (!appliesToValid) {
    return c.json({ error: 'invalid', field: 'appliesTo', message: 'appliesTo must be commercial, residential, or both.' }, 400);
  }
  if (!areaDefaultsValid) {
    return c.json({ error: 'invalid', field: 'areaDefaults', message: 'areaDefaults must be a non-empty array of { name, ... }.' }, 400);
  }

  // Uniqueness check: the active org must not already have a
  // per-org row for this segment. The partial unique index
  // (segment, org_id) WHERE org_id IS NOT NULL enforces this
  // at the DB level, but we check first to return a nice 409
  // instead of a generic SQLite constraint error.
  //
  // Globals with the same segment are FINE — the operator is
  // explicitly customizing that segment for their org. The
  // GET endpoint will return both rows; the UI will show the
  // per-org version in the dropdown for the active org.
  const db = getDb(c.env.DB);
  const existing = await db
    .select({ id: schema.buildingTemplates.id })
    .from(schema.buildingTemplates)
    .where(
      and(
        eq(schema.buildingTemplates.segment, segment),
        eq(schema.buildingTemplates.orgId, activeOrg.id),
      ),
    )
    .limit(1);
  if (existing.length > 0) {
    return c.json({ error: 'duplicate', field: 'segment', message: `Your org already has a per-org template for segment "${segment}". Edit it instead of creating a new one.` }, 409);
  }

  // Insert. Generate the id at the app layer (not the DB) so
  // the id shape matches generateId()'s 32-char hex (the
  // migration used randomblob(16) for the existing 12 globals,
  // which is the same shape).
  const now = Date.now();
  const id = generateId();
  await db.insert(schema.buildingTemplates).values({
    id,
    segment,
    label,
    description,
    appliesTo: appliesToRaw as 'commercial' | 'residential' | 'both',
    areaDefaults: JSON.stringify(areaDefaultsArr),
    hint,
    orgId: activeOrg.id,
    createdAt: new Date(now),
    updatedAt: new Date(now),
  });

  return c.json({
    ok: true,
    template: {
      id,
      segment,
      label,
      description,
      appliesTo: appliesToRaw,
      areaDefaults: areaDefaultsArr,
      hint,
      orgId: activeOrg.id,
    },
  }, 201);
});

/** Serialize a row from the buildingTemplates table to the API
 *  response shape. Centralized so the list + single endpoints
 *  stay in lockstep. */
function serialize(t: typeof schema.buildingTemplates.$inferSelect) {
  return {
    id: t.id,
    segment: t.segment,
    label: t.label,
    description: t.description,
    appliesTo: t.appliesTo,
    hint: t.hint,
    orgId: t.orgId,
    areaDefaults: safeJson(t.areaDefaults),
  };
}

export default buildingTemplates;
