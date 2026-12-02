/**
 * (2026-08-17) + (2026-08-17) — tests for the CI guard script.
 *
 * Per docs/SECURITY-POSTURE.md (queryByOrg + CI guard). The guard is
 * `app/scripts/ci-guard-raw-queries.ts` — it statically scans
 * `src/routes/` + `src/lib/` + `src/cron.ts` for raw
 * `db.select/update/delete/insert` calls on org-scoped tables and
 * fails the build if any are found outside the allowlist or the
 * /* @allow-raw * / escape hatch.
 *
 * Added: extended Pattern 1 (typed selects), INSERT pattern with
 * orgId check, the @allow-raw escape hatch, src/cron.ts in SCAN_DIRS.
 *
 * These tests cover the contract + the additions.
 */

import { describe, it, expect } from 'vitest';
import { readFileSync, writeFileSync, unlinkSync, existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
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

// The guard prints one line per raw-query hit, so its output grows with the
// codebase. The buffer is set generously so a busy codebase can never trip
// the child-process output limit.
const GUARD_MAX_BUFFER = 16 * 1024 * 1024; // 16 MB

/**
 * Runs the guard as a child process and captures its output.
 *
 * `spawnSync` is used rather than `execSync` so that the exit status is
 * reported explicitly (instead of being inferred from a thrown error) and so
 * `maxBuffer` can be set. The guard writes to a pipe, and on POSIX pipe
 * writes are asynchronous — the guard script sets `process.exitCode` (not
 * `process.exit()`) so its output is flushed before the process ends and the
 * capture is never truncated.
 */
function runGuard(): { stdout: string; stderr: string; status: number } {
  const result = spawnSync(
    process.execPath,
    ['--import', 'tsx', 'scripts/ci-guard-raw-queries.ts'],
    {
      cwd: APP_ROOT,
      encoding: 'utf8',
      maxBuffer: GUARD_MAX_BUFFER,
    }
  );
  const stderr = result.stderr ?? '';
  return {
    stdout: result.stdout ?? '',
    stderr: result.error ? `${stderr}\n${result.error.message}` : stderr,
    // `status` is null when the child was killed by a signal.
    status: result.status ?? 1,
  };
}

describe('CI guard for raw org-scoped queries', () => {
  it('the script file exists at app/scripts/ci-guard-raw-queries.ts', () => {
    expect(existsSync(SCRIPT_PATH)).toBe(true);
  });

  it('The script defines the expected allowed tables (12 in: 5 from + organizations + 6 auth/session/templates)', () => {
    const src = readScript();
    // Set (5)
    for (const t of [
      'schema.areas',
      'schema.bidLineItems',
      'schema.invoiceLineItems',
      'schema.payments',
      'schema.user',
    ]) {
      expect(src).toContain(t);
    }
    // Additions (7)
    for (const t of [
      'schema.organizations',
      'schema.serviceProviderAssignments',
      'schema.serviceProviderCredentials',
      'schema.serviceProviderSessions',
      'schema.customerPortalSessions',
      'schema.customerCredentials',
      'schema.buildingTemplates',
    ]) {
      expect(src).toContain(t);
    }
  });

  it('the script excludes the db-safety helper file (so the helper\'s own raw calls are not flagged)', () => {
    const src = readScript();
    expect(src).toMatch(/EXCLUDED_FILES[\s\S]*db-safety\.ts/);
  });

  it('Src/cron.ts is in the scan list (addition)', () => {
    const src = readScript();
    expect(src).toContain('SCAN_FILES');
    expect(src).toContain('src/cron.ts');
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
    // The semantic result first: the guard must report zero offenders.
    expect(result.stdout, `guard stderr:\n${result.stderr}`).toMatch(/Offenders:\s+0/);
    expect(result.stdout, `guard stderr:\n${result.stderr}`).toMatch(/PASS|no raw queries on org-scoped tables/);
    // The output should mention the allowlist tables with their kind
    // (format: "schema.areas (delete): 4 hit(s)").
    expect(result.stdout).toMatch(/schema\.areas \((?:select|update|delete|insert)\): \d+ hit/);
    expect(result.stdout).toMatch(/schema\.bidLineItems \((?:select|update|delete|insert)\): \d+ hit/);
    expect(result.stdout).toMatch(/schema\.invoiceLineItems \((?:select|update|delete|insert)\): \d+ hit/);
    expect(result.stdout).toMatch(/schema\.payments \((?:select|update|delete|insert)\): \d+ hit/);
    expect(result.stdout).toMatch(/schema\.user \((?:select|update|delete|insert)\): \d+ hit/);
    // Organizations is now in the allowlist.
    expect(result.stdout).toMatch(/schema\.organizations \((?:select|update|delete|insert)\): \d+ hit/);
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
      // least 1 hit (format includes the kind).
      expect(result.stdout).toMatch(/schema\.areas \((?:select|update|delete|insert)\): \d+ hit/);
    } finally {
      if (existsSync(tmpFile)) unlinkSync(tmpFile);
    }
  });

  // ---------------------------------------------------------------------
  // New tests for the 4 guard improvements
  // ---------------------------------------------------------------------

  it('A typed `db.select({...fields...})` on a non-allowlist table FAILS', () => {
    // Pattern 1 was extended to match `db.select(<any-args>).from(schema.X)`.
    // A typed select on schema.bids (not in allowlist) must FAIL.
    const tmpFile = join(ROUTES_DIR, '__ci_guard_typed_select_test.ts');
    writeFileSync(
      tmpFile,
      `// CI guard typed-select test fixture — should be removed by the test cleanup.
import * as schema from '../db/schema';

export async function typedSelect(db: any) {
  return await db.select({ id: schema.bids.id, name: schema.bids.name })
    .from(schema.bids)
    .where(/* ... */ undefined as any);
}
`,
      'utf8'
    );
    try {
      const result = runGuard();
      expect(result.status).toBe(1);
      expect(result.stdout).toMatch(/OFFENDERS/);
      expect(result.stdout).toMatch(/schema\.bids/);
    } finally {
      if (existsSync(tmpFile)) unlinkSync(tmpFile);
    }
  });

  it('An INSERT without orgId: .values on a non-allowlist table FAILS', () => {
    // Pattern 4 catches db.insert(schema.X).values and verifies
    // orgId: is in the values literal. A missing orgId must FAIL.
    const tmpFile = join(ROUTES_DIR, '__ci_guard_insert_no_orgid_test.ts');
    writeFileSync(
      tmpFile,
      `// CI guard INSERT-no-orgId test fixture — should be removed by the test cleanup.
import * as schema from '../db/schema';

export async function badInsert(db: any) {
  return await db.insert(schema.bids).values({
    name: 'no orgId here',
  });
}
`,
      'utf8'
    );
    try {
      const result = runGuard();
      expect(result.status).toBe(1);
      expect(result.stdout).toMatch(/OFFENDERS/);
      expect(result.stdout).toMatch(/INSERT into org-scoped table without orgId/);
    } finally {
      if (existsSync(tmpFile)) unlinkSync(tmpFile);
    }
  });

  it('An INSERT with orgId: .values PASSES', () => {
    // Pattern 4 should accept INSERTs that include orgId: in the values.
    const tmpFile = join(ROUTES_DIR, '__ci_guard_insert_with_orgid_test.ts');
    writeFileSync(
      tmpFile,
      `// CI guard INSERT-with-orgId test fixture — should be removed by the test cleanup.
import * as schema from '../db/schema';

export async function goodInsert(db: any) {
  return await db.insert(schema.bids).values({
    name: 'has orgId',
    orgId: 'org_test_123',
  });
}
`,
      'utf8'
    );
    try {
      const result = runGuard();
      expect(result.status).toBe(0);
      // The output should show bids with an insert hit in the allowed section.
      expect(result.stdout).toMatch(/schema\.bids \(insert\): \d+ hit/);
    } finally {
      if (existsSync(tmpFile)) unlinkSync(tmpFile);
    }
  });

  it('The @allow-raw escape hatch (comment on the line above) ESCAPES a raw query', () => {
    // The escape hatch exempts a raw query from the offender check
    // when the comment appears on the line or 2 lines above.
    const tmpFile = join(ROUTES_DIR, '__ci_guard_allow_raw_test.ts');
    writeFileSync(
      tmpFile,
      `// CI guard @allow-raw test fixture — should be removed by the test cleanup.
import * as schema from '../db/schema';

export async function allowRaw(db: any) {
  /* @allow-raw — system-level read; not org-scoped */
  return await db.select().from(schema.bids).where(/* ... */ undefined as any);
}
`,
      'utf8'
    );
    try {
      const result = runGuard();
      expect(result.status).toBe(0);
      // The escaped section should mention the test file.
      expect(result.stdout).toMatch(/Escaped raw queries/);
      expect(result.stdout).toMatch(/__ci_guard_allow_raw_test\.ts/);
    } finally {
      if (existsSync(tmpFile)) unlinkSync(tmpFile);
    }
  });
});
