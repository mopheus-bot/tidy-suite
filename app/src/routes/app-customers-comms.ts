/**
 * /app/customers/comms — V3 Customers > Communications.
 *
 * Per IA-V3.md §3.2 + §9.5 PR-D (2026-08-14): the V2 Outbound tab
 * (`/app/outbound`) was a combined pre-sale + post-sale email log.
 * V3 splits it into two V3 surfaces:
 *   - `/app/prospects/comms` — pre-sale emails (filtered by prospectId)
 *   - `/app/customers/comms` — post-sale emails (filtered by customerId, this file)
 *
 * Both pages render from the same `email_log` table, filtered by
 * the entity FK. The filter is data-driven: any `email_log` row
 * with a non-null `customer_id` belongs to a customer (post-sale
 * context), and shows up here. Pre-sale types (bid_sent, bid_followup,
 * reengage) that went to a prospect show in Prospects Comms, not here.
 *
 * The popup pattern (per IA-V3.md §3, §7.1) doesn't apply here —
 * email_log rows are read-only event records, not editable
 * entities. The list is the whole experience.
 *
 * Tier-gated to solo+ (preserved from V2's Outbound tab gate).
 */
import { Hono } from 'hono';
import { and, desc, eq, like, sql, type SQL, inArray } from 'drizzle-orm';
import { getDb } from '../db/client';
import * as schema from '../db/schema';
import type { Env } from '../lib/env';
import { loadUserOrgs, getTrialState, hasTierAtLeast, type Tier } from '../lib/auth-middleware';
import { escape, renderShell, type SessionUser } from '../lib/page';
import { buildHref, searchForm } from '../lib/list';

const appCustomersComms = new Hono<{
  Bindings: Env;
  Variables: { user: SessionUser | null };
}>();

// IA-V3 PR-B (2026-08-14): sub-app middleware scoped to `/` (not
// `*`) so V3 sub-paths under this surface fall through to the
// parent's notFound handler. See IA-V3.md §14.3 for the rationale.
appCustomersComms.use('/', async (c, next) => {
  const user = c.get('user');
  if (!user) return c.redirect('/');
  await next();
});

// =============================================================================
// Email type taxonomy + presentation
// =============================================================================
//
// Shared between Customers > Comms and Prospects > Comms (per PR-D
// the V2 Outbound view split by entity). Kept in this file (and
// duplicated in app-prospects-comms.ts) to avoid a cross-route
// shared import — the V2 outbound had the same shape. If a third
// comms view lands (e.g. a global "all emails" view) the table
// should be extracted to lib/email-types.ts.

const EMAIL_TYPES = [
  'bid_sent',
  'bid_followup',
  'reengage',
  'invoice_sent',
  'invoice_reminder',
  'welcome',
  'beta_application',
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
    if (future < 7 * day) return 'in ' + Math.floor(future / day) + 'd';
    return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  }
  if (diff < 60 * 60 * 1000) return Math.max(1, Math.floor(diff / (60 * 1000))) + 'm ago';
  if (diff < day) return Math.floor(diff / (60 * 60 * 1000)) + 'h ago';
  if (diff < 7 * day) return Math.floor(diff / day) + 'd ago';
  if (diff < 30 * day) return Math.floor(diff / (7 * day)) + 'w ago';
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

function formatAbsoluteDate(iso: string | Date | null | undefined): string {
  if (!iso) return '—';
  const d = iso instanceof Date ? iso : new Date(iso);
  if (isNaN(d.getTime())) return '—';
  return d.toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' });
}

// =============================================================================
// Page renderer
// =============================================================================

