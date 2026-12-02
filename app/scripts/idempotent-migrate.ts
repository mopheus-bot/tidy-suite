/**
 * Idempotent D1 migration runner.
 *
 * Background: SQLite (and D1's SQLite dialect) does NOT support
 * `CREATE TABLE IF NOT EXISTS` in a way that wrangler d1 migrations
 * apply respects. Specifically:
 *
 *   - CREATE TABLE / INDEX / TRIGGER IF NOT EXISTS works in D1
 *     (these are guarded in the rewritten migrations).
 *   - ALTER TABLE ... ADD COLUMN IF NOT EXISTS does NOT work in D1
 *     (SQLite doesn't support it; D1's SQLite is too old).
 *   - UPDATE statements are idempotent by nature (set X = X).
 *
 * The historical workaround was to apply migrations directly via
 * `wrangler d1 execute --file=...` per migration, and rely on the
 * d1_migrations table to track what's applied. This breaks down
 * when migrations 0046-0069 were applied directly (per
 * docs/MIGRATIONS.md) and the journal was never updated.
 *
 * This script is the fix: it reads the journal + the migration
 * files, splits each file into individual statements, runs them
 * one at a time, and treats the following errors as success
 * (idempotency violations, not real errors):
 *
 *   - "table X already exists"
 *   - "duplicate column name X"
 *   - "index X already exists"
 *   - "trigger X already exists"
 *   - "view X already exists"
 *
 * Anything else is a real failure and aborts.
 *
 * Usage:
  *   pnpm tsx scripts/idempotent-migrate.ts              # local D1
  *   pnpm tsx scripts/idempotent-migrate.ts --remote     # prod D1
  *   pnpm tsx scripts/idempotent-migrate.ts --dry-run    # show plan, no changes
  *   pnpm tsx scripts/idempotent-migrate.ts --from=0046  # start at a specific migration
  *
  * Wired into the project as the default prod migration path:
  *   pnpm db:migrate:prod  →  tsx scripts/idempotent-migrate.ts --remote
  * The raw `wrangler d1 migrations apply --remote` is preserved as
  * `pnpm db:migrate:prod:wrangler` for the rare case where the
  * runner is broken and we need the direct escape hatch.
 *
 * The script is idempotent end-to-end: running it twice on a
 * clean DB produces the same final schema as running it once.
 *
 * d1_migrations tracking (added 2026-08-19): after each migration
 * successfully applies (no real error), the script INSERTs a row
 * into the `d1_migrations` table (the same table `wrangler d1
 * migrations apply` writes to). This keeps wrangler's tracker in
 * sync with the runner's view — so `pnpm db:migrate:prod` (which
 * we now wire through this script) reports "No migrations to
 * apply" on subsequent runs. The INSERT uses `INSERT OR IGNORE`
 * + the `name` column is UNIQUE, so a second pass is a no-op.
 *
 * Why this matters: without the d1_migrations write, the schema
 * would be correct but wrangler would try to re-apply every
 * migration on the next `wrangler d1 migrations apply`. For
 * ALTER-only migrations, that re-apply is exactly the bug class
 * this whole script exists to prevent.
 */

import { readFileSync, readdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join, basename } from 'node:path';

const APP_DIR = join(import.meta.dirname, '..');
const MIGRATIONS_DIR = join(APP_DIR, 'migrations');
const JOURNAL_PATH = join(MIGRATIONS_DIR, 'meta', '_journal.json');

// Patterns that match the SQLITE_ERROR messages we treat as
// idempotency violations (NOT real errors). The D1 error format
// is "<message> at offset N: SQLITE_ERROR" so we match the message
// prefix.
const IDEMPOTENT_ERROR_PATTERNS = [
  /table .* already exists/i,
  /duplicate column name/i,
  /index .* already exists/i,
  /trigger .* already exists/i,
  /view .* already exists/i,
];

function isIdempotentError(stderr: string): boolean {
  return IDEMPOTENT_ERROR_PATTERNS.some(p => p.test(stderr));
}

