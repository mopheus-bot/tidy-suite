/**
 * /api/eligibility/* — public, unauthenticated. Returns whether the
 * current visitor is eligible for the 14-day Business trial.
 *
 * The marketing site's "Start a 14-day trial" CTA points at this route
 * via the client-side interceptor in /marketing.js. The interceptor then
 * routes to /trial (eligible), /app (already in trial), or
 * /pricing?ineligible=1 (trial used or converted).
 *
 * Per-org eligibility (locked 2026-08-10, see DESIGN.md §6.1 + §7):
 *   - guest (no session)               → eligible (the trial is for new signups)
 *   - signed in, never had a trial     → eligible
 *   - signed in, trial active          → not eligible for a NEW trial;
 *                                         the user is already in one.
 *                                         route to /app so they see the
 *                                         trial dashboard.
 *   - signed in, trial expired
 *     without conversion                → not eligible
 *   - signed in, trial converted       → not eligible (already paying)
 *
 * The check is per-user (any of the user's orgs); the trial is a
 * one-shot per org, but we err on the side of "the user knows they
 * used it" and surface the toast on /pricing regardless of which org
 * is the "primary" one. (A user with multiple orgs is rare; a user
 * with one org that used a trial is the common case.)
 */
import { Hono } from 'hono';
import { eq } from 'drizzle-orm';
import { getDb } from '../db/client';
import { createAuth } from '../lib/auth';
import * as schema from '../db/schema';
import type { Env } from '../lib/env';

type EligibilityReason =
  | 'guest'
  | 'never_trial'
  | 'trial_active'
  | 'trial_used'
  | 'converted'
  | 'no_org';

interface EligibilityResponse {
  eligible: boolean;
  reason: EligibilityReason;
  redirect: string;
  message?: string;
}

const eligibility = new Hono<{ Bindings: Env }>();

eligibility.get('/trial', async (c) => {
  const ba = createAuth(c.env);
  const session = await ba.api.getSession({ headers: c.req.raw.headers });

  // 1. No session → default to eligible. A guest can start a trial
  //    by signing up on /trial; the trial itself is automatic on
  //    first org creation.
  if (!session) {
    return c.json<EligibilityResponse>({
      eligible: true,
      reason: 'guest',
      redirect: '/trial',
    });
  }

  const userId = session.user.id;
  const db = getDb(c.env.DB);
  const now = new Date();

  // 2. Find the user's orgs (one row per org, with trial fields).
  const userOrgs = await db
    .select({
      id: schema.organizations.id,
      trialEndsAt: schema.organizations.trialEndsAt,
      trialConvertedAt: schema.organizations.trialConvertedAt,
    })
    .from(schema.organizations)
    .innerJoin(schema.members, eq(schema.members.orgId, schema.organizations.id))
    .where(eq(schema.members.userId, userId));

  if (userOrgs.length === 0) {
    // User signed in but has no orgs (rare; e.g. an old beta user
    // whose org was hard-deleted). Treat as eligible so they can
    // start fresh.
    return c.json<EligibilityResponse>({
      eligible: true,
      reason: 'no_org',
      redirect: '/trial',
    });
  }

  // 3. Converted: any org has trialConvertedAt set.
  const convertedOrg = userOrgs.find((o) => o.trialConvertedAt !== null);
  if (convertedOrg) {
    return c.json<EligibilityResponse>({
      eligible: false,
      reason: 'converted',
      redirect: '/pricing?ineligible=1&reason=converted',
      message: "You're on a paid Business plan. Manage it from /app/billing.",
    });
  }

  // 4. Trial active: any org has trialEndsAt in the future.
  const activeTrial = userOrgs.find(
    (o) => o.trialEndsAt !== null && o.trialEndsAt > now,
  );
  if (activeTrial) {
    return c.json<EligibilityResponse>({
      eligible: false,
      reason: 'trial_active',
      redirect: '/app',
      message: "You're already in your 14-day trial. Head to your dashboard.",
    });
  }

  // 5. Trial used (expired without conversion): any org has
  //    trialEndsAt set and in the past.
  const expiredOrg = userOrgs.find(
    (o) => o.trialEndsAt !== null && o.trialEndsAt <= now,
  );
  if (expiredOrg) {
    return c.json<EligibilityResponse>({
      eligible: false,
      reason: 'trial_used',
      redirect: '/pricing?ineligible=1&reason=trial_used',
      message:
        "You've already used your 14-day trial. Your account is on the Free tier — upgrade to Solo, Pro, or Business anytime from /app/billing.",
    });
  }

  // 6. Signed in, has orgs, but no trial has been set on any of
  //    them. This can happen for pre-trial orgs (older beta users
  //    who signed up before the trialEndsAt field was added). Treat
  //    as eligible so they can start a trial.
  return c.json<EligibilityResponse>({
    eligible: true,
    reason: 'never_trial',
    redirect: '/trial',
  });
});

export default eligibility;
