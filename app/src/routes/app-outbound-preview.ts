/**
 * v2 M2+ H8.2 (2026-08-17) — /app/outbound/preview/:id — the H8
 * email preview page.
 *
 * Per DB-HARDEN.md §7.7 (H8.2 sub-slice spec — Preview page UI +
 * history page stub) + UI-UX-ROADMAP.md §4.9:
 *   The H8 email preview page intercepts every operator-actionable
 *   email send. The operator reviews the recipient, subject, body,
 *   and the dynamic variables — then sends, cancels, or saves
 *   as a draft. The page is server-rendered HTML (no JS framework).
 *   The 4 actions (Send / Cancel / Save as draft / Edit subject)
 *   POST to this same route with an `_action` form field; the
 *   route dispatches to the shared helper in
 *   `lib/outbound-actions.ts` and 302s on success.
 *
 * v2 M2+ H8.2 polish (2026-08-17) — the H8.2 first cut had 3
 * separate HTML forms that POSTed directly to the H8.1 API JSON
 * endpoints. The polish consolidates to a single form + adds a
 * POST handler on this route. The shared helpers (extracted to
 * `lib/outbound-actions.ts`) are consumed by both this page and
 * the H8.1 API endpoints — the security checks + state
 * transitions + audit log writes can't drift between the two
 * surfaces.
 *
 * H8.2 polish details:
 *   1. The body textarea now edits `bodyHtml` (the actual content
 *      that gets sent). The H8.2 first cut edited `bodyText` while
 *      the email sent as `bodyHtml`, so operator edits were silently
 *      dropped from the sent email. The polish inverts the
 *      relationship: the operator edits what gets sent. A small
 *      `htmlToText()` helper in `lib/outbound-actions.ts` derives
 *      a fresh `bodyText` on save so the plain-text alternative
 *      stays in sync.
 *   2. The 3 separate forms collapsed to 1 form. Each action button
 *      is a `<button name="_action" value="send|cancel|save-draft">`
 *      so the operator's edits are always submitted with the right
 *      action. The H8.2 first cut's "Save as draft" form had a
 *      stale hidden `subject` field that submitted the old value
 *      instead of the new edit.
 *   3. The success redirect targets match Q8.6 (locked 2026-08-17):
 *      save-draft → preview page (operator continues editing);
 *      send/cancel → history page (operator's intent is "send
 *      this and move on").
 *   4. The form is no-store cached (per-user, per-row data; never
 *      cache).
 *   5. The error path renders a friendly HTML page (not a JSON
 *      blob) with a "← Back to preview" link.
 *
 * This route is mounted at `/app/outbound/preview` per the H8
 * spec. The H8.2 history page is a separate route
 * (`app-outbound-history.ts`) mounted at `/app/outbound/history`.
 *
 * The page is org-scoped + owner-scoped. Cross-org access returns
 * 404 (the GET handler enforces this). Owner-only edits return
 * 403 (the shared helpers enforce this; the POST handler renders
 * a friendly message).
 *
 * Why a separate route (not a Hono sub-router of api-outbound.ts):
 *   The /api/outbound/* routes return JSON. The /app/outbound/*
 *   routes return HTML. Mixing them in one file would require
 *   branching on the response type — cleaner to keep them
 *   separate.
 */
import { Hono, type Context } from 'hono';
import { createAuth } from '../lib/auth';
import * as schema from '../db/schema';
import { and, eq } from 'drizzle-orm';
import { queryByOrg } from '../lib/db-safety';
import { getDb } from '../db/client';
import type { Env } from '../lib/env';
import { loadUserOrgs, getTrialState, type TrialState } from '../lib/auth-middleware';
import {
  dispatchOutboundAction,
  type ActionError,
} from '../lib/outbound-actions';
import { firePostSendHook } from '../lib/outbound-post-send';
import {
  escape,
  renderShell,
  type SessionUser,
  type OrgSummary,
} from '../lib/page';
import { formatDateTime } from '../lib/format';

const appOutboundPreview = new Hono<{
  Bindings: Env;
  Variables: { user: SessionUser | null };
}>();

appOutboundPreview.use('*', async (c, next) => {
  try {
    const ba = createAuth(c.env);
    const session = await ba.api.getSession({ headers: c.req.raw.headers });
    c.set('user', (session?.user as SessionUser) ?? null);
  } catch {
    c.set('user', null);
  }
  await next();
});