function buildCommsList(opts: {
  rows: Array<{
    id: string;
    type: EmailType;
    subject: string;
    sentAt: string | Date;
    openedAt: string | Date | null;
    clickedAt: string | Date | null;
    customerId: string | null;
    bidId: string | null;
  }>;
  customerNameById: Record<string, string>;
  bidTitleById: Record<string, string>;
  basePath: string;
  validType: EmailType | null;
  q: string;
}): string {
  const { rows, customerNameById, bidTitleById, basePath, validType, q } = opts;

  const qs = new URLSearchParams();
  if (validType) qs.set('type', validType);
  if (q) qs.set('q', q);

  const typeFilterLinks = [
    '<a href="' + buildHref(basePath, qs, { type: null }) + '"' + (validType === null && !q ? ' class="active"' : '') + '>All</a>',
    ...EMAIL_TYPES.map((t) =>
      '<a href="' + buildHref(basePath, qs, { type: t }) + '"' + (validType === t ? ' class="active"' : '') + '>' + escape(EMAIL_TYPE_LABEL[t]) + '</a>'
    ),
  ].join('');

  const filterBar = '<div class="filter-bar">'
    + '<h2 style="margin:0;font-size:18px;">Outbound emails <span class="muted">(' + rows.length + ')</span></h2>'
    + '<div class="filter-group">'
    + '<span class="eyebrow">Filter</span>'
    + typeFilterLinks
    + '</div>'
    + searchForm(qs, basePath, { placeholder: 'Search subject…' })
    + '</div>';

  if (rows.length === 0) {
    const emptyTitle = q ? 'No matches' : 'No customer emails yet';
    const emptyBody = q
      ? 'Nothing matches &ldquo;' + escape(q) + '&rdquo;' + (validType ? ' in ' + escape(EMAIL_TYPE_LABEL[validType]) : '') + '.'
      : 'When you send an invoice, a payment reminder, or a welcome email to a customer, the email will land here.';
    const cta = q || validType
      ? '<a class="btn" href="' + basePath + '">Clear filters</a>'
      : '<a class="btn btn-primary" href="/app/customers/invoices?new=1">+ Create your first invoice</a>';
    return '<div class="cream-card-sm" style="margin-bottom:16px;">' + filterBar + '</div>'
      + '<div class="table-empty">'
      + '<h2 style="margin:0 0 8px;font-size:20px;">' + emptyTitle + '</h2>'
      + '<p style="margin:0 0 20px;">' + emptyBody + '</p>'
      + cta
      + '</div>';
  }

  const listItems = rows.map((r) => {
    const pill = EMAIL_TYPE_PILL[r.type] ?? EMAIL_TYPE_PILL.invoice_sent!;
    const recipient = r.customerId
      ? (customerNameById[r.customerId] ?? '—')
      : r.bidId
        ? (bidTitleById[r.bidId] ?? '—')
        : '—';
    const opened = r.openedAt ? '<span class="comms-engagement" title="Opened">👁</span>' : '';
    const clicked = r.clickedAt ? '<span class="comms-engagement" title="Clicked">↗</span>' : '';
    const customerHref = r.customerId ? '/app/customers/list?customer=' + encodeURIComponent(r.customerId) : null;
    const recipientHref = customerHref ?? '#';
    return '<li class="comms-item">'
      + '<a class="comms-row" href="' + escapeAttr(recipientHref) + '" aria-label="Open ' + escape(r.subject) + '">'
      + '<span class="comms-type-pill" style="background:' + pill.bg + ';color:' + pill.fg + ';">' + escape(EMAIL_TYPE_LABEL[r.type] ?? r.type) + '</span>'
      + '<div class="comms-body">'
      + '<div class="comms-subject">' + escape(r.subject) + '</div>'
      + '<div class="comms-recipient">' + escape(recipient) + '</div>'
      + '</div>'
      + '<div class="comms-meta">'
      + opened + clicked
      + '<span class="comms-date" title="' + escape(formatAbsoluteDate(r.sentAt)) + '">' + escape(formatRelativeDate(r.sentAt)) + '</span>'
      + '</div>'
      + '</a>'
      + '</li>';
  }).join('');

  return '<div class="cream-card-sm" style="margin-bottom:16px;">'
    + filterBar
    + '<ul class="comms-list" aria-label="Customer emails">'
    + listItems
    + '</ul>'
    + '</div>';
}

