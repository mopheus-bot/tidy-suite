/**
 * /app/bids/:id — Bid detail page.
 *
 * Server-rendered HTML. Shows the bid with line items, totals, and an action
 * bar (Edit, Duplicate, Delete). When the bid is in 'draft' status, the user
 * can click Edit to load the bid builder (we re-use the form via a query
 * param) or click Delete to remove it.
 *
 * For drafts, an inline "Quick edit" panel lets the user change title, profile,
 * and visitsPerMonth without entering the full builder. The full builder is
 * loaded at /app/bids/new?from=:id.
 */
import { Hono } from 'hono';
import { and, eq } from 'drizzle-orm';
import { getDb } from '../db/client';
import { createAuth } from '../lib/auth';
import * as schema from '../db/schema';
import type { Env } from '../lib/env';
import { escape, renderShell, APP_TOPNAV, type SessionUser } from '../lib/page';

const appBidDetail = new Hono<{
  Bindings: Env;
  Variables: { user: SessionUser | null };
}>();

appBidDetail.use('*', async (c, next) => {
  try {
    const ba = createAuth(c.env);
    const session = await ba.api.getSession({ headers: c.req.raw.headers });
    c.set('user', (session?.user as SessionUser) ?? null);
  } catch {
    c.set('user', null);
  }
  await next();
});

type BidStatus = 'draft' | 'sent' | 'viewed' | 'won' | 'lost';

function formatCentsServer(cents: number): string {
  const sign = cents < 0 ? '-' : '';
  const abs = Math.abs(cents);
  const d = Math.floor(abs / 100);
  const c = abs - d * 100;
  return `${sign}$${d.toLocaleString('en-US')}.${(c < 10 ? '0' : '') + c}`;
}

function formatDate(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (isNaN(d.getTime())) return '—';
  return d.toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' });
}

function formatHoursX100(hoursX100: number): string {
  return `${(hoursX100 / 100).toFixed(2)}h`;
}

function statusBadge(status: BidStatus): string {
  return `<span class="badge badge-${status}">${status}</span>`;
}

