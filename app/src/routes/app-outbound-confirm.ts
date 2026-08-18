/**
 * v2 M2+ H8.4 (2026-08-18) — /app/outbound/confirm/:id — the slim
 * confirmation page for Free + Solo tier orgs.
 *
 * Per DB-HARDEN.md §7 (H8 — Email preview page) + §7.5 (H8.4
 * sub-slice spec — Tier gates):
 *   The H8.3 call sites (bids.ts, lost-bids-api.ts, team.ts,
 *   api-customer-portal-access.ts) compose a draft + 302 the
 *   operator to the next page. The next page is tier-aware:
 *     - Free + Solo → THIS page (`/app/outbound/confirm/:id`).
 *       A slim subject-only confirm page: the operator sees the
 *       recipient, subject, and from address — that's it. No
 *       body editor, no variables table, no personal note, no
 *       save-draft. The only choice is "send" or "cancel."
 *     - Pro + Business + Corporate → the full preview page
 *       (`/app/outbound/preview/:id`, sibling route).
 *
 *   The 2 pages share the same underlying data model + the same
 *   shared helpers in `lib/outbound-actions.ts` (the
 *   `dispatchOutboundAction` + `sendOutbound` + `cancelOutbound`
 *   trio). The confirm page is a thin UI shell around the same
 *   helper that the preview page uses. The audit log, the
 *   email-send pipeline, the post-send hooks, the cross-org
 *   guards — all of that is the same code. The only difference
 *   is what the operator sees + how many choices they have.
 *
 * Why a separate page (not a flag on the preview page):
 *   The URL is the operator's "what page am I on" signal. The
 *   confirm page's URL is shareable + bookmarkable + loggable.
 *   A flag-based approach would mix the 2 surfaces in the same
 *   template + the operator couldn't tell from the URL whether
 *   they got the full preview or the slim confirm.
 *
 * Why the page is "subject only" (no body):
 *   The Free + Solo tier is the calculator + the bid pipeline
 *   + the customer DB, but the email composition suite is the
 *   Pro+ feature. The confirm page is the gated-down version:
 *   the operator can SEND the email, but they can't EDIT it
 *   before sending. If they need to edit, they have to upgrade.
 *   The H8.4 page has an inline "Upgrade to Pro" hint on every
 *   page (rendered below the Send/Cancel form), so the operator
 *   can self-serve the upgrade without leaving the flow.
 *
 * The page is org-scoped + owner-scoped. Cross-org access returns
 * 404 (the GET handler enforces this, mirroring the preview page).
 * Owner-only edits return 403 (the shared helpers enforce this;
 * the POST handler renders a friendly message). For Free + Solo
 * orgs, the "non-owner" case is rare (the operator just composed
 * the draft) but the guard is consistent with the preview page.
 *
 * This route is mounted at `/app/outbound/confirm` per the H8.4
 * spec. The H8.2 history page (sibling) is at `/app/outbound/history`.
 * The H8.2 polish's preview page (sibling) is at `/app/outbound/preview`.
 */
import { Hono, type Context } from 'hono';
import { and, eq } from 'drizzle-orm';
import * as schema from '../db/schema';
import { queryByOrg } from '../lib/db-safety';
import { getDb } from '../db/client';
import { loadUserOrgs, getTrialState, type TrialState } from '../lib/auth-middleware';
import {
  dispatchOutboundAction,
  type ActionError,
} from '../lib/outbound-actions';
import { firePostSendHook } from '../lib/outbound-post-send';
import { createAuth } from '../lib/auth';
import {
  escape,
  renderShell,
  type SessionUser,
  type OrgSummary,
} from '../lib/page';
import { formatDateTime } from '../lib/format';
import type { Env } from '../lib/env';

const appOutboundConfirm = new Hono<{
  Bindings: Env;
  Variables: { user: SessionUser | null };
}>();

