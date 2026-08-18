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
import { loadUserOrgs, getTrialState } from '../lib/auth-middleware';
import {
  escape,
  renderShell,
  type SessionUser,
  type OrgSummary,
} from '../lib/page';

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
 * Format the epoch ms to a human-readable string. Same format
 * the preview page uses (YYYY-MM-DD HH:MM UTC).
 */
function formatDateTime(ms: number | null | undefined): string {
  if (!ms) return '—';
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return '—';
  const yyyy = d.getUTCFullYear();
  const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(d.getUTCDate()).padStart(2, '0');
  const hh = String(d.getUTCHours()).padStart(2, '0');
  const min = String(d.getUTCMinutes()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd} ${hh}:${min} UTC`;
}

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

  // The table. For drafts, a link to the preview page. For
  // sent/cancelled/failed, just the subject (the H8.2 follow-up
  // adds a "view" link to a future detail page).
  const tableBody = rows.length === 0
    ? '<tr><td colspan="5" class="muted">No emails yet. Send one from a bid, customer, or invoice page.</td></tr>'
    : rows
        .map((r: typeof schema.outboundEmails.$inferSelect) => {
          const subjectLink =
            r.status === 'draft'
              ? `<a href="/app/outbound/preview/${escape(r.id)}">${escape(r.subject)}</a>`
              : escape(r.subject);
          const statusBadge = `<span class="email-status email-status-${escape(r.status)}">${escape(r.status)}</span>`;
          return `
            <tr>
              <td>${escape(formatDateTime(r.createdAt instanceof Date ? r.createdAt.getTime() : null))}</td>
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
