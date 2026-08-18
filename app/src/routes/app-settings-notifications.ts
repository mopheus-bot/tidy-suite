/**
 * v2 M2+ H9.4 (2026-08-18) — /app/settings/notifications
 * (the notification preferences page).
 *
 * Per DB-HARDEN.md §12 (H9 plan) + UI-UX-ROADMAP.md §9.3:
 *   The settings page is the per-user per-type opt-in
 *   toggles. The page renders a 12-row matrix (1 row per
 *   notification type × 2 channels: in-app + email). The v1
 *   supports the in-app toggle (the H9.6 email fan-out is
 *   a future polish).
 *
 *   The page is user-scoped (the row's `user_id` is the
 *   current user). The PATCH endpoint updates the row's
 *   in_app_enabled field via a form POST.
 *
 *   The page mirrors the H3a activity page's structure:
 *     - Tidy-branded (uses renderShell)
 *     - Server-rendered (no SPA)
 *     - The toggle is a checkbox (form POST + 303 back
 *       to the page)
 *     - The "email" column is read-only in v1 (shows the
 *       tier-aware default + a "Pro+ only" hint)
 *
 *   The 12 notification types (per UI-UX-ROADMAP §9.4) are
 *   grouped into 4 categories for the table:
 *     - "Email" (email_sent, email_failed)
 *     - "Bids & customers" (bid_signed, invoice_paid, customer_message)
 *     - "Team" (role_changed, crew_clocked_in, crew_clocked_out, job_assigned)
 *     - "Billing" (subscription_past_due, subscription_canceled)
 *     - "System" (system)
 *
 *   Why a category column: the page has 12 rows; a single
 *   column would be a long vertical list. The category
 *   column gives visual structure (rows are grouped, easy
 *   to scan).
 */
import { Hono, type Context } from 'hono';
import { createAuth } from '../lib/auth';
import {
  loadUserOrgs,
  getTrialState,
} from '../lib/auth-middleware';
import {
  getOrCreatePreferences,
  ALL_NOTIFICATION_TYPES,
  type NotificationType,
} from '../lib/notifications';
import { getDb } from '../db/client';
import {
  escape,
  renderShell,
  type SessionUser,
  type OrgSummary,
} from '../lib/page';
import { hasTierAtLeast } from '../lib/auth-middleware';
import type { Env } from '../lib/env';

const appSettingsNotifications = new Hono<{
  Bindings: Env;
  Variables: { user: SessionUser | null };
}>();

appSettingsNotifications.use('*', async (c, next) => {
  try {
    const ba = createAuth(c.env);
    const session = await ba.api.getSession({ headers: c.req.raw.headers });
    c.set('user', (session?.user as SessionUser) ?? null);
  } catch {
    c.set('user', null);
  }
  await next();
});

/**
 * Group the 12 notification types into the 4 categories
 * (per the H9.4 page spec). The order within each group
 * matches ALL_NOTIFICATION_TYPES.
 */
const NOTIFICATION_CATEGORIES: Array<{ name: string; types: NotificationType[] }> = [
  {
    name: 'Email',
    types: ['email_sent', 'email_failed'],
  },
  {
    name: 'Bids & customers',
    types: ['bid_signed', 'invoice_paid', 'customer_message'],
  },
  {
    name: 'Team',
    types: ['role_changed', 'crew_clocked_in', 'crew_clocked_out', 'job_assigned'],
  },
  {
    name: 'Billing',
    types: ['subscription_past_due', 'subscription_canceled'],
  },
  {
    name: 'System',
    types: ['system'],
  },
];

/**
 * Map a notification type to a human-readable label. The
 * v1 uses the same labels as the H9.2 page's prettyTypeName.
 */
function prettyTypeName(type: NotificationType): string {
  const map: Record<NotificationType, string> = {
    role_changed: 'Role changed',
    crew_clocked_in: 'Crew clocked in',
    crew_clocked_out: 'Crew clocked out',
    job_assigned: 'Job assigned',
    bid_signed: 'Bid signed',
    invoice_paid: 'Invoice paid',
    customer_message: 'Customer message',
    subscription_past_due: 'Subscription past due',
    subscription_canceled: 'Subscription canceled',
    email_sent: 'Email sent',
    email_failed: 'Email failed',
    system: 'System messages',
  };
  return map[type];
}

/**
 * Render the settings page body. The page is a single
 * table of notification types (one row per type) with
 * a checkbox for the in-app toggle. The email column
 * is read-only (shows the tier-aware default + a "Pro+ only"
 * hint for Free + Solo users).
 */
