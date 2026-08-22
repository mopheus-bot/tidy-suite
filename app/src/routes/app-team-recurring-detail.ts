/**
 * /app/team/recurring/:ruleId — recurring series detail page
 * (v2 M3.5 §12.3, Task #12, shipped 2026-08-20).
 *
 * Shows the metadata + the next 30 future entries + the most
 * recent 10 (any status). The operator can:
 *   - "Extend by 4 weeks" → POST /api/recurring-rules/:ruleId/extend
 *     (materializes 4 more weeks of future entries past the
 *     current horizon).
 *   - "Cancel all future" → DELETE /api/schedule/series/:ruleId
 *     (sets status='cancelled' on every future entry; past entries
 *     stay for the timekeeping audit trail).
 *
 * Tier gate: Business+ (matches /api/recurring-rules/:ruleId).
 */
import { Hono } from 'hono';
import { and, eq } from 'drizzle-orm';
import { getDb } from '../db/client';
import * as schema from '../db/schema';
import { createAuth } from '../lib/auth';
import {
  escape,
  renderShell,
  type SessionUser,
  type OrgSummary,
} from '../lib/page';
import {
  loadUserOrgs,
  getTrialState,
  type AppContext,
} from '../lib/auth-middleware';
import { getRecurringSeriesDetail } from '../lib/schedule';

const appTeamRecurringDetail = new Hono<{
  Bindings: AppContext['Bindings'];
  Variables: { user: SessionUser | null };
}>();

appTeamRecurringDetail.use('*', async (c, next) => {
  try {
    const ba = createAuth(c.env);
    const session = await ba.api.getSession({ headers: c.req.raw.headers });
    c.set('user', (session?.user as SessionUser) ?? null);
  } catch {
    c.set('user', null);
  }
  await next();
});

const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;

function fmtDateUtc(ms: number | null | undefined): string {
  if (!ms) return '—';
  const d = new Date(ms);
  const y = d.getUTCFullYear();
  const mo = String(d.getUTCMonth() + 1).padStart(2, '0');
  const da = String(d.getUTCDate()).padStart(2, '0');
  const h = String(d.getUTCHours()).padStart(2, '0');
  const mi = String(d.getUTCMinutes()).padStart(2, '0');
  return `${y}-${mo}-${da} ${h}:${mi} UTC`;
}

function fmtDays(days: number[]): string {
  if (days.length === 0) return '—';
  return days.map((d) => DAY_NAMES[d] ?? '?').join(' · ');
}