function buildCommsStyles(): string {
  return '<style>'
    + '.comms-list { list-style: none; padding: 0; margin: 0; }'
    + '.comms-item { border-bottom: 1px solid rgba(0, 0, 0, 0.06); }'
    + '.comms-item:last-child { border-bottom: 0; }'
    + '.comms-row { display: grid; grid-template-columns: 160px 1fr auto; gap: 16px; align-items: center; padding: 14px 12px; text-decoration: none; color: var(--ink); transition: background 150ms ease; }'
    + '.comms-row:hover { background: rgba(102, 51, 153, 0.04); }'
    + '.comms-type-pill { display: inline-flex; align-items: center; justify-content: center; font-family: ui-monospace, "JetBrains Mono", monospace; font-size: 11px; font-weight: 600; letter-spacing: 0.10em; text-transform: uppercase; padding: 4px 10px; border-radius: 999px; white-space: nowrap; }'
    + '.comms-body { min-width: 0; }'
    + '.comms-subject { font-size: 14px; font-weight: 500; color: var(--ink); margin-bottom: 2px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }'
    + '.comms-recipient { font-size: 12px; color: rgba(0, 0, 0, 0.55); }'
    + '.comms-meta { display: inline-flex; align-items: center; gap: 8px; font-size: 12px; color: rgba(0, 0, 0, 0.55); }'
    + '.comms-engagement { font-size: 14px; opacity: 0.7; }'
    + '.comms-date { white-space: nowrap; }'
    + '</style>';
}

function buildUpsellBody(): string {
  return '<div class="shell" style="max-width:720px;margin:0 auto;">'
    + '<div class="page-head" style="margin-bottom:16px;">'
    + '<div><span class="eyebrow">Customers</span><h1 style="margin-top:8px;">Communications</h1></div>'
    + '</div>'
    + '<div class="cream-card" style="padding:32px;text-align:center;">'
    + '<h2 style="margin:0 0 8px;font-size:22px;">Email history is a Solo feature</h2>'
    + '<p style="margin:0 0 20px;color:rgba(0,0,0,0.65);">Upgrade to Solo to see every invoice, payment reminder, and welcome email you&rsquo;ve sent to customers.</p>'
    + '<a class="btn btn-cta" href="/app/billing" style="display:inline-block;text-decoration:none;">View plans</a>'
    + '</div></div>';
}

function buildPageBody(opts: {
  rowsCount: number;
  validType: EmailType | null;
  q: string;
  listHtml: string;
  stylesHtml: string;
}): string {
  const { rowsCount, validType, q, listHtml, stylesHtml } = opts;
  let pageSub: string;
  if (rowsCount === 0) {
    pageSub = 'Invoices, payment reminders, and welcome emails to your customers.';
  } else {
    pageSub = rowsCount + ' ' + (rowsCount === 1 ? 'email' : 'emails') + ' sent to customers'
      + (validType ? ' · ' + EMAIL_TYPE_LABEL[validType] : '')
      + (q ? ' matching "' + q + '"' : '')
      + '.';
  }
  return '<div class="shell">'
    + '<div class="page-head">'
    + '<div>'
    + '<span class="eyebrow">Customers</span>'
    + '<h1 style="margin-top:8px;">Communications</h1>'
    + '<p class="page-sub">' + escape(pageSub) + '</p>'
    + '</div>'
    + '<div class="action-bar">'
    + '<a class="btn" href="/app/customers/invoices?new=1">+ New invoice</a>'
    + '</div>'
    + '</div>'
    + '<div class="cream-section" style="margin-top:24px;">' + listHtml + '</div>'
    + '</div>'
    + stylesHtml;
}

// =============================================================================
// GET /
// =============================================================================

