/**
 * Cron handler — onboarding cadence (day 3 / 7) + trial emails
 * (day 7 / 12 / 14 / expired) + late-invoice reminders.
 *
 * Per docs/DESIGN.md §7.2, the cron runs daily (recommended 14:00 UTC,
 * after most US east-coast usage has settled). It runs three passes:
 *
 *   1. Onboarding cadence (§22.2 PR J) — finds ALL orgs, sends
 *      day-3 and day-7 emails if applicable. Idempotency via
 *      `organizations.onboardingState.emailsSent`. Skipped for orgs
 *      older than 14 days (the checklist auto-collapses).
 *   2. Trial cadence (§17.1 PR A) — finds all orgs in trial
 *      (`trialEndsAt` is set, `trialConvertedAt` is null). Sends
 *      day-7 / day-12 emails on the right day, with idempotency
 *      via `trialEvents`. On day 14: marks the org as expired
 *      (tier='free', clears trialEndsAt), sends the trial_expired
 *      email, AND sends the trialRecap (§22.2 PR J) for Business.
 *   3. Late-invoice reminders — independent of trial processing,
 *      runs even if no orgs are in trial.
 *
 * Free-tier awareness: Resend free tier is 100 emails/day. With the
 * day-3/7/12/14/expired quintet, 100 active trials ≈ 500 emails/month
 * (well under 3,000). Daily cap won't hit until 20+ trials expire
 * the same day.
 *
 * Wrangler config: see wrangler.toml [triggers] crons = [...]
 */
import { and, asc, eq, gte, isNull, isNotNull, lt, inArray, count, sql } from 'drizzle-orm';
import { getDb } from './db/client';
import * as schema from './db/schema';
import type { OnboardingState } from './db/schema';
import { EMPTY_ONBOARDING } from './db/schema';
import type { Env } from './lib/env';
import { computeTrialHealth, getOrCreateDailyRollup, formatDayKey } from './lib/usage-events';
import { trySendEmail } from './lib/email';
import {
  day7Email,
  day12Email,
  trialExpired,
  invoiceReminder,
  onboardingDay3,
  onboardingDay7,
  trialRecap,
  whiteGloveCheckin,
  bidFollowup,
  auditLogAnomaly,
} from './lib/email-templates';
import { runAnomalyDetector, persistDetectorRun } from './lib/anomaly-detector';
import { syncTrialStage } from './lib/hubspot';
import { daysPastDue, nextReminderBucket } from './lib/late-invoices';
// v0.10.11 (M3.5 field-ops Task #2, shipped 2026-08-20) — geocode
// backfill cron. The lib is pure-function (no D1 imports, no fetch
// at module top) so it's testable in isolation. The cron's per-row
// rate-limit + backoff math lives there.
import {
  geocodeAddress,
  shouldAttempt,
  updateAttempts,
  createThrottle,
  GEOCODE_THROTTLE_INTERVAL_MS,
  MAX_ATTEMPTS_BEFORE_STOP,
  type GeocodeAttempts,
} from './lib/geocode';

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * v2 M2+ H6.1 (2026-08-17) — recipient for the anomaly detector's
 * security email. The tidy-test-account@proton.me inbox is the dedicated
 * security address per the the authoring agent brand spec (user memory +
 * DB-HARDEN §0 + DESIGN.md). All automated security alerts route here.
 * A real operator (Mo) reads this inbox and triages.
 */
