/**
 * Cron handler — day-7 and day-12 trial emails + trial expiry.
 *
 * Per docs/DESIGN.md §7.2, the cron runs daily (recommended 14:00 UTC,
 * after most US east-coast usage has settled). It:
 *
 *   1. Finds all orgs in trial (`trialEndsAt` is set, `trialConvertedAt` is null).
 *   2. For each, computes the trial health and the day number.
 *   3. Sends day-7 / day-12 emails on the right day, with idempotency
 *      via `trialEvents` (we record the send so we don't double-fire
 *      if the cron runs twice in one day).
 *   4. On `trialEndsAt` day: marks the org as expired (tier='free',
 *      clears trialEndsAt) and sends the trial_expired email.
 *
 * Idempotency is via `trialEvents.type` (day7_email_sent,
 * day12_email_sent, trial_expired). We check the table before sending.
 *
 * Free-tier awareness: Resend free tier is 100 emails/day. With the
 * day-7/day-12/expired triplet, 100 active trials ≈ 300 emails/month
 * (well under 3,000). Daily cap won't hit until 30+ trials expire
 * the same day.
 *
 * Wrangler config: see wrangler.toml [triggers] crons = [...]
 */
import { and, asc, eq, gte, isNull } from 'drizzle-orm';
import { getDb } from './db/client';
import * as schema from './db/schema';
import type { Env } from './lib/env';
import { computeTrialHealth } from './lib/usage-events';
import { trySendEmail } from './lib/email';
import { day7Email, day12Email, trialExpired } from './lib/email-templates';
import { syncTrialStage } from './lib/hubspot';

const DAY_MS = 24 * 60 * 60 * 1000;

export async function handleScheduled(
  event: ScheduledEvent,
  env: Env,
  _ctx: ExecutionContext
): Promise<void> {
  // The cron fires daily. We pick the day boundaries by UTC noon — a
  // reasonable "end of US business day" timestamp that works for both
  // east and west coast operators.
  const now = new Date();
  const todayUtcMidnight = new Date(Date.UTC(
    now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 0, 0, 0
  ));

  console.log(`[cron] starting at ${now.toISOString()}`);

  const db = getDb(env.DB);

  // Find all orgs in trial. The trial is "in progress" if
  // trialEndsAt is set and trialConvertedAt is null.
  const trialOrgs = await db
    .select()
    .from(schema.organizations)
    .where(
      and(
        isNull(schema.organizations.trialConvertedAt),
        gte(schema.organizations.trialEndsAt, new Date(todayUtcMidnight.getTime() - 30 * DAY_MS))
      )
    )
    .orderBy(asc(schema.organizations.trialEndsAt));

  console.log(`[cron] ${trialOrgs.length} orgs in trial window`);

  for (const org of trialOrgs) {
    try {
      await processOrg(org, todayUtcMidnight, env, db);
    } catch (err) {
      console.error(`[cron] error processing org ${org.id}:`, err);
      // Continue with the next org.
    }
  }

  console.log(`[cron] done at ${new Date().toISOString()}`);
}

type Db = ReturnType<typeof getDb>;

async function processOrg(
  org: typeof schema.organizations.$inferSelect,
  todayUtcMidnight: Date,
  env: Env,
  db: Db
): Promise<void> {
  if (!org.trialEndsAt) return; // not in trial
  const trialEndsAtDate = new Date(org.trialEndsAt);
  const trialStartDate = new Date(trialEndsAtDate.getTime() - 14 * DAY_MS);
  const daysElapsed = Math.floor(
    (todayUtcMidnight.getTime() - trialStartDate.getTime()) / DAY_MS
  );

  // Day 7 email: send once, on day 7 (between day 7 and day 8).
  if (daysElapsed === 7) {
    await sendDayEmail(org, 'day7_email_sent', 7, env, db, day7Email);
  }
  // Day 12 email: send once, on day 12.
  if (daysElapsed === 12) {
    await sendDayEmail(org, 'day12_email_sent', 12, env, db, day12Email);
  }
  // Trial expired: send once, on day 14+.
  if (daysElapsed >= 14 && org.trialEndsAt!.getTime() <= todayUtcMidnight.getTime()) {
    await expireTrial(org, env, db);
  }
}

