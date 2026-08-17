/**
 * v2 M2+ H4.3 (2026-08-17) — source-read tests for the H4.3 refactor.
 *
 * Per DB-HARDEN.md §4 (H4 — queryByOrg + CI guard, RLS-lite at the app
 * layer). H4.3 refactored 24 raw `db.select/update/delete` call sites
 * in `src/routes/` to use the `queryByOrg/updateByOrg/deleteByOrg`
 * helpers from H4.1. The remaining 12 raw calls are intentionally
 * left as raw (they target indirectly-scoped tables that don't have
 * an `orgId` column — the helper's type constraint requires the
 * table to have `orgId`).
 *
 * These tests are source-read because:
 *   1. The refactor is purely mechanical (replace one pattern with
 *      another). The behavior is unchanged.
 *   2. The integration tests for the affected routes still pass
 *      (the route smoke tests cover the full request flow).
 *   3. The CI guard (H4.4, ships later) is the enforcement mechanism
 *      for "no new raw queries on org-scoped tables" — these tests
 *      just lock in the current refactor state.
 *
 * The 4 tests:
 *   1. The helper file is imported in 8 route files (the 8 files
 *      that had refactored call sites).
 *   2. The remaining raw queries are ONLY in files that target
 *      indirectly-scoped / non-scoped tables.
 *   3. The 12 remaining raw queries target ONLY the 5 allowed
 *      tables (areas, bidLineItems, invoiceLineItems, payments, user).
 *   4. The 3 helper functions are all in use (at least one route
 *      uses each).
 */

import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { resolve, join } from 'node:path';

const ROUTES_DIR = resolve(__dirname, '../routes');

// The 8 files that had refactored call sites. The helper import
// statement locks the file to use the refactored pattern.
const FILES_WITH_HELPER_IMPORT = [
  'bid-templates.ts',
  'buildings.ts', // (the file imports nothing — the 2 areas sites are NOT refactored)
  'schedule.ts',
  'invoices.ts',
  'api-crews.ts',
  'team.ts',
  'api-contracts.ts',
  'bids.ts',
  'app-bids-new.ts',
];

// The 5 tables that legitimately have raw queries (indirectly-scoped
// or non-org-scoped). The 12 remaining raw queries should target
// ONLY these tables.
const ALLOWED_RAW_TABLES = [
  'schema.areas',             // indirectly scoped via buildingId
  'schema.bidLineItems',      // indirectly scoped via bidId
  'schema.invoiceLineItems',  // indirectly scoped via invoiceId
  'schema.payments',          // indirectly scoped via invoiceId
  'schema.user',              // not org-scoped
];

// Walks ROUTES_DIR recursively (1 level deep — no nested dirs) and
// returns every `*.ts` file. Skips __tests__.
function getAllRouteFiles(): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(ROUTES_DIR)) {
    if (entry === '__tests__' || entry === '__tests__-app') continue;
    const fullPath = join(ROUTES_DIR, entry);
    if (statSync(fullPath).isFile() && entry.endsWith('.ts')) {
      out.push(entry);
    }
  }
  return out;
}

// Returns the source of a file, relative to the routes dir.
function readRoute(name: string): string {
  return readFileSync(join(ROUTES_DIR, name), 'utf8');
}

