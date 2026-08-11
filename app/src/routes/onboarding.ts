/**
 * /api/onboarding/checklist — protected route. PR J (§22.2).
 *
 * POST: mark a checklist step as complete (or collapse the whole
 *       checklist). Body: { key: 'customer' | 'bid' | 'pdf' | 'sent' | 'collapse' }
 *
 * The 4 step keys correspond to the in-app 4-step onboarding
 * checklist (see DESIGN.md §22.2):
 *   - 'customer': added their first customer
 *   - 'bid':     built their first draft bid (status='draft', has customerId)
 *   - 'pdf':     generated a PDF
 *   - 'sent':    sent the bid (Solo+) OR printed/signed (Free)
 *   - 'collapse': user-driven "hide the checklist" — sets
 *     onboardingState.collapsedAt to the current epoch ms.
 *
 * Auto-marking: the dashboard's GET handler auto-marks steps 1-3
 * based on the org's current state. Steps 1 and 2 are also marked
 * the moment the user creates the underlying record (POST /api/customers
 * and POST /api/bids). The only step the user explicitly POSTs is
 * 'sent' (or, in practice, 'collapse' when they want to hide the
 * whole thing). The endpoint is idempotent — re-marking a true
 * step is a no-op.
 *
 * Idempotency: this endpoint is fire-and-forget from the UI. A
 * double-POST (e.g. network retry) is harmless: re-marking a true
 * key sets it to true again.
 *
 * The 'sent' step is the only one that has a tier-specific copy
 * (Solo+ → "Sent via TidySuite" vs Free → "Printed and signed").
 * We store the same boolean for both tiers; the UI swaps the label.
 * As of 2026-08-11 the paid-tier copy is "Sent via TidySuite" — no
 * more DocuSign. See docs/PRICING-DECISION-LOG.md §3.2.
 */
import { Hono } from 'hono';
import { createAuth } from '../lib/auth';
import type { Env } from '../lib/env';
import { getDb } from '../db/client';
import * as schema from '../db/schema';
import { EMPTY_ONBOARDING, type OnboardingChecklistKey, type OnboardingState } from '../db/schema';
import { eq } from 'drizzle-orm';

const onboarding = new Hono<{
  Bindings: Env;
  Variables: { user: unknown; session: { userId: string; createdAt: Date } };
}>();

// Resolve session on every request.
onboarding.use('*', async (c, next) => {
  const ba = createAuth(c.env);
  const session = await ba.api.getSession({ headers: c.req.raw.headers });
  if (!session) {
    return c.json({ error: 'unauthorized', message: 'No active session.' }, 401);
  }
  c.set('user', session.user);
  c.set('session', session.session);
  await next();
});

/**
 * Look up the user's active org. The membership table is the source
 * of truth — every user has at least one org (auto-created on
 * signup, per auth.ts databaseHooks).
 */
async function getActiveOrgId(
  c: { env: Env; get: (k: string) => unknown },
  userId: string
): Promise<string | null> {
  const db = getDb(c.env.DB);
  // Prefer the cookie-active org if set, else the user's first
  // (only) org. v1 operators only have one org, so the fallback
  // covers them; multi-org users (Business tier, 5-org cap) get
  // the right one from the cookie.
  const cookieOrg = c.get('activeOrgId') as string | undefined;
  if (cookieOrg) {
    const m = await db
      .select({ orgId: schema.members.orgId })
      .from(schema.members)
      .where(eq(schema.members.userId, userId))
      .limit(50);
    if (m.some((row) => row.orgId === cookieOrg)) return cookieOrg;
  }
  const m = await db
    .select({ id: schema.members.orgId })
    .from(schema.members)
    .where(eq(schema.members.userId, userId))
    .limit(1);
  return m[0]?.id ?? null;
}

onboarding.post('/checklist', async (c) => {
  const userId = (c.get('session') as { userId: string }).userId;
  const orgId = await getActiveOrgId(c, userId);
  if (!orgId) {
    return c.json({ error: 'no_active_org' }, 400);
  }
  let body: { key?: string };
  try {
    body = (await c.req.json()) as { key?: string };
  } catch {
    return c.json({ error: 'invalid_json' }, 400);
  }
  const key = body.key;
  if (!key || typeof key !== 'string') {
    return c.json({ error: 'key_required' }, 400);
  }

  const db = getDb(c.env.DB);
  const rows = await db
    .select({ s: schema.organizations.onboardingState })
    .from(schema.organizations)
    .where(eq(schema.organizations.id, orgId))
    .limit(1);
  const current: OnboardingState =
    (rows[0]?.s as OnboardingState | null) ?? EMPTY_ONBOARDING;

  let next: OnboardingState;
  if (key === 'collapse') {
    next = { ...current, collapsedAt: Date.now() };
  } else {
    const validKeys: readonly OnboardingChecklistKey[] = [
      'customer', 'bid', 'pdf', 'sent',
    ];
    if (!validKeys.includes(key as OnboardingChecklistKey)) {
      return c.json(
        { error: 'invalid_key', valid: validKeys },
        400
      );
    }
    const typedKey = key as OnboardingChecklistKey;
    next = {
      ...current,
      checklist: { ...(current.checklist ?? {}), [typedKey]: true },
    };
  }

  await db
    .update(schema.organizations)
    .set({ onboardingState: next, updatedAt: new Date() })
    .where(eq(schema.organizations.id, orgId));

  return c.json({ ok: true, state: next });
});

/**
 * GET /api/onboarding/checklist — return the current org's
 * onboarding state. The dashboard uses this to render the widget
 * with the right checked/unchecked state.
 */
onboarding.get('/checklist', async (c) => {
  const userId = (c.get('session') as { userId: string }).userId;
  const orgId = await getActiveOrgId(c, userId);
  if (!orgId) {
    return c.json({ error: 'no_active_org' }, 400);
  }
  const db = getDb(c.env.DB);
  const rows = await db
    .select({ s: schema.organizations.onboardingState })
    .from(schema.organizations)
    .where(eq(schema.organizations.id, orgId))
    .limit(1);
  const state: OnboardingState =
    (rows[0]?.s as OnboardingState | null) ?? EMPTY_ONBOARDING;
  return c.json({ state });
});

export default onboarding;
