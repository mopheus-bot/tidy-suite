/**
 * /api/lost-bids — Server-side endpoints for the re-engagement queue.
 *
 * Note (v2 M1 PR2, 2026-08-14): the page was renamed from
 * `/app/prospects/lost` (rendered by `app-lost-bids.ts`) to
 * `/app/prospects/reengagement` (rendered by `app-reengagement.ts`),
 * but the API URL stays as `/api/lost-bids` for backward compat —
 * no email link or external client depends on this URL, and renaming
 * it would force a parallel rename in the re-engagement page's
 * fetch() calls + a test rewrite for zero external benefit. The
 * page-side 301s from V0 (/app/lost-bids) and V2 (/app/pipeline/lost)
 * were removed (those URLs were never live in production); the
 * page-side 301 from /app/prospects/lost is preserved (that URL
 * was live from v0.7.10 to v2 M1 PR2).
 *
 * Replaces the old mailto:-based "Email [name]" button on the
 * re-engagement page. The mailto fallback failed silently on machines
 * with no default mail client, and the BCC (operator's forwarding
 * email) was impossible to wire. See app-reengagement.ts for the
 * client-side code that calls these endpoints.
 *
 * Routes:
 *   POST /api/lost-bids/:id/reengage  — server-side send via Resend
 *
 * Auth: requireAuth. The route:
 *   1. Resolves the lost bid (status='lost', org-scoped).
 *   2. Resolves the lead's contact email (customer or prospect).
 *   3. Sends via Resend (FROM = env.RESEND_FROM, TO = lead,
 *      BCC = operator's forwarding_email from `user` table).
 *   4. Writes a row to `email_log` so the lost-bids page's
 *      "last contact" timestamp updates without a full reload.
 *   5. Records a `reengage_sent` usage event for analytics.
 *
 * If the operator has no forwarding_email, the BCC is skipped —
 * the lead still gets the email, the operator just doesn't get a
 * copy. We surface a 4xx hint so the UI can prompt them to set
 * one ("Set up forwarding to keep a copy in your inbox").
 */
import { Hono } from 'hono';
import { and, eq } from 'drizzle-orm';
import { getDb } from '../db/client';
import * as schema from '../db/schema';
import { requireAuth, type AppContext } from '../lib/auth-middleware';
import { generateId } from '../lib/auth-middleware';
import type { Env } from '../lib/env';
import { computeBidTotals, lookupInitialTaxRateBps } from '../lib/bid-tax';
// v2 M2+ H8.3.x polish (2026-08-17) — use the shared
// compose() helper for the lost-bid re-engagement. Also
// import the lost-bid hook module for its registration
// side effect (the hook fires AFTER the email is sent).
import { compose, outboundNextPage } from '../lib/outbound-actions';
import './../lib/outbound-hooks-lost-bids';

const lostBidsApi = new Hono<AppContext>();

lostBidsApi.use('*', requireAuth);

// Match the reEngageBody copy in app-reengagement.ts. We keep the
// bodies in sync by hand for now (the re-engagement page renders the
// mailto preview from the same source-of-truth function — see
// below for the duplication note).
function reEngageSubject(bidTitle: string): string {
  return `Following up — ${bidTitle}`;
}

function reEngageBody(bidTitle: string, daysWaiting: number | null): string {
  const intro =
    daysWaiting !== null && daysWaiting > 0
      ? `It's been about ${daysWaiting} days since we sent over the proposal for ${bidTitle}.`
      : `I wanted to follow up on the proposal for ${bidTitle}.`;
  return `${intro}

No pressure — I know timing isn't always right. If anything on the scope or pricing stood out as a blocker, I'd love a quick call to see if there's a way I can make it work.

If now's just not the time, that's a fair answer too. Either way, I'd rather hear back than have this sit in your inbox.

When's a good time to talk this week?`;
}

