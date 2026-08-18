/**
 * v2 M2+ H8.2 polish (2026-08-17) — shared action helpers for the H8
 * email preview page.
 *
 * Per DB-HARDEN.md §7 (H8 — Email preview page) + §7.7 (H8.2 — Preview
 * page UI + history page stub):
 *   The H8.1 API endpoints (`/api/outbound/:id/{send,cancel,save-draft}`)
 *   and the H8.2 preview page's POST handler both need to do the same
 *   thing: load the row (org + owner scoped), check the status,
 *   transition the row, call `trySendEmail` for the send case, write
 *   the `usageEvents` row.
 *
 *   Before the H8.2 polish, the H8.1 endpoints had the logic inline
 *   (3 endpoints × ~50 lines each) and the H8.2 preview page just
 *   submitted HTML forms directly to the JSON API. The mismatch
 *   meant:
 *     1. The forms POSTed to JSON endpoints → operators landed on
 *        a JSON response page in the browser.
 *     2. The "Save as draft" button's hidden `subject` field was
 *        stale (separate forms) → edits to the subject were lost.
 *     3. The body textarea edited `bodyText` while the email sent
 *        as `bodyHtml` → operator's body edits were silently
 *        dropped from the sent email.
 *
 *   The H8.2 polish extracts the action logic into the 3 helpers
 *   below. The API endpoints become thin JSON wrappers; the preview
 *   page's POST handler becomes a thin redirect wrapper. Both
 *   consume the same helpers, so the security checks + the state
 *   transitions + the audit log writes can't drift.
 *
 *   Result shapes are a discriminated union: `{ ok: true, ... } |
 *   { ok: false, error: 'not_found' | 'not_owner' | 'invalid_status'
 *   | 'send_failed' | 'no_updates', ... }`. The JSON API translates
 *   the error code to the appropriate HTTP status; the preview
 *   page translates it to a friendly HTML error message + a
 *   re-render of the page in the failed state.
 */
import { and, eq } from 'drizzle-orm';
import { getDb, type Db } from '../db/client';
import * as schema from '../db/schema';
import { queryByOrg, updateByOrg } from './db-safety';
import { trySendEmail } from './email';
import { recordEvent } from './usage-events';
import type { Env } from './env';

/** Minimal shape the helpers need from the request context. */
export type ActionContext = {
  db: Db;
  env: Env;
  orgId: string;
  userId: string;
};

/** The shared "successful send" return shape (used by `sendOutbound`). */
export type SendOk = {
  ok: true;
  status: 'sent';
  sentAt: Date;
  resendMessageId: string;
  provider: string;
};

/** The shared "successful update" return shape (used by `saveDraftOutbound`). */
export type SaveDraftOk = {
  ok: true;
  status: 'draft';
};

/** The shared "successful cancel" return shape (used by `cancelOutbound`). */
export type CancelOk = {
  ok: true;
  status: 'cancelled';
};

/** The shared error return shape. All 3 helpers return this on failure. */
export type ActionError = {
  ok: false;
  error:
    | 'not_found'
    | 'not_owner'
    | 'invalid_status'
    | 'send_failed'
    | 'no_updates';
  message: string;
  /** When error='invalid_status', the current row status. */
  currentStatus?: string;
};

export type ActionResult = SendOk | SaveDraftOk | CancelOk | ActionError;

/**
 * v2 M2+ H8.2 polish (2026-08-17) — minimal HTML escape for the
 * personal note. The note is rendered inside the email body, so we
 * escape the 5 HTML special chars to prevent XSS in the recipient's
 * mail client (mail clients vary in their HTML parsing — best to be
 * safe). Kept here (not in `lib/page.ts`) because the email body is
 * an API-side concern, not a page-side concern.
 */
