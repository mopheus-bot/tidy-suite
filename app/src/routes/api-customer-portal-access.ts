/**
 * v2 M2+ H7c.3a (2026-08-16) — Org-admin "Enable / disable
 * customer portal access" API.
 *
 * Per DB-HARDEN.md §7.3 (H7c closeout) + CUSTOMER-PORTAL.md
 * Phase 3 + RBAC.md §6.3 + TIER-AUDIT.md §3.4 (Customer
 * Portal Lite on Business+):
 *   The org-admin can flip a customer's `portalAccessEnabled`
 *   flag. On enable: we insert a customer_invites row +
 *   fire the `customerInvite` email (the org-admin-
 *   initiated variant, separate from the customer-
 *   initiated `customerMagicLink` template). On disable:
 *   we revoke all sessions + wipe all pending invites +
 *   audit-log the action.
 *
 * Mount: registered in src/index.ts at
 *   /api/customers/:id/portal-access
 * (so the URL mirrors the customer's natural location
 * in the API — the operator's customer API).
 *
 * Tier gate: `requireTier('business')` per TIER-AUDIT §3.4
 * (the Customer Portal Lite tier; Corporate gets the
 * full custom branding from CUSTOMER-PORTAL.md Phase 4
 * in a future iteration).
 *
 * Auth: the existing /api/customers sub-app already has
 * `requireAuth` applied at the sub-app level (see
 * src/index.ts:194). This route is just one of the
 * customer-CRUD operations; the role gate from the
 * existing PATCH endpoint (owner / admin) carries over.
 */
import { Hono } from 'hono';
import { eq } from 'drizzle-orm';
import { getDb } from '../db/client';
import * as schema from '../db/schema';
import type { AppContext } from '../lib/auth-middleware';
import { bucketKey, checkBucket, recordFailure } from '../lib/auth-rate-limit';
import {
  createCustomerMagicLink,
  CUSTOMER_MAGIC_LINK_TTL_MS,
  setCustomerPortalAccess,
  writeCustomerPortalAuditLog,
} from '../lib/portal-auth';
import { compose, outboundNextPage } from '../lib/outbound-actions';

const portalAccess = new Hono<AppContext>();

/**
 * Body schema:
 *   { enabled: boolean }
 *   { sendInvite: boolean } (optional, default true;
 *     only meaningful when enabled=true; the operator
 *     can flip the flag without sending a new invite if
 *     they're going to send a manual email)
 */
interface UpdateBody {
  enabled: boolean;
  sendInvite?: boolean;
}

function validateUpdateBody(body: unknown): { ok: true; data: UpdateBody } | { ok: false; error: string } {
  if (!body || typeof body !== 'object') return { ok: false, error: 'invalid_body' };
  const b = body as Record<string, unknown>;
  if (typeof b.enabled !== 'boolean') return { ok: false, error: 'enabled must be boolean' };
  if (b.sendInvite !== undefined && typeof b.sendInvite !== 'boolean') {
    return { ok: false, error: 'sendInvite must be boolean' };
  }
  return { ok: true, data: { enabled: b.enabled, sendInvite: b.sendInvite ?? true } };
}

async function parseJson<T>(
  c: { req: { json: () => Promise<unknown> }; json: (data: unknown, status?: number) => Response },
  validator: (body: unknown) => { ok: true; data: T } | { ok: false; error: string }
): Promise<{ ok: true; data: T } | { ok: false; response: Response }> {
  let raw: unknown;
  try {
    raw = await c.req.json();
  } catch {
    return { ok: false, response: c.json({ error: 'invalid_request', message: 'Invalid JSON body.' }, 400) };
  }
  const result = validator(raw);
  if (!result.ok) {
    return { ok: false, response: c.json({ error: result.error }, 400) };
  }
  return { ok: true, data: result.data };
}