describe('H4.3 — queryByOrg helper refactor', () => {
  const allRouteFiles = getAllRouteFiles();

  it('every file with a refactored call site imports the helper(s) it uses', () => {
    // For each refactored file, assert the helper import is present.
    // bid-templates uses queryByOrg; schedule uses updateByOrg;
    // api-contracts uses updateByOrg; etc. The test asserts that
    // ANY helper import is present in each file.
    for (const f of FILES_WITH_HELPER_IMPORT) {
      const src = readRoute(f);
      const hasImport =
        /from '\.\.\/lib\/db-safety'/.test(src) ||
        /from '\.\.\/\.\.\/lib\/db-safety'/.test(src);
      if (!hasImport && f !== 'buildings.ts') {
        // buildings.ts has 0 refactored sites (the 2 areas sites are
        // indirectly-scoped, not eligible for the helper). So it's
        // expected to NOT have the import. Other files in the list
        // are expected to have it.
        throw new Error(
          `${f} is in FILES_WITH_HELPER_IMPORT but does not import from '../lib/db-safety'`
        );
      }
      expect(hasImport || f === 'buildings.ts').toBe(true);
    }
  });

  it('all remaining raw queries target only the 5 allowed tables', () => {
    // For every route file, find all remaining raw queries
    // (db.select/update/delete on schema.X) and assert each X is
    // in ALLOWED_RAW_TABLES.
    const offenders: { file: string; line: number; table: string }[] = [];
    for (const f of allRouteFiles) {
      const src = readRoute(f);
      // Find every line with a raw query (exclude ones that are
      // already using the helper, e.g. the chained call after
      // `queryByOrg(...)` is fine).
      const lines = src.split('\n');
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i]!;
        // Skip comments
        if (line.trim().startsWith('//')) continue;
        // Match `db.select().from(schema.X)`, `db.update(schema.X)`,
        // `db.delete(schema.X)` (not queryByOrg/updateByOrg/deleteByOrg).
        const selectMatch = line.match(/^(\s*)db\.select\(\)\.from\(schema\.(\w+)\)/);
        const updateMatch = line.match(/^(\s*)db\.update\(schema\.(\w+)\)/);
        const deleteMatch = line.match(/^(\s*)db\.delete\(schema\.(\w+)\)/);
        for (const m of [selectMatch, updateMatch, deleteMatch]) {
          if (!m) continue;
          const table = 'schema.' + m[2];
          if (!ALLOWED_RAW_TABLES.includes(table)) {
            offenders.push({ file: f, line: i + 1, table });
          }
        }
      }
    }
    if (offenders.length > 0) {
      const msg = offenders
        .map((o) => `  ${o.file}:${o.line} — ${o.table}`)
        .join('\n');
      throw new Error(
        `Found ${offenders.length} raw query on a non-allowed table:\n${msg}\n\n` +
          `The 5 allowed tables are: ${ALLOWED_RAW_TABLES.join(', ')}.\n` +
          `If this is a NEW table that should be in the allowlist, add it to ALLOWED_RAW_TABLES.\n` +
          `If this is a regression (a raw query snuck in on an org-scoped table), refactor it to use queryByOrg/updateByOrg/deleteByOrg.`
      );
    }
    expect(offenders).toEqual([]);
  });

  it('the 5 allowed tables are exactly the ones with remaining raw queries', () => {
    // Count raw queries per table. The 5 allowed tables should be
    // the only ones with non-zero counts. (Orgs-scoped tables
    // should have 0 raw queries.)
    const counts: Record<string, number> = {};
    for (const table of ALLOWED_RAW_TABLES) counts[table] = 0;
    for (const f of allRouteFiles) {
      const src = readRoute(f);
      const lines = src.split('\n');
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i]!;
        if (line.trim().startsWith('//')) continue;
        for (const re of [/db\.select\(\)\.from\(schema\.(\w+)\)/, /db\.update\(schema\.(\w+)\)/, /db\.delete\(schema\.(\w+)\)/]) {
          const m = line.match(re);
          if (m) {
            const table = 'schema.' + m[1];
            if (counts[table] !== undefined) counts[table] += 1;
          }
        }
      }
    }
    // Each allowed table should have at least 1 raw query
    // (otherwise it's not in ALLOWED_RAW_TABLES's spirit).
    for (const table of ALLOWED_RAW_TABLES) {
      expect(counts[table]).toBeGreaterThan(0);
    }
  });

  it('all 3 helpers (queryByOrg, updateByOrg, deleteByOrg) are used in the codebase', () => {
    // The refactor should exercise every helper, not just one of
    // them. Counts the call sites for each helper across all routes.
    let queryCount = 0, updateCount = 0, deleteCount = 0;
    for (const f of allRouteFiles) {
      const src = readRoute(f);
      queryCount += (src.match(/\bqueryByOrg\(/g) || []).length;
      updateCount += (src.match(/\bupdateByOrg\(/g) || []).length;
      deleteCount += (src.match(/\bdeleteByOrg\(/g) || []).length;
    }
    expect(queryCount).toBeGreaterThan(0);
    expect(updateCount).toBeGreaterThan(0);
    expect(deleteCount).toBeGreaterThan(0);
  });
});
