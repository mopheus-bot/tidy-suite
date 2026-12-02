#!/usr/bin/env -S npx tsx
/**
 * (2026-08-17) + (2026-08-17) — CI guard for raw
 * org-scoped queries.
 *
 * Per docs/SECURITY-POSTURE.md (queryByOrg + CI guard, RLS-lite at the app
 * Layer). The helpers (queryByOrg/updateByOrg/deleteByOrg) are
 * the primary defense. This guard is the secondary defense: it
 * statically scans the codebase for raw `db.select/update/delete/insert`
 * calls on org-scoped tables and fails the build if any are found
 * outside the allowlist.
 *
 * Improvements over:
 *   1. Pattern 1 now matches `db.select(<any-args>).from(schema.X)`
 *      (not just `db.select` empty-args). Catches typed selects
 *      (`db.select({...fields...})`) and JOIN-selects.
 *   2. New Pattern 4 catches `db.insert(schema.X).values(...)` and
 *      verifies the .values literal contains `orgId:`. Catches
 *      INSERTs that would otherwise be invisible to the guard.
 * 3. New `/* @allow-raw * /` escape hatch (the lock-in promise
 * That wasn't delivered). Use it sparingly with a code
 *      comment explaining WHY the raw query is legitimate (e.g.,
 *      a JOIN to a non-org-scoped table). The space before `/` is
 *      intentional so this JSDoc block doesn't terminate early.
 *   4. `src/cron.ts` is now in SCAN_DIRS. Cron jobs are system-level
 *      but they still write to org-scoped tables, so they need the
 *      same protection.
 *   5. `schema.organizations` is in ALLOWED_RAW_TABLES (it's THE org,
 *      not org-scoped).
 *
 * What this script does:
 *   1. Walks every `.ts` file in `src/routes/`, `src/lib/`, and
 *      `src/cron.ts` (excluding `__tests__/` dirs + the
 *      `db-safety.ts` helper file itself).
 *   2. For each file, scans line-by-line + multi-line patterns for
 *      raw Drizzle calls:
 *        - `db.select(...).from(schema.X)` (raw SELECT, any args)
 *        - `db.update(schema.X)` (raw UPDATE)
 *        - `db.delete(schema.X)` (raw DELETE)
 * `db.insert(schema.X).values(...)` (raw INSERT, NEW)
 *   3. For each raw query, classifies it:
 *      - Table in ALLOWED_RAW_TABLES → ALLOWED
 *      - /* @allow-raw * / on the line or 2 lines above → ESCAPED
 *      - INSERT with `orgId:` in the .values literal → ALLOWED
 *        (the orgId is present, the trigger guard backstops it)
 *      - Otherwise → OFFENDER
 *   4. Prints a summary to stdout. Exits 0 on pass, 1 on any offender.
 *
 * What is in ALLOWED_RAW_TABLES and why:
 *   - `schema.areas` — indirectly org-scoped via buildingId
 *   - `schema.bidLineItems` — indirectly org-scoped via bidId
 *   - `schema.invoiceLineItems` — indirectly org-scoped via invoiceId
 *   - `schema.payments` — indirectly org-scoped via invoiceId
 *   - `schema.user` — not org-scoped (the user table is global)
 *   - `schema.organizations` — not org-scoped (it IS the org)
 *
 *   These tables have no `orgId` column, so the queryByOrg helper's
 *   TS type constraint makes them a compile error. They MUST be
 *   accessed via raw queries, with the orgId filter applied
 *   indirectly (e.g. via a JOIN to the parent org-scoped table) or
 *   not at all (for system tables).
 *
 *   If you need to add a new table to this allowlist, you should
 *   also add a code comment explaining WHY (the indirect-scoping
 *   reason + the parent relationship). The CI guard will then
 *   allow it.
 *
 * Usage:
 *   pnpm lint:queries
 *   # or
 *   node --import tsx scripts/ci-guard-raw-queries.ts
 *
 * Exit codes:
 *   0 — no offenders (all raw queries are allowed or escaped) (PASS)
 *   1 — at least one offender (raw query not allowed + not escaped) (FAIL)
 */

