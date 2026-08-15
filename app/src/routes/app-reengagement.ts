/**
 * /app/prospects/reengagement — Re-engagement queue.
 *
 * v2 M1 PR2 (2026-08-14) — renamed from `app-lost-bids.ts` →
 * `app-reengagement.ts`. The URL is `/app/prospects/reengagement`
 * (canonical; this is the LAUNCH STATE). The previous
 * `/app/prospects/lost` URL 301s to here (preserved for browser
 * history — that path was live from v0.7.10 to v2 M1 PR2). The
 * earlier V0 `/app/lost-bids` and V2 `/app/pipeline/lost` URLs
 * were never live in production (Tidy hasn't launched), so their
 * 301s were removed in the same PR to keep the launch state
 * clean. The page heading, title, and topbar subtab label are all
 * "Re-engagement". The internal class names (`.lost-bid-card`,
 * `.lost-bid-item`, `data-entity-card="lost-bid"`, etc.) STAY
 * unchanged in v1 — they're CSS classes, not user-facing URLs,
 * and renaming them would force a full test rewrite for zero
 * user-visible benefit. The `/api/lost-bids` backend route is
 * also unchanged. See `docs/V2-M1.md` §10.0 (Q3.1 + Q3.1a) for
 * the locked decisions.
 *
 * Server-rendered HTML. Lists every bid where status='lost' for the
 * current org, stalest first (decidedAt asc, nulls last). The point
 * of the page is the *re-engage* affordance — every card has a
 *   - "Reopen as draft" button (one-click PATCH /api/bids/:id/status draft)
 *   - "Re-engage" CTA (POST /api/lost-bids/:id/reengage) with the
 *     re-engagement email template, sent from the org's email
 *     (forwarding copy to the user if they set a bccEmail in profile)
 *   - "Open detail" link
 *
 * Why a dedicated page (not just a filter on /app/bids):
 *   - Stalest-first is the only sort that matters here (re-engage ROI
 *     decays with time). The bids list has it as a "title Z–A" option
 *     nobody picks. Re-engagement page makes it the default.
 *   - The Re-engage + Reopen actions don't fit on the bids list
 *     (bids list is for browsing, re-engagement page is for action).
 *   - Operators asked for it (re-engagement is a separate workflow
 *     from "build a new bid").
 *
 * v0.9 (week 11+): the page was the missing "section" the user
 * remembered from the week 10 Lost re-engagement work (commit 7f18ee2).
 * The pipeline + bids list filter shipped, the dedicated page didn't.
 */
import { Hono } from 'hono';
import { and, asc, desc, eq, inArray, isNotNull, sql } from 'drizzle-orm';
import { getDb } from '../db/client';
import { createAuth } from '../lib/auth';
import * as schema from '../db/schema';
import type { Env } from '../lib/env';
import { loadUserOrgs, getTrialState } from '../lib/auth-middleware';
import { escape, renderShell, type SessionUser, type OrgSummary } from '../lib/page';
import { readListParams, searchForm, sortDropdown as sharedSortDropdown, type SortDir } from '../lib/list';
import {
  renderEntityPopup,
  renderEntityNameField,
  renderEntityFieldRow,
  entityPopupCss,
  entityPopupScript,
} from '../lib/entity-popup';

const appReengagement = new Hono<{
  Bindings: Env;
  Variables: { user: SessionUser | null };
}>();

appReengagement.use('*', async (c, next) => {
  try {
    const ba = createAuth(c.env);
    const session = await ba.api.getSession({ headers: c.req.raw.headers });
    c.set('user', (session?.user as SessionUser) ?? null);
  } catch {
    c.set('user', null);
  }
  await next();
});

