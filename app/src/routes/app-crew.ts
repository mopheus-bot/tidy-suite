/**
 * /app/crew — Crew landing page (M3, archive/V2-M3-SCHEDULING-TIMEKEEPING.md).
 *
 * The page the magic-link callback redirects to. Shows today's
 * scheduled jobs for the signed-in crew member. Sticky "Clock in"
 * button at the bottom is the entry point for Task 5 (clock-in
 * flow); for Task 4 it's a UI shell with a placeholder.
 *
 * Auth model:
 *   - User must be signed in (any way — magic link or password).
 *   - User must have a `member` row in the active org with
 *     `type = 'crew'`. Office users with no crew membership in
 *     the active org are bounced to /app/crew/sign-in.
 *
 * Mobile-first: the whole page is designed phone-first. Desktop
 * shows it centered in a 480px column. Bottom nav for the 3 main
 * crew pages.
 */
import { Hono } from 'hono';
import { and, asc, eq, gte, isNull, lte } from 'drizzle-orm';
import { getDb } from '../db/client';
import { createAuth } from '../lib/auth';
import * as schema from '../db/schema';
import type { Env } from '../lib/env';
import { loadUserOrgs } from '../lib/auth-middleware';
import { escape, renderShell, type SessionUser, type OrgSummary } from '../lib/page';
// v2 M3.5 Task #8 (2026-08-20) — Crew photos + expandable card +
// offline detector helpers. The 3 page behaviors (per-card photos
// section, expandable entry details, navigator.onLine-aware fetch
// wrapper) all live in lib/crew-photos.ts so app-crew.ts doesn't
// grow past the ~1050-line mark. See v2-m3-5-crew-app.test.ts for
// the source-read lock-in coverage.
import {
  renderCrewPhotosSection,
  renderCrewPhotosStyles,
  buildCrewPhotosHandler,
  renderCrewCardExpanded,
  renderCrewExpandStyles,
  buildCrewExpandHandler,
  buildOfflineFetchWrapper,
} from '../lib/crew-photos';

const appCrew = new Hono<{
  Bindings: Env;
  Variables: { user: SessionUser | null };
}>();

