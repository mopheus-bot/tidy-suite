/**
 * v2 M2+ H8.2 (2026-08-17) — /app/outbound/history — the H8
 * outbound history page.
 *
 * Per DB-HARDEN.md §7.7 (H8.2 sub-slice spec — Preview page UI +
 * history page stub):
 *   The history page is the "where did my email go" surface. It
 *   shows the per-org chronological list of outbound_emails
 *   (drafts + sent + cancelled + failed), with a link to each
 *   draft's preview page. The page is server-rendered HTML
 *   (no JS framework).
 *
 * v2 M2+ H8.2 polish (2026-08-17) — the H8.2 first cut made
 * sent/cancelled/failed rows show the subject as plain text
 * (the spec said "H8.2.x polish adds a 'view' link to a future
 * detail page"). The polish makes the subject a link to the
 * preview page for ALL statuses — the preview page already
 * renders sent/cancelled/failed correctly with the actions
 * disabled, so the same page works for both editing drafts +
 * viewing past sends. This is a 1-line polish that ships now;
 * the dedicated "view" detail page is still H8.2.x-future.
 *
 * Default pagination: 50 rows (the H3 activity page pattern).
 * Default sort: newest first (Q8.5 — locked 2026-08-17).
 *
 * Why a separate route (not a sub-router of the preview page):
 *   The preview page is keyed by `/:id`. The history page is
 *   keyed by no id + a `?status=` query param filter. Two
 *   different route shapes; two files keeps the code simple.
 */
import { Hono } from 'hono';
import { desc, eq, and } from 'drizzle-orm';
// (and() is used to combine the orgId + status filters per the
//  H8.1.x sweep — see the load query below.)
import { getDb } from '../db/client';
import { createAuth } from '../lib/auth';
import * as schema from '../db/schema';
import { queryByOrg } from '../lib/db-safety';
import type { Env } from '../lib/env';
import { loadUserOrgs, getTrialState, type TrialState } from '../lib/auth-middleware';
import {
  escape,
  renderShell,
  type SessionUser,
  type OrgSummary,
} from '../lib/page';
import { formatDateTime } from '../lib/format';

const appOutboundHistory = new Hono<{
  Bindings: Env;
  Variables: { user: SessionUser | null };
}>();

appOutboundHistory.use('*', async (c, next) => {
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
 * v2 M2+ H8.2 polish (2026-08-17) — the formatter is now in
 * `lib/format.ts` (shared with the preview page). Removed the
 * local copy to avoid the drift risk.
 */

appOutboundHistory.get('/', async (c) => {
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

  // Read the optional ?status= filter (Q8.5 — locked 2026-08-17).
  // The default is "all" (no filter).
  const statusFilter = c.req.query('status');
  const validStatuses = ['draft', 'sent', 'cancelled', 'failed'] as const;
  type StatusFilter = (typeof validStatuses)[number] | null;
  const status: StatusFilter =
    statusFilter && (validStatuses as readonly string[]).includes(statusFilter)
      ? (statusFilter as StatusFilter)
      : null;

  // Load the rows (org-scoped). The H8.1.x sweep established
  // the pattern: every helper+where chain uses explicit
  // and(eq(orgId), eq(other)) to combine. Even when the chained
  // .where() is the only filter (e.g. the status filter), we
  // include the orgId explicitly to satisfy the lock-in test
  // + to be defensively safe against future Drizzle behavior
  // changes.
  const db = getDb(c.env.DB);
  const baseQuery = status
    ? queryByOrg(db, schema.outboundEmails, org.id).where(
        and(
          eq(schema.outboundEmails.orgId, org.id),
          eq(schema.outboundEmails.status, status),
        ),
      )
    : queryByOrg(db, schema.outboundEmails, org.id).where(
        // The helper's filter is already present, but we add
        // the explicit and() per the H8.1.x sweep lock-in. The
        // single-condition and(eq(...)) is a no-op for the
        // query plan but the lock-in test requires it.
        and(eq(schema.outboundEmails.orgId, org.id)),
      );
  // Limit to the most recent 50 (the H3 activity page pattern).
  // The H8.2 follow-up adds pagination.
  const rows = await baseQuery
    .orderBy(desc(schema.outboundEmails.createdAt))
    .limit(50);

  // The status filter chips (the "All / Drafts / Sent / Cancelled /
  // Failed" tabs at the top of the page). The active chip is
  // highlighted.
  const chips: Array<{ label: string; status: StatusFilter; query: string }> = [
    { label: 'All', status: null, query: '' },
    { label: 'Drafts', status: 'draft', query: '?status=draft' },
    { label: 'Sent', status: 'sent', query: '?status=sent' },
    { label: 'Cancelled', status: 'cancelled', query: '?status=cancelled' },
    { label: 'Failed', status: 'failed', query: '?status=failed' },
  ];
  const chipsHtml = chips
    .map((chip) => {
      const isActive = chip.status === status;
      return `<a class="chip ${isActive ? 'chip-active' : ''}" href="/app/outbound/history${escape(chip.query)}">${escape(chip.label)}</a>`;
    })
    .join(' ');

  // The table. v2 M2+ H8.2 polish (2026-08-17) — the H8.2 first
  // cut made sent/cancelled/failed rows show the subject as
  // plain text. The polish makes the subject a link to the
  // preview page for ALL statuses — the preview page already
  // renders sent/cancelled/failed correctly with the actions
  // disabled (so the operator can still see the recipient +
  // body + metadata, just can't re-send). The dedicated
  // "view" detail page is H8.2.x-future.
  const tableBody = rows.length === 0
    ? '<tr><td colspan="5" class="muted">No emails yet. Drafts you compose from bid, customer, and invoice pages will appear here.</td></tr>'
    : rows
        .map((r: typeof schema.outboundEmails.$inferSelect) => {
          const subjectLink = `<a href="/app/outbound/preview/${escape(r.id)}">${escape(r.subject)}</a>`;
          const statusBadge = `<span class="email-status email-status-${escape(r.status)}">${escape(r.status)}</span>`;
          return `
            <tr>
              <td>${escape(formatDateTime(r.createdAt))}</td>
              <td>${escape(r.toAddress)}</td>
              <td>${escape(r.template)}</td>
              <td>${subjectLink}</td>
              <td>${statusBadge}</td>
            </tr>`;
        })
        .join('');

  const body = `
    <div class="email-history">
      <div class="email-history-header">
        <span class="eyebrow">Outbound</span>
        <h1>Email history</h1>
        <p class="muted">All outbound emails for your org. Drafts can be edited before sending; sent emails are immutable.</p>
      </div>
      <div class="email-history-chips">
        ${chipsHtml}
      </div>
      <table class="email-history-table">
        <thead>
          <tr>
            <th>When</th>
            <th>To</th>
            <th>Template</th>
            <th>Subject</th>
            <th>Status</th>
          </tr>
        </thead>
        <tbody>${tableBody}</tbody>
      </table>
    </div>
  `;

  return c.html(
    renderShell({
      title: 'Email history · Tidy',
      body,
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

export default appOutboundHistory;