// POST /api/lost-bids/:id/reengage
//
// Body: none — the bid id comes from the URL. The route resolves
// everything else from the session + DB.
//
// Response 200: { ok: true, messageId, sentTo, bcc }
//
// Response 4xx:
//   400 missing_id           — no bid id in URL
//   400 not_lost             — bid is not in 'lost' status
//   404 not_found            — bid doesn't exist or not in this org
//   422 no_contact_email     — lead has no email on file
//   502 resend_failed        — Resend API returned non-2xx
//   500 resend_not_configured — RESEND_API_KEY or RESEND_FROM missing
//
// Response 5xx:
//   500 internal_error       — unexpected error
lostBidsApi.post('/:id/reengage', async (c) => {
  const id = c.req.param('id');
  if (!id) return c.json({ error: 'missing_id' }, 400);

  const user = c.get('user');
  if (!user) return c.json({ error: 'unauthorized' }, 401);
  const env = c.env as unknown as Env;
  const org = c.get('org');

  const db = getDb(c.env.DB);

  // 1. Resolve the bid, org-scoped.
  const bidRows = await db
    .select()
    .from(schema.bids)
    .where(and(eq(schema.bids.id, id), eq(schema.bids.orgId, org.id)))
    .limit(1);
  const bid = bidRows[0];
  if (!bid) return c.json({ error: 'not_found' }, 404);
  if (bid.status !== 'lost') {
    return c.json({ error: 'not_lost', message: 'Only lost bids can be re-engaged.' }, 400);
  }

  // 1b. Resolve the org's email FROM. Per the multi-tenant email
  // architecture (DESIGN.md §10a), precedence is:
  //   1. Path 2 (org.mailSlug) — auto-derived `{Org} <hello@{slug}.tidy.app>`
  //   2. Path 1 (org.emailFrom) — operator's manual setting
  //   3. env.RESEND_FROM — shared Resend free-tier sender
  // The resolver lives in lib/mail-slug.ts; the route just calls it.
  // v2 M2+ H8.4 (2026-08-18) — the `tier` field is added for the
  // tier-aware 302 destination (Free/Solo → confirm; Pro+ → preview).
  const orgRows = await db
    .select({ emailFrom: schema.organizations.emailFrom, mailSlug: schema.organizations.mailSlug, name: schema.organizations.name, tier: schema.organizations.tier })
    .from(schema.organizations)
    .where(eq(schema.organizations.id, org.id))
    .limit(1);
  const orgRow = orgRows[0];
  const { resolveOrgFrom } = await import('../lib/mail-slug');
  const resolved = resolveOrgFrom(
    { emailFrom: orgRow?.emailFrom, mailSlug: orgRow?.mailSlug, name: orgRow?.name },
    env,
  );
  const orgEmailFrom = resolved?.from;
  const orgTier = (orgRow?.tier ?? 'free') as 'free' | 'solo' | 'pro' | 'business' | 'corporate';

  // 2. Resolve the lead's contact email (customer or prospect).
  let partyEmail: string | null = null;
  if (bid.customerId) {
    const cust = await db
      .select({ email: schema.customers.contactEmail })
      .from(schema.customers)
      .where(eq(schema.customers.id, bid.customerId))
      .limit(1);
    if (cust[0]) {
      partyEmail = cust[0].email;
    }
  } else if (bid.prospectId) {
    const prosp = await db
      .select({ email: schema.prospects.contactEmail })
      .from(schema.prospects)
      .where(eq(schema.prospects.id, bid.prospectId))
      .limit(1);
    if (prosp[0]) {
      partyEmail = prosp[0].email;
    }
  }
  if (!partyEmail) {
    return c.json({
      error: 'no_contact_email',
      message: 'No contact email on file. Add one to the customer or prospect before re-engaging.',
    }, 422);
  }

  // 3. v2 M2+ H8.3.x polish (2026-08-17) — the H8.3.x polish
  //    converts the lost-bids re-engagement to the H8 preview
  //    flow. The compose() call uses:
  //
  //    - `metadata.bcc`: the per-operator forwarding email.
  //      The `sendOutbound()` helper reads this + includes it
  //      in the trySendEmail call.
  //
  //    - `metadata.__postSend`: the post-send hook that
  //      writes the email_log row + the usage event. The
  //      preview page's send handler reads this AFTER
  //      `sendOutbound()` succeeds + fires the
  //      `lostBidReengage` hook (registered in
  //      `lib/outbound-hooks-lost-bids.ts`).
  //
  //    The H8.3 v1 inline email_log write + the Resend send
  //    are removed. The H8.3 v1 limitation (the email_log
  //    row was written BEFORE the 302, polluting the
  //    lastContactByBid field on cancel) is fixed.
  const forwardingEmail = user.forwardingEmail ?? null;
  const daysWaiting = daysSince(bid.decidedAt ?? bid.updatedAt);
  const fromAddress = orgEmailFrom ?? env.RESEND_FROM ?? 'Tidy <hello@tidyhq.app>';
  const composeResult = await compose(
    { db, env, orgId: org.id, userId: user.id },
    {
      template: 'lostBidReengage',
      toAddress: partyEmail,
      fromAddress,
      variables: {
        bidTitle: bid.title,
        daysWaiting,
        operatorName: user.name,
      },
      metadata: {
        // The BCC — read by sendOutbound() + passed to trySendEmail.
        bcc: forwardingEmail ? [forwardingEmail] : undefined,
        // The post-send hook — fired by the preview page's send
        // handler AFTER the email is sent. The hook writes the
        // email_log row (the H8.3 v1 inline write is removed).
        __postSend: {
          type: 'lostBidReengage',
          bidId: bid.id,
          customerId: bid.customerId ?? null,
          prospectId: bid.prospectId ?? null,
          operatorName: user.name,
        },
      },
    },
  );
  if (!composeResult.ok) {
    return c.json(
      { error: composeResult.error, message: composeResult.message },
      composeResult.error === 'unknown_template' ? 400 : 500,
    );
  }
  // 4. v2 M2+ H8.3.x polish — the email_log write + the
  //    Resend send are no longer inline. The `__postSend`
  //    hook fires them AFTER the operator clicks "Send" on
  //    the preview page. If the operator cancels, the hook
  //    never fires — the email_log stays untouched (the
  //    H8.3 v1 limitation is fixed).
  // 5. The 302 takes the operator to the preview page (Pro+) or
  //    the slim confirm page (Free + Solo). The destination is
  //    tier-aware — H8.4.
  return c.redirect(outboundNextPage(orgTier, composeResult.id), 303);
});

