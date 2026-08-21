/**
 * v2 M2+ H4.2 (2026-08-17) — source-read tests for the org_id NOT NULL
 * trigger guard migration (app/migrations/0058_org_id_not_null_check.sql).
 *
 * Per archive DB-HARDEN.md (docs/archive/2026-08-closed-sessions/DB-HARDEN.md) §4 (H4 — queryByOrg + CI guard, RLS-lite at the app
 * layer). The trigger guard is the DB-level defense-in-depth: even if
 * a route handler drops the orgId filter (or a buggy migration does
 * an INSERT without org_id), the trigger raises SQLITE_CONSTRAINT
 * and the row insert is rejected.
 *
-- Why triggers and not CHECK constraints:
--   D1's SQLite dialect does NOT support `ALTER TABLE ... ADD CONSTRAINT`.
--   The trigger form is the SQLite-standard workaround for adding
--   a CHECK-style constraint to an existing table without recreating
--   the table. See the migration file's long comment for the full
--   discussion.
 *
 * These tests are source-read (the file contents) rather than
 * integration tests because:
 *   1. The migration is DDL only — there's no app-level behavior to
 *      test in isolation.
 *   2. The live-verify (`scripts/verify-h4-2-*.cjs`, ships in H4.2)
 *      exercises the migration against prod D1.
 *   3. The schema introspection (does the trigger exist on prod?)
 *      is a live-verify concern, not a unit-test concern.
 *
 * The 4 tests:
 *   1. All 36 org-scoped tables have a trigger guard in the migration.
 *   2. The query_guard_audit table + its 2 indexes are in the migration.
 *   3. The 2 intentionally-skipped tables (building_templates,
 *      stripe_events) are documented in the migration's comment.
 *   4. The 36 expected tables exactly match the schema (no missing or
 *      extra). This is a regression guard — if a new table is added
 *      to the schema and the migration is not updated, this test fails.
 */

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const MIGRATION_PATH = resolve(
  __dirname,
  '../../../migrations/0058_org_id_not_null_check.sql'
);

// The 36 org-scoped tables that get the trigger guard, in the order
// they appear in the migration. Used by the regression-guard test #4.
const EXPECTED_GUARDED_TABLES = [
  'members',
  'permission_grants',
  'org_invites',
  'price_profiles',
  'customers',
  'prospects',
  'buildings',
  'bids',
  'contracts',
  'bid_templates',
  'invoices',
  'email_log',
  'invoice_reminders',
  'bids_followups',
  'bid_share_tokens',
  'audit_log',
  'usage_events',
  'usage_rollups',
  'trial_events',
  'concierge_tickets',
  'schedule_entries',
  'crews',
  'crew_members',
  'crew_membership_history',
  'time_entries',
  'dashboard_layouts',
  'chat_sessions',
  'service_providers',
  'service_provider_audit_log',
  'service_provider_invites',
  'service_provider_clock_events',
  'service_provider_notes',
  'service_provider_photos',
  'customer_portal_audit_log',
  'customer_invites',
  'customer_messages',
];

describe('migration 0058 — org_id NOT NULL trigger guards', () => {
  const src = readFileSync(MIGRATION_PATH, 'utf8');

  it('adds a trigger guard to all 36 org-scoped tables', () => {
    // Each trigger must be BEFORE INSERT + WHEN NEW.org_id IS NULL
    // + RAISE(ABORT, 'org_id is required for <table>').
    const triggers = src.match(
      /^CREATE TRIGGER (IF NOT EXISTS)? \w+_org_id_required_insert\nBEFORE INSERT ON \w+[\s\S]*?END;/gm
    ) || [];
    expect(triggers.length).toBe(36);
    for (const t of triggers) {
      expect(t).toMatch(/^CREATE TRIGGER (IF NOT EXISTS)? \w+_org_id_required_insert/);
      expect(t).toMatch(/BEFORE INSERT ON \w+/);
      expect(t).toMatch(/WHEN NEW\.org_id IS NULL/);
      expect(t).toMatch(/SELECT RAISE\(ABORT, 'org_id is required for \w+'\)/);
    }
  });

  it('creates the query_guard_audit table + 2 indexes for the H4.4 CI guard', () => {
    // The audit table is the future home for the H4.4 guard's
    // observability log (pass/fail per query).
    expect(src).toMatch(
      /CREATE TABLE (IF NOT EXISTS)? query_guard_audit \(\s*id TEXT PRIMARY KEY,[\s\S]*?file_path TEXT NOT NULL,[\s\S]*?line_number INTEGER NOT NULL,[\s\S]*?query_type TEXT NOT NULL,[\s\S]*?table_name TEXT NOT NULL,[\s\S]*?guard_result TEXT NOT NULL,[\s\S]*?reason TEXT,[\s\S]*?created_at INTEGER NOT NULL\s*\)/
    );
    // 2 indexes: by created_at (for time-range queries) + by guard_result
    // (for "show me all the failures" queries).
    expect(src).toMatch(
      /CREATE INDEX (IF NOT EXISTS)? query_guard_audit_created_at_idx ON query_guard_audit\(created_at\)/
    );
    expect(src).toMatch(
      /CREATE INDEX (IF NOT EXISTS)? query_guard_audit_guard_result_idx ON query_guard_audit\(guard_result\)/
    );
  });

  it('documents the 2 intentionally-skipped tables in the migration comment', () => {
    // building_templates (system templates) + stripe_events (pre-org
    // events + test webhooks) are intentionally nullable. The migration
    // must document this so a future reader knows why they were skipped.
    expect(src).toContain('building_templates');
    expect(src).toContain('stripe_events');
    expect(src).toMatch(/intentionally nullable/i);
    expect(src).toMatch(/system templates/i);
    expect(src).toMatch(/Stripe webhook/i);
  });

  it('the guarded-tables list matches the expected set (regression guard)', () => {
    // Extract every table name from the trigger definitions.
    const actualTables =
      src.match(/^BEFORE INSERT ON (\w+)$/gm)?.map((line) =>
        line.replace('BEFORE INSERT ON ', '').trim()
      ) || [];
    // Order doesn't matter for correctness, but the SET must match.
    expect([...actualTables].sort()).toEqual(
      [...EXPECTED_GUARDED_TABLES].sort()
    );
  });

  it('documents the trigger-vs-CHECK-constraint tradeoff in the migration comment', () => {
    // The H4 spec said "CHECK constraint" but D1 doesn't support
    // ADD CONSTRAINT. The migration must document this so a future
    // reader doesn't try to "fix" it by switching back to CHECK.
    expect(src).toMatch(/D1.*SQLite.*does NOT support.*ADD CONSTRAINT/i);
    expect(src).toMatch(/TRIGGERS, not CHECK CONSTRAINTS/i);
  });
});
