/**
 * CRM-side helper functions — internal-facing email sends to the
 * TidySuite team inbox (`tidy-test-account@proton.me`).
 *
 * v0.9.1 PR K (§22.3). Triggered by:
 *   - new signup with `tier === 'business'` (auth hook, day 0)
 *   - manual `/api/billing/convert` from the dashboard (operator
 *     upgrades a Free or Solo org to Business, treat as a fresh
 *     white-glove onboarding)
 *
 * Public operators never see this. The TidySuite team inbox is
 * treated as a private channel — even though the email body uses
 * the same TidySuite brand voice, the subject line is
 * `[Tidy white-glove] ...` so a quick scan of the inbox is enough
 * to spot these vs. customer-facing mail.
 *
 * Forwarding email (§10a, "operate Tidy on behalf of an operator")
 * is unrelated — that's `users.forwardingEmail` for BCC on
 * operator-facing emails. CRM-side mail is sent to the team
 * inbox, not the operator.
 */
import { and, asc, count, desc, eq, isNotNull } from 'drizzle-orm';
import { getDb } from '../db/client';
import * as schema from '../db/schema';
import { trySendEmail } from './email';
import { whiteGloveSignupInternal } from './email-templates';
import type { Env } from './env';

/**
 * The TidySuite team inbox. Per the the authoring agent brand spec, this
 * is the canonical contact address — used for the bio, contact
 * form, and CRM pings. Don't hardcode a different address without
 * updating the brand spec.
 */
const MOPHEUS_TEAM_INBOX = 'tidy-test-account@proton.me';

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Send a day-0 white-glove signup ping to the TidySuite team inbox.
 *
 * Idempotency: this is fire-and-forget. The CRM ping isn't
 * idempotency-checked at the DB layer (unlike the day-7/30
 * check-ins which use `onboardingState.emailsSent`) because:
 *   - The auth hook runs at most once per signup (better-auth
 *     guarantees a single insert).
 *   - The `/api/billing/convert` path is owner-only and triggered
 *     by a deliberate action. A double-send on retry is annoying
 *     but not a billing event.
 *   - Worst case: two ping emails land in the team inbox. The
 *     team dedupes by orgId (visible in the subject line).
 *
 * @param orgId The org that just signed up or converted.
 * @param env The Worker env. Reads `RESEND_API_KEY` (secret) and
 *            `RESEND_FROM` (var) via `trySendEmail`.
 * @returns `true` if the ping was sent, `false` on any failure
 *          (missing data, Resend error, etc.). The caller doesn't
 *          need to act on the return value — the function is
 *          best-effort by design.
 */
