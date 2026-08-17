/**
 * v2 M2+ H4.1 (2026-08-17) — unit tests for the queryByOrg / updateByOrg /
 * deleteByOrg helpers (app/src/lib/db-safety.ts).
 *
 * Per DB-HARDEN.md §4 (H4 — queryByOrg + CI guard, RLS-lite at the app
 * layer). The helper is the load-bearing piece of H4: every SELECT /
 * UPDATE / DELETE on an org-scoped table is funneled through it, the
 * orgId filter is applied before the builder is returned, and the caller
 * cannot forget it.
 *
 * These tests cover the unit-level contract:
 *   1. queryByOrg applies the orgId filter (the .where() is called with
 *      an eq() that stringifies to include the orgId value + the column
 *      name from the table).
 *   2. queryByOrg throws when orgId is empty/null/undefined.
 *   3. updateByOrg returns a wrapper whose .set() chains the orgId where.
 *   4. updateByOrg throws when orgId is empty.
 *   5. deleteByOrg applies the orgId filter.
 *   6. deleteByOrg throws when orgId is empty.
 *   7. Source-read: the file exists + exports the 3 helpers (locks the
 *      file in place so a refactor doesn't accidentally drop the exports).
 *
 * The CI guard (scripts/ci-guard-raw-queries.ts, ships in H4.4) is what
 * actually prevents raw queries from leaking in — these tests are the
 * unit-level safety net that the helper itself does the right thing.
 */

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  queryByOrg,
  updateByOrg,
  deleteByOrg,
} from '../db-safety';
import * as schema from '../../db/schema';

// ---------------------------------------------------------------------------
// Mock Drizzle db — a chainable proxy that records what was called.
// We use a real schema table (schema.bids) so the column types match.
// ---------------------------------------------------------------------------

type CallRecord = { method: string; args: unknown[] };

function makeMockDb() {
  const calls: CallRecord[] = [];

  // Recursive chainable: every method records the call + returns a
  // builder proxy. The proxy is also a thenable (so `await` works).
  const builder: any = new Proxy(
    {},
    {
      get(_target, prop) {
        if (prop === 'then') {
          return (resolveFn: (v: unknown) => void) => resolveFn('__terminal__');
        }
        if (prop === 'catch' || prop === 'finally' || prop === Symbol.iterator) {
          return undefined;
        }
        return (...args: unknown[]) => {
          calls.push({ method: String(prop), args });
          return builder;
        };
      },
    }
  );

  const db: any = {
    select: (...args: unknown[]) => {
      calls.push({ method: 'select', args });
      return builder;
    },
    update: (...args: unknown[]) => {
      calls.push({ method: 'update', args });
      return builder;
    },
    delete: (...args: unknown[]) => {
      calls.push({ method: 'delete', args });
      return builder;
    },
    _calls: calls,
  };
  return db;
}

/**
 * Extract the column name + value from a Drizzle eq() SQL object
 * (the first arg passed to .where()). Drizzle's queryChunks is
 * ['', columnRef, ' = ', valueRef] for a binary eq — we pull the
 * column name from the column ref and the value from the value ref.
 *
 * Returns { columnName, value } or null if the shape doesn't match.
 */
