/**
 * /api/bids/:id/send-for-signature — DocuSeal signature request.
 *
 * PR DocuSeal (2026-08-12). Creates a DocuSeal submission with the
 * bid's PDF + the linked customer/prospect's name + email. DocuSeal
 * emails the recipient the signing link. We log the request to
 * emailLog so it lands in the Outbound view next to bid-sent.
 *
 * Requirements:
 *   - The bid must have a generated PDF (bid.pdfR2Key). If not,
 *     returns 400 with a hint to click "Generate PDF" first.
 *   - The bid must be linked to a customer or prospect with a
 *     name + email. Drafts with no recipient return 400.
 *   - DOCUSEAL_API_KEY + DOCUSEAL_TEMPLATE_ID must be set as
 *     worker secrets. Otherwise the route returns 503.
 *
 * The route is mounted at /api/bids (so the path is
 * /api/bids/:id/send-for-signature) by src/index.ts.
 */
import { Hono } from 'hono';
import { and, eq } from 'drizzle-orm';
import { getDb } from '../db/client';
import { createAuth } from '../lib/auth';
import * as schema from '../db/schema';
import type { Env } from '../lib/env';
import { loadUserOrgs, generateId } from '../lib/auth-middleware';
import { createBidSignatureRequest, docusealConfigured, DocuSealError } from '../lib/docuseal';
import type { SessionUser } from '../lib/page';

const bidSignature = new Hono<{
  Bindings: Env;
  Variables: { user: SessionUser | null };
}>();

bidSignature.use('*', async (c, next) => {
  try {
    const ba = createAuth(c.env);
    const session = await ba.api.getSession({ headers: c.req.raw.headers });
    c.set('user', (session?.user as SessionUser) ?? null);
  } catch {
    c.set('user', null);
  }
  await next();
});