/**
 * v2 M2+ H8.2 polish (2026-08-17) — render a friendly HTML error
 * page for the POST handler's failure cases. The 4 error codes
 * from `lib/outbound-actions.ts` each get a tailored message +
 * a "← Back to preview" link. The shape mirrors the GET handler's
 * 404 page for consistency.
 */
function renderActionError(
  currentPath: string,
  user: SessionUser,
  orgs: OrgSummary[],
  trial: TrialState,
  id: string,
  err: ActionError,
): Response {
  let title = 'Error · Tidy';
  let heading = 'Something went wrong';
  let body = err.message;
  if (err.error === 'not_found') {
    title = 'Not found · Tidy';
    heading = 'Email not found';
    body = 'This email may have been deleted or doesn\'t belong to your org.';
  } else if (err.error === 'not_owner') {
    title = 'Not your draft · Tidy';
    heading = 'You can only edit your own drafts';
    body = err.message;
  } else if (err.error === 'invalid_status') {
    title = 'Already ' + (err.currentStatus ?? 'updated') + ' · Tidy';
    heading = `Email is ${err.currentStatus ?? 'no longer a draft'}`;
    body = err.message;
  } else if (err.error === 'send_failed') {
    title = 'Send failed · Tidy';
    heading = 'Email provider returned an error';
    body = 'The draft is marked as failed. You can review + try again from the preview page.';
  } else if (err.error === 'no_updates') {
    title = 'No changes · Tidy';
    heading = 'Nothing to save';
    body = err.message;
  }
  const backLink = `<a class="btn" href="/app/outbound/preview/${escape(id)}">← Back to preview</a>`;
  const historyLink = `<a class="btn btn-ghost" href="/app/outbound/history">Email history</a>`;
  return new Response(
    renderShell({
      title,
      body: `<div class="shell-narrow"><span class="eyebrow">${escape(err.error)}</span><h1>${escape(heading)}</h1><p style="color:var(--paper-2);margin:16px 0 24px;">${escape(body)}</p>${backLink} ${historyLink}</div>`,
      env: 'signed-in',
      user,
      currentPath,
      orgs,
      trial,
    }),
    {
      status:
        err.error === 'not_found'
          ? 404
          : err.error === 'not_owner'
            ? 403
            : err.error === 'invalid_status'
              ? 409
              : err.error === 'send_failed'
                ? 502
                : 400,
      headers: { 'Cache-Control': 'no-store', 'Content-Type': 'text/html; charset=utf-8' },
    },
  );
}

/**
 * Render the variables JSON as a key-value table. The preview
 * page shows the variables as read-only so the operator can
 * confirm the values look right before sending.
 */
function renderVariablesTable(variables: Record<string, unknown>): string {
  const keys = Object.keys(variables);
  if (keys.length === 0) {
    return '<p class="muted">No variables.</p>';
  }
  const rows = keys
    .map(
      (k) => `
        <tr>
          <td><code>${escape(k)}</code></td>
          <td>${escape(JSON.stringify(variables[k]))}</td>
        </tr>`,
    )
    .join('');
  return `
    <table class="email-variables">
      <thead>
        <tr>
          <th>Variable</th>
          <th>Value</th>
        </tr>
      </thead>
      <tbody>${rows}</tbody>
    </table>`;
}

/**
 * Render the preview page body.
 *
 * v2 M2+ H8.2 polish (2026-08-17) — the form is a single HTML
 * form with `<button name="_action" value="send|cancel|save-draft">`
 * submit buttons. All editable fields (subject, body, personal note)
 * are inputs inside the same form, so the operator's edits are
 * always submitted with the right action. The H8.2 first cut had 3
 * separate forms which caused the "Save as draft" button to submit
 * a stale hidden `subject` instead of the operator's edit.
 *
 * The body editor edits `bodyHtml` (the actual content that gets
 * sent). The H8.2 first cut edited `bodyText` while the email
 * sent as `bodyHtml` — operator's edits were silently dropped.
 * The polish inverts the relationship: edit what gets sent.
 *
 * The 3 actions are only enabled for drafts (the other 3
 * states are terminal). For non-owners, the actions are
 * disabled with a tooltip explaining the owner check.
 */