function extractEq(sqlObj: any): { columnName: string; value: string } | null {
  const chunks = sqlObj?.queryChunks;
  if (!Array.isArray(chunks)) return null;
  // Find the column chunk (has a `name` like 'org_id') and the value
  // chunk (has a string `value`).
  let columnName: string | null = null;
  let value: string | null = null;
  for (const chunk of chunks) {
    if (chunk && typeof chunk === 'object' && typeof chunk.name === 'string') {
      columnName = chunk.name;
    } else if (chunk && typeof chunk === 'object' && typeof chunk.value === 'string') {
      // Skip the ' = ' separator (single-char string)
      if (chunk.value !== ' = ' && chunk.value !== '') {
        value = chunk.value;
      }
    }
  }
  if (columnName && value !== null) {
    return { columnName, value };
  }
  return null;
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('queryByOrg', () => {
  it('applies the orgId filter via .where(eq(table.orgId, orgId))', async () => {
    const db = makeMockDb();
    // Call the helper — the mock db records .select().from().where().
    queryByOrg(db, schema.bids, 'org_test_123');
    const methodCalls = db._calls.map((c: CallRecord) => c.method);
    expect(methodCalls[0]).toBe('select');
    expect(methodCalls).toContain('from');
    expect(methodCalls).toContain('where');
    // Find the helper's .where() (the first one, right after .from()).
    const fromIdx = methodCalls.indexOf('from');
    const helperWhereIdx = methodCalls.findIndex(
      (m: string, i: number) => m === 'where' && i > fromIdx
    );
    expect(helperWhereIdx).toBeGreaterThan(fromIdx);
    const helperWhere = db._calls[helperWhereIdx]!;
    const extracted = extractEq(helperWhere.args[0]);
    expect(extracted).not.toBeNull();
    expect(extracted!.columnName).toBe('org_id');
    expect(extracted!.value).toBe('org_test_123');
  });

  it('accepts an optional `fields` arg for typed field projection (H4.5)', () => {
    // H4.5: queryByOrg now takes an optional 4th arg `fields` for
    // typed field projection (e.g. COUNT(*)s, "just one column" reads).
    // The fields arg is passed to db.select(fields), the orgId filter
    // is still applied via .where().
    const db = makeMockDb();
    const fields = { n: 'count_star' as unknown as any };
    queryByOrg(db, schema.bids, 'org_test_123', fields);
    const methodCalls = db._calls.map((c: CallRecord) => c.method);
    // The first call is .select(<fields>) — not .select() (empty).
    const selectCall = db._calls.find((c: CallRecord) => c.method === 'select');
    expect(selectCall).toBeDefined();
    expect(selectCall!.args[0]).toBe(fields);
    // The chain still includes .from() + .where() with the orgId filter.
    expect(methodCalls).toContain('from');
    expect(methodCalls).toContain('where');
    const fromIdx = methodCalls.indexOf('from');
    const helperWhereIdx = methodCalls.findIndex(
      (m: string, i: number) => m === 'where' && i > fromIdx
    );
    expect(helperWhereIdx).toBeGreaterThan(fromIdx);
    const extracted = extractEq(db._calls[helperWhereIdx]!.args[0]);
    expect(extracted).not.toBeNull();
    expect(extracted!.columnName).toBe('org_id');
    expect(extracted!.value).toBe('org_test_123');
  });

  it('throws when orgId is empty string', () => {
    const db = makeMockDb();
    expect(() => queryByOrg(db, schema.bids, '')).toThrow(
      /queryByOrg: orgId is required/
    );
  });

  it('throws when orgId is undefined', () => {
    const db = makeMockDb();
    expect(() =>
      queryByOrg(db, schema.bids, undefined as unknown as string)
    ).toThrow(/queryByOrg: orgId is required/);
  });

  it('throws when orgId is null', () => {
    const db = makeMockDb();
    expect(() =>
      queryByOrg(db, schema.bids, null as unknown as string)
    ).toThrow(/queryByOrg: orgId is required/);
  });
});

describe('updateByOrg', () => {
  it('chains .set() with the orgId where clause', async () => {
    const db = makeMockDb();
    // The wrapper exposes .set() which auto-chains .where(eq(orgId)).
    const upd = updateByOrg(db, schema.bids, 'org_test_456');
    expect(typeof upd.set).toBe('function');
    // Call .set() — should hit db.update() + .set() + .where().
    await upd.set({ status: 'archived' });
    const methodCalls = db._calls.map((c: CallRecord) => c.method);
    expect(methodCalls[0]).toBe('update');
    expect(methodCalls).toContain('set');
    expect(methodCalls).toContain('where');
    // The .where() call (after the .set()) should include the orgId.
    const whereCalls = db._calls.filter((c: CallRecord) => c.method === 'where');
    expect(whereCalls.length).toBeGreaterThan(0);
    const extracted = extractEq(whereCalls[0]!.args[0]);
    expect(extracted).not.toBeNull();
    expect(extracted!.columnName).toBe('org_id');
    expect(extracted!.value).toBe('org_test_456');
  });

  it('throws when orgId is empty', () => {
    const db = makeMockDb();
    expect(() => updateByOrg(db, schema.bids, '')).toThrow(
      /updateByOrg: orgId is required/
    );
  });
});

describe('deleteByOrg', () => {
  it('applies the orgId filter via .where(eq(table.orgId, orgId))', async () => {
    const db = makeMockDb();
    // Drizzle's db.delete(table) is db.delete().where(...) — no .from() step.
    await deleteByOrg(db, schema.bids, 'org_test_789');
    const methodCalls = db._calls.map((c: CallRecord) => c.method);
    expect(methodCalls[0]).toBe('delete');
    expect(methodCalls).toContain('where');
    // The .where() call includes the orgId.
    const whereCalls = db._calls.filter((c: CallRecord) => c.method === 'where');
    expect(whereCalls.length).toBeGreaterThan(0);
    const extracted = extractEq(whereCalls[0]!.args[0]);
    expect(extracted).not.toBeNull();
    expect(extracted!.columnName).toBe('org_id');
    expect(extracted!.value).toBe('org_test_789');
  });

  it('throws when orgId is empty', () => {
    const db = makeMockDb();
    expect(() => deleteByOrg(db, schema.bids, '')).toThrow(
      /deleteByOrg: orgId is required/
    );
  });
});

// ---------------------------------------------------------------------------
// Source-read tests: lock the file shape so a refactor can't drop the
// exports. The CI guard (H4.4) builds on these exports; if they go
// missing, the guard's import will fail to typecheck.
// ---------------------------------------------------------------------------

describe('db-safety module — source-read', () => {
  const dbSafetyPath = resolve(__dirname, '../db-safety.ts');

  it('exports queryByOrg, updateByOrg, and deleteByOrg', () => {
    const src = readFileSync(dbSafetyPath, 'utf8');
    expect(src).toMatch(/export function queryByOrg\b/);
    expect(src).toMatch(/export function updateByOrg\b/);
    expect(src).toMatch(/export function deleteByOrg\b/);
  });

  it('the require-orgId assertion is in place (guards the 3 exports)', () => {
    const src = readFileSync(dbSafetyPath, 'utf8');
    // The requireOrgId function checks for empty/null/undefined.
    // This is the programmer-error guard that prevents the caller
    // from passing an empty orgId.
    expect(src).toMatch(/function requireOrgId\b/);
    expect(src).toMatch(/this is a bug, not a user error/);
    // All 3 helpers must call requireOrgId with their own name.
    expect(src).toMatch(/requireOrgId\(orgId, 'queryByOrg'\)/);
    expect(src).toMatch(/requireOrgId\(orgId, 'updateByOrg'\)/);
    expect(src).toMatch(/requireOrgId\(orgId, 'deleteByOrg'\)/);
  });
});
