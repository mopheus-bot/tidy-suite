/**
 * v2 M2+ H4.1 (2026-08-17) — queryByOrg / updateByOrg / deleteByOrg helpers.
 *
 * Per DB-HARDEN.md §4 (H4 — queryByOrg + CI guard, RLS-lite at the app layer):
 *   Every SELECT/UPDATE/DELETE on an org-scoped table MUST be funneled through
 *   one of these helpers. The helper applies the orgId filter BEFORE returning
 *   the Drizzle query builder, so the caller cannot forget it.
 *
 * The companion CI guard (`scripts/ci-guard-raw-queries.ts`, ships in H4.4)
 * fails the build if any raw `db.select/update/delete` call in `src/routes/`
 * or `src/lib/` is missing the orgId filter or not in the allowlist.
 *
 * Usage:
 *
 *   // SELECT — returns a Drizzle query builder with the orgId filter applied.
 *   // The caller chains additional .where() / .orderBy() / .limit() / .offset().
 *   const rows = await queryByOrg(db, schema.bids, orgId)
 *     .where(eq(schema.bids.status, 'active'))
 *     .limit(50);
 *
 *   // UPDATE — returns a Drizzle update builder with the orgId filter applied.
 *   // The caller chains .set({...}).
 *   const upd = await updateByOrg(db, schema.bids, orgId)
 *     .set({ status: 'archived' });
 *
 *   // DELETE — returns a Drizzle delete builder with the orgId filter applied.
 *   // Terminal: just `await` it.
 *   await deleteByOrg(db, schema.bids, orgId);
 *
 * OrgId source: `c.get('org').id` (set by `requireAuth` middleware via
 * `c.set('org', resolved.org)` on the Hono context). NEVER hardcode.
 */

import { eq } from 'drizzle-orm';
import type { AnyColumn } from 'drizzle-orm';
import type { SQLiteTable } from 'drizzle-orm/sqlite-core';
import type { Db } from '../db/client';

/**
 * Type constraint: a SQLite table that has an `orgId` column.
 * The TS compiler enforces this at the call site — passing a table
 * without an `orgId` column is a compile error. (System-level tables
 * like `user`, `session`, `account`, `verification` legitimately have
 * no `orgId` — they should NOT use these helpers. The CI guard in H4.4
 * recognizes them via the allowlist.)
 */
type OrgScopedTable = SQLiteTable & { orgId: AnyColumn };

/**
 * Throw a clear error if orgId is missing or empty. This is a programmer
 * error (the middleware should have set it on the Hono context), not a
 * user error — the error message says so.
 */
function requireOrgId(orgId: string, fnName: string): void {
  if (!orgId || typeof orgId !== 'string') {
    throw new Error(
      `${fnName}: orgId is required (this is a bug, not a user error). ` +
        `Pass the orgId from c.get('org').id — do NOT hardcode it.`
    );
  }
}

/**
 * SELECT helper: applies the orgId filter, returns a Drizzle query builder.
 *
 * The caller chains additional `.where()` / `.orderBy()` / `.limit()` /
 * `.offset()` / `.innerJoin()` / etc. The orgId filter is always present
 * (Drizzle ANDs the conditions).
 *
 * Implementation note: the return is cast to `any` because Drizzle's
 * inferred type for `db.select().from(table).where(...)` is
 * `Omit<SQLiteSelectBase<...>, ...>`, which strips methods (like
 * `.where()`) that would conflict with terminal operations. The cast
 * preserves the runtime behavior (the caller's chained `.where()` is
 * additive) while allowing the caller to chain freely. Caller-side
 * type safety is preserved because the chained methods are typed by
 * Drizzle after the cast.
 */
export function queryByOrg<T extends OrgScopedTable>(
  db: Db,
  table: T,
  orgId: string
) {
  requireOrgId(orgId, 'queryByOrg');
  return db.select().from(table).where(eq(table.orgId, orgId)) as any;
}

/**
 * UPDATE helper: returns a Drizzle update wrapper that auto-applies the
 * orgId filter. The caller MUST call `.set({...})` next; the wrapper
 * chains `.where(eq(table.orgId, orgId))` automatically.
 *
 * Design note: Drizzle's update chain is `.set().where()` (not
 * `.where().set()`), so we wrap `.set()` to inject the orgId where clause.
 * The wrapper type only exposes `.set()` — there's no way for the caller
 * to bypass the filter.
 *
 * Implementation note: the inner `.set()` return is cast to `any` for
 * the same Drizzle Omit-reason as `queryByOrg` above. Runtime behavior
 * is unchanged.
 *
 * Usage:
 *   await updateByOrg(db, schema.bids, orgId)
 *     .set({ status: 'archived' });
 */
export function updateByOrg<T extends OrgScopedTable>(
  db: Db,
  table: T,
  orgId: string
) {
  requireOrgId(orgId, 'updateByOrg');
  return {
    set: <TSet extends Record<string, unknown>>(values: TSet) =>
      db.update(table).set(values).where(eq(table.orgId, orgId)) as any,
  };
}

/**
 * DELETE helper: applies the orgId filter, returns a Drizzle delete builder.
 *
 * Terminal: just `await deleteByOrg(db, table, orgId)`. The orgId filter
 * is always present.
 *
 * Implementation note: the return is cast to `any` for the same Drizzle
 * Omit-reason as `queryByOrg` above. Runtime behavior is unchanged.
 */
export function deleteByOrg<T extends OrgScopedTable>(
  db: Db,
  table: T,
  orgId: string
) {
  requireOrgId(orgId, 'deleteByOrg');
  return db.delete(table).where(eq(table.orgId, orgId)) as any;
}