// POST /api/lost-bids — create a minimal lost bid entry from the
// "Add new" popup on the lost-bids page. The form has only the
// essentials: title, customer, total per visit, and lost date. The
// server fills in the rest (orgId, status='lost', visitsPerMonth=1,
// line items = empty array). The operator can flesh it out later
// from the bid detail page.
lostBidsApi.post('/', async (c) => {
  const user = c.get('user');
  if (!user) return c.json({ error: 'unauthorized' }, 401);
  const orgId = c.get('org').id;
  const body = await c.req.json().catch(() => ({}));
  const title = typeof body.title === 'string' ? body.title.trim() : '';
  const customerId = typeof body.customerId === 'string' ? body.customerId : '';
  const totalCentsRaw = body.totalCents;
  const totalCents = typeof totalCentsRaw === 'number'
    ? Math.max(0, Math.min(99999999, Math.round(totalCentsRaw)))
    : typeof totalCentsRaw === 'string' && totalCentsRaw.trim() !== ''
      ? Math.max(0, Math.min(99999999, Math.round(Number(totalCentsRaw))))
      : 0;
  const decidedAtRaw = typeof body.decidedAt === 'string' ? body.decidedAt : '';
  const decidedAt = decidedAtRaw
    ? (() => {
        const parsed = new Date(decidedAtRaw);
        return isNaN(parsed.getTime()) ? Date.now() : parsed.getTime();
      })()
    : Date.now();
  const notes = typeof body.notes === 'string' ? body.notes.trim().slice(0, 2000) : '';
  if (!title) return c.json({ error: 'title_required', message: 'Title is required.' }, 400);
  if (!customerId) return c.json({ error: 'customer_required', message: 'Customer is required.' }, 400);

  const db = getDb(c.env.DB);
  // Verify the customer belongs to this org (defense-in-depth — the
  // FK is also enforced by Drizzle, but an explicit check gives a
  // friendlier error message if the FK fails).
  const custRow = await db
    .select({ id: schema.customers.id })
    .from(schema.customers)
    .where(and(eq(schema.customers.orgId, orgId), eq(schema.customers.id, customerId)))
    .limit(1);
  if (!custRow[0]) return c.json({ error: 'customer_not_found', message: 'Customer not found in this org.' }, 404);

  const id = generateId();
  // H7d.10 (2026-08-16) — the entered totalCents is the subtotal
  // (no line items on a lost-bid-from-reengagement entry). Apply
  // the org's default tax rate to get the final total.
  // H7d.10 polish (2026-08-17) — also check customer.taxExempt
  // (tax-exempt customer forces taxRateBps=0).
  const initialTaxRateBps = await lookupInitialTaxRateBps(
    db,
    orgId,
    customerId
  );
  const totals = computeBidTotals(totalCents, initialTaxRateBps);
  await db.insert(schema.bids).values({
    id,
    orgId,
    customerId,
    title: title.slice(0, 200),
    status: 'lost' as const,
    totalCents: totals.totalCents,
    subtotalCents: totals.subtotalCents,
    taxCents: totals.taxCents,
    taxRateBps: totals.taxCents > 0 ? initialTaxRateBps : 0,
    visitsPerMonth: 1,
    coverSubtitle: notes || null,
    decidedAt: new Date(decidedAt),
  });
  return c.json({ ok: true, bid: { id, title, customerId, totalCents: totals.totalCents, decidedAt, status: 'lost' } });
});

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function daysSince(iso: Date | string | null | undefined): number | null {
  if (!iso) return null;
  const d = iso instanceof Date ? iso : new Date(iso);
  if (isNaN(d.getTime())) return null;
  return Math.floor((Date.now() - d.getTime()) / (1000 * 60 * 60 * 24));
}

export default lostBidsApi;
