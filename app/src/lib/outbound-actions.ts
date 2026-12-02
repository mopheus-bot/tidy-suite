/**
 * Polish (2026-08-17) — shared action helpers for the
 * email preview page.
 *
 * Per docs/SECURITY-POSTURE.md (Email preview page) + (Preview
 * page UI + history page stub):
 * The API endpoints (`/api/outbound/:id/{send,cancel,save-draft}`)
 * And the preview page's POST handler both need to do the same
 *   thing: load the row (org + owner scoped), check the status,
 *   transition the row, call `trySendEmail` for the send case, write
 *   the `usageEvents` row.
 *
 * Before the polish, the endpoints had the logic inline
 * (3 endpoints × ~50 lines each) and the preview page just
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
 * The polish extracts the action logic into the 3 helpers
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
// The email_sent email_failed (2026-08-18)
// Notifications are wired here. The recordNotification
// Helper handles the INSERT + the Realtime publish.
// Future trigger sources will use the same helper.
import { recordNotification } from './notifications';
import type { Env } from './env';
import { generateId, hasTierAtLeast } from './auth-middleware';
import * as emailTemplates from './email-templates';

// ============================================================================
// Tier-aware outbound next-page helper (2026-08-18).
// Per docs/SECURITY-POSTURE.md + (sub-slice spec — Tier gates):
//   The 4 call sites compose a draft + 302 the operator to the
//   next page. The next page is tier-aware:
//     - Free + Solo: slim confirmation page (`/app/outbound/confirm/:id`)
//       that shows the subject + To + From + Send/Cancel buttons. No body
//       preview, no variables table, no edit-in-place. The operator's
//       only choice is "send this" or "go back."
//     - Pro + Business + Corporate: full preview page
//       (`/app/outbound/preview/:id`) with body editor + variables table
//       + personal note + send/cancel/save-draft actions. (Business +
//       Corporate also get a scheduled-send stub — future polish, same
//       URL.
//   The tier check is at compose-time (the call site already has the
//   org row loaded for the emailFrom resolution; the tier field is on
//   the same row). The 302 destination is the helper's return value.
//
// Why a helper (not a switch in each call site):
//   - The 4 call sites all have the same 2-line decision. DRY.
//   - The "next page" might be a query param or a tier badge in a future
//     Polish (e.g. "This org is on Solo — upgrade to see the
//     preview"). Centralizing the decision in one helper makes the
//     change a 1-line edit.
//   - The unit test (`outboundNextPage('free', id) === confirm` ...)
//     is much cleaner than grepping each call site for a regex.
// ============================================================================
export function outboundNextPage(orgTier: string | null | undefined, draftId: string): string {
  if (hasTierAtLeast(orgTier, 'pro')) {
    return `/app/outbound/preview/${draftId}`;
  }
  return `/app/outbound/confirm/${draftId}`;
}

/** The 2 outbound page paths the helper returns (for tests + telemetry). */
export const OUTBOUND_PAGE_PREVIEW = 'preview';
export const OUTBOUND_PAGE_CONFIRM = 'confirm';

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
 * Polish (2026-08-17) — minimal HTML escape for the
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
 * Polish (2026-08-17) — derive a minimal plain-text
 * Version of an HTML body. The schema stores both `bodyHtml`
 * and `bodyText` (the email provider prefers both). When the
 * operator edits `bodyHtml` in the preview page, we derive a fresh
 * `bodyText` on save so the two stay in sync.
 *
 * Strategy: strip HTML tags, decode the 5 common entities, collapse
 * runs of whitespace, paragraph breaks to newlines. Not a full HTML
 * parser — but enough for the common case (a single template body
 * With a few `<p>` `<br>` tags). The polish candidate is a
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
 * Polish (2026-08-17) — load the outbound_emails row
 * With the safe pattern (queryByOrg + and(eq(orgId), eq(id))).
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
 * Polish (2026-08-17) — send the email. The
 * pipeline: load the row, check `status='draft'`, check ownership,
 * call `trySendEmail`, transition the row to `sent` (or `failed` on
 * error), write the `usageEvents` row.
 *
 * The send endpoint delegates here. The preview page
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

  // Polish (2026-08-17) — read the per-call-site
  // metadata. The lost-bids re-engagement call site uses
  // `metadata.bcc` for the per-operator forwarding email.
  // The bid-send call site uses `metadata.__postSend` for
  // the post-send hook (flipping the bid status to 'sent'
  // AFTER the email is sent — not before, the
  // limitation). The preview page's send handler reads
  // `metadata.__postSend` after this function returns; the
  // BCC is read here + included in the trySendEmail call.
  const metadata = row.metadata
    ? (JSON.parse(row.metadata) as Record<string, unknown>)
    : {};
  const bcc = Array.isArray(metadata.bcc)
    ? (metadata.bcc as string[]).filter((e) => typeof e === 'string' && e.length > 0)
    : undefined;

  // Send via the existing email pipeline.
  const sendResult = await trySendEmail(ctx.env, {
    to: row.toAddress,
    from: row.fromAddress,
    subject: row.subject,
    html: finalHtml,
    text: finalText,
    bcc: bcc && bcc.length > 0 ? bcc : undefined,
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
    // The email_failed notification (2026-08-18).
    // The recordNotification helper creates a row +
    // Publishes the Realtime `notification_created` event.
    // The recipient is the operator who tried to send (so
    // they know the email didn't go out + can retry).
    // The env comes from ctx.env (the Worker's Env type).
    await recordNotification({
      userId: ctx.userId,
      orgId: ctx.orgId,
      type: 'email_failed',
      title: `Email failed: ${row.subject.slice(0, 60)}`,
      body: `To ${row.toAddress} · template ${row.template} · provider error`,
      env: ctx.env as unknown as Env,
    });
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

  // Deferred: the activity log UI. For the event is
  // Written inline so the data exists (just renders it).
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

  // The email_sent notification (2026-08-18).
  // The recordNotification helper creates a row in
  // The `notifications` table + publishes the Realtime
  // `notification_created` event (the bell icon's live
  // Update. The helper is the single source of truth
  // for the action_url dispatch + the icon selection.
  // The notification is for the sender (the operator who
  // composed the draft + clicked send). The action_url
  // points to the outbound preview page (so the operator
  // can re-review the sent email). The "related entity" is
  // the outbound row itself (the notifications table has
  // no "outbound" entity type in the URL dispatch — the
  // Notification is info-only, no click target. The
  // notification center can link to the outbound history
  // page via a future polish.
  await recordNotification({
    userId: ctx.userId,
    orgId: ctx.orgId,
    type: 'email_sent',
    title: `Email sent: ${row.subject.slice(0, 60)}`,
    body: `To ${row.toAddress} · template ${row.template}`,
    env: ctx.env as unknown as Env,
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
 * Polish (2026-08-17) — cancel a draft. The spec
 * Says no audit log entry for cancel (the operator's intent is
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
 * Polish (2026-08-17) — update the draft fields. The
 * Spec says only one of subject bodyHtml bodyText personalNote
 * needs to be present (the spec calls for "the operator can edit
 * Any of the editable fields").
 *
 * Polish additions on top of the save-draft endpoint:
 * 1. Accept `bodyHtml` (the endpoint accepts JSON; the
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

  // Build the update. The polish: when bodyHtml is provided,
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
 * Polish (2026-08-17) — convenience helper for the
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

/**
 * (2026-08-17) — the shared `compose` helper + the
 * `TEMPLATE_REGISTRY` (moved here from `routes/api-outbound.ts`).
 *
 * Per docs/SECURITY-POSTURE.md (sub-slice spec — Call site refactor):
 * The call site refactor replaces 4 operator-actionable
 *   `trySendEmail` (or `sendEmail`) calls with `compose` calls
 *   that create a draft `outbound_emails` row + return its id.
 *   The call site then 302s to `/app/outbound/preview/:id` so the
 * Operator reviews + edits + sends via the polish's
 *   preview page.
 *
 *   The `TEMPLATE_REGISTRY` was previously in the route file. The
 *   polish moves it here so the registry is the single source of
 * Truth for "which templates can be composed via the
 *   preview." System-sent templates (cron followups, password
 *   reset, MFA, welcome, trial health) are NOT in the registry —
 *   those are sent without preview.
 *
 * The registry is open to extension. adds the bidSent +
 *   teamInvite + crewInvite + customerMagicLink + lostBidReengage
 *   entries (all 4 call sites use existing templates — the
 *   reengage template is the only one that needs a small
 *   variables-shape tweak for the BCC support).
 */

// -----------------------------------------------------------------------------
// Template registry (moved from routes/api-outbound.ts in the polish)
// -----------------------------------------------------------------------------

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
  // ----- Team flow -----
  teamInvite: {
    renderer: (v) =>
      emailTemplates.teamInvite(v as Parameters<typeof emailTemplates.teamInvite>[0]),
    requiredVars: ['inviterName', 'orgName', 'role', 'acceptUrl'],
  },
  // ---- Crew flow (per spec — added in polish even though
  //         the current /api/crew/invite endpoint doesn't send
  //         directly; the template is ready for when the crew invite
  //         flow ships a direct email send) -----
  crewInvite: {
    renderer: (v) =>
      emailTemplates.crewInvite(v as Parameters<typeof emailTemplates.crewInvite>[0]),
    requiredVars: ['orgName', 'crewName', 'inviterName', 'acceptUrl'],
  },
  // ----- Customer portal flow -----
  customerInvite: {
    renderer: (v) =>
      emailTemplates.customerInvite(v as Parameters<typeof emailTemplates.customerInvite>[0]),
    requiredVars: ['customerName', 'orgName', 'magicLinkUrl', 'expiresInMinutes'],
  },
  // ----- Customer magic link (the existing customer.ts:312 path;
  //         the template is `customerMagicLink` per email-templates.ts
  //         But to match the registry's naming convention we
  //         expose it as `customerMagicLink`. The renderer's input
  //         shape matches the existing template's Input type) -----
  customerMagicLink: {
    renderer: (v) =>
      emailTemplates.customerMagicLink(v as Parameters<typeof emailTemplates.customerMagicLink>[0]),
    requiredVars: ['customerName', 'orgName', 'magicLinkUrl', 'expiresInMinutes'],
  },
  // ---- Lost-bid re-engagement (polish — 2026-08-17) -----
  //   The 4th call site. The call site composes a draft
  //   with `metadata.bcc` (per-operator forwarding email) +
  //   `metadata.__postSend` (the post-send hook that writes the
  //   email_log row). See `routes/lost-bids-api.ts:188`.
  lostBidReengage: {
    renderer: (v) =>
      emailTemplates.lostBidReengage(v as unknown as emailTemplates.LostBidReengageInput),
    requiredVars: ['bidTitle', 'daysWaiting'],
  },
};

/**
 * The result shape for `compose` (2026-08-17).
 * Discriminated union: ok vs error. The JSON API endpoint
 * Translates ok to a 201 JSON response; the call sites
 * (which use the helper directly) translate ok to a 302 redirect
 * to the preview page.
 */
export type ComposeOk = {
  ok: true;
  id: string;
  status: 'draft';
  subject: string;
};

export type ComposeError = {
  ok: false;
  error:
    | 'invalid_request'
    | 'unknown_template'
    | 'missing_variables'
    | 'render_failed';
  message: string;
  /** When error='missing_variables', the list of missing variable names. */
  missing?: string[];
};

export type ComposeResult = ComposeOk | ComposeError;

/**
 * (2026-08-17) — the `compose` helper. Creates a
 * draft `outbound_emails` row with the rendered subject + body.
 *
 * Used by:
 *   - The `POST /api/outbound/compose` JSON endpoint (for JS
 * Clients + future call sites that want to keep
 *     their JSON contract).
 * The refactored call sites (bids.ts, lost-bids-api.ts,
 *     team.ts, customer.ts) — they call this directly + 302 to
 *     the preview page.
 *
 * The helper does NOT send the email. The operator reviews +
 * Edits + sends via the polish's preview page (which
 * delegates to `sendOutbound`).
 */
export type ComposeInput = {
  template: string;
  toAddress: string;
  fromAddress: string;
  variables: Record<string, unknown>;
  /**
   * Polish (2026-08-17) — free-form per-call-site
   * Metadata. The shape is documented in docs/SECURITY-POSTURE.md The
   * two use cases are:
   *   - `metadata.__postSend`: the post-send hook spec (e.g.,
   *     `{ type: 'flipBidStatus', bidId }`). The preview
   *     page's send handler reads this AFTER `sendOutbound`
   *     succeeds + fires the hook.
   *   - `metadata.bcc`: the BCC recipients (per-operator
   *     forwarding email). The `sendOutbound` helper reads
   *     this + includes it in the trySendEmail call.
   * Undefined = no metadata column write (the migration
   * allows NULL).
   */
  metadata?: Record<string, unknown>;
};

export async function compose(
  ctx: ActionContext,
  input: ComposeInput,
): Promise<ComposeResult> {
  const { template, toAddress, fromAddress, variables, metadata } = input;

  if (!template || !toAddress || !fromAddress || !variables) {
    return {
      ok: false,
      error: 'invalid_request',
      message: 'Required fields: template, toAddress, fromAddress, variables',
    };
  }

  const entry = TEMPLATE_REGISTRY[template];
  if (!entry) {
    return {
      ok: false,
      error: 'unknown_template',
      message: `Template "${template}" is not in the H8 compose registry. System-sent templates cannot be composed via the preview.`,
    };
  }

  const missing = entry.requiredVars.filter(
    (v) => !(v in variables) || variables[v] === null || variables[v] === undefined,
  );
  if (missing.length > 0) {
    return {
      ok: false,
      error: 'missing_variables',
      message: `Missing required variables: ${missing.join(', ')}`,
      missing,
    };
  }

  // Render
  let rendered: { subject: string; html: string; text: string };
  try {
    rendered = entry.renderer(variables);
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      error: 'render_failed',
      message: `Template renderer threw: ${errMsg}`,
    };
  }

  // Insert
  const id = generateId();
  const now = new Date();
  await ctx.db.insert(schema.outboundEmails).values({
    id,
    orgId: ctx.orgId,
    userId: ctx.userId,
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
    // Polish — store the metadata as JSON. NULL
    // if no metadata was provided. The `sendOutbound` helper
    // reads `metadata.bcc` (if present) + the preview page's
    // send handler reads `metadata.__postSend` (if present).
    metadata: metadata ? JSON.stringify(metadata) : null,
    createdAt: now,
    updatedAt: now,
  });

  return { ok: true, id, status: 'draft', subject: rendered.subject };
}

// `getDb` is re-exported for callers that want to build a `Db` from
// a D1 binding without importing the db client directly.
export { getDb };
