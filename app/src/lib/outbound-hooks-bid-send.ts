/**
 * v2 M2+ H8.3.x polish (2026-08-17) — the `flipBidStatus` post-send hook.
 *
 * Per DB-HARDEN.md §7.10 (H8.3.x polish — metadata column + post-send
 * hooks):
 *   The bid-send call site composes a draft with
 *   `metadata.__postSend = { type: 'flipBidStatus', bidId, shareTokenId }`.
 *   When the preview page's send handler successfully sends the
 *   email, this hook fires + flips the bid status to 'sent' +
 *   writes the bid_sent usage event.
 *
 *   Before the polish, the bid-send call site did this BEFORE
 *   the 302 — if the operator cancelled on the preview, the
 *   bid was marked 'sent' but no email went out. The polish
 *   moves the side effect to AFTER the email is sent.
 *
 * Why a separate file (not in bids.ts):
 *   - The hook is a side effect of the compose+send flow, not
 *     part of the bid-send endpoint handler. The hook fires
 *     from the preview page's POST handler, not from
 *     bids.ts.
 *   - The hook imports from both `lib/outbound-post-send.ts`
 *     (the registry) + `db/schema.ts` + `db-safety.ts`. The
 *     module-level side effect (the `registerPostSendHook`
 *     call) runs at import time.
 *   - Keeping the hook in its own file means the call sites
 *     can import it for the registration side effect without
 *     importing the bid-send route (which would create a
 *     circular dependency).
 *
 *   The bid-send route imports this file to register the hook.
 *   The hook is a no-op if the bid-send call site is never
 *   triggered (the registry just has a no-op entry until
 *   the bid is composed with `metadata.__postSend`).
 */

import { and, eq } from 'drizzle-orm';
import { updateByOrg } from './db-safety';
import { recordEvent } from './usage-events';
import type { ActionContext } from './outbound-actions';
import { registerPostSendHook } from './outbound-post-send';
import * as schema from '../db/schema';

type FlipBidStatusHook = {
  type: 'flipBidStatus';
  bidId: string;
  shareTokenId: string;
};

/**
 * v2 M2+ H8.3.x polish (2026-08-17) — the post-send hook that
 * flips the bid status to 'sent' AFTER the email is sent. This
 * replaces the H8.3 v1 inline status flip in the bid-send
 * endpoint (which fired BEFORE the 302 — a v1 limitation).
 *
 * The hook is registered at module load time. The bid-send
 * route imports this file for the registration side effect.
 *
 * The hook:
 *   1. Flips the bid status to 'sent' + sets `sentAt` to now
 *      (idempotent — only sets sentAt on the first send).
 *   2. Writes a `bid_sent` usage event with the provider's
 *      `resendMessageId` + the share token id (for the
 *      "last sent" tracking on the bid detail page).
 *
 * The hook is "best effort" — if it throws, the error is
 * logged but the email-send success state is preserved. See
 * `firePostSendHook` in `outbound-post-send.ts`.
 */
registerPostSendHook('flipBidStatus', async (ctx: ActionContext, hook: unknown) => {
  const spec = hook as FlipBidStatusHook;
  if (spec?.type !== 'flipBidStatus' || !spec.bidId) {
    return;
  }
  const { bidId, shareTokenId } = spec;
  const now = new Date();

  // 1. Flip the bid status to 'sent'. Idempotent on retry
  //    (only sets sentAt on the first send).
  const updates: Partial<typeof schema.bids.$inferInsert> = {
    status: 'sent',
    updatedAt: now,
  };
  const existing = await ctx.db
    .select({ sentAt: schema.bids.sentAt })
    .from(schema.bids)
    .where(and(eq(schema.bids.id, bidId), eq(schema.bids.orgId, ctx.orgId)))
    .limit(1);
  if (existing[0] && !existing[0].sentAt) {
    updates.sentAt = now;
  }
  await updateByOrg(ctx.db, schema.bids, ctx.orgId)
    .set(updates)
    .where(and(eq(schema.bids.orgId, ctx.orgId), eq(schema.bids.id, bidId)));

  // 2. Record the usage event. Same shape as the v1 inline
  //    event — the trial health score picks it up.
  await recordEvent(ctx.env.DB, {
    orgId: ctx.orgId,
    userId: ctx.userId,
    type: 'bid_sent',
    metadata: {
      bidId,
      mode: 'share_link',
      resendMessageId: null, // set by the send pipeline (could be passed via hook spec in a future polish)
      shareTokenId,
      // v2 M2+ H8.3.x polish — flag the hook as having fired
      // (the bid-send test asserts this).
      viaPostSendHook: true,
    },
  });
});
