/**
 * /app/outbound — Outbound section (PR 5 of NAV-RESTRUCTURE, 2026-08-12).
 *
 * The Outbound section groups everything the office sends out —
 * emails (bid follow-ups, invoice reminders, re-engagement),
 * invoicing, and the planned contracts surface (v2 M1). The page
 * is the default landing of the topnav "Outbound" tab and the
 * home of the per-section sub-nav.
 *
 * URL shape:
 *   /app/outbound                  — emails list (default)
 *   /app/outbound?type=bid_sent    — filter by email type
 *   /app/outbound?q=tower          — search by subject / recipient
 *   /app/outbound/invoices         — invoice list (mounted from appInvoices)
 *   /app/outbound/contracts        — contracts stub (M1)
 *
 * Sub-nav (rendered on every page under /app/outbound):
 *   Emails | Invoicing | Contracts
 *
 * The invoice list is its own route (appInvoices, mounted at
 * /app/outbound/invoices from src/index.ts). The contracts page
 * is a "Coming soon" stub — the contracts table ships in v2 M1,
 * so the page just describes the planned surface and lets the
 * user join the waitlist (email-log already logs bid-sent /
 * invoice-sent / invoice-reminder so we have the data spine
 * for outbound already).
 *
 * Tier gate: solo+ can view their own outbound log; the
 * contracts / re-engagement automation is on a future paid tier
 * once the contracts surface ships.
 */
import { Hono } from 'hono';
import { and, desc, eq, like, or, type SQL, inArray } from 'drizzle-orm';
import { getDb } from '../db/client';
import { createAuth } from '../lib/auth';
import * as schema from '../db/schema';
import type { Env } from '../lib/env';
import { loadUserOrgs, getTrialState } from '../lib/auth-middleware';
import { escape, renderShell, renderTabSubnav, APP_TOPNAV, type SessionUser, type OrgSummary } from '../lib/page';
import { buildHref, searchForm } from '../lib/list';

const appOutbound = new Hono<{
  Bindings: Env;
  Variables: { user: SessionUser | null };
}>();

appOutbound.use('*', async (c, next) => {
  try {
    const ba = createAuth(c.env);
    const session = await ba.api.getSession({ headers: c.req.raw.headers });
    c.set('user', (session?.user as SessionUser) ?? null);
  } catch {
    c.set('user', null);
  }
  await next();
});

// =============================================================================
// Helpers
// =============================================================================

const EMAIL_TYPES = [
  'bid_sent',
  'bid_followup',
  'reengage',
  'invoice_sent',
  'invoice_reminder',
  'welcome',
  'beta_application',
  // PR DocuSeal (2026-08-12) — signature lifecycle events land in
  // the same emailLog table (the resendMessageId column is reused
  // for the DocuSeal submission ID; both are external service
  // message IDs). The Outbound view shows them in the same list
  // with their own pill colors so the operator can see the
  // request → completion arc next to the bid-sent / follow-up
  // / invoice events.
  'signature_request',
  'signature_completed',
] as const;
type EmailType = (typeof EMAIL_TYPES)[number];

const EMAIL_TYPE_LABEL: Record<EmailType, string> = {
  bid_sent: 'Bid sent',
  bid_followup: 'Bid follow-up',
  reengage: 'Re-engage',
  invoice_sent: 'Invoice sent',
  invoice_reminder: 'Invoice reminder',
  welcome: 'Welcome',
  beta_application: 'Beta application',
  signature_request: '✍️ Signature sent',
  signature_completed: '✅ Signed',
};

const EMAIL_TYPE_PILL: Record<EmailType, { bg: string; fg: string }> = {
  bid_sent: { bg: 'rgba(102, 51, 153, 0.18)', fg: '#5a2ca0' },
  bid_followup: { bg: 'rgba(232, 184, 71, 0.22)', fg: '#8b6914' },
  reengage: { bg: 'rgba(107, 158, 110, 0.22)', fg: '#2f5d33' },
  invoice_sent: { bg: 'rgba(31, 117, 162, 0.18)', fg: '#1f75a2' },
  invoice_reminder: { bg: 'rgba(199, 90, 60, 0.18)', fg: '#6b2a18' },
  welcome: { bg: 'rgba(167, 139, 250, 0.18)', fg: '#5a2ca0' },
  beta_application: { bg: 'rgba(139, 126, 112, 0.22)', fg: '#4a4135' },
  // DocuSeal signature events: indigo-tinged pills to read as
  // distinct from the gold (bid follow-up) and green (re-engage)
  // families. The ✍️ / ✅ glyphs in the label are intentional —
  // they signal the action (sent for signing / completed) at a
  // glance in the list.
  signature_request: { bg: 'rgba(91, 70, 188, 0.18)', fg: '#3b2a87' },
  signature_completed: { bg: 'rgba(31, 138, 96, 0.20)', fg: '#1a6b3f' },
};

