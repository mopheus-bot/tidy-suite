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
 *   POST to the H8.1 /api/outbound/:id/{send,cancel,save-draft}
 *   endpoints.
 *
 * This route is mounted at `/app/outbound/preview` per the H8
 * spec. The H8.2 history page is a separate route
 * (`app-outbound-history.ts`) mounted at `/app/outbound/history`.
 *
 * The page is org-scoped + owner-scoped. Cross-org access returns
 * 404 (the H8.1 GET endpoint enforces this). Owner-only edits
 * return 403 (the H8.1 send/cancel/save-draft endpoints enforce
 * this; the page renders a friendly message).
 *
 * Why a separate route (not a Hono sub-router of api-outbound.ts):
 *   The /api/outbound/* routes return JSON. The /app/outbound/*
 *   routes return HTML. Mixing them in one file would require
 *   branching on the response type — cleaner to keep them
 *   separate.
 */
import { Hono } from 'hono';
import { getDb } from '../db/client';
import { createAuth } from '../lib/auth';
import * as schema from '../db/schema';
import { and, eq } from 'drizzle-orm';
import { queryByOrg } from '../lib/db-safety';
import type { Env } from '../lib/env';
import { loadUserOrgs, getTrialState } from '../lib/auth-middleware';
import {
  escape,
  renderShell,
  type SessionUser,
  type OrgSummary,
} from '../lib/page';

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
 * Format the sent_at / created_at / updated_at epoch ms to a
 * human-readable string. We don't use the runtime's Intl because
 * that can be locale-dependent; the H8 spec is "show the date +
 * time" and we use a fixed en-US format for consistency with the
 * rest of the /app/* pages.
 */
function formatDateTime(ms: number | null | undefined): string {
  if (!ms) return '—';
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return '—';
  // YYYY-MM-DD HH:MM (UTC) — same format the bid detail page uses.
  const yyyy = d.getUTCFullYear();
  const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(d.getUTCDate()).padStart(2, '0');
  const hh = String(d.getUTCHours()).padStart(2, '0');
  const min = String(d.getUTCMinutes()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd} ${hh}:${min} UTC`;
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
 * Render the preview page body. The 3 actions (Send / Cancel /
 * Save as draft) are HTML forms with method="post" so they
 * work without JS (the form submission is a real navigation
 * to the API endpoint, with a 302 redirect back to the
 * preview page on success).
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
  createdAt: number | null;
  sentAt: number | null;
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

  // The 3 actions are only enabled for drafts (the other 3
  // states are terminal). For non-owners, the actions are
  // disabled with a tooltip explaining the owner check.
  const isDraft = status === 'draft';
  const actionsDisabled = !isDraft || !isOwner;
  const disabledReason = !isDraft
    ? `Cannot edit a ${status} email.`
    : !isOwner
      ? 'You can only edit emails you composed.'
      : '';

  const actionsHtml = `
    <div class="email-actions">
      <form method="post" action="/api/outbound/${escape(id)}/send" style="display:inline">
        <button type="submit" class="btn btn-primary" ${actionsDisabled ? 'disabled title="' + escape(disabledReason) + '"' : ''}>Send</button>
      </form>
      <form method="post" action="/api/outbound/${escape(id)}/save-draft" style="display:inline">
        <input type="hidden" name="subject" value="${escape(subject)}" />
        <button type="submit" class="btn" ${actionsDisabled ? 'disabled title="' + escape(disabledReason) + '"' : ''}>Save as draft</button>
      </form>
      <form method="post" action="/api/outbound/${escape(id)}/cancel" style="display:inline">
        <button type="submit" class="btn btn-ghost" ${actionsDisabled ? 'disabled title="' + escape(disabledReason) + '"' : ''}>Cancel</button>
      </form>
      <a class="btn btn-ghost" href="/app/outbound/history">← Back to history</a>
    </div>`;

  // The editable subject + body — the v1 design uses plain text
  // inputs / textareas. The rich text polish is H8.2.x (deferred
  // per the H8 spec). Inline editing happens on the page; the
  // "Save as draft" form above POSTs the latest values.
  const editableSubject = isDraft && isOwner
    ? `<input type="text" name="subject" value="${escape(subject)}" maxlength="500" class="email-subject-input" form="save-draft-form" />`
    : `<div class="email-subject-readonly">${escape(subject)}</div>`;

  const editableBody = isDraft && isOwner
    ? `<textarea name="bodyText" rows="20" class="email-body-textarea" form="save-draft-form">${escape(bodyText)}</textarea>`
    : `<pre class="email-body-pre">${escape(bodyText)}</pre>`;

  const editableNote = isDraft && isOwner
    ? `<textarea name="personalNote" rows="3" class="email-note-textarea" form="save-draft-form" placeholder="Add a personal note (prepended to the body on send)">${escape(personalNote ?? '')}</textarea>`
    : personalNote
      ? `<div class="email-note-readonly"><em>${escape(personalNote)}</em></div>`
      : '<div class="muted">No personal note.</div>';

  // The "send-draft" form (for the inline edit) is a separate
  // form so the form= attribute on each input can point to it
  // (the actions above are separate forms for Send / Cancel).
  const saveDraftForm = isDraft && isOwner
    ? `<form id="save-draft-form" method="post" action="/api/outbound/${escape(id)}/save-draft" style="display:none"></form>`
    : '';

  return `
    <div class="email-preview">
      <div class="email-preview-header">
        <div>
          <span class="eyebrow">${escape(template)}</span>
          ${statusBadge}
        </div>
        <h1>Email preview</h1>
      </div>
      ${actionsHtml}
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
          <div class="email-field-meta">
            <div><strong>Created:</strong> ${escape(formatDateTime(createdAt))}</div>
            ${sentAt ? `<div><strong>Sent:</strong> ${escape(formatDateTime(sentAt))}</div>` : ''}
            ${failureReason ? `<div class="email-failure"><strong>Failure:</strong> ${escape(failureReason)}</div>` : ''}
          </div>
        </div>
      </div>
      ${actionsHtml}
      ${saveDraftForm}
    </div>
  `;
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

  if (rows.length === 0) {
    return c.html(
      renderShell({
        title: 'Not found · Tidy',
        body: `<div class="shell-narrow"><span class="eyebrow">404</span><h1>Email not found</h1><p style="color:var(--paper-2);margin:16px 0 24px;">This email may have been deleted or doesn't belong to your org.</p><a class="btn" href="/app/outbound/history">← Back to history</a></div>`,
        env: 'signed-in',
        user,
        currentPath: c.req.path,
        orgs: orgs as OrgSummary[],
        trial,
      }),
      404,
      { 'Cache-Control': 'no-store' },
    );
  }
  const row = rows[0]!;
  const variables = JSON.parse(row.variables) as Record<string, unknown>;
  const isOwner = row.userId === user.id;

  return c.html(
    renderShell({
      title: `Email preview · ${escape(row.subject.slice(0, 60))} · Tidy`,
      body: renderPreviewBody({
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
        createdAt: row.createdAt instanceof Date ? row.createdAt.getTime() : null,
        sentAt: row.sentAt instanceof Date ? row.sentAt.getTime() : null,
        failureReason: row.failureReason,
        isOwner,
      }),
      env: 'signed-in',
      user,
      currentPath: c.req.path,
      orgs: orgs as OrgSummary[],
      trial,
    }),
    200,
    { 'Cache-Control': 'no-store' },
  );
});

export default appOutboundPreview;
