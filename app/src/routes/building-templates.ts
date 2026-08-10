/**
 * /api/building-templates — Read-only list of building-layout templates.
 *
 * Templates are global seed data (LLM-SHIFT-PLAN.md §Level 2), not
 * org-scoped. The bid builder uses this list to:
 *   - Show a "Type" dropdown on the building create/edit form
 *   - Show a "Use template" prompt in the bid form when a building
 *     has no areas and `template_segment` is set
 *
 * The list is read-only for v1. Editing templates is admin-only and
 * out of scope (seed via `scripts/seed-building-templates.ts`).
 */
import { Hono } from 'hono';
import { asc, eq } from 'drizzle-orm';
import { getDb } from '../db/client';
import * as schema from '../db/schema';
import type { Env } from '../lib/env';

const buildingTemplates = new Hono<{ Bindings: Env }>();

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

function safeJson(s: string): unknown {
  try {
    return JSON.parse(s);
  } catch {
    return [];
  }
}

export default buildingTemplates;
