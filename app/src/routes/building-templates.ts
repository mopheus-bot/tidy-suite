/**
 * /api/building-templates — Building-layout templates.
 *
 * Templates are global seed data (LLM-SHIFT-PLAN.md §Level 2), not
 * org-scoped. The bid builder uses this list to:
 *   - Show a "Type" dropdown on the building create/edit form
 *   - Show a "Use template" prompt in the bid form when a building
 *     has no areas and `template_segment` is set
 *
 * v0.7.3 (2026-08-14, user direction): added POST so the
 * /app/customers/building-templates page can have a "+ New"
 * button + popup. Templates created via POST are GLOBAL — they
 * appear in every org's dropdown. Per-org templates are a
 * follow-up (the org would need an `org_id` column on
 * `building_templates` to scope them).
 *
 * GET (list + single) is open to any signed-in user. POST
 * requires owner role (the per-org settings shows the
 * /app/org-settings page; only the org owner can change the
 * billing email FROM address, so we use the same gate here).
 */
import { Hono } from 'hono';
import { asc, eq } from 'drizzle-orm';
import { getDb } from '../db/client';
import { createAuth } from '../lib/auth';
import { loadUserOrgs, hasRoleAtLeast } from '../lib/auth-middleware';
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

// GET /api/building-templates — list all templates, optionally
// filtered by the `applies_to` discriminator ('commercial' /
// 'residential'). The list is small (11 rows) and changes rarely,
// so we always return all and let the client filter.
buildingTemplates.get('/', async (c) => {
  const db = getDb(c.env.DB);
  const appliesTo = c.req.query('applies_to');
  const all = await db
    .select()
    .from(schema.buildingTemplates)
    .orderBy(asc(schema.buildingTemplates.label));
  const filtered = appliesTo && appliesTo !== 'both'
    ? all.filter((t) => t.appliesTo === appliesTo || t.appliesTo === 'both')
    : all;
  return c.json({
    ok: true,
    templates: filtered.map((t) => ({
      segment: t.segment,
      label: t.label,
      description: t.description,
      appliesTo: t.appliesTo,
      hint: t.hint,
      // area_defaults is stored as JSON text in D1; parse on read.
      areaDefaults: safeJson(t.areaDefaults),
    })),
  });
});

// GET /api/building-templates/:segment — single template, parsed.
buildingTemplates.get('/:segment', async (c) => {
  const db = getDb(c.env.DB);
  const segment = c.req.param('segment');
  const rows = await db
    .select()
    .from(schema.buildingTemplates)
    .where(eq(schema.buildingTemplates.segment, segment))
    .limit(1);
  if (rows.length === 0) return c.json({ error: 'not_found' }, 404);
  const t = rows[0]!;
  return c.json({
    ok: true,
    template: {
      segment: t.segment,
      label: t.label,
      description: t.description,
      appliesTo: t.appliesTo,
      hint: t.hint,
      areaDefaults: safeJson(t.areaDefaults),
    },
  });
});

// POST /api/building-templates — create a new global template.
// Owner-only. Body: { segment, label, description, appliesTo,
// areaDefaults, hint }. Returns the new template.
buildingTemplates.post('/', async (c) => {
  // Auth: owner role on the active org. Same gate as the
  // org-settings "billing email FROM" field (which only the
  // owner can change). loadUserOrgs handles the session lookup
  // and active-org resolution.
  const ba = createAuth(c.env);
  const session = await ba.api.getSession({ headers: c.req.raw.headers });
  if (!session) return c.json({ error: 'unauthorized' }, 401);
  const su = session.user as SessionUser;
  const { orgs } = await loadUserOrgs(c, su);
  const activeOrg = orgs.find((o) => o.isActive) ?? orgs[0];
  if (!activeOrg) return c.json({ error: 'no_org' }, 404);
  if (!hasRoleAtLeast(activeOrg.role, 'owner')) {
    return c.json({ error: 'forbidden', message: 'Only org owners can create building templates.' }, 403);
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

  // Validation. The 5 fields are: segment (required, unique),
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

  // Uniqueness check on segment. The seed scripts use
  // lowercase-with-dashes (e.g. 'office', 'medical', 'school',
  // 'restaurant'). New operator-created segments must not
  // collide with seed segments.
  const db = getDb(c.env.DB);
  const existing = await db
    .select({ segment: schema.buildingTemplates.segment })
    .from(schema.buildingTemplates)
    .where(eq(schema.buildingTemplates.segment, segment))
    .limit(1);
  if (existing.length > 0) {
    return c.json({ error: 'duplicate', field: 'segment', message: `A template with segment "${segment}" already exists.` }, 409);
  }

  // Insert. areaDefaults is stored as JSON text per the schema.
  const now = Date.now();
  await db.insert(schema.buildingTemplates).values({
    segment,
    label,
    description,
    appliesTo: appliesToRaw as 'commercial' | 'residential' | 'both',
    areaDefaults: JSON.stringify(areaDefaultsArr),
    hint,
    createdAt: new Date(now),
    updatedAt: new Date(now),
  });

  return c.json({
    ok: true,
    template: {
      segment,
      label,
      description,
      appliesTo: appliesToRaw,
      areaDefaults: areaDefaultsArr,
      hint,
    },
  }, 201);
});

export default buildingTemplates;
