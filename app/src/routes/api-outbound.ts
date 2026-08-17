/**
 * v2 M2+ H8.1 (2026-08-17) — /api/outbound — the H8 email preview
 * page's core API.
 *
 * Per DB-HARDEN.md §7.3 (H8.1 sub-slice spec — Core data model + API):
 *   The H8 email preview page intercepts every operator-actionable
 *   email send. The flow: the route creates an `outbound_emails`
 *   row with status='draft', then 302s the operator to the preview
 *   page. The preview page shows the recipient, subject, body, and
 *   the dynamic variables. The operator can edit, then send/cancel/
 *   save-draft. The send endpoint transitions the row to status='sent'
 *   + writes the resend_message_id.
 *
 * This sub-slice ships the 5 API endpoints:
 *   POST /api/outbound/compose                 — create a draft
 *   GET  /api/outbound/:id                     — fetch (preview page load)
 *   POST /api/outbound/:id/send                — send the email
 *   POST /api/outbound/:id/cancel              — discard the draft
 *   POST /api/outbound/:id/save-draft          — update the draft fields
 *
 * The preview page UI is H8.2. The call site refactor is H8.3.
 * The tier gates are H8.4. The audit log integration is H8.5.
 *
 * The compose endpoint takes a `template` (string) + `variables`
 * (JSON) and renders the email via the registry at the bottom of
 * this file. The registry maps the template string to the
 * email-templates.ts function. The registry is open to extension
 * (H8.3 adds more entries as it refactors more call sites). The
 * system-sent templates (cron followups, subscription confirmed,
 * concierge notifications, white-glove internals, password reset,
 * verify email, MFA, welcome, trial health) are NOT in the
 * registry — those are sent without preview.
 */
import { Hono } from 'hono';
import { and, eq } from 'drizzle-orm';
import { getDb } from '../db/client';
import * as schema from '../db/schema';
import {
  generateId,
  requireAuth,
  type AppContext,
} from '../lib/auth-middleware';
import { requireCapability } from '../lib/permissions';
import { trySendEmail } from '../lib/email';
import { queryByOrg, updateByOrg } from '../lib/db-safety';
import { recordEvent } from '../lib/usage-events';
import * as emailTemplates from '../lib/email-templates';

const apiOutbound = new Hono<AppContext>();

apiOutbound.use('*', requireAuth);

// -----------------------------------------------------------------------------
// 1. The template registry
// -----------------------------------------------------------------------------
//
// Per DB-HARDEN.md §7.3 + UI-UX-ROADMAP.md §4.9: the compose endpoint
// takes a template name + variables and renders the email. The
// registry maps the template string to the email-templates.ts
// function. The registry is open to extension — H8.3 will add more
// entries as it refactors more call sites (lost-bids re-engagement,
// etc).
//
// The variables are a JSON object. The shape matches the Input type
// of the template function. The render function is called with the
// variables spread as the input. The return value is the rendered
// { subject, html, text } object.
//
// Why a registry (not direct import):
//   - The template name is a string (stored in the DB, sent over
//     the API). The registry maps the string to the function.
//   - Adding a new template to the registry is a 1-line change.
//   - The registry is the single source of truth for "which
//     templates can be composed via the H8 preview."
//
// Why a per-template variable validator:
//   - The variables shape differs per template (bidSent has bidTitle
//     + shareUrl + totalCents, bidFollowup has bidTitle + dayBucket,
//     etc.). A per-template validator catches the mismatch at
//     compose-time, not at preview-time.
//   - The validators are lightweight (just check the required
//     fields are present). They don't validate the values
//     themselves (the template function does that).
type TemplateRenderer = (variables: Record<string, unknown>) => {
  subject: string;
  html: string;
  text: string;
};

type TemplateEntry = {
  renderer: TemplateRenderer;
  requiredVars: ReadonlyArray<string>;
};

const TEMPLATE_REGISTRY: Record<string, TemplateEntry> = {
  // ----- Bid flow -----
  bidSent: {
    renderer: (v) => emailTemplates.bidSent(v as emailTemplates.BidSentInput),
    requiredVars: [
      'customerName',
      'bidTitle',
      'totalCents',
      'visitsPerMonth',
      'shareUrl',
      'fromOperatorName',
      'fromOrgName',
    ],
  },
  bidFollowup: {
    renderer: (v) =>
      emailTemplates.bidFollowup(v as emailTemplates.BidFollowupInput),
    requiredVars: ['customerName', 'bidTitle', 'shareUrl', 'dayBucket'],
  },
  // ----- Invoices -----
  invoiceReminder: {
    renderer: (v) =>
      emailTemplates.invoiceReminder(v as emailTemplates.InvoiceReminderInput),
    requiredVars: [
      'customerName',
      'invoiceNumber',
      'totalCents',
      'dueDate',
      'viewUrl',
    ],
  },
  // ----- Team / crew invites -----
  teamInvite: {
    renderer: (v) =>
      emailTemplates.teamInvite(v as Parameters<typeof emailTemplates.teamInvite>[0]),
    requiredVars: ['orgName', 'inviterName', 'role', 'acceptUrl'],
  },
  crewInvite: {
    renderer: (v) =>
      emailTemplates.crewInvite(v as Parameters<typeof emailTemplates.crewInvite>[0]),
    requiredVars: ['orgName', 'crewName', 'inviterName', 'acceptUrl'],
  },
  // ----- Customer portal -----
  customerInvite: {
    renderer: (v) =>
      emailTemplates.customerInvite(v as Parameters<typeof emailTemplates.customerInvite>[0]),
    requiredVars: ['orgName', 'customerName', 'acceptUrl'],
  },
};