// Server-side formatters (the bids list reuses these from list.ts;
// inlined here so this page is self-contained and we can tweak the
// copy without touching shared code).
function formatCents(cents: number): string {
  if (typeof cents !== 'number' || isNaN(cents)) return '$0.00';
  return `$${(cents / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function formatRelativeDate(iso: string | Date | null | undefined): string {
  if (!iso) return '—';
  const d = iso instanceof Date ? iso : new Date(iso);
  if (isNaN(d.getTime())) return '—';
  const now = Date.now();
  const diffMs = now - d.getTime();
  const sec = Math.floor(diffMs / 1000);
  if (sec < 60) return 'just now';
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}m ago`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr}h ago`;
  const day = Math.floor(hr / 24);
  if (day < 30) return `${day}d ago`;
  const mon = Math.floor(day / 30);
  if (mon < 12) return `${mon}mo ago`;
  return `${Math.floor(mon / 12)}y ago`;
}

function escapeAttr(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function daysSince(iso: string | Date | null | undefined): number | null {
  if (!iso) return null;
  const d = iso instanceof Date ? iso : new Date(iso);
  if (isNaN(d.getTime())) return null;
  return Math.floor((Date.now() - d.getTime()) / (1000 * 60 * 60 * 24));
}

// The reEngage subject + body used to live here for the mailto:
// preview, but the re-engage flow moved server-side (see
// routes/lost-bids-api.ts) so the page no longer needs the
// templates. They're now duplicated in lost-bids-api.ts and
// kept in sync by hand — both files are short, the duplication
// is intentional, and the page never needs the raw text.

appReengagement.get('/', async (c) => {
  const user = c.get('user');
  if (!user) return c.redirect('/app');

  const db = getDb(c.env.DB);
  const { orgs: userOrgs } = await loadUserOrgs(c, user);
  if (userOrgs.length === 0) return c.redirect('/app');
  const orgId = userOrgs.find((o) => o.isActive)?.id ?? userOrgs[0]!.id;

  const qs = new URL(c.req.url).searchParams;
  // Default sort: most recent (locked 2026-08-10). The lost-bids page
  // also has a "Stalest first" option which is the re-engage-ROI order
  // — the older the lead, the smaller the re-engage window, so work
  // from the top down. Both are first-class.
  const LOST_BID_SORT_OPTIONS = [
    { value: 'stalest-desc', label: 'Stalest first (re-engage ROI)' },
    { value: 'stalest-asc', label: 'Freshest losses first' },
    { value: 'updated-desc', label: 'Recently updated' },
    { value: 'updated-asc', label: 'Least recently updated' },
    { value: 'per_visit-desc', label: 'Highest amount' },
    { value: 'per_visit-asc', label: 'Lowest amount' },
    { value: 'title-asc', label: 'Title A–Z' },
  ] as const;
  type LostBidSortField = 'stalest' | 'updated' | 'per_visit' | 'title';
  const LOST_BID_SORT_FIELDS = ['stalest', 'updated', 'per_visit', 'title'] as const;
  const LOST_BID_SORT_DEFAULT = 'stalest-desc';
  const { q, sort, dir } = readListParams(
    qs,
    LOST_BID_SORT_FIELDS as readonly string[],
    ['stalest', 'desc'] as [string, SortDir]
  );

  // Build the WHERE clause with optional text search (title + subtitle
  // + customer/prospect name). We can't easily search across joined
  // tables in this query, so we do a second-pass customer/prospect
  // name filter after the row fetch.
  const filters = [eq(schema.bids.orgId, orgId), eq(schema.bids.status, 'lost' as const)];
  if (q) {
    const qPattern = `%${q}%`;
    filters.push(sql`(${schema.bids.title} LIKE ${qPattern} OR ${schema.bids.coverSubtitle} LIKE ${qPattern})`);
  }

  // Map the sort key to the right SQL ORDER BY.
  // 'stalest' is decidedAt asc with nulls last — the re-engage-ROI
  // sort. The other fields map directly to the column.
  const orderBy = (() => {
    if (sort === 'stalest') {
      // Stalest first when dir='desc' (per-option contract). The
      // dropdown is "stalest-desc" → decidedAt asc (oldest first).
      // 'stalest-asc' → decidedAt desc (newest losses first).
      const base = dir === 'desc' ? asc(schema.bids.decidedAt) : desc(schema.bids.decidedAt);
      // Always secondary-sort by updatedAt desc as a tiebreaker.
      return [sql`${schema.bids.decidedAt} IS NULL`, base, desc(schema.bids.updatedAt)];
    }
    if (sort === 'updated') {
      return [dir === 'desc' ? desc(schema.bids.updatedAt) : asc(schema.bids.updatedAt)];
    }
    if (sort === 'per_visit') {
      // bids table has totalCents + visitsPerMonth, not a denormalized
      // perVisitCents. We compute per-visit at sort time. For high
      // volume this would want a denormalized column, but the lost-bids
      // list is capped at 100 rows in the SQL anyway so the JS-side
      // sort is fine.
      // Note: this sort is only applied to the SQL ORDER BY for bids
      // with valid totalCents + visitsPerMonth; bids with visitsPerMonth=0
      // (one-time / undefined) sort to the end in desc, top in asc.
      return [dir === 'desc' ? desc(sql`${schema.bids.totalCents} / NULLIF(${schema.bids.visitsPerMonth}, 0)`) : asc(sql`${schema.bids.totalCents} / NULLIF(${schema.bids.visitsPerMonth}, 0)`)];
    }
    // 'title' or fallback
    return [dir === 'desc' ? desc(schema.bids.title) : asc(schema.bids.title)];
  })();

  const bids = await db
    .select()
    .from(schema.bids)
    .where(and(...filters))
    .orderBy(...orderBy)
    .limit(100);

  // Look up customer + prospect names + contact emails (for the
  // mailto: re-engage action). We do this BEFORE the q filter so
  // we can match against customer/prospect names too.
  const customerIds = Array.from(
    new Set(bids.map((b) => b.customerId).filter((id): id is string => Boolean(id)))
  );
  const prospectIds = Array.from(
    new Set(bids.map((b) => b.prospectId).filter((id): id is string => Boolean(id)))
  );
  const partyById: Record<string, { name: string; email: string | null }> = {};
  if (customerIds.length > 0) {
    const rows = await db
      .select({
        id: schema.customers.id,
        name: schema.customers.name,
        email: schema.customers.contactEmail,
      })
      .from(schema.customers)
      .where(and(eq(schema.customers.orgId, orgId), inArray(schema.customers.id, customerIds)));
    for (const r of rows) partyById[`c:${r.id}`] = { name: r.name, email: r.email };
  }
  if (prospectIds.length > 0) {
    const rows = await db
      .select({
        id: schema.prospects.id,
        name: schema.prospects.name,
        email: schema.prospects.contactEmail,
      })
      .from(schema.prospects)
      .where(and(eq(schema.prospects.orgId, orgId), inArray(schema.prospects.id, prospectIds)));
    for (const r of rows) partyById[`p:${r.id}`] = { name: r.name, email: r.email };
  }

  // All customers for the "+ New lost bid" customer dropdown. The
  // "lost" dropdown doesn't need a search box for v1 — the typical
  // operator has <50 customers, alphabetical works fine. The list
  // is fetched separately from partyById because partyById only
  // loads customers that already have a lost bid attached.
  const allCustomers = await db
    .select({ id: schema.customers.id, name: schema.customers.name })
    .from(schema.customers)
    .where(eq(schema.customers.orgId, orgId))
    .orderBy(asc(schema.customers.name));
  const allCustomerOptions = allCustomers.length === 0
    ? `<option value="" disabled>No customers yet — create one first</option>`
    : allCustomers.map((c) => `<option value="${escape(c.id)}">${escape(c.name)}</option>`).join('');

  // Second-pass q filter: if the user is searching, also match bids
  // whose customer or prospect name contains q (the SQL-side search
  // only checks title + subtitle, since the names live in joined
  // tables). The name-match is case-insensitive substring.
  const filteredBids = q
    ? bids.filter((b) => {
        const partyKey = b.customerId ? `c:${b.customerId}` : b.prospectId ? `p:${b.prospectId}` : null;
        const partyName = partyKey ? partyById[partyKey]?.name : null;
        return partyName && partyName.toLowerCase().includes(q.toLowerCase());
      })
    : bids;
  // Use filteredBids for the rest of the render. (bids itself stays
  // around for the limit(100) SQL — we just trim in JS for the name
  // match. The list is already capped at 100; trimming in JS keeps
  // the URL params stable without re-running the query.)
  // (We avoid a query re-run because the user might land on the
  // page from a search URL with stale results otherwise.)

  // Last outbound email per lost bid (from email_log). Inner query
  // by bidId, joined back in JS. Limited to 100 (matches bids limit).
  const lastContactByBid: Record<string, { sentAt: number; type: string }> = {};
  if (bids.length > 0) {
    const bidIds = bids.map((b) => b.id);
    const rows = await db
      .select({
        bidId: schema.emailLog.bidId,
        sentAt: schema.emailLog.sentAt,
        type: schema.emailLog.type,
      })
      .from(schema.emailLog)
      .where(
        and(
          eq(schema.emailLog.orgId, orgId),
          isNotNull(schema.emailLog.bidId),
          inArray(schema.emailLog.bidId, bidIds),
        )
      )
      .orderBy(desc(schema.emailLog.sentAt));
    // Dedup to the most recent per bidId.
    for (const r of rows) {
      if (!r.bidId) continue;
      if (lastContactByBid[r.bidId]) continue;
      const sentAt = r.sentAt instanceof Date ? r.sentAt.getTime() : Number(r.sentAt);
      lastContactByBid[r.bidId] = { sentAt, type: r.type };
    }
  }

  // Summary numbers for the page header.
  const total = filteredBids.length;
  const oldest = bids.reduce<string | null>((acc, b) => {
    const d = b.decidedAt instanceof Date ? b.decidedAt.toISOString() : b.decidedAt;
    if (!d) return acc;
    if (!acc) return d;
    return d < acc ? d : acc;
  }, null);
  const oldestDays = oldest ? daysSince(oldest) : null;
  const totalCentsSum = bids.reduce((s, b) => s + b.totalCents, 0);

  // v2 M1 PR2 (2026-08-14) — stats banner queries (per V2-M1.md §3.4
  // + Q3.4 locked decision). 3 cells:
  //   1. Lost this month: COUNT bids WHERE org_id=? AND status='lost'
  //      AND decided_at >= start_of_month
  //   2. Re-engaged this month: COUNT email_log WHERE org_id=? AND
  //      type='reengage' AND sent_at >= start_of_month
  //   3. Pipeline value lost: SUM bids.total_cents WHERE org_id=?
  //      AND status='lost' (all-time, in dollars)
  // All 3 hit the new idx_email_log_prospect_type index or the
  // existing bids_org_status_idx. v1 doesn't attempt
  // "won-after-re-engagement" attribution (that requires a
  // prospect_id + type='reengage' + bid.decided_at > email.sent_at
  // join; defer to v2 M2 when we have a real "did this re-engage
  // work?" report).
  const startOfMonth = new Date();
  startOfMonth.setUTCDate(1);
  startOfMonth.setUTCHours(0, 0, 0, 0);
  const startOfMonthMs = startOfMonth.getTime();

  const lostThisMonthRow = await db
    .select({ count: sql<number>`COUNT(*)` })
    .from(schema.bids)
    .where(
      and(
        eq(schema.bids.orgId, orgId),
        eq(schema.bids.status, 'lost' as const),
        sql`${schema.bids.decidedAt} IS NOT NULL AND ${schema.bids.decidedAt} >= ${startOfMonthMs}`
      )
    );
  const lostThisMonth = Number(lostThisMonthRow[0]?.count ?? 0);

  const reengagedThisMonthRow = await db
    .select({ count: sql<number>`COUNT(*)` })
    .from(schema.emailLog)
    .where(
      and(
        eq(schema.emailLog.orgId, orgId),
        eq(schema.emailLog.type, 'reengage' as const),
        sql`${schema.emailLog.sentAt} IS NOT NULL AND ${schema.emailLog.sentAt} >= ${startOfMonthMs}`
      )
    );
  const reengagedThisMonth = Number(reengagedThisMonthRow[0]?.count ?? 0);

  // Reason breakdown — count of all lost bids by reason. Used both
  // for the stats banner's "by reason" sub-line and for filtering
  // (if we add a reason filter in v2).
  const reasonBreakdown: Record<string, number> = {
    price: 0, scope: 0, timing: 0, competitor: 0, cancelled: 0, other: 0,
  };
  for (const b of bids) {
    const reason = b.lostReason;
    if (reason !== null && reason in reasonBreakdown) {
      const key = reason as keyof typeof reasonBreakdown;
      reasonBreakdown[key] = (reasonBreakdown[key] ?? 0) + 1;
    }
  }

  // v2 M1 PR2 — the retry cadence hint. One short sentence per
  // card, computed from daysSinceLoss. The 4 tiers match the doc's
  // "Day 7 / 30 / 60 / 90+" guidance in §3.2.
  function retryHint(daysWaiting: number | null): string {
    if (daysWaiting === null) return 'No decision date yet.';
    if (daysWaiting <= 7) return 'Just lost — give them space before reaching out again.';
    if (daysWaiting <= 30) return 'Day 8–30: a quick check-in is a good move.';
    if (daysWaiting <= 60) return 'Day 31–60: try a check-in, mention any new offers.';
    if (daysWaiting <= 90) return 'Day 61–90: send a special offer or seasonal angle.';
    return 'Day 90+: re-engage ROI is low — consider archiving if no response.';
  }

  // The reason chip text + class for a given lostReason value.
  function reasonChip(reason: string | null): string {
    if (!reason) return '';
    const labels: Record<string, string> = {
      price: 'Price',
      scope: 'Scope',
      timing: 'Timing',
      competitor: 'Competitor',
      cancelled: 'Cancelled',
      other: 'Other',
    };
    return `<span class="status-pill status-reason-${escape(reason)}">${escape(labels[reason] ?? reason)}</span>`;
  }

  // The 3-tier days-since-loss badge (green / amber / red) per the
  // locked V2-M1.md §3.6 brand CSS. Returns the badge HTML.
  function daysBadge(daysWaiting: number | null): string {
    if (daysWaiting === null) {
      return '<span class="status-pill status-days-none">never decided</span>';
    }
    if (daysWaiting <= 7) {
      return `<span class="status-pill status-days-7">${daysWaiting}d · fresh</span>`;
    }
    if (daysWaiting <= 30) {
      return `<span class="status-pill status-days-30">${daysWaiting}d · check in</span>`;
    }
    return `<span class="status-pill status-days-90">${daysWaiting}d · stale</span>`;
  }

  const renderCard = (b: typeof schema.bids.$inferSelect): string => {
    const partyKey = b.customerId
      ? `c:${b.customerId}`
      : b.prospectId
        ? `p:${b.prospectId}`
        : null;
    const party = partyKey ? partyById[partyKey] : null;
    const partyName = party?.name ?? '—';
    const partyEmail = party?.email ?? null;
    const daysWaiting = daysSince(b.decidedAt ?? b.updatedAt);
    const lastContact = lastContactByBid[b.id];
    const lastContactLabel = lastContact
      ? `last contact ${formatRelativeDate(new Date(lastContact.sentAt).toISOString())}`
      : 'never contacted';
    const visits = b.visitsPerMonth > 1 ? ` · ${b.visitsPerMonth}×/mo` : '';
    const decidedAtMs = b.decidedAt instanceof Date ? b.decidedAt.getTime() : (typeof b.decidedAt === 'number' ? b.decidedAt : (b.decidedAt ? new Date(b.decidedAt).getTime() : 0));
    // v2 M1 PR2 — Re-engage CTA deep-link. The card itself is an
    // <a> that opens the popup; the CTA is a SEPARATE <a> inside
    // the card that navigates to the Prospects Comms page with the
    // re-engage-checkin template pre-filled. The CTA's click
    // handler must stopPropagation so the parent <a>'s popup
    // trigger doesn't fire. v1 doesn't have a UI for the
    // ?template= param on the Comms page yet — that ships in
    // PR2.4 (or a follow-up); for v1, the link is correct and
    // lands the user on the Comms page for the prospect.
    const reengageHref = b.prospectId
      ? `/app/prospects/comms?prospect=${encodeURIComponent(b.prospectId)}&template=reengage-checkin`
      : (b.customerId ? `/app/customers/comms?customer=${encodeURIComponent(b.customerId)}&template=reengage-checkin` : '#');
    return `<li class="lost-bid-item" data-bid-id="${escape(b.id)}">
      <div class="lost-bid-row">
        <a class="bid-card lost-bid-card" data-entity-card="lost-bid" data-entity-id="${escape(b.id)}"
           data-entity-name="${escape(b.title)}"
           data-entity-customerId="${escape(b.customerId ?? '')}"
           data-entity-customerName="${escapeAttr(partyName)}"
           data-entity-customerEmail="${escapeAttr(partyEmail ?? '')}"
           data-entity-totalCents="${b.totalCents}"
           data-entity-visitsPerMonth="${b.visitsPerMonth}"
           data-entity-decidedAt="${decidedAtMs}"
           data-entity-lastContactLabel="${escapeAttr(lastContactLabel)}"
           href="/app/pipeline/bids/${escape(b.id)}" aria-label="Open ${escape(b.title)}">
          <div class="bid-card-info">
            <div class="bid-card-title">${escape(b.title)}</div>
            <div class="bid-card-customer">${escape(partyName)}${escape(visits)}</div>
            <div class="lost-bid-meta">
              <span class="lost-bid-meta-days">${daysBadge(daysWaiting)}</span>
              <span class="lost-bid-meta-sep">·</span>
              <span class="lost-bid-meta-contact">${escape(lastContactLabel)}</span>
              ${b.lostReason ? `<span class="lost-bid-meta-sep">·</span>${reasonChip(b.lostReason)}` : ''}
            </div>
            <div class="lost-bid-retry-hint">${escape(retryHint(daysWaiting))}</div>
          </div>
        </a>
        <div class="lost-bid-card-side">
          <a class="btn btn-primary btn-sm lost-bid-reengage-cta" href="${escape(reengageHref)}" data-action="reengage-cta" aria-label="Re-engage ${escape(partyName)}">Re-engage →</a>
          <span class="bid-card-status bid-card-status-lost">lost</span>
          <div>
            <div class="bid-card-money">${escape(formatCents(b.totalCents))}</div>
            <div class="bid-card-date" title="${escape(formatRelativeDate(b.decidedAt ?? b.updatedAt))}">lost ${escape(formatRelativeDate(b.decidedAt ?? b.updatedAt))}</div>
          </div>
        </div>
      </div>
    </li>`;
  };

  const LOST_BID_SORT_DEFAULT_FOR_HELPERS = LOST_BID_SORT_DEFAULT;
  const filterBar = `<div class="filter-bar">
        <h2 style="margin:0;font-size:18px;">Lost bids <span class="muted">(${filteredBids.length})</span></h2>
        ${sharedSortDropdown(qs, '/app/prospects/reengagement', LOST_BID_SORT_OPTIONS, LOST_BID_SORT_DEFAULT_FOR_HELPERS)}
        ${searchForm(qs, '/app/prospects/reengagement', { placeholder: 'Search title or subtitle…' })}
      </div>`;
  const summary = oldestDays !== null
    ? `<div class="lost-bid-summary">
        <span><strong>${oldestDays}d</strong> oldest is waiting</span>
        <span class="muted">·</span>
        <span><strong>${escape(formatCents(totalCentsSum))}</strong> per-visit total</span>
      </div>`
    : '';

  // v2 M1 PR2 (2026-08-14) — stats banner (per V2-M1.md §3.4 +
  // Q3.4 locked decision). 3 cells: lost this month, re-engaged
  // this month, pipeline value lost. The reason breakdown is a
  // 4th sub-line below the 3 cells (so it doesn't fight the
  // existing 3-cell team-stats-grid pattern).
  const reasonBreakdownLine = Object.entries(reasonBreakdown)
    .filter(([, n]) => n > 0)
    .sort((a, b) => b[1] - a[1])
    .map(([reason, n]) => `<span class="lost-bid-stats-reason"><span class="status-pill status-reason-${escape(reason)}">${escape(reason)}</span> <strong>${n}</strong></span>`)
    .join(' ');
  const statsBanner = bids.length > 0
    ? `<div class="cream-card-sm lost-bids-stats-grid" data-lost-bids-stats>
        <div class="lost-bids-stat-cell">
          <div class="lost-bids-stat-label">Lost this month</div>
          <div class="lost-bids-stat-value">${lostThisMonth}</div>
          <div class="lost-bids-stat-meta">of ${total} total</div>
        </div>
        <div class="lost-bids-stat-cell">
          <div class="lost-bids-stat-label">Re-engaged this month</div>
          <div class="lost-bids-stat-value">${reengagedThisMonth}</div>
          <div class="lost-bids-stat-meta">re-engage emails sent</div>
        </div>
        <div class="lost-bids-stat-cell">
          <div class="lost-bids-stat-label">Pipeline value lost</div>
          <div class="lost-bids-stat-value">${escape(formatCents(totalCentsSum))}</div>
          <div class="lost-bids-stat-meta">per-visit total</div>
        </div>
        ${reasonBreakdownLine ? `<div class="lost-bids-stats-reasons-line">By reason: ${reasonBreakdownLine}</div>` : ''}
      </div>`
    : '';
  const body = filteredBids.length === 0
    ? `<div class="cream-card-sm" style="margin-bottom:16px;">
        ${filterBar}
        ${statsBanner}
      </div>
      <div class="table-empty">
        <h2 style="margin:0 0 8px;font-size:20px;">${q ? 'No lost bids match that search.' : 'No lost bids — nothing to re-engage.'}</h2>
        <p style="margin:0 0 20px;">${q ? 'Try a different search term or clear the search.' : 'When a bid is marked lost it lands here, ordered with the stalest first so the high-ROI re-engages surface to the top. Right now your pipeline is clean (or empty).'}</p>
        <div class="action-bar" style="justify-content:center;">
          <a class="btn btn-primary" href="/app/pipeline/bids/generator">+ New bid</a>
          <a class="btn btn-ghost" href="/app/pipeline">View pipeline</a>
        </div>
      </div>`
    : `<div class="cream-card-sm" style="margin-bottom:16px;">
        ${filterBar}
        ${statsBanner}
        ${summary}
        <ul class="bid-list lost-bid-list" aria-label="Lost bids">${filteredBids.map(renderCard).join('')}</ul>
      </div>`;

  const pageBody = `
    <div class="shell">
      <div class="page-head">
        <div>
          <span class="eyebrow">Re-engage queue</span>
          <h1>Re-engagement</h1>
          <p class="page-sub">Bids that didn't close. The stalest ones are at the top — the older the lead, the smaller the re-engage ROI, so work from the top down.</p>
        </div>
        <div class="action-bar">
          <a class="btn btn-primary" href="#" data-entity-new="lost-bid">+ New lost bid</a>
        </div>
      </div>
      ${body}
    </div>

    ${renderEntityPopup({
      entityName: 'lost-bid',
      queryParam: 'lost-bid',
      // apiPrefix is required by the type but is unused — the bid
      // PATCH endpoint refuses to edit non-draft bids, and lost
      // bids are never draft. The popup is intentionally read-only
      // for the title; reopens / re-engages / view-full-bid go
      // through dedicated actions in the popup's actions row.
      apiPrefix: '/api/bids',
      supportsCreate: true,
      renderBody: ({ mode }) => {
        if (mode === 'create') {
          const today = new Date().toISOString().slice(0, 10);
          return `
            <form class="entity-popup-create-form" id="lost-bid-create-form" data-entity-popup-form>
              ${renderEntityNameField({ defaultValue: '', placeholder: 'e.g. Tower B — proposal', maxLength: 200, required: true })}
              <div class="form-grid">
                <div class="form-row" data-form-field="customerId">
                  <span class="form-label">Customer *</span>
                  <div data-form-mode="view" hidden></div>
                  <div data-form-mode="create">
                    <select class="form-input" name="customerId" required autocomplete="off">
                      <option value="">Pick a customer</option>
                      ${allCustomerOptions}
                    </select>
                  </div>
                </div>
                ${renderEntityFieldRow({ field: 'totalCents', label: 'Total per visit (¢)', defaultValue: '0', inputMode: 'numeric', maxLength: 9, placeholder: '0' })}
                <div class="form-row" data-form-field="decidedAt">
                  <span class="form-label">Lost on</span>
                  <div data-form-mode="view" hidden></div>
                  <div data-form-mode="create">
                    <input class="form-input" type="date" name="decidedAt" value="${today}" required />
                  </div>
                </div>
              </div>
              <div class="form-section">
                ${renderEntityFieldRow({ field: 'notes', label: 'Why did this bid lose? (optional)', inputType: 'textarea', defaultValue: '', maxLength: 2000, placeholder: 'Internal note (saves as cover subtitle)' })}
              </div>
              <div class="form-footer">
                <div class="form-footer-right">
                  <button type="button" class="btn btn-ghost" data-entity-popup-close>Cancel</button>
                  <button type="submit" class="btn btn-cta">Add lost bid</button>
                </div>
              </div>
            </form>
          `;
        }
        // View mode — the popup is read-only (the bid PATCH endpoint
        // refuses non-draft bids, and lost bids are never draft).
        //
        // v0.12.15: added data-entity-field to every value element
        // so the shared entity-popup infra's auto-hydration
        // populates the data from the source card's data-entity-*
        // attrs. Before this, the popup was empty unless the
        // bespoke JS below ran successfully — which wasn't
        // reliable. The shared infra's hydration is a hard
        // guarantee. A capture-phase click handler in the page
        // script stops the shared infra's click-to-edit from
        // activating on these fields (lost bids aren't
        // editable, and the inline-edit would 409 on PATCH).
        //
        // v0.12.23 (2026-08-13) — refactored to the form-parity
        // structure (renderEntityNameField + renderEntityFieldRow)
        // used by the profile / customer / prospect popups. The
        // data-popup attrs are now the field names (camelCase)
        // matching the form-parity convention; the page-side JS
        // below was updated to match. The Customer + Email rows
        // use the new `as: 'a'` helper option so the form-value
        // is a clickable link (mailto: for email, customer
        // detail page for the customer name). The "Per visit"
        // row uses valueClass="mono" for the JetBrains-Mono
        // right-aligned money treatment.
        return `
          <div data-form-mode="view">
            ${renderEntityNameField({ value: '—' })}
            <div class="form-grid">
              ${renderEntityFieldRow({ field: 'customerName', label: 'Customer', value: '—', as: 'a' })}
              ${renderEntityFieldRow({ field: 'customerEmail', label: 'Email', value: '—', as: 'a' })}
              ${renderEntityFieldRow({ field: 'totalCents', label: 'Per visit', value: '—', valueClass: 'mono' })}
              ${renderEntityFieldRow({ field: 'visitsPerMonth', label: 'Visits / month', value: '—' })}
              ${renderEntityFieldRow({ field: 'decidedAt', label: 'Lost on', value: '—' })}
              ${renderEntityFieldRow({ field: 'lastContactLabel', label: 'Last contact', value: '—' })}
            </div>
          </div>
        `;
      },
      renderActions: ({ mode }) => {
        if (mode === 'create') return ''; // Create form has its own footer
        // View actions — Reopen, Re-engage, View full bid. Email-gated
        // (re-engage only shows when the customer has an email).
        return `
          <div class="entity-popup-actions-row">
            <button type="button" class="btn btn-primary" data-action="popup-reopen-draft">Reopen as draft</button>
            <button type="button" class="btn" data-action="popup-reengage" hidden>Send re-engage</button>
            <a class="btn btn-ghost" data-popup="view-full-bid" href="#">View full bid →</a>
          </div>
        `;
      },
    })}

    ${entityPopupScript({
      entityName: 'lost-bid',
      queryParam: 'lost-bid',
      apiPrefix: '/api/bids',
      supportsCreate: true,
      // The shared infra tries to PATCH on blur, but lost bids are
      // not editable (the /api/bids PATCH refuses non-draft). Map
      // the form-side name to the API-side title so a PATCH would
      // *theoretically* work IF the bid were draft. The popup
      // doesn't render the title as an input in view mode (no
      // data-form-mode="view" wrapper), so the PATCH path is
      // never actually exercised — the map is here for future
      // use if we ever inline-edit on a "lost-then-reopened" bid.
      fieldMap: {
        name: { apiField: 'title' },
      },
      renderBody: () => '', // already rendered above; this is a type-required no-op
      renderActions: () => '', // ditto
    })}

    <script>
      (function () {
        // v2 M1 PR2 (2026-08-14) — Re-engage CTA per card. The CTA
        // is a separate <a> inside the card's parent <a> (the
        // card is itself a popup trigger). We need to stop the
        // parent <a>'s click handler from firing when the user
        // clicks the CTA, otherwise both the popup opens AND
        // the navigation happens. Capture phase so it runs
        // before the shared entity-popup infra's click handler.
        document.addEventListener('click', function (ev) {
          var cta = ev.target.closest && ev.target.closest('[data-action="reengage-cta"]');
          if (cta) {
            ev.stopPropagation();
            // Don't preventDefault — we want the navigation to happen.
          }
        }, true);

        // Hydrate the view-mode fields from the source card on
        // popup open. The shared entity-popup infra sets the
        // textContent of any [data-entity-field] span from the
        // source card's data-entity-* attrs, but several of our
        // fields use bespoke data-popup= hooks (customerLink,
        // totalCents formatter, decidedAt formatter, etc.) —
        // we handle those here.
        var popup = document.getElementById('entityPopup_lost-bid');
        if (!popup) return;
        // v0.12.15: stop the shared infra's click-to-edit from
        // activating on the view-mode data-entity-field elements.
        // Lost bids aren't editable (the bid PATCH endpoint
        // refuses non-draft bids and returns 409), and the
        // click-to-edit would replace the field text with an
        // input then 409 on blur. Capture phase so it runs
        // before the document-level click-to-edit handler.
        popup.addEventListener('click', function (ev) {
          var field = ev.target.closest('[data-entity-field]');
          if (field) ev.stopPropagation();
        }, true);
        // v0.12.25 (2026-08-13) — factor the view-mode hydration
        // into a named function so it can be called from BOTH
        // the entity-popup-opened event handler (card click)
        // AND the load-time check below (?lost-bid=ID in the
        // URL on initial render). The shared infra's openPopup
        // dispatches the event synchronously when the auto-open
        // fires from the URL — BEFORE this IIFE runs — so
        // without the load-time check, the URL auto-open path
        // shows raw card attrs (raw integer cents, raw epoch
        // ms) instead of the formatted display. Same fix as the
        // bid pipeline popup (app-bids-pipeline.ts) and the
        // invoice popup (app-invoices.ts).
        function hydrateLostBidPopup(card) {
          if (!card) return;
          var bidId = card.getAttribute('data-entity-id') || '';
          var customerId = card.getAttribute('data-entity-customerId') || '';
          var customerName = card.getAttribute('data-entity-customerName') || '—';
          var customerEmail = card.getAttribute('data-entity-customerEmail') || '';
          var totalCents = parseInt(card.getAttribute('data-entity-totalCents') || '0', 10) || 0;
          var visitsPerMonth = parseInt(card.getAttribute('data-entity-visitsPerMonth') || '0', 10) || 0;
          var decidedAtMs = parseInt(card.getAttribute('data-entity-decidedAt') || '0', 10) || 0;
          var lastContactLabel = card.getAttribute('data-entity-lastContactLabel') || '—';
          // Title — read-only (the bid PATCH endpoint refuses
          // non-draft bids, and lost bids are never draft). The
          // user can reopen as draft, then edit from the bid
          // detail page. The form-parity helper's
          // renderEntityNameField uses data-popup="name"; we
          // find it by the .form-name-static class (the only
          // one in the view body, same as the pipeline view).
          var titleEl = popup.querySelector('[data-entity-popup-body="view"] .form-name-static');
          if (titleEl) titleEl.textContent = card.getAttribute('data-entity-name') || 'Untitled bid';
          // Customer link → customer page (or fallback to #).
          // The form-value is now an <a> (renderEntityFieldRow
          // with as="a"), so the href + textContent both live
          // on the same element. data-popup="customerName"
          // matches the field name (form-parity standard).
          var customerLink = popup.querySelector('[data-popup="customerName"]');
          if (customerLink) {
            customerLink.textContent = customerName;
            customerLink.setAttribute('href', customerId ? '/app/pipeline/customers?customer=' + encodeURIComponent(customerId) : '#');
          }
          // Email link → mailto: (or fallback to the customer
          // page if there's no email on file). Same
          // form-parity data-popup attr as the customer name.
          var emailLink = popup.querySelector('[data-popup="customerEmail"]');
          if (emailLink) {
            if (customerEmail) {
              emailLink.textContent = customerEmail;
              emailLink.setAttribute('href', 'mailto:' + customerEmail);
            } else {
              emailLink.textContent = 'No email on file — add one on the customer page';
              emailLink.setAttribute('href', customerId ? '/app/pipeline/customers?customer=' + encodeURIComponent(customerId) : '#');
            }
          }
          // Total per visit — format as dollars. data-popup=
          // "totalCents" matches the form-parity field name.
          var totalEl = popup.querySelector('[data-popup="totalCents"]');
          if (totalEl) {
            var d = Math.floor(totalCents / 100);
            var c = totalCents - d * 100;
            totalEl.textContent = '$' + d.toLocaleString('en-US') + '.' + (c < 10 ? '0' : '') + c;
          }
          // Visits per month. data-popup="visitsPerMonth" matches
          // the form-parity field name.
          var vpmEl = popup.querySelector('[data-popup="visitsPerMonth"]');
          if (vpmEl) {
            vpmEl.textContent = visitsPerMonth > 1 ? visitsPerMonth + ' visits / month' : 'one-time engagement';
          }
          // Decided on — format as YYYY-MM-DD. data-popup=
          // "decidedAt" matches the form-parity field name.
          var decidedEl = popup.querySelector('[data-popup="decidedAt"]');
          if (decidedEl) {
            if (decidedAtMs > 0) {
              var d2 = new Date(decidedAtMs);
              decidedEl.textContent = d2.toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' });
            } else {
              decidedEl.textContent = 'never decided';
            }
          }
          // Last contact. data-popup="lastContactLabel" matches
          // the form-parity field name.
          var lastEl = popup.querySelector('[data-popup="lastContactLabel"]');
          if (lastEl) {
            lastEl.textContent = lastContactLabel;
          }
          // View full bid link.
          var viewLink = popup.querySelector('[data-popup="view-full-bid"]');
          if (viewLink) viewLink.setAttribute('href', '/app/pipeline/bids/' + encodeURIComponent(bidId));
          // Re-engage visibility: only show when there's an email.
          var reengageBtn = popup.querySelector('[data-action="popup-reengage"]');
          if (reengageBtn) reengageBtn.hidden = !customerEmail;
        }

        popup.addEventListener('entity-popup-opened', function (e) {
          var detail = e.detail || {};
          if (detail.mode === 'create') return;
          hydrateLostBidPopup(detail.card);
        });

        // Load-time check: if the popup is already open (e.g.
        // ?lost-bid=ID in the URL on initial render triggered
        // an auto-open in the shared infra's <script> block
        // that runs BEFORE this IIFE), re-hydrate now. Without
        // this, the URL auto-open path shows raw card attrs
        // (raw integer cents, raw epoch ms) instead of the
        // formatted display. Same fix as the bid pipeline
        // popup and the invoice popup.
        if (!popup.hidden) {
          var initialSp = new URLSearchParams(window.location.search);
          var initialId = initialSp.get('lost-bid') || '';
          if (initialId) {
            var initialCard = document.querySelector('[data-entity-card="lost-bid"][data-entity-id="' + initialId.replace(/"/g, '\\"') + '"]');
            if (initialCard) hydrateLostBidPopup(initialCard);
          }
        }

        // Action handlers — delegated on the popup.
        popup.addEventListener('click', async function (ev) {
          var reopenBtn = ev.target.closest('[data-action="popup-reopen-draft"]');
          if (reopenBtn) {
            var bidId = popup.dataset.entityId;
            if (!bidId) return;
            if (!confirm('Reopen this lost bid as a draft? Line items and history are preserved — you can edit and re-send.')) return;
            reopenBtn.disabled = true;
            var oldText = reopenBtn.textContent;
            reopenBtn.textContent = 'Reopening…';
            try {
              var res = await fetch('/api/bids/' + encodeURIComponent(bidId) + '/status', {
                method: 'PATCH',
                credentials: 'include',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ status: 'draft' })
              });
              var data = await res.json().catch(function () { return {}; });
              if (res.ok) {
                tidyToast('Reopened as draft', 'success');
                setTimeout(function () { window.location.href = '/app/pipeline/bids/' + encodeURIComponent(bidId); }, 400);
              } else {
                reopenBtn.textContent = oldText;
                reopenBtn.disabled = false;
                tidyToast(data.message || data.error || 'Reopen failed', 'error');
              }
            } catch (err) {
              reopenBtn.textContent = oldText;
              reopenBtn.disabled = false;
              tidyToast('Network error', 'error');
            }
            return;
          }
          var reengageBtn = ev.target.closest('[data-action="popup-reengage"]');
          if (reengageBtn) {
            var bidId2 = popup.dataset.entityId;
            if (!bidId2) return;
            reengageBtn.disabled = true;
            var oldText2 = reengageBtn.textContent;
            reengageBtn.textContent = 'Sending…';
            try {
              var res2 = await fetch('/api/lost-bids/' + encodeURIComponent(bidId2) + '/reengage', {
                method: 'POST',
                credentials: 'include',
                headers: { 'content-type': 'application/json' },
                body: '{}'
              });
              var data2 = await res2.json().catch(function () { return {}; });
              if (res2.ok) {
                reengageBtn.textContent = 'Sent ✓';
                reengageBtn.classList.add('btn-success');
                var bccNote = data2.bcc ? ' A copy was sent to ' + data2.bcc + '.' : ' No forwarding email set, so no copy was sent to you — set one in your profile to keep records.';
                var fromNote = data2.sentFrom ? ' Sent as ' + data2.sentFrom + '.' : '';
                tidyToast('Re-engage sent to ' + data2.sentTo + '.' + fromNote + bccNote, 'success');
                setTimeout(function () { window.location.reload(); }, 600);
              } else {
                reengageBtn.textContent = oldText2;
                reengageBtn.disabled = false;
                if (data2.error === 'no_contact_email') {
                  tidyToast('No contact email on file. Add one on the customer page, then retry.', 'error');
                } else {
                  tidyToast(data2.message || data2.error || 'Send failed', 'error');
                }
              }
            } catch (err) {
              reengageBtn.textContent = oldText2;
              reengageBtn.disabled = false;
              tidyToast('Network error', 'error');
            }
            return;
          }
        });

        // Create form submit (the form is inside the popup, so
        // the submit event bubbles up to document; we delegate on
        // document and check the form's id).
        document.addEventListener('submit', async function (e) {
          var form = e.target.closest('#lost-bid-create-form');
          if (!form) return;
          e.preventDefault();
          var submitBtn = form.querySelector('button[type="submit"]');
          if (submitBtn) {
            submitBtn.disabled = true;
            submitBtn.textContent = 'Adding…';
          }
          var body = {
            customerId: form.querySelector('[name="customerId"]').value,
            totalCents: parseInt(form.querySelector('[name="totalCents"]').value, 10) || 0,
            decidedAt: form.querySelector('[name="decidedAt"]').value,
            notes: form.querySelector('[name="notes"]').value,
            title: form.querySelector('[name="name"]').value,
          };
          try {
            var res = await fetch('/api/lost-bids', {
              method: 'POST',
              credentials: 'include',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify(body)
            });
            var data = await res.json().catch(function () { return {}; });
            if (res.ok) {
              tidyToast('Lost bid added', 'success');
              setTimeout(function () { window.location.href = '/app/prospects/reengagement?lost-bid=' + encodeURIComponent(data.bid.id) + '&b=' + Date.now(); }, 400);
            } else {
              tidyToast(data.message || data.error || 'Failed', 'error');
              if (submitBtn) {
                submitBtn.disabled = false;
                submitBtn.textContent = 'Add lost bid';
              }
            }
          } catch (err) {
            tidyToast('Network error', 'error');
            if (submitBtn) {
              submitBtn.disabled = false;
              submitBtn.textContent = 'Add lost bid';
            }
          }
        });
      })();
    </script>
  `;

  const { orgs } = await loadUserOrgs(c, user);
  const trial = await getTrialState(c, orgId);
  return c.html(
    renderShell({
      title: 'Re-engagement · Tidy',
      body: pageBody,
      env: 'signed-in',
      user,
      currentPath: c.req.path,
      orgs: orgs as OrgSummary[],
      trial,
    }),
    200,
    { 'Cache-Control': 'no-store' }
  );
});

// One-click reopen-as-draft from the lost-bids page. Same endpoint
// the bid detail page uses (PATCH /api/bids/:id/status with
// { status: 'draft' }), just re-exposed here as a thin shim so the
// page can call /app/lost-bids/:id/reopen without crossing the API
// boundary (and to keep the client-side script self-contained).
appReengagement.post('/:id/reopen', async (c) => {
  const user = c.get('user');
  if (!user) return c.redirect('/app');
  // The actual status flip is owned by the bids API. Redirect to the
  // canonical action; the page's client-side script uses fetch()
  // directly against PATCH /api/bids/:id/status and we don't expect
  // a real form post here. This route exists so a no-JS form post
  // degrades to a real action rather than a 404.
  return c.redirect(`/app/bids/${encodeURIComponent(c.req.param('id') ?? '')}`);
});

export default appReengagement;
