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
          ${bid.pdfR2Key ? `<button class="btn" data-action="create-share">Share with customer</button>` : ''}
          ${isDraft ? `<button class="btn btn-danger" data-action="delete">Delete</button>` : ''}
        </div>
      </div>

      <div class="card" id="share-card" style="margin-bottom:24px;display:none;">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:16px;flex-wrap:wrap;margin-bottom:12px;">
          <div>
            <div class="card-label">Share links</div>
            <div class="card-sub" id="share-card-sub">Create a link your customer can open to download the PDF — no login required.</div>
          </div>
        </div>
        <div id="share-list"><!-- populated by JS --></div>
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
            <div class="card-sub">${bid.visitsPerMonth > 1 ? `${formatCentsServer(bid.totalCents * bid.visitsPerMonth)} / month (${bid.visitsPerMonth} visits)` : 'one-time engagement'}</div>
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
        function escape(s) {
          return String(s).replace(/[&<>"']/g, function (c) {
            return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
          });
        }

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
            } else if (action === 'create-share') {
              btn.disabled = true;
              var oldText2 = btn.textContent;
              btn.textContent = 'Creating link…';
              try {
                var res4 = await fetch('/api/bids/' + bidId + '/share', {
                  method: 'POST',
                  credentials: 'include',
                  headers: { 'content-type': 'application/json' },
                  body: JSON.stringify({ expiresInDays: 30 })
                });
                var data4 = await res4.json().catch(function () { return {}; });
                if (res4.ok) {
                  // Copy the URL to the clipboard.
                  try { await navigator.clipboard.writeText(data4.shareUrl); } catch (e) { /* ignore */ }
                  tidyToast('Share link copied to clipboard', 'success');
                  setTimeout(function () { window.location.reload(); }, 400);
                } else {
                  tidyToast(data4.message || 'Share link failed', 'error');
                  btn.disabled = false;
                  btn.textContent = oldText2;
                }
              } catch (err) {
                tidyToast('Network error', 'error');
                btn.disabled = false;
                btn.textContent = oldText2;
              }
            } else if (action === 'revoke-share') {
              var tokenId = btn.getAttribute('data-token-id');
              if (!tokenId) return;
              if (!confirm('Revoke this share link? The customer will no longer be able to open it.')) return;
              btn.disabled = true;
              try {
                var res5 = await fetch('/api/bids/' + bidId + '/share/' + tokenId, {
                  method: 'DELETE',
                  credentials: 'include',
                  headers: { 'content-type': 'application/json' },
                  body: JSON.stringify({})
                });
                if (res5.ok) {
                  tidyToast('Link revoked', 'success');
                  setTimeout(function () { window.location.reload(); }, 400);
                } else {
                  var d5 = await res5.json().catch(function () { return {}; });
                  tidyToast(d5.message || 'Revoke failed', 'error');
                  btn.disabled = false;
                }
              } catch (err) {
                tidyToast('Network error', 'error');
                btn.disabled = false;
              }
            }
          });
        });

        // Load share links and render the share card.
        var shareCard = document.getElementById('share-card');
        var shareList = document.getElementById('share-list');
        fetch('/api/bids/' + bidId + '/share', { credentials: 'include' })
          .then(function (r) { return r.ok ? r.json() : { shares: [] }; })
          .then(function (d) {
            var shares = d.shares || [];
            if (shares.length === 0) {
              shareCard.style.display = 'none';
              return;
            }
            shareCard.style.display = 'block';
            shareList.innerHTML = shares.map(function (s) {
              var exp = new Date(s.expiresAt).toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' });
              var lastSeen = s.lastViewedAt ? new Date(s.lastViewedAt).toLocaleString() : 'never';
              var revoked = !!s.revokedAt;
              return '<div class="card" style="background:var(--ink-3);margin-bottom:8px;padding:14px 18px;' + (revoked ? 'opacity:0.5;' : '') + '">' +
                '<div style="display:flex;justify-content:space-between;align-items:flex-start;gap:16px;flex-wrap:wrap;">' +
                  '<div style="min-width:0;flex:1;">' +
                    (s.label ? '<div style="font-weight:500;margin-bottom:4px;">' + escape(s.label) + '</div>' : '') +
                    '<div class="mono" style="font-size:12px;color:var(--paper-2);word-break:break-all;">' + escape(s.shareUrl) + '</div>' +
                    '<div class="field-hint" style="margin-top:6px;">' +
                      'Views: ' + s.viewCount + ' · Last viewed: ' + lastSeen + ' · Expires: ' + exp +
                      (revoked ? ' · <span style="color:var(--danger);">revoked</span>' : '') +
                    '</div>' +
                  '</div>' +
                  '<div style="display:flex;gap:8px;flex-shrink:0;">' +
                    (revoked ? '' : '<button class="btn btn-sm" data-action="copy-share" data-url="' + escape(s.shareUrl) + '">Copy</button>') +
                    (revoked ? '' : '<button class="btn btn-sm btn-danger" data-action="revoke-share" data-token-id="' + escape(s.id) + '">Revoke</button>') +
                  '</div>' +
                '</div>' +
              '</div>';
            }).join('');
            // Bind copy buttons.
            shareList.querySelectorAll('[data-action="copy-share"]').forEach(function (b) {
              b.addEventListener('click', async function () {
                var url = b.getAttribute('data-url');
                try { await navigator.clipboard.writeText(url); } catch (e) {}
                tidyToast('Copied to clipboard', 'success');
              });
            });
          })
          .catch(function () { shareCard.style.display = 'none'; });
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
