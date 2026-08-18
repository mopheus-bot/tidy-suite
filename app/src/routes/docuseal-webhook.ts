/**
 * /api/docuseal-webhook — DocuSeal event sink.
 *
 * DocuSeal sends POST requests on submission lifecycle events:
 *   - submission.created      — submission row was created
 *   - submission.completed    — all submitters signed
 *   - submission.declined     — a submitter declined
 *   - submitter.opened        — the recipient opened the signing page
 *   - submitter.completed     — the recipient signed
 *
 * We log the events to emailLog so they land in the Outbound
 * view. The "completed" event is the success case — when all
 * submitters have signed, the bid is "contract-ready" (the
 * operator can then run a follow-up to convert it to a contract
 * in the future contracts surface).
 *
 * The webhook is signed with HMAC-SHA256 keyed by
 * DOCUSEAL_WEBHOOK_SECRET. We verify the signature in
 * lib/docuseal.verifyWebhookSignature().
 *
 * PR DocuSeal (2026-08-12).
 */
import { Hono } from 'hono';
import { eq, and } from 'drizzle-orm';
import { getDb } from '../db/client';
import * as schema from '../db/schema';
import type { Env } from '../lib/env';
import { verifyWebhookSignature, type DocuSealSubmission } from '../lib/docuseal';
import { generateId } from '../lib/auth-middleware';

const webhook = new Hono<{ Bindings: Env }>();

webhook.post('/', async (c) => {
  const raw = await c.req.text();
  const sig = c.req.header('x-docuseal-signature') ?? c.req.header('X-DocuSeal-Signature') ?? null;
  const ok = await verifyWebhookSignature(c.env, raw, sig);
  if (!ok) {
    return c.json({ error: 'invalid_signature' }, 401);
  }
  let payload: DocuSealWebhookPayload;
  try {
    payload = JSON.parse(raw);
  } catch (err) {
    return c.json({ error: 'invalid_json' }, 400);
  }
  const event = payload.event_type ?? payload.event ?? '';
  const submission = payload.data?.submission ?? payload.submission;
  if (!submission) {
    return c.json({ error: 'no_submission' }, 400);
  }

  // DocuSeal sends external_id in the format `bid:{bidId}`. We use
  // that to look up the bid + the org. If the external_id is
  // missing, we still accept the event (for non-bid signatures,
  // future), just without the org correlation.
  const externalId: string = submission.external_id ?? '';
  const bidMatch = /^bid:(.+)$/.exec(externalId);
  if (!bidMatch) {
    // Non-bid signature (future contracts surface). Acknowledge
    // but don't log — the contracts surface will own this.
    return c.json({ ok: true, ignored: 'non_bid_submission' });
  }
  const bidId = bidMatch[1]!;

  const db = getDb(c.env.DB);
  const bidRow = await db
    .select({ id: schema.bids.id, orgId: schema.bids.orgId, title: schema.bids.title, customerId: schema.bids.customerId, prospectId: schema.bids.prospectId })
    .from(schema.bids)
    .where(eq(schema.bids.id, bidId))
    .limit(1);
  const bid = bidRow[0];
  if (!bid) {
    return c.json({ error: 'bid_not_found' }, 404);
  }

  // Map the DocuSeal event to an emailLog row.
  const submitter = submission.submitters?.[0];
  const recipientEmail = submitter?.email ?? '';
  const logType = event === 'submission.completed' || event === 'submitter.completed'
    ? 'signature_completed'
    : 'signature_request';
  const subject = logType === 'signature_completed'
    ? `✅ Signed: ${bid.title}`
    : `✍️ Signature requested: ${bid.title}`;
  await db.insert(schema.emailLog).values({
    id: generateId(),
    orgId: bid.orgId,
    customerId: bid.customerId ?? null,
    prospectId: bid.prospectId ?? null,
    bidId: bid.id,
    type: logType,
    subject,
    resendMessageId: String(submission.id ?? ''),
    sentAt: new Date(),
  });

  // v2 M2+ H9.5 follow-up (2026-08-18) — the bid_signed
  // notification. The H9.1 recordNotification() helper creates
  // a row in the `notifications` table + publishes the H5
  // Realtime `notification_created` event. The recipient is
  // the org's first owner (the user who created the org, per
  // `organizations.createdBy`) — bids don't have a direct
  // userId field, so the org owner is the v1 recipient. A
  // future polish can resolve the bid creator from the audit
  // log (the H3 `recordEvent` pattern). Fires ONLY on the
  // completed event (the operator doesn't want a notification
  // for "signature request sent" — the customer hasn't
  // signed yet). See DB-HARDEN.md §12 (H9 follow-up closeout).
  if (logType === 'signature_completed') {
    const ownerRows = await db
      .select({ id: schema.organizations.createdBy, name: schema.organizations.name })
      .from(schema.organizations)
      .where(eq(schema.organizations.id, bid.orgId))
      .limit(1);
    const ownerId = ownerRows[0]?.id;
    if (ownerId) {
      const { recordNotification } = await import('../lib/notifications');
      // deno-lint-ignore no-explicit-any
      await recordNotification({
        userId: ownerId,
        orgId: bid.orgId,
        type: 'bid_signed',
        title: `Bid signed: ${bid.title.slice(0, 60)}`,
        body: `${recipientEmail || 'Customer'} signed your proposal.`,
        relatedEntityType: 'bid',
        relatedEntityId: bid.id,
        // deno-lint-ignore no-explicit-any
        env: c.env as any,
      });
    }
  }

  return c.json({ ok: true, logged: logType });
});

type DocuSealWebhookPayload = {
  event_type?: string;
  event?: string;
  data?: { submission?: DocuSealSubmission };
  submission?: DocuSealSubmission;
};

export default webhook;