appBidDetail.get('/:id', async (c) => {
  const user = c.get('user');
  if (!user) return c.redirect('/app');

  const id = c.req.param('id');
  if (!id) return c.text('missing id', 400);

  const db = getDb(c.env.DB);

  // Get the bid (scoped to the user's org).
  const orgRows = await db
    .select({ id: schema.organizations.id })
    .from(schema.members)
    .innerJoin(schema.organizations, eq(schema.members.orgId, schema.organizations.id))
    .where(eq(schema.members.userId, user.id))
    .limit(1);
  if (orgRows.length === 0) return c.redirect('/app');
  const orgId = orgRows[0]!.id;

  const bidRows = await db
    .select()
    .from(schema.bids)
    .where(and(eq(schema.bids.id, id), eq(schema.bids.orgId, orgId)))
    .limit(1);
  if (bidRows.length === 0) {
    return c.html(
      renderShell({
        title: 'Not found · Tidy',
        body: `<div class="shell-narrow"><span class="eyebrow">404</span><h1>Bid not found</h1><p style="color:var(--paper-2);margin:16px 0 24px;">This bid may have been deleted or doesn't belong to your org.</p><a class="btn" href="/app/bids">← Back to bids</a></div>`,
        env: 'signed-in',
        user,
        topnav: APP_TOPNAV.map((n) => ({ ...n, active: n.label === 'Bids' })),
      }),
      404,
      { 'Cache-Control': 'no-store' }
    );
  }
  const bid = bidRows[0]!;

  // Get the line items.
  const lineRows = await db
    .select()
    .from(schema.bidLineItems)
    .where(eq(schema.bidLineItems.bidId, id));
  lineRows.sort((a, b) => a.sortOrder - b.sortOrder);

  // Get related entities for display.
  let customerName: string | null = null;
  if (bid.customerId) {
    const c2 = await db
      .select({ name: schema.customers.name })
      .from(schema.customers)
      .where(eq(schema.customers.id, bid.customerId))
      .limit(1);
    customerName = c2[0]?.name ?? null;
  }
  let buildingName: string | null = null;
  if (bid.buildingId) {
    const b2 = await db
      .select({ name: schema.buildings.name })
      .from(schema.buildings)
      .where(eq(schema.buildings.id, bid.buildingId))
      .limit(1);
    buildingName = b2[0]?.name ?? null;
  }
  let profileName: string | null = null;
  if (bid.priceProfileId) {
    const p = await db
      .select({ name: schema.priceProfiles.name })
      .from(schema.priceProfiles)
      .where(eq(schema.priceProfiles.id, bid.priceProfileId))
      .limit(1);
    profileName = p[0]?.name ?? null;
  }

  const totalSqft = lineRows.reduce((s, li) => s + li.sqft, 0);
  const totalHours = lineRows.reduce((s, li) => s + li.hoursX100, 0) / 100;

  const isDraft = bid.status === 'draft';

  const body = `
    <div class="shell">
      <div class="page-head">
        <div>
          <span class="eyebrow">${statusBadge(bid.status as BidStatus)} · ${lineRows.length} ${lineRows.length === 1 ? 'line item' : 'line items'}${bid.pdfR2Key ? ' · PDF ready' : ''}</span>
          <h1 style="margin-top:8px;">${escape(bid.title)}</h1>
        </div>
        <div class="action-bar">
          <a class="btn" href="/app/bids">← All bids</a>
          ${isDraft ? `<a class="btn" href="/app/bids/new?from=${encodeURIComponent(bid.id)}">Open in builder</a>` : ''}
          <button class="btn" data-action="duplicate">Duplicate</button>
          <button class="btn btn-primary" data-action="generate-pdf"${lineRows.length === 0 ? ' disabled title="Add line items first"' : ''}>${bid.pdfR2Key ? 'Regenerate PDF' : 'Generate PDF'}</button>
          ${bid.pdfR2Key ? `<a class="btn" href="/api/bids/${escape(bid.id)}/pdf" target="_blank" rel="noopener">Download PDF</a>` : ''}
          ${isDraft ? `<button class="btn btn-danger" data-action="delete">Delete</button>` : ''}
        </div>
      </div>

      <div class="detail-grid">
        <div>
          <div class="detail-section">
            <h2>Summary</h2>
            <div class="kv-grid">
              <div class="kv">
                <span class="kv-label">Status</span>
                <span class="kv-value">${statusBadge(bid.status as BidStatus)}</span>
              </div>
              <div class="kv">
                <span class="kv-label">Total sqft</span>
                <span class="kv-value mono">${totalSqft.toLocaleString('en-US')}</span>
              </div>
              <div class="kv">
                <span class="kv-label">Total hours/visit</span>
                <span class="kv-value mono">${totalHours.toFixed(2)}h</span>
              </div>
              <div class="kv">
                <span class="kv-label">Created</span>
                <span class="kv-value">${formatDate(bid.createdAt instanceof Date ? bid.createdAt.toISOString() : bid.createdAt)}</span>
              </div>
            </div>
          </div>

          <div class="detail-section">
            <h2>Line items</h2>
            <table class="table">
              <thead>
                <tr>
                  <th>Description</th>
                  <th>Task</th>
                  <th style="text-align:right;">Sqft</th>
                  <th style="text-align:right;">Hours</th>
                  <th style="text-align:right;">Rate</th>
                  <th style="text-align:right;">Total</th>
                </tr>
              </thead>
              <tbody>
                ${lineRows.length === 0 ? '<tr><td colspan="6" style="text-align:center;color:var(--paper-3);">No line items.</td></tr>' : lineRows.map((li) => `
                  <tr>
                    <td>${escape(li.description)}</td>
                    <td class="mono">${escape(li.task ?? '—')}</td>
                    <td class="mono" style="text-align:right;">${li.sqft.toLocaleString('en-US')}</td>
                    <td class="mono" style="text-align:right;">${formatHoursX100(li.hoursX100)}</td>
                    <td class="mono" style="text-align:right;">${formatCentsServer(li.rateCentsPerHour)}/h</td>
                    <td class="mono" style="text-align:right;">${formatCentsServer(li.totalCents)}</td>
                  </tr>
                `).join('')}
              </tbody>
            </table>
          </div>
        </div>

        <div>
          <div class="card" style="margin-bottom:20px;">
            <div class="card-label">Per visit</div>
            <div class="card-value mono">${formatCentsServer(bid.totalCents)}</div>
            <div class="card-sub">cached on the bid</div>
          </div>

          <div class="card">
            <div class="card-label">Linked</div>
            <div class="kv-grid" style="margin-top:8px;">
              <div class="kv">
                <span class="kv-label">Profile</span>
                <span class="kv-value">${profileName ? escape(profileName) : '<span style="color:var(--paper-3)">—</span>'}</span>
              </div>
              <div class="kv">
                <span class="kv-label">Customer</span>
                <span class="kv-value">${customerName ? escape(customerName) : '<span style="color:var(--paper-3)">—</span>'}</span>
              </div>
              <div class="kv">
                <span class="kv-label">Building</span>
                <span class="kv-value">${buildingName ? escape(buildingName) : '<span style="color:var(--paper-3)">—</span>'}</span>
              </div>
            </div>
          </div>
        </div>
      </div>

      <div class="footer">
        <div>Bid ID: <span class="mono">${escape(bid.id)}</span></div>
        <div><a href="/app/bids">All bids</a></div>
      </div>
    </div>

    <script>
      (function () {
        var bidId = ${JSON.stringify(bid.id)};
        var isDraft = ${JSON.stringify(isDraft)};

        document.querySelectorAll('[data-action]').forEach(function (btn) {
          btn.addEventListener('click', async function () {
            var action = btn.getAttribute('data-action');
            if (action === 'duplicate') {
              btn.disabled = true;
              try {
                var res = await fetch('/api/bids/' + bidId + '/duplicate', {
                  method: 'POST',
                  credentials: 'include',
                  headers: { 'content-type': 'application/json' },
                  body: JSON.stringify({})
                });
                var data = await res.json();
                if (res.ok && data.bid) {
                  tidyToast('Duplicated as new draft', 'success');
                  setTimeout(function () { window.location.href = '/app/bids/' + data.bid.id; }, 600);
                } else {
                  tidyToast(data.message || 'Duplicate failed', 'error');
                  btn.disabled = false;
                }
              } catch (err) {
                tidyToast('Network error', 'error');
                btn.disabled = false;
              }
            } else if (action === 'delete') {
              if (!confirm('Delete this bid? This cannot be undone.')) return;
              btn.disabled = true;
              try {
                var res2 = await fetch('/api/bids/' + bidId, {
                  method: 'DELETE',
                  credentials: 'include',
                  headers: { 'content-type': 'application/json' },
                  body: JSON.stringify({})
                });
                if (res2.ok) {
                  tidyToast('Deleted', 'success');
                  setTimeout(function () { window.location.href = '/app/bids'; }, 500);
                } else {
                  var data2 = await res2.json().catch(function () { return {}; });
                  tidyToast(data2.message || 'Delete failed', 'error');
                  btn.disabled = false;
                }
              } catch (err) {
                tidyToast('Network error', 'error');
                btn.disabled = false;
              }
            } else if (action === 'generate-pdf') {
              btn.disabled = true;
              var oldText = btn.textContent;
              btn.textContent = 'Rendering…';
              try {
                var res3 = await fetch('/api/bids/' + bidId + '/pdf', {
                  method: 'POST',
                  credentials: 'include',
                  headers: { 'content-type': 'application/json' },
                  body: JSON.stringify({})
                });
                var data3 = await res3.json().catch(function () { return {}; });
                if (res3.ok) {
                  tidyToast('PDF generated', 'success');
                  // Open the PDF in a new tab so the user can preview / save.
                  window.open('/api/bids/' + bidId + '/pdf', '_blank');
                  setTimeout(function () { window.location.reload(); }, 600);
                } else {
                  tidyToast(data3.message || data3.error || 'PDF generation failed', 'error');
                  btn.disabled = false;
                  btn.textContent = oldText;
                }
              } catch (err) {
                tidyToast('Network error', 'error');
                btn.disabled = false;
                btn.textContent = oldText;
              }
            }
          });
        });
      })();
    </script>
  `;

  return c.html(
    renderShell({
      title: `${bid.title} · Tidy`,
      body,
      env: 'signed-in',
      user,
      topnav: APP_TOPNAV.map((n) => ({ ...n, active: n.label === 'Bids' })),
    }),
    200,
    { 'Cache-Control': 'no-store' }
  );
});

export default appBidDetail;
