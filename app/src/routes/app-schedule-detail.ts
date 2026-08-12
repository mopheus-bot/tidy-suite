/**
 * /app/team/schedule/:id — Edit a single schedule entry, or manage
 * its recurring series if it's part of one.
 *
 * Mounted at /app/team/schedule/:id (the people surface) since
 * NAV-RESTRUCTURE PR 4 (2026-08-11). Legacy /app/schedule/:id
 * requests 301 to the new path (see src/index.ts:334).
 *
 * Server-rendered. Reads the entry, renders an edit form, supports:
 *   - One-off update (PATCH /api/schedule/entries/:id)
 *   - Cancel one entry (DELETE /api/schedule/entries/:id)
 *   - Cancel the whole series (DELETE /api/schedule/series/:ruleId)
 *     — visible if the entry is part of a recurring series.
 */
import { Hono } from 'hono';
import { and, eq } from 'drizzle-orm';
import { getDb } from '../db/client';
import { createAuth } from '../lib/auth';
import * as schema from '../db/schema';
import type { Env } from '../lib/env';
import { loadUserOrgs, getTrialState } from '../lib/auth-middleware';
import { escape, renderShell, APP_TOPNAV, type SessionUser, type OrgSummary } from '../lib/page';

const appScheduleDetail = new Hono<{
  Bindings: Env;
  Variables: { user: SessionUser | null };
}>();

appScheduleDetail.use('*', async (c, next) => {
  try {
    const ba = createAuth(c.env);
    const session = await ba.api.getSession({ headers: c.req.raw.headers });
    c.set('user', (session?.user as SessionUser) ?? null);
  } catch {
    c.set('user', null);
  }
  await next();
});

const STATUS_OPTIONS = ['scheduled', 'in_progress', 'completed', 'skipped', 'cancelled'] as const;