function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * v2 M2+ H8.2 polish (2026-08-17) — derive a minimal plain-text
 * version of an HTML body. The H8.1 schema stores both `bodyHtml`
 * and `bodyText` (the email provider prefers both). When the
 * operator edits `bodyHtml` in the preview page, we derive a fresh
 * `bodyText` on save so the two stay in sync.
 *
 * Strategy: strip HTML tags, decode the 5 common entities, collapse
 * runs of whitespace, paragraph breaks to newlines. Not a full HTML
 * parser — but enough for the common case (a single template body
 * with a few `<p>` / `<br>` tags). The H8.2.x polish candidate is a
 * real HTML-to-text library if the templates get more complex.
 */
export function htmlToText(html: string): string {
  return html
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>/gi, '\n\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * v2 M2+ H8.2 polish (2026-08-17) — load the outbound_emails row
 * with the H8.1.x-safe pattern (queryByOrg + and(eq(orgId), eq(id))).
 * Returns the row or null. Used by all 3 helpers.
 */
async function loadRow(
  ctx: ActionContext,
  id: string,
): Promise<typeof schema.outboundEmails.$inferSelect | null> {
  const rows = await queryByOrg(ctx.db, schema.outboundEmails, ctx.orgId)
    .where(
      and(
        eq(schema.outboundEmails.orgId, ctx.orgId),
        eq(schema.outboundEmails.id, id),
      ),
    )
    .limit(1);
  return rows[0] ?? null;
}

/**
 * v2 M2+ H8.2 polish (2026-08-17) — send the email. The H8.1
 * pipeline: load the row, check `status='draft'`, check ownership,
 * call `trySendEmail`, transition the row to `sent` (or `failed` on
 * error), write the `usageEvents` row.
 *
 * The H8.1 send endpoint delegates here. The H8.2 preview page
 * POST handler delegates here too.
 */
export async function sendOutbound(
  ctx: ActionContext,
  id: string,
): Promise<ActionResult> {
  const row = await loadRow(ctx, id);
  if (!row) {
    return {
      ok: false,
      error: 'not_found',
      message: 'Email not found.',
    };
  }
  if (row.status !== 'draft') {
    return {
      ok: false,
      error: 'invalid_status',
      message: `Cannot send a "${row.status}" email. Only drafts can be sent.`,
      currentStatus: row.status,
    };
  }
  if (row.userId !== ctx.userId) {
    return {
      ok: false,
      error: 'not_owner',
      message:
        'You can only send emails you composed. Another team member composed this draft.',
    };
  }

  // Compose the final body (prepend the personal note if present)
  const personalNote = row.personalNote?.trim() ?? '';
  const finalHtml = personalNote
    ? `<p style="white-space:pre-wrap;margin:0 0 16px 0;padding:12px;background:#f6f8fa;border-left:3px solid #0969da;border-radius:4px;font-style:italic;">${escapeHtml(personalNote)}</p>\n${row.bodyHtml}`
    : row.bodyHtml;
  const finalText = personalNote
    ? `${personalNote}\n\n---\n\n${row.bodyText}`
    : row.bodyText;

  // Send via the existing email pipeline.
  const sendResult = await trySendEmail(ctx.env, {
    to: row.toAddress,
    from: row.fromAddress,
    subject: row.subject,
    html: finalHtml,
    text: finalText,
    tags: [
      { name: 'type', value: 'outbound_preview' },
      { name: 'org', value: ctx.orgId },
      { name: 'template', value: row.template },
    ],
  });

  if (!sendResult) {
    const now = new Date();
    await updateByOrg(ctx.db, schema.outboundEmails, ctx.orgId)
      .set({
        status: 'failed',
        failureReason: 'trySendEmail returned null (provider error or no API key)',
        updatedAt: now,
      })
      .where(
        and(
          eq(schema.outboundEmails.orgId, ctx.orgId),
          eq(schema.outboundEmails.id, id),
        ),
      );
    return {
      ok: false,
      error: 'send_failed',
      message: 'Email provider returned an error. The draft is marked as failed.',
    };
  }

  // Mark the row as sent + store the provider's message id.
  const now = new Date();
  await updateByOrg(ctx.db, schema.outboundEmails, ctx.orgId)
    .set({
      status: 'sent',
      sentAt: now,
      resendMessageId: sendResult.id,
      updatedAt: now,
    })
    .where(
      and(
        eq(schema.outboundEmails.orgId, ctx.orgId),
        eq(schema.outboundEmails.id, id),
      ),
    );

  // H8.5 deferred: the activity log UI. For H8.1/H8.2 the event is
  // written inline so the data exists (H8.5 just renders it).
  await recordEvent(ctx.env.DB, {
    orgId: ctx.orgId,
    userId: ctx.userId,
    type: 'email_sent',
    metadata: {
      outboundId: id,
      template: row.template,
      toAddress: row.toAddress,
      provider: sendResult.provider,
    },
  });

  return {
    ok: true,
    status: 'sent',
    sentAt: now,
    resendMessageId: sendResult.id,
    provider: sendResult.provider,
  };
}

/**
 * v2 M2+ H8.2 polish (2026-08-17) — cancel a draft. The H8 spec
 * §4.9 says no audit log entry for cancel (the operator's intent is
 * "I don't want this in my sent history" — respecting that means
 * not writing to the activity log either).
 */
export async function cancelOutbound(
  ctx: ActionContext,
  id: string,
): Promise<ActionResult> {
  const row = await loadRow(ctx, id);
  if (!row) {
    return {
      ok: false,
      error: 'not_found',
      message: 'Email not found.',
    };
  }
  if (row.userId !== ctx.userId) {
    return {
      ok: false,
      error: 'not_owner',
      message: 'You can only cancel your own drafts.',
    };
  }
  if (row.status !== 'draft') {
    return {
      ok: false,
      error: 'invalid_status',
      message: `Cannot cancel a "${row.status}" email. Only drafts can be cancelled.`,
      currentStatus: row.status,
    };
  }

  const now = new Date();
  await updateByOrg(ctx.db, schema.outboundEmails, ctx.orgId)
    .set({ status: 'cancelled', updatedAt: now })
    .where(
      and(
        eq(schema.outboundEmails.orgId, ctx.orgId),
        eq(schema.outboundEmails.id, id),
      ),
    );

  return { ok: true, status: 'cancelled' };
}

/**
 * v2 M2+ H8.2 polish (2026-08-17) — update the draft fields. The
 * H8 spec says only one of subject / bodyHtml / bodyText / personalNote
 * needs to be present (the spec calls for "the operator can edit
 * any of the editable fields" — Q8.3).
 *
 * H8.2 polish additions on top of the H8.1 save-draft endpoint:
 *   1. Accept `bodyHtml` (the H8.1 endpoint accepts JSON; the H8.2
 *      page form posts `application/x-www-form-urlencoded`, so the
 *      helper normalizes the input).
 *   2. When `bodyHtml` is provided without `bodyText`, derive a
 *      fresh `bodyText` from the new `bodyHtml` so the email
 *      provider's plain-text alternative stays in sync.
 *   3. When `personalNote` is the empty string, normalize to NULL
 *      (so the email isn't prefixed with an empty `<p>`).
 */
export type SaveDraftInput = {
  subject?: string;
  bodyHtml?: string;
  bodyText?: string;
  personalNote?: string | null;
};

export async function saveDraftOutbound(
  ctx: ActionContext,
  id: string,
  input: SaveDraftInput,
): Promise<ActionResult> {
  // Normalize + validate input. The helper requires at least 1
  // editable field. An empty `personalNote` is treated as NULL
  // (the "remove the note" UX).
  const subject =
    typeof input.subject === 'string' ? input.subject.trim() : undefined;
  const bodyHtml =
    typeof input.bodyHtml === 'string' ? input.bodyHtml : undefined;
  const bodyText =
    typeof input.bodyText === 'string' ? input.bodyText : undefined;
  let personalNote: string | null | undefined;
  if (input.personalNote === null) {
    personalNote = null;
  } else if (typeof input.personalNote === 'string') {
    const trimmed = input.personalNote.trim();
    personalNote = trimmed.length === 0 ? null : trimmed;
  } else {
    personalNote = undefined;
  }

  if (
    subject === undefined &&
    bodyHtml === undefined &&
    bodyText === undefined &&
    personalNote === undefined
  ) {
    return {
      ok: false,
      error: 'no_updates',
      message:
        'At least one of subject, bodyHtml, bodyText, or personalNote must be provided.',
    };
  }

  const row = await loadRow(ctx, id);
  if (!row) {
    return {
      ok: false,
      error: 'not_found',
      message: 'Email not found.',
    };
  }
  if (row.userId !== ctx.userId) {
    return {
      ok: false,
      error: 'not_owner',
      message: 'You can only edit your own drafts.',
    };
  }
  if (row.status !== 'draft') {
    return {
      ok: false,
      error: 'invalid_status',
      message: `Cannot edit a "${row.status}" email. Only drafts can be saved.`,
      currentStatus: row.status,
    };
  }

  // Build the update. The H8.2 polish: when bodyHtml is provided,
  // re-derive bodyText (unless the caller also provided bodyText
  // explicitly). This keeps the 2 fields in sync so the operator
  // doesn't have to edit both.
  const updates: Partial<typeof schema.outboundEmails.$inferInsert> = {
    updatedAt: new Date(),
  };
  if (subject !== undefined) updates.subject = subject;
  if (bodyHtml !== undefined) {
    updates.bodyHtml = bodyHtml;
    if (bodyText === undefined) {
      updates.bodyText = htmlToText(bodyHtml);
    }
  }
  if (bodyText !== undefined) updates.bodyText = bodyText;
  if (personalNote !== undefined) updates.personalNote = personalNote;

  await updateByOrg(ctx.db, schema.outboundEmails, ctx.orgId)
    .set(updates)
    .where(
      and(
        eq(schema.outboundEmails.orgId, ctx.orgId),
        eq(schema.outboundEmails.id, id),
      ),
    );

  return { ok: true, status: 'draft' };
}

/**
 * v2 M2+ H8.2 polish (2026-08-17) — convenience helper for the
 * preview page's POST handler. Reads the form's `_action` field
 * and dispatches to the right helper. Returns the same
 * `ActionResult` discriminated union.
 *
 * The 3 valid actions are: 'send', 'cancel', 'save-draft'. The
 * helper rejects unknown actions with `error: 'no_updates'`
 * (re-using the existing error code; "no operation performed").
 */
export async function dispatchOutboundAction(
  ctx: ActionContext,
  id: string,
  form: FormData,
): Promise<ActionResult> {
  const action = form.get('_action');
  if (action === 'send') {
    return sendOutbound(ctx, id);
  }
  if (action === 'cancel') {
    return cancelOutbound(ctx, id);
  }
  if (action === 'save-draft') {
    return saveDraftOutbound(ctx, id, {
      subject: form.has('subject') ? String(form.get('subject') ?? '') : undefined,
      bodyHtml: form.has('bodyHtml') ? String(form.get('bodyHtml') ?? '') : undefined,
      bodyText: form.has('bodyText') ? String(form.get('bodyText') ?? '') : undefined,
      personalNote: form.has('personalNote')
        ? (form.get('personalNote') === '' ? '' : String(form.get('personalNote') ?? ''))
        : undefined,
    });
  }
  return {
    ok: false,
    error: 'no_updates',
    message: `Unknown action "${String(action)}". Expected one of: send, cancel, save-draft.`,
  };
}

// `getDb` is re-exported for callers that want to build a `Db` from
// a D1 binding without importing the db client directly.
export { getDb };
