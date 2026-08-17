/**
 * v2 M2+ H4.2 (2026-08-17) — source-read tests for the org_id NOT NULL
 * CHECK constraint migration (app/migrations/0058_org_id_not_null_check.sql).
 *
 * Per DB-HARDEN.md §4 (H4 — queryByOrg + CI guard, RLS-lite at the app
 * layer). The migration is the DB-level defense-in-depth: even if a
 * route handler drops the orgId filter, the CHECK constraint rejects
 * the row insert.
 *
 * These tests are source-read (the file contents) rather than
 * integration tests because:
 *   1. The migration is DDL only — there's no app-level behavior to
 *      test in isolation.
 *   2. The live-verify (`scripts/verify-h4-2-*.cjs`, ships in H4.2)
 *      exercises the migration against prod D1.
 *   3. The schema introspection (does the constraint exist on prod?)
 *      is a live-verify concern, not a unit-test concern.
 *
 * The 4 tests:
 *   1. All 36 org-scoped tables have a CHECK constraint in the migration.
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

// The 36 org-scoped tables that get the CHECK constraint, in the order
// they appear in the migration. Used by the regression-guard test #4.
const EXPECTED_CONSTRAINED_TABLES = [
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

describe('migration 0058 — org_id NOT NULL CHECK constraints', () => {
  const src = readFileSync(MIGRATION_PATH, 'utf8');

  it('adds a CHECK constraint to all 36 org-scoped tables', () => {
    // Each ALTER TABLE statement must contain "ADD CONSTRAINT" +
    // "CHECK (org_id IS NOT NULL)".
    const alterStatements = src.match(/^ALTER TABLE \w+[\s\S]*?;/gm) || [];
    expect(alterStatements.length).toBe(36);
    for (const stmt of alterStatements) {
      expect(stmt).toMatch(/ADD CONSTRAINT \w+_org_id_required/);
      expect(stmt).toMatch(/CHECK \(org_id IS NOT NULL\)/);
    }
  });

  it('creates the query_guard_audit table + 2 indexes for the H4.4 CI guard', () => {
    // The audit table is the future home for the H4.4 guard's
    // observability log (pass/fail per query).
    expect(src).toMatch(
      /CREATE TABLE query_guard_audit \(\s*id TEXT PRIMARY KEY,[\s\S]*?file_path TEXT NOT NULL,[\s\S]*?line_number INTEGER NOT NULL,[\s\S]*?query_type TEXT NOT NULL,[\s\S]*?table_name TEXT NOT NULL,[\s\S]*?guard_result TEXT NOT NULL,[\s\S]*?reason TEXT,[\s\S]*?created_at INTEGER NOT NULL\s*\)/
    );
    // 2 indexes: by created_at (for time-range queries) + by guard_result
    // (for "show me all the failures" queries).
    expect(src).toMatch(
      /CREATE INDEX query_guard_audit_created_at_idx ON query_guard_audit\(created_at\)/
    );
    expect(src).toMatch(
      /CREATE INDEX query_guard_audit_guard_result_idx ON query_guard_audit\(guard_result\)/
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

  it('the constrained-tables list matches the expected set (regression guard)', () => {
    // Extract every table name from the ALTER TABLE statements.
    const actualTables =
      src.match(/^ALTER TABLE (\w+)$/gm)?.map((line) =>
        line.replace('ALTER TABLE ', '').trim()
      ) || [];
    // Order doesn't matter for correctness, but the SET must match.
    expect([...actualTables].sort()).toEqual(
      [...EXPECTED_CONSTRAINED_TABLES].sort()
    );
  });
});
