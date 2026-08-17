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
import { loadUserOrgs, getTrialState } from '../lib/auth-middleware';
import { escape, renderShell, type SessionUser, type OrgSummary } from '../lib/page';
import { docusealConfigured } from '../lib/docuseal';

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

  // Resolve the active org (cookie-driven, so the user can switch between
  // orgs and see the right bids). Falls back to the first membership.
  const { orgs: userOrgs } = await loadUserOrgs(c, user);
  if (userOrgs.length === 0) return c.redirect('/app');
  const orgId = userOrgs.find((o) => o.isActive)?.id ?? userOrgs[0]!.id;

  const bidRows = await db
    .select()
    .from(schema.bids)
    .where(and(eq(schema.bids.id, id), eq(schema.bids.orgId, orgId)))
    .limit(1);
  if (bidRows.length === 0) {
    const { orgs } = await loadUserOrgs(c, user);
    const activeOrgId = orgs.find((o) => o.isActive)?.id ?? orgs[0]?.id;
    const trial = activeOrgId ? await getTrialState(c, activeOrgId) : undefined;
    return c.html(
      renderShell({
        title: 'Not found · Tidy',
        body: `<div class="shell-narrow"><span class="eyebrow">404</span><h1>Bid not found</h1><p style="color:var(--paper-2);margin:16px 0 24px;">This bid may have been deleted or doesn't belong to your org.</p><a class="btn" href="/app/pipeline/bids">← Back to bids</a></div>`,
        env: 'signed-in',
        user,
      currentPath: c.req.path,
        orgs: orgs as OrgSummary[],
        trial,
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

  // v3 (2026-08-11): per-bid sub-category toggles. NULL = all four on
  // (the v3 default). Parse the JSON if present.
  const ALL_SUB_CATEGORIES = ['count', 'sqft', 'hours', 'rate'] as const;
  let showSubCategories: string[] = [...ALL_SUB_CATEGORIES];
  if (bid.showSubCategories) {
    try {
      const parsed = JSON.parse(bid.showSubCategories);
      if (Array.isArray(parsed) && parsed.length > 0) {
        showSubCategories = parsed.filter((v): v is string =>
          typeof v === 'string' && (ALL_SUB_CATEGORIES as readonly string[]).includes(v)
        );
        if (showSubCategories.length === 0) showSubCategories = [...ALL_SUB_CATEGORIES];
      }
    } catch {
      // fall through to default
    }
  }
  const isSubOn = (key: string) => showSubCategories.includes(key);

  const isDraft = bid.status === 'draft';

  const body = `
    <div class="shell">
      <div class="page-head">
        <div>
          <span class="eyebrow">${statusBadge(bid.status as BidStatus)} · ${lineRows.length} ${lineRows.length === 1 ? 'line item' : 'line items'}${bid.pdfR2Key ? ' · PDF ready' : ''}</span>
          <h1 style="margin-top:8px;">${escape(bid.title)}</h1>
        </div>
        <div class="action-bar">
          <a class="btn" href="/app/pipeline/bids">← All bids</a>
          ${isDraft ? `<a class="btn" href="/app/pipeline/bids/new?from=${encodeURIComponent(bid.id)}">Open in builder</a>` : ''}
          <button class="btn" data-action="duplicate">Duplicate</button>
          ${bid.status === 'draft' ? `<button class="btn btn-primary" data-action="mark-sent">Mark as sent</button>` : ''}
          ${bid.status === 'sent' ? `<button class="btn btn-primary" data-action="mark-won">Mark as won</button><button class="btn btn-danger" data-action="mark-lost">Mark as lost</button>` : ''}
          ${bid.status === 'viewed' ? `<button class="btn btn-primary" data-action="mark-won">Mark as won</button><button class="btn btn-danger" data-action="mark-lost">Mark as lost</button>` : ''}
          ${bid.status === 'won' ? `<button class="btn btn-primary" data-action="create-invoice">Create invoice</button>` : ''}
          ${bid.status === 'lost' ? `<a class="btn" href="/app/pipeline/bids?status=lost">← All lost bids</a><button class="btn btn-primary" data-action="reopen-draft">Reopen as draft</button>` : ''}
          <button class="btn btn-primary" data-action="generate-pdf"${lineRows.length === 0 ? ' disabled title="Add line items first"' : ''}>${bid.pdfR2Key ? 'Regenerate PDF' : 'Generate PDF'}</button>
          ${bid.pdfR2Key ? `<a class="btn" href="/api/bids/${escape(bid.id)}/pdf" target="_blank" rel="noopener">Download PDF</a>` : ''}
          ${bid.pdfR2Key ? `<button class="btn" data-action="create-share">Share with customer</button>` : ''}
          ${bid.pdfR2Key ? `<button class="btn btn-cta" data-action="send-for-signature"${!docusealConfigured ? ' disabled title="DocuSeal not configured on this server (ask the TidySuite team to set DOCUSEAL_API_KEY + DOCUSEAL_TEMPLATE_ID)"' : ''}>✍️ Send for signature</button>` : ''}
          ${isDraft ? `<button class="btn btn-danger" data-action="delete">Delete</button>` : ''}
        </div>
      </div>

      <div class="cream-section" style="margin-top:24px;">
      ${isDraft
        ? `<div class="cream-card" id="quick-edit-card" style="margin-bottom:24px;">
            <div style="display:flex;align-items:center;justify-content:space-between;gap:16px;flex-wrap:wrap;margin-bottom:14px;">
              <div>
                <div class="card-label">Quick edit</div>
                <div class="card-sub">Update the basics without opening the full builder.</div>
              </div>
            </div>
            <form id="quick-edit-form" autocomplete="off">
              <div class="inline-edit">
                <div>
                  <div class="field">
                    <label for="qe-title">Title</label>
                    <input id="qe-title" name="title" type="text" maxlength="200" value="${escape(bid.title)}" required />
                  </div>
                  <div class="field">
                    <label for="qe-subtitle">Cover subtitle <span style="color:var(--paper-3);text-transform:none;letter-spacing:0;font-size:11px;">(optional, shown on the PDF cover)</span></label>
                    <input id="qe-subtitle" name="coverSubtitle" type="text" maxlength="200" value="${escape(bid.coverSubtitle ?? '')}" placeholder="e.g. Q3 2026 refresh" />
                  </div>
                </div>
                <div>
                  <div class="field">
                    <label for="qe-visits">Visits per month</label>
                    <input id="qe-visits" name="visitsPerMonth" type="number" min="1" max="366" step="1" value="${bid.visitsPerMonth}" required />
                    <span class="field-hint">1 = one-time · 22 = nightly M–F · 30 = daily</span>
                  </div>
                  <div class="field">
                    <label>PDF sub-line details <span style="color:var(--paper-3);text-transform:none;letter-spacing:0;font-size:11px;">(what to show under each line item)</span></label>
                    <div style="display:flex;flex-wrap:wrap;gap:14px;margin-top:4px;">
                      <label class="check"><input type="checkbox" name="sub_count" value="count" ${isSubOn('count') ? 'checked' : ''} /> <span>x count</span></label>
                      <label class="check"><input type="checkbox" name="sub_sqft" value="sqft" ${isSubOn('sqft') ? 'checked' : ''} /> <span>sqft</span></label>
                      <label class="check"><input type="checkbox" name="sub_hours" value="hours" ${isSubOn('hours') ? 'checked' : ''} /> <span>hours</span></label>
                      <label class="check"><input type="checkbox" name="sub_rate" value="rate" ${isSubOn('rate') ? 'checked' : ''} /> <span>rate</span></label>
                    </div>
                    <span class="field-hint">Hide the rate for flat-fee quotes, hide count if each line is one-of-a-kind.</span>
                  </div>
                  <div class="field">
                    <label for="qe-tax-rate">Tax rate <span style="color:var(--paper-3);text-transform:none;letter-spacing:0;font-size:11px;">(H7d.10 — proposal-level tax, BidGuru/ZenMaid parity)</span></label>
                    <input id="qe-tax-rate" name="taxRate" type="number" min="0" max="100" step="0.01" value="${(bid.taxRateBps / 100).toFixed(2)}" />
                    <span class="field-hint">Applied to the subtotal. 0% for tax-exempt customers. Max 100%.</span>
                  </div>
                </div>
              </div>
              <div class="inline-edit-actions">
                <button class="btn btn-primary" type="submit" id="qe-save">Save</button>
                <button class="btn" type="button" id="qe-revert">Revert</button>
                <a class="btn" href="/app/pipeline/bids/new?from=${encodeURIComponent(bid.id)}">Full builder →</a>
                <span class="inline-edit-meta">Line items and profile are edited in the builder.</span>
              </div>
            </form>
          </div>`
        : `<div class="status-display">
            ${statusBadge(bid.status as BidStatus)}
            <span class="status-label">${
              bid.status === 'lost'
                ? 'This bid is lost. Use "Reopen as draft" in the action bar to edit and re-send.'
                : bid.status === 'won'
                  ? 'This bid is won. Create an invoice from the action bar to bill the customer.'
                  : 'Use the action bar above to update status — sent, viewed, won, or lost.'
            }</span>
          </div>`}

      <div class="cream-card" id="share-card" style="margin-bottom:24px;display:none;">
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
          <div class="cream-card-sm" style="margin-bottom:20px;">
            <div class="card-label">Per visit</div>
            <div class="card-value mono">${formatCentsServer(bid.totalCents)}</div>
            <div class="card-sub">${bid.visitsPerMonth > 1 ? `${formatCentsServer(bid.totalCents * bid.visitsPerMonth)} / month (${bid.visitsPerMonth} visits)` : 'one-time engagement'}</div>
            ${
              // H7d.10 (2026-08-16) — show the subtotal + tax + total
              // breakdown in the per-visit card so the operator can
              // see at a glance what they're proposing. Hidden for
              // historical bids (taxCents=0).
              bid.taxCents > 0
                ? `<div style="margin-top:10px;font-size:12px;color:var(--paper-3);line-height:1.5;">
                     <div style="display:flex;justify-content:space-between;"><span>Subtotal</span><span class="mono">${formatCentsServer(bid.subtotalCents)}</span></div>
                     <div style="display:flex;justify-content:space-between;"><span>Tax (${(bid.taxRateBps / 100).toFixed(2).replace(/\.?0+$/, '')}%)</span><span class="mono">${formatCentsServer(bid.taxCents)}</span></div>
                   </div>`
                : ''
            }
          </div>

          <div class="cream-card-sm">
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
        <div><a href="/app/pipeline/bids">All bids</a></div>
      </div>
      </div>
    </div>

    <script>
      (function () {
        var bidId = ${JSON.stringify(bid.id)};
        var isDraft = ${JSON.stringify(isDraft)};
        // Snapshot of the quick-edit form's initial values, so "Revert" can
        // restore them.
        var qeForm = document.getElementById('quick-edit-form');
        var qeSnapshot = null;
        if (qeForm) {
          qeSnapshot = {
            title: qeForm.querySelector('#qe-title').value,
            coverSubtitle: qeForm.querySelector('#qe-subtitle').value,
            visitsPerMonth: qeForm.querySelector('#qe-visits').value,
            // H7d.10 (2026-08-16) — per-bid tax rate override. The
            // Quick Edit input is a percentage (0-100, 2-decimal);
            // the API stores basis points (0-10000).
            taxRateBps: String(Math.round(parseFloat(qeForm.querySelector('#qe-tax-rate').value || '0') * 100)),
            showSubCategories: Array.from(
              qeForm.querySelectorAll('input[name^="sub_"]:checked')
            ).map(function (el) { return el.value; }),
          };
        }
        function escape(s) {
          return String(s).replace(/[&<>"']/g, function (c) {
            return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
          });
        }

        // Quick edit form (drafts only).
        if (qeForm) {
          var saveBtn = document.getElementById('qe-save');
          var revertBtn = document.getElementById('qe-revert');
          revertBtn.addEventListener('click', function () {
            qeForm.querySelector('#qe-title').value = qeSnapshot.title;
            qeForm.querySelector('#qe-subtitle').value = qeSnapshot.coverSubtitle;
            qeForm.querySelector('#qe-visits').value = qeSnapshot.visitsPerMonth;
            qeForm.querySelector('#qe-tax-rate').value = (parseInt(qeSnapshot.taxRateBps, 10) / 100).toFixed(2);
            // Reset checkboxes to the snapshot.
            var checkedSet = new Set(qeSnapshot.showSubCategories);
            qeForm.querySelectorAll('input[name^="sub_"]').forEach(function (el) {
              el.checked = checkedSet.has(el.value);
            });
          });
          qeForm.addEventListener('submit', async function (ev) {
            ev.preventDefault();
            var title = qeForm.querySelector('#qe-title').value.trim();
            var coverSubtitle = qeForm.querySelector('#qe-subtitle').value.trim();
            var visitsPerMonth = parseInt(qeForm.querySelector('#qe-visits').value, 10);
            // H7d.10 (2026-08-16) — per-bid tax rate override. The
            // input is a percentage (0-100); convert to basis points
            // (0-10000, integer) for the API. Validate up-front so
            // we don't fire a request that the server will reject.
            var taxRatePct = parseFloat(qeForm.querySelector('#qe-tax-rate').value);
            if (!isFinite(taxRatePct) || taxRatePct < 0 || taxRatePct > 100) {
              tidyToast('Tax rate must be between 0 and 100', 'error');
              return;
            }
            var taxRateBps = Math.round(taxRatePct * 100);
            // v3 (2026-08-11): collect sub-category checkboxes. NULL
            // if all four are unchecked (= "use the v3 default = all
            // on" — the renderer handles the fallback). Otherwise
            // send the array of selected keys.
            var subChecked = Array.from(
              qeForm.querySelectorAll('input[name^="sub_"]:checked')
            ).map(function (el) { return el.value; });
            var showSubCategories = subChecked.length === 0
              ? null
              : (subChecked.length === 4 ? null : subChecked);
            if (!title) {
              tidyToast('Title is required', 'error');
              return;
            }
            if (!visitsPerMonth || visitsPerMonth < 1) {
              tidyToast('Visits per month must be at least 1', 'error');
              return;
            }
            saveBtn.disabled = true;
            var oldText = saveBtn.textContent;
            saveBtn.textContent = 'Saving…';
            try {
              var res = await fetch('/api/bids/' + bidId, {
                method: 'PATCH',
                credentials: 'include',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({
                  title: title,
                  coverSubtitle: coverSubtitle || null,
                  visitsPerMonth: visitsPerMonth,
                  showSubCategories: showSubCategories,
                  taxRateBps: taxRateBps,
                }),
              });
              var data = await res.json().catch(function () { return {}; });
              if (res.ok) {
                tidyToast('Saved', 'success');
                // Refresh the page so the title, subtitle, and the
                // "Per visit / month" card all reflect the new values.
                setTimeout(function () { window.location.reload(); }, 400);
              } else {
                tidyToast(data.message || data.error || 'Save failed', 'error');
                saveBtn.disabled = false;
                saveBtn.textContent = oldText;
              }
            } catch (err) {
              tidyToast('Network error', 'error');
              saveBtn.disabled = false;
              saveBtn.textContent = oldText;
            }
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
                  setTimeout(function () { window.location.href = '/app/pipeline/bids/' + data.bid.id; }, 600);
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
                  setTimeout(function () { window.location.href = '/app/pipeline/bids'; }, 500);
                } else {
                  var data2 = await res2.json().catch(function () { return {}; });
                  tidyToast(data2.message || 'Delete failed', 'error');
                  btn.disabled = false;
                }
              } catch (err) {
                tidyToast('Network error', 'error');
                btn.disabled = false;
              }
            } else if (action === 'mark-sent' || action === 'mark-won' || action === 'mark-lost') {
              // Status transition (v0.8, week 7). The server enforces the
              // state machine; we just translate the data-action to the
              // new status and confirm before terminal moves.
              var nextStatus = action === 'mark-sent' ? 'sent' : action === 'mark-won' ? 'won' : 'lost';
              // v2 M1 PR2 (2026-08-14): the "Mark as lost" flow now
              // shows the reason picker dialog (6 reasons + Skip),
              // per V2-M1.md §10.0 Q3.2. The other transitions
              // (mark-sent, mark-won) keep the confirm() prompt.
              if (action === 'mark-lost') {
                if (typeof window.openMarkAsLostDialog === 'function') {
                  window.openMarkAsLostDialog(bidId, { button: btn });
                } else {
                  // Fallback (shouldn't happen — the dialog is
                  // rendered on every signed-in page).
                  if (!confirm('Mark this bid as lost? You can reopen it as a draft later from this page.')) return;
                  btn.disabled = true;
                  try {
                    var resFallback = await fetch('/api/bids/' + bidId + '/status', {
                      method: 'PATCH',
                      credentials: 'include',
                      headers: { 'content-type': 'application/json' },
                      body: JSON.stringify({ status: 'lost' })
                    });
                    if (resFallback.ok) {
                      tidyToast('Marked as lost', 'success');
                      setTimeout(function () { window.location.reload(); }, 400);
                    } else {
                      btn.disabled = false;
                      tidyToast('Mark as lost failed', 'error');
                    }
                  } catch (err) {
                    btn.disabled = false;
                    tidyToast('Network error', 'error');
                  }
                }
                return;
              }
              var confirmText = nextStatus === 'sent'
                ? 'Mark this bid as sent? The customer can now see the share link.'
                : 'Mark this bid as won? This is final — you can\\'t undo in v1.';
              if (!confirm(confirmText)) return;
              btn.disabled = true;
              var oldStatusText = btn.textContent;
              btn.textContent = nextStatus === 'sent' ? 'Marking…' : 'Winning…';
              try {
                var resStatus = await fetch('/api/bids/' + bidId + '/status', {
                  method: 'PATCH',
                  credentials: 'include',
                  headers: { 'content-type': 'application/json' },
                  body: JSON.stringify({ status: nextStatus })
                });
                var dStatus = await resStatus.json().catch(function () { return {}; });
                if (resStatus.ok) {
                  tidyToast('Marked as ' + nextStatus, 'success');
                  setTimeout(function () { window.location.reload(); }, 400);
                } else {
                  tidyToast(dStatus.message || dStatus.error || 'Status change failed', 'error');
                  btn.disabled = false;
                  btn.textContent = oldStatusText;
                }
              } catch (err) {
                tidyToast('Network error', 'error');
                btn.disabled = false;
                btn.textContent = oldStatusText;
              }
            } else if (action === 'reopen-draft') {
              // Reopen a lost bid as a draft. Distinct from "Duplicate"
              // (which copies into a new bid) — reopen preserves the
              // original lifecycle (sentAt, viewedAt, decision history
              // is still queryable) and lets the operator edit the line
              // items in place.
              if (!confirm('Reopen this lost bid as a draft? Line items and history are preserved — you can edit and re-send.')) return;
              btn.disabled = true;
              var oldReopenText = btn.textContent;
              btn.textContent = 'Reopening…';
              try {
                var resReopen = await fetch('/api/bids/' + bidId + '/status', {
                  method: 'PATCH',
                  credentials: 'include',
                  headers: { 'content-type': 'application/json' },
                  body: JSON.stringify({ status: 'draft' })
                });
                var dReopen = await resReopen.json().catch(function () { return {}; });
                if (resReopen.ok) {
                  tidyToast('Reopened as draft', 'success');
                  setTimeout(function () { window.location.reload(); }, 400);
                } else {
                  tidyToast(dReopen.message || dReopen.error || 'Reopen failed', 'error');
                  btn.disabled = false;
                  btn.textContent = oldReopenText;
                }
              } catch (err) {
                tidyToast('Network error', 'error');
                btn.disabled = false;
                btn.textContent = oldReopenText;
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
            } else if (action === 'send-for-signature') {
              // DocuSeal signature request (PR DocuSeal, 2026-08-12).
              // The server creates the DocuSeal submission + emails
              // the recipient the signing link. We log to Outbound
              // + open the signing URL in a new tab so the operator
              // can confirm the request landed.
              btn.disabled = true;
              var oldTextSig = btn.textContent;
              btn.textContent = 'Sending…';
              try {
                var resSig = await fetch('/api/bids/' + bidId + '/send-for-signature', {
                  method: 'POST',
                  credentials: 'include',
                  headers: { 'content-type': 'application/json' },
                  body: JSON.stringify({})
                });
                var dataSig = await resSig.json().catch(function () { return {}; });
                if (resSig.ok) {
                  tidyToast('Signature request sent to ' + (dataSig.recipient?.email || 'recipient'), 'success');
                  // Open the DocuSeal-hosted signing URL in a new tab
                  // so the operator can verify the email landed.
                  // (The recipient will also get their own email.)
                  if (dataSig.signingUrl) window.open(dataSig.signingUrl, '_blank', 'noopener');
                  setTimeout(function () { window.location.reload(); }, 800);
                } else {
                  tidyToast(dataSig.message || 'Signature request failed', 'error');
                  btn.disabled = false;
                  btn.textContent = oldTextSig;
                }
              } catch (err) {
                tidyToast('Network error', 'error');
                btn.disabled = false;
                btn.textContent = oldTextSig;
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
            } else if (action === 'create-invoice') {
              // Week 9: build a draft invoice from this won bid's line items.
              btn.disabled = true;
              var oldInvText = btn.textContent; btn.textContent = 'Creating…';
              try {
                var resInv = await fetch('/api/invoices/from-bid/' + bidId, {
                  method: 'POST', credentials: 'include', headers: { 'content-type': 'application/json' }, body: JSON.stringify({})
                });
                var dInv = await resInv.json();
                if (resInv.ok) {
                  tidyToast('Draft invoice created', 'success');
                  setTimeout(function () { window.location.href = '/app/outbound/invoices/' + dInv.invoice.id; }, 500);
                } else {
                  tidyToast(dInv.message || dInv.error || 'Failed', 'error');
                  btn.disabled = false;
                  btn.textContent = oldInvText;
                }
              } catch (err) {
                tidyToast('Network error', 'error');
                btn.disabled = false;
                btn.textContent = oldInvText;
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
              return '<div class="cream-card-sm" style="margin-bottom:8px;padding:14px 18px;' + (revoked ? 'opacity:0.5;' : '') + '">' +
                '<div style="display:flex;justify-content:space-between;align-items:flex-start;gap:16px;flex-wrap:wrap;">' +
                  '<div style="min-width:0;flex:1;">' +
                    (s.label ? '<div style="font-weight:500;margin-bottom:4px;">' + escape(s.label) + '</div>' : '') +
                    '<div class="mono" style="font-size:12px;word-break:break-all;">' + escape(s.shareUrl) + '</div>' +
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
            // Bind revoke buttons. The share list is rendered AFTER
            // the initial document.querySelectorAll('[data-action]')
            // binding (line 389) runs, so dynamically-added buttons
            // miss the initial pass. Bind them here, matching the
            // copy-share pattern. Without this, clicking Revoke
            // silently does nothing (no API call, no toast, no reload).
            shareList.querySelectorAll('[data-action="revoke-share"]').forEach(function (b) {
              b.addEventListener('click', async function () {
                var tokenId = b.getAttribute('data-token-id');
                if (!tokenId) return;
                if (!confirm('Revoke this share link? The customer will no longer be able to open it.')) return;
                b.disabled = true;
                try {
                  var res = await fetch('/api/bids/' + bidId + '/share/' + tokenId, {
                    method: 'DELETE',
                    credentials: 'include',
                    headers: { 'content-type': 'application/json' },
                    body: JSON.stringify({})
                  });
                  if (res.ok) {
                    tidyToast('Link revoked', 'success');
                    setTimeout(function () { window.location.reload(); }, 400);
                  } else {
                    var d = await res.json().catch(function () { return {}; });
                    tidyToast(d.message || 'Revoke failed', 'error');
                    b.disabled = false;
                  }
                } catch (err) {
                  tidyToast('Network error', 'error');
                  b.disabled = false;
                }
              });
            });
          })
          .catch(function () { shareCard.style.display = 'none'; });
      })();
    </script>
  `;

  const { orgs } = await loadUserOrgs(c, user);
  const activeOrgId = orgs.find((o) => o.isActive)?.id ?? orgs[0]?.id;
  const trial = activeOrgId ? await getTrialState(c, activeOrgId) : undefined;
  return c.html(
    renderShell({
      title: `${bid.title} · Tidy`,
      body,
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

export default appBidDetail;