appOutboundConfirm.use('*', async (c, next) => {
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
 * v2 M2+ H8.4 (2026-08-18) — render a friendly HTML error page
 * for the POST handler's failure cases. Same shape as the
 * preview page's `renderActionError`, minus the "back to preview"
 * link (the confirm page is the destination, not preview).
 */
function renderConfirmError(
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
    body = "This email may have been deleted or doesn't belong to your org.";
  } else if (err.error === 'not_owner') {
    title = 'Not your draft · Tidy';
    heading = 'You can only send your own drafts';
    body = err.message;
  } else if (err.error === 'invalid_status') {
    title = 'Already ' + (err.currentStatus ?? 'updated') + ' · Tidy';
    heading = `Email is ${err.currentStatus ?? 'no longer a draft'}`;
    body = err.message;
  } else if (err.error === 'send_failed') {
    title = 'Send failed · Tidy';
    heading = 'Email provider returned an error';
    body = 'The draft is marked as failed. You can review + try again from the history page.';
  }
  const backLink = `<a class="btn" href="/app/outbound/confirm/${escape(id)}">← Back to confirm</a>`;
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
 * Render the slim confirm page body. The page shows the
 * minimum the operator needs to make a Send/Cancel decision:
 *   - The recipient (To)
 *   - The sender (From)
 *   - The subject (the only "what's in the email" detail visible)
 *   - The status (draft / sent / cancelled / failed)
 *   - The 2 action buttons (Send + Cancel)
 *   - A tier hint ("Upgrade to Pro to edit before sending")
 * The body, the variables, the personal note editor are all
 * hidden — those are the Pro+ surface. The H8.4 spec calls
 * this "subject only" — the operator confirms the recipient +
 * the subject + hits Send. If they want to edit, they upgrade.
 */
function renderConfirmBody(args: {
  id: string;
  toAddress: string;
  fromAddress: string;
  subject: string;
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
    status,
    template,
    createdAt,
    sentAt,
    failureReason,
    isOwner,
  } = args;

  const statusBadge = `<span class="email-status email-status-${escape(status)}">${escape(status)}</span>`;
  const isDraft = status === 'draft';
  const actionsDisabled = !isDraft || !isOwner;
  const disabledReason = !isDraft
    ? `Cannot send a ${status} email.`
    : !isOwner
      ? 'You can only send emails you composed.'
      : '';
  const formAction = `/app/outbound/confirm/${escape(id)}`;

  // The variable row — when + who. The operator can see when
  // the draft was created (so they know if it's stale) and what
  // template generated it (so they know the body shape).
  const createdStr = createdAt
    ? formatDateTime(createdAt instanceof Date ? createdAt.getTime() : Number(createdAt))
    : '—';
  const sentStr = sentAt
    ? formatDateTime(sentAt instanceof Date ? sentAt.getTime() : Number(sentAt))
    : '—';
  const failureBlock = failureReason
    ? `<div class="banner banner-error"><strong>Send failed:</strong> ${escape(failureReason)}</div>`
    : '';

  // The 2 action buttons. Free/Solo don't get "Save as draft" —
  // the confirm page is the terminal step, not an editor.
  const actionButtons = `
    <div class="email-actions">
      <button type="submit" name="_action" value="send" class="btn btn-primary" ${actionsDisabled ? 'disabled title="' + escape(disabledReason) + '"' : ''}>Send</button>
      <button type="submit" name="_action" value="cancel" class="btn btn-ghost" ${actionsDisabled ? 'disabled title="' + escape(disabledReason) + '"' : ''}>Cancel email</button>
      <a class="btn btn-ghost" href="/app/outbound/history">← Back to history</a>
    </div>`;

  // The tier hint. The H8.4 spec says Free + Solo get the slim
  // page. The "Upgrade to Pro" hint is rendered below the form
  // so the operator can self-serve the upgrade without leaving
  // the flow. The hint is informational — Pro+ orgs should never
  // see the confirm page (the call site 302s them to /preview).
  // The H8.4 live-verify asserts that.
  const tierHint = `<aside class="tier-hint"><strong>Free + Solo plans.</strong> You're seeing a slim confirmation because the full email editor (subject edit, body edit, variables table, personal note) is part of the Pro plan. <a href="/app/settings/billing">Upgrade to Pro</a> to edit before sending.</aside>`;

  return `
    <div class="shell-narrow">
      <span class="eyebrow">Confirm email</span>
      <h1>Send this email?</h1>
      ${failureBlock}
      <dl class="email-meta">
        <dt>To</dt>
        <dd><code>${escape(toAddress)}</code></dd>
        <dt>From</dt>
        <dd><code>${escape(fromAddress)}</code></dd>
        <dt>Subject</dt>
        <dd class="email-subject">${escape(subject)}</dd>
        <dt>Template</dt>
        <dd><code>${escape(template)}</code></dd>
        <dt>Status</dt>
        <dd>${statusBadge}</dd>
        <dt>Created</dt>
        <dd>${escape(createdStr)}</dd>
        <dt>Sent</dt>
        <dd>${escape(sentStr)}</dd>
      </dl>
      <form method="post" action="${formAction}" class="email-confirm-form" data-testid="outbound-confirm-form">
        ${actionButtons}
      </form>
      ${tierHint}
    </div>`;
}

/**
 * Load the row + render the page. Mirrors the preview page's
 * `loadAndRender` helper. Cross-org access returns 404.
 */
type ConfirmContext = Context<{
  Bindings: Env;
  Variables: { user: SessionUser | null };
}>;
async function loadAndRender(
  c: ConfirmContext,
  user: SessionUser,
  id: string
): Promise<Response> {
  const { org, orgs } = await loadUserOrgs(c, user);
  if (!org.id) {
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
  const trial = await getTrialState(c, org.id);
  const db = getDb(c.env.DB);
  const rows = await queryByOrg(db, schema.outboundEmails, org.id)
    .where(
      and(
        eq(schema.outboundEmails.orgId, org.id),
        eq(schema.outboundEmails.id, id),
      ),
    )
    .limit(1);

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
  const isOwner = row.userId === user.id;

  return c.html(
    renderShell({
      title: `Confirm email · ${escape(row.subject.slice(0, 60))} · Tidy`,
      body: renderConfirmBody({
        id: row.id,
        toAddress: row.toAddress,
        fromAddress: row.fromAddress,
        subject: row.subject,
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

appOutboundConfirm.get('/:id', async (c) => {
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
 * v2 M2+ H8.4 (2026-08-18) — POST handler. Same dispatch pattern
 * as the preview page. The form posts to this route with
 * `_action=send` or `_action=cancel`. The dispatch helper
 * (shared with the preview page) handles the row update + the
 * email send + the audit log write. The post-send hook fires
 * AFTER the email is sent (for the `send` action) — same as
 * the preview page's behavior.
 */
appOutboundConfirm.post('/:id', async (c) => {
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

  const form = await c.req.formData();

  // Dispatch to the shared helper. Same helper the preview page
  // uses — the audit log, the email-send pipeline, the
  // state-transition guards are identical.
  const result = await dispatchOutboundAction(
    { db: getDb(c.env.DB), env: c.env, orgId: org.id, userId: user.id },
    id,
    form,
  );

  if (!result.ok) {
    return renderConfirmError(c.req.path, user, orgs as OrgSummary[], trial, id, result);
  }

  // v2 M2+ H8.3.x polish (2026-08-17) — fire the post-send hook
  // (if any) AFTER the email is sent. Mirrors the preview page's
  // behavior. The lost-bids re-engagement + the bid-send both
  // register post-send hooks; the confirm page's send path
  // fires them just like the preview page does.
  if (result.ok && result.status === 'sent') {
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

  // Success: redirect to the history page. Same Q8.6 behavior
  // as the preview page (send / cancel → history).
  return c.redirect('/app/outbound/history', 303);
});

export default appOutboundConfirm;
