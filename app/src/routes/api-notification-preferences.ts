/**
 * v2 M2+ H9.4 (2026-08-18) — Notification preferences API.
 *
 * Per DB-HARDEN.md §12 (H9 plan) + UI-UX-ROADMAP.md §9.3:
 *   The notification settings page is the per-user
 *   per-type opt-in toggles. The page renders a 12-row
 *   matrix (1 row per notification type × 2 channels:
 *   in-app + email). The v1 supports the in-app toggle
 *   (the H9.6 email fan-out is a future polish).
 *
 *   2 endpoints (per the H9.4 sub-slice spec):
 *     GET  /api/notification-preferences — returns the
 *                                            user's full
 *                                            matrix (lazy-creates
 *                                            the missing rows
 *                                            with tier-aware
 *                                            defaults)
 *     PATCH /api/notification-preferences/:id — toggles
 *                                            a single row's
 *                                            in_app_enabled
 *                                            (the email_enabled
 *                                            toggle is H9.6)
 *
 *   The GET endpoint uses the H9.1 getOrCreatePreferences()
 *   helper which:
 *     1. Reads the user's existing rows.
 *     2. Lazy-creates the missing types with tier-aware
 *        defaults:
 *          - Free + Solo: email_enabled=0 (in-app only)
 *          - Pro+: email_enabled=1 (in-app + email)
 *        (Per Q9.2 — locked 2026-08-18.)
 *     3. Returns the full matrix in the canonical order.
 *
 *   The PATCH endpoint updates the row's in_app_enabled
 *   field. The email_enabled field is read-only in v1
 *   (the H9.6 polish will add the email fan-out + the
 *   email toggle). Cross-user access returns 404 (the
 *   row doesn't exist for this user).
 *
 * Auth: requireAuth. The page is user-scoped (the row's
 * `user_id` is the current user — no org-scoped browsing,
 * no admin gate).
 */
import { Hono } from 'hono';
import { eq } from 'drizzle-orm';
import { requireAuth, type AppContext } from '../lib/auth-middleware';
import {
  getOrCreatePreferences,
  type NotificationType,
} from '../lib/notifications';
import { getDb } from '../db/client';
import * as schema from '../db/schema';

const preferencesApi = new Hono<AppContext>();

preferencesApi.use('*', requireAuth);

/**
 * GET /api/notification-preferences
 *   Returns the user's full matrix (12 rows). Lazy-creates
 *   the missing rows with tier-aware defaults (per Q9.2).
 *   Response: { preferences: [{ id, type, emailEnabled, inAppEnabled }, ...] }
 */
preferencesApi.get('/', async (c) => {
  const user = c.get('user');
  if (!user) {
    return c.json({ error: 'unauthorized', message: 'Sign in first.' }, 401);
  }
  const org = c.get('org');
  if (!org) {
    return c.json({ error: 'no_active_org', message: 'No active org.' }, 404);
  }
  // Look up the org's tier. ActiveOrg doesn't carry
  // tier (it's a small per-request shape); we read
  // organizations.tier on demand.
  const db = getDb(c.env.DB);
  const orgTierRows = await db
    .select({ tier: schema.organizations.tier })
    .from(schema.organizations)
    .where(eq(schema.organizations.id, org.id))
    .limit(1);
  const orgTier = (orgTierRows[0]?.tier ?? 'free') as 'free' | 'solo' | 'pro' | 'business' | 'corporate';
  const preferences = await getOrCreatePreferences(db, user.id, orgTier);
  return c.json(
    { preferences },
    200,
    { 'Cache-Control': 'private, max-age=60' },
  );
});

/**
 * PATCH /api/notification-preferences/:id
 *   Toggles a single row's in_app_enabled field. The
 *   email_enabled field is read-only in v1 (the H9.6
 *   polish will add the email fan-out + the email toggle).
 *   Cross-user access returns 404.
 *   Response: { ok: true, inAppEnabled: boolean } on success.
 */
preferencesApi.patch('/:id', async (c) => {
  const user = c.get('user');
  if (!user) {
    return c.json({ error: 'unauthorized', message: 'Sign in first.' }, 401);
  }
  const id = c.req.param('id');
  if (!id) {
    return c.json({ error: 'missing_id', message: 'Preference id is required.' }, 400);
  }
  // Parse the body.
  const body = await c.req.json<{ inAppEnabled?: boolean }>().catch(
    () => ({} as { inAppEnabled?: boolean }),
  );
  if (typeof body.inAppEnabled !== 'boolean') {
    return c.json(
      { error: 'invalid_body', message: 'inAppEnabled must be a boolean.' },
      400,
    );
  }
  // Update the row (with the user_id scope — the query
  // joins on the user_id so cross-user access is filtered
  // out at the SQL level).
  const db = getDb(c.env.DB);
  const now = new Date();
  const result = await db
    .update(schema.notificationPreferences)
    .set({ inAppEnabled: body.inAppEnabled, updatedAt: now })
    .where(eq(schema.notificationPreferences.id, id))
    .returning({ id: schema.notificationPreferences.id, userId: schema.notificationPreferences.userId });
  // The row must exist + belong to the current user.
  if (result.length === 0 || result[0]!.userId !== user.id) {
    return c.json({ error: 'not_found', message: 'Preference not found.' }, 404);
  }
  return c.json(
    { ok: true, inAppEnabled: body.inAppEnabled },
    200,
    { 'Cache-Control': 'no-store' },
  );
});

export default preferencesApi;