function escapeAttr(s: string): string {
  return s.replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

const STATUS_BADGE: Record<string, { bg: string; fg: string; label: string }> = {
  scheduled: { bg: 'rgba(167, 139, 250, 0.18)', fg: '#a78bfa', label: 'Scheduled' },
  in_progress: { bg: 'rgba(232, 184, 71, 0.22)', fg: '#E8B847', label: 'In progress' },
  completed: { bg: 'rgba(111, 191, 115, 0.40)', fg: '#1f5a2a', label: 'Completed' },
  skipped: { bg: 'rgba(0, 0, 0, 0.08)', fg: 'rgba(0, 0, 0, 0.78)', label: 'Skipped' },
  cancelled: { bg: 'rgba(199, 90, 60, 0.28)', fg: '#6b0000', label: 'Cancelled' },
};

/**
 * GET /app/team/recurring/:ruleId
 *
 * 404 when the ruleId isn't in this org. The detail page surfaces
 * the upcoming entries + a few recent ones + the operator actions.
 */
appTeamRecurringDetail.get('/', async (c) => {
  const user = c.get('user');
  if (!user) return c.redirect('/app');
  const { orgs } = await loadUserOrgs(c, user);
  const activeOrg = orgs.find((o) => o.isActive) ?? orgs[0];
  if (!activeOrg) return c.redirect('/app');
  const trial = await getTrialState(c, activeOrg.id);

  const ruleId = c.req.param('ruleId');
  if (!ruleId) return c.text('Not found', 404);

  const db = getDb(c.env.DB);
  const detail = await getRecurringSeriesDetail(db, activeOrg.id, ruleId);
  if (!detail) return c.text('Not found', 404);

  // Look up building + crew names.
  const buildingRow = await db
    .select({ name: schema.buildings.name })
    .from(schema.buildings)
    .where(and(
      eq(schema.buildings.orgId, activeOrg.id),
      eq(schema.buildings.id, detail.buildingId),
    ))
    .limit(1);
  const crewRow = await db
    .select({ name: schema.user.name })
    .from(schema.user)
    .where(eq(schema.user.id, detail.crewUserId))
    .limit(1);
  const buildingName = buildingRow[0]?.name ?? '(missing building)';
  const crewName = crewRow[0]?.name ?? '(missing crew)';

  const upcomingRows = detail.upcomingEntries.length === 0
    ? `<tr><td colspan="4" style="padding:12px;text-align:center;color:#6a607a;">No future entries.</td></tr>`
    : detail.upcomingEntries.map((e) => {
        const badge = STATUS_BADGE[e.status] ?? STATUS_BADGE.scheduled!;
        return `<tr style="border-bottom:1px solid rgba(36,21,56,0.06);">
          <td style="padding:8px 12px;color:#4a4458;font-size:13px;">${fmtDateUtc(e.startAt)}</td>
          <td style="padding:8px 12px;color:#4a4458;font-size:13px;">${fmtDateUtc(e.endAt)}</td>
          <td style="padding:8px 12px;"><span class="status-pill" style="background:${badge.bg};color:${badge.fg};padding:2px 8px;border-radius:999px;font-size:11px;font-weight:600;letter-spacing:0.04em;text-transform:uppercase;">${escape(badge.label)}</span></td>
          <td style="padding:8px 12px;text-align:right;"><a class="btn-ghost btn-sm" href="/app/schedule?entry=${escapeAttr(e.id)}" style="text-decoration:none;">Open</a></td>
        </tr>`;
      }).join('');

  const recentRows = detail.recentEntries.map((e) => {
    const badge = STATUS_BADGE[e.status] ?? STATUS_BADGE.scheduled!;
    return `<tr style="border-bottom:1px solid rgba(36,21,56,0.06);">
      <td style="padding:8px 12px;color:#4a4458;font-size:13px;">${fmtDateUtc(e.startAt)}</td>
      <td style="padding:8px 12px;"><span class="status-pill" style="background:${badge.bg};color:${badge.fg};padding:2px 8px;border-radius:999px;font-size:11px;font-weight:600;letter-spacing:0.04em;text-transform:uppercase;">${escape(badge.label)}</span></td>
      <td style="padding:8px 12px;text-align:right;"><a class="btn-ghost btn-sm" href="/app/schedule?entry=${escapeAttr(e.id)}" style="text-decoration:none;">Open</a></td>
    </tr>`;
  }).join('');

  const body = `
    <div style="max-width:880px;">
      <a href="/app/team/recurring" style="color:#4a4458;text-decoration:none;font-size:13px;">← All recurring schedules</a>
      <h1 style="margin:8px 0 16px;font-size:24px;font-weight:600;">${escape(buildingName)} · ${escape(crewName)}</h1>

      <div class="cream-card-sm" style="margin-bottom:16px;display:grid;grid-template-columns:repeat(auto-fit, minmax(140px, 1fr));gap:12px;">
        <div><div class="meta-label">Days</div><div style="font-weight:600;">${escape(fmtDays(detail.daysOfWeek))}</div></div>
        <div><div class="meta-label">Entries</div><div style="font-weight:600;">${detail.activeEntryCount} <span style="color:rgba(36,21,56,0.72);font-weight:400;">/ ${detail.entryCount} total</span></div></div>
        <div><div class="meta-label">First</div><div style="font-size:13px;">${fmtDateUtc(detail.firstStartAt)}</div></div>
        <div><div class="meta-label">Horizon</div><div style="font-size:13px;">${fmtDateUtc(detail.lastStartAt)}</div></div>
        <div><div class="meta-label">Next</div><div style="font-size:13px;">${fmtDateUtc(detail.nextStartAt)}</div></div>
      </div>

      <div class="cream-card-sm" style="margin-bottom:16px;display:flex;gap:8px;align-items:center;">
        <button type="button" class="btn-cta" id="extend-btn" data-rule-id="${escapeAttr(ruleId)}">Extend by 4 weeks</button>
        <button type="button" class="btn-ghost-danger" id="cancel-btn" data-rule-id="${escapeAttr(ruleId)}" style="color:#a32a2a;border-color:#a32a2a;">Cancel all future</button>
        <span id="action-status" style="margin-left:8px;color:#4a4458;font-size:13px;"></span>
      </div>

      <div class="cream-card" style="margin-bottom:16px;">
        <h2 style="margin:0 0 12px;font-size:16px;font-weight:600;">Upcoming (next 30 days)</h2>
        <table style="width:100%;border-collapse:collapse;">
          <thead>
            <tr style="text-align:left;border-bottom:1px solid #e7e1ec;">
              <th style="padding:8px 12px;font-size:11px;letter-spacing:0.04em;text-transform:uppercase;color:#6a607a;">Start</th>
              <th style="padding:8px 12px;font-size:11px;letter-spacing:0.04em;text-transform:uppercase;color:#6a607a;">End</th>
              <th style="padding:8px 12px;font-size:11px;letter-spacing:0.04em;text-transform:uppercase;color:#6a607a;">Status</th>
              <th style="padding:8px 12px;"></th>
            </tr>
          </thead>
          <tbody>${upcomingRows}</tbody>
        </table>
      </div>

      <div class="cream-card">
        <h2 style="margin:0 0 12px;font-size:16px;font-weight:600;">Recent (last 10)</h2>
        <table style="width:100%;border-collapse:collapse;">
          <thead>
            <tr style="text-align:left;border-bottom:1px solid #e7e1ec;">
              <th style="padding:8px 12px;font-size:11px;letter-spacing:0.04em;text-transform:uppercase;color:#6a607a;">Start</th>
              <th style="padding:8px 12px;font-size:11px;letter-spacing:0.04em;text-transform:uppercase;color:#6a607a;">Status</th>
              <th style="padding:8px 12px;"></th>
            </tr>
          </thead>
          <tbody>${recentRows || `<tr><td colspan="3" style="padding:12px;text-align:center;color:#6a607a;">No entries.</td></tr>`}</tbody>
        </table>
      </div>
    </div>

    <style>
      .meta-label { font-size: 11px; letter-spacing: 0.04em; text-transform: uppercase; color: #6a607a; margin-bottom: 4px; }
      .btn-ghost-danger { padding: 8px 14px; border: 1px solid #c8c1d6; border-radius: 8px; font-size: 13px; background: #ffffff; cursor: pointer; }
      .btn-ghost-danger:hover { background: rgba(199, 90, 60, 0.06); }
      .btn-cta[disabled], .btn-ghost-danger[disabled] { opacity: 0.5; cursor: not-allowed; }
    </style>

    <script>
      (function () {
        // Extend button — POST /api/recurring-rules/:ruleId/extend
        var extendBtn = document.getElementById('extend-btn');
        var cancelBtn = document.getElementById('cancel-btn');
        var status = document.getElementById('action-status');
        function setStatus(msg, kind) {
          if (!status) return;
          status.textContent = msg;
          status.style.color = kind === 'error' ? '#a32a2a' : (kind === 'success' ? '#1f5a2a' : '#4a4458');
        }
        if (extendBtn) {
          extendBtn.addEventListener('click', function () {
            var ruleId = extendBtn.getAttribute('data-rule-id');
            extendBtn.disabled = true;
            cancelBtn.disabled = true;
            setStatus('Materializing next 4 weeks…', 'info');
            fetch('/api/recurring-rules/' + encodeURIComponent(ruleId) + '/extend', {
              method: 'POST', credentials: 'include',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ weeks: 4 })
            }).then(function (r) { return r.json().then(function (j) { return { ok: r.ok, status: r.status, body: j }; }); })
              .then(function (res) {
                extendBtn.disabled = false;
                cancelBtn.disabled = false;
                if (res.ok && res.body && res.body.ok) {
                  setStatus('Added ' + res.body.count + ' entries. Reloading…', 'success');
                  setTimeout(function () { window.location.reload(); }, 600);
                } else {
                  setStatus((res.body && (res.body.message || res.body.error)) || 'Extend failed (' + res.status + ')', 'error');
                }
              })
              .catch(function () {
                extendBtn.disabled = false;
                cancelBtn.disabled = false;
                setStatus('Network error', 'error');
              });
          });
        }
        if (cancelBtn) {
          cancelBtn.addEventListener('click', function () {
            var ruleId = cancelBtn.getAttribute('data-rule-id');
            if (!confirm('Cancel every future entry in this series? Past entries are kept.')) return;
            extendBtn.disabled = true;
            cancelBtn.disabled = true;
            setStatus('Cancelling future entries…', 'info');
            fetch('/api/schedule/series/' + encodeURIComponent(ruleId), {
              method: 'DELETE', credentials: 'include',
              headers: { Accept: 'application/json' },
            }).then(function (r) { return r.json().then(function (j) { return { ok: r.ok, status: r.status, body: j }; }); })
              .then(function (res) {
                extendBtn.disabled = false;
                cancelBtn.disabled = false;
                if (res.ok && res.body && res.body.ok) {
                  setStatus('Cancelled ' + (res.body.cancelled || 0) + ' entries. Reloading…', 'success');
                  setTimeout(function () { window.location.reload(); }, 600);
                } else {
                  setStatus((res.body && (res.body.message || res.body.error)) || 'Cancel failed (' + res.status + ')', 'error');
                }
              })
              .catch(function () {
                extendBtn.disabled = false;
                cancelBtn.disabled = false;
                setStatus('Network error', 'error');
              });
          });
        }
      })();
    </script>
  `;

  return c.html(
    renderShell({
      title: `${buildingName} recurring · ${activeOrg.name}`,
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

export default appTeamRecurringDetail;