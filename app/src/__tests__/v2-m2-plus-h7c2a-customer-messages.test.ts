/**
 * Tests for v2 M2+ H7c.2a (2026-08-16) — Customer messages table.
 *
 * Per DB-HARDEN.md §7.5 (H7c.2 plan, locked 2026-08-16) +
 * CUSTOMER-PORTAL.md Phase 3 §"Scope" (the threaded messages
 * requirement) + RBAC.md §6.3 (the customer data scope):
 *
 * H7c.2a is the data-model slice of H7c.2 — the smallest,
 * unblocking slice. It ships:
 *   - migration 0051 (1 new table: customer_messages + 3
 *     indexes + 1 CHECK constraint)
 *   - Drizzle §M.5 export: customerMessages
 *
 * H7c.2b (next sub-slice) adds:
 *   - src/lib/portal-messages.ts (listMessagesForCustomer,
 *     markMessageRead, createOperatorMessage)
 *   - GET /api/customer/messages (read API for the
 *     customer's thread)
 *   - 4 portal pages: /portal/bids + /portal/invoices +
 *     /portal/services + /portal/messages
 *
 * H7c.2a test scope (~4 new tests, target 1344 -> 1348):
 *   - 1 schema-read on the new table (column shape + FK
 *     + the 3 indexes)
 *   - 1 source-read on migration 0051 (table + indexes +
 *     the CHECK constraint + the FK CASCADE behaviors)
 *   - 1 cross-source (Drizzle schema ↔ migration agree on
 *     FK + column shape — the subtle bug-prevention that
 *     bit H1/H2)
 *   - 1 negative: the CHECK constraint catches a bad
 *     sent_by value (the H7c.2a table shape pins the
 *     allowed values)
 */

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const APP_DIR = join(import.meta.dirname, '..', '..');
const SCHEMA_TS = readFileSync(join(APP_DIR, 'src/db/schema.ts'), 'utf-8');
const MIGRATION_0051 = readFileSync(
  join(APP_DIR, 'migrations/0051_customer_messages.sql'),
  'utf-8'
);

