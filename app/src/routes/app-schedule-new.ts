/**
 * /app/team/schedule/new — Create a new schedule entry.
 *
 * One-off OR recurring. For recurring, the office picks days of the
 * week + a number of weeks (1–8); the API materializes N rows
 * sharing a `recurringRuleId`.
 *
 * Mounted at /app/team/schedule/new (the people surface) since
 * NAV-RESTRUCTURE PR 4 (2026-08-11). Legacy /app/schedule/new
 * requests 301 to the new path (see src/index.ts:333).
 *
 * Server-rendered. Submits via fetch to /api/schedule/entries.
 */
import { Hono } from 'hono';
import { and, eq } from 'drizzle-orm';
import { getDb } from '../db/client';
import { createAuth } from '../lib/auth';
import * as schema from '../db/schema';
import type { Env } from '../lib/env';
import { loadUserOrgs, getTrialState } from '../lib/auth-middleware';
import { escape, renderShell, APP_TOPNAV, type SessionUser, type OrgSummary } from '../lib/page';

const appScheduleNew = new Hono<{
  Bindings: Env;
  Variables: { user: SessionUser | null };
}>();

appScheduleNew.use('*', async (c, next) => {
  try {
    const ba = createAuth(c.env);
    const session = await ba.api.getSession({ headers: c.req.raw.headers });
    c.set('user', (session?.user as SessionUser) ?? null);
  } catch {
    c.set('user', null);
  }
  await next();
});

const DAY_LABELS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

