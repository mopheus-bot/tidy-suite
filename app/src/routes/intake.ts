/**
 * /api/intake/prospect — public marketing-site lead capture.
 *
 * The marketing site (the static / at tidy.tidyhq.app) posts a JSON body
 * to this endpoint. The endpoint validates the shared secret in the
 * `X-Intake-Token` header (or `?token=` query param, for forms without
 * header support), then writes a row to the `prospects` table for the
 * configured destination org.
 *
 * Auth: NONE. The shared secret is the only auth. A leaked marketing
 * site form URL alone is harmless (the token isn't in the URL by
 * default; the marketing site sends it in a header).
 *
 * Rate limiting: not in v1. Resend has its own; the TidySuite inbox
 * filters spam. Add Cloudflare's WAF rate-limit rule on the marketing
 * site form if this becomes a problem.
 *
 * Body: { name, contactName?, contactEmail?, contactPhone?, notes?,
 *         source?: 'web_form' | 'referral' | 'manual' | 'import' }
 * Response: 201 { ok: true, prospectId } or 4xx { error, message }
 */
import { Hono } from 'hono';
import { eq } from 'drizzle-orm';
import { getDb } from '../db/client';
import * as schema from '../db/schema';
import { generateId } from '../lib/auth-middleware';
import type { Env } from '../lib/env';

const intake = new Hono<{ Bindings: Env }>();

type IntakeBody = {
  name?: string;
  contactName?: string;
  contactEmail?: string;
  contactPhone?: string;
  notes?: string;
  source?: 'web_form' | 'referral' | 'manual' | 'import';
};

function validate(raw: unknown): IntakeBody | { error: string } {
  if (!raw || typeof raw !== 'object') return { error: 'Body must be a JSON object' };
  const r = raw as Record<string, unknown>;
  if (typeof r.name !== 'string' || r.name.trim().length === 0) return { error: 'name is required' };
  if (r.name.length > 200) return { error: 'name must be ≤ 200 chars' };
  if (r.contactName !== undefined && r.contactName !== null) {
    if (typeof r.contactName !== 'string') return { error: 'contactName must be a string' };
    if (r.contactName.length > 200) return { error: 'contactName must be ≤ 200 chars' };
  }
  if (r.contactEmail !== undefined && r.contactEmail !== null && r.contactEmail !== '') {
    if (typeof r.contactEmail !== 'string') return { error: 'contactEmail must be a string' };
    if (r.contactEmail.length > 200) return { error: 'contactEmail must be ≤ 200 chars' };
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(r.contactEmail)) return { error: 'contactEmail is not a valid email' };
  }
  if (r.contactPhone !== undefined && r.contactPhone !== null) {
    if (typeof r.contactPhone !== 'string') return { error: 'contactPhone must be a string' };
    if (r.contactPhone.length > 50) return { error: 'contactPhone must be ≤ 50 chars' };
  }
  if (r.notes !== undefined && r.notes !== null) {
    if (typeof r.notes !== 'string') return { error: 'notes must be a string' };
    if (r.notes.length > 2000) return { error: 'notes must be ≤ 2000 chars' };
  }
  if (r.source !== undefined) {
    if (typeof r.source !== 'string') return { error: 'source must be a string' };
    if (!['web_form', 'referral', 'manual', 'import'].includes(r.source)) {
      return { error: 'source must be one of: web_form, referral, manual, import' };
    }
  }
  const out: IntakeBody = { name: r.name.trim() };
  if (typeof r.contactName === 'string' && r.contactName) out.contactName = r.contactName;
  if (typeof r.contactEmail === 'string' && r.contactEmail) out.contactEmail = r.contactEmail;
  if (typeof r.contactPhone === 'string' && r.contactPhone) out.contactPhone = r.contactPhone;
  if (typeof r.notes === 'string' && r.notes) out.notes = r.notes;
  if (typeof r.source === 'string') out.source = r.source as IntakeBody['source'];
  return out;
}

/** Constant-time-ish string compare for short tokens. */
function safeEquals(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let mismatch = 0;
  for (let i = 0; i < a.length; i++) {
    mismatch |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return mismatch === 0;
}

intake.post('/prospect', async (c) => {
  // 1. Token check.
  const expected = c.env.INTAKE_TOKEN;
  if (!expected) {
    return c.json(
      {
        error: 'intake_not_configured',
        message: 'INTAKE_TOKEN is not set on the server. Contact the TidySuite team.',
      },
      503
    );
  }
  const supplied =
    c.req.header('x-intake-token') ??
    c.req.query('token') ??
    '';
  if (!supplied || !safeEquals(supplied, expected)) {
    return c.json({ error: 'unauthorized', message: 'Invalid intake token.' }, 401);
  }

  // 2. Destination org check.
  const orgId = c.env.INTAKE_ORG_ID;
  if (!orgId) {
    return c.json(
      {
        error: 'intake_not_configured',
        message: 'INTAKE_ORG_ID is not set on the server. Contact the TidySuite team.',
      },
      503
    );
  }

  // 3. Validate body.
  let raw: unknown;
  try {
    raw = await c.req.json();
  } catch {
    return c.json({ error: 'invalid_json', message: 'Body must be valid JSON.' }, 400);
  }
  const result = validate(raw);
  if ('error' in result) {
    return c.json({ error: 'validation_failed', message: result.error }, 400);
  }
  // `body.name` was validated above (non-empty string). The IntakeBody
  // type makes it optional to make parsing easier, but here we KNOW
  // it's present.
  const body = result as Required<Pick<IntakeBody, 'name'>> & Omit<IntakeBody, 'name'>;

  // 4. Verify the destination org actually exists. If not, fail loud
  //    (don't silently write to the wrong org).
  const db = getDb(c.env.DB);
  const orgRows = await db
    .select({ id: schema.organizations.id, name: schema.organizations.name })
    .from(schema.organizations)
    .where(eq(schema.organizations.id, orgId))
    .limit(1);
  if (orgRows.length === 0) {
    return c.json(
      {
        error: 'intake_misconfigured',
        message: `INTAKE_ORG_ID points to a non-existent org (${orgId}).`,
      },
      503
    );
  }

  // 5. Write the prospect. Default source is 'web_form' — that's the
  //    whole reason this endpoint exists.
  const id = generateId();
  const now = new Date();
  const orgRow = orgRows[0]!;
  // The schema's text PK is typed as `string | null` by Drizzle's
  // SQLite adapter, even though it's NOT NULL in SQL. We verified the
  // row exists above; the `!` here is a type-narrow, not a runtime check.
  const orgIdForRow: string = orgRow.id!;
  // Cast to a concrete type so Drizzle's strict union inference accepts
  // the value (the schema's `enum` tuple type doesn't accept `undefined`).
  const sourceValue: 'web_form' | 'referral' | 'manual' | 'import' =
    (body.source ?? 'web_form') as 'web_form' | 'referral' | 'manual' | 'import';
  await db.insert(schema.prospects).values({
    id,
    orgId: orgIdForRow,
    source: sourceValue,
    name: body.name,
    contactName: body.contactName ?? null,
    contactEmail: body.contactEmail ?? null,
    contactPhone: body.contactPhone ?? null,
    status: 'new',
    notes: body.notes ?? null,
    createdAt: now,
    updatedAt: now,
  });

  return c.json(
    {
      ok: true,
      prospectId: id,
      destinationOrg: { id: orgRows[0]!.id, name: orgRows[0]!.name },
    },
    201
  );
});

export default intake;