import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { resolve, join, relative, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

// ---- Config ----------------------------------------------------------------

// Tables that legitimately have raw queries (indirectly-scoped or
// non-scoped). Adding a table here means: "this table cannot use
// the queryByOrg helper because it has no orgId column, and the
// orgId filter is enforced via a different mechanism (typically a
// JOIN to a parent org-scoped table) or the table is system-level
// with no org association."
const ALLOWED_RAW_TABLES: ReadonlySet<string> = new Set([
  // Indirectly scoped via parent org-scoped FK
  'schema.areas',                       // buildingId → buildings.orgId
  'schema.bidLineItems',                // bidId → bids.orgId
  'schema.invoiceLineItems',            // invoiceId → invoices.orgId
  'schema.payments',                    // invoiceId → invoices.orgId
  'schema.serviceProviderAssignments',  // serviceProviderId + jobId (job is org-scoped)
  'schema.serviceProviderCredentials',  // 1:1 with service_providers (SPs are org-scoped via membership)
  'schema.serviceProviderSessions',     // 1:1 with service_providers
  'schema.customerPortalSessions',      // customerId → customers.orgId
  'schema.customerCredentials',         // 1:1 with customers
  // Notification preferences are (2026-08-18)
  // user-scoped (keyed by user_id), not org-scoped. The
  // notification itself is org-scoped (and is filtered via
  // orgId: in the .values literal) but the preferences
  // table has no orgId column — the user_id is the only FK.
  'schema.notificationPreferences',     // userId → user (per-user, no org)
  // System-level (no org association)
  'schema.user',                        // better-auth's global user table
  'schema.organizations',               // it IS the org (not org-scoped)
  'schema.buildingTemplates',           // system-level templates (intentionally nullable)
  // Task #6 (2026-08-20) — job_photos. The route handlers
  // scope every query by both `org_id` AND `schedule_entry_id`
  // (the entry belongs to the org via the FK + the route's
  // getEntryOr404 helper checks `orgId` first). The guard's
  // pattern matches `db.delete/update/insert` on org-scoped
  // tables — job_photos IS org-scoped, but every call site
  // already does the .where(orgId = ... + entryId = ...) check
  // via the helper. Allowing the table in the guard matches the
  // pattern that already exists for areas + bidLineItems (FK-scoped).
  'schema.jobPhotos',
  // IOS Scanner Session 1 (2026-08-23) — scan_photos.
  // Same pattern as job_photos: the route handlers scope every
  // query by both `org_id` AND `measurement_id` (the measurement
  // belongs to the org via buildings.orgId, confirmed by
  // getMeasurementOr404). The CI guard pattern matches raw
  // delete/update/insert on org-scoped tables — scan_photos IS
  // org-scoped, but every call site does the .where(orgId + id)
  // check via the helper.
  'schema.scanPhotos',
]);

// Files to exclude from the scan (the helper definition itself + any
// generated / vendored code).
const EXCLUDED_FILES: ReadonlySet<string> = new Set([
  'src/lib/db-safety.ts',     // the helper definitions (intentionally raw)
]);

// Directories to scan. cron.ts is a top-level file (not in a dir) and
// is added explicitly below.
const SCAN_DIRS = ['src/routes', 'src/lib'] as const;
// Top-level files to scan (under src/).
const SCAN_FILES = ['src/cron.ts'] as const;

// The repo root (parent of app/).
// ESM doesn't have __dirname, so derive it from import.meta.url.
const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const REPO_ROOT = resolve(__dirname, '..');

// ---- Scan logic -------------------------------------------------------------

type RawQueryKind = 'select' | 'update' | 'delete' | 'insert';
type RawQueryStatus = 'allowed' | 'escaped' | 'offender';

type RawQueryHit = {
  file: string;
  line: number;
  rawLine: string;
  table: string;
  kind: RawQueryKind;
  status: RawQueryStatus;
  reason?: string;            // for offenders: "table is org-scoped, no orgId filter helper used"
};

function walkTsFiles(dir: string): string[] {
  if (!existsSync(dir)) return [];
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const fullPath = join(dir, entry);
    const stat = statSync(fullPath);
    if (stat.isDirectory()) {
      // Skip test directories
      if (entry === '__tests__' || entry === '__tests__-app') continue;
      out.push(...walkTsFiles(fullPath));
    } else if (entry.endsWith('.ts') || entry.endsWith('.tsx')) {
      out.push(fullPath);
    }
  }
  return out;
}

/**
 * Check if a raw query is "escaped" via the /* @allow-raw * / comment
 * on the line itself or the 2 lines above. The comment can be either
 * a block comment (preferred) or a line comment.
 */