export async function notifyWhiteGloveSignup(
  orgId: string,
  env: Env
): Promise<boolean> {
  try {
    const db = getDb(env.DB);

    // 1. Look up the org.
    const orgRows = await db
      .select({
        id: schema.organizations.id,
        name: schema.organizations.name,
        tier: schema.organizations.tier,
        trialEndsAt: schema.organizations.trialEndsAt,
      })
      .from(schema.organizations)
      .where(eq(schema.organizations.id, orgId))
      .limit(1);
    if (orgRows.length === 0) {
      console.error('[crm] org not found for white-glove ping', orgId);
      return false;
    }
    const org = orgRows[0]!;

    // Tier gate: only Business (and Corporate, which is a
    // future-proofing belt) trigger the white-glove ping. Free /
    // Solo / Pro don't. The auth hook in v0.9.1 auto-creates orgs
    // at `tier='business'` for the 14-day trial, so the gate is
    // satisfied for new signups; this guard catches the edge case
    // where the org has been demoted before the hook runs.
    if (org.tier !== 'business' && org.tier !== 'corporate') {
      console.log(`[crm] org ${orgId} tier=${org.tier}, skipping white-glove ping`);
      return false;
    }

    // 2. Look up the owner. The first member of the org is the
    //    owner in Tidy's "every user gets their own org" model.
    const ownerRows = await db
      .select({
        id: schema.user.id,
        name: schema.user.name,
        email: schema.user.email,
        forwardingEmail: schema.user.forwardingEmail,
      })
      .from(schema.members)
      .innerJoin(schema.user, eq(schema.members.userId, schema.user.id))
      .where(eq(schema.members.orgId, orgId))
      .orderBy(asc(schema.members.createdAt))
      .limit(1);
    if (ownerRows.length === 0) {
      console.error('[crm] no owner found for white-glove ping', orgId);
      return false;
    }
    const owner = ownerRows[0]!;

    // 3. Compute dashboard activity. Two counts: customers (any
    //    state), and bids split by sentAt (we want "did they
    //    actually send a bid" for the team's context).
    const [cCount] = await db
      .select({ n: count() })
      .from(schema.customers)
      .where(eq(schema.customers.orgId, orgId));
    const customersCount = cCount?.n ?? 0;

    const [bCount] = await db
      .select({ n: count() })
      .from(schema.bids)
      .where(eq(schema.bids.orgId, orgId));
    const bidsCount = bCount?.n ?? 0;

    const [sCount] = await db
      .select({ n: count() })
      .from(schema.bids)
      .where(and(
        eq(schema.bids.orgId, orgId),
        isNotNull(schema.bids.sentAt)
      ));
    const sentBidsCount = sCount?.n ?? 0;

    // Customer names (top 3 by recency). Gives the team a quick
    // "what kind of business is this" signal.
    const customerNameRows = customersCount > 0
      ? await db
          .select({ name: schema.customers.name })
          .from(schema.customers)
          .where(eq(schema.customers.orgId, orgId))
          .orderBy(desc(schema.customers.createdAt))
          .limit(3)
      : [];
    const customerNames = customerNameRows.map((r) => r.name);

    // 4. Compute trial end. If the org has been demoted (e.g.
    //    this is a /api/billing/convert path where trialEndsAt
    //    was just cleared), the ping body still uses the
    //    trialEndsAt we have; if null, fall back to a reasonable
    //    14-day window from now.
    const trialEndsAt = org.trialEndsAt instanceof Date
      ? org.trialEndsAt
      : org.trialEndsAt
        ? new Date(org.trialEndsAt)
        : new Date(Date.now() + 14 * DAY_MS);

    // 5. Compose and send.
    const message = whiteGloveSignupInternal({
      orgId: org.id,
      orgName: org.name,
      signupEmail: owner.email,
      forwardingEmail: owner.forwardingEmail,
      firstName: owner.name,
      dashboardActivity: {
        customersCount,
        bidsCount,
        sentBidsCount,
        customerNames,
      },
      trialEndsAt,
    });

    // No operator BCC — this is internal CRM, the recipient IS
    // the team inbox. No operator-facing tags either; the team
    // can filter on the subject prefix in their mail client.
    const messageId = await trySendEmail(env, {
      to: MOPHEUS_TEAM_INBOX,
      subject: message.subject,
      html: message.html,
      text: message.text,
      tags: [
        { name: 'type', value: 'white_glove_signup' },
        { name: 'org', value: orgId },
      ],
    });

    if (!messageId) {
      console.error('[crm] Resend failed to send white-glove ping', orgId);
      return false;
    }
    console.log(`[crm] white-glove ping sent for org ${orgId} (resend id=${messageId})`);
    return true;
  } catch (err) {
    // The whole helper is best-effort. A failure here doesn't
    // bubble up — the caller is the auth hook or the billing
    // convert handler, neither of which should fail their primary
    // job because CRM is down.
    console.error('[crm] notifyWhiteGloveSignup error', orgId, err);
    return false;
  }
}

// Re-export the inbox constant for tests + a future "resend
// white-glove ping manually" admin tool.
export const _internal = { MOPHEUS_TEAM_INBOX };