function renderSettingsBody(args: {
  preferences: Array<{
    id: string;
    type: NotificationType;
    emailEnabled: boolean;
    inAppEnabled: boolean;
  }>;
  isProOrAbove: boolean;
  currentPath: string;
}): string {
  const { preferences, isProOrAbove } = args;
  // Build a map for quick lookup.
  const prefByType = new Map(preferences.map((p) => [p.type, p]));

  // The category table.
  const categoryRows = NOTIFICATION_CATEGORIES.map((cat) => {
    const rows = cat.types.map((type) => {
      const pref = prefByType.get(type);
      if (!pref) return '';
      const checked = pref.inAppEnabled ? 'checked' : '';
      // The in-app toggle. A form POST to update the row.
      const inAppToggle = `
        <form method="post" action="${args.currentPath}/${escape(pref.id)}/toggle" class="notification-pref-toggle-form" data-testid="notification-pref-toggle-form">
          <label class="notification-pref-checkbox-label">
            <input type="checkbox" name="inAppEnabled" value="true" ${checked} onchange="this.form.submit()" />
            <span class="notification-pref-checkbox-slider"></span>
          </label>
        </form>
      `;
      // The email column. Read-only in v1.
      // For Free + Solo: "Off (Pro+ only)" + a small hint.
      // For Pro+: "On" (if emailEnabled=1) or "Off" (if emailEnabled=0).
      const emailCell = isProOrAbove
        ? (pref.emailEnabled
          ? '<span class="notification-pref-email-on">On</span>'
          : '<span class="notification-pref-email-off">Off</span>')
        : '<span class="notification-pref-email-locked" title="Email is a Pro+ feature">Off (Pro+ only)</span>';
      return `
        <tr>
          <td>${escape(prettyTypeName(type))}</td>
          <td class="notification-pref-toggle-cell">${inAppToggle}</td>
          <td class="notification-pref-email-cell">${emailCell}</td>
        </tr>
      `;
    }).join('');
    return `
      <tbody class="notification-pref-category">
        <tr class="notification-pref-category-head"><th colspan="3">${escape(cat.name)}</th></tr>
        ${rows}
      </tbody>
    `;
  }).join('');

  // The page summary.
  const summary = isProOrAbove
    ? 'Email notifications are enabled by default for your Pro+ plan. Toggle in-app notifications below.'
    : "Email notifications are a Pro+ feature. You're seeing in-app notifications only. <a href=\"/app/settings/billing\">Upgrade to Pro</a> to enable email.";

  return `
    <div class="shell-narrow">
      <span class="eyebrow">Settings</span>
      <h1>Notifications</h1>
      <p class="muted">${summary}</p>
      <table class="notification-pref-table" data-testid="notification-pref-table">
        <thead>
          <tr>
            <th>Type</th>
            <th>In-app</th>
            <th>Email</th>
          </tr>
        </thead>
        ${categoryRows}
      </table>
    </div>
  `;
}

type SettingsContext = Context<{
  Bindings: Env;
  Variables: { user: SessionUser | null };
}>;

async function loadAndRender(
  c: SettingsContext,
  user: SessionUser,
): Promise<Response> {
  const { org, orgs } = await loadUserOrgs(c, user);
  if (!org.id) {
    return c.html(
      renderShell({
        title: 'No org · Tidy',
        body: '<div class="shell-narrow"><span class="eyebrow">No org</span><h1>No org found</h1><a class="btn" href="/app">← Back</a></div>',
        env: 'signed-in',
        user,
        currentPath: c.req.path,
      }),
      400,
      { 'Cache-Control': 'no-store' },
    );
  }
  const trial = await getTrialState(c, org.id);
  const db = getDb(c.env.DB);
  // Look up the org's tier (ActiveOrg doesn't carry it).
  const orgTierRows = await db
    .select({ tier: (await import('../db/schema')).organizations.tier })
    .from((await import('../db/schema')).organizations)
    .where((await import('drizzle-orm')).eq((await import('../db/schema')).organizations.id, org.id))
    .limit(1);
  const orgTier = (orgTierRows[0]?.tier ?? 'free') as 'free' | 'solo' | 'pro' | 'business' | 'corporate';
  const preferences = await getOrCreatePreferences(db, user.id, orgTier);
  const isProOrAbove = hasTierAtLeast(orgTier, 'pro');

  return c.html(
    renderShell({
      title: 'Notification settings · Tidy',
      body: renderSettingsBody({
        preferences,
        isProOrAbove,
        currentPath: c.req.path,
      }),
      env: 'signed-in',
      user,
      currentPath: c.req.path,
      orgs: orgs as OrgSummary[],
      trial: trial ?? undefined,
    }),
    200,
    { 'Cache-Control': 'no-store' },
  );
}

appSettingsNotifications.get('/', async (c) => {
  const user = c.get('user');
  if (!user) {
    return c.html(
      renderShell({
        title: 'Sign in · Tidy',
        body: '<div class="shell-narrow"><span class="eyebrow">401</span><h1>Sign in required</h1><a class="btn" href="/app/sign-in">Sign in</a></div>',
        env: 'signed-in',
        user: null,
        currentPath: c.req.path,
      }),
      401,
      { 'Cache-Control': 'no-store' },
    );
  }
  return loadAndRender(c, user);
});

/**
 * POST /app/settings/notifications/:id/toggle
 *   Toggles a single preference row's in_app_enabled field.
 *   The form sends a POST body with inAppEnabled=true|false.
 *   The handler does the update + 303s back to the settings
 *   page.
 */
appSettingsNotifications.post('/:id/toggle', async (c) => {
  const user = c.get('user');
  if (!user) {
    return c.text('Sign in first', 401);
  }
  const id = c.req.param('id');
  if (!id) {
    return c.text('missing id', 400);
  }
  // Parse the form body. The checkbox sends inAppEnabled=true
  // (or is absent if unchecked).
  const form = await c.req.formData();
  const inAppEnabled = form.get('inAppEnabled') === 'true';
  // The H9.4 PATCH endpoint does the actual update. We
  // call the shared update logic directly (not via HTTP)
  // to avoid the cross-request overhead.
  const { eq } = await import('drizzle-orm');
  const db = getDb(c.env.DB);
  const now = new Date();
  const result = await db
    .update((await import('../db/schema')).notificationPreferences)
    .set({ inAppEnabled, updatedAt: now })
    .where(eq((await import('../db/schema')).notificationPreferences.id, id))
    .returning({ id: (await import('../db/schema')).notificationPreferences.id, userId: (await import('../db/schema')).notificationPreferences.userId });
  if (result.length === 0 || result[0]!.userId !== user.id) {
    return c.text('not found', 404);
  }
  return c.redirect('/app/settings/notifications', 303);
});

export default appSettingsNotifications;