function renderPreviewBody(args: {
  id: string;
  toAddress: string;
  fromAddress: string;
  subject: string;
  bodyHtml: string;
  bodyText: string;
  variables: Record<string, unknown>;
  personalNote: string | null;
  status: string;
  template: string;
  createdAt: number | Date | null;
  sentAt: number | Date | null;
  failureReason: string | null;
  isOwner: boolean;
}): string {
  const {
    id,
    toAddress,
    fromAddress,
    subject,
    bodyHtml,
    bodyText,
    variables,
    personalNote,
    status,
    template,
    createdAt,
    sentAt,
    failureReason,
    isOwner,
  } = args;

  const statusBadge = `<span class="email-status email-status-${escape(status)}">${escape(status)}</span>`;

  // The actions are only enabled for drafts (the other 3
  // states are terminal). For non-owners, the actions are
  // disabled with a tooltip explaining the owner check.
  const isDraft = status === 'draft';
  const actionsDisabled = !isDraft || !isOwner;
  const disabledReason = !isDraft
    ? `Cannot edit a ${status} email.`
    : !isOwner
      ? 'You can only edit emails you composed.'
      : '';

  // The single form. Each submit button sets the `_action`
  // field. The form's action is THIS route, not the API.
  const formAction = `/app/outbound/preview/${escape(id)}`;

  // The editable subject — a plain text input.
  // H8.2 polish: the body editor is a textarea editing
  // `bodyHtml` (what gets sent). The H8.2 first cut edited
  // `bodyText` while the email sent as `bodyHtml` — operator's
  // edits were silently dropped from the sent email. Editing
  // `bodyHtml` directly is WYSIWYG: what you see is what you
  // send. The H8.2.x polish candidate is a real rich-text
  // editor (Q8.4); the textarea is the v1 spec.
  const editableSubject = isDraft && isOwner
    ? `<input type="text" name="subject" value="${escape(subject)}" maxlength="500" class="email-subject-input" />`
    : `<div class="email-subject-readonly">${escape(subject)}</div>`;

  const editableBody = isDraft && isOwner
    ? `<textarea name="bodyHtml" rows="20" class="email-body-textarea">${escape(bodyHtml)}</textarea>`
    : `<pre class="email-body-pre">${escape(bodyHtml)}</pre>`;

  const editableNote = isDraft && isOwner
    ? `<textarea name="personalNote" rows="3" class="email-note-textarea" placeholder="Add a personal note (prepended to the body on send)">${escape(personalNote ?? '')}</textarea>`
    : personalNote
      ? `<div class="email-note-readonly"><em>${escape(personalNote)}</em></div>`
      : '<div class="muted">No personal note.</div>';

  // The action buttons. Each is a `<button name="_action">` that
  // submits the same form with the right action. The buttons are
  // disabled for non-drafts + non-owners.
  const actionButtons = `
    <div class="email-actions">
      <button type="submit" name="_action" value="send" class="btn btn-primary" ${actionsDisabled ? 'disabled title="' + escape(disabledReason) + '"' : ''}>Send</button>
      <button type="submit" name="_action" value="save-draft" class="btn" ${actionsDisabled ? 'disabled title="' + escape(disabledReason) + '"' : ''}>Save as draft</button>
      <button type="submit" name="_action" value="cancel" class="btn btn-ghost" ${actionsDisabled ? 'disabled title="' + escape(disabledReason) + '"' : ''}>Cancel</button>
      <a class="btn btn-ghost" href="/app/outbound/history">← Back to history</a>
    </div>`;

  // For non-draft rows (sent/cancelled/failed), the actions are
  // disabled but we still want to show a "what is this" block.
  // The status badge + the disabled buttons make it clear.
  return `
    <div class="email-preview">
      <div class="email-preview-header">
        <div>
          <span class="eyebrow">${escape(template)}</span>
          ${statusBadge}
        </div>
        <h1>Email preview</h1>
      </div>
      <form method="post" action="${formAction}" class="email-form">
        <div class="email-fields">
          <div class="email-field">
            <label>To</label>
            <div class="email-field-value">${escape(toAddress)}</div>
          </div>
          <div class="email-field">
            <label>From</label>
            <div class="email-field-value">${escape(fromAddress)}</div>
          </div>
          <div class="email-field">
            <label>Subject</label>
            ${editableSubject}
          </div>
          <div class="email-field">
            <label>Body</label>
            ${editableBody}
            ${isDraft && isOwner ? '<p class="muted email-body-hint">Editing the HTML that will be sent. A plain-text version is derived automatically.</p>' : ''}
          </div>
          <div class="email-field">
            <label>Personal note</label>
            ${editableNote}
          </div>
          <div class="email-field">
            <label>Variables</label>
            ${renderVariablesTable(variables)}
          </div>
          <div class="email-field">
            <label>Metadata</label>
            <dl class="email-field-meta">
              <dt>Created</dt>
              <dd>${escape(formatDateTime(createdAt))}</dd>
              ${sentAt ? `<dt>Sent</dt><dd>${escape(formatDateTime(sentAt))}</dd>` : ''}
              ${failureReason ? `<dt class="email-failure">Failure</dt><dd class="email-failure">${escape(failureReason)}</dd>` : ''}
            </dl>
          </div>
        </div>
        ${actionButtons}
      </form>
    </div>
  `;
}