appCrew.use('*', async (c, next) => {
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

function startOfDayUtc(ms: number): Date {
  const d = new Date(ms);
  d.setUTCHours(0, 0, 0, 0);
  return d;
}

function endOfDayUtc(ms: number): Date {
  const d = new Date(ms);
  d.setUTCHours(23, 59, 59, 999);
  return d;
}

function formatTime(ms: number): string {
  const d = new Date(ms);
  return `${d.getUTCHours().toString().padStart(2, '0')}:${d.getUTCMinutes().toString().padStart(2, '0')}`;
}

/** YYYY-MM-DD in UTC — the format the schedule/route API expects
 *  for the `date` query param. */
function formatDateUtc(ms: number): string {
  const d = new Date(ms);
  const y = d.getUTCFullYear();
  const mo = String(d.getUTCMonth() + 1).padStart(2, '0');
  const da = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${mo}-${da}`;
}

function escapeAttr(s: string): string {
  return s.replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

const STATUS_PILL: Record<string, { label: string; bg: string; fg: string }> = {
  scheduled: { label: 'Scheduled', bg: 'rgba(102, 51, 153, 0.18)', fg: '#a78bfa' },
  in_progress: { label: 'In progress', bg: 'rgba(232, 184, 71, 0.22)', fg: '#E8B847' },
  completed: { label: 'Completed', bg: 'rgba(107, 158, 110, 0.22)', fg: '#6B9E6E' },
  skipped: { label: 'Skipped', bg: 'rgba(139, 126, 112, 0.22)', fg: '#8B7E70' },
  cancelled: { label: 'Cancelled', bg: 'rgba(199, 90, 60, 0.18)', fg: '#C75A3C' },
};

/**
 * The bottom nav for crew pages. Today / Schedule / History / Me
 * (per the M3 spec §Q11). Renders as a fixed bar at the bottom of
 * the viewport on mobile (and as an inline row on desktop).
 */
function bottomNav(active: 'today' | 'schedule' | 'history' | 'me'): string {
  const items: Array<{ key: typeof active; label: string; href: string; icon: string }> = [
    { key: 'today', label: 'Today', href: '/app/crew', icon: '☀' },
    { key: 'schedule', label: 'Schedule', href: '/app/crew/schedule', icon: '◷' },
    { key: 'history', label: 'History', href: '/app/crew/history', icon: '◐' },
    { key: 'me', label: 'Me', href: '/app/crew/me', icon: '◉' },
  ];
  return `
    <nav class="crew-bottom-nav" aria-label="Crew navigation">
      ${items.map((item) => `
        <a class="crew-nav-item ${item.key === active ? 'is-active' : ''}" href="${escapeAttr(item.href)}">
          <span class="crew-nav-icon" aria-hidden="true">${item.icon}</span>
          <span class="crew-nav-label">${item.label}</span>
        </a>
      `).join('')}
    </nav>`;
}

// =============================================================================
// GET /app/crew — landing page
// =============================================================================

appCrew.get('/', async (c) => {
  const user = c.get('user');
  if (!user) return c.redirect('/app/crew/sign-in');

  const { orgs } = await loadUserOrgs(c, user);
  const activeOrg = orgs.find((o) => o.isActive) ?? orgs[0];
  if (!activeOrg) return c.redirect('/app/crew/sign-in');
  const org = { id: activeOrg.id, name: activeOrg.name, role: activeOrg.role };

  const db = getDb(c.env.DB);

  // Verify the user is a crew member of the active org. If not,
  // redirect to sign-in (the sign-in page will surface the issue
  // via the no-crew-membership silent 200).
  const crewMember = await db
    .select()
    .from(schema.members)
    .where(
      and(
        eq(schema.members.orgId, org.id),
        eq(schema.members.userId, user.id),
        eq(schema.members.type, 'crew')
      )
    )
    .limit(1);
  if (crewMember.length === 0) {
    return c.redirect('/app/crew/sign-in?next=/app/crew');
  }

  // Today's schedule entries — join the building + customer so the
  // card can surface the full address + customer name + geofence.
  const now = Date.now();
  const dayStart = startOfDayUtc(now);
  const dayEnd = endOfDayUtc(now);

  const entries = await db
    .select({
      e: schema.scheduleEntries,
      b: schema.buildings,
      c: schema.customers,
    })
    .from(schema.scheduleEntries)
    .innerJoin(schema.buildings, eq(schema.scheduleEntries.buildingId, schema.buildings.id))
    .leftJoin(schema.customers, eq(schema.buildings.customerId, schema.customers.id))
    .where(
      and(
        eq(schema.scheduleEntries.orgId, org.id),
        eq(schema.scheduleEntries.crewUserId, user.id),
        gte(schema.scheduleEntries.startAt, dayStart),
        lte(schema.scheduleEntries.startAt, dayEnd)
      )
    )
    .orderBy(asc(schema.scheduleEntries.startAt));

  // Open time entry (clocked in but not out) — for the sticky button.
  const openTime = await db
    .select()
    .from(schema.timeEntries)
    .where(
      and(
        eq(schema.timeEntries.orgId, org.id),
        eq(schema.timeEntries.userId, user.id),
        isNull(schema.timeEntries.clockOutAt)
      )
    )
    .limit(1);
  const isClockedIn = openTime.length > 0;
  const openTimeRow = openTime[0];

  // Render today's jobs as cards.
  const dayLabel = dayStart.toLocaleDateString('en-US', {
    weekday: 'long', month: 'long', day: 'numeric', timeZone: 'UTC',
  });

  const cards = entries.length === 0
    ? `
      <div class="crew-empty">
        <div class="crew-empty-icon" aria-hidden="true">✓</div>
        <h2 style="margin:0 0 8px;font-size:20px;">No jobs today</h2>
        <p class="muted" style="margin:0;">Enjoy the day off — or check <a href="/app/crew/schedule" style="color:var(--primary);">this week</a> for upcoming shifts.</p>
      </div>
    `
    : entries.map((row) => {
        const e = row.e;
        const startMs = e.startAt instanceof Date ? e.startAt.getTime() : Number(e.startAt);
        const endMs = e.endAt instanceof Date ? e.endAt.getTime() : Number(e.endAt);
        const pill = STATUS_PILL[e.status] ?? STATUS_PILL.scheduled!;
        // v2 M3.5 Task #8 (2026-08-20) — photos section lives inside
        // the today card so the crew can snap before/after from
        // the field without navigating into the popup. The same
        // /api/schedule/entries/:id/photos endpoints that the office
        // popup uses (no tier gate, just auth). Render is hidden
        // initially; the card-click handler toggles visibility via
        // the expand helper.
        const photosSection = renderCrewPhotosSection(e.id);
        const expanded = renderCrewCardExpanded({
          entryId: e.id,
          address: row.b.address ?? null,
          notes: e.notes ?? null,
          geofenceRadiusM: row.b.geofenceRadiusM ?? 0,
          customerName: row.c?.name ?? null,
        });
        return `
          <article class="crew-card" data-entry-id="${escapeAttr(e.id)}" data-status="${e.status}">
            <div class="crew-card-time">${escape(formatTime(startMs))} – ${escape(formatTime(endMs))}</div>
            <div class="crew-card-building">${escape(row.b.name)}</div>
            <div class="crew-card-address muted">${row.b.address ? escape(row.b.address) : 'Address not set'}</div>
            <div class="crew-card-pill" style="background:${pill.bg};color:${pill.fg};">${escape(pill.label)}</div>
            ${e.notes ? `<div class="crew-card-notes">${escape(e.notes)}</div>` : ''}
            <div class="crew-card-expand-hint">Tap card for details + photos</div>
            ${expanded}
            ${photosSection}
          </article>
        `;
      }).join('');

  // Sticky clock-in/clock-out button.
  // Task 5 wires the actual clock-in flow + GPS check. For Task 4
  // the button is a UI shell that shows the right state (clocked
  // in vs not) but clicking it is a no-op (with a "coming in
  // M3.5" toast).
  // (Task 5: now fully wired — geolocation + Haversine check
  // + outside-geofence error UX.)
  //
  // v2 M3.5 §1.7 Task #7 (2026-08-20) — Maps handoff: when there
  // are jobs today, we add a "Start route" button to the sticky
  // bar (above the clock button). The button fetches
  // /api/schedule/route?crewUserId=<user.id>&date=<today> and
  // opens the returned URL. The handler is the shared
  // crewStartRouteScript below. We render the bar in 2 states
  // — "has jobs" (clock button + route button) and "no jobs"
  // (clock button only or nothing).
  const todayIso = formatDateUtc(dayStart.getTime());
  const startRouteBtn = entries.length > 0
    ? `<button type="button" class="crew-sticky-btn crew-sticky-btn-route" id="start-route-btn" data-crew-user-id="${escapeAttr(user.id)}" data-date="${escapeAttr(todayIso)}">🗺️ Start route</button>`
    : '';
  const stickyButton = isClockedIn
    ? `
      <div class="crew-sticky" data-state="clocked-in">
        <div class="crew-sticky-status">
          <div class="crew-sticky-dot is-on"></div>
          <div>
            <div style="font-size:14px;font-weight:500;">Clocked in since ${formatTime(openTimeRow!.clockInAt instanceof Date ? openTimeRow!.clockInAt.getTime() : Number(openTimeRow!.clockInAt))}</div>
            <div class="muted" style="font-size:12px;">Tap to clock out</div>
          </div>
        </div>
        <div class="crew-sticky-actions">
          ${startRouteBtn}
          <button class="crew-sticky-btn is-clock-out" id="clock-btn" data-mode="out">Clock out</button>
        </div>
      </div>
    `
    : entries.length > 0
      ? `
      <div class="crew-sticky" data-state="clocked-out">
        <div class="crew-sticky-status">
          <div class="crew-sticky-dot"></div>
          <div>
            <div style="font-size:14px;font-weight:500;">Not clocked in</div>
            <div class="muted" style="font-size:12px;">Tap to start your shift</div>
          </div>
        </div>
        <div class="crew-sticky-actions">
          ${startRouteBtn}
          <button class="crew-sticky-btn" id="clock-btn" data-mode="in" data-first-entry-building="${escapeAttr(entries[0]!.e.buildingId)}">Clock in</button>
        </div>
      </div>
    `
      : '';

  const body = `
    <div class="crew-shell">
      <div class="crew-header">
        <div>
          <div class="eyebrow" style="color:var(--paper-3);">${escape(org.name)}</div>
          <h1 class="crew-day-label">${escape(dayLabel)}</h1>
        </div>
        <div class="crew-greeting">
          <div class="muted" style="font-size:12px;">Hi</div>
          <div style="font-size:15px;font-weight:500;">${escape(user.name)}</div>
        </div>
      </div>

      <div class="crew-cards">
        ${cards}
      </div>

      ${stickyButton}

      <div id="clock-toast" class="clock-toast" hidden></div>

      <div id="install-hint" class="install-hint" hidden>
        <div class="install-hint-body">
          <div class="install-hint-title">Add Tidy Crew to your home screen</div>
          <div class="install-hint-sub" id="install-hint-sub">
            Tap <strong>Share</strong> <span aria-hidden="true">↑</span>, then <strong>Add to Home Screen</strong>.
          </div>
        </div>
        <button class="install-hint-dismiss" id="install-hint-dismiss" aria-label="Dismiss">×</button>
      </div>
    </div>

    ${bottomNav('today')}

    <style>
      .crew-shell {
        max-width: 480px; margin: 0 auto; padding: 24px 16px 120px;
        min-height: 100vh;
      }
      .crew-header {
        display: flex; align-items: flex-end; justify-content: space-between;
        margin-bottom: 24px; gap: 16px; flex-wrap: wrap;
      }
      .crew-day-label {
        font-family: 'Fraunces', Georgia, serif;
        font-weight: 500; font-size: 28px; line-height: 1.1;
        margin: 6px 0 0; color: var(--paper);
      }
      .crew-greeting { text-align: right; color: var(--paper-2); }
      .crew-cards { display: flex; flex-direction: column; gap: 12px; }
      .crew-card {
        background: var(--ink-2);
        border: 1px solid var(--rule);
        border-radius: 14px;
        padding: 18px 20px;
        position: relative;
        box-shadow: 0 1px 0 rgba(255, 255, 255, 0.04) inset;
      }
      .crew-card-time {
        font-family: 'JetBrains Mono', ui-monospace, monospace;
        font-size: 12px; color: var(--paper-2);
        margin-bottom: 6px;
      }
      .crew-card-building {
        font-family: 'Fraunces', Georgia, serif;
        font-size: 20px; font-weight: 500;
        color: var(--paper); margin-bottom: 4px;
      }
      .crew-card-address { font-size: 13px; margin-bottom: 10px; }
      .crew-card-pill {
        display: inline-block;
        font-size: 10px; letter-spacing: 0.08em; text-transform: uppercase;
        padding: 3px 8px; border-radius: 999px;
        font-weight: 600;
      }
      .crew-card-notes {
        margin-top: 12px; padding-top: 10px;
        border-top: 1px solid var(--rule);
        font-size: 13px; color: var(--paper-2);
      }
      .crew-empty {
        text-align: center; padding: 56px 16px;
        background: var(--ink-2);
        border: 1px dashed var(--rule);
        border-radius: 14px;
      }
      .crew-empty-icon {
        font-size: 32px; color: var(--primary);
        margin-bottom: 8px;
      }
      .crew-sticky {
        position: fixed; left: 0; right: 0; bottom: 56px;
        z-index: 30;
        background: linear-gradient(180deg, transparent, var(--ink) 30%);
        padding: 16px;
        display: flex; align-items: center; gap: 14px;
        max-width: 480px; margin: 0 auto;
      }
      .crew-sticky-status { display: flex; align-items: center; gap: 10px; flex: 1; min-width: 0; }
      .crew-sticky-dot {
        width: 10px; height: 10px; border-radius: 50%;
        background: var(--paper-3);
        box-shadow: 0 0 0 3px rgba(139, 126, 112, 0.18);
        flex-shrink: 0;
      }
      .crew-sticky-dot.is-on {
        background: #6B9E6E;
        box-shadow: 0 0 0 3px rgba(107, 158, 110, 0.24);
      }
      .crew-sticky-btn {
        background: var(--primary);
        color: var(--paper);
        border: 0; border-radius: 12px;
        padding: 14px 22px;
        font-family: inherit; font-size: 15px; font-weight: 600;
        cursor: pointer;
        min-width: 120px;
        box-shadow: 0 8px 24px rgba(102, 51, 153, 0.4);
      }
      .crew-sticky-btn.is-clock-out {
        background: #C75A3C;
        box-shadow: 0 8px 24px rgba(199, 90, 60, 0.4);
      }
      .crew-sticky-btn:disabled { opacity: 0.5; cursor: not-allowed; }
      /* v2 M3.5 §1.7 Task #7 — Maps handoff button (2026-08-20).
         Sits next to the clock button on the sticky bar. Same
         height, secondary visual weight (transparent bg, border). */
      .crew-sticky-actions { display: flex; align-items: center; gap: 8px; flex-shrink: 0; }
      .crew-sticky-btn-route {
        background: transparent;
        color: var(--paper);
        border: 1px solid var(--rule);
        box-shadow: none;
        font-weight: 500;
        font-size: 13px;
        padding: 10px 14px;
      }
      .crew-sticky-btn-route:hover { background: rgba(255,255,255,0.06); }
      .crew-sticky-btn-route:disabled { opacity: 0.5; cursor: not-allowed; }
      .clock-toast {
        position: fixed; left: 50%; bottom: 96px;
        transform: translateX(-50%);
        background: var(--ink-2);
        color: var(--paper);
        border: 1px solid var(--rule);
        border-radius: 12px;
        padding: 12px 18px;
        font-size: 14px;
        max-width: 360px;
        z-index: 50;
        box-shadow: 0 12px 32px rgba(0, 0, 0, 0.5);
      }
      .clock-toast.kind-error {
        background: rgba(199, 90, 60, 0.18);
        border-color: #C75A3C;
        color: #f0b8a8;
      }
      .clock-toast.kind-success {
        background: rgba(107, 158, 110, 0.18);
        border-color: #6B9E6E;
        color: #b4d9b6;
      }
      .install-hint {
        position: fixed; left: 16px; right: 16px;
        top: 16px; z-index: 60;
        max-width: 480px; margin: 0 auto;
        background: var(--ink-2);
        border: 1px solid var(--primary);
        border-radius: 12px;
        padding: 14px 16px;
        display: flex; align-items: center; gap: 12px;
        box-shadow: 0 12px 32px rgba(0, 0, 0, 0.5);
      }
      .install-hint-body { flex: 1; min-width: 0; }
      .install-hint-title { font-size: 14px; font-weight: 600; color: var(--paper); margin-bottom: 2px; }
      .install-hint-sub { font-size: 12px; color: var(--paper-2); line-height: 1.4; }
      .install-hint-dismiss {
        background: transparent; border: 0;
        color: var(--paper-3);
        font-size: 22px; line-height: 1;
        width: 28px; height: 28px;
        border-radius: 50%;
        cursor: pointer;
        flex-shrink: 0;
      }
      .install-hint-dismiss:hover { background: rgba(255, 255, 255, 0.06); color: var(--paper); }
      ${renderCrewPhotosStyles()}
      ${renderCrewExpandStyles()}
    </style>

    <script>
      (function () {
        var btn = document.getElementById('clock-btn');
        var toast = document.getElementById('clock-toast');

        function showToast(msg, kind, durationMs) {
          toast.textContent = msg;
          toast.className = 'clock-toast kind-' + (kind || '');
          toast.hidden = false;
          if (durationMs == null) durationMs = 4000;
          setTimeout(function () { toast.hidden = true; }, durationMs);
        }

        // v2 M3.5 Task #7 — soft override toast. Shows the geofence
        // warning + a "Clock in anyway?" button. Clicking the button
        // runs the override callback (which retries the API call
        // with X-Override-Geofence).
        function showOverrideToast(msg, token, onOverride) {
          toast.innerHTML = '';
          var msgEl = document.createElement('div');
          msgEl.textContent = msg;
          msgEl.style.marginBottom = '8px';
          toast.appendChild(msgEl);
          var btnEl = document.createElement('button');
          btnEl.type = 'button';
          btnEl.className = 'btn btn-ghost';
          btnEl.style.fontSize = '13px';
          btnEl.style.padding = '6px 12px';
          btnEl.textContent = 'Clock in anyway?';
          btnEl.addEventListener('click', function () {
            toast.hidden = true;
            toast.innerHTML = '';
            onOverride();
          });
          toast.appendChild(btnEl);
          toast.className = 'clock-toast kind-warn';
          toast.hidden = false;
        }

        function getCurrentPosition() {
          return new Promise(function (resolve, reject) {
            if (!navigator.geolocation) {
              reject(new Error('Geolocation is not supported on this device.'));
              return;
            }
            navigator.geolocation.getCurrentPosition(
              function (pos) {
                resolve({ lat: pos.coords.latitude, lng: pos.coords.longitude });
              },
              function (err) {
                var msg = 'Could not get your location.';
                if (err && err.code === 1) msg = 'Location permission denied. Allow location access to clock in.';
                else if (err && err.code === 2) msg = 'Location unavailable. Try again outside.';
                else if (err && err.code === 3) msg = 'Location request timed out. Try again.';
                reject(new Error(msg));
              },
              { enableHighAccuracy: true, timeout: 15000, maximumAge: 30000 }
            );
          });
        }

        async function handleClockIn(buildingId) {
          btn.disabled = true;
          var oldText = btn.textContent;
          btn.textContent = 'Locating…';
          try {
            var pos = await getCurrentPosition();
            btn.textContent = 'Clocking in…';
            var res = await fetch('/api/crew/clock-in', {
              method: 'POST', credentials: 'include',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ lat: pos.lat, lng: pos.lng, buildingId: buildingId })
            });
            var data = await res.json().catch(function () { return {}; });
            if (res.ok) {
              showToast('Clocked in ✓', 'success', 2000);
              setTimeout(function () { window.location.reload(); }, 800);
            } else if (data.error === 'outside_geofence') {
              // v2 M3.5 Task #7 — when gps_required=true, this is a
              // hard block (the §1.5 spec). When gps_required=false,
              // it's a soft warning: we show a "Clock in anyway?"
              // button that retries with X-Override-Geofence.
              if (data.gpsRequired) {
                showToast(data.message + ' Get closer and try again.', 'error', 6000);
                btn.disabled = false; btn.textContent = oldText;
              } else if (data.softOverrideToken) {
                showOverrideToast(data.message, data.softOverrideToken, function () {
                  btn.disabled = true;
                  btn.textContent = 'Clocking in…';
                  fetch('/api/crew/clock-in/override', {
                    method: 'POST', credentials: 'include',
                    headers: {
                      'content-type': 'application/json',
                    },
                    body: JSON.stringify({
                      token: data.softOverrideToken,
                      lat: pos.lat,
                      lng: pos.lng,
                      buildingId: buildingId,
                    }),
                  }).then(function (res2) {
                    return res2.json().then(function (b) { return { status: res2.status, body: b }; });
                  }).then(function (r2) {
                    btn.disabled = false; btn.textContent = oldText;
                    if (r2.status === 200 && r2.body.ok) {
                      showToast('Clocked in ✓ (override)', 'success', 2000);
                      setTimeout(function () { window.location.reload(); }, 800);
                    } else {
                      showToast(r2.body.message || r2.body.error || 'Override failed.', 'error', 5000);
                    }
                  }).catch(function () {
                    btn.disabled = false; btn.textContent = oldText;
                    showToast('Network error.', 'error', 5000);
                  });
                });
              } else {
                showToast(data.message, 'error', 6000);
                btn.disabled = false; btn.textContent = oldText;
              }
            } else if (data.error === 'geofence_not_configured') {
              showToast(data.message, 'error', 8000);
              btn.disabled = false; btn.textContent = oldText;
            } else {
              showToast(data.message || data.error || 'Failed to clock in.', 'error', 5000);
              btn.disabled = false; btn.textContent = oldText;
            }
          } catch (err) {
            showToast(err && err.message ? err.message : 'Could not get your location.', 'error', 5000);
            btn.disabled = false; btn.textContent = oldText;
          }
        }

        async function handleClockOut() {
          btn.disabled = true;
          var oldText = btn.textContent;
          btn.textContent = 'Clocking out…';
          var body = {};
          try {
            var pos = await getCurrentPosition();
            body.lat = pos.lat; body.lng = pos.lng;
          } catch (err) {
            body.lat = null; body.lng = null;
          }
          try {
            var res = await fetch('/api/crew/clock-out', {
              method: 'POST', credentials: 'include',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify(body)
            });
            var data = await res.json().catch(function () { return {}; });
            if (res.ok) {
              showToast('Clocked out ✓', 'success', 2000);
              setTimeout(function () { window.location.reload(); }, 800);
            } else {
              showToast(data.message || data.error || 'Failed to clock out.', 'error', 5000);
              btn.disabled = false; btn.textContent = oldText;
            }
          } catch (err) {
            showToast('Network error.', 'error', 5000);
            btn.disabled = false; btn.textContent = oldText;
          }
        }

        if (btn) {
          btn.addEventListener('click', function () {
            var mode = btn.getAttribute('data-mode');
            if (mode === 'in') {
              var buildingId = btn.getAttribute('data-first-entry-building');
              handleClockIn(buildingId);
            } else if (mode === 'out') {
              handleClockOut();
            }
          });
        }

        // ---- Add-to-home-screen hint (M3 spec §Q11) ----
        var DISMISS_KEY = 'tidy-crew-install-hint-dismissed-v1';
        var hint = document.getElementById('install-hint');
        var dismiss = document.getElementById('install-hint-dismiss');
        var sub = document.getElementById('install-hint-sub');

        function hideInstallHint() {
          if (hint) hint.hidden = true;
          try { window.localStorage.setItem(DISMISS_KEY, '1'); } catch (e) { /* ignore */ }
        }
        function maybeShowInstallHint() {
          if (!hint) return;
          try {
            if (window.localStorage.getItem(DISMISS_KEY) === '1') return;
          } catch (e) { /* localStorage blocked; show once */ }
          // Only show on a touch device (crew uses phones).
          var isTouch = ('ontouchstart' in window) || (navigator.maxTouchPoints > 0);
          if (!isTouch) return;
          // iOS Safari: detect the "Add to Home Screen" gap.
          var ua = navigator.userAgent || '';
          var isiOSSafari = /iPad|iPhone|iPod/.test(ua) &&
            /Safari/.test(ua) && !/Chrome|CriOS|FxiOS|EdgiOS/.test(ua);
          if (isiOSSafari) {
            hint.hidden = false;
            return;
          }
          // Android Chrome: use beforeinstallprompt for one-tap install.
          window.addEventListener('beforeinstallprompt', function (e) {
            e.preventDefault();
            if (sub) {
              sub.innerHTML = '<strong>Install Tidy Crew</strong> for one-tap access from your home screen.';
              var cta = document.createElement('button');
              cta.textContent = 'Install';
              cta.style.cssText = 'background:var(--primary);color:var(--paper);border:0;border-radius:8px;padding:6px 12px;font-size:12px;font-weight:600;cursor:pointer;margin-top:6px;';
              cta.addEventListener('click', function () { e.prompt(); });
              sub.appendChild(cta);
            }
            hint.hidden = false;
          });
        }
        if (dismiss) dismiss.addEventListener('click', hideInstallHint);
        maybeShowInstallHint();

        // v2 M3.5 §1.7 Task #7 (2026-08-20) — Maps handoff handler.
        // The sticky bar's "Start route" button fetches
        // /api/schedule/route for the current user + the date
        // rendered on the button's data-date attr, then opens the
        // returned URL in the same tab (mobile-web — the
        // browser hands off to the native Maps app on iOS/Android
        // via the URL scheme).
        var routeBtn = document.getElementById('start-route-btn');
        if (routeBtn) {
          routeBtn.addEventListener('click', function (e) {
            e.preventDefault();
            if (routeBtn.disabled) return;
            routeBtn.disabled = true;
            var crewUserId = routeBtn.getAttribute('data-crew-user-id') || '';
            var date = routeBtn.getAttribute('data-date') || '';
            if (!crewUserId || !date) {
              routeBtn.disabled = false;
              showToast('Could not open Maps (missing context).', 'error');
              return;
            }
            fetch('/api/schedule/route?crewUserId=' + encodeURIComponent(crewUserId) +
                  '&date=' + encodeURIComponent(date), {
              credentials: 'include',
              headers: { Accept: 'application/json' },
            }).then(function (r) {
              if (r.status === 401) { return { error: 'sign_in_required' }; }
              if (r.status === 402) { return { error: 'insufficient_tier' }; }
              if (r.status === 404) { return { error: 'no_routes' }; }
              return r.json().then(function (j) { return { ok: r.ok, body: j }; });
            }).then(function (res) {
              routeBtn.disabled = false;
              if (!res) { showToast('Could not open Maps.', 'error'); return; }
              if (res.error === 'sign_in_required') { showToast('Please sign in first.', 'error'); return; }
              if (res.error === 'insufficient_tier') { showToast('Your plan no longer includes Maps.', 'error'); return; }
              if (res.error === 'no_routes') { showToast('No active routes today.', 'error'); return; }
              if (!res.ok || !res.body) { showToast('Could not open Maps.', 'error'); return; }
              if (!res.body.url) {
                if (res.body.hasMissingGeocode) {
                  showToast('Some addresses are missing coordinates — geocode in progress.', 'error');
                } else {
                  showToast('No route available.', 'error');
                }
                return;
              }
              // Mobile-web: same-tab navigation so the OS hands
              // off to the native Maps app via the URL scheme
              // (Google Maps on Android, Apple Maps on iOS).
              window.location.href = res.body.url;
            }).catch(function () {
              routeBtn.disabled = false;
              showToast('Network error — could not open Maps.', 'error');
            });
          });
        }

        // v2 M3.5 Task #8 (2026-08-20) — wire the photos section +
        // expandable card handlers. The photos handler attaches to
        // every [data-crew-photos-entry-id] section; the expand
        // handler toggles the expanded details block on card click.
        // The photos IIFE captures the page-level toast helper from
        // this IIFE's outer scope (declared by the page-level IIFE
        // above).
        ${buildCrewExpandHandler()}
        ${buildCrewPhotosHandler({})}
      })();

      // v2 M3.5 Task #8 (2026-08-20) — offline-safe fetch wrapper.
      // Replaces the fetch() calls in the page IIFE so the crew
      // sees a clear "You're offline" toast instead of a generic
      // "Network error" when their connection drops at a job
      // site. The wrapper preserves the native fetch API.
      ${buildOfflineFetchWrapper("You're offline. Reconnect to continue.")}
    </script>
      .crew-bottom-nav {
        position: fixed; left: 0; right: 0; bottom: 0;
        background: rgba(36, 21, 56, 0.92);
        backdrop-filter: blur(10px); -webkit-backdrop-filter: blur(10px);
        border-top: 1px solid var(--rule);
        display: grid; grid-template-columns: repeat(3, 1fr);
        z-index: 40;
      }
      .crew-nav-item {
        display: flex; flex-direction: column; align-items: center; justify-content: center;
        gap: 4px; padding: 12px 0;
        color: var(--paper-3);
        text-decoration: none;
        font-size: 11px; letter-spacing: 0.04em;
        transition: color 150ms ease;
      }
      .crew-nav-icon { font-size: 18px; line-height: 1; }
      .crew-nav-item.is-active { color: var(--paper); }
      .crew-nav-item.is-active .crew-nav-icon { color: var(--primary); }
      .crew-bottom-nav { grid-template-columns: repeat(4, 1fr); }
    </style>
  `;

  return c.html(
    renderShell({
      title: `Today · ${org.name}`,
      body,
      env: 'signed-in',
      user,
      currentPath: c.req.path,
      orgs,
    }),
    200,
    { 'Cache-Control': 'no-store' }
  );
});

// =============================================================================
// Helper: verify the signed-in user is a crew member of the active
// org. Used by /schedule, /history, /me. Returns { user, org } or
// sends a redirect to /app/crew/sign-in.
// =============================================================================

async function requireCrewContext(c: any) {
  const user = c.get('user') as SessionUser | null;
  if (!user) return { redirect: c.redirect('/app/crew/sign-in') };
  const { orgs } = await loadUserOrgs(c, user);
  const activeOrg = orgs.find((o: OrgSummary) => o.isActive) ?? orgs[0];
  if (!activeOrg) return { redirect: c.redirect('/app/crew/sign-in') };
  const db = getDb(c.env.DB);
  const crewMember = await db
    .select()
    .from(schema.members)
    .where(
      and(
        eq(schema.members.orgId, activeOrg.id),
        eq(schema.members.userId, user.id),
        eq(schema.members.type, 'crew')
      )
    )
    .limit(1);
  if (crewMember.length === 0) {
    return { redirect: c.redirect('/app/crew/sign-in?next=' + encodeURIComponent(c.req.path)) };
  }
  return { user, org: activeOrg, orgs };
}

// =============================================================================
// GET /app/crew/schedule — this week (Mon–Sun), all jobs for the
// signed-in crew member, as a vertical list.
// =============================================================================

appCrew.get('/schedule', async (c) => {
  const ctx = await requireCrewContext(c);
  if ('redirect' in ctx) return ctx.redirect;
  const { user, org, orgs } = ctx;

  const db = getDb(c.env.DB);
  const weekStart = startOfDayUtc(Date.now());
  const dow = weekStart.getUTCDay();
  const daysSinceMon = (dow + 6) % 7;
  weekStart.setUTCDate(weekStart.getUTCDate() - daysSinceMon);
  const weekEnd = new Date(weekStart);
  weekEnd.setUTCDate(weekEnd.getUTCDate() + 7);

  const rows = await db
    .select({
      e: schema.scheduleEntries,
      b: schema.buildings,
    })
    .from(schema.scheduleEntries)
    .innerJoin(schema.buildings, eq(schema.scheduleEntries.buildingId, schema.buildings.id))
    .where(
      and(
        eq(schema.scheduleEntries.orgId, org.id),
        eq(schema.scheduleEntries.crewUserId, user.id),
        gte(schema.scheduleEntries.startAt, weekStart),
        lte(schema.scheduleEntries.startAt, weekEnd)
      )
    )
    .orderBy(schema.scheduleEntries.startAt);

  // Group by day.
  const dayNames = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const todayStart = startOfDayUtc(Date.now());
  const days: Array<{ label: string; isToday: boolean; entries: typeof rows }> = [];
  for (let i = 0; i < 7; i++) {
    const dayDate = new Date(weekStart);
    dayDate.setUTCDate(weekStart.getUTCDate() + i);
    const dayStart = dayDate.getTime();
    const dayEnd = dayStart + 24 * 60 * 60 * 1000;
    const dayEntries = rows.filter((r) => {
      const startMs = r.e.startAt instanceof Date ? r.e.startAt.getTime() : Number(r.e.startAt);
      return startMs >= dayStart && startMs < dayEnd;
    });
    days.push({
      label: `${dayNames[dayDate.getUTCDay()]} ${dayDate.getUTCDate()}`,
      isToday: dayStart === todayStart.getTime(),
      entries: dayEntries,
    });
  }

  const dayBlocks = days.map((d) => {
    const items = d.entries.length === 0
      ? `<div class="muted" style="font-size:13px;padding:8px 0;">No jobs.</div>`
      : d.entries.map((row) => {
          const e = row.e;
          const inMs = e.startAt instanceof Date ? e.startAt.getTime() : Number(e.startAt);
          const outMs = e.endAt instanceof Date ? e.endAt.getTime() : Number(e.endAt);
          return `
            <div class="schedule-day-item">
              <div class="mono" style="font-size:12px;color:var(--paper-2);">${escape(formatTime(inMs))}–${escape(formatTime(outMs))}</div>
              <div style="font-size:15px;font-weight:500;color:var(--paper);margin-top:2px;">${escape(row.b.name)}</div>
              ${e.notes ? `<div class="muted" style="font-size:12px;margin-top:4px;">${escape(e.notes)}</div>` : ''}
            </div>`;
        }).join('');
    return `
      <section class="schedule-day ${d.isToday ? 'is-today' : ''}">
        <h2 class="schedule-day-label">${escape(d.label)}${d.isToday ? ' · Today' : ''}</h2>
        ${items}
      </section>`;
  }).join('');

  const body = `
    <div class="crew-shell">
      <div class="crew-header">
        <div>
          <div class="eyebrow" style="color:var(--paper-3);">${escape(org.name)}</div>
          <h1 class="crew-day-label">This week</h1>
        </div>
      </div>
      <div class="schedule-days">${dayBlocks}</div>
    </div>
    ${bottomNav('schedule')}
    <style>
      .schedule-days { display: flex; flex-direction: column; gap: 16px; }
      .schedule-day { background: var(--ink-2); border: 1px solid var(--rule); border-radius: 12px; padding: 14px 16px; }
      .schedule-day.is-today { border-color: var(--primary); }
      .schedule-day-label {
        font-family: 'JetBrains Mono', ui-monospace, monospace;
        font-size: 11px; letter-spacing: 0.12em; text-transform: uppercase;
        color: var(--paper-3); margin: 0 0 8px;
      }
      .schedule-day.is-today .schedule-day-label { color: var(--primary); }
      .schedule-day-item { padding: 6px 0; border-top: 1px solid var(--rule); }
      .schedule-day-item:first-child { border-top: 0; }
    </style>
  `;

  return c.html(
    renderShell({
      title: `Schedule · ${org.name}`,
      body, env: 'signed-in', user, currentPath: c.req.path, orgs,
    }),
    200, { 'Cache-Control': 'no-store' }
  );
});

// =============================================================================
// GET /app/crew/me — profile + sign-out
// =============================================================================

appCrew.get('/me', async (c) => {
  const ctx = await requireCrewContext(c);
  if ('redirect' in ctx) return ctx.redirect;
  const { user, org, orgs } = ctx;

  const body = `
    <div class="crew-shell">
      <div class="crew-header">
        <div>
          <div class="eyebrow" style="color:var(--paper-3);">${escape(org.name)}</div>
          <h1 class="crew-day-label">Profile</h1>
        </div>
      </div>
      <div class="cream-card-sm" style="background:var(--ink-2);border:1px solid var(--rule);border-radius:12px;padding:18px 20px;">
        <div style="font-size:18px;font-weight:500;color:var(--paper);">${escape(user.name)}</div>
        <div class="muted" style="font-size:13px;margin-top:4px;">${escape(user.email)}</div>
        <div class="muted" style="font-size:13px;margin-top:8px;">Member of <strong style="color:var(--paper-2);">${escape(org.name)}</strong></div>
      </div>

      <div class="cream-card-sm" style="background:var(--ink-2);border:1px solid var(--rule);border-radius:12px;padding:18px 20px;margin-top:16px;">
        <h2 style="margin:0 0 8px;font-size:14px;color:var(--paper);">Sign out</h2>
        <p class="muted" style="margin:0 0 14px;font-size:13px;">You'll be signed out of Tidy Crew on this device. You can sign back in anytime with your email — no password.</p>
        <button class="btn btn-cta" id="signout-btn" style="background:#C75A3C;color:var(--paper);border:0;border-radius:8px;padding:10px 18px;font-family:inherit;font-size:14px;font-weight:600;cursor:pointer;">Sign out</button>
      </div>
    </div>
    ${bottomNav('me')}
    <style>
      .cream-card-sm h2 { font-family: 'JetBrains Mono', ui-monospace, monospace; letter-spacing: 0.08em; text-transform: uppercase; }
    </style>
    <script>
      document.getElementById('signout-btn').addEventListener('click', async function () {
        var btn = this; btn.disabled = true; btn.textContent = 'Signing out…';
        try {
          await fetch('/api/auth/sign-out', { method: 'POST', credentials: 'include' });
          window.location.href = '/app/crew/sign-in';
        } catch (err) {
          btn.disabled = false; btn.textContent = 'Sign out';
        }
      });
    </script>
  `;

  return c.html(
    renderShell({
      title: `Profile · ${org.name}`,
      body, env: 'signed-in', user, currentPath: c.req.path, orgs,
    }),
    200, { 'Cache-Control': 'no-store' }
  );
});

// =============================================================================
// GET /app/crew/history — past 30 days of time entries
// =============================================================================

appCrew.get('/history', async (c) => {
  const ctx = await requireCrewContext(c);
  if ('redirect' in ctx) return ctx.redirect;
  const { user, org, orgs } = ctx;

  const db = getDb(c.env.DB);
  const thirtyDaysAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);

  const rows = await db
    .select({
      t: schema.timeEntries,
      b: schema.buildings,
    })
    .from(schema.timeEntries)
    .leftJoin(schema.buildings, eq(schema.timeEntries.buildingId, schema.buildings.id))
    .where(
      and(
        eq(schema.timeEntries.orgId, org.id),
        eq(schema.timeEntries.userId, user.id),
        gte(schema.timeEntries.clockInAt, thirtyDaysAgo)
      )
    )
    .orderBy(schema.timeEntries.clockInAt);

  // Sort newest first.
  const sorted = rows.slice().reverse();

  const totalHours = sorted.reduce((acc, r) => {
    const inMs = r.t.clockInAt instanceof Date ? r.t.clockInAt.getTime() : Number(r.t.clockInAt);
    const outMs = r.t.clockOutAt ? (r.t.clockOutAt instanceof Date ? r.t.clockOutAt.getTime() : Number(r.t.clockOutAt)) : Date.now();
    return acc + (outMs - inMs) / (1000 * 60 * 60);
  }, 0);

  const items = sorted.length === 0
    ? `<div class="muted" style="text-align:center;padding:32px 16px;">No time entries in the past 30 days.</div>`
    : sorted.map((r) => {
        const inMs = r.t.clockInAt instanceof Date ? r.t.clockInAt.getTime() : Number(r.t.clockInAt);
        const outMs = r.t.clockOutAt ? (r.t.clockOutAt instanceof Date ? r.t.clockOutAt.getTime() : Number(r.t.clockOutAt)) : null;
        const hours = ((outMs ?? Date.now()) - inMs) / (1000 * 60 * 60);
        const dateStr = new Date(inMs).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' });
        return `
          <div class="history-item">
            <div>
              <div style="font-size:14px;font-weight:500;color:var(--paper);">${escape(r.b?.name ?? '(no building)')}</div>
              <div class="muted" style="font-size:12px;margin-top:2px;">${escape(dateStr)}</div>
            </div>
            <div style="text-align:right;">
              <div class="mono" style="font-size:13px;color:var(--paper);">${escape(formatTime(inMs))}–${outMs ? escape(formatTime(outMs)) : '<span class="muted">…</span>'}</div>
              <div class="mono" style="font-size:12px;color:var(--paper-2);margin-top:2px;">${hours.toFixed(2)}h</div>
            </div>
          </div>`;
      }).join('');

  const body = `
    <div class="crew-shell">
      <div class="crew-header">
        <div>
          <div class="eyebrow" style="color:var(--paper-3);">${escape(org.name)}</div>
          <h1 class="crew-day-label">Last 30 days</h1>
        </div>
        <div class="crew-greeting" style="text-align:right;">
          <div class="muted" style="font-size:11px;letter-spacing:0.08em;text-transform:uppercase;">Total</div>
          <div style="font-size:22px;font-family:'Fraunces',serif;font-weight:500;color:var(--paper);">${totalHours.toFixed(1)}h</div>
        </div>
      </div>
      <div class="cream-card-sm" style="background:var(--ink-2);border:1px solid var(--rule);border-radius:12px;padding:0;overflow:hidden;">
        ${items}
      </div>
    </div>
    ${bottomNav('history')}
    <style>
      .history-item {
        display: flex; justify-content: space-between; align-items: center;
        padding: 14px 18px; border-bottom: 1px solid var(--rule);
      }
      .history-item:last-child { border-bottom: 0; }
    </style>
  `;

  return c.html(
    renderShell({
      title: `History · ${org.name}`,
      body, env: 'signed-in', user, currentPath: c.req.path, orgs,
    }),
    200, { 'Cache-Control': 'no-store' }
  );
});

export default appCrew;