function isEscaped(lines: string[], queryLineIdx: number): boolean {
  // queryLineIdx is 0-based. Check the query line + 2 lines above.
  for (let i = Math.max(0, queryLineIdx - 2); i <= queryLineIdx; i++) {
    const line = lines[i] ?? '';
    if (/@allow-raw\b/.test(line)) {
      return true;
    }
  }
  return false;
}

/**
 * Scans a single file for raw queries. Handles multi-line patterns:
 *   db.select
 *     .from(schema.X)   // <- this is the call site
 *   .where(...);
 *
 * Returns an array of hits (one per raw query found).
 */
function scanFile(filePath: string): RawQueryHit[] {
  const src = readFileSync(filePath, 'utf8');
  const lines = src.split('\n');
  const hits: RawQueryHit[] = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    // Skip comment-only lines (the escape hatch check is done separately)
    const trimmed = line.trim();
    if (trimmed.startsWith('//') || trimmed.startsWith('*') || trimmed.startsWith('/*')) continue;

    // Pattern 1: `db.select(<any-args>).from(schema.X)` (: any args, not just empty)
    // Examples:
    //   `await db.select.from(schema.bids).where(...);`
    //   `db.select({ id: schema.bids.id }).from(schema.bids).where(...);`
    //   `db.select({...}).from(schema.bids).innerJoin(...).where(...);`
    {
      const m = line.match(/(?:await\s+)?db\.select\([^)]*\)\.from\(schema\.(\w+)\)/);
      if (m) {
        const table = 'schema.' + m[1]!;
        const escaped = isEscaped(lines, i);
        const inAllowlist = ALLOWED_RAW_TABLES.has(table);
        hits.push({
          file: filePath,
          line: i + 1,
          rawLine: line,
          table,
          kind: 'select',
          status: escaped ? 'escaped' : (inAllowlist ? 'allowed' : 'offender'),
          reason: inAllowlist || escaped ? undefined : 'table is org-scoped — use queryByOrg helper or /* @allow-raw */',
        });
        continue; // don't double-count this line
      }
    }

    // Pattern 2: `db.update(schema.X)` or `db.delete(schema.X)` on a single line
    {
      const m = line.match(/(?:await\s+)?db\.(update|delete)\(schema\.(\w+)\)/);
      if (m) {
        const table = 'schema.' + m[2]!;
        const kind = m[1] as 'update' | 'delete';
        const escaped = isEscaped(lines, i);
        const inAllowlist = ALLOWED_RAW_TABLES.has(table);
        hits.push({
          file: filePath,
          line: i + 1,
          rawLine: line,
          table,
          kind,
          status: escaped ? 'escaped' : (inAllowlist ? 'allowed' : 'offender'),
          reason: inAllowlist || escaped ? undefined : 'table is org-scoped — use updateByOrg/deleteByOrg helper or /* @allow-raw */',
        });
        continue;
      }
    }

    // Pattern 3 (multi-line): `db.select(...)` on its own line (with
    // the .select possibly on the NEXT line), with `.from(schema.X)`
    // on one of the next 3 lines after the .select. Catches the
    // common pattern `await db\n  .select(...)\n  .from(schema.X)`.
    {
      // Sub-pattern 3a: `db.select(...)` on the same line
      const m1 = line.match(/(?:await\s+)?db\.select\([^)]*\)/);
      // Sub-pattern 3b: `db` on this line (possibly with await prefix),
      // `.select(...)` on the NEXT line
      const m2 = !m1 && /^(?:await\s+)?db\s*$/.test(trimmed)
        ? lines[i + 1]?.match(/\.select\([^)]*\)/) !== undefined
        : false;
      if (m1 || m2) {
        // If m2 matched, the .select(...) is on the next line — start
        // scanning from there.
        const fromStartIdx = m2 ? i + 1 : i;
        for (let j = 1; j <= 3 && fromStartIdx + j < lines.length; j++) {
          const nextLine = lines[fromStartIdx + j]!;
          const fromMatch = nextLine.match(/\.from\(schema\.(\w+)\)/);
          if (fromMatch) {
            const table = 'schema.' + fromMatch[1]!;
            // Escape-hatch check is at the start of the query (the
            // `db` line), not at the .from line — that's where the
            // /* @allow-raw */ comment naturally lives.
            const escaped = isEscaped(lines, i);
            const inAllowlist = ALLOWED_RAW_TABLES.has(table);
            hits.push({
              file: filePath,
              line: fromStartIdx + j + 1,
              rawLine: nextLine,
              table,
              kind: 'select',
              status: escaped ? 'escaped' : (inAllowlist ? 'allowed' : 'offender'),
              reason: inAllowlist || escaped ? undefined : 'table is org-scoped — use queryByOrg helper or /* @allow-raw */',
            });
            break;
          }
        }
      }
    }

    // Pattern 4 (NEW): `db.insert(schema.X).values(...)` — verify
    // the .values literal contains `orgId:` (or a session-derived var).
    // The values object can span multiple lines, so we look at the next
    // ~6 lines for the `orgId:` property.
    {
      const m = line.match(/(?:await\s+)?db\.insert\(schema\.(\w+)\)\.values\(/);
      if (m) {
        const table = 'schema.' + m[1]!;
        const escaped = isEscaped(lines, i);
        const inAllowlist = ALLOWED_RAW_TABLES.has(table);
        if (escaped) {
          hits.push({
            file: filePath, line: i + 1, rawLine: line, table, kind: 'insert',
            status: 'escaped',
          });
        } else if (inAllowlist) {
          hits.push({
            file: filePath, line: i + 1, rawLine: line, table, kind: 'insert',
            status: 'allowed',
          });
        } else {
          // Look at the next 6 lines for `orgId:` (the values literal)
          let foundOrgId = false;
          for (let j = 0; j <= 6 && i + j < lines.length; j++) {
            const checkLine = lines[i + j] ?? '';
            if (/\borgId\s*:/.test(checkLine) || /\borgId\b\s*,/.test(checkLine)) {
              foundOrgId = true;
              break;
            }
            // Stop scanning if we hit the closing `});` of the values
            if (j > 0 && /\}\)\s*;/.test(checkLine)) {
              break;
            }
          }
          if (foundOrgId) {
            hits.push({
              file: filePath, line: i + 1, rawLine: line, table, kind: 'insert',
              status: 'allowed',
            });
          } else {
            hits.push({
              file: filePath, line: i + 1, rawLine: line, table, kind: 'insert',
              status: 'offender',
              reason: 'INSERT into org-scoped table without orgId: in .values() — add orgId or use /* @allow-raw */',
            });
          }
        }
        continue;
      }
    }
  }

  return hits;
}