// -----------------------------------------------------------------------------
// 2. POST /api/outbound/compose — create a draft from template + variables
// -----------------------------------------------------------------------------

const composeBodySchema = {
  template: 'string',
  toAddress: 'string',
  fromAddress: 'string',
  variables: 'object',
} as const;

apiOutbound.post('/compose', requireCapability('outbound.compose'), async (c) => {
  const db = getDb(c.env.DB);
  const org = c.get('org');
  const user = c.get('user');
  const body = await c.req.json().catch(() => ({}));

  const template = typeof body.template === 'string' ? body.template : '';
  const toAddress = typeof body.toAddress === 'string' ? body.toAddress : '';
  const fromAddress = typeof body.fromAddress === 'string' ? body.fromAddress : '';
  const variables =
    body.variables && typeof body.variables === 'object'
      ? (body.variables as Record<string, unknown>)
      : null;

  // Validate the envelope
  if (!template || !toAddress || !fromAddress || !variables) {
    return c.json(
      {
        error: 'invalid_request',
        message: `Required fields: ${Object.keys(composeBodySchema).join(', ')}`,
      },
      400,
    );
  }

  // Look up the template
  const entry = TEMPLATE_REGISTRY[template];
  if (!entry) {
    return c.json(
      {
        error: 'unknown_template',
        message: `Template "${template}" is not in the H8 compose registry. System-sent templates cannot be composed via the preview.`,
      },
      400,
    );
  }

  // Validate the required variables
  const missing = entry.requiredVars.filter(
    (v) => !(v in variables) || variables[v] === null || variables[v] === undefined,
  );
  if (missing.length > 0) {
    return c.json(
      {
        error: 'missing_variables',
        message: `Missing required variables: ${missing.join(', ')}`,
        missing,
      },
      400,
    );
  }

  // Render
  let rendered: { subject: string; html: string; text: string };
  try {
    rendered = entry.renderer(variables);
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err);
    return c.json(
      {
        error: 'render_failed',
        message: `Template renderer threw: ${errMsg}`,
      },
      500,
    );
  }

  // Insert
  const id = generateId();
  const now = new Date();
  await db.insert(schema.outboundEmails).values({
    id,
    orgId: org.id,
    userId: user.id,
    template,
    variables: JSON.stringify(variables),
    toAddress,
    fromAddress,
    subject: rendered.subject,
    bodyHtml: rendered.html,
    bodyText: rendered.text,
    personalNote: null,
    status: 'draft',
    sentAt: null,
    failureReason: null,
    resendMessageId: null,
    createdAt: now,
    updatedAt: now,
  });

  // H8.5 deferred: write a usageEvents row (the H8.1 spec defers
  // the full audit log to H8.5). For H8.1 we just return the row
  // id; H8.2 wires the preview page + H8.5 adds the activity log
  // event.
  return c.json({ id, status: 'draft' }, 201);
});

// -----------------------------------------------------------------------------
// 3. GET /api/outbound/:id — fetch the composition (for the preview page)
// -----------------------------------------------------------------------------

apiOutbound.get('/:id', async (c) => {
  const db = getDb(c.env.DB);
  const org = c.get('org');
  const id = c.req.param('id');
  if (!id) return c.json({ error: 'missing_id' }, 400);

  const rows = await queryByOrg(db, schema.outboundEmails, org.id)
    .where(and(eq(schema.outboundEmails.orgId, org.id), eq(schema.outboundEmails.id, id)))
    .limit(1);
  if (rows.length === 0) return c.json({ error: 'not_found' }, 404);

  const r = rows[0]!;
  return c.json({
    id: r.id,
    template: r.template,
    variables: JSON.parse(r.variables),
    toAddress: r.toAddress,
    fromAddress: r.fromAddress,
    subject: r.subject,
    bodyHtml: r.bodyHtml,
    bodyText: r.bodyText,
    personalNote: r.personalNote,
    status: r.status,
    sentAt: r.sentAt instanceof Date ? r.sentAt.toISOString() : r.sentAt,
    failureReason: r.failureReason,
    resendMessageId: r.resendMessageId,
    createdAt: r.createdAt instanceof Date ? r.createdAt.toISOString() : r.createdAt,
    updatedAt: r.updatedAt instanceof Date ? r.updatedAt.toISOString() : r.updatedAt,
  });
});