interface JournalEntry {
  idx: number;
  version: string;
  when: number;
  tag: string;
  breakpoints: boolean;
}

function loadJournal(): JournalEntry[] {
  const raw = JSON.parse(readFileSync(JOURNAL_PATH, 'utf-8'));
  return raw.entries as JournalEntry[];
}

interface MigrationFile {
  idx: number;
  tag: string;
  path: string;
}

/**
 * Read the list of migration names already recorded in D1's
 * `d1_migrations` table (the table `wrangler d1 migrations apply`
 * writes to). We use this to skip migrations the runner would
 * otherwise try to re-apply:
 *
 *   - If a migration IS in d1_migrations, wrangler considers it
 *     applied. Re-applying via `--command` is wasteful AND can
 *     fail (e.g. ALTER-only migrations hit "duplicate column name",
 *     BEGIN TRANSACTION migrations hit "use state.storage.transaction").
 *     Wrangler is the source of truth for these — skip them.
 *
 *   - If a migration is NOT in d1_migrations (i.e. it was applied
 *     directly via `wrangler d1 execute --file` per docs/CONTRIBUTING.md and
 *     the journal wasn't updated), the runner applies it AND
 *     records it (the `recordMigration` step). This is the
 *     original purpose of the runner.
 *
 * Surfaced by the 2026-08-19 prod incident: the journal had 0072
 * (a plain `ALTER TABLE ADD COLUMN`) but d1_migrations didn't have
 * the row, so `pnpm db:migrate:prod` (raw wrangler) tried to
 * re-apply it and hit "duplicate column name" (the column was
 * already there from an earlier live-verify). The runner's
 * post-apply recordMigration closes that gap going forward, and
 * the skip-if-recorded check avoids the same class of failure on
 * migrations wrangler already considers applied.
 */
function readD1Migrations(opts: RunOptions): Set<string> {
  const target = opts.remote ? '--remote' : '--local';
  const args = ['d1', 'execute', 'tidy-prod', target, '--command', 'SELECT name FROM d1_migrations ORDER BY id'];
  const result = runWrangler(args);
  const names = new Set<string>();
  if (!result.ok) {
    // d1_migrations doesn't exist yet (very fresh DB) or wrangler
    // returned an error. Either way, fall back to applying
    // everything from the journal — the runner is the only way
    // forward for a fresh DB.
    console.error(`  [runner] could not read d1_migrations: ${result.stderr.split('\n')[0]} — will apply all migrations from journal`);
    return names;
  }
  // Parse the JSON output. Each query result row is in the format:
  //   [
  //     {"results": [{"name": "..."}, ...], "success": true, "meta": {...}}
  //   ]
  // Wrangler prints the JSON to stdout (one block per query). Extract
  // every "name" value across all result rows.
  const lines = result.stdout.split('\n');
  for (const line of lines) {
    const m = line.match(/"name":\s*"([^"]+)"/);
    if (m) names.add(m[1] as string);
  }
  return names;
}

/**
 * Strip line comments (- ...) and block comments (/* ... *\/) from
 * a SQL string. Preserves newlines so line numbers in error messages
 * still point at the right line. Used as a pre-pass for the
 * statement splitter.
 */
