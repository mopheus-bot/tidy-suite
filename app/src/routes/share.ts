/**
 * /share/:token — public PDF download via signed share token.
 *
 * The operator generates a share token via POST /api/bids/:id/share and
 * sends the resulting URL to the customer (in their own email / text / etc.).
 * The customer opens the URL and downloads the PDF — no auth required.
 *
 * Tokens are unguessable (32 random bytes → hex), scoped to a single bid,
 * time-limited (default 30 days), and revocable. The Worker tracks view
 * counts and last-viewed timestamps so the operator can see engagement
 * (foundation for the "viewed" status in week 7).
 *
 * Why this exists (vs Resend or similar): v1 lets the operator share via
 * the channel of their choice (email, text, Slack, carrier pigeon). We
 * don't bind Resend yet — that's a week 7 question. The share link works
 * today, no email infra required.
 */
import { Hono } from 'hono';
import { and, eq, gt, isNull, sql } from 'drizzle-orm';
import { getDb } from '../db/client';
import * as schema from '../db/schema';
import { recordEvent } from '../lib/usage-events';
import type { Env } from '../lib/env';

const share = new Hono<{ Bindings: Env }>();

/** Generate a 32-byte random token as hex. */
function generateToken(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

share.get('/:token', async (c) => {
  const token = c.req.param('token');
  if (!token || !/^[a-f0-9]{64}$/.test(token)) {
    return c.json({ error: 'invalid_token' }, 400);
  }

  const db = getDb(c.env.DB);
  const now = Date.now();

  // Look up the token. It must exist, not be revoked, and not be expired.
  const rows = await db
    .select()
    .from(schema.bidShareTokens)
    .where(
      and(
        eq(schema.bidShareTokens.token, token),
        isNull(schema.bidShareTokens.revokedAt),
        gt(schema.bidShareTokens.expiresAt, now)
      )
    )
    .limit(1);
  if (rows.length === 0) {
    return c.json({ error: 'token_invalid', message: 'This link has expired or been revoked.' }, 404);
  }
  const shareToken = rows[0]!;

  // Load the bid. (The token is scoped to a single bid, so we just need
  // its pdfR2Key.)
  const bidRows = await db
    .select({ id: schema.bids.id, title: schema.bids.title, pdfR2Key: schema.bids.pdfR2Key })
    .from(schema.bids)
    .where(eq(schema.bids.id, shareToken.bidId))
    .limit(1);
  if (bidRows.length === 0 || !bidRows[0]!.pdfR2Key) {
    return c.json({ error: 'pdf_not_found' }, 404);
  }
  const bid = bidRows[0]!;

  // Stream the PDF from R2.
  if (!c.env.TIDY_ASSETS) {
    return c.json({ error: 'storage_unavailable' }, 500);
  }
  if (!bid.pdfR2Key) {
    return c.json({ error: 'pdf_not_found' }, 404);
  }
  const obj = await c.env.TIDY_ASSETS.get(bid.pdfR2Key);
  if (!obj) {
    return c.json({ error: 'pdf_missing' }, 404);
  }

  // Best-effort view tracking. Don't fail the response if the DB write fails.
  try {
    await db
      .update(schema.bidShareTokens)
      .set({
        lastViewedAt: now,
        viewCount: sql`${schema.bidShareTokens.viewCount} + 1`,
      })
      .where(eq(schema.bidShareTokens.id, shareToken.id));
    // Also bump the bid's viewedAt if this is the first view. The
    // `viewedAt IS NULL` guard means subsequent views (the same customer
    // re-opening the link, or a different customer on the same link) do
    // NOT re-bump the status or re-fire the bid_status_changed event.
    // We need to check the previous status first so we can record the
    // transition in the event metadata.
    const prevBid = await db
      .select({ id: schema.bids.id, status: schema.bids.status, orgId: schema.bids.orgId })
      .from(schema.bids)
      .where(and(eq(schema.bids.id, shareToken.bidId), sql`${schema.bids.viewedAt} IS NULL`))
      .limit(1);
    await db
      .update(schema.bids)
      .set({ viewedAt: new Date(now), status: 'viewed' })
      .where(and(eq(schema.bids.id, shareToken.bidId), sql`${schema.bids.viewedAt} IS NULL`));
    // Fire bid_status_changed ONLY if the status actually moved (i.e. the
    // bid was previously 'sent' or 'draft' — viewed can't be the prev
    // because we just set it). The `viewedAt IS NULL` guard on the update
    // makes this safe to do without re-checking.
    if (prevBid[0] && prevBid[0].status !== 'viewed') {
      await recordEvent(c.env.DB, {
        orgId: prevBid[0].orgId,
        // Public share endpoint — no session. The event still attributes
        // to the org (for the health score); the userId is the share creator
        // (best signal of who's responsible for this engagement).
        userId: shareToken.createdBy ?? prevBid[0].orgId,
        type: 'bid_status_changed',
        metadata: {
          from: prevBid[0].status,
          to: 'viewed',
          bidId: shareToken.bidId,
          source: 'share_link_first_view',
          shareTokenId: shareToken.id,
        },
      });
    }
  } catch (err) {
    console.error('share: failed to record view', err);
  }

  const filenameSafe = (bid.title ?? 'proposal').replace(/[^a-zA-Z0-9-_. ]/g, '_').slice(0, 80);
  const headers = new Headers();
  headers.set('Content-Type', obj.httpMetadata?.contentType ?? 'application/pdf');
  headers.set('Content-Length', String(obj.size));
  headers.set('Content-Disposition', `inline; filename="tidy-proposal-${filenameSafe}.pdf"`);
  // Allow embedding in a browser PDF viewer.
  headers.set('Cache-Control', 'private, max-age=30');
  return new Response(obj.body, { headers });
});

export default share;
export { generateToken };