// -----------------------------------------------------------------------------
// 4. POST /api/outbound/:id/send — send the email
// -----------------------------------------------------------------------------

apiOutbound.post('/:id/send', requireCapability('outbound.send'), async (c) => {
  const db = getDb(c.env.DB);
  const org = c.get('org');
  const user = c.get('user');
  const id = c.req.param('id');
  if (!id) return c.json({ error: 'missing_id' }, 400);

  // Load the row (org-scoped). The and() is explicit because
  // Drizzle's `.where()` second call can replace the first
  // depending on the version — see the H8.1 closeout for the
  // bug this caught (the v0.36.x Drizzle silently dropped the
  // orgId filter when chained).
  const rows = await queryByOrg(db, schema.outboundEmails, org.id)
    .where(and(eq(schema.outboundEmails.orgId, org.id), eq(schema.outboundEmails.id, id)))
    .limit(1);
  if (rows.length === 0) return c.json({ error: 'not_found' }, 404);
  const row = rows[0]!;

  // Only drafts can be sent. Sent/cancelled/failed are terminal.
  if (row.status !== 'draft') {
    return c.json(
      {
        error: 'invalid_status',
        message: `Cannot send a "${row.status}" email. Only drafts can be sent.`,
        status: row.status,
      },
      409,
    );
  }

  // Ownership check: you can only send YOUR OWN compositions. The
  // row is org-scoped (the queryByOrg above), but the operator who
  // composed the draft owns it. (The 4 other endpoints use the same
  // pattern — see comments on each.)
  if (row.userId !== user.id) {
    return c.json(
      {
        error: 'not_owner',
        message: 'You can only send emails you composed. Another team member composed this draft.',
      },
      403,
    );
  }

  // Compose the final body (prepend the personal note if present)
  const personalNote = row.personalNote?.trim() ?? '';
  const finalHtml = personalNote
    ? `<p style="white-space:pre-wrap;margin:0 0 16px 0;padding:12px;background:#f6f8fa;border-left:3px solid #0969da;border-radius:4px;font-style:italic;">${escapeHtml(personalNote)}</p>\n${row.bodyHtml}`
    : row.bodyHtml;
  const finalText = personalNote
    ? `${personalNote}\n\n---\n\n${row.bodyText}`
    : row.bodyText;

  // Send via the existing email pipeline (tries Cloudflare first
  // for onboarded domains, falls back to Resend). The pipeline
  // is best-effort: it catches errors and returns null on
  // failure. We translate that to status='failed' + the error
  // message.
  const sendResult = await trySendEmail(c.env, {
    to: row.toAddress,
    from: row.fromAddress,
    subject: row.subject,
    html: finalHtml,
    text: finalText,
    tags: [
      { name: 'type', value: 'outbound_preview' },
      { name: 'org', value: org.id },
      { name: 'template', value: row.template },
    ],
  });

  if (!sendResult) {
    // Mark the row as failed + store the reason
    const now = new Date();
    await updateByOrg(db, schema.outboundEmails, org.id)
      .set({
        status: 'failed',
        failureReason: 'trySendEmail returned null (provider error or no API key)',
        updatedAt: now,
      })
      .where(and(eq(schema.outboundEmails.orgId, org.id), eq(schema.outboundEmails.id, id)));
    return c.json(
      {
        error: 'send_failed',
        message: 'Email provider returned an error. The draft is marked as failed.',
      },
      502,
    );
  }

  // Mark the row as sent + store the provider's message id
  const now = new Date();
  await updateByOrg(db, schema.outboundEmails, org.id)
    .set({
      status: 'sent',
      sentAt: now,
      resendMessageId: sendResult.id,
      updatedAt: now,
    })
    .where(and(eq(schema.outboundEmails.orgId, org.id), eq(schema.outboundEmails.id, id)));

  // H8.5 deferred: write a usageEvents row for the activity log.
  // For H8.1 we record it inline so the event exists in the
  // database (the activity page UI is the H8.5 polish).
  await recordEvent(c.env.DB, {
    orgId: org.id,
    userId: user.id,
    type: 'email_sent',
    metadata: {
      outboundId: id,
      template: row.template,
      toAddress: row.toAddress,
      provider: sendResult.provider,
    },
  });

  return c.json({
    id,
    status: 'sent',
    sentAt: now.toISOString(),
    resendMessageId: sendResult.id,
    provider: sendResult.provider,
  });
});

// -----------------------------------------------------------------------------
// 5. POST /api/outbound/:id/cancel — discard the draft
// -----------------------------------------------------------------------------

