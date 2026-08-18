/**
 * v2 M2+ H9.4 (2026-08-18) — source-read test for the H9.4
 * notification settings page.
 *
 * Per DB-HARDEN.md §12 (H9 plan):
 *   H9.4 ships the /app/settings/notifications page + 2
 *   API endpoints (GET + PATCH). The page renders a
 *   12-row matrix (1 row per notification type × 2
 *   channels: in-app + email). The v1 supports the in-app
 *   toggle; the email fan-out is H9.6.
 *
 *   The tests verify the structure:
 *     1. The /api/notification-preferences GET endpoint
 *        returns the full matrix (uses the H9.1
 *        getOrCreatePreferences() helper with the tier-aware
 *        default).
 *     2. The /api/notification-preferences PATCH endpoint
 *        updates the row's in_app_enabled (cross-user
 *        access returns 404).
 *     3. The /app/settings/notifications page renders the
 *        12-row table grouped into 5 categories (Email /
 *        Bids & customers / Team / Billing / System).
 *     4. The page's in-app toggle is a form POST (HTML
 *        ergonomics — the v1 pattern).
 *     5. The page's email column is read-only in v1 (the
 *        H9.6 email fan-out is a future polish).
 *     6. The page is mounted at /app/settings/notifications
 *        in index.ts.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const API_PATH = resolve(__dirname, '../routes/api-notification-preferences.ts');
const PAGE_PATH = resolve(__dirname, '../routes/app-settings-notifications.ts');
const INDEX_PATH = resolve(__dirname, '../index.ts');

describe('H9.4 — api-notification-preferences.ts (2 endpoints)', () => {
  const api = readFileSync(API_PATH, 'utf-8');

  it('mounts at /api/notification-preferences + has requireAuth gate', () => {
    expect(api).toMatch(/const preferencesApi = new Hono<AppContext>\(\);/);
    expect(api).toMatch(/preferencesApi\.use\('\*', requireAuth\)/);
  });

  it('GET / returns the full matrix (12 rows) via getOrCreatePreferences()', () => {
    expect(api).toMatch(/preferencesApi\.get\('\//);
    // The lazy-create helper is the data source.
    expect(api).toMatch(/await getOrCreatePreferences\(db, user\.id, orgTier\)/);
  });

  it('GET / reads org.tier from the organizations table (ActiveOrg doesn\'t carry it)', () => {
    expect(api).toMatch(/select\(\{ tier: schema\.organizations\.tier \}\)/);
    expect(api).toMatch(/from\(schema\.organizations\)/);
  });

  it('PATCH /:id updates the row + verifies the user_id (404 on cross-user)', () => {
    expect(api).toMatch(/preferencesApi\.patch\('\/:id'/);
    // The PATCH validates the body shape.
    expect(api).toMatch(/inAppEnabled must be a boolean/);
    // The update includes the user_id scope check.
    expect(api).toMatch(/userId !== user\.id/);
    expect(api).toMatch(/error: 'not_found'/);
  });
});

describe('H9.4 — app-settings-notifications.ts (settings page)', () => {
  const page = readFileSync(PAGE_PATH, 'utf-8');

  it('mounts at /app/settings/notifications (GET + 1 POST)', () => {
    expect(page).toMatch(/appSettingsNotifications\.get\('\//);
    expect(page).toMatch(/appSettingsNotifications\.post\('\/:id\/toggle'/);
  });

  it('uses the shared renderShell + has 401 + 400 paths', () => {
    expect(page).toMatch(/renderShell\(/);
    expect(page).toMatch(/Sign in required/);
  });

  it('groups the 12 types into 5 categories (the page spec)', () => {
    // The NOTIFICATION_CATEGORIES const has the 5 groups.
    expect(page).toMatch(/const NOTIFICATION_CATEGORIES: Array<\{[\s\S]*?name: string;[\s\S]*?types: NotificationType\[\]/);
    // The 5 group names.
    for (const cat of ['Email', 'Bids & customers', 'Team', 'Billing', 'System']) {
      expect(page).toMatch(new RegExp(`name: '${cat}'`));
    }
  });

  it('renders the 12 notification types in the prettyTypeName() map', () => {
    // The function maps the 12 types to human-readable labels.
    const mapBlock = page.match(/function prettyTypeName[\s\S]*?^}/m);
    expect(mapBlock).not.toBeNull();
    for (const type of [
      'role_changed', 'crew_clocked_in', 'crew_clocked_out', 'job_assigned',
      'bid_signed', 'invoice_paid', 'customer_message',
      'subscription_past_due', 'subscription_canceled',
      'email_sent', 'email_failed', 'system',
    ]) {
      expect(mapBlock![0]).toMatch(new RegExp(`${type}:`));
    }
  });

  it('renders the in-app toggle as a form POST (HTML ergonomics)', () => {
    // The toggle form posts to /app/settings/notifications/:id/toggle.
    expect(page).toMatch(/notification-pref-toggle-form/);
    expect(page).toMatch(/<form method="post"/);
    expect(page).toMatch(/\/:id\/toggle/);
  });

  it('the email column is read-only in v1 (H9.6 future polish)', () => {
    // The email cell shows the tier-aware default + a "Pro+
    // only" hint for Free + Solo. The form has no email
    // toggle input.
    expect(page).toMatch(/Pro\+ only/);
    // The PATCH endpoint also doesn't accept email_enabled
    // (it's a v1 read-only field).
    const apiPath = readFileSync(resolve(__dirname, '../routes/api-notification-preferences.ts'), 'utf-8');
    // The body schema is `inAppEnabled?: boolean` (no email).
    expect(apiPath).toMatch(/inAppEnabled\?: boolean/);
    expect(apiPath).not.toMatch(/emailEnabled\?: boolean/);
  });

  it('the page summary text differs by tier (Pro+ vs Free/Solo)', () => {
    // The page has 2 different summary strings.
    expect(page).toMatch(/Email notifications are enabled by default for your Pro\+ plan/);
    expect(page).toMatch(/Email notifications are a Pro\+ feature/);
  });

  it('POST /:id/toggle updates in_app_enabled + 303s back to the settings page', () => {
    expect(page).toMatch(/form\.get\('inAppEnabled'\) === 'true'/);
    expect(page).toMatch(/return c\.redirect\('\/app\/settings\/notifications', 303\)/);
  });
});

describe('H9.4 — index.ts mount', () => {
  const index = readFileSync(INDEX_PATH, 'utf-8');

  it('imports + mounts the H9.4 page + API', () => {
    expect(index).toMatch(/import appSettingsNotifications from ['"]\.\/routes\/app-settings-notifications['"]/);
    expect(index).toMatch(/import apiNotificationPreferences from ['"]\.\/routes\/api-notification-preferences['"]/);
    expect(index).toMatch(/app\.route\(['"]\/app\/settings\/notifications['"], appSettingsNotifications\)/);
    expect(index).toMatch(/app\.route\(['"]\/api\/notification-preferences['"], apiNotificationPreferences\)/);
  });
});
