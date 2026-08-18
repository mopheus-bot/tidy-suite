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
  requireAuth,
  type AppContext,
} from '../lib/auth-middleware';
import { requireCapability } from '../lib/permissions';
import { queryByOrg } from '../lib/db-safety';
import {
  compose,
  sendOutbound,
  cancelOutbound,
  saveDraftOutbound,
  type ActionError,
} from '../lib/outbound-actions';

const apiOutbound = new Hono<AppContext>();

apiOutbound.use('*', requireAuth);

// -----------------------------------------------------------------------------
// 2. POST /api/outbound/compose — create a draft from template + variables
// -----------------------------------------------------------------------------

apiOutbound.post('/compose', requireCapability('outbound.compose'), async (c) => {
  const db = getDb(c.env.DB);
  const org = c.get('org');
  const user = c.get('user');
  const body = await c.req.json().catch(() => ({}));

  // v2 M2+ H8.3 (2026-08-17) — the compose endpoint delegates to
  // the shared `compose()` helper in `lib/outbound-actions.ts`.
  // The helper is the single source of truth for "which templates
  // can be composed + what variables they need + how the row is
  // inserted." The H8.3 call site refactor (bids.ts, team.ts,
  // customer.ts) consumes the same helper + 302s to the preview
  // page instead of returning JSON.
  const result = await compose(
    { db, env: c.env, orgId: org.id, userId: user.id },
    {
      template: typeof body.template === 'string' ? body.template : '',
      toAddress: typeof body.toAddress === 'string' ? body.toAddress : '',
      fromAddress: typeof body.fromAddress === 'string' ? body.fromAddress : '',
      variables:
        body.variables && typeof body.variables === 'object'
          ? (body.variables as Record<string, unknown>)
          : {},
    },
  );

  if (!result.ok) {
    // Map the error code to the appropriate HTTP status.
    const status =
      result.error === 'invalid_request' ? 400
        : result.error === 'unknown_template' ? 400
          : result.error === 'missing_variables' ? 400
            : 500; // render_failed
    return c.json(
      {
        error: result.error,
        message: result.message,
        ...(result.missing ? { missing: result.missing } : {}),
      },
      status as 400 | 500,
    );
  }

  // H8.5 deferred: write a usageEvents row. For H8.1 we just return
  // the row id; H8.5 adds the activity log event.
  return c.json({ id: result.id, status: result.status }, 201);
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
//
// v2 M2+ H8.2 polish (2026-08-17) — the H8.1 send endpoint's logic
// is now in `lib/outbound-actions.ts:sendOutbound`. The endpoint is
// a thin wrapper that builds the `ActionContext` + translates the
// discriminated union result to a JSON response. The H8.2 preview
// page's POST handler uses the same helper, so the security checks
// + the state transitions + the audit log writes can't drift.

/**
 * v2 M2+ H8.2 polish (2026-08-17) — translate an `ActionError` to
 * the appropriate HTTP status + JSON shape. Used by all 3 endpoints.
 */
function actionErrorToStatus(err: ActionError): { status: number; body: Record<string, unknown> } {
  switch (err.error) {
    case 'not_found':
      return { status: 404, body: { error: err.error, message: err.message } };
    case 'not_owner':
      return { status: 403, body: { error: err.error, message: err.message } };
    case 'invalid_status':
      return { status: 409, body: { error: err.error, message: err.message, status: err.currentStatus } };
    case 'send_failed':
      return { status: 502, body: { error: err.error, message: err.message } };
    case 'no_updates':
      return { status: 400, body: { error: err.error, message: err.message } };
  }
}

apiOutbound.post('/:id/send', requireCapability('outbound.send'), async (c) => {
  const org = c.get('org');
  const user = c.get('user');
  const id = c.req.param('id');
  if (!id) return c.json({ error: 'missing_id' }, 400);

  const result = await sendOutbound(
    { db: getDb(c.env.DB), env: c.env, orgId: org.id, userId: user.id },
    id,
  );
  if (!result.ok) {
    const { status, body } = actionErrorToStatus(result);
    return c.json(body, status as 400 | 403 | 404 | 409 | 502);
  }
  // Narrow the union: sendOutbound returns `SendOk` on success.
  if (result.status !== 'sent') {
    // Defensive: should never happen (sendOutbound only returns SendOk).
    return c.json({ error: 'unexpected', message: 'Send returned a non-sent result.' }, 500);
  }
  return c.json({
    id,
    status: result.status,
    sentAt: result.sentAt.toISOString(),
    resendMessageId: result.resendMessageId,
    provider: result.provider,
  });
});

// -----------------------------------------------------------------------------
// 5. POST /api/outbound/:id/cancel — discard the draft
// -----------------------------------------------------------------------------
//
// v2 M2+ H8.2 polish (2026-08-17) — delegates to
// `lib/outbound-actions.ts:cancelOutbound`. The H8 spec §4.9 says
// no audit log entry for cancel (the operator's intent is "I
// don't want this in my sent history" — respecting that means
// not writing to the activity log either). The helper preserves
// that behavior.

apiOutbound.post('/:id/cancel', async (c) => {
  const org = c.get('org');
  const user = c.get('user');
  const id = c.req.param('id');
  if (!id) return c.json({ error: 'missing_id' }, 400);

  const result = await cancelOutbound(
    { db: getDb(c.env.DB), env: c.env, orgId: org.id, userId: user.id },
    id,
  );
  if (!result.ok) {
    const { status, body } = actionErrorToStatus(result);
    return c.json(body, status as 400 | 403 | 404 | 409 | 502);
  }
  return c.json({ id, status: result.status });
});

// -----------------------------------------------------------------------------
// 6. POST /api/outbound/:id/save-draft — update the draft fields
// -----------------------------------------------------------------------------
//
// v2 M2+ H8.2 polish (2026-08-17) — delegates to
// `lib/outbound-actions.ts:saveDraftOutbound`. The H8.1 endpoint
// accepted JSON; the H8.2 polish keeps the JSON contract
// unchanged (H8.3 call sites + future JS clients use JSON). The
// helper additionally re-derives `bodyText` from `bodyHtml` so
// the operator doesn't have to edit both fields.

apiOutbound.post('/:id/save-draft', async (c) => {
  const org = c.get('org');
  const user = c.get('user');
  const id = c.req.param('id');
  if (!id) return c.json({ error: 'missing_id' }, 400);

  const body = await c.req.json().catch(() => ({}));
  const result = await saveDraftOutbound(
    { db: getDb(c.env.DB), env: c.env, orgId: org.id, userId: user.id },
    id,
    {
      subject: typeof body.subject === 'string' ? body.subject : undefined,
      bodyHtml: typeof body.bodyHtml === 'string' ? body.bodyHtml : undefined,
      bodyText: typeof body.bodyText === 'string' ? body.bodyText : undefined,
      personalNote:
        body.personalNote === null
          ? null
          : typeof body.personalNote === 'string'
            ? body.personalNote
            : undefined,
    },
  );
  if (!result.ok) {
    const { status, body: errBody } = actionErrorToStatus(result);
    return c.json(errBody, status as 400 | 403 | 404 | 409 | 502);
  }
  return c.json({ id, status: result.status });
});

export default apiOutbound;