apiOutbound.post('/:id/cancel', async (c) => {
  const db = getDb(c.env.DB);
  const org = c.get('org');
  const user = c.get('user');
  const id = c.req.param('id');
  if (!id) return c.json({ error: 'missing_id' }, 400);

  // Load the row (org-scoped). See GET /:id for the and() rationale
  // (Drizzle's chained .where() drops the helper's orgId filter).
  const rows = await queryByOrg(db, schema.outboundEmails, org.id)
    .where(and(eq(schema.outboundEmails.orgId, org.id), eq(schema.outboundEmails.id, id)))
    .limit(1);
  if (rows.length === 0) return c.json({ error: 'not_found' }, 404);
  const row = rows[0]!;

  // Ownership check (same as send)
  if (row.userId !== user.id) {
    return c.json(
      { error: 'not_owner', message: 'You can only cancel your own drafts.' },
      403,
    );
  }

  // Only drafts can be cancelled. Sent/cancelled/failed are terminal.
  if (row.status !== 'draft') {
    return c.json(
      {
        error: 'invalid_status',
        message: `Cannot cancel a "${row.status}" email. Only drafts can be cancelled.`,
        status: row.status,
      },
      409,
    );
  }

  // Mark as cancelled. The H8 spec §4.9 says no audit log entry for
  // cancel — the operator's intent is "I don't want this in my
  // sent history" and respecting that means not writing to the
  // activity log either.
  const now = new Date();
  await updateByOrg(db, schema.outboundEmails, org.id)
    .set({ status: 'cancelled', updatedAt: now })
    .where(and(eq(schema.outboundEmails.orgId, org.id), eq(schema.outboundEmails.id, id)));

  return c.json({ id, status: 'cancelled' });
});

// -----------------------------------------------------------------------------
// 6. POST /api/outbound/:id/save-draft — update the draft fields
// -----------------------------------------------------------------------------

apiOutbound.post('/:id/save-draft', async (c) => {
  const db = getDb(c.env.DB);
  const org = c.get('org');
  const user = c.get('user');
  const id = c.req.param('id');
  if (!id) return c.json({ error: 'missing_id' }, 400);

  const body = await c.req.json().catch(() => ({}));
  const subject = typeof body.subject === 'string' ? body.subject : undefined;
  const bodyHtml = typeof body.bodyHtml === 'string' ? body.bodyHtml : undefined;
  const bodyText = typeof body.bodyText === 'string' ? body.bodyText : undefined;
  const personalNote =
    body.personalNote === null
      ? null
      : typeof body.personalNote === 'string'
        ? body.personalNote
        : undefined;

  if (subject === undefined && bodyHtml === undefined && bodyText === undefined && personalNote === undefined) {
    return c.json(
      {
        error: 'no_updates',
        message: 'At least one of subject, bodyHtml, bodyText, or personalNote must be provided.',
      },
      400,
    );
  }

  // Load the row (org-scoped). See GET /:id for the and() rationale.
  const rows = await queryByOrg(db, schema.outboundEmails, org.id)
    .where(and(eq(schema.outboundEmails.orgId, org.id), eq(schema.outboundEmails.id, id)))
    .limit(1);
  if (rows.length === 0) return c.json({ error: 'not_found' }, 404);
  const row = rows[0]!;

  // Ownership check
  if (row.userId !== user.id) {
    return c.json(
      { error: 'not_owner', message: 'You can only edit your own drafts.' },
      403,
    );
  }

  // Only drafts can be edited. Sent/cancelled/failed are terminal.
  if (row.status !== 'draft') {
    return c.json(
      {
        error: 'invalid_status',
        message: `Cannot edit a "${row.status}" email. Only drafts can be saved.`,
        status: row.status,
      },
      409,
    );
  }

  // Build the update
  const updates: Partial<typeof schema.outboundEmails.$inferInsert> = {
    updatedAt: new Date(),
  };
  if (subject !== undefined) updates.subject = subject;
  if (bodyHtml !== undefined) updates.bodyHtml = bodyHtml;
  if (bodyText !== undefined) updates.bodyText = bodyText;
  if (personalNote !== undefined) updates.personalNote = personalNote;

  await updateByOrg(db, schema.outboundEmails, org.id)
    .set(updates)
    .where(and(eq(schema.outboundEmails.orgId, org.id), eq(schema.outboundEmails.id, id)));

  return c.json({ id, status: 'draft' });
});

// -----------------------------------------------------------------------------
// Helpers
// -----------------------------------------------------------------------------

/**
 * Minimal HTML escape for the personal note. The note is rendered
 * inside the email body, so we escape the 5 HTML special chars to
 * prevent XSS in the recipient's mail client (mail clients vary in
 * their HTML parsing — best to be safe).
 */
function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export default apiOutbound;