appCustomersComms.get('/', async (c) => {
  const user = c.get('user');
  if (!user) return c.redirect('/');

  const { orgs } = await loadUserOrgs(c, user);
  if (orgs.length === 0) return c.redirect('/app');
  const orgId = orgs.find((o) => o.isActive)?.id ?? orgs[0]!.id;
  const activeOrg = orgs.find((o) => o.isActive) ?? orgs[0]!;
  const trial = await getTrialState(c, orgId);

  const db = getDb(c.env.DB);

  // Tier gate: solo+ can view their own outbound log (preserved
  // from V2's Outbound tab). Below solo: show the upsell card.
  const tierRow = await db
    .select({ tier: schema.organizations.tier })
    .from(schema.organizations)
    .where(eq(schema.organizations.id, orgId))
    .limit(1);
  const tier = (tierRow[0]?.tier ?? 'free') as Tier;
  if (!hasTierAtLeast(tier, 'solo')) {
    return c.html(
      renderShell({
        title: 'Communications · ' + activeOrg.name,
        body: buildUpsellBody(),
        env: 'signed-in',
        user,
        currentPath: c.req.path,
        orgs,
        trial,
      }),
      200,
      { 'Cache-Control': 'no-store' }
    );
  }

  const qs = new URL(c.req.url).searchParams;
  const typeRaw = qs.get('type');
  const validType = typeRaw && (EMAIL_TYPES as readonly string[]).includes(typeRaw) ? (typeRaw as EmailType) : null;
  const q = (qs.get('q') ?? '').slice(0, 100).trim();

  // Customer-side filter: customerId IS NOT NULL. The V2 outbound
  // hub showed ALL emails; V3 splits by entity so the user sees
  // post-sale comms here and pre-sale comms on the prospects side.
  const filters: SQL[] = [
    eq(schema.emailLog.orgId, orgId),
  ];
  if (validType) filters.push(eq(schema.emailLog.type, validType));
  if (q) {
    filters.push(like(schema.emailLog.subject, '%' + q + '%'));
  }

  const rows = await db
    .select({
      id: schema.emailLog.id,
      type: schema.emailLog.type,
      subject: schema.emailLog.subject,
      sentAt: schema.emailLog.sentAt,
      openedAt: schema.emailLog.openedAt,
      clickedAt: schema.emailLog.clickedAt,
      customerId: schema.emailLog.customerId,
      bidId: schema.emailLog.bidId,
    })
    .from(schema.emailLog)
    .where(and(...filters, sql`${schema.emailLog.customerId} IS NOT NULL`))
    .orderBy(desc(schema.emailLog.sentAt))
    .limit(100);

  // Resolve customer / bid names for the recipient column.
  const customerIds = Array.from(new Set(rows.map((r) => r.customerId).filter((v): v is string => Boolean(v))));
  const bidIds = Array.from(new Set(rows.map((r) => r.bidId).filter((v): v is string => Boolean(v))));

  const customerNameById: Record<string, string> = {};
  if (customerIds.length > 0) {
    const cRows = await db
      .select({ id: schema.customers.id, name: schema.customers.name })
      .from(schema.customers)
      .where(inArray(schema.customers.id, customerIds));
    for (const r of cRows) customerNameById[r.id] = r.name;
  }
  const bidTitleById: Record<string, string> = {};
  if (bidIds.length > 0) {
    const bRows = await db
      .select({ id: schema.bids.id, title: schema.bids.title })
      .from(schema.bids)
      .where(inArray(schema.bids.id, bidIds));
    for (const r of bRows) bidTitleById[r.id] = r.title;
  }

  // Compute the body in a single function call — keeps the
  // c.html(...) call simple and matches the V2 invoice file's
  // shape (a pre-computed `body` variable). Avoids nested
  // template literal soup in the render call.
  const body = buildPageBody({
    rowsCount: rows.length,
    validType,
    q,
    listHtml: buildCommsList({
      rows: rows.map((r) => ({ ...r, type: r.type as EmailType })),
      customerNameById,
      bidTitleById,
      basePath: '/app/customers/comms',
      validType,
      q,
    }),
    stylesHtml: buildCommsStyles(),
  });

  return c.html(
    renderShell({
      title: 'Communications · ' + activeOrg.name,
      body,
      env: 'signed-in',
      user,
      currentPath: c.req.path,
      orgs,
      trial,
    }),
    200,
    { 'Cache-Control': 'no-store' }
  );
});

export default appCustomersComms;