function escapeAttr(s: string): string {
  return s.replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function defaultStartAtIso(): string {
  // Tomorrow at 09:00 UTC, formatted as `YYYY-MM-DDTHH:MM` for the
  // <input type="datetime-local"> default. The form converts back
  // to epoch ms on submit.
  const d = new Date();
  d.setUTCDate(d.getUTCDate() + 1);
  d.setUTCHours(9, 0, 0, 0);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}T${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`;
}

function defaultEndAtIso(startIso: string): string {
  const d = new Date(startIso + ':00Z');
  d.setUTCHours(d.getUTCHours() + 2);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}T${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`;
}

appScheduleNew.get('/new', async (c) => {
  const user = c.get('user');
  if (!user) return c.redirect('/');
  const { orgs } = await loadUserOrgs(c, user);
  const activeOrg = orgs.find((o) => o.isActive) ?? orgs[0];
  if (!activeOrg) return c.redirect('/');
  const org = { id: activeOrg.id, name: activeOrg.name, role: activeOrg.role };
  const trial = await getTrialState(c, org.id);

  const db = getDb(c.env.DB);
  const buildingRows = await db
    .select({ id: schema.buildings.id, name: schema.buildings.name })
    .from(schema.buildings)
    .where(eq(schema.buildings.orgId, org.id))
    .orderBy(schema.buildings.name);
  const crewRows = await db
    .select({ id: schema.user.id, name: schema.user.name })
    .from(schema.members)
    .innerJoin(schema.user, eq(schema.members.userId, schema.user.id))
    .where(and(eq(schema.members.orgId, org.id), eq(schema.members.type, 'crew')))
    .orderBy(schema.user.name);

  const startDefault = defaultStartAtIso();
  const endDefault = defaultEndAtIso(startDefault);

  const buildingOptions = buildingRows.length === 0
    ? `<option disabled>No buildings — add one first</option>`
    : buildingRows.map((b) => `<option value="${escapeAttr(b.id)}">${escape(b.name)}</option>`).join('');
  const crewOptions = crewRows.length === 0
    ? `<option disabled>No crew members — invite one first</option>`
    : crewRows.map((m) => `<option value="${escapeAttr(m.id)}">${escape(m.name)}</option>`).join('');
  const dayCheckboxes = DAY_LABELS.map(
    (label, i) => `<label class="day-pill"><input type="checkbox" name="daysOfWeek" value="${i}" ${i === 1 || i === 3 || i === 5 ? 'checked' : ''}/>${label}</label>`
  ).join('');

  const body = `
    <div class="shell schedule-new-shell">
      <div class="page-head" style="margin-bottom:16px;">
        <div>
          <span class="eyebrow">Schedule</span>
          <h1 style="margin-top:8px;">New entry</h1>
        </div>
        <div class="action-bar">
          <a class="btn btn-ghost" href="/app/team/schedule">‹ Back to week</a>
        </div>
      </div>

      <form id="schedule-new-form" class="cream-card" style="padding:32px;max-width:640px;">
        <div class="form-field">
          <label class="form-label" for="building">Building</label>
          <select id="building" name="buildingId" required>${buildingOptions}</select>
        </div>

        <div class="form-field">
          <label class="form-label" for="crew">Crew member</label>
          <select id="crew" name="crewUserId" required>${crewOptions}</select>
        </div>

        <div class="form-row">
          <div class="form-field">
            <label class="form-label" for="start">Start</label>
            <input id="start" name="startAt" type="datetime-local" value="${escape(startDefault)}" required />
          </div>
          <div class="form-field">
            <label class="form-label" for="end">End</label>
            <input id="end" name="endAt" type="datetime-local" value="${escape(endDefault)}" required />
          </div>
        </div>

        <div class="form-field">
          <label class="form-label" for="notes">Notes (optional)</label>
          <textarea id="notes" name="notes" rows="2" maxlength="2000" placeholder="What should the crew know?"></textarea>
        </div>

        <hr class="form-rule" />

        <div class="form-field">
          <label class="form-label form-label-toggle">
            <input id="recurring-toggle" type="checkbox" name="recurring" value="1" />
            <span>Make this repeat</span>
          </label>
        </div>

        <div id="recurrence-fields" class="recurrence-fields" hidden>
          <div class="form-field">
            <label class="form-label">Repeat on</label>
            <div class="day-pills">${dayCheckboxes}</div>
          </div>
          <div class="form-field">
            <label class="form-label" for="weeks">Number of weeks</label>
            <input id="weeks" name="weeks" type="number" min="1" max="8" value="4" />
            <p class="muted" style="font-size:12px;margin:6px 0 0;">Materializes one entry per matching day for the next N weeks (max 8).</p>
          </div>
        </div>

        <div id="form-status" class="form-status" hidden></div>

        <div class="form-actions">
          <a class="btn btn-ghost" href="/app/team/schedule">Cancel</a>
          <button class="btn btn-primary" type="submit" id="submit-btn">Create entry</button>
        </div>
      </form>
    </div>

    <style>
      .schedule-new-shell { max-width: 720px; margin: 0 auto; }
      /* Form layout (v0.12): uses the global .form-input /
         .form-textarea / .form-select system from page.ts. Inputs
         without the new class fall back to the pill + glassy look
         via this scoped override. New code should add the class. */
      .form-field { display: flex; flex-direction: column; gap: 6px; margin-bottom: 18px; }
      .form-row { display: flex; gap: 16px; }
      .form-row .form-field { flex: 1; }
      .form-label { font-size: 13px; font-weight: 500; color: var(--ink); letter-spacing: 0.02em; }
      .form-label-toggle { flex-direction: row; align-items: center; gap: 8px; font-size: 15px; font-weight: 500; cursor: pointer; }
      .form-rule { border: 0; border-top: 1px solid rgba(0, 0, 0, 0.1); margin: 24px 0; }
      .recurrence-fields { padding: 8px 0 4px; }
      .day-pills { display: flex; gap: 6px; flex-wrap: wrap; }
      .day-pill {
        display: inline-flex; align-items: center; gap: 6px;
        padding: 8px 14px;
        background: rgba(255, 255, 255, 0.7);
        border: 1px solid rgba(0, 0, 0, 0.12);
        border-radius: 999px;
        font-size: 14px;
        cursor: pointer;
        user-select: none;
      }
      .day-pill input { accent-color: var(--primary); }
      .day-pill:has(input:checked) {
        background: rgba(102, 51, 153, 0.18);
        border-color: var(--primary);
        color: #4F2670;
        font-weight: 500;
      }
      .form-status {
        margin: 12px 0; padding: 10px 14px;
        border-radius: 8px;
        font-size: 14px;
      }
      .form-status.success { background: rgba(107, 158, 110, 0.18); color: #2f5d33; }
      .form-status.error { background: rgba(199, 90, 60, 0.18); color: #6b2a18; }
      .form-actions { display: flex; gap: 12px; justify-content: flex-end; margin-top: 24px; }
      /* a11y:Pass 11 (2026-08-13) — schedule-new uses unstyled
         <select> + <input type="datetime-local"> + <input
         type="number"> + <input type="checkbox"> directly (the
         older pages predate the .form-input / .form-select
         class system in page.ts). The custom check swept these
         as 9 too-small: 2 selects at 284×19, 2 datetime-local
         inputs at 211×21, 1 recurring checkbox at 13×13, plus
         4 labels that are exempt (handled by the Commit 4
         filter). Pin a min-height of 32px on every form control
         here so the mobile tap-target is on the right side of
         WCAG 2.5.8 AA (24×24). The controls keep the native
         browser chrome (chevron, calendar icon, spinner) so
         the user-visible affordances don't change. */
      .form-field select,
      .form-field input[type="datetime-local"],
      .form-field input[type="date"],
      .form-field input[type="time"],
      .form-field input[type="number"],
      .form-field input[type="text"] {
        min-height: 32px;
        padding: 6px 10px;
        font-size: 15px;
        border: 1px solid rgba(0, 0, 0, 0.15);
        border-radius: 8px;
        background: rgba(255, 255, 255, 0.95);
        color: var(--ink);
        font-family: inherit;
      }
      .form-field input[type="checkbox"] {
        width: 18px;
        height: 18px;
        accent-color: var(--primary);
        /* The 18×18 visual sits inside a 24×24 clickable area
           (the parent <label> is the actual tap target — its
           18px font + 8px gap is the same min-height: 24px
           floor every other control has). The label has its
           own hover state via .form-label-toggle below. */
      }
      .form-field input[type="datetime-local"] { padding: 6px 8px; }
      .form-field select { padding-right: 32px; }
      /* The form-label-toggle wraps a checkbox + label in a row;
         ensure the row itself is ≥ 32px tall (the checkbox +
         label natural height is sub-24px on the 15px font). */
      .form-label-toggle { min-height: 32px; }
    </style>

    <script>
      (function () {
        var form = document.getElementById('schedule-new-form');
        var toggle = document.getElementById('recurring-toggle');
        var recFields = document.getElementById('recurrence-fields');
        var status = document.getElementById('form-status');
        var submit = document.getElementById('submit-btn');

        toggle.addEventListener('change', function () {
          recFields.hidden = !toggle.checked;
        });

        function showStatus(msg, kind) {
          status.hidden = false;
          status.className = 'form-status ' + (kind || '');
          status.textContent = msg;
        }

        function toEpochMs(localIso) {
          // datetime-local "YYYY-MM-DDTHH:MM" → epoch ms (interpreted as UTC).
          if (!localIso) return null;
          var ms = Date.parse(localIso + ':00Z');
          return Number.isFinite(ms) ? ms : null;
        }

        form.addEventListener('submit', async function (e) {
          e.preventDefault();
          submit.disabled = true;
          var oldText = submit.textContent;
          submit.textContent = 'Creating…';
          status.hidden = true;

          var startMs = toEpochMs(form.startAt.value);
          var endMs = toEpochMs(form.endAt.value);
          if (!startMs || !endMs) {
            showStatus('Start and end are required.', 'error');
            submit.disabled = false; submit.textContent = oldText; return;
          }
          if (endMs <= startMs) {
            showStatus('End must be after start.', 'error');
            submit.disabled = false; submit.textContent = oldText; return;
          }

          var body = {
            buildingId: form.buildingId.value,
            crewUserId: form.crewUserId.value,
            startAt: startMs,
            endAt: endMs,
            notes: form.notes.value.trim() || null
          };
          if (toggle.checked) {
            var days = Array.from(form.querySelectorAll('input[name="daysOfWeek"]:checked')).map(function (i) { return Number(i.value); });
            if (days.length === 0) {
              showStatus('Pick at least one day for the recurring schedule.', 'error');
              submit.disabled = false; submit.textContent = oldText; return;
            }
            var weeks = Number(form.weeks.value);
            if (!Number.isFinite(weeks) || weeks < 1 || weeks > 8) {
              showStatus('Weeks must be 1–8.', 'error');
              submit.disabled = false; submit.textContent = oldText; return;
            }
            body.recurrence = { daysOfWeek: days, weeks: weeks };
          }

          try {
            var res = await fetch('/api/schedule/entries', {
              method: 'POST', credentials: 'include',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify(body)
            });
            var data = await res.json().catch(function () { return {}; });
            if (res.ok) {
              var msg = body.recurrence
                ? 'Created ' + (data.entryCount || 'several') + ' entries. Redirecting…'
                : 'Entry created. Redirecting…';
              showStatus(msg, 'success');
              setTimeout(function () { window.location.href = '/app/team/schedule'; }, 600);
            } else {
              showStatus(data.message || data.error || 'Failed to create entry.', 'error');
              submit.disabled = false; submit.textContent = oldText;
            }
          } catch (err) {
            showStatus('Network error.', 'error');
            submit.disabled = false; submit.textContent = oldText;
          }
        });
      })();
    </script>
  `;

  return c.html(
    renderShell({
      title: `New schedule entry · ${org.name}`,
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

export default appScheduleNew;