function escapeAttr(s: string): string {
  return s.replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function toDatetimeLocal(ms: number): string {
  const d = new Date(ms);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}T${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`;
}

appScheduleDetail.get('/:id', async (c) => {
  const user = c.get('user');
  if (!user) return c.redirect('/');
  const id = c.req.param('id');
  if (!id) return c.redirect('/app/team/schedule');

  const { orgs } = await loadUserOrgs(c, user);
  const activeOrg = orgs.find((o) => o.isActive) ?? orgs[0];
  if (!activeOrg) return c.redirect('/');
  const org = { id: activeOrg.id, name: activeOrg.name, role: activeOrg.role };
  const trial = await getTrialState(c, org.id);

  const db = getDb(c.env.DB);
  const rows = await db
    .select({
      e: schema.scheduleEntries,
      b: schema.buildings,
      u: schema.user,
    })
    .from(schema.scheduleEntries)
    .innerJoin(schema.buildings, eq(schema.scheduleEntries.buildingId, schema.buildings.id))
    .innerJoin(schema.user, eq(schema.scheduleEntries.crewUserId, schema.user.id))
    .where(and(eq(schema.scheduleEntries.orgId, org.id), eq(schema.scheduleEntries.id, id)))
    .limit(1);
  if (rows.length === 0) {
    return c.html(
      renderShell({
        title: 'Entry not found',
        body: `
          <div class="shell" style="max-width:720px;margin:0 auto;">
            <div class="page-head"><h1>Entry not found</h1></div>
            <p class="muted">This schedule entry doesn't exist or belongs to a different org.</p>
            <a class="btn btn-ghost" href="/app/team/schedule">← Back to schedule</a>
          </div>
        `,
        env: 'signed-in',
        user,
        topnav: APP_TOPNAV,
        currentPath: c.req.path,
        orgs,
        trial,
      }),
      404,
      { 'Cache-Control': 'no-store' }
    );
  }

  const r = rows[0]!;
  const startMs = r.e.startAt instanceof Date ? r.e.startAt.getTime() : Number(r.e.startAt);
  const endMs = r.e.endAt instanceof Date ? r.e.endAt.getTime() : Number(r.e.endAt);

  const statusOptions = STATUS_OPTIONS.map(
    (s) => `<option value="${s}" ${r.e.status === s ? 'selected' : ''}>${s.replace('_', ' ')}</option>`
  ).join('');

  const seriesTools = r.e.recurringRuleId
    ? `
      <div class="cream-card" style="margin-top:16px;padding:20px;">
        <h3 style="margin:0 0 8px;font-size:16px;">Recurring series</h3>
        <p class="muted" style="margin:0 0 12px;font-size:14px;">This entry is part of a recurring schedule. Changes to this single entry don't affect the series. Use the buttons below to manage the whole series.</p>
        <div style="display:flex;gap:8px;flex-wrap:wrap;">
          <button class="btn btn-ghost" id="cancel-series" type="button" style="color:var(--danger);">Cancel whole series</button>
        </div>
      </div>
    `
    : '';

  const body = `
    <div class="shell schedule-detail-shell">
      <div class="page-head" style="margin-bottom:16px;">
        <div>
          <span class="eyebrow">Schedule</span>
          <h1 style="margin-top:8px;">${escape(r.b.name)}</h1>
          <p class="muted" style="margin:4px 0 0;">${escape(r.u.name)} · ${escape(toDatetimeLocal(startMs))} → ${escape(toDatetimeLocal(endMs))}</p>
        </div>
        <div class="action-bar">
          <a class="btn btn-ghost" href="/app/team/schedule">‹ Back to week</a>
        </div>
      </div>

      <form id="entry-form" class="cream-card" style="padding:32px;max-width:640px;">
        <div class="form-row">
          <div class="form-field">
            <label class="form-label" for="start">Start</label>
            <input id="start" name="startAt" type="datetime-local" value="${escape(toDatetimeLocal(startMs))}" required />
          </div>
          <div class="form-field">
            <label class="form-label" for="end">End</label>
            <input id="end" name="endAt" type="datetime-local" value="${escape(toDatetimeLocal(endMs))}" required />
          </div>
        </div>

        <div class="form-field">
          <label class="form-label" for="status">Status</label>
          <select id="status" name="status">${statusOptions}</select>
        </div>

        <div class="form-field">
          <label class="form-label" for="notes">Notes</label>
          <textarea id="notes" name="notes" rows="3" maxlength="2000">${escape(r.e.notes ?? '')}</textarea>
        </div>

        <div id="form-status" class="form-status" hidden></div>

        <div class="form-actions">
          <button class="btn btn-ghost" id="cancel-entry" type="button" style="color:var(--danger);">Cancel this entry</button>
          <div style="flex:1;"></div>
          <a class="btn btn-ghost" href="/app/team/schedule">Done</a>
          <button class="btn-amber" type="submit" id="save-btn">Save changes</button>
        </div>
      </form>

      ${seriesTools}
    </div>

    <style>
      .schedule-detail-shell { max-width: 720px; margin: 0 auto; }
      .form-field { display: flex; flex-direction: column; gap: 6px; margin-bottom: 18px; }
      .form-row { display: flex; gap: 16px; }
      .form-row .form-field { flex: 1; }
      .form-label { font-size: 13px; font-weight: 500; color: var(--ink); letter-spacing: 0.02em; }
      .form-field input, .form-field select, .form-field textarea {
        background: rgba(255, 255, 255, 0.7);
        border: 1px solid rgba(0, 0, 0, 0.15);
        border-radius: 8px;
        padding: 10px 14px;
        color: var(--ink);
        font-family: inherit; font-size: 15px;
        outline: none;
      }
      .form-field input:focus, .form-field select:focus, .form-field textarea:focus {
        border-color: var(--primary);
        background: rgba(255, 255, 255, 0.9);
      }
      .form-status { margin: 12px 0; padding: 10px 14px; border-radius: 8px; font-size: 14px; }
      .form-status.success { background: rgba(107, 158, 110, 0.18); color: #2f5d33; }
      .form-status.error { background: rgba(199, 90, 60, 0.18); color: #6b2a18; }
      .form-actions { display: flex; gap: 12px; align-items: center; margin-top: 24px; }
    </style>

    <script>
      (function () {
        var entryId = ${JSON.stringify(id)};
        var seriesId = ${JSON.stringify(r.e.recurringRuleId)};
        var form = document.getElementById('entry-form');
        var status = document.getElementById('form-status');
        var saveBtn = document.getElementById('save-btn');
        var cancelBtn = document.getElementById('cancel-entry');
        var cancelSeries = document.getElementById('cancel-series');

        function showStatus(msg, kind) {
          status.hidden = false;
          status.className = 'form-status ' + (kind || '');
          status.textContent = msg;
        }

        function toEpochMs(localIso) {
          if (!localIso) return null;
          var ms = Date.parse(localIso + ':00Z');
          return Number.isFinite(ms) ? ms : null;
        }

        form.addEventListener('submit', async function (e) {
          e.preventDefault();
          saveBtn.disabled = true;
          var oldText = saveBtn.textContent;
          saveBtn.textContent = 'Saving…';
          status.hidden = true;

          var startMs = toEpochMs(form.startAt.value);
          var endMs = toEpochMs(form.endAt.value);
          if (!startMs || !endMs || endMs <= startMs) {
            showStatus('Start and end are required, end must be after start.', 'error');
            saveBtn.disabled = false; saveBtn.textContent = oldText; return;
          }

          try {
            var res = await fetch('/api/schedule/entries/' + entryId, {
              method: 'PATCH', credentials: 'include',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({
                startAt: startMs, endAt: endMs,
                status: form.status.value,
                notes: form.notes.value.trim() || null
              })
            });
            var data = await res.json().catch(function () { return {}; });
            if (res.ok) {
              showStatus('Saved ✓', 'success');
              saveBtn.disabled = false; saveBtn.textContent = oldText;
            } else {
              showStatus(data.message || data.error || 'Failed to save.', 'error');
              saveBtn.disabled = false; saveBtn.textContent = oldText;
            }
          } catch (err) {
            showStatus('Network error.', 'error');
            saveBtn.disabled = false; saveBtn.textContent = oldText;
          }
        });

        cancelBtn.addEventListener('click', async function () {
          if (!confirm('Cancel this entry? It stays in the audit trail but is marked cancelled.')) return;
          cancelBtn.disabled = true;
          try {
            var res = await fetch('/api/schedule/entries/' + entryId, {
              method: 'DELETE', credentials: 'include', headers: { 'content-type': 'application/json' }
            });
            if (res.ok) {
              showStatus('Entry cancelled.', 'success');
              setTimeout(function () { window.location.href = '/app/team/schedule'; }, 600);
            } else {
              var data = await res.json().catch(function () { return {}; });
              showStatus(data.message || 'Failed to cancel.', 'error');
              cancelBtn.disabled = false;
            }
          } catch (err) {
            showStatus('Network error.', 'error');
            cancelBtn.disabled = false;
          }
        });

        if (cancelSeries) {
          cancelSeries.addEventListener('click', async function () {
            if (!confirm('Cancel the whole series? All future occurrences will be marked cancelled. This cannot be undone.')) return;
            cancelSeries.disabled = true;
            try {
              var res = await fetch('/api/schedule/series/' + seriesId, {
                method: 'DELETE', credentials: 'include', headers: { 'content-type': 'application/json' }
              });
              if (res.ok) {
                showStatus('Series cancelled.', 'success');
                setTimeout(function () { window.location.href = '/app/team/schedule'; }, 600);
              } else {
                var data = await res.json().catch(function () { return {}; });
                showStatus(data.message || 'Failed to cancel series.', 'error');
                cancelSeries.disabled = false;
              }
            } catch (err) {
              showStatus('Network error.', 'error');
              cancelSeries.disabled = false;
            }
          });
        }
      })();
    </script>
  `;

  return c.html(
    renderShell({
      title: `${r.b.name} · ${r.u.name} · Schedule`,
      body,
      env: 'signed-in',
      user,
      topnav: APP_TOPNAV,
      currentPath: c.req.path,
      orgs,
      trial,
    }),
    200,
    { 'Cache-Control': 'no-store' }
  );
});

export default appScheduleDetail;