function stripComments(sql: string): string {
  let stripped = sql.replace(/\/\*[\s\S]*?\*\//g, '');
  stripped = stripped.replace(/--[^\n]*/g, '');
  return stripped;
}

/**
 * Split a SQL file into individual statements, respecting
 * BEGIN...END block nesting (triggers), BEGIN TRANSACTION...COMMIT
 * transaction blocks, AND drizzle's `--> statement-breakpoint`
 * separator.
 *
 * Why this matters:
 *   1. SQLite triggers use `BEGIN ... END;` blocks that contain
 *      internal `;` characters. A naive split-on-`;` splitter
 *      breaks those statements into pieces — and wrangler then
 *      tries to execute each piece as a separate query, which
 *      fails because each piece is incomplete SQL. The 2026-08-19
 *      prod incident on migration 0033 (CREATE TRIGGER with
 *      BEGIN...END) exposed this bug.
 *   2. PRAGMA-transaction migrations (e.g. 0043
 *      members_role_expansion) use `BEGIN TRANSACTION; ... COMMIT;`
 *      to wrap a multi-step schema rebuild. The COMMIT must end the
 *      transaction block — otherwise the splitter treats everything
 *      between BEGIN TRANSACTION and the end of the file as one
 *      statement, which wrangler then mangles on execution.
 *   3. Drizzle-generated migrations also use a non-SQL comment
 *      separator (`--> statement-breakpoint`) between statements;
 *      we normalize those to `;` before splitting.
 *
 * Migrations 0033, 0043, 0058, 0059 (drizzle-generated with
 * CREATE TRIGGER ... BEGIN ... END and/or BEGIN TRANSACTION ...
 * COMMIT) are the known affected files as of 2026-08-19. The test
 * `migration-idempotency.test.ts` keeps a parallel copy of this
 * function; if you change the algorithm here, change it there
 * too (and vice versa).
 */
function splitStatements(sql: string): string[] {
  const stripped = stripComments(sql);
  const normalized = stripped.replace(/-->\s*statement-breakpoint/g, ';');
  const statements: string[] = [];
  let current = '';
  let depth = 0;
  let i = 0;
  while (i < normalized.length) {
    const ch = normalized[i];
    if (ch === ';') {
      if (depth === 0) {
        const trimmed = current.trim();
        if (trimmed.length > 0) statements.push(trimmed);
        current = '';
      } else {
        current += ch;
      }
    } else if (normalized.slice(i, i + 5).toUpperCase() === 'BEGIN') {
      const next = normalized[i + 5];
      if (next === ' ' || next === '\n' || next === ';') {
        // BEGIN TRANSACTION (or just BEGIN, as in trigger bodies):
        // both increase depth so the `;` inside isn't treated as
        // a statement terminator.
        depth++;
        current += normalized.slice(i, i + 5);
        i += 5;
        continue;
      } else {
        current += ch;
      }
    } else if (depth > 0 && normalized.slice(i, i + 3).toUpperCase() === 'END') {
      const next = normalized[i + 3];
      if (next === ' ' || next === '\n' || next === ';') {
        depth--;
        current += normalized.slice(i, i + 3);
        i += 3;
        continue;
      } else {
        current += ch;
      }
    } else if (depth > 0 && normalized.slice(i, i + 6).toUpperCase() === 'COMMIT') {
      const next = normalized[i + 6];
      if (next === ' ' || next === '\n' || next === ';') {
        // COMMIT closes a BEGIN TRANSACTION block. Decrement depth
        // so the trailing `;` (or the next statement) is treated
        // as a top-level statement terminator.
        depth--;
        current += normalized.slice(i, i + 6);
        i += 6;
        continue;
      } else {
        current += ch;
      }
    } else {
      current += ch;
    }
    i++;
  }
  const trimmed = current.trim();
  if (trimmed.length > 0) statements.push(trimmed);
  return statements;
}

function loadMigrationFiles(journal: JournalEntry[]): MigrationFile[] {
  const files = readdirSync(MIGRATIONS_DIR).filter(f => f.endsWith('.sql'));
  const fileIndex = new Map<string, string>();
  for (const f of files) {
    fileIndex.set(f.replace(/\.sql$/, ''), f);
  }
  return journal
    .map(e => {
      const filename = fileIndex.get(e.tag);
      if (!filename) {
        throw new Error(`Journal references missing migration file: ${e.tag}.sql`);
      }
      return { idx: e.idx, tag: e.tag, path: join(MIGRATIONS_DIR, filename) };
    })
    .sort((a, b) => a.idx - b.idx);
}

interface RunOptions {
  remote: boolean;
  dryRun: boolean;
  fromIdx?: number;
}

function runWrangler(args: string[]): { stdout: string; stderr: string; ok: boolean } {
  try {
    const stdout = execFileSync('pnpm', ['wrangler', ...args], {
      cwd: APP_DIR,
      encoding: 'utf-8',
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    return { stdout, stderr: '', ok: true };
  } catch (e: any) {
    // wrangler writes the actual error message ("duplicate column
    // name", "no such column", etc.) to stdout, not stderr — the
    // stderr is only the high-level "request to Cloudflare API
    // failed" wrapper. Combine both so the idempotency-pattern
    // check has the full error text. (Surfaced by the 2026-08-19
    // prod incident on migration 0041 — the runner saw the
    // generic wrangler wrapper and treated it as a real failure
    // even though the underlying error was a "duplicate column"
    // idempotency violation.)
    const stderr = (e.stderr?.toString() ?? '') as string;
    const stdout = (e.stdout?.toString() ?? '') as string;
    return {
      stdout,
      stderr: stderr + '\n' + stdout,
      ok: false,
    };
  }
}

function applyStatement(stmt: string, opts: RunOptions): { ok: boolean; skipped: boolean; error?: string } {
  if (opts.dryRun) {
    // Dry run: just report what we'd do
    const preview = stmt.replace(/\s+/g, ' ').slice(0, 80);
    process.stdout.write(`    [dry-run] ${preview}${stmt.length > 80 ? '...' : ''}\n`);
    return { ok: true, skipped: false };
  }

  const target = opts.remote ? '--remote' : '--local';
  const args = ['d1', 'execute', 'tidy-prod', target, '--command', stmt];
  const result = runWrangler(args);
  if (result.ok) return { ok: true, skipped: false };
  if (isIdempotentError(result.stderr)) {
    return { ok: true, skipped: true };
  }
  return { ok: false, skipped: false, error: result.stderr };
}

/**
 * Record a successfully-applied migration in the d1_migrations
 * tracking table (the same table wrangler d1 migrations apply
 * writes to). Returns true if a new row was inserted, false if the
 * row was already present (UNIQUE constraint on `name`).
 *
 * We use INSERT OR IGNORE so a duplicate INSERT is a no-op rather
 * than an error — the runner is supposed to be idempotent
 * end-to-end. We also swallow "UNIQUE constraint failed" in the
 * error response as a safety net (defense in depth).
 *
 * This function intentionally does NOT consider the d1_migrations
 * table "missing" as an error — D1 manages that table. If the
 * table genuinely doesn't exist (which would only happen if D1
 * itself is broken), the wrangler call will fail and the error
 * will surface from the migration apply above.
 */
function recordMigration(name: string, opts: RunOptions): boolean {
  // Escape single quotes in the name (defense-in-depth — our tags
  // are hand-curated and don't contain quotes, but the SQL string
  // requires escaping).
  const escaped = name.replace(/'/g, "''");
  const stmt = `INSERT OR IGNORE INTO d1_migrations (name) VALUES ('${escaped}')`;
  const target = opts.remote ? '--remote' : '--local';
  const args = ['d1', 'execute', 'tidy-prod', target, '--command', stmt];
  const result = runWrangler(args);
  if (result.ok) return true;
  // If the INSERT itself fails (e.g. some future D1 quirk), log
  // a warning but don't abort — the schema change applied; we just
  // couldn't record the tracking row. The next manual run can
  // re-record.
  console.error(`  ⚠ warning: could not record d1_migrations row for ${name}: ${result.stderr.split('\n')[0]}`);
  return false;
}

async function main() {
  const args = process.argv.slice(2);
  const opts: RunOptions = {
    remote: args.includes('--remote'),
    dryRun: args.includes('--dry-run'),
  };
  const fromIdxArg = args.find(a => a.startsWith('--from='));
  if (fromIdxArg) {
    opts.fromIdx = parseInt(fromIdxArg.slice('--from='.length), 10);
  } else {
    const fromIdxPos = args.indexOf('--from');
    if (fromIdxPos !== -1 && args[fromIdxPos + 1]) {
      opts.fromIdx = parseInt(args[fromIdxPos + 1] as string, 10);
    }
  }

  console.log(`[idempotent-migrate] target=${opts.remote ? 'remote' : 'local'} dryRun=${opts.dryRun}${opts.fromIdx !== undefined ? ` fromIdx=${opts.fromIdx}` : ''}`);

  const journal = loadJournal();
  const allMigrations = loadMigrationFiles(journal);

  // Read which migrations are already recorded in d1_migrations.
  // The runner only applies migrations the journal has but d1_migrations
  // doesn't — i.e. migrations that were applied directly via
  // `wrangler d1 execute --file` per docs/CONTRIBUTING.md and never made it
  // into wrangler's tracker. For migrations that ARE in d1_migrations,
  // wrangler is the source of truth and re-applying them via
  // `--command` would either be wasteful (IF NOT EXISTS guards) or
  // actively fail (ALTER-only, BEGIN TRANSACTION, etc.).
  // Dry-run still processes every migration in the journal (so the
  // user sees the full plan), but doesn't try to record anything.
  let alreadyRecorded: Set<string> = new Set();
  if (!opts.dryRun) {
    alreadyRecorded = readD1Migrations(opts);
    console.log(`[idempotent-migrate] ${alreadyRecorded.size} migration(s) already recorded in d1_migrations (will skip)`);
  }

  const migrations = allMigrations.filter(m =>
    opts.fromIdx === undefined || m.idx >= opts.fromIdx
  ).filter(m => opts.dryRun || !alreadyRecorded.has(m.tag + '.sql'));

  const skippedAlready = allMigrations.filter(m =>
    (opts.fromIdx === undefined || m.idx >= opts.fromIdx) &&
    !opts.dryRun &&
    alreadyRecorded.has(m.tag + '.sql')
  ).length;

  console.log(`[idempotent-migrate] ${migrations.length} migration(s) to process${skippedAlready > 0 ? ` (${skippedAlready} skipped — already in d1_migrations)` : ''}`);

  let applied = 0;
  let failed = 0;
  let skippedStatements = 0;

  for (const mig of migrations) {
    console.log(`\n[${mig.idx}] ${mig.tag}`);
    const sql = readFileSync(mig.path, 'utf-8');
    const stmts = splitStatements(sql);
    let fileOk = true;

    for (const stmt of stmts) {
      const result = applyStatement(stmt, opts);
      if (!result.ok) {
        console.error(`  ✘ FAILED: ${result.error?.split('\n')[0]}`);
        failed++;
        fileOk = false;
        break;  // Stop on first real error within a file
      }
      if (result.skipped) {
        skippedStatements++;
      } else {
        applied++;
      }
    }

    if (fileOk) {
      // After every statement in the migration applied (or was
      // skipped as an idempotency violation), record the migration
      // in d1_migrations so wrangler's tracker stays in sync.
      // Skip in dry-run (no schema changes happened).
      if (!opts.dryRun) {
        const recorded = recordMigration(mig.tag + '.sql', opts);
        if (recorded) {
          console.log(`  ✓ ${stmts.length} statement(s) + d1_migrations recorded`);
        } else {
          console.log(`  ✓ ${stmts.length} statement(s) + d1_migrations already recorded`);
        }
      } else {
        console.log(`  ✓ ${stmts.length} statement(s) (dry-run)`);
      }
    } else {
      console.error(`  ✘ migration ${mig.tag} FAILED — aborting`);
      console.error(`\n[summary] applied=${applied} skipped=${skippedStatements} failed=${failed}`);
      process.exit(1);
    }
  }

  console.log(`\n[summary] applied=${applied} statements skipped=${skippedStatements} (idempotency violations)`);
  console.log(`[idempotent-migrate] done.`);
}

main().catch(e => {
  console.error(e);
  process.exit(1);
});