bidSignature.post('/:id/send-for-signature', async (c) => {
  const user = c.get('user');
  if (!user) return c.json({ error: 'unauthorized' }, 401);
  const { orgs } = await loadUserOrgs(c, user);
  const org = orgs.find((o) => o.isActive) ?? orgs[0];
  if (!org) return c.json({ error: 'no_org' }, 400);

  if (!docusealConfigured(c.env)) {
    return c.json({
      error: 'docuseal_not_configured',
      message: 'DocuSeal API key + template ID must be set on the server. Email tidy-test-account@proton.me to set them up.',
    }, 503);
  }

  const bidId = c.req.param('id');
  const db = getDb(c.env.DB);

  // Load the bid + the recipient (customer or prospect). The
  // recipient name + email are required by DocuSeal.
  const bidRow = await db
    .select({
      id: schema.bids.id,
      orgId: schema.bids.orgId,
      title: schema.bids.title,
      pdfR2Key: schema.bids.pdfR2Key,
      status: schema.bids.status,
      customerId: schema.bids.customerId,
      prospectId: schema.bids.prospectId,
    })
    .from(schema.bids)
    .where(and(eq(schema.bids.id, bidId), eq(schema.bids.orgId, org.id)))
    .limit(1);
  const bid = bidRow[0];
  if (!bid) return c.json({ error: 'bid_not_found' }, 404);

  // Don't allow sending for signature on a lost bid — that would
  // email the recipient about a bid the operator has already given
  // up on. Won bids are allowed (the e-sign is the formality that
  // turns a verbal yes into a signed contract).
  if (bid.status === 'lost') {
    return c.json({
      error: 'bid_lost',
      message: 'This bid is marked as lost. Reopen it as a draft before sending for signature.',
    }, 400);
  }

  // Need a generated PDF before we can send for signature.
  if (!bid.pdfR2Key) {
    return c.json({
      error: 'pdf_required',
      message: 'Generate the PDF first, then send it for signature.',
    }, 400);
  }

  // Resolve the recipient. The bid is already org-scoped
  // (line 76 above), so the customer/prospect is by
  // definition in the same org — but we add the explicit
  // orgId filter to keep the "every query is org-scoped"
  // canonical pattern (the H6.4 manual code review
  // flagged this as a consistency improvement, not a
  // security gap). Per DB-HARDEN.md §6.9 polish note.
  let recipientName = '';
  let recipientEmail = '';
  if (bid.customerId) {
    const cRow = await db
      .select({ name: schema.customers.name, contactName: schema.customers.contactName, contactEmail: schema.customers.contactEmail })
      .from(schema.customers)
      .where(and(eq(schema.customers.id, bid.customerId), eq(schema.customers.orgId, org.id)))
      .limit(1);
    const cust = cRow[0];
    if (cust) {
      recipientName = cust.contactName?.trim() || cust.name;
      recipientEmail = cust.contactEmail?.trim() ?? '';
    }
  } else if (bid.prospectId) {
    const pRow = await db
      .select({ name: schema.prospects.name, contactName: schema.prospects.contactName, contactEmail: schema.prospects.contactEmail })
      .from(schema.prospects)
      .where(and(eq(schema.prospects.id, bid.prospectId), eq(schema.prospects.orgId, org.id)))
      .limit(1);
    const p = pRow[0];
    if (p) {
      recipientName = p.contactName?.trim() || p.name;
      recipientEmail = p.contactEmail?.trim() ?? '';
    }
  }
  if (!recipientEmail) {
    return c.json({
      error: 'recipient_missing_email',
      message: 'Add a contact email to the customer or prospect first.',
    }, 400);
  }

  // Fetch the PDF from R2 and base64-encode it for the DocuSeal upload.
  const r2 = c.env.TIDY_ASSETS;
  if (!r2) {
    return c.json({ error: 'r2_not_configured' }, 503);
  }
  const r2obj = await r2.get(bid.pdfR2Key);
  if (!r2obj) {
    return c.json({
      error: 'pdf_missing',
      message: 'The PDF record exists but the R2 object is gone. Regenerate the PDF.',
    }, 500);
  }
  const pdfBytes = await r2obj.arrayBuffer();
  const pdfBase64 = btoa(String.fromCharCode(...new Uint8Array(pdfBytes)));

  // Build the email subject + body. DocuSeal accepts plain text +
  // basic markdown in the body.
  const subject = `Please sign: ${bid.title}`;
  const body = [
    `Hi ${recipientName},`,
    '',
    `Please review and sign the proposal for ${bid.title}. The link below opens the secure signing page — no account required.`,
    '',
    'Reply to this email if you have any questions.',
    '',
    'Thanks,',
    'Tidy',
  ].join('\n');

  let result;
  try {
    result = await createBidSignatureRequest({
      env: c.env,
      pdfBase64,
      signerName: recipientName,
      signerEmail: recipientEmail,
      subject,
      body,
      externalId: `bid:${bid.id}`,
    });
  } catch (err) {
    const status = err instanceof DocuSealError ? err.statusCode : 502;
    const message = err instanceof Error ? err.message : 'DocuSeal request failed';
    return c.json({ error: 'docuseal_error', message, status });
  }

  // Log the signature request to emailLog so it lands in Outbound.
  await db.insert(schema.emailLog).values({
    id: generateId(),
    orgId: bid.orgId,
    customerId: bid.customerId ?? null,
    prospectId: bid.prospectId ?? null,
    bidId: bid.id,
    type: 'signature_request',
    subject,
    resendMessageId: String(result.submissionId),
    sentAt: new Date(),
  });

  // Update the bid status to 'sent' if it was 'draft'. Sending for
  // signature implies the operator has shared the bid with the
  // customer, so 'draft' → 'sent' is a reasonable side-effect.
  if (bid.status === 'draft') {
    await db
      .update(schema.bids)
      .set({ status: 'sent', sentAt: new Date(), updatedAt: new Date() })
      .where(eq(schema.bids.id, bid.id));
  }

  return c.json({
    ok: true,
    submissionId: result.submissionId,
    signingUrl: result.signingUrl,
    recipient: { name: recipientName, email: recipientEmail },
  });
});

export default bidSignature;
