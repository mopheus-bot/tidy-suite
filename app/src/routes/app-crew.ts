/**
 * /app/crew — Crew landing page (M3, V2-M3-SCHEDULING-TIMEKEEPING.md).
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
import { escape, renderShell, APP_TOPNAV, type SessionUser, type OrgSummary } from '../lib/page';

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
 * The bottom nav for crew pages. Today / Schedule / Me.
 * Renders as a fixed bar on mobile (≤768px), inline on desktop.
 */
function bottomNav(active: 'today' | 'schedule' | 'me'): string {
  const items: Array<{ key: typeof active; label: string; href: string; icon: string }> = [
    { key: 'today', label: 'Today', href: '/app/crew', icon: '☀' },
    { key: 'schedule', label: 'Schedule', href: '/app/crew/schedule', icon: '◷' },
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

  // Today's schedule entries.
  const now = Date.now();
  const dayStart = startOfDayUtc(now);
  const dayEnd = endOfDayUtc(now);

  const entries = await db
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
        return `
          <article class="crew-card" data-entry-id="${escapeAttr(e.id)}" data-status="${e.status}">
            <div class="crew-card-time">${escape(formatTime(startMs))} – ${escape(formatTime(endMs))}</div>
            <div class="crew-card-building">${escape(row.b.name)}</div>
            <div class="crew-card-address muted">${row.b.address ? escape(row.b.address) : 'Address not set'}</div>
            <div class="crew-card-pill" style="background:${pill.bg};color:${pill.fg};">${escape(pill.label)}</div>
            ${e.notes ? `<div class="crew-card-notes">${escape(e.notes)}</div>` : ''}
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
        <button class="crew-sticky-btn is-clock-out" id="clock-btn" data-mode="out">Clock out</button>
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
        <button class="crew-sticky-btn" id="clock-btn" data-mode="in" data-first-entry-building="${escapeAttr(entries[0]!.e.buildingId)}">Clock in</button>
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
    </style>
  `;

  return c.html(
    renderShell({
      title: `Today · ${org.name}`,
      body,
      env: 'signed-in',
      user,
      topnav: APP_TOPNAV,
      currentPath: c.req.path,
      orgs,
    }),
    200,
    { 'Cache-Control': 'no-store' }
  );
});

export default appCrew;