async function sendDayEmail(
  org: typeof schema.organizations.$inferSelect,
  eventType: 'day7_email_sent' | 'day12_email_sent',
  _day: number,
  env: Env,
  db: Db,
  template: (input: Parameters<typeof day7Email>[0]) => { subject: string; html: string; text: string }
): Promise<void> {
  // Idempotency: check if we already sent this email type.
  const existing = await db
    .select({ id: schema.trialEvents.id })
    .from(schema.trialEvents)
    .where(
      and(
        eq(schema.trialEvents.orgId, org.id),
        eq(schema.trialEvents.type, eventType)
      )
    )
    .limit(1);
  if (existing.length > 0) {
    // Already sent. Skip.
    return;
  }

  // Compute current health.
  const health = await computeTrialHealth(env.DB, org.id);
  // Look up the org owner (the first member).
  const owner = await db
    .select({ id: schema.user.id, name: schema.user.name, email: schema.user.email })
    .from(schema.members)
    .innerJoin(schema.user, eq(schema.members.userId, schema.user.id))
    .where(eq(schema.members.orgId, org.id))
    .limit(1);
  if (owner.length === 0) return;

  const trialEndsAt = new Date(org.trialEndsAt!);
  const daysRemaining = Math.max(
    0,
    Math.ceil((trialEndsAt.getTime() - Date.now()) / DAY_MS)
  );
  const baseUrl = env.BETTER_AUTH_URL ?? 'https://tidy.tidyhq.app';

  const message = template({
    firstName: owner[0]!.name,
    orgName: org.name,
    health,
    trialEndsAt,
    daysRemaining,
    appUrl: `${baseUrl}/app`,
  });

  await trySendEmail(env, {
    to: owner[0]!.email,
    subject: message.subject,
    html: message.html,
    text: message.text,
    tags: [
      { name: 'type', value: eventType },
      { name: 'org', value: org.id },
    ],
  });

  // Record that we sent it.
  await db.insert(schema.trialEvents).values({
    id: crypto.randomUUID().replace(/-/g, ''),
    orgId: org.id,
    type: eventType,
    metadata: { healthScore: health.score, healthBucket: health.bucket },
    createdAt: new Date(),
  });

  // Sync to HubSpot so the deal stage bumps.
  await syncTrialStage(
    env,
    org.id,
    org.hubspotContactId,
    org.hubspotDealId,
    health.score,
    false
  );
}

async function expireTrial(
  org: typeof schema.organizations.$inferSelect,
  env: Env,
  db: Db
): Promise<void> {
  // Idempotency: only send the expired email once.
  const existing = await db
    .select({ id: schema.trialEvents.id })
    .from(schema.trialEvents)
    .where(
      and(
        eq(schema.trialEvents.orgId, org.id),
        eq(schema.trialEvents.type, 'trial_expired')
      )
    )
    .limit(1);
  if (existing.length > 0) return;

  // Look up the org owner.
  const owner = await db
    .select({ id: schema.user.id, name: schema.user.name, email: schema.user.email })
    .from(schema.members)
    .innerJoin(schema.user, eq(schema.members.userId, schema.user.id))
    .where(eq(schema.members.orgId, org.id))
    .limit(1);
  if (owner.length === 0) return;

  // Demote to free tier and clear trialEndsAt.
  await db
    .update(schema.organizations)
    .set({ tier: 'free', trialEndsAt: null, updatedAt: new Date() })
    .where(eq(schema.organizations.id, org.id));

  const baseUrl = env.BETTER_AUTH_URL ?? 'https://tidy.tidyhq.app';
  const message = trialExpired({
    firstName: owner[0]!.name,
    orgName: org.name,
    appUrl: `${baseUrl}/app`,
  });
  await trySendEmail(env, {
    to: owner[0]!.email,
    subject: message.subject,
    html: message.html,
    text: message.text,
    tags: [
      { name: 'type', value: 'trial_expired' },
      { name: 'org', value: org.id },
    ],
  });

  await db.insert(schema.trialEvents).values({
    id: crypto.randomUUID().replace(/-/g, ''),
    orgId: org.id,
    type: 'trial_expired',
    metadata: null,
    createdAt: new Date(),
  });
  await db.insert(schema.trialEvents).values({
    id: crypto.randomUUID().replace(/-/g, ''),
    orgId: org.id,
    type: 'converted',
    metadata: { converted: false, reason: 'trial_expired' },
    createdAt: new Date(),
  });

  // Sync HubSpot: the org is now out of trial, bump deal stage.
  // For an expired trial, we use the "closedlost" stage so the TidySuite
  // team can see the lost deal in their pipeline.
  if (env.HUBSPOT_API_KEY && org.hubspotDealId) {
    try {
      const { updateDealStage } = await import('./lib/hubspot');
      await updateDealStage(env, org.hubspotDealId, 'closedlost');
    } catch (err) {
      console.error('[cron] hubspot deal stage update failed for expired trial', err);
    }
  }
}
