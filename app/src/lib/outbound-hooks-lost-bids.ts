/**
 * v2 M2+ H8.3.x polish (2026-08-17) — the `lostBidReengage` post-send hook.
 *
 * Per DB-HARDEN.md §7.10 (H8.3.x polish — metadata column + post-send
 * hooks):
 *   The lost-bids re-engagement call site composes a draft with
 *   `metadata.__postSend = { type: 'lostBidReengage', bidId, customerId, prospectId }`.
 *   When the preview page's send handler successfully sends the
 *   email, this hook fires + writes the email_log row (so the
 *   "last contact" timestamp updates on the lost-bids page).
 *
 *   Before the polish, the lost-bids re-engagement wrote the
 *   email_log row inline (BEFORE the 302 — if the operator
 *   cancelled on the preview, the email_log row was still
 *   written, polluting the lastContactByBid field). The polish
 *   moves the write to AFTER the email is sent.
 *
 * Why a separate file (not in lost-bids-api.ts):
 *   - The hook is a side effect of the compose+send flow, not
 *     part of the lost-bids endpoint handler. The hook fires
 *     from the preview page's POST handler, not from
 *     lost-bids-api.ts.
 *   - The hook imports from both `lib/outbound-post-send.ts`
 *     (the registry) + `db/schema.ts`. The module-level side
 *     effect (the `registerPostSendHook` call) runs at import
 *     time.
 *   - Keeping the hook in its own file means the call site
 *     can import it for the registration side effect without
 *     creating a circular dependency.
 *
 *   The lost-bids-api route imports this file to register the
 *   hook. The hook is a no-op if the lost-bid re-engagement
 *   call site is never triggered.
 */

import { and, eq } from 'drizzle-orm';
import { recordEvent } from './usage-events';
import type { ActionContext } from './outbound-actions';
import { registerPostSendHook } from './outbound-post-send';
import * as schema from '../db/schema';

type LostBidReengageHook = {
  type: 'lostBidReengage';
  bidId: string;
  customerId: string | null;
  prospectId: string | null;
  /** Optional operator name for the email sign-off. */
  operatorName?: string;
};

/**
 * v2 M2+ H8.3.x polish (2026-08-17) — the post-send hook that
 * writes the email_log row for the lost-bid re-engagement.
 * Replaces the v1 inline email_log write in the lost-bids
 * endpoint (which fired BEFORE the 302 — a v1 limitation).
 *
 * The hook:
 *   1. Writes a `reengage` email_log row with the provider's
 *      `resendMessageId` + the customer/prospect id.
 *   2. Writes a `reengage_sent` usage event for the
 *      trial-health score.
 *
 * The hook is "best effort" — if it throws, the error is
 * logged but the email-send success state is preserved. See
 * `firePostSendHook` in `outbound-post-send.ts`.
 */
registerPostSendHook('lostBidReengage', async (ctx: ActionContext, hook: unknown) => {
  const spec = hook as LostBidReengageHook;
  if (spec?.type !== 'lostBidReengage' || !spec.bidId) {
    return;
  }
  const { bidId, customerId, prospectId } = spec;
  const now = new Date();

  // 1. Read the bid title for the email_log row. We need it
  //    for the `subject` field (the email_log table stores the
  //    subject of the re-engagement for the "last contact"
  //    panel).
  const bidRows = await ctx.db
    .select({ title: schema.bids.title })
    .from(schema.bids)
    .where(and(eq(schema.bids.id, bidId), eq(schema.bids.orgId, ctx.orgId)))
    .limit(1);
  const bidTitle = bidRows[0]?.title ?? 'Re-engagement';
  const subject = `Following up — ${bidTitle}`;

  // 2. Write to email_log. The lost-bids page reads
  //    `lastContactByBid` from this table (the most recent
  //    row per bid). The resendMessageId is null here — the
  //    H8.3.x polish could pass it via the hook spec in a
  //    future iteration (the preview page knows the
  //    resendMessageId from the sendOutbound result).
  await ctx.db.insert(schema.emailLog).values({
    id: crypto.randomUUID().replace(/-/g, ''),
    orgId: ctx.orgId,
    customerId,
    prospectId,
    bidId,
    type: 'reengage',
    subject,
    resendMessageId: null,
    sentAt: now,
  });

  // 3. Write a usage event for the trial-health score.
  await recordEvent(ctx.env.DB, {
    orgId: ctx.orgId,
    userId: ctx.userId,
    type: 'reengage_sent',
    metadata: {
      bidId,
      viaPostSendHook: true,
    },
  });
});
