/**
 * /api/team/crew-members-for-lead — list crew-type org members.
 *
 * v2 M1 PR3 (2026-08-14) — this endpoint is called by the Create
 * crew popup's default-lead <select>. The page JS fetches this
 * once on popup open and populates the <option> elements.
 *
 * Response: `{ members: [{ id, name, email }] }` — sorted by
 * name (the standard roster order).
 *
 * Lives on a separate Hono app from api-crews.ts because the
 * mount path is different (/api/team/... not /api/crews/...),
 * per the v0.7.10-era convention of grouping endpoints by
 * resource type. Same requireAuth + org-scope pattern.
 */
import { Hono } from 'hono';
import { and, asc, eq } from 'drizzle-orm';
import { getDb } from '../db/client';
import * as schema from '../db/schema';
import { requireAuth, type AppContext } from '../lib/auth-middleware';

const teamLeadsApi = new Hono<AppContext>();

teamLeadsApi.use('*', requireAuth);

teamLeadsApi.get('/crew-members-for-lead', async (c) => {
  const db = getDb(c.env.DB);
  const org = c.get('org');
  const rows = await db
    .select({
      id: schema.user.id,
      name: schema.user.name,
      email: schema.user.email,
    })
    .from(schema.members)
    .innerJoin(schema.user, eq(schema.user.id, schema.members.userId))
    .where(and(
      eq(schema.members.orgId, org.id),
      eq(schema.members.type, 'crew' as const),
    ))
    .orderBy(asc(schema.user.name));
  return c.json({ members: rows });
});

export default teamLeadsApi;