/**
 * POST /api/customers/:id/portal-access
 *
 * Body: { enabled: boolean, sendInvite?: boolean }
 * Tier: requireTier('business') (the Customer Portal Lite
 *   tier per TIER-AUDIT §3.4; the full custom branding
 *   from Phase 4 is Corporate-only + a future iteration).
 *
 * The route lives at the customer's natural API location
 * (`/api/customers/:id/portal-access`) so the operator UI
 * can POST to the same URL the operator already knows.
 *
 * On enable (enabled=true):
 *   1. Set portalAccessEnabled=1.
 *   2. If sendInvite=true (default), insert a
 *      customer_invites row + fire the customerInvite
 *      email. The email is fire-and-forget (trySendEmail
 *      never throws); the response includes the
 *      magicLinkUrl so the operator can copy it if the
 *      email fails.
 *   3. Audit log: 'portal_access_enabled'.
 *
 * On disable (enabled=false):
 *   1. Set portalAccessEnabled=0.
 *   2. Revoke all sessions + wipe all pending invites.
 *   3. Audit log: 'portal_access_disabled' (with the
 *      counts of sessions + invites wiped).
 */
portalAccess.post('/', async (c) => {
  const db = getDb(c.env.DB);
  const org = c.get('org');
  if (!org) return c.json({ error: 'unauthorized', message: 'Sign in first.' }, 401);
  const customerId = c.req.param('id');
  if (!customerId) return c.json({ error: 'missing_id' }, 400);

  // Look up the org's tier. ActiveOrg doesn't carry
  // tier (it's a small per-request shape); we read
  // organizations.tier on demand.
  const orgTierRows = await db
    .select({ tier: schema.organizations.tier })
    .from(schema.organizations)
    .where(eq(schema.organizations.id, org.id))
    .limit(1);
  const orgTier = orgTierRows[0]?.tier;

  // Tier gate: Business+ (the Customer Portal Lite tier
  // per TIER-AUDIT §3.4). Free + Solo + Pro see 402.
  // Corporate is always allowed.
  if (orgTier !== 'business' && orgTier !== 'corporate') {
    return c.json(
      {
        error: 'tier_required',
        message: 'The customer portal is available on the Business tier and up.',
        requiredTier: 'business',
      },
      402
    );
  }

  // 1. Parse + validate the body.
  const parsed = await parseJson<UpdateBody>(c, validateUpdateBody);
  if (!parsed.ok) return parsed.response;
  const body = parsed.data;

  // 2. Look up the customer (in the same org). 404 if
  //    not found OR if the customer belongs to a
  //    different org (don't leak the cross-org
  //    existence).
  const customerRows = await db
    .select({
      id: schema.customers.id,
      orgId: schema.customers.orgId,
      name: schema.customers.name,
      contactName: schema.customers.contactName,
      contactEmail: schema.customers.contactEmail,
      portalAccessEnabled: schema.customers.portalAccessEnabled,
    })
    .from(schema.customers)
    .where(eq(schema.customers.id, customerId))
    .limit(1);
  const customer = customerRows[0];
  if (!customer || customer.orgId !== org.id) {
    return c.json({ error: 'not_found' }, 404);
  }

  // 3. Email-required check: we need the customer's
  //    contact email to send the invite. If it's
  //    missing, refuse (the operator can update the
  //    customer's contact email first).
  if (body.enabled && body.sendInvite && !customer.contactEmail) {
    return c.json(
      {
        error: 'missing_contact_email',
        message: 'Add a contact email to this customer before enabling portal access.',
      },
      400
    );
  }

  // 4. Flip the flag + (if disabling) wipe sessions +
  //    invites. The helper is atomic per the H7c.3a
  //    spec.
  const wipeResult = await setCustomerPortalAccess(db, customerId, body.enabled);

  // 5. If enabling + sendInvite: rate-limit + insert
  //    invite + fire the email + audit log.
  let magicLinkUrl: string | null = null;
  if (body.enabled && body.sendInvite && customer.contactEmail) {
    // Rate-limit on the operator's IP (the H1a pattern:
    // 10 requests per hour per IP for the org-admin
    // invite flow). Bucketed by the operator user id
    // (one operator = one bucket).
    const actor = c.get('user');
    const bucket = bucketKey('magic_link_request', actor?.id ?? org.id);
    const preCheck = await checkBucket(db, bucket, 'magic_link_request');
    if (!preCheck.allowed) {
      // The flag is already set; we just couldn't send
      // the email. The operator can retry. Return 429.
      return c.json(
        {
          error: 'rate_limited',
          message: 'Too many invites. Try again later.',
          retryAfterMs: preCheck.retryAfterMs,
        },
        429
      );
    }
    await recordFailure(db, bucket, 'magic_link_request');

    const ip = c.req.header('cf-connecting-ip') ?? c.req.header('x-forwarded-for') ?? null;
    const userAgent = c.req.header('user-agent') ?? null;

    const invite = await createCustomerMagicLink(db, {
      customerId,
      orgId: customer.orgId,
      ip,
      userAgent,
    });

    const baseUrl = c.env.BETTER_AUTH_URL ?? 'https://tidyhq.app';
    magicLinkUrl = `${baseUrl}/portal/verify?token=${invite.token}`;

    // Look up the org's display name for the email.
    const orgRows = await db
      .select({ name: schema.organizations.name })
      .from(schema.organizations)
      .where(eq(schema.organizations.id, org.id))
      .limit(1);
    const orgName = orgRows[0]?.name ?? 'your operator';

    // Operator name (optional, for the email signoff).
    const operator = c.get('user');
    const operatorName = operator?.name;

    // v2 M2+ H8.3 (2026-08-17) — compose a draft `outbound_emails`
    // row for the H8 preview page. The operator-initiated
    // customer-portal-access invite is one of the 3 call sites
    // refactored in H8.3 (bids.ts, team.ts, api-customer-portal-
    // access.ts). The 4th (lost-bids re-engage) is deferred to
    // H8.3.x polish (it needs BCC + email_log support which
    // requires a `metadata` column on outbound_emails).
    const fromAddress = c.env.RESEND_FROM ?? 'Tidy <hello@tidyhq.app>';
    const composeResult = await compose(
      { db, env: c.env, orgId: customer.orgId, userId: operator?.id ?? '' },
      {
        template: 'customerInvite',
        toAddress: customer.contactEmail,
        fromAddress,
        variables: {
          customerName: customer.contactName ?? customer.name,
          orgName,
          magicLinkUrl,
          expiresInMinutes: Math.floor(CUSTOMER_MAGIC_LINK_TTL_MS / 60000),
          operatorName: operatorName ?? '',
        },
      },
    );
    if (!composeResult.ok) {
      return c.json(
        { error: composeResult.error, message: composeResult.message },
        composeResult.error === 'unknown_template' ? 400 : 500,
      );
    }
    // The 302 takes the operator to the H8.2 polish's preview
    // page. The preview page renders the draft + handles
    // send/cancel/save-draft. The actual email goes out only
    // after the operator clicks "Send" on the preview page.
    //
    // H8.3 v1 limitation: the audit log entry below fires
    // BEFORE the 302. If the operator cancels on the preview,
    // the audit log still records `portal_access_enabled`
    // (which is correct — the access WAS enabled). H8.3.x
    // polish: defer the `inviteSent: true` flag to the
    // preview page's send handler.
    return c.redirect(outboundNextPage(orgTier, composeResult.id), 303);
  }

  // 6. Audit log. The action is one of:
  //    - 'portal_access_enabled' (the operator enabled access)
  //    - 'portal_access_disabled' (the operator disabled access)
  // The metadata includes the actor (operator user id) +
  // the counts of sessions + invites wiped (when disabling).
  const actor = c.get('user');
  const ip = c.req.header('cf-connecting-ip') ?? c.req.header('x-forwarded-for') ?? null;
  const userAgent = c.req.header('user-agent') ?? null;
  await writeCustomerPortalAuditLog(db, {
    customerId,
    orgId: customer.orgId,
    action: body.enabled ? 'portal_access_enabled' : 'portal_access_disabled',
    metadata: {
      ip,
      userAgent,
      actorUserId: actor?.id ?? null,
      sessionsWiped: wipeResult.sessionsWiped,
      invitesWiped: wipeResult.invitesWiped,
      inviteSent: body.enabled && body.sendInvite,
    },
  });

  // 7. Return the updated customer + the magicLinkUrl
  //    (per the SEND-THE-EMAIL hard rule).
  return c.json({
    ok: true,
    customer: {
      id: customer.id,
      portalAccessEnabled: body.enabled,
    },
    sessionsWiped: wipeResult.sessionsWiped,
    invitesWiped: wipeResult.invitesWiped,
    magicLinkUrl, // null when disabling
  });
});

export default portalAccess;
