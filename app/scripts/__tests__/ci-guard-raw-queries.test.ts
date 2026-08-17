/**
 * v2 M2+ H4.4 (2026-08-17) — tests for the CI guard script.
 *
 * Per DB-HARDEN.md §4 (H4 — queryByOrg + CI guard). The guard is
 * `app/scripts/ci-guard-raw-queries.ts` — it statically scans
 * `src/routes/` + `src/lib/` for raw `db.select/update/delete` calls
 * on org-scoped tables and fails the build if any are found outside
 * the allowlist.
 *
 * These tests:
 *   1. The script file exists + exports the expected entry point.
 *   2. The package.json `lint:queries` script is wired in.
 *   3. The `test` script chains `lint:queries` as a pre-step.
 *   4. The guard's allowlist is the 5 expected tables.
 *   5. Running the guard against the current codebase PASSES
 *      (no offenders) — this is the regression guard for H4.3.
 *   6. A negative test: if a raw query is added to a file in the
 *      allowlist, the guard still passes. If it's added to a
 *      non-allowlist table, the guard fails.
 *
 * The 6th test creates a temporary file with a raw query on a
 * non-allowed table, runs the guard, asserts the exit code is 1,
 * and cleans up. This proves the guard actually fires.
 */

import { describe, it, expect } from 'vitest';
import { readFileSync, writeFileSync, unlinkSync, existsSync } from 'node:fs';
import { execSync } from 'node:child_process';
import { resolve, join } from 'node:path';
import { tmpdir } from 'node:os';

const APP_ROOT = resolve(__dirname, '../..');
const SCRIPT_PATH = resolve(APP_ROOT, 'scripts/ci-guard-raw-queries.ts');
const PACKAGE_JSON_PATH = resolve(APP_ROOT, 'package.json');
const ROUTES_DIR = resolve(APP_ROOT, 'src/routes');

function readScript(): string {
  return readFileSync(SCRIPT_PATH, 'utf8');
}

function readPackageJson(): { scripts: Record<string, string> } {
  return JSON.parse(readFileSync(PACKAGE_JSON_PATH, 'utf8'));
}

function runGuard(): { stdout: string; status: number } {
  try {
    const stdout = execSync('node --import tsx scripts/ci-guard-raw-queries.ts', {
      cwd: APP_ROOT,
      encoding: 'utf8',
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    return { stdout, status: 0 };
  } catch (e: any) {
    // e.stdout is what the guard printed, e.status is the exit code.
    return { stdout: (e.stdout || '') + (e.stderr || ''), status: e.status || 1 };
  }
}

describe('CI guard for raw org-scoped queries (H4.4)', () => {
  it('the script file exists at app/scripts/ci-guard-raw-queries.ts', () => {
    expect(existsSync(SCRIPT_PATH)).toBe(true);
  });

  it('the script defines the 5 expected allowed tables (areas, bidLineItems, invoiceLineItems, payments, user)', () => {
    const src = readScript();
    // Each allowed table must appear in the ALLOWED_RAW_TABLES set.
    for (const t of [
      'schema.areas',
      'schema.bidLineItems',
      'schema.invoiceLineItems',
      'schema.payments',
      'schema.user',
    ]) {
      expect(src).toContain(t);
    }
  });

  it('the script excludes the db-safety helper file (so the helper\'s own raw calls are not flagged)', () => {
    const src = readScript();
    expect(src).toMatch(/EXCLUDED_FILES[\s\S]*db-safety\.ts/);
  });

  it('the package.json `lint:queries` script is wired in', () => {
    const pkg = readPackageJson();
    expect(pkg.scripts['lint:queries']).toBeDefined();
    expect(pkg.scripts['lint:queries']).toContain('ci-guard-raw-queries');
  });

  it('the `test` script chains `lint:queries` as a pre-step', () => {
    const pkg = readPackageJson();
    const testScript = pkg.scripts['test'];
    expect(testScript).toBeDefined();
    expect(testScript!).toContain('lint:queries');
    // The test script should run lint:queries BEFORE vitest.
    const queriesIdx = testScript!.indexOf('lint:queries');
    const vitestIdx = testScript!.indexOf('vitest');
    expect(queriesIdx).toBeLessThan(vitestIdx);
  });

  it('running the guard against the current codebase PASSES (no offenders)', () => {
    const result = runGuard();
    expect(result.status).toBe(0);
    expect(result.stdout).toMatch(/PASS|no raw queries on org-scoped tables/);
    // The summary should show the 5 allowed tables have at least 1
    // raw query each (proves the allowlist is in active use, not
    // dead code).
    expect(result.stdout).toMatch(/schema\.areas: \d+ hit/);
    expect(result.stdout).toMatch(/schema\.bidLineItems: \d+ hit/);
    expect(result.stdout).toMatch(/schema\.invoiceLineItems: \d+ hit/);
    expect(result.stdout).toMatch(/schema\.payments: \d+ hit/);
    expect(result.stdout).toMatch(/schema\.user: \d+ hit/);
  });

  it('a raw query on a non-allowed table FAILS the guard (negative test)', () => {
    // Create a temporary file in src/routes/ with a raw query on
    // `schema.bids` (an org-scoped table that's NOT in the allowlist).
    // The guard should detect it and exit with code 1.
    const tmpFile = join(ROUTES_DIR, '__ci_guard_negative_test.ts');
    const originalContent = existsSync(tmpFile) ? readFileSync(tmpFile, 'utf8') : null;
    writeFileSync(
      tmpFile,
      `// CI guard negative test fixture — should be removed by the test cleanup.
import { eq } from 'drizzle-orm';
import * as schema from '../db/schema';

export async function badRawQuery(db: any) {
  // This raw query is on schema.bids (an org-scoped table) and
  // doesn't use the queryByOrg helper. The CI guard MUST flag it.
  return await db.select().from(schema.bids).where(eq(schema.bids.id, 'x'));
}
`,
      'utf8'
    );
    try {
      const result = runGuard();
      expect(result.status).toBe(1);
      expect(result.stdout).toMatch(/OFFENDERS/);
      expect(result.stdout).toMatch(/schema\.bids/);
      expect(result.stdout).toMatch(/__ci_guard_negative_test\.ts/);
    } finally {
      // Cleanup: remove the temporary file
      if (existsSync(tmpFile)) unlinkSync(tmpFile);
    }
  });

  it('a raw query on an allowed table PASSES the guard (positive test)', () => {
    // Create a temporary file in src/routes/ with a raw query on
    // `schema.areas` (an indirectly-scoped table IN the allowlist).
    // The guard should accept it.
    const tmpFile = join(ROUTES_DIR, '__ci_guard_positive_test.ts');
    writeFileSync(
      tmpFile,
      `// CI guard positive test fixture — should be removed by the test cleanup.
export async function okRawQuery(db: any) {
  // This raw query is on schema.areas (in ALLOWED_RAW_TABLES).
  // The CI guard should accept it.
  return await db.select().from(schema.areas);
}
`,
      'utf8'
    );
    try {
      const result = runGuard();
      expect(result.status).toBe(0);
      // The allowed section should mention schema.areas with at
      // least 1 hit.
      expect(result.stdout).toMatch(/schema\.areas: \d+ hit/);
    } finally {
      if (existsSync(tmpFile)) unlinkSync(tmpFile);
    }
  });
});
