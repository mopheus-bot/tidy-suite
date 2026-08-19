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
 * migrations/AGENTS.md) and the journal was never updated.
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
 *   pnpm tsx scripts/idempotent-migrate.ts --from 0046  # start at a specific migration
 *
 * The script is idempotent end-to-end: running it twice on a
 * clean DB produces the same final schema as running it once.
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
 * Split a SQL file into individual statements.
 *
 * Strips line comments (-- ...) and block comments (/ star star /),
 * then splits on `;` that ends a statement. The split is naive but
 * sufficient for our hand-written migrations (no string literals
 * containing semicolons, no BEGIN...END with internal semicolons
 * that need to be a single statement).
 */
function splitStatements(sql: string): string[] {
  // Remove block comments
  let stripped = sql.replace(/\/\*[\s\S]*?\*\//g, '');
  // Remove line comments (preserve newlines for line numbers)
  stripped = stripped.replace(/--[^\n]*/g, '');
  // Split on `;` and trim
  const stmts = stripped
    .split(';')
    .map(s => s.trim())
    .filter(s => s.length > 0);
  return stmts;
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
    return {
      stdout: e.stdout?.toString() ?? '',
      stderr: e.stderr?.toString() ?? e.message,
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
  const migrations = loadMigrationFiles(journal).filter(m =>
    opts.fromIdx === undefined || m.idx >= opts.fromIdx
  );

  console.log(`[idempotent-migrate] ${migrations.length} migration(s) to process`);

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
      console.log(`  ✓ ${stmts.length} statement(s)${opts.dryRun ? ' (dry-run)' : ''}`);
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
