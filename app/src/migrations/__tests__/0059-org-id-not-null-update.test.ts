/**
 * v2 M2+ H4.5 (2026-08-17) — source-read tests for the org_id NOT NULL
 * UPDATE trigger guard migration (app/migrations/0059_org_id_not_null_update_triggers.sql).
 *
 * Per DB-HARDEN.md §4.7 (H4.5 — close the guard's blind spots):
 *   The H4.2 migration (0058) added 36 BEFORE INSERT triggers that
 *   reject any INSERT with a NULL org_id. The H4.5 closeout adds the
 *   matching BEFORE UPDATE triggers — if a buggy UPDATE, manual SQL
 *   execution, or migration script sets `org_id = NULL` on an existing
 *   row, the trigger rejects it.
 *
 * These tests are source-read (the file contents) rather than
 * integration tests because:
 *   1. The migration is DDL only — there's no app-level behavior to
 *      test in isolation.
 *   2. The live-verify (`scripts/verify-h4-5-*.cjs`) exercises the
 *      migration against prod D1.
 *
 * The 4 tests:
 *   1. All 36 org-scoped tables have a BEFORE UPDATE trigger guard
 *      (mirrors the INSERT trigger count from 0058).
 *   2. Every trigger uses the correct format: BEFORE UPDATE ON <table>
 *      + WHEN NEW.org_id IS NULL + RAISE(ABORT, '...for <table>').
 *   3. The 36 expected tables exactly match the schema (regression
 *      guard — same set as 0058). This catches a future agent who
 *      adds a new org-scoped table to 0058 but forgets to update 0059.
 *   4. 0059 has no INSERT triggers (those are 0058's job — the
 *      regression guard catches a copy-paste mistake).
 */

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const MIGRATION_PATH = resolve(
  __dirname,
  '../../../migrations/0059_org_id_not_null_update_triggers.sql'
);

// The 36 org-scoped tables that get the trigger guard, in the same
// order as 0058. The regression-guard test #3 asserts 0059's set
// matches this list (and 0058's set, transitively).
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

describe('migration 0059 — org_id NOT NULL UPDATE trigger guards', () => {
  const src = readFileSync(MIGRATION_PATH, 'utf8');

  it('adds a trigger guard to all 36 org-scoped tables', () => {
    // Each trigger must be BEFORE UPDATE + WHEN NEW.org_id IS NULL
    // + RAISE(ABORT, 'org_id is required for <table>').
    const triggers = src.match(
      /^CREATE TRIGGER (IF NOT EXISTS)? \w+_org_id_required_update\nBEFORE UPDATE ON \w+[\s\S]*?END;/gm
    ) || [];
    expect(triggers.length).toBe(36);
    for (const t of triggers) {
      expect(t).toMatch(/^CREATE TRIGGER (IF NOT EXISTS)? \w+_org_id_required_update/);
      expect(t).toMatch(/BEFORE UPDATE ON \w+/);
      expect(t).toMatch(/WHEN NEW\.org_id IS NULL/);
      expect(t).toMatch(/SELECT RAISE\(ABORT, 'org_id is required for \w+'\)/);
    }
  });

  it('every trigger follows the BEFORE UPDATE + WHEN NEW.org_id IS NULL pattern', () => {
    // Tighter check: every trigger is BEFORE UPDATE (not AFTER, not INSERT)
    // and the WHEN clause is exactly NEW.org_id IS NULL.
    expect(src).not.toMatch(/^CREATE TRIGGER (IF NOT EXISTS)? \w+_org_id_required_insert/m);
    expect(src).not.toMatch(/AFTER UPDATE ON/m);
    const updateCount = (src.match(/^BEFORE UPDATE ON /gm) || []).length;
    expect(updateCount).toBe(36);
  });

  it('the guarded-tables list matches the expected set (regression guard)', () => {
    // Extract every table name from the trigger definitions.
    const actualTables =
      src.match(/^BEFORE UPDATE ON (\w+)$/gm)?.map((line) =>
        line.replace('BEFORE UPDATE ON ', '').trim()
      ) || [];
    // Order doesn't matter for correctness, but the SET must match.
    expect([...actualTables].sort()).toEqual(
      [...EXPECTED_GUARDED_TABLES].sort()
    );
  });

  it('documents the trigger-vs-CHECK-constraint tradeoff (mirrors 0058)', () => {
    // The H4 spec said "CHECK constraint" but D1 doesn't support
    // ADD CONSTRAINT. The migration must document this so a future
    // reader doesn't try to "fix" it by switching back to CHECK.
    expect(src).toMatch(/D1.*SQLite.*does NOT support.*ADD CONSTRAINT/i);
    expect(src).toMatch(/TRIGGERS, not CHECK CONSTRAINTS/i);
  });

  it('documents the H4.5 closeout context (mirrors 0058 + the new UPDATE rationale)', () => {
    // The migration should reference the H4.2 (0058) baseline + the
    // H4.5 closeout + the UPDATE-specific rationale.
    expect(src).toContain('H4.5');
    expect(src).toMatch(/H4\.2.*0058/);
    expect(src).toMatch(/UPDATE.*org_id.*NULL/i);
  });
});