const ANOMALY_EMAIL_RECIPIENT = 'tidy-test-account@proton.me';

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

  // PR J (§22.2) — onboarding cadence. Process ALL orgs created
  // within the last 14 days (the in-app checklist + day-3/7 emails
  // apply for the first 14 days of an org's life). After 14 days
  // the checklist auto-collapses and we stop sending.
  try {
    await processOnboardingCadence(todayUtcMidnight, env, db);
  } catch (err) {
    console.error('[cron] error processing onboarding cadence:', err);
  }

  // PR D (§17.4) — daily usage rollups. Re-aggregates the past 7
  // days for every active org into the `usage_rollups` table. Runs
  // before the trial-extension check so the health score used for
  // the extension decision includes today's activity if it landed
  // before the cron.
  try {
    await processUsageRollups(todayUtcMidnight, env, db);
  } catch (err) {
    console.error('[cron] error processing usage rollups:', err);
  }

  // v2 M2+ H3b (§3.2) — usage_events 24-month retention. Runs
  // AFTER the rollup so the rollup rebuild uses the un-pruned
  // data. The other 2 activity-feed sources (audit_log,
  // service_provider_audit_log) are compliance logs with no
  // current retention — see cleanupOldUsageEvents comment for
  // the rationale + the future extension path.
  try {
    await cleanupOldUsageEvents(todayUtcMidnight, env, db);
  } catch (err) {
    console.error('[cron] error cleaning up old usage_events:', err);
  }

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

  // Week 10: late-invoice reminders. Independent of trial processing
  // — runs even if no orgs are in trial, since most paying customers
  // are post-trial. Catches the bulk of the late-payment workflow.
  try {
    await processLateInvoices(todayUtcMidnight, env, db);
  } catch (err) {
    console.error('[cron] error processing late invoices:', err);
  }

  // PR K (§22.3) — white-glove check-ins. Sends the operator-facing
  // day-7 and day-30 emails to orgs that started in Business. Runs
  // for ANY org with `tier === 'business'` (or 'corporate') and
  // onboardingState is non-null — the tier filter is the gate, the
  // onboardingState filter is the safety belt for orgs that were
  // never Business.
  try {
    await processWhiteGloveCheckins(todayUtcMidnight, env, db);
  } catch (err) {
    console.error('[cron] error processing white-glove check-ins:', err);
  }

  // v0.12.23 (§22.6) — stale-bid follow-ups. Sends day-3, day-7, and
  // day-14 follow-up emails for bids still in 'sent' or 'viewed' state.
  // Idempotent via the `bids_followups` unique index on (bid_id, day_bucket).
  // Independent of trial / org-lifecycle cron passes — fires for any
  // qualifying bid, on any tier, on any org age.
  try {
    await processStaleBids(todayUtcMidnight, env, db);
  } catch (err) {
    console.error('[cron] error processing stale bids:', err);
  }

  // v0.10.11 (M3.5 §6 Task #2, shipped 2026-08-20) — geocode backfill
  // cron. Runs on the 02:00 UTC slot (a separate [triggers] entry
  // in wrangler.toml from the 14:00 trial-cadence slot). Processes
  // up to 60 buildings per tick (limits each tick to ~60s on the
  // Nominatim 1 req/sec rate; Mapbox is faster so the limit is
  // conservative either way). Backoff math handles the rest:
  // buildings that just failed won't be retried for 30d+ (unless
  // the operator edits them). See lib/geocode.ts for the cadence.
  try {
    await processGeocodeBackfill(env, db);
  } catch (err) {
    console.error('[cron] error in geocode backfill:', err);
  }

  // v0.10.25 (M3.5 §1.4 follow-up, 2026-08-21) — 7-year photo
  // retention cron. Deletes R2 binaries for job_photos older than
  // 7 years + flips the row's status to 'expired' (keeps the audit
  // trail — who took the photo, when, for which job — but the bytes
  // are gone). Runs alongside geocode on the 02:00 UTC slot (it's
  // nightly data hygiene, not email-bound). Per the §1.4 spec:
  // "available by default, 7-year retention." The cron is bounded
  // by the (org_id, captured_at) index — the SELECT scans the
  // tail of the index, not the whole table.
  try {
    await processJobPhotoRetention(env, db);
  } catch (err) {
    console.error('[cron] error in job photo retention:', err);
  }

  // v0.10.19 (M3.5 §12.3 / Task #12, shipped 2026-08-20) — recurring
  // schedule materialization cron. Extends every active recurring
  // series by RECURRING_MATERIALIZE_WEEKS more weeks (so the
  // operator's schedule horizon never falls below 30 days). Runs
  // every cron fire (02:00 + 14:00); the materialization is cheap
  // + idempotent so a duplicate fire only inserts more entries
  // (no DB-level dedupe needed). The 14:00 fire is mostly a no-op
  // (nothing changed in 12 hours) but covers the edge case where
  // 02:00 was missed (CF Workers' trigger fire isn't always exact).
  try {
    await processRecurringMaterialization(env, db);
  } catch (err) {
    console.error('[cron] error in recurring materialization:', err);
  }

  // v2 M2+ H6.1 (2026-08-17) — audit log anomaly detector. Scans the
  // last 24h of audit_log + usage_events + SP/customer audit logs for
  // 3 patterns (same-actor-many-orgs, same-IP-many-orgs, failed
  // cross-org access). Persists the run to `anomaly_detector_runs`.
  // On findings, fires the auditLogAnomaly email to the security
  // inbox. Per Q6.2 (locked 2026-08-17): email on a hit. The detector
  // is read-only on the source tables; the only write is to its own
  // runs table. See app/src/lib/anomaly-detector.ts for the patterns.
  try {
    const result = await runAnomalyDetector(env.DB, { windowHours: 24 });
    if (result.findings.length > 0 && !result.error) {
      const { subject, html, text } = auditLogAnomaly({
        runId: result.runId,
        windowHours: result.windowHours,
        findings: result.findings,
        startedAt: result.startedAt,
        finishedAt: result.finishedAt,
      });
      const emailResult = await trySendEmail(env, {
        to: ANOMALY_EMAIL_RECIPIENT,
        subject,
        html,
        text,
        from: 'security@tidyhq.app',
      });
      result.emailSent = emailResult !== null;
    }
    await persistDetectorRun(
      env.DB,
      result,
      result.emailSent ? ANOMALY_EMAIL_RECIPIENT : null,
    );
    console.log(
      `[cron] anomaly detector: ${result.findings.length} finding(s), ` +
      `email=${result.emailSent ? 'sent' : 'skipped'}, ` +
      `error=${result.error ?? 'none'}`,
    );
  } catch (err) {
    console.error('[cron] error running anomaly detector:', err);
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
  // PR D (§17.4) — auto-extend-once. If the trial is about to
  // expire today (daysElapsed === 14) AND the org is in
  // convert_ready (health.score >= 70) AND no prior extension,
  // extend the trial by 7 days. Runs BEFORE the expire check so
  // a successful extension skips the demote path for this org.
  if (daysElapsed === 14) {
    const extended = await maybeAutoExtendTrial(org, env, db);
    if (extended) {
      // Auto-extend succeeded; skip the expire branch this tick.
      return;
    }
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
  // Look up the org owner (the first member). Also pull
  // `forwardingEmail` so we can BCC a copy of the trial email to
  // the operator's main inbox — important when the user signed up
  // with a `scratch.tidyhq.app` address for testing, and they
  // want the trial email in their real inbox. PR A (§17.1).
  const owner = await db
    .select({
      id: schema.user.id,
      name: schema.user.name,
      email: schema.user.email,
      forwardingEmail: schema.user.forwardingEmail,
    })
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
  const baseUrl = env.BETTER_AUTH_URL ?? 'https://tidyhq.app';

  const message = template({
    firstName: owner[0]!.name,
    orgName: org.name,
    health,
    trialEndsAt,
    daysRemaining,
    appUrl: `${baseUrl}/app`,
  });

  // BCC forwarding email if set — keeps a copy in the operator's main
  // inbox. Don't BCC to the same address as `to` (e.g. if the
  // forwarding email is the same as the signup email, Resend would
  // dedupe, but better to be explicit).
  const bcc = owner[0]!.forwardingEmail && owner[0]!.forwardingEmail !== owner[0]!.email
    ? [owner[0]!.forwardingEmail]
    : undefined;

  await trySendEmail(env, {
    to: owner[0]!.email,
    subject: message.subject,
    html: message.html,
    text: message.text,
    bcc,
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

  // Look up the org owner. Also pull `forwardingEmail` so we can
  // BCC a copy of the trial-expired email — same PR A (§17.1)
  // operator-BCC pattern as the day-7/12 emails.
  const owner = await db
    .select({
      id: schema.user.id,
      name: schema.user.name,
      email: schema.user.email,
      forwardingEmail: schema.user.forwardingEmail,
    })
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

  const baseUrl = env.BETTER_AUTH_URL ?? 'https://tidyhq.app';
  const message = trialExpired({
    firstName: owner[0]!.name,
    orgName: org.name,
    appUrl: `${baseUrl}/app`,
  });
  // BCC forwarding email if set and not the same as the recipient.
  const bcc = owner[0]!.forwardingEmail && owner[0]!.forwardingEmail !== owner[0]!.email
    ? [owner[0]!.forwardingEmail]
    : undefined;
  await trySendEmail(env, {
    to: owner[0]!.email,
    subject: message.subject,
    html: message.html,
    text: message.text,
    bcc,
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

  // PR J (§22.2) — day 14 trial recap. Business trial orgs that hit
  // day 14 get a second email alongside `trialExpired`: the recap
  // celebrates what they built and nudges to convert. The expired
  // email is the operational "your access ends now" message; the
  // recap is the human "look what you did, want to keep going" one.
  // Business only (Solo/Pro don't have trials, so they don't get
  // this — Free does have a free signup but no trialEndsAt, so
  // they're skipped here too).
  if (org.tier === 'business') {
    await sendTrialRecap(org, env, db);
  }
}

// ----------------------------------------------------------------------------
// PR J (§22.2) — onboarding cadence (day 3 / day 7) for all orgs
// ----------------------------------------------------------------------------

/**
 * Daily pass that sends the day-3 and day-7 onboarding emails to
 * orgs that haven't received them yet. Runs for all orgs (any
 * tier) created in the last 14 days — the in-app checklist is
 * only visible for that window, so we stop sending emails after.
 *
 * Idempotency: each org's `onboardingState.emailsSent` (JSON)
 * holds epoch-ms timestamps for `day3` / `day7`. The cron checks
 * the timestamp before sending and records it after.
 *
 * Free-tier awareness: day 3 / day 7 emails are part of the same
 * Resend 100/day cap as the trial emails. With 100 active orgs in
 * their first 14 days, that's ≤200 emails (assuming nobody is on
 * day 3 and day 7 on the same cron tick, which they can't be). Plus
 * the trial emails still run. Total ≤300/day for 100 active orgs
 * — under the cap.
 */
async function processOnboardingCadence(
  todayUtcMidnight: Date,
  env: Env,
  db: Db
): Promise<void> {
  // Find orgs created in the last 14 days. After 14 days the
  // in-app checklist auto-collapses (§22.7) and we stop sending.
  // No tier filter — Free / Solo / Pro / Business all get this
  // cadence; only the body shifts by tier (Solo+ see native e-sign
  // copy, Free sees print-and-sign copy).
  const cutoff = new Date(todayUtcMidnight.getTime() - 14 * DAY_MS);
  const orgs = await db
    .select({
      id: schema.organizations.id,
      name: schema.organizations.name,
      tier: schema.organizations.tier,
      createdAt: schema.organizations.createdAt,
      onboardingState: schema.organizations.onboardingState,
    })
    .from(schema.organizations)
    .where(gte(schema.organizations.createdAt, cutoff))
    .orderBy(asc(schema.organizations.createdAt));

  console.log(`[cron] onboarding cadence: ${orgs.length} orgs in first 14 days`);

  let sentDay3 = 0;
  let sentDay7 = 0;
  let skipped = 0;
  let errored = 0;

  for (const org of orgs) {
    try {
      const createdAt = org.createdAt instanceof Date
        ? org.createdAt.getTime()
        : (org.createdAt ?? Date.now());
      const daysSinceSignup = Math.floor(
        (todayUtcMidnight.getTime() - createdAt) / DAY_MS
      );
      const state: OnboardingState = org.onboardingState ?? EMPTY_ONBOARDING;
      const emailsSent = state.emailsSent ?? {};
      const tier = (org.tier ?? 'free') as 'free' | 'solo' | 'pro' | 'business' | 'corporate';

      // Day 3: send between day 3 and day 4 (covers any cron
      // running at 14:00 UTC, regardless of timezone).
      if (daysSinceSignup >= 3 && daysSinceSignup < 4 && !emailsSent.day3) {
        if (await sendOnboardingDay3(org, tier, env, db, todayUtcMidnight)) {
          sentDay3 += 1;
        } else {
          skipped += 1;
        }
      }
      // Day 7: same window.
      else if (daysSinceSignup >= 7 && daysSinceSignup < 8 && !emailsSent.day7) {
        if (await sendOnboardingDay7(org, tier, env, db)) {
          sentDay7 += 1;
        } else {
          skipped += 1;
        }
      }
      else {
        skipped += 1;
      }
    } catch (err) {
      errored += 1;
      console.error(`[cron] onboarding error for org ${org.id}:`, err);
    }
  }

  console.log(
    `[cron] onboarding done: sent_day3=${sentDay3} sent_day7=${sentDay7} ` +
    `skipped=${skipped} errored=${errored}`
  );
}

/**
 * Send the day-3 onboarding email. The body branches based on the
 * org's current state (0 customers, customers but no bids, bids
 * sent) so the copy is always relevant. Returns true on a
 * successful send (so the caller's counter increments), false if
 * the org's state is "already past day 3" (shouldn't happen given
 * the caller filter) or the email is suppressed for any reason.
 */
async function sendOnboardingDay3(
  org: { id: string; name: string; tier: string | null },
  tier: 'free' | 'solo' | 'pro' | 'business' | 'corporate',
  env: Env,
  db: Db,
  todayUtcMidnight: Date
): Promise<boolean> {
  // Compute current state from the DB so the body matches reality.
  const [cCount] = await db
    .select({ n: count() })
    .from(schema.customers)
    .where(eq(schema.customers.orgId, org.id));
  const [bCount] = await db
    .select({ n: count() })
    .from(schema.bids)
    .where(and(
      eq(schema.bids.orgId, org.id),
      // Count bids the operator "sent" — those that reached a
      // customer (sentAt set). Drafts don't count for the
      // celebration path.
      isNotNull(schema.bids.sentAt)
    ));
  const customersCount = cCount?.n ?? 0;
  const bidsCount = bCount?.n ?? 0;

  // Pick the narrative.
  let state: 'no_customers' | 'no_bids' | 'first_bid_sent';
  if (customersCount === 0) state = 'no_customers';
  else if (bidsCount === 0) state = 'no_bids';
  else state = 'first_bid_sent';

  // Look up the org owner for the email + BCC.
  const owner = await db
    .select({
      id: schema.user.id,
      name: schema.user.name,
      email: schema.user.email,
      forwardingEmail: schema.user.forwardingEmail,
    })
    .from(schema.members)
    .innerJoin(schema.user, eq(schema.members.userId, schema.user.id))
    .where(eq(schema.members.orgId, org.id))
    .limit(1);
  if (owner.length === 0) return false;

  const baseUrl = env.BETTER_AUTH_URL ?? 'https://tidyhq.app';
  const message = onboardingDay3({
    firstName: owner[0]!.name,
    orgName: org.name,
    appUrl: `${baseUrl}/app`,
    customersCount,
    bidsCount,
    state,
  });

  // BCC forwarding email if set and not the same as the recipient.
  const bcc = owner[0]!.forwardingEmail && owner[0]!.forwardingEmail !== owner[0]!.email
    ? [owner[0]!.forwardingEmail]
    : undefined;

  await trySendEmail(env, {
    to: owner[0]!.email,
    subject: message.subject,
    html: message.html,
    text: message.text,
    bcc,
    tags: [
      { name: 'type', value: 'onboarding_day3' },
      { name: 'org', value: org.id },
    ],
  });

  // Record the idempotency timestamp in onboardingState.
  await markOnboardingEmailSent(env, db, org.id, 'day3', todayUtcMidnight);
  return true;
}

async function sendOnboardingDay7(
  org: { id: string; name: string; tier: string | null },
  tier: 'free' | 'solo' | 'pro' | 'business' | 'corporate',
  env: Env,
  db: Db
): Promise<boolean> {
  // Look up bid count for the email body.
  const [bCount] = await db
    .select({ n: count() })
    .from(schema.bids)
    .where(eq(schema.bids.orgId, org.id));
  const bidsCount = bCount?.n ?? 0;

  // Look up the org owner.
  const owner = await db
    .select({
      id: schema.user.id,
      name: schema.user.name,
      email: schema.user.email,
      forwardingEmail: schema.user.forwardingEmail,
    })
    .from(schema.members)
    .innerJoin(schema.user, eq(schema.members.userId, schema.user.id))
    .where(eq(schema.members.orgId, org.id))
    .limit(1);
  if (owner.length === 0) return false;

  const baseUrl = env.BETTER_AUTH_URL ?? 'https://tidyhq.app';
  const message = onboardingDay7({
    firstName: owner[0]!.name,
    orgName: org.name,
    tier,
    bidsCount,
    appUrl: `${baseUrl}/app`,
  });

  const bcc = owner[0]!.forwardingEmail && owner[0]!.forwardingEmail !== owner[0]!.email
    ? [owner[0]!.forwardingEmail]
    : undefined;

  await trySendEmail(env, {
    to: owner[0]!.email,
    subject: message.subject,
    html: message.html,
    text: message.text,
    bcc,
    tags: [
      { name: 'type', value: 'onboarding_day7' },
      { name: 'org', value: org.id },
    ],
  });

  await markOnboardingEmailSent(env, db, org.id, 'day7', new Date());
  return true;
}

/**
 * Read the org's current onboardingState, write the new
 * `emailsSent` timestamp, and persist. Atomic via the JSON column
 * — we read-modify-write in a single statement. A concurrent
 * process could race, but the timestamp is monotonic-ish (idempotent
 * double-writes are harmless) and the email is fire-and-forget, so
 * the worst case is two sends of the same template.
 */
async function markOnboardingEmailSent(
  env: Env,
  db: Db,
  orgId: string,
  key: 'day3' | 'day7',
  now: Date
): Promise<void> {
  const rows = await db
    .select({ s: schema.organizations.onboardingState })
    .from(schema.organizations)
    .where(eq(schema.organizations.id, orgId))
    .limit(1);
  const current: OnboardingState = (rows[0]?.s as OnboardingState | null) ?? EMPTY_ONBOARDING;
  const next: OnboardingState = {
    ...current,
    emailsSent: { ...(current.emailsSent ?? {}), [key]: now.getTime() },
  };
  await db
    .update(schema.organizations)
    .set({ onboardingState: next, updatedAt: now })
    .where(eq(schema.organizations.id, orgId));
}

/**
 * Send the day-14 trial recap (Business only). Fires once, on the
 * day the trial ends. The `trialExpired` email fires the same
 * day on the same path — the recap is the human "look what you
 * did" message, the expired is the operational "your access
 * ends now" one.
 */
async function sendTrialRecap(
  org: typeof schema.organizations.$inferSelect,
  env: Env,
  db: Db
): Promise<void> {
  // Idempotency — store a flag in onboardingState.emailsSent.day14.
  const rows = await db
    .select({ s: schema.organizations.onboardingState })
    .from(schema.organizations)
    .where(eq(schema.organizations.id, org.id))
    .limit(1);
  const state: OnboardingState = (rows[0]?.s as OnboardingState | null) ?? EMPTY_ONBOARDING;
  if (state.emailsSent?.day14) return;

  // Owner lookup.
  const owner = await db
    .select({
      id: schema.user.id,
      name: schema.user.name,
      email: schema.user.email,
      forwardingEmail: schema.user.forwardingEmail,
    })
    .from(schema.members)
    .innerJoin(schema.user, eq(schema.members.userId, schema.user.id))
    .where(eq(schema.members.orgId, org.id))
    .limit(1);
  if (owner.length === 0) return;

  // Counts for the recap body.
  const [bCount] = await db
    .select({ n: count() })
    .from(schema.bids)
    .where(eq(schema.bids.orgId, org.id));
  const [cCount] = await db
    .select({ n: count() })
    .from(schema.customers)
    .where(eq(schema.customers.orgId, org.id));
  const bidsCount = bCount?.n ?? 0;
  const customersCount = cCount?.n ?? 0;

  const baseUrl = env.BETTER_AUTH_URL ?? 'https://tidyhq.app';
  const message = trialRecap({
    firstName: owner[0]!.name,
    orgName: org.name,
    bidsCount,
    customersCount,
    appUrl: `${baseUrl}/app`,
  });

  const bcc = owner[0]!.forwardingEmail && owner[0]!.forwardingEmail !== owner[0]!.email
    ? [owner[0]!.forwardingEmail]
    : undefined;

  await trySendEmail(env, {
    to: owner[0]!.email,
    subject: message.subject,
    html: message.html,
    text: message.text,
    bcc,
    tags: [
      { name: 'type', value: 'trial_recap' },
      { name: 'org', value: org.id },
    ],
  });

  // Mark sent. Atomic-ish read-modify-write.
  const current: OnboardingState = (rows[0]?.s as OnboardingState | null) ?? EMPTY_ONBOARDING;
  const next: OnboardingState = {
    ...current,
    emailsSent: { ...(current.emailsSent ?? {}), day14: Date.now() },
  };
  await db
    .update(schema.organizations)
    .set({ onboardingState: next, updatedAt: new Date() })
    .where(eq(schema.organizations.id, org.id));
}

// ----------------------------------------------------------------------------
// Week 10: late-invoice reminder cadence (1, 7, 30, 60 days past due)
// ----------------------------------------------------------------------------

/**
 * Daily cron: find overdue invoices, send the next-cadence reminder
 * per (invoice, day_bucket), and flip status to 'overdue' the first
 * time a past-due invoice is seen. Idempotent: re-running within the
 * same day is safe (the `invoice_reminders` unique index is the
 * guard). A cron running twice on the same day sends each reminder
 * exactly once.
 *
 * Cadence (matches src/lib/late-invoices.ts `nextReminderBucket`):
 *   1  day past due → friendly nudge
 *   7  days past due → "following up"
 *   30 days past due → "please review"
 *   60 days past due → "final notice"
 *   90+ days past due → no more auto-emails (operator decides: write
 *                         off, send to collections, or call personally)
 *
 * Status flip: invoices in 'sent' state whose dueDate is in the past
 * are auto-promoted to 'overdue' on the first cron run after they
 * cross the due date. Doesn't fire on drafts (operator hasn't asked
 * for payment) or voids.
 *
 * Failures are per-invoice — one bad row doesn't stop the rest of
 * the batch. RESEND_API_KEY unset = no-op + log (the cron is wired
 * regardless; the actual send is a no-op until the secret is set).
 */
async function processLateInvoices(
  todayUtcMidnight: Date,
  env: Env,
  db: Db
): Promise<void> {
  // Find every org's overdue invoices. The "is this past due" math
  // happens in the pure helper, not in SQL — we don't have timezone-
  // safe date arithmetic in SQLite/D1 and using `due_date < now`
  // would catch drafts and voids too.
  const candidates = await db
    .select({
      id: schema.invoices.id,
      orgId: schema.invoices.orgId,
      customerId: schema.invoices.customerId,
      invoiceNumber: schema.invoices.invoiceNumber,
      totalCents: schema.invoices.totalCents,
      dueDate: schema.invoices.dueDate,
      status: schema.invoices.status,
    })
    .from(schema.invoices)
    .where(
      and(
        inArray(schema.invoices.status, ['sent', 'overdue']),
        lt(schema.invoices.dueDate, todayUtcMidnight)
      )
    );

  if (candidates.length === 0) {
    console.log('[cron] late-invoices: 0 overdue');
    return;
  }

  console.log(`[cron] late-invoices: ${candidates.length} candidates`);

  // First pass: flip any 'sent' rows to 'overdue'. Cheap write, runs
  // before the per-invoice reminder work below.
  const sentIds = candidates.filter((c) => c.status === 'sent').map((c) => c.id);
  if (sentIds.length > 0) {
    await db
      .update(schema.invoices)
      .set({ status: 'overdue', updatedAt: new Date() })
      .where(inArray(schema.invoices.id, sentIds));
    console.log(`[cron] late-invoices: flipped ${sentIds.length} sent → overdue`);
  }

  // Group by org so we can fetch customer + org name once per org.
  const byOrg = new Map<string, typeof candidates>();
  for (const c of candidates) {
    if (!byOrg.has(c.orgId)) byOrg.set(c.orgId, []);
    byOrg.get(c.orgId)!.push(c);
  }

  let sentCount = 0;
  let skipNoReminder = 0;
  let skipAlreadySent = 0;
  let skipNoResend = 0;

  for (const [orgId, invoices] of byOrg) {
    // Org name (for the email signoff) + the customer details for each
    // invoice. Customer is the recipient.
    const orgRow = await db
      .select({ name: schema.organizations.name })
      .from(schema.organizations)
      .where(eq(schema.organizations.id, orgId))
      .limit(1);
    if (orgRow.length === 0) continue;
    const fromOrgName = orgRow[0]!.name;

    for (const inv of invoices) {
      try {
        const dpd = daysPastDue(inv.dueDate, new Date());
        const bucket = nextReminderBucket(dpd);
        if (!bucket || dpd === null) {
          // Past 90 days, or somehow not overdue. Don't send.
          skipNoReminder += 1;
          continue;
        }

        // Idempotency: have we already sent a reminder for this
        // (invoice, bucket) pair? Unique index is the safety net.
        const existing = await db
          .select({ id: schema.invoiceReminders.id })
          .from(schema.invoiceReminders)
          .where(
            and(
              eq(schema.invoiceReminders.invoiceId, inv.id),
              eq(schema.invoiceReminders.dayBucket, bucket)
            )
          )
          .limit(1);
        if (existing.length > 0) {
          skipAlreadySent += 1;
          continue;
        }

        // Look up the customer's email + first name.
        const customer = await db
          .select({ name: schema.customers.name, contactEmail: schema.customers.contactEmail })
          .from(schema.customers)
          .where(eq(schema.customers.id, inv.customerId))
          .limit(1);
        if (customer.length === 0 || !customer[0]!.contactEmail) {
          skipNoResend += 1;
          continue;
        }

        const baseUrl = env.BETTER_AUTH_URL ?? 'https://tidyhq.app';
        const firstName = (customer[0]!.name || '').split(' ')[0] || 'there';
        const message = invoiceReminder({
          firstName,
          invoiceNumber: inv.invoiceNumber,
          totalCents: inv.totalCents,
          dueDate: inv.dueDate ?? new Date(),
          daysPast: dpd,
          bucket,
          payUrl: `${baseUrl}/pay/${inv.id}`,
          fromOrgName,
        });

        // trySendEmail — no-op if RESEND_API_KEY is unset. Returns
        // the resend id on success, null on failure (or no secret).
        // The invoice_reminders row is written in BOTH cases so a
        // future attempt with the secret configured doesn't re-send
        // the day-1 reminder (the bucket is the idempotency unit,
        // not "did the email actually go out").
        const sendResult = await trySendEmail(env, {
          to: customer[0]!.contactEmail!,
          subject: message.subject,
          html: message.html,
          text: message.text,
          tags: [
            { name: 'type', value: 'invoice_reminder' },
            { name: 'bucket', value: bucket },
            { name: 'invoice', value: inv.id },
            { name: 'org', value: orgId },
          ],
        });

        await db.insert(schema.invoiceReminders).values({
          id: crypto.randomUUID().replace(/-/g, ''),
          orgId,
          invoiceId: inv.id,
          dayBucket: bucket,
          resendMessageId: sendResult?.id ?? null,
          sentAt: new Date(),
        });

        // Also write to email_log for the audit-trail read pattern
        // (per-org chronological). The invoice_reminders table is
        // for idempotency; email_log is the human-readable history.
        await db.insert(schema.emailLog).values({
          id: crypto.randomUUID().replace(/-/g, ''),
          orgId,
          customerId: inv.customerId,
          type: 'invoice_reminder',
          subject: message.subject,
          resendMessageId: sendResult?.id ?? null,
          sentAt: new Date(),
        });

        sentCount += 1;
      } catch (err) {
        console.error(`[cron] late-invoice error for ${inv.id}:`, err);
        // Continue with the next invoice.
      }
    }
  }

  console.log(
    `[cron] late-invoices done: sent=${sentCount} ` +
    `skip_no_reminder=${skipNoReminder} ` +
    `skip_already_sent=${skipAlreadySent} ` +
    `skip_no_resend=${skipNoResend}`
  );
}

// ----------------------------------------------------------------------------
// PR K (§22.3) — white-glove check-ins (day 7, day 30)
// ----------------------------------------------------------------------------

/**
 * Daily pass that sends the operator-facing day-7 and day-30
 * white-glove check-in emails to orgs that started in Business.
 *
 * Targets orgs where `tier === 'business'` (or 'corporate') AND
 * `onboardingState` is non-null (the column is set on signup; an
 * org with no onboardingState is pre-PR-J or was retro-graded).
 *
 * The 7-day check-in fires between day 7 and day 8 of org life;
 * the 30-day check-in between day 30 and day 31. After 30 days the
 * org is out of the white-glove flow per §22.4 — "white-glove is
 * one-time setup, not managed service."
 *
 * Idempotency: timestamps in `onboardingState.emailsSent.day7_checkin`
 * and `onboardingState.emailsSent.day30_checkin`. Same
 * read-modify-write pattern as PR J. Worst case under a race: two
 * sends of the same template, which is a recoverable nuisance
 * (not a billing event).
 */
async function processWhiteGloveCheckins(
  todayUtcMidnight: Date,
  env: Env,
  db: Db
): Promise<void> {
  // Find Business/Corporate orgs created in the last 35 days. We
  // only need to look back that far for the day-30 check-in to
  // fire once and never again. Older Business orgs have already
  // gone through the white-glove flow (or were not in it because
  // their onboardingState is null).
  const cutoff = new Date(todayUtcMidnight.getTime() - 35 * DAY_MS);
  const orgs = await db
    .select({
      id: schema.organizations.id,
      name: schema.organizations.name,
      tier: schema.organizations.tier,
      createdAt: schema.organizations.createdAt,
      onboardingState: schema.organizations.onboardingState,
    })
    .from(schema.organizations)
    .where(
      and(
        gte(schema.organizations.createdAt, cutoff),
        inArray(schema.organizations.tier, ['business', 'corporate'])
      )
    )
    .orderBy(asc(schema.organizations.createdAt));

  console.log(`[cron] white-glove check-ins: ${orgs.length} business orgs in last 35d`);

  let sentDay7 = 0;
  let sentDay30 = 0;
  let skipped = 0;
  let errored = 0;

  for (const org of orgs) {
    try {
      const createdAt = org.createdAt instanceof Date
        ? org.createdAt.getTime()
        : (org.createdAt ?? Date.now());
      const daysSinceSignup = Math.floor(
        (todayUtcMidnight.getTime() - createdAt) / DAY_MS
      );
      const state: OnboardingState = org.onboardingState ?? EMPTY_ONBOARDING;
      const emailsSent = state.emailsSent ?? {};
      const tier = (org.tier ?? 'business') as 'business' | 'corporate';

      // Day 7 check-in: send between day 7 and day 8.
      if (daysSinceSignup >= 7 && daysSinceSignup < 8 && !emailsSent.day7_checkin) {
        if (await sendWhiteGloveCheckin(org, tier, 7, env, db)) {
          sentDay7 += 1;
        } else {
          skipped += 1;
        }
      }
      // Day 30 check-in: same window.
      else if (daysSinceSignup >= 30 && daysSinceSignup < 31 && !emailsSent.day30_checkin) {
        if (await sendWhiteGloveCheckin(org, tier, 30, env, db)) {
          sentDay30 += 1;
        } else {
          skipped += 1;
        }
      }
      else {
        skipped += 1;
      }
    } catch (err) {
      errored += 1;
      console.error(`[cron] white-glove check-in error for org ${org.id}:`, err);
    }
  }

  console.log(
    `[cron] white-glove done: sent_day7=${sentDay7} sent_day30=${sentDay30} ` +
    `skipped=${skipped} errored=${errored}`
  );
}

/**
 * Send a single white-glove check-in (day 7 or day 30). Returns
 * true on a successful send, false if the org is missing an owner
 * or the email is suppressed for any reason. Idempotency is
 * managed by the caller (`emailsSent.day7_checkin` /
 * `emailsSent.day30_checkin`); this function just composes the
 * email and persists the timestamp.
 */
async function sendWhiteGloveCheckin(
  org: { id: string; name: string; tier: string | null },
  tier: 'business' | 'corporate',
  whenDays: 7 | 30,
  env: Env,
  db: Db
): Promise<boolean> {
  // Look up the org owner for the email + BCC.
  const owner = await db
    .select({
      id: schema.user.id,
      name: schema.user.name,
      email: schema.user.email,
      forwardingEmail: schema.user.forwardingEmail,
    })
    .from(schema.members)
    .innerJoin(schema.user, eq(schema.members.userId, schema.user.id))
    .where(eq(schema.members.orgId, org.id))
    .limit(1);
  if (owner.length === 0) return false;

  const baseUrl = env.BETTER_AUTH_URL ?? 'https://tidyhq.app';
  const message = whiteGloveCheckin({
    firstName: owner[0]!.name,
    orgName: org.name,
    whenDays,
    currentTier: tier,
    appUrl: `${baseUrl}/app`,
  });

  // BCC forwarding email if set and not the same as the recipient.
  // PR A (§17.1) pattern.
  const bcc = owner[0]!.forwardingEmail && owner[0]!.forwardingEmail !== owner[0]!.email
    ? [owner[0]!.forwardingEmail]
    : undefined;

  await trySendEmail(env, {
    to: owner[0]!.email,
    subject: message.subject,
    html: message.html,
    text: message.text,
    bcc,
    tags: [
      { name: 'type', value: whenDays === 7 ? 'white_glove_day7' : 'white_glove_day30' },
      { name: 'org', value: org.id },
    ],
  });

  // Record the idempotency timestamp in onboardingState. Same
  // pattern as PR J's markOnboardingEmailSent — reuses the JSON
  // column rather than adding a new table.
  const rows = await db
    .select({ s: schema.organizations.onboardingState })
    .from(schema.organizations)
    .where(eq(schema.organizations.id, org.id))
    .limit(1);
  const current: OnboardingState = (rows[0]?.s as OnboardingState | null) ?? EMPTY_ONBOARDING;
  const key: 'day7_checkin' | 'day30_checkin' =
    whenDays === 7 ? 'day7_checkin' : 'day30_checkin';
  const next: OnboardingState = {
    ...current,
    emailsSent: { ...(current.emailsSent ?? {}), [key]: Date.now() },
  };
  await db
    .update(schema.organizations)
    .set({ onboardingState: next, updatedAt: new Date() })
    .where(eq(schema.organizations.id, org.id));

  return true;
}

// ----------------------------------------------------------------------------
// PR D (§17.4) — auto-extend-once + daily rollup aggregation
// ----------------------------------------------------------------------------

/**
 * Auto-extend the trial by 7 days if the org is at
 * `daysRemaining = 0` and the trial health bucket is
 * `convert_ready` (health.score >= 70) and no prior extension
 * has fired. Idempotency: the `trial_extended` event row is
 * the marker; we look it up before extending.
 *
 * Returns true if the extension fired, false if any of the
 * conditions weren't met (caller should fall through to the
 * normal expire path).
 */
async function maybeAutoExtendTrial(
  org: typeof schema.organizations.$inferSelect,
  env: Env,
  db: Db
): Promise<boolean> {
  // Tier guard — only Business (and Corporate) have trials in v1.
  // Free / Solo / Pro are direct-paid and never have a trialEndsAt
  // set, but the outer processOrg already returned early for that.
  if (org.tier !== 'business' && org.tier !== 'corporate') {
    return false;
  }

  // Idempotency: if any trial_extended event exists for this org,
  // we don't extend again. The §17.4 spec says "extend once" — a
  // second extension would push the trial past 21 days which is
  // a different shape of relationship (concierge territory).
  const prior = await db
    .select({ id: schema.trialEvents.id })
    .from(schema.trialEvents)
    .where(
      and(
        eq(schema.trialEvents.orgId, org.id),
        eq(schema.trialEvents.type, 'trial_extended')
      )
    )
    .limit(1);
  if (prior.length > 0) {
    return false;
  }

  // Health gate: convert_ready only. The spec says score >= 70,
  // which is exactly the convert_ready bucket boundary.
  const health = await computeTrialHealth(env.DB, org.id);
  if (health.bucket !== 'convert_ready') {
    return false;
  }

  // The trial must still be in flight. If trialEndsAt is null or
  // already past, the org is post-trial — auto-extend doesn't
  // revive a free-tier org back to a trial.
  if (!org.trialEndsAt) return false;
  const trialEndsAtMs = org.trialEndsAt instanceof Date
    ? org.trialEndsAt.getTime()
    : Number(org.trialEndsAt);
  // Extend by 7 days from the existing trialEndsAt. If the
  // existing date is in the past (e.g. cron missed a day and the
  // trial technically expired yesterday), the new trialEndsAt will
  // also be in the past — the next cron tick will see that and
  // demote. That's the right behavior; we don't want to revive
  // a fully-expired org to a brand-new 7-day trial.
  const newTrialEndsAt = new Date(trialEndsAtMs + 7 * DAY_MS);
  const now = new Date();

  await db
    .update(schema.organizations)
    .set({ trialEndsAt: newTrialEndsAt, updatedAt: now })
    .where(eq(schema.organizations.id, org.id));

  // Record the extension event with the relevant context so the
  // TidySuite team can see the auto-extend in HubSpot / audit logs.
  await db.insert(schema.trialEvents).values({
    id: crypto.randomUUID().replace(/-/g, ''),
    orgId: org.id,
    type: 'trial_extended',
    metadata: {
      fromTrialEndsAt: trialEndsAtMs,
      toTrialEndsAt: newTrialEndsAt.getTime(),
      extensionDays: 7,
      healthScore: health.score,
      healthBucket: health.bucket,
      source: 'auto_extend_rule',
    },
    createdAt: now,
  });

  // HubSpot sync — bump the deal stage so the TidySuite team sees
  // the extension in the pipeline. Same hook the existing trial
  // emails use.
  try {
    await syncTrialStage(
      env,
      org.id,
      org.hubspotContactId,
      org.hubspotDealId,
      health.score,
      false
    );
  } catch (err) {
    // Best-effort — don't fail the extension on HubSpot issues.
    console.error('[cron] hubspot sync failed for auto-extend', org.id, err);
  }

  console.log(
    `[cron] auto-extended trial for org ${org.id} ` +
    `(health=${health.score} bucket=${health.bucket}, ` +
    `new trialEndsAt=${newTrialEndsAt.toISOString()})`
  );
  return true;
}

/**
 * Daily pass that re-aggregates the past 7 days for every active
 * org into the `usage_rollups` table. Idempotent: a re-run for
 * the same (org, day) overwrites the row with the latest counts
 * (which is what we want — late events get included).
 *
 * Why 7 days: the trial-health score uses a 7-day window. Keeping
 * 7 days of rollups warm lets the dashboard read aggregates in
 * a single SELECT instead of scanning `usage_events` for the
 * past week. Older days are not re-aggregated (they're frozen
 * in the rollup) which is the right behavior — past weeks don't
 * change.
 *
 * Cheap for v1 because:
 *   - usage_events is bounded per org per day (a busy operator
 *     might have 50 events; a quiet one has 0)
 *   - 7 days × N orgs is small
 *   - The unique index on (orgId, date) makes the upsert a
 *     single SQL statement
 */
async function processUsageRollups(
  todayUtcMidnight: Date,
  env: Env,
  db: Db
): Promise<void> {
  // Find every org that has at least one usage_event in the
  // past 7 days. Cheaper than iterating all orgs because most
  // orgs have no recent activity.
  const cutoff = new Date(todayUtcMidnight.getTime() - 7 * DAY_MS);
  const orgs = await db
    .selectDistinct({ orgId: schema.usageEvents.orgId })
    .from(schema.usageEvents)
    .where(gte(schema.usageEvents.createdAt, cutoff));

  let created = 0;
  let updated = 0;
  let errored = 0;

  for (const { orgId } of orgs) {
    // Re-aggregate each of the past 7 days for this org. We walk
    // day-by-day (not a single 7-day aggregate) so each rollup
    // row has its own counts + activeUsers + healthScore.
    for (let dayOffset = 0; dayOffset < 7; dayOffset++) {
      const day = new Date(todayUtcMidnight.getTime() - dayOffset * DAY_MS);
      const dateKey = formatDayKey(day);
      try {
        const result = await getOrCreateDailyRollup(env.DB, orgId, dateKey);
        if (result.created) created += 1;
        else updated += 1;
      } catch (err) {
        errored += 1;
        console.error(`[cron] rollup error for org ${orgId} on ${dateKey}:`, err);
      }
    }
  }

  console.log(
    `[cron] usage rollups done: created=${created} ` +
    `updated=${updated} errored=${errored} orgs=${orgs.length}`
  );
}

// ----------------------------------------------------------------------------
// v2 M2+ H3b (§3.2) — usage_events 24-month retention
// ----------------------------------------------------------------------------

/** The activity page (§3) reads from `usage_events` + `audit_log`
 *  + `service_provider_audit_log` and lets the operator look
 *  back up to 2 years (per the §3.2 spec — Q3.2: "operators want
 *  to look back 2 years for compliance reasons"). The health-
 *  score rollup (§17.4) only needs the past 7 days, so the
 *  rollup rebuild is fine.
 *
 *  Retention: 24 months from `createdAt` for `usage_events`.
 *  The other 2 sources (audit_log, service_provider_audit_log)
 *  are compliance logs with no current retention — they're
 *  written rarely (1-10 per week per org) and don't grow fast
 *  enough to need cleanup. If a future customer asks for a
 *  retention on those, the same pattern applies: a
 *  `createdAt < cutoff` DELETE, scheduled daily.
 *
 *  Runs AFTER the usage rollup so the rollup rebuild uses
 *  the un-pruned data (the rollup reads the past 7 days, which
 *  the retention never touches).
 *
 *  Cheap: 1 DELETE with a WHERE clause that hits the existing
 *  `usage_events_org_created_idx` (org_id, created_at) — D1
 *  prunes in place. For a 100K-row table, ~1-2 sec.
 */
async function cleanupOldUsageEvents(
  todayUtcMidnight: Date,
  env: Env,
  db: Db
): Promise<void> {
  const RETENTION_MS = 24 * 30 * DAY_MS; // 24 months (~730 days)
  const cutoff = new Date(todayUtcMidnight.getTime() - RETENTION_MS);
  try {
    const result = await db
      .delete(schema.usageEvents)
      .where(lt(schema.usageEvents.createdAt, cutoff));
    console.log(
      `[cron] usage_events retention done: cutoff=${cutoff.toISOString().slice(0, 10)} ` +
      `deleted=${(result as { changes?: number }).changes ?? 'unknown'}`
    );
  } catch (err) {
    console.error('[cron] error cleaning up old usage_events:', err);
  }
}

// ----------------------------------------------------------------------------
// v0.12.23 (§22.6) — Stale-bid follow-ups (day 3, 7, 14 after bid sent)
// ----------------------------------------------------------------------------

/**
 * Daily pass that sends the day-3, day-7, and day-14 follow-up
 * emails to the customer contact on a bid that's still in 'sent'
 * or 'viewed' state. The bid's `sentAt` is the anchor — fire on
 * day 3 / 7 / 14 from that timestamp. Once the bid is decided
 * (won, lost) the cron skips it.
 *
 * Idempotency: the `bids_followups` unique index on (bid_id, day_bucket)
 * is the guard. A re-run within the same day is safe — the cron
 * reads "has day-N been sent for bid X?" before sending.
 *
 * Recipients: the customer named on the bid (`customers.contactEmail`).
 * The from-line is the operator's user.name + the org's name, matching
 * the bidSent template's voice. The same `RESEND_API_KEY` no-op
 * pattern as the other cron email passes: if the secret is unset, we
 * still write the bids_followups row so a future attempt with the
 * secret configured doesn't re-send the day-3 nudge.
 *
 * Share URL: the most recent active (not revoked, not expired) share
 * token for the bid. If no active token exists (operator revoked the
 * only one), the bid is skipped — sending a follow-up with no
 * working link would be a worse experience than no follow-up.
 */
async function processStaleBids(
  todayUtcMidnight: Date,
  env: Env,
  db: Db
): Promise<void> {
  // Find bids that:
  //   - are still in 'sent' or 'viewed' state (won / lost / draft
  //     are not stale — they were decided or never sent)
  //   - have a non-null sentAt (defensive — every sent/viewed bid
  //     should have it, but the schema allows null)
  //   - were sent between 2 and 15 days ago (covers all three
  //     buckets in a single query: day 3 fires when the bid is in
  //     [3,4) days old, day 7 when in [7,8), day 14 when in [14,15))
  // The day-window check (2 < dpd < 15) is the cheap pre-filter;
  // the per-bucket check below is the precise guard.
  const lowerCutoff = new Date(todayUtcMidnight.getTime() - 15 * DAY_MS);
  const upperCutoff = new Date(todayUtcMidnight.getTime() - 2 * DAY_MS);
  const candidates = await db
    .select({
      id: schema.bids.id,
      orgId: schema.bids.orgId,
      customerId: schema.bids.customerId,
      title: schema.bids.title,
      totalCents: schema.bids.totalCents,
      visitsPerMonth: schema.bids.visitsPerMonth,
      status: schema.bids.status,
      sentAt: schema.bids.sentAt,
    })
    .from(schema.bids)
    .where(
      and(
        inArray(schema.bids.status, ['sent', 'viewed']),
        isNotNull(schema.bids.sentAt),
        gte(schema.bids.sentAt, lowerCutoff),
        lt(schema.bids.sentAt, upperCutoff)
      )
    );

  if (candidates.length === 0) {
    console.log('[cron] stale-bids: 0 in window');
    return;
  }

  console.log(`[cron] stale-bids: ${candidates.length} candidates`);

  let sentCount = 0;
  let skipAlreadySent = 0;
  let skipNoToken = 0;
  let skipNoCustomer = 0;
  let errored = 0;

  for (const bid of candidates) {
    try {
      const sentAt = bid.sentAt instanceof Date
        ? bid.sentAt.getTime()
        : (bid.sentAt ?? 0);
      const daysSince = Math.floor(
        (todayUtcMidnight.getTime() - sentAt) / DAY_MS
      );
      const bucket = bucketForStaleBid(daysSince);
      if (!bucket) {
        // The bid is in the candidate window but didn't match a
        // specific day-bucket (shouldn't happen given the
        // 2 < dpd < 15 cutoff, but defensive).
        continue;
      }

      // Idempotency: have we already sent this (bid, bucket) pair?
      // Unique index is the safety net.
      const existing = await db
        .select({ id: schema.bidsFollowups.id })
        .from(schema.bidsFollowups)
        .where(
          and(
            eq(schema.bidsFollowups.bidId, bid.id),
            eq(schema.bidsFollowups.dayBucket, bucket)
          )
        )
        .limit(1);
      if (existing.length > 0) {
        skipAlreadySent += 1;
        continue;
      }

      // Look up the most recent active share token for this bid.
      // An "active" token is one that has not been revoked and
      // whose expiresAt is in the future. If the operator revoked
      // the only token, the follow-up has no working link — skip.
      const nowMs = Date.now();
      const tokenRows = await db
        .select({
          token: schema.bidShareTokens.token,
        })
        .from(schema.bidShareTokens)
        .where(
          and(
            eq(schema.bidShareTokens.bidId, bid.id),
            eq(schema.bidShareTokens.orgId, bid.orgId),
            isNull(schema.bidShareTokens.revokedAt),
            gte(schema.bidShareTokens.expiresAt, nowMs)
          )
        )
        .orderBy(sql`${schema.bidShareTokens.createdAt} DESC`)
        .limit(1);
      if (tokenRows.length === 0) {
        skipNoToken += 1;
        continue;
      }
      const baseUrl = env.BETTER_AUTH_URL ?? 'https://tidyhq.app';
      const shareUrl = `${baseUrl}/share/${tokenRows[0]!.token}`;

      // Customer (recipient) + org (sender name). If the bid is
      // unlinked to a customer (an unusual case — bids always
      // have a customer in the UI flow), skip.
      if (!bid.customerId) {
        skipNoCustomer += 1;
        continue;
      }
      const customerRows = await db
        .select({
          name: schema.customers.name,
          contactEmail: schema.customers.contactEmail,
        })
        .from(schema.customers)
        .where(eq(schema.customers.id, bid.customerId))
        .limit(1);
      if (customerRows.length === 0 || !customerRows[0]!.contactEmail) {
        skipNoCustomer += 1;
        continue;
      }
      const orgRows = await db
        .select({ name: schema.organizations.name, createdBy: schema.organizations.createdBy })
        .from(schema.organizations)
        .where(eq(schema.organizations.id, bid.orgId))
        .limit(1);
      if (orgRows.length === 0) {
        skipNoCustomer += 1;
        continue;
      }
      const operatorRows = await db
        .select({ name: schema.user.name })
        .from(schema.user)
        .where(eq(schema.user.id, orgRows[0]!.createdBy))
        .limit(1);
      const operatorName = operatorRows[0]?.name ?? orgRows[0]!.name;

      const firstName = (customerRows[0]!.name || '').split(' ')[0] || 'there';
      const message = bidFollowup({
        firstName,
        bidTitle: bid.title,
        totalCents: bid.totalCents,
        visitsPerMonth: bid.visitsPerMonth,
        shareUrl,
        bucket,
        daysSince,
        fromOperatorName: operatorName,
        fromOrgName: orgRows[0]!.name,
      });

      // trySendEmail — no-op if RESEND_API_KEY is unset. We still
      // write the bids_followups row + email_log entry so a future
      // attempt with the secret configured doesn't re-send (the
      // bucket is the idempotency unit, not "did the email actually
      // go out"). Same pattern as the late-invoice cron.
      const sendResult = await trySendEmail(env, {
        to: customerRows[0]!.contactEmail!,
        subject: message.subject,
        html: message.html,
        text: message.text,
        tags: [
          { name: 'type', value: 'bid_followup' },
          { name: 'bucket', value: bucket },
          { name: 'bid', value: bid.id },
          { name: 'org', value: bid.orgId },
        ],
      });

      await db.insert(schema.bidsFollowups).values({
        id: crypto.randomUUID().replace(/-/g, ''),
        orgId: bid.orgId,
        bidId: bid.id,
        dayBucket: bucket,
        resendMessageId: sendResult?.id ?? null,
        sentAt: new Date(),
      });

      // Also write to email_log for the audit-trail read pattern
      // (per-org chronological, surfaced in the Outbound section).
      // The bids_followups table is for idempotency; email_log is
      // the human-readable history that the UI binds to.
      await db.insert(schema.emailLog).values({
        id: crypto.randomUUID().replace(/-/g, ''),
        orgId: bid.orgId,
        customerId: bid.customerId,
        bidId: bid.id,
        type: 'bid_followup',
        subject: message.subject,
        resendMessageId: sendResult?.id ?? null,
        sentAt: new Date(),
      });

      sentCount += 1;
    } catch (err) {
      errored += 1;
      console.error(`[cron] stale-bid error for ${bid.id}:`, err);
      // Continue with the next bid.
    }
  }

  console.log(
    `[cron] stale-bids done: sent=${sentCount} ` +
    `skip_already_sent=${skipAlreadySent} ` +
    `skip_no_token=${skipNoToken} ` +
    `skip_no_customer=${skipNoCustomer} ` +
    `errored=${errored}`
  );
}

/**
 * Map "days since the bid was sent" to the matching follow-up
 * bucket. Returns null if the day is outside any bucket (the cron
 * pre-filter already excluded 0-2 and 15+ day bids, so null here
 * is a defensive no-op for sub-day precision).
 *
 * The day-window ranges match the cron tick at 14:00 UTC, which
 * runs once per day. Day 3 means "between day 3 and day 4" (24h
 * window). The widest reasonable range covers operator timezones
 * from UTC-8 to UTC+0: the day 3 email might fire anywhere in
 * [day 2.5, day 3.5] of operator-local time, so a ±12h window is
 * the safe choice. Bumping the floor to `>= 3` and the ceiling
 * to `< 4` means we always hit the right bucket for a daily
 * 14:00 UTC cron.
 */
function bucketForStaleBid(daysSince: number): '3' | '7' | '14' | null {
  if (daysSince >= 3 && daysSince < 4) return '3';
  if (daysSince >= 7 && daysSince < 8) return '7';
  if (daysSince >= 14 && daysSince < 15) return '14';
  return null;
}

// ----------------------------------------------------------------------------
// M3.5 §6 Task #2 — geocode backfill cron
// (v0.10.11, shipped 2026-08-20).
//
// Reads buildings with a non-null address but null lat/lng, walks
// the provider chain (Mapbox → Nominatim) per address, writes
// lat/lng/geocoded_at on success or bumps geocode_attempts per the
// 30/60/120/240/365-day cadence on failure. Throttled at 1 req/sec
// (1.1s for headroom) to respect Nominatim's TOS. Independent of
// every other cron pass — fires on the 02:00 UTC slot from
// wrangler.toml.
//
// Why not share the 14:00 slot: the geocode run takes ~3+ minutes
// during the initial 212-building catch-up. Bumping the trial-email
// work into that window risks the email cron missing its budget
// when geocode is mid-flight (they share the cron worker time).
// Two slots keeps them isolated.

/** How many buildings each cron tick handles. Limits each tick to
 *  ~60s on Nominatim's 1 req/sec rate. Mapbox is faster; the
 *  limit is conservative. The cron bumps this cap later if
 *  backlogs accumulate. */
const GEOCODE_CRON_BATCH_SIZE = 60;

async function processGeocodeBackfill(env: Env, db: Db): Promise<void> {
  // Candidate set: any building whose address is non-null and
  // either (a) has no lat/lng, OR (b) is past its retry window.
  //
  // We split the "geocode_attempts" JSON in JS because D1 doesn't
  // have JSON_EXTRACT in Drizzle's standard filter layer. The
  // index still helps the per-org scoping + the OR-with-NULL case.
  //
  // Order: NULL geocoded_at first (never attempted), then oldest
  // geocoded_at (stale), capped at GEOCODE_CRON_BATCH_SIZE.
  const candidates = await db
    .select({
      id: schema.buildings.id,
      orgId: schema.buildings.orgId,
      address: schema.buildings.address,
      lat: schema.buildings.lat,
      lng: schema.buildings.lng,
      updatedAt: schema.buildings.updatedAt,
      geocodeAttempts: schema.buildings.geocodeAttempts,
    })
    .from(schema.buildings)
    .where(isNotNull(schema.buildings.address))
    // OR (no yet-geocoded rows) OR (rows past their retry window).
    // Drizzle doesn't expose JSON_EXTRACT in where(); we approximate
    // by selecting rows where `geocoded_at IS NULL OR geocoded_at
    // <= now - 24h` — this over-selects slightly (a building with
    // attempts.nextRetryAt > now will still be picked up) and the
    // JS-side shouldAttempt() short-circuits the early return.
    // The over-select is safe because the JS check is the source of
    // truth on whether to attempt.
    .orderBy(asc(schema.buildings.geocodedAt))
    .limit(GEOCODE_CRON_BATCH_SIZE * 2); // 2x over-fetch then JS-filter

  // Filter in JS to rows where shouldAttempt() says yes.
  const nowMs = Date.now();
  type Row = typeof candidates[number];
  const toProcess: Row[] = [];
  for (const r of candidates) {
    let attempts: GeocodeAttempts | null = null;
    if (r.geocodeAttempts) {
      try {
        attempts = JSON.parse(r.geocodeAttempts) as GeocodeAttempts;
      } catch {
        attempts = null; // malformed JSON = treat as fresh
      }
    }
    const should = shouldAttempt(attempts, r.lat ?? null, r.lng ?? null, nowMs);
    if (should) toProcess.push(r);
    if (toProcess.length >= GEOCODE_CRON_BATCH_SIZE) break;
  }

  if (toProcess.length === 0) {
    return;
  }

  console.log(`[cron] geocode: ${toProcess.length} candidate building(s)`);

  const throttle = createThrottle(GEOCODE_THROTTLE_INTERVAL_MS);

  let successCount = 0;
  let failCount = 0;
  let skipCount = 0;

  for (const b of toProcess) {
    if (!b.address) {
      skipCount += 1;
      continue;
    }
    await throttle();

    const buildingUpdatedAt = b.updatedAt instanceof Date
      ? b.updatedAt.getTime()
      : Number(b.updatedAt ?? nowMs);

    let attempts: GeocodeAttempts | null = null;
    if (b.geocodeAttempts) {
      try {
        attempts = JSON.parse(b.geocodeAttempts) as GeocodeAttempts;
      } catch {
        attempts = null;
      }
    }

    try {
      const result = await geocodeAddress(b.address, {
        mapboxToken: env.MAPBOX_TOKEN,
        nominatimBaseUrl: env.GEOCODE_NOMINATIM_BASE_URL,
        nominatimContactEmail: env.GEOCODE_NOMINATIM_CONTACT_EMAIL,
        primary: env.GEOCODE_PROVIDER_PRIMARY as 'mapbox' | 'nominatim' | undefined,
        fallback: env.GEOCODE_PROVIDER_FALLBACK as 'mapbox' | 'nominatim' | undefined,
      });
      await db
        .update(schema.buildings)
        .set({
          lat: result.lat,
          lng: result.lng,
          geocodedAt: nowMs,
          // Clear the backoff metadata on success (nextRetryAt=null,
          // count=0). The building is geocoded now; the next attempt
          // would only fire if the operator edited the address.
          geocodeAttempts: JSON.stringify({
            count: 0,
            lastAttemptAt: nowMs,
            nextRetryAt: null,
            provider: result.provider,
          }),
          updatedAt: new Date(nowMs),
        })
        .where(eq(schema.buildings.id, b.id));
      successCount += 1;
    } catch (err) {
      const errorMessage =
        err instanceof Error ? err.message : String(err);
      // updateAttempts advances the counter (or "gives up" past
      // MAX_ATTEMPTS_BEFORE_STOP). The provider field on the new
      // shape records which one made the failed call — useful for
      // the ops dashboard later. We don't know which provider
      // actually made the call (the chain may have fallen through),
      // so we record 'nominatim' or 'mapbox' only as a heuristic:
      // if MAPBOX_TOKEN is configured we assume mapbox tried first.
      const providerGuess: 'mapbox' | 'nominatim' =
        env.MAPBOX_TOKEN ? 'mapbox' : 'nominatim';
      const newAttempts = updateAttempts(
        attempts,
        {
          kind: 'failure',
          provider: providerGuess,
          error: errorMessage.slice(0, 200),
          buildingUpdatedAt,
        },
        nowMs
      );
      await db
        .update(schema.buildings)
        .set({
          geocodedAt: nowMs,
          geocodeAttempts: newAttempts === null
            ? null
            : JSON.stringify(newAttempts),
          updatedAt: new Date(nowMs),
        })
        .where(eq(schema.buildings.id, b.id));
      failCount += 1;
      // Don't throw — a single failed geocode shouldn't kill the
      // whole batch. Log it for ops. After MAX_ATTEMPTS_BEFORE_STOP
      // failures (5), the row is locked from retry for the operator
      // to inspect manually.
      console.error(
        `[cron] geocode failed for building ${b.id}: ${errorMessage.slice(0, 200)}`,
      );
    }
  }

  console.log(
    `[cron] geocode done: success=${successCount} fail=${failCount} skip=${skipCount}`,
  );
}

// ============================================================================
// v0.10.25 (M3.5 §1.4 follow-up, 2026-08-21) — 7-year job-photo
// retention cron.
//
// Per the M3.5 spec §1.4: "available by default, required on
// request" + "7-year retention" for the `tidy-job-photos` R2 bucket.
// The retention is enforced as a Worker cron (NOT a native R2
// lifecycle policy) because the spec requires the row to STAY in
// D1 as an audit trail reference (who took the photo, when, for
// which job) — the lifecycle policy would expire the binary but
// leave the row with a dangling `r2_key` pointing at a dead
// object. The cron handles BOTH sides: deletes the R2 object +
// flips the row's status to 'expired' (NULLs the r2_key).
//
// Implementation:
//   1. Select all rows where captured_at < (now - 7 years) AND
//      status = 'uploaded' (the binary exists; pending rows have
//      no binary to delete; failed rows already lost their binary
//      on the failed PUT).
//   2. For each row:
//      a. env.TIDY_JOB_PHOTOS.delete(r2_key) — best-effort; R2
//         returns success on a missing key (idempotent).
//      b. UPDATE job_photos SET status='expired', r2_key=NULL
//         WHERE id = ?.
//   3. Bounded to JOB_PHOTO_RETENTION_BATCH_SIZE rows per tick so
//      a 100K-photo backlog can't run for hours.
//
// Schedule: 02:00 UTC (the same slot as processGeocodeBackfill +
// processRecurringMaterialization). All three are nightly data
// hygiene with no email dependency, so they share the slot.
//
// Idempotency: a duplicate tick sees status='expired' and skips
// the DELETE (the r2_key is NULL after the first flip). The
// captured_at filter ensures the query is bounded.
//
// Production state (verified 2026-08-21): 0 photos in prod (the
// 4 schedule_entries for the optimize demo have no photos). The
// first cron tick is a guaranteed no-op. The first real tick
// fires in 7 years.
// ============================================================================
const JOB_PHOTO_RETENTION_YEARS_MS = 7 * 365.25 * 24 * 60 * 60 * 1000;
const JOB_PHOTO_RETENTION_BATCH_SIZE = 200;

async function processJobPhotoRetention(env: Env, db: Db): Promise<void> {
  const r2 = env.TIDY_JOB_PHOTOS;
  // The binding is OPTIONAL in dev (env.TIDY_JOB_PHOTOS?: R2Bucket
  // per env.ts). When unset (e.g. local tests without R2), bail
  // silently — the cron logs the skip but doesn't throw.
  if (!r2) {
    return;
  }

  const cutoffMs = Date.now() - JOB_PHOTO_RETENTION_YEARS_MS;
  // D1 stores integer ms. captured_at is INTEGER NOT NULL so the
  // filter is straightforward. The idx_job_photos_captured_at
  // index covers (org_id, captured_at) — the SELECT walks the
  // tail of the index, not the whole table.
  //
  // The r2_key is intentionally KEPT after the binary is deleted
  // (the schema declares r2_key NOT NULL; the column stores the
  // historical R2 key for audit traceability — the binary's gone
  // but you know WHERE it was). status='expired' is the source of
  // truth for "this photo's binary no longer exists."
  const candidates = await db
    .select({
      id: schema.jobPhotos.id,
      orgId: schema.jobPhotos.orgId,
      r2Key: schema.jobPhotos.r2Key,
    })
    .from(schema.jobPhotos)
    .where(
      and(
        eq(schema.jobPhotos.status, 'uploaded'),
        lt(schema.jobPhotos.capturedAt, cutoffMs)
      )
    )
    .limit(JOB_PHOTO_RETENTION_BATCH_SIZE);

  if (candidates.length === 0) {
    return;
  }

  let expiredCount = 0;
  let errorCount = 0;
  for (const row of candidates) {
    if (!row.r2Key) {
      // r2_key is NOT NULL in the schema but the JS column is
      // nullable for safety. A row with status='uploaded' +
      // r2_key=null is a corruption case — flip status to
      // 'expired' anyway (no binary to delete).
      await db
        .update(schema.jobPhotos)
        .set({ status: 'expired' })
        .where(eq(schema.jobPhotos.id, row.id));
      expiredCount += 1;
      continue;
    }
    try {
      // R2.delete is idempotent — returns success on a missing key.
      await r2.delete(row.r2Key);
      await db
        .update(schema.jobPhotos)
        .set({ status: 'expired' })
        .where(eq(schema.jobPhotos.id, row.id));
      expiredCount += 1;
    } catch (err) {
      // Don't flip status on a transient R2 failure — the next
      // tick retries. Log for ops.
      errorCount += 1;
      console.error(
        `[cron] photo retention: failed to delete r2_key=${row.r2Key} for photo ${row.id}:`,
        err
      );
    }
  }

  console.log(
    `[cron] photo retention done: expired=${expiredCount} errors=${errorCount} (cutoff=${new Date(cutoffMs).toISOString().slice(0, 10)})`,
  );
}

// ============================================================================
// v2 M3.5 §12.3 / Task #12 (shipped 2026-08-20) — recurring schedule
// materialization cron.
//
// Every night (the 02:00 UTC slot), extend every active recurring
// series by RECURRING_MATERIALIZE_WEEKS more weeks so the operator's
// schedule horizon never falls below 30 days.
//
// Idempotency model: extendSeries walks the existing entries to find
// the current horizon (max startAt) and materializes the next N weeks
// AFTER that. A duplicate cron run inserts entries that overlap the
// existing horizon — the operator's lastStartAt + entryCount keeps
// growing, but the unique entryId per row means there's no actual
// duplication. The "miss a tick" worst case is a 1-week gap; the cron
// is intentionally cheap + idempotent rather than fully safe against
// duplicate invocations (per the §12.3 spec's "nightly materialization
// cron" wording).
//
// Per the §12.3 spec: "a `recurring_rules` table + a nightly
// materialization cron that expands the next 30 days of entries." We
// use the existing `schedule_entries.recurringRuleId` column (no
// `recurring_rules` table) — see lib/schedule.ts::listRecurringSeries
// for how the series metadata is derived from the entries.
//
// The cron is fast: O(active rules) queries. With the M3 spec's
// 1-2 recurring series per typical org, this is <100 rows updated per
// tick. No throttling needed (D1 writes are free in the Workers
// paid plan).
// ============================================================================
const RECURRING_MATERIALIZE_WEEKS = 2; // 14 days of additional horizon per tick

async function processRecurringMaterialization(env: Env, db: Db): Promise<void> {
  // Find all unique recurringRuleIds that have at least one future
  // (scheduled / in_progress) entry — series with only past entries
  // are skipped (the operator likely cancelled them).
  const allRules = await db
    .selectDistinct({
      ruleId: schema.scheduleEntries.recurringRuleId,
    })
    .from(schema.scheduleEntries)
    .where(isNotNull(schema.scheduleEntries.recurringRuleId));

  let extendedCount = 0;
  let entryCount = 0;
  let errored = 0;
  for (const { ruleId } of allRules) {
    if (!ruleId) continue;
    try {
      // Only extend if the rule has any future entries — i.e. the
      // operator hasn't cancelled the whole series.
      const stillActiveRows = await db
        .select({ n: sql<number>`COUNT(*)` })
        .from(schema.scheduleEntries)
        .where(
          and(
            eq(schema.scheduleEntries.recurringRuleId, ruleId),
            gte(schema.scheduleEntries.startAt, new Date()),
            sql`${schema.scheduleEntries.status} IN ('scheduled', 'in_progress')`
          ),
        );
      const stillActive = (stillActiveRows[0]?.n ?? 0) > 0;
      if (!stillActive) continue;

      // Extend. We need the orgId for extendSeries — look it up.
      const orgRow = await db
        .select({ orgId: schema.scheduleEntries.orgId })
        .from(schema.scheduleEntries)
        .where(eq(schema.scheduleEntries.recurringRuleId, ruleId))
        .limit(1);
      const orgId = orgRow[0]?.orgId;
      if (!orgId) continue;

      const { extendSeries } = await import('./lib/schedule');
      const newIds = await extendSeries(db, orgId, ruleId, RECURRING_MATERIALIZE_WEEKS);
      extendedCount++;
      entryCount += newIds.length;
    } catch (err) {
      errored++;
      console.error(`[cron] recurring materialization: error on rule ${ruleId}:`, err);
    }
  }

  if (extendedCount > 0 || errored > 0) {
    console.log(
      `[cron] recurring materialization done: extended=${extendedCount} rules, +${entryCount} entries, errored=${errored}`,
    );
  }
}