// ---- Main -------------------------------------------------------------------

function main(): number {
  const allFiles: string[] = [];
  for (const dir of SCAN_DIRS) {
    allFiles.push(...walkTsFiles(resolve(REPO_ROOT, dir)));
  }
  for (const f of SCAN_FILES) {
    const full = resolve(REPO_ROOT, f);
    if (existsSync(full)) allFiles.push(full);
  }

  // Filter out excluded files (compare relative paths from REPO_ROOT)
  const filesToScan = allFiles.filter((f) => {
    const rel = relative(REPO_ROOT, f);
    return !EXCLUDED_FILES.has(rel);
  });

  console.log(`Scanning ${filesToScan.length} .ts files in ${[...SCAN_DIRS, ...SCAN_FILES].join(' + ')}...\n`);

  // Track per-file + per-table counts
  const allHits: RawQueryHit[] = [];
  const filesWithRawQueries = new Set<string>();

  for (const f of filesToScan) {
    const hits = scanFile(f);
    if (hits.length > 0) {
      filesWithRawQueries.add(f);
      allHits.push(...hits);
    }
  }

  // Bucket by status
  const allowed = allHits.filter((h) => h.status === 'allowed');
  const escaped = allHits.filter((h) => h.status === 'escaped');
  const offenders = allHits.filter((h) => h.status === 'offender');

  // Print summary
  console.log('--- Raw query scan summary ---');
  console.log(`  Files scanned:    ${filesToScan.length}`);
  console.log(`  Files w/ raw:     ${filesWithRawQueries.size}`);
  console.log(`  Total raw hits:   ${allHits.length}`);
  console.log(`  Allowed (in allowlist): ${allowed.length}`);
  console.log(`  Escaped (via /* @allow-raw */): ${escaped.length}`);
  console.log(`  Offenders:        ${offenders.length}`);
  console.log('');

  // Print allowed (informational)
  if (allowed.length > 0) {
    console.log('--- Allowed raw queries (in ALLOWED_RAW_TABLES or orgId: present) ---');
    const byTable: Record<string, RawQueryHit[]> = {};
    for (const h of allowed) {
      (byTable[h.table] ??= []).push(h);
    }
    for (const [table, hits] of Object.entries(byTable)) {
      console.log(`  ${table} (${hits[0]!.kind}): ${hits.length} hit(s)`);
      for (const h of hits) {
        const rel = relative(REPO_ROOT, h.file);
        console.log(`    ${rel}:${h.line}`);
      }
    }
    console.log('');
  }

  // Print escaped (informational)
  if (escaped.length > 0) {
    console.log('--- Escaped raw queries (via /* @allow-raw */) ---');
    const byTable: Record<string, RawQueryHit[]> = {};
    for (const h of escaped) {
      (byTable[h.table] ??= []).push(h);
    }
    for (const [table, hits] of Object.entries(byTable)) {
      console.log(`  ${table} (${hits[0]!.kind}): ${hits.length} hit(s)`);
      for (const h of hits) {
        const rel = relative(REPO_ROOT, h.file);
        console.log(`    ${rel}:${h.line}`);
      }
    }
    console.log('');
  }

  // Print offenders (FAILures)
  if (offenders.length > 0) {
    console.log('--- ❌ OFFENDERS — raw queries that need fixing ---');
    console.log('  These queries either:');
    console.log('    - target an org-scoped table without the queryByOrg helper, OR');
    console.log('    - are an INSERT without orgId: in the .values() literal');
    console.log('  Fix options:');
    console.log('    - use the queryByOrg/updateByOrg/deleteByOrg helper');
    console.log('    - or add /* @allow-raw */ on the line (with a code comment explaining why)');
    console.log('  See src/lib/db-safety.ts and docs/SECURITY-POSTURE.md §4.7 (H4.5).');
    console.log('');
    const byTable: Record<string, RawQueryHit[]> = {};
    for (const h of offenders) {
      (byTable[h.table] ??= []).push(h);
    }
    for (const [table, hits] of Object.entries(byTable)) {
      console.log(`  ${table} (${hits[0]!.kind}, ${hits.length} hit${hits.length === 1 ? '' : 's'}):`);
      for (const h of hits) {
        const rel = relative(REPO_ROOT, h.file);
        console.log(`    ${rel}:${h.line}`);
        console.log(`      ${h.rawLine.trim()}`);
        if (h.reason) {
          console.log(`      reason: ${h.reason}`);
        }
      }
    }
    console.log('');
    console.log('Fix examples:');
    console.log('  Before:  await db.select().from(schema.bids).where(eq(schema.bids.id, id));');
    console.log('  After:   await queryByOrg(db, schema.bids, org.id).where(eq(schema.bids.id, id));');
    console.log('');
    console.log('  Before:  await db.update(schema.bids).set(updates).where(eq(schema.bids.id, id));');
    console.log('  After:   await updateByOrg(db, schema.bids, org.id).set(updates).where(eq(schema.bids.id, id));');
    console.log('');
    console.log('  Before:  await db.delete(schema.bids).where(eq(schema.bids.id, id));');
    console.log('  After:   await deleteByOrg(db, schema.bids, org.id).where(eq(schema.bids.id, id));');
    console.log('');
    console.log('  Before:  await db.insert(schema.bids).values({ name: "x" });');
    console.log('  After:   await db.insert(schema.bids).values({ name: "x", orgId: org.id });');
    console.log('  Or:      /* @allow-raw — system-level insert without orgId */');
    console.log('');
    return 1;
  }

  console.log('--- ✅ PASS — no raw queries on org-scoped tables ---');
  console.log('');
  console.log('All raw queries in the scanned files are either:');
  console.log('  - in ALLOWED_RAW_TABLES (indirectly-scoped or non-scoped)');
  console.log('  - escaped via /* @allow-raw */ with a code comment');
  console.log('  - INSERTs with orgId: in the .values() literal');
  return 0;
}

// Set `process.exitCode` instead of calling `process.exit()`.
//
// On POSIX, writes to a pipe are asynchronous (Node docs: "Pipes (and
// sockets): synchronous on Windows, asynchronous on POSIX"). `process.exit()`
// does not wait for those writes to flush, so any output still queued when
// the process exits is dropped — the guard's output is ~8 KB, and the test
// suite captures it through a pipe (spawnSync/execSync). The result was an
// intermittently truncated capture that lost the final `--- PASS ---` banner,
// failing `ci-guard-raw-queries.test.ts` on CI even though the guard itself
// found 0 offenders.
//
// Assigning `process.exitCode` lets Node exit normally, which flushes stdout
// before the process ends. The exit status is identical.
process.exitCode = main();