/**
 * v2 M2+ H8.2 polish (2026-08-17) — load the row + render the
 * page. Returns the page HTML or a 404 page on not-found. The
 * GET handler + the POST handler (after a save-draft success)
 * both need this — they share the "load + render" path.
 *
 * The `?saved=1` query param on the URL triggers a small
 * "Saved." banner at the top of the page (so the operator gets
 * visual confirmation that their save-draft POST worked). The
 * POST handler adds the query param before the 303 redirect.
 */
async function loadAndRender(
  c: Context<{ Bindings: Env; Variables: { user: SessionUser | null } }>,
  user: SessionUser,
  id: string,
): Promise<Response> {
  const { orgs } = await loadUserOrgs(c, user);
  const activeOrg = orgs.find((o) => o.isActive) ?? orgs[0];
  if (!activeOrg) {
    return c.html(
      renderShell({
        title: 'No org · Tidy',
        body: '<div class="shell-narrow"><span class="eyebrow">No org</span><h1>No org found</h1><a class="btn" href="/app">← Back</a></div>',
        env: 'signed-in',
        user,
        currentPath: c.req.path,
      }),
      400,
      { 'Cache-Control': 'no-store' },
    );
  }
  const org = activeOrg;
  const trial = await getTrialState(c, org.id);

  // Load the row (org-scoped). The and() is the H8.1.x sweep fix.
  const db = getDb(c.env.DB);
  const rows = await queryByOrg(db, schema.outboundEmails, org.id)
    .where(
      and(
        eq(schema.outboundEmails.orgId, org.id),
        eq(schema.outboundEmails.id, id),
      ),
    )
    .limit(1);

  // The "?saved=1" banner — added by the POST handler after a
  // save-draft success. We only show it on draft rows (the
  // banner doesn't make sense for sent/cancelled/failed).
  const showSavedBanner = new URL(
    c.req.path + (c.req.url.includes('?') ? c.req.url.slice(c.req.url.indexOf('?')) : ''),
    'http://x',
  ).searchParams.get('saved') === '1';

  if (rows.length === 0) {
    return c.html(
      renderShell({
        title: 'Not found · Tidy',
        body: `<div class="shell-narrow"><span class="eyebrow">404</span><h1>Email not found</h1><p style="color:var(--paper-2);margin:16px 0 24px;">This email may have been deleted or doesn't belong to your org.</p><a class="btn" href="/app/outbound/history">← Back to history</a></div>`,
        env: 'signed-in',
        user,
        currentPath: c.req.path,
        orgs: orgs as OrgSummary[],
        trial: trial ?? undefined,
      }),
      404,
      { 'Cache-Control': 'no-store' },
    );
  }
  const row = rows[0]!;
  const variables = JSON.parse(row.variables) as Record<string, unknown>;
  const isOwner = row.userId === user.id;

  const savedBanner = showSavedBanner && row.status === 'draft'
    ? '<div class="banner banner-success" data-testid="saved-banner"><strong>Saved.</strong> Your edits were applied. The preview shows the latest draft.</div>'
    : '';

  return c.html(
    renderShell({
      title: `Email preview · ${escape(row.subject.slice(0, 60))} · Tidy`,
      body: savedBanner + renderPreviewBody({
        id: row.id,
        toAddress: row.toAddress,
        fromAddress: row.fromAddress,
        subject: row.subject,
        bodyHtml: row.bodyHtml,
        bodyText: row.bodyText,
        variables,
        personalNote: row.personalNote,
        status: row.status,
        template: row.template,
        createdAt: row.createdAt,
        sentAt: row.sentAt,
        failureReason: row.failureReason,
        isOwner,
      }),
      env: 'signed-in',
      user,
      currentPath: c.req.path,
      orgs: orgs as OrgSummary[],
      trial: trial ?? undefined,
    }),
    200,
    { 'Cache-Control': 'no-store' },
  );
}

