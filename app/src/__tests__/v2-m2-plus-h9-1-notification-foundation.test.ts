/**
 * v2 M2+ H9.1 (2026-08-18) — source-read test for the H9.1
 * notification foundation.
 *
 * Per DB-HARDEN.md §12 (H9 plan):
 *   H9.1 ships the data model + the recordNotification()
 *   helper + 1 trigger source (H8 email_sent). The tests
 *   verify the structure:
 *     1. The `notifications` + `notification_preferences`
 *        tables exist in the schema.
 *     2. The 2 new migrations (0067 + 0068) are in the
 *        migrations/ folder + match the schema.
 *     3. The `recordNotification()` helper exists in
 *        `lib/notifications.ts` + handles the action_url
 *        dispatch + the icon selection + the INSERT.
 *     4. The H5 Realtime publish helper has the new
 *        `notification_created` event type.
 *     5. The H8.3.x `sendOutbound()` helper calls
 *        `recordNotification()` after the email_sent
 *        usage event.
 *
 *   The runtime behavior is exercised by the H9.1
 *   live-verify (the deploy turn) + the H9.2 source-read
 *   tests (the notification center page).
 *
 * The test is source-read (not vitest mock-Drizzle) because
 * the foundation is a data model + a helper. The runtime
 * behavior is exercised at deploy time.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';

const SCHEMA_PATH = resolve(__dirname, '../db/schema.ts');
const MIGRATION_67_PATH = resolve(__dirname, '../../migrations/0067_notifications.sql');
const MIGRATION_68_PATH = resolve(__dirname, '../../migrations/0068_notification_preferences.sql');
const NOTIFICATIONS_LIB_PATH = resolve(__dirname, '../lib/notifications.ts');
const REALTIME_LIB_PATH = resolve(__dirname, '../lib/realtime.ts');
const OUTBOUND_ACTIONS_PATH = resolve(__dirname, '../lib/outbound-actions.ts');

describe('H9.1 — 2 new migrations in the migrations/ folder', () => {
  it('migration 0067 creates the notifications table', () => {
    expect(existsSync(MIGRATION_67_PATH), 'migrations/0067_notifications.sql not found').toBe(true);
    const sql = readFileSync(MIGRATION_67_PATH, 'utf-8');
    // The table + the 2 indexes.
    expect(sql).toMatch(/CREATE TABLE (IF NOT EXISTS)?(IF NOT EXISTS)? notifications \(/);
    expect(sql).toMatch(/CREATE INDEX (IF NOT EXISTS)?(IF NOT EXISTS)? notifications_user_unread_idx/);
    expect(sql).toMatch(/CREATE INDEX (IF NOT EXISTS)?(IF NOT EXISTS)? notifications_org_created_idx/);
    // The columns.
    expect(sql).toMatch(/id TEXT PRIMARY KEY/);
    expect(sql).toMatch(/org_id TEXT NOT NULL/);
    expect(sql).toMatch(/user_id TEXT NOT NULL/);
    expect(sql).toMatch(/type TEXT NOT NULL/);
    expect(sql).toMatch(/title TEXT NOT NULL/);
    expect(sql).toMatch(/body TEXT NOT NULL/);
    expect(sql).toMatch(/read_at INTEGER/);
    expect(sql).toMatch(/dismissed_at INTEGER/);
    // The FKs.
    expect(sql).toMatch(/FOREIGN KEY \(org_id\) REFERENCES organizations\(id\) ON DELETE CASCADE/);
    expect(sql).toMatch(/FOREIGN KEY \(user_id\) REFERENCES user\(id\) ON DELETE CASCADE/);
  });

  it('migration 0068 creates the notification_preferences table', () => {
    expect(existsSync(MIGRATION_68_PATH), 'migrations/0068_notification_preferences.sql not found').toBe(true);
    const sql = readFileSync(MIGRATION_68_PATH, 'utf-8');
    // The table + the UNIQUE constraint + the 1 index.
    expect(sql).toMatch(/CREATE TABLE (IF NOT EXISTS)?(IF NOT EXISTS)? notification_preferences \(/);
    expect(sql).toMatch(/UNIQUE\(user_id, type\)/);
    expect(sql).toMatch(/CREATE INDEX (IF NOT EXISTS)?(IF NOT EXISTS)? notification_preferences_user_idx/);
    // The columns.
    expect(sql).toMatch(/id TEXT PRIMARY KEY/);
    expect(sql).toMatch(/email_enabled INTEGER NOT NULL DEFAULT 1/);
    expect(sql).toMatch(/in_app_enabled INTEGER NOT NULL DEFAULT 1/);
  });
});

describe('H9.1 — Drizzle schema entries (db/schema.ts)', () => {
  const schema = readFileSync(SCHEMA_PATH, 'utf-8');

  it('exports the notifications table + 2 indexes', () => {
    expect(schema).toMatch(/export const notifications = sqliteTable\(\s*'notifications'/);
    // The 2 indexes.
    expect(schema).toMatch(/userUnreadIdx: index\('notifications_user_unread_idx'\)/);
    expect(schema).toMatch(/orgCreatedIdx: index\('notifications_org_created_idx'\)/);
  });

  it('exports the notification_preferences table + 1 index', () => {
    expect(schema).toMatch(/export const notificationPreferences = sqliteTable\(\s*'notification_preferences'/);
    expect(schema).toMatch(/userIdx: index\('notification_preferences_user_idx'\)/);
  });

  it('notifications.type enum has the 12 §9.4 types', () => {
    // Find the enum block in the notifications table. The
    // table definition ends with `)` after the 2nd-arg
    // indexes object (not `);` like the other tables). The
    // block is bounded by the table name + the next sibling
    // export. We use a non-greedy match from `'notifications'`
    // to the next `^export const ` (or the next 200 lines,
    // whichever comes first).
    const notificationsBlock = schema.match(
      /sqliteTable\(\s*'notifications',[\s\S]{0,3000}?\n\)\;/,
    );
    expect(notificationsBlock, 'notifications table not found in schema').not.toBeNull();
    // The 12 types.
    for (const type of [
      'role_changed',
      'crew_clocked_in',
      'crew_clocked_out',
      'job_assigned',
      'bid_signed',
      'invoice_paid',
      'customer_message',
      'subscription_past_due',
      'subscription_canceled',
      'email_sent',
      'email_failed',
      'system',
    ]) {
      expect(notificationsBlock![0], `notifications.type enum missing '${type}'`).toMatch(new RegExp(`'${type}'`));
    }
  });
});

describe('H9.1 — recordNotification() helper in lib/notifications.ts', () => {
  const lib = readFileSync(NOTIFICATIONS_LIB_PATH, 'utf-8');

  it('exports the helper + the input type', () => {
    expect(lib).toMatch(/export async function recordNotification\(/);
    expect(lib).toMatch(/export type RecordNotificationInput = \{/);
  });

  it('exports the 12 notification types + the ALL_NOTIFICATION_TYPES constant', () => {
    expect(lib).toMatch(/export type NotificationType =/);
    expect(lib).toMatch(/export const ALL_NOTIFICATION_TYPES: NotificationType\[\] =/);
  });

  it('handles the action_url dispatch (entity type → URL pattern)', () => {
    // The dispatch table maps (entity_type → url_pattern).
    expect(lib).toMatch(/bid: `\/app\/bids\/\$\{relatedEntityId\}`/);
    expect(lib).toMatch(/customer: `\/app\/customers\/\$\{relatedEntityId\}`/);
    expect(lib).toMatch(/crew: `\/app\/team\/crews\/\$\{relatedEntityId\}`/);
    expect(lib).toMatch(/invoice: `\/app\/invoices\/\$\{relatedEntityId\}`/);
  });

  it('handles the icon selection (NOTIFICATION_ICONS map)', () => {
    // The icon map is per-type. A few representative entries.
    expect(lib).toMatch(/bid_signed:\s*['"]check-circle['"]/);
    expect(lib).toMatch(/email_sent:\s*['"]mail['"]/);
    expect(lib).toMatch(/email_failed:\s*['"]mail['"]/);
    expect(lib).toMatch(/subscription_past_due:\s*['"]exclamation-circle['"]/);
  });

  it('inserts into the notifications table (db.insert pattern)', () => {
    // The INSERT writes the row from the RecordNotificationInput.
    expect(lib).toMatch(/db\.insert\(schema\.notifications\)\.values\(\{/);
    expect(lib).toMatch(/id,/);
    expect(lib).toMatch(/orgId:\s*input\.orgId,/);
    expect(lib).toMatch(/userId:\s*input\.userId,/);
    expect(lib).toMatch(/type:\s*input\.type,/);
  });

  it('publishes the H5 Realtime notification_created event', () => {
    // The publish is best-effort (gated on input.env).
    expect(lib).toMatch(/await publishRealtimeEvent\(/);
    expect(lib).toMatch(/type: 'notification_created'/);
    expect(lib).toMatch(/payload: \{\s*notificationId: id/);
  });
});

describe('H9.1 — getOrCreatePreferences() helper (H9.4 foundation)', () => {
  const lib = readFileSync(NOTIFICATIONS_LIB_PATH, 'utf-8');

  it('exports the helper with tier-aware defaults', () => {
    expect(lib).toMatch(/export async function getOrCreatePreferences\(/);
    // The tier-aware default uses hasTierAtLeast().
    expect(lib).toMatch(/const defaultEmailEnabled = hasTierAtLeast\(orgTier, ['"]pro['"]\)/);
  });

  it('reads the existing preferences + creates the missing ones', () => {
    // The lazy-create pattern: read existing → compute missing types →
    // INSERT the missing rows in 1 batch.
    // The .from() clause is on a separate line in the source.
    expect(lib).toMatch(/const existing = await db\s*\.select\(\)/);
    expect(lib).toMatch(/const existingTypes = new Set\(existing\.map/);
    expect(lib).toMatch(/const missingTypes = ALL_NOTIFICATION_TYPES\.filter/);
    expect(lib).toMatch(/db\.insert\(schema\.notificationPreferences\)\.values\(\s*missingTypes\.map/);
  });
});

describe('H9.1 — H5 Realtime publish helper has the notification_created event type', () => {
  const realtime = readFileSync(REALTIME_LIB_PATH, 'utf-8');

  it('RealtimeEventType union includes notification_created', () => {
    expect(realtime).toMatch(/\| 'notification_created'/);
  });

  it('EventPayloadMap has the notification_created payload shape', () => {
    expect(realtime).toMatch(/notification_created: \{ notificationId: string; userId: string; notificationType: string \}/);
  });
});

describe('H9.1 — H8.3.x sendOutbound() helper wires the email_sent trigger source', () => {
  const outbound = readFileSync(OUTBOUND_ACTIONS_PATH, 'utf-8');

  it('imports recordNotification from lib/notifications', () => {
    expect(outbound).toMatch(/import \{[\s\S]*?recordNotification[\s\S]*?\} from ['"]\.\/notifications['"]/);
  });

  it('calls recordNotification() with the email_sent type after the email_sent usage event', () => {
    // The call is right after the email_sent usage event in
    // the sendOutbound() helper.
    const sendOutboundBlock = outbound.match(
      /export async function sendOutbound\([\s\S]*?return \{[\s\S]*?ok: true,[\s\S]*?status: 'sent'/
    );
    expect(sendOutboundBlock, 'sendOutbound() helper not found').not.toBeNull();
    // The call to recordNotification() with the email_sent type.
    expect(sendOutboundBlock![0]).toMatch(/await recordNotification\(\{[\s\S]*?type: 'email_sent'[\s\S]*?env: ctx\.env/);
    // The notification has a descriptive title + body.
    expect(sendOutboundBlock![0]).toMatch(/title: `Email sent: \$\{row\.subject\.slice\(0, 60\)\}`/);
    expect(sendOutboundBlock![0]).toMatch(/body: `To \$\{row\.toAddress\} · template \$\{row\.template\}`/);
  });
});