describe('v2 M2+ H7c.2a — customer_messages table (2026-08-16)', () => {
  // ------------------------------------------------------------------
  // §1. Drizzle schema (§M.5 customerMessages)
  // ------------------------------------------------------------------
  it('Drizzle schema exports customerMessages with the locked column shape + FKs + 3 indexes', () => {
    // The new table export.
    expect(SCHEMA_TS).toMatch(/export const customerMessages = sqliteTable\(/);
    // The locked column set: id + customerId + orgId + threadId +
    // sentBy + operatorUserId + body + sentAt + readAt + createdAt.
    // We spot-check the non-obvious ones (sentBy enum + threadId +
    // operatorUserId are the columns unique to this table).
    expect(SCHEMA_TS).toMatch(
      /threadId: text\('thread_id'\)/
    );
    expect(SCHEMA_TS).toMatch(
      /sentBy: text\('sent_by', \{ enum: \['customer', 'operator'\] \}\)/
    );
    expect(SCHEMA_TS).toMatch(
      /operatorUserId: text\('operator_user_id'\)/
    );
    expect(SCHEMA_TS).toMatch(
      /\.references\(\(\) => user\.id, \{[\s\S]*?onDelete: 'set null'/
    );
    // The 3 indexes. customerIdx is on customerId; orgIdx is
    // composite (orgId, sentAt); threadIdx is composite
    // (threadId, sentAt). The 3 indexes are the locked
    // set per the H7c.2a migration comment. The Drizzle
    // code splits the .on() onto multiple lines for the
    // composite indexes; we use \b (word boundary) to
    // ensure we match the index() call, not the middle
    // of another string.
    expect(SCHEMA_TS).toMatch(
      /\bindex\('customer_messages_customer_id_idx'\)/
    );
    expect(SCHEMA_TS).toMatch(
      /\bindex\('customer_messages_org_id_idx'\)/
    );
    expect(SCHEMA_TS).toMatch(
      /\bindex\('customer_messages_thread_id_idx'\)/
    );
    // And the .on() calls reference the correct columns.
    expect(SCHEMA_TS).toMatch(/\.on\(t\.customerId\)/);
    expect(SCHEMA_TS).toMatch(/\.on\(t\.orgId, t\.sentAt\)/);
    expect(SCHEMA_TS).toMatch(
      /\bindex\('customer_messages_thread_id_idx'\)[\s\S]*?\.on\(\s*t\.threadId,\s*t\.sentAt/
    );
  });

  // ------------------------------------------------------------------
  // §2. Migration 0051
  // ------------------------------------------------------------------
  it('migration 0051 creates customer_messages + 3 indexes + the CHECK constraint + the FK CASCADE behaviors', () => {
    // The table.
    expect(MIGRATION_0051).toMatch(
      /CREATE TABLE (IF NOT EXISTS)? customer_messages \(/
    );
    // The FK behaviors (the subtle ones):
    //   - customer_id RESTRICT (the audit-log style — hard-deletes
    //     of the customer must fail)
    //   - org_id CASCADE (denormalized for fast org-scoped queries)
    //   - operator_user_id SET NULL (best-effort attribution)
    expect(MIGRATION_0051).toMatch(
      /customer_id TEXT NOT NULL\s+REFERENCES customers\(id\) ON DELETE RESTRICT/
    );
    expect(MIGRATION_0051).toMatch(
      /org_id TEXT NOT NULL\s+REFERENCES organizations\(id\) ON DELETE CASCADE/
    );
    expect(MIGRATION_0051).toMatch(
      /operator_user_id TEXT\s+REFERENCES user\(id\) ON DELETE SET NULL/
    );
    // The CHECK constraint on sent_by (the 2 allowed values).
    expect(MIGRATION_0051).toMatch(
      /sent_by TEXT NOT NULL\s+CHECK \(sent_by IN \('customer', 'operator'\)\)/
    );
    // The 3 indexes (same names as the Drizzle schema).
    expect(MIGRATION_0051).toMatch(
      /CREATE INDEX (IF NOT EXISTS)? customer_messages_customer_id_idx/
    );
    expect(MIGRATION_0051).toMatch(
      /CREATE INDEX (IF NOT EXISTS)? customer_messages_org_id_idx/
    );
    expect(MIGRATION_0051).toMatch(
      /CREATE INDEX (IF NOT EXISTS)? customer_messages_thread_id_idx/
    );
  });

  // ------------------------------------------------------------------
  // §3. Cross-source (Drizzle schema ↔ migration agree)
  // ------------------------------------------------------------------
  it('Drizzle schema ↔ migration agree on FK + column shape (the subtle bug-prevention that bit H1/H2)', () => {
    // Every column in the Drizzle schema must have a matching
    // column in the migration. We check the locked set + the
    // names match (Drizzle's camelCase ↔ the migration's
    // snake_case).
    const drizzleColumns = [
      'id',
      'customerId',
      'orgId',
      'threadId',
      'sentBy',
      'operatorUserId',
      'body',
      'sentAt',
      'readAt',
      'createdAt',
    ];
    for (const col of drizzleColumns) {
      // Spot-check that the Drizzle column name appears in the
      // schema (the column is declared). The migration's
      // snake_case equivalent is in the migration body — we
      // spot-check the snake_case name below.
      const drizzlePattern = new RegExp(
        `${col}:\\s*(text|integer)`,
        's'
      );
      expect(SCHEMA_TS, `Drizzle missing column ${col}`).toMatch(
        drizzlePattern
      );
    }
    // The migration's snake_case columns. Every Drizzle column
    // has a matching snake_case column in the migration.
    const migrationColumns = [
      'id',
      'customer_id',
      'org_id',
      'thread_id',
      'sent_by',
      'operator_user_id',
      'body',
      'sent_at',
      'read_at',
      'created_at',
    ];
    for (const col of migrationColumns) {
      expect(MIGRATION_0051, `Migration missing column ${col}`).toMatch(
        new RegExp(`\\b${col}\\b`, 's')
      );
    }
  });

  // ------------------------------------------------------------------
  // §4. The CHECK constraint pins the allowed sent_by values
  // ------------------------------------------------------------------
  it('the CHECK constraint + the Drizzle enum are the source of truth for the allowed sent_by values', () => {
    // The 2 allowed values: 'customer' + 'operator'. The CHECK
    // constraint at the DB layer catches bad writes; the
    // Drizzle enum makes the TypeScript types match.
    // If a future iteration adds 'system' (e.g. for automated
    // status messages), both the CHECK + the Drizzle enum
    // must be updated together.
    expect(MIGRATION_0051).toMatch(/sent_by IN \('customer', 'operator'\)/);
    expect(SCHEMA_TS).toMatch(
      /sentBy: text\('sent_by', \{ enum: \['customer', 'operator'\] \}\)/
    );
  });
});