appOutboundPreview.get('/:id', async (c) => {
  const id = c.req.param('id');
  if (!id) return c.text('missing id', 400);

  const user = c.get('user');
  if (!user) {
    return c.html(
      renderShell({
        title: 'Sign in · Tidy',
        body: '<div class="shell-narrow"><span class="eyebrow">401</span><h1>Sign in required</h1><a class="btn" href="/app/sign-in">Sign in</a></div>',
        env: 'signed-in',
        user: null,
        currentPath: c.req.path,
      }),
      401,
      { 'Cache-Control': 'no-store' },
    );
  }
  return loadAndRender(c, user, id);
});

/**
 * v2 M2+ H8.2 polish (2026-08-17) — POST handler for the 3
 * actions (Send / Cancel / Save as draft). The form posts
 * `application/x-www-form-urlencoded` to this route with the
 * `_action` field set to one of 'send' | 'cancel' | 'save-draft'.
 * The route dispatches to the shared helper + 302s on success.
 *
 * Why on the preview page (not the API):
 *   The H8.2 first cut had the 3 forms POST directly to the
 *   H8.1 JSON API. After clicking "Send" the operator landed
 *   on a JSON response page in the browser. The polish makes
 *   the preview page the form target so the operator gets a
 *   proper HTML redirect.
 */
appOutboundPreview.post('/:id', async (c) => {
  const id = c.req.param('id');
  if (!id) return c.text('missing id', 400);

  const user = c.get('user');
  if (!user) {
    return c.html(
      renderShell({
        title: 'Sign in · Tidy',
        body: '<div class="shell-narrow"><span class="eyebrow">401</span><h1>Sign in required</h1><a class="btn" href="/app/sign-in">Sign in</a></div>',
        env: 'signed-in',
        user: null,
        currentPath: c.req.path,
      }),
      401,
      { 'Cache-Control': 'no-store' },
    );
  }
  const { orgs } = await loadUserOrgs(c, user);
  const activeOrg = orgs.find((o) => o.isActive) ?? orgs[0];
  if (!activeOrg) {
    return c.html(
      renderShell({
        title: 'No org · Tidy',
        body: '<div class="shell-narrow"><span class="eyebrow">No org</span><h1>No org found</h1><a class="btn" href="/app">← Back</a></div>',
        env: 'signed-in',
        user,
        currentPath: c.req.path,
      }),
      400,
      { 'Cache-Control': 'no-store' },
    );
  }
  const org = activeOrg;
  const trial = await getTrialState(c, org.id);

  // Read the form. c.req.formData() handles
  // application/x-www-form-urlencoded (default for HTML forms).
  const form = await c.req.formData();

  // Dispatch to the shared helper.
  const result = await dispatchOutboundAction(
    { db: getDb(c.env.DB), env: c.env, orgId: org.id, userId: user.id },
    id,
    form,
  );

  if (!result.ok) {
    return renderActionError(c.req.path, user, orgs as OrgSummary[], trial, id, result);
  }

  // v2 M2+ H8.3.x polish (2026-08-17) — fire the post-send hook
  // (if any) AFTER the email is sent. The H8.3 v1 limitation
  // was that the call site's downstream effects (bid status
  // flip, audit log) fired BEFORE the 302 — if the operator
  // cancelled on the preview, the effects already fired. The
  // polish moves the effects to a post-send hook that fires
  // ONLY when the email is actually sent. The hook is specified
  // via `metadata.__postSend` on the compose() call.
  if (result.ok && result.status === 'sent') {
    // Re-load the row to get the metadata (the dispatch helper
    // returns the action result, not the row).
    const db = getDb(c.env.DB);
    const rows = await queryByOrg(db, schema.outboundEmails, org.id)
      .where(
        and(
          eq(schema.outboundEmails.orgId, org.id),
          eq(schema.outboundEmails.id, id),
        ),
      )
      .limit(1);
    const row = rows[0];
    if (row?.metadata) {
      const metadata = JSON.parse(row.metadata) as Record<string, unknown>;
      await firePostSendHook(
        { db, env: c.env, orgId: org.id, userId: user.id },
        metadata,
      );
    }
  }

  // Success: redirect per Q8.6 (locked 2026-08-17).
  //   - save-draft → preview page (operator continues editing)
  //   - send       → history page (operator's intent: "send + move on")
  //   - cancel     → history page (operator's intent: "discard + move on")
  const action = String(form.get('_action') ?? '');
  if (action === 'save-draft') {
    // Redirect to the same preview page so the operator sees the
    // latest draft (with the "Saved." banner).
    return c.redirect(`/app/outbound/preview/${id}?saved=1`, 303);
  }
  // send / cancel → history page
  return c.redirect('/app/outbound/history', 303);
});

export default appOutboundPreview;