function escapeAttr(s: string): string {
  return s.replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function formatRelativeDate(iso: string | Date | null | undefined): string {
  if (!iso) return '—';
  const d = iso instanceof Date ? iso : new Date(iso);
  if (isNaN(d.getTime())) return '—';
  const now = Date.now();
  const diff = now - d.getTime();
  const day = 24 * 60 * 60 * 1000;
  if (diff < 0) {
    const future = Math.abs(diff);
    if (future < day) return 'in a few hours';
    if (future < 7 * day) return `in ${Math.floor(future / day)}d`;
    return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  }
  if (diff < 60 * 60 * 1000) return `${Math.max(1, Math.floor(diff / (60 * 1000)))}m ago`;
  if (diff < day) return `${Math.floor(diff / (60 * 60 * 1000))}h ago`;
  if (diff < 7 * day) return `${Math.floor(diff / day)}d ago`;
  if (diff < 30 * day) return `${Math.floor(diff / (7 * day))}w ago`;
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

function formatAbsoluteDate(iso: string | Date | null | undefined): string {
  if (!iso) return '—';
  const d = iso instanceof Date ? iso : new Date(iso);
  if (isNaN(d.getTime())) return '—';
  return d.toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' });
}

const OUTBOUND_SUBNAV = (currentPath: string) => renderTabSubnav(currentPath, [
  { href: '/app/outbound', label: 'Emails' },
  { href: '/app/outbound/invoices', label: 'Invoicing' },
  { href: '/app/outbound/contracts', label: 'Contracts' },
]);

// =============================================================================
// Emails list — the default page (GET /)
// =============================================================================

appOutbound.get('/', async (c) => {
  const user = c.get('user');
  if (!user) return c.redirect('/');

  const db = getDb(c.env.DB);
  const { orgs } = await loadUserOrgs(c, user);
  if (orgs.length === 0) return c.redirect('/app');
  const orgId = orgs.find((o) => o.isActive)?.id ?? orgs[0]!.id;
  const activeOrg = orgs.find((o) => o.isActive) ?? orgs[0]!;
  const trial = await getTrialState(c, orgId);

  const qs = new URL(c.req.url).searchParams;
  const typeRaw = qs.get('type');
  const validType = typeRaw && (EMAIL_TYPES as readonly string[]).includes(typeRaw) ? (typeRaw as EmailType) : null;
  const q = (qs.get('q') ?? '').slice(0, 100).trim();

  // Filters
  const filters: SQL[] = [eq(schema.emailLog.orgId, orgId)];
  if (validType) filters.push(eq(schema.emailLog.type, validType));
  if (q) {
    // Search across subject only (the emailLog doesn't store the
    // recipient address — we use the FK to customer / prospect to
    // resolve names after the query).
    filters.push(like(schema.emailLog.subject, `%${q}%`));
  }

  const rows = await db
    .select({
      id: schema.emailLog.id,
      type: schema.emailLog.type,
      subject: schema.emailLog.subject,
      sentAt: schema.emailLog.sentAt,
      openedAt: schema.emailLog.openedAt,
      clickedAt: schema.emailLog.clickedAt,
      resendMessageId: schema.emailLog.resendMessageId,
      customerId: schema.emailLog.customerId,
      prospectId: schema.emailLog.prospectId,
      bidId: schema.emailLog.bidId,
    })
    .from(schema.emailLog)
    .where(and(...filters))
    .orderBy(desc(schema.emailLog.sentAt))
    .limit(100);

  // Resolve customer / prospect / bid names for the recipient column.
  const customerIds = Array.from(new Set(rows.map((r) => r.customerId).filter((v): v is string => Boolean(v))));
  const prospectIds = Array.from(new Set(rows.map((r) => r.prospectId).filter((v): v is string => Boolean(v))));
  const bidIds = Array.from(new Set(rows.map((r) => r.bidId).filter((v): v is string => Boolean(v))));

  const customerNameById: Record<string, string> = {};
  if (customerIds.length > 0) {
    const cRows = await db
      .select({ id: schema.customers.id, name: schema.customers.name })
      .from(schema.customers)
      .where(inArray(schema.customers.id, customerIds));
    for (const r of cRows) customerNameById[r.id] = r.name;
  }
  const prospectNameById: Record<string, string> = {};
  if (prospectIds.length > 0) {
    const pRows = await db
      .select({ id: schema.prospects.id, name: schema.prospects.name })
      .from(schema.prospects)
      .where(inArray(schema.prospects.id, prospectIds));
    for (const r of pRows) prospectNameById[r.id] = r.name;
  }
  const bidTitleById: Record<string, string> = {};
  if (bidIds.length > 0) {
    const bRows = await db
      .select({ id: schema.bids.id, title: schema.bids.title })
      .from(schema.bids)
      .where(inArray(schema.bids.id, bidIds));
    for (const r of bRows) bidTitleById[r.id] = r.title;
  }

  // Filter pills
  const typeFilterLinks = [
    `<a href="${buildHref('/app/outbound', qs, { type: null })}"${validType === null && !q ? ' class="active"' : ''}>All</a>`,
    ...EMAIL_TYPES.map((t) =>
      `<a href="${buildHref('/app/outbound', qs, { type: t })}"${validType === t ? ' class="active"' : ''}>${escape(EMAIL_TYPE_LABEL[t])}</a>`
    ),
  ].join('');

  const filterBar = `<div class="filter-bar">
        <h2 style="margin:0;font-size:18px;">Outbound emails <span class="muted">(${rows.length})</span></h2>
        <div class="filter-group">
          <span class="eyebrow">Filter</span>
          ${typeFilterLinks}
        </div>
        ${searchForm(qs, '/app/outbound', { placeholder: 'Search subject…' })}
      </div>`;

  const body = rows.length === 0
    ? `<div class="cream-card-sm" style="margin-bottom:16px;">
        ${filterBar}
      </div>
      <div class="table-empty">
        <h2 style="margin:0 0 8px;font-size:20px;">${q ? 'No matches' : 'No outbound emails yet'}</h2>
        <p style="margin:0 0 20px;">${q
          ? `Nothing matches &ldquo;${escape(q)}&rdquo;${validType ? ` in ${escape(EMAIL_TYPE_LABEL[validType])}` : ''}.`
          : 'Once you send a bid, follow up on a lost deal, or invoice a customer, the email will land here.'}</p>
        ${q || validType ? `<a class="btn" href="/app/outbound">Clear filters</a>` : '<a class="btn btn-primary" href="/app/pipeline/bids/new">+ Send your first bid</a>'}
      </div>`
    : `<div class="cream-card-sm" style="margin-bottom:16px;">
        ${filterBar}
        <ul class="outbound-list" aria-label="Outbound emails">
          ${rows.map((r) => {
            const t = r.type as EmailType;
            const pill = EMAIL_TYPE_PILL[t] ?? EMAIL_TYPE_PILL.bid_sent!;
            const recipient = r.customerId
              ? (customerNameById[r.customerId] ?? '—')
              : r.prospectId
                ? `${prospectNameById[r.prospectId] ?? '—'} (prospect)`
                : r.bidId
                  ? bidTitleById[r.bidId] ?? '—'
                  : '—';
            const sentAtIso = r.sentAt instanceof Date ? r.sentAt.toISOString() : r.sentAt;
            const opened = r.openedAt ? '<span class="outbound-engagement" title="Opened">👁</span>' : '';
            const clicked = r.clickedAt ? '<span class="outbound-engagement" title="Clicked">↗</span>' : '';
            const bidHref = r.bidId ? `/app/pipeline/bids/${escape(r.bidId)}` : null;
            const customerHref = r.customerId ? `/app/pipeline/customers?customer=${escape(r.customerId)}` : null;
            const prospectHref = r.prospectId ? `/app/pipeline/prospects?prospect=${escape(r.prospectId)}` : null;
            const recipientHref = bidHref ?? customerHref ?? prospectHref ?? '#';
            return `<li class="outbound-item">
              <a class="outbound-row" href="${escapeAttr(recipientHref)}" aria-label="Open ${escape(r.subject)}">
                <span class="outbound-type-pill" style="background:${pill.bg};color:${pill.fg};">${escape(EMAIL_TYPE_LABEL[t] ?? t)}</span>
                <div class="outbound-body">
                  <div class="outbound-subject">${escape(r.subject)}</div>
                  <div class="outbound-recipient">${escape(recipient)}</div>
                </div>
                <div class="outbound-meta">
                  ${opened}${clicked}
                  <span class="outbound-date" title="${escape(formatAbsoluteDate(sentAtIso))}">${escape(formatRelativeDate(sentAtIso))}</span>
                </div>
              </a>
            </li>`;
          }).join('')}
        </ul>
      </div>`;

  const fullBody = `
    <div class="shell">
      <div class="page-head">
        <div>
          <span class="eyebrow">${rows.length} ${rows.length === 1 ? 'email' : 'emails'}${validType ? ` · ${escape(EMAIL_TYPE_LABEL[validType])}` : ''}${q ? ` matching &ldquo;${escape(q)}&rdquo;` : ''}</span>
          <h1>Outbound</h1>
          <p class="page-sub">Every email Tidy sent on your behalf &mdash; bids, follow-ups, invoices, reminders.</p>
        </div>
        <div class="action-bar">
          <a class="btn" href="/app/pipeline/bids/new">+ New bid</a>
          <a class="btn" href="/app/outbound/invoices">Invoices</a>
        </div>
      </div>
      ${OUTBOUND_SUBNAV('/app/outbound')}
      <div class="cream-section" style="margin-top:24px;">
        ${body}
      </div>
    </div>

    <style>
      .outbound-list { list-style: none; padding: 0; margin: 0; }
      .outbound-item { border-bottom: 1px solid rgba(0, 0, 0, 0.06); }
      .outbound-item:last-child { border-bottom: 0; }
      .outbound-row {
        display: grid;
        grid-template-columns: 140px 1fr auto;
        gap: 16px;
        align-items: center;
        padding: 14px 12px;
        text-decoration: none;
        color: var(--ink);
        transition: background 150ms ease;
      }
      .outbound-row:hover { background: rgba(102, 51, 153, 0.04); }
      .outbound-type-pill {
        display: inline-flex; align-items: center; justify-content: center;
        font-size: 11px; letter-spacing: 0.04em; text-transform: uppercase;
        padding: 4px 10px; border-radius: 999px;
        font-weight: 500;
        width: fit-content;
      }
      .outbound-body { min-width: 0; }
      .outbound-subject {
        font-size: 15px; font-weight: 500; color: var(--ink);
        white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
        max-width: 100%;
      }
      .outbound-recipient {
        font-size: 13px; color: rgba(0, 0, 0, 0.6);
        margin-top: 2px;
        white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
      }
      .outbound-meta {
        display: flex; align-items: center; gap: 8px;
        font-size: 12px; color: rgba(0, 0, 0, 0.5);
        font-family: ui-monospace, 'JetBrains Mono', monospace;
        white-space: nowrap;
      }
      .outbound-engagement {
        display: inline-flex; align-items: center; justify-content: center;
        width: 22px; height: 22px;
        background: rgba(102, 51, 153, 0.1);
        color: #5a2ca0;
        border-radius: 50%;
        font-size: 12px;
      }
      @media (max-width: 600px) {
        .outbound-row { grid-template-columns: 1fr; gap: 6px; }
        .outbound-type-pill { width: fit-content; }
        .outbound-meta { justify-content: flex-end; }
      }
    </style>
  `;

  return c.html(
    renderShell({
      title: 'Outbound · Tidy',
      body: fullBody,
      env: 'signed-in',
      user,
      topnav: APP_TOPNAV,
      currentPath: c.req.path,
      orgs: orgs as OrgSummary[],
      trial,
    }),
    200,
    { 'Cache-Control': 'no-store' }
  );
});

// =============================================================================
// Contracts stub (GET /contracts) — ships in v2 M1.
// =============================================================================

appOutbound.get('/contracts', async (c) => {
  const user = c.get('user');
  if (!user) return c.redirect('/');

  const { orgs } = await loadUserOrgs(c, user);
  if (orgs.length === 0) return c.redirect('/app');
  const orgId = orgs.find((o) => o.isActive)?.id ?? orgs[0]!.id;
  const trial = await getTrialState(c, orgId);

  const body = `
    <div class="shell">
      <div class="page-head">
        <div>
          <span class="eyebrow">Planned · v2 M1</span>
          <h1>Contracts</h1>
          <p class="page-sub">Auto-renewing service contracts with materials, schedules, and DocuSeal signatures.</p>
        </div>
      </div>
      ${OUTBOUND_SUBNAV('/app/outbound/contracts')}

      <div class="cream-card" style="padding:36px 40px;">
        <div style="display:flex;align-items:center;gap:16px;margin-bottom:16px;">
          <span class="contracts-soon-pill">COMING IN v2 · M1</span>
        </div>
        <h2 style="margin:0 0 12px;font-size:24px;color:var(--ink);">What this surface will do</h2>
        <p style="margin:0 0 20px;color:rgba(0,0,0,0.7);max-width:60ch;line-height:1.55;">
          Contracts are the closed loop between a signed bid and the recurring schedule that follows.
          Each contract lives on a customer, references a price profile, and materializes the next 30
          days of jobs on the schedule. Once they ship, the contracts surface here will let you:
        </p>
        <ul class="contracts-feature-list">
          <li><strong>Convert a won bid into a contract</strong> with one click — bid metadata + price profile + visit cadence get copied over.</li>
          <li><strong>Auto-materialize schedule entries</strong> for the next 30 days (rolling window), so a contract signed today already has next month&rsquo;s jobs on the schedule.</li>
          <li><strong>DocuSeal signature flow</strong> — the bid PDF is sent to the prospect for signature; signed copy auto-stores against the contract.</li>
          <li><strong>Materials &amp; consumables</strong> on the contract body, so each visit pulls from the right inventory bucket.</li>
          <li><strong>Renewal automation</strong> &mdash; Tidy emails the customer 30 days before a contract ends, with one-click renewal.</li>
        </ul>
        <p class="muted" style="margin:24px 0 0;font-size:13px;">
          Want early access? Email <a href="mailto:tidy-test-account@proton.me" style="color:var(--primary);">tidy-test-account@proton.me</a> and we&rsquo;ll flag your org when contracts ship.
        </p>
      </div>
    </div>

    <style>
      .contracts-soon-pill {
        display: inline-flex; align-items: center; justify-content: center;
        font-size: 10px; letter-spacing: 0.12em; text-transform: uppercase;
        padding: 4px 10px; border-radius: 999px;
        background: rgba(232, 184, 71, 0.18);
        color: #8b6914;
        font-weight: 600;
        font-family: 'JetBrains Mono', ui-monospace, monospace;
      }
      .contracts-feature-list {
        list-style: none; padding: 0; margin: 0;
        display: flex; flex-direction: column;
        gap: 12px;
        max-width: 60ch;
      }
      .contracts-feature-list li {
        position: relative;
        padding: 14px 18px 14px 42px;
        background: rgba(255, 255, 255, 0.6);
        border: 1px solid rgba(0, 0, 0, 0.08);
        border-radius: 12px;
        font-size: 14px;
        line-height: 1.5;
        color: var(--ink);
      }
      .contracts-feature-list li::before {
        content: '→';
        position: absolute;
        left: 16px; top: 14px;
        color: var(--primary);
        font-weight: 600;
        font-size: 16px;
        line-height: 1;
      }
      .contracts-feature-list strong { font-weight: 600; }
    </style>
  `;

  return c.html(
    renderShell({
      title: 'Contracts · Tidy',
      body,
      env: 'signed-in',
      user,
      topnav: APP_TOPNAV,
      currentPath: c.req.path,
      orgs: orgs as OrgSummary[],
      trial,
    }),
    200,
    { 'Cache-Control': 'no-store' }
  );
});

export default appOutbound;
