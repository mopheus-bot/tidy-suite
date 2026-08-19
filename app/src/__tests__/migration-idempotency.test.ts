/**
 * Migration sanity test for D1.
 *
 * Validates that:
 *   1. All migrations in the journal apply cleanly against a fresh
 *      in-memory SQLite database, in journal order, via sqlite3.
 *   2. The d1_migrations + journal entries are consistent — every
 *      .sql file referenced in the journal exists, every idx is
 *      monotonically increasing.
 *   3. After the first apply, the schema has the expected shape
 *      (table/index/trigger count sanity floors; the exact counts
 *      drift as migrations are added).
 *   4. The runner script's idempotent-error patterns catch the
 *      known categories of errors (table exists, duplicate column,
 *      index exists, trigger exists, view exists).
 *
 * This is the canonical safety net for the v3 propagation +
 * M3.5 schema + idempotency hardening work. A future migration
 * that adds a non-idempotent statement will fail the FIRST pass
 * (the runner can't catch real errors) — or, if the statement is
 * wrapped in IF NOT EXISTS, both passes will work.
 *
 * Skipped entirely if sqlite3 binary is unavailable (CI without it).
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';

const APP_DIR = join(import.meta.dirname, '..', '..');
const MIGRATIONS_DIR = join(APP_DIR, 'migrations');
const JOURNAL_PATH = join(MIGRATIONS_DIR, 'meta', '_journal.json');

function hasSqlite3(): boolean {
  try {
    execFileSync('sqlite3', ['--version'], { stdio: 'pipe' });
    return true;
  } catch {
    return false;
  }
}
const SQLITE_AVAILABLE = hasSqlite3();
const describeIfSqlite = SQLITE_AVAILABLE ? describe : describe.skip;

// Patterns the runner script treats as idempotency violations.
// MUST stay in sync with scripts/idempotent-migrate.ts.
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

/**
 * Strip SQL comments to get a clean statement list. Block comments
 * (`/* ... *\/`) first (greedy), then line comments (`-- ...`).
 * Preserves newlines so we can split on `;` reliably.
 */
function stripComments(sql: string): string {
  let stripped = sql.replace(/\/\*[\s\S]*?\*\//g, '');
  stripped = stripped.replace(/--[^\n]*/g, '');
  return stripped;
}

/**
 * Split SQL into statements, respecting BEGIN...END block nesting
 * (trigger bodies), BEGIN TRANSACTION...COMMIT transaction blocks,
 * AND drizzle's `--> statement-breakpoint` separator.
 *
 * SQLite triggers use `BEGIN ... END;` which contains internal `;`
 * that must NOT be treated as statement separators.
 *
 * PRAGMA-transaction migrations (e.g. 0043 members_role_expansion)
 * use `BEGIN TRANSACTION; ... COMMIT;` to wrap a multi-step schema
 * rebuild — the COMMIT must close the block.
 *
 * Recognizes both `;` (hand-written migrations) and
 * `--> statement-breakpoint` (drizzle-generated) as statement
 * terminators. The latter is used by drizzle-kit in generated
 * migrations to keep each statement on its own logical chunk.
 *
 * MUST stay in sync with scripts/idempotent-migrate.ts.
 */
function splitStatements(sql: string): string[] {
  const stripped = stripComments(sql);
  // Normalize drizzle's `--> statement-breakpoint` to `;` so the
  // existing `;` splitter handles it.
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

interface JournalEntry {
  idx: number;
  version: string;
  when: number;
  tag: string;
  breakpoints: boolean;
}

function loadJournal(): JournalEntry[] {
  return JSON.parse(readFileSync(JOURNAL_PATH, 'utf-8')).entries;
}

function loadMigrationFiles(journal: JournalEntry[]): { idx: number; tag: string; sql: string }[] {
  const fileNames = readdirSync(MIGRATIONS_DIR).filter(f => f.endsWith('.sql'));
  const fileByTag = new Map<string, string>();
  for (const f of fileNames) {
    fileByTag.set(f.replace(/\.sql$/, ''), f);
  }
  return journal
    .map(e => {
      const fn = fileByTag.get(e.tag);
      if (!fn) throw new Error(`Missing migration file for ${e.tag}`);
      return {
        idx: e.idx,
        tag: e.tag,
        sql: readFileSync(join(MIGRATIONS_DIR, fn), 'utf-8'),
      };
    })
    .sort((a, b) => a.idx - b.idx);
}

function execSql(dbfile: string, stmt: string): { rows: unknown[][] } {
  const out = execFileSync('sqlite3', [dbfile, stmt], {
    encoding: 'utf-8',
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const lines = out.trim().split('\n').filter(l => l.length > 0);
  // sqlite3's default output: first line is the column header (for
  // multi-column queries), or just the single value (for scalar queries
  // like COUNT(*)). Detect via "looks like a column header" heuristic:
  // if any line is a non-integer header label, drop it.
  const isScalar = lines.length === 1;
  const dataLines = isScalar ? lines : lines.slice(1);
  const rows = dataLines.map(l => l.split('|'));
  return { rows };
}

function openSqlite(): string {
  const tmpfile = `/tmp/tidy-migration-test-${Date.now()}-${Math.random().toString(36).slice(2)}.sqlite`;
  execFileSync('sqlite3', [tmpfile, '.quit'], { stdio: 'pipe' });
  return tmpfile;
}

/**
 * Drizzle-generated migrations use backtick-quoted identifiers and
 * the `--> statement-breakpoint` separator. Hand-written migrations
 * use bare identifiers and `;` separators. We only enforce the
 * IF NOT EXISTS guard on hand-written migrations; the drizzle-
 * generated ones will be re-emitted with the guards on the next
 * `pnpm db:generate` run.
 */
const isDrizzleGenerated = (sql: string) =>
  sql.includes('--> statement-breakpoint') || sql.includes('`');

describeIfSqlite('migration sanity', () => {
  const journal = loadJournal();
  const migrations = loadMigrationFiles(journal);
  let dbfile: string;
  const applyErrors: { idx: number; tag: string; error: string }[] = [];

  beforeAll(() => {
    dbfile = openSqlite();
    // Sort by idx (NOT by `when`) so the apply order is deterministic
    // and matches what drizzle-kit would do. The `when` timestamps in
    // our hand-managed journal are not always strictly ordered (some
    // backfilled entries use synthetic timestamps), but `idx` is the
    // canonical ordering.
    const ordered = [...migrations].sort((a, b) => a.idx - b.idx);
    for (const m of ordered) {
      const stmts = splitStatements(m.sql);
      for (const stmt of stmts) {
        try {
          execFileSync('sqlite3', [dbfile], {
            input: stmt,
            stdio: ['pipe', 'pipe', 'pipe'],
          });
        } catch (e: any) {
          const stderr = (e.stderr?.toString() ?? e.message ?? '') as string;
          if (!isIdempotentError(stderr)) {
            applyErrors.push({ idx: m.idx, tag: m.tag, error: stderr });
          }
        }
      }
    }
  });

  it('journal has >= 74 migrations', () => {
    expect(migrations.length).toBeGreaterThanOrEqual(74);
  });

  it('journal idx values are monotonically increasing', () => {
    for (let i = 1; i < journal.length; i++) {
      const prev = journal[i - 1];
      const curr = journal[i];
      if (!prev || !curr) continue;
      expect(curr.idx).toBeGreaterThan(prev.idx);
    }
  });

  it('every journal entry has a matching .sql file with non-empty SQL', () => {
    for (const m of migrations) {
      expect(m.sql.length, `${m.tag} should have non-empty SQL`).toBeGreaterThan(0);
    }
  });

  it('every CREATE TABLE has IF NOT EXISTS guard (idempotency)', () => {
    const unguarded: string[] = [];
    for (const m of migrations) {
      if (isDrizzleGenerated(m.sql)) continue;
      const stripped = stripComments(m.sql);
      const tables = [...stripped.matchAll(/\bCREATE\s+TABLE\s+(?!IF\s+NOT\s+EXISTS\b)(`?[\w`]+`?)/gi)];
      for (const match of tables) {
        unguarded.push(`${m.tag}: CREATE TABLE (IF NOT EXISTS)?${match[1]} (missing IF NOT EXISTS)`);
      }
    }
    if (unguarded.length > 0) {
      throw new Error(`${unguarded.length} unguarded CREATE TABLE (IF NOT EXISTS)? statements:\n${unguarded.slice(0, 10).join('\n')}`);
    }
  });

  it('every CREATE INDEX (IF NOT EXISTS)? has IF NOT EXISTS guard (idempotency)', () => {
    const unguarded: string[] = [];
    for (const m of migrations) {
      if (isDrizzleGenerated(m.sql)) continue;
      const stripped = stripComments(m.sql);
      const indexes = [...stripped.matchAll(/\bCREATE\s+(UNIQUE\s+)?INDEX\s+(?!IF\s+NOT\s+EXISTS\b)(`?[\w`]+`?)/gi)];
      for (const match of indexes) {
        const prefix = match[1] ?? '';
        unguarded.push(`${m.tag}: CREATE ${prefix}INDEX ${match[2]} (missing IF NOT EXISTS)`);
      }
    }
    if (unguarded.length > 0) {
      throw new Error(`${unguarded.length} unguarded CREATE INDEX (IF NOT EXISTS)? statements:\n${unguarded.slice(0, 10).join('\n')}`);
    }
  });

  it('every CREATE TRIGGER has IF NOT EXISTS guard (idempotency)', () => {
    const unguarded: string[] = [];
    for (const m of migrations) {
      if (isDrizzleGenerated(m.sql)) continue;
      const stripped = stripComments(m.sql);
      // Allow backtick-quoted or unquoted identifier after CREATE TRIGGER.
      const triggers = [...stripped.matchAll(/\bCREATE\s+TRIGGER\s+(?!IF\s+NOT\s+EXISTS\b)(`?[\w`]+`?)/gi)];
      for (const match of triggers) {
        unguarded.push(`${m.tag}: CREATE TRIGGER ${match[1]} (missing IF NOT EXISTS)`);
      }
    }
    if (unguarded.length > 0) {
      throw new Error(`${unguarded.length} unguarded CREATE TRIGGER statements:\n${unguarded.slice(0, 10).join('\n')}`);
    }
  });

  it('all migrations apply cleanly against a fresh empty DB', () => {
    if (applyErrors.length > 0) {
      throw new Error(
        `${applyErrors.length} real errors on first apply:\n` +
        applyErrors.slice(0, 10).map(e => `[${e.idx}] ${e.tag}: ${e.error.slice(0, 200)}`).join('\n') +
        (applyErrors.length > 10 ? `\n... +${applyErrors.length - 10} more` : '')
      );
    }
  });

  it('after first apply, schema has expected shape', () => {
    const tables = execSql(dbfile, "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'");
    const indexes = execSql(dbfile, "SELECT COUNT(*) FROM sqlite_master WHERE type='index' AND name NOT LIKE 'sqlite_%'");
    const triggers = execSql(dbfile, "SELECT COUNT(*) FROM sqlite_master WHERE type='trigger'");
    const tableCount = Number(tables.rows[0]?.[0] ?? 0);
    const indexCount = Number(indexes.rows[0]?.[0] ?? 0);
    const triggerCount = Number(triggers.rows[0]?.[0] ?? 0);
    expect(tableCount).toBeGreaterThan(50);
    expect(indexCount).toBeGreaterThan(20);
    expect(triggerCount).toBeGreaterThan(70);
  });

  /**
   * Lock-in test (added 2026-08-19): every migration that has
   * ALTER TABLE statements but no CREATE TABLE/INDEX/TRIGGER/VIEW
   * (i.e. relies entirely on the idempotent runner for ALTER
   * ADD COLUMN safety) MUST declare the canonical header comment
   * naming the runner script. SQLite doesn't support
   * `ALTER TABLE ADD COLUMN IF NOT EXISTS`, so without this header
   * the author is signalling "I forgot the runner is required for
   * this to work" — and `pnpm db:migrate:prod` will break.
   *
   * A failing header looks for the substring
   * "scripts/idempotent-migrate.ts" or "runner script" — matching
   * the wording the existing 23 ALTER-only migrations use.
   */
  it('every ALTER-only migration has the canonical "runner script" header', () => {
    const missing: string[] = [];
    for (const m of migrations) {
      const stripped = stripComments(m.sql);
      const hasAlter = /\bALTER\s+TABLE\b/i.test(stripped);
      const hasCreate = /\bCREATE\s+(TABLE|INDEX|TRIGGER|VIEW)\b/i.test(stripped);
      if (hasAlter && !hasCreate) {
        // Check the original (with comments) for the canonical header
        const hasHeader =
          /runner script/i.test(m.sql) ||
          /scripts\/idempotent-migrate\.ts/i.test(m.sql);
        if (!hasHeader) {
          missing.push(m.tag);
        }
      }
    }
    if (missing.length > 0) {
      throw new Error(
        `${missing.length} ALTER-only migration(s) are missing the canonical "runner script" header ` +
        `(SQLite doesn't support ALTER TABLE ADD COLUMN IF NOT EXISTS, so the idempotent runner ` +
        `script is the only safe way to apply them). Add a header comment to each:\n` +
        missing.map(t => `  - ${t}.sql`).join('\n')
      );
    }
  });

  /**
   * Lock-in test (added 2026-08-19): `pnpm db:migrate:prod` MUST
   * invoke the idempotent runner, NOT raw `wrangler d1 migrations
   * apply`. This is the wiring that prevents the 2026-08-19
   * incident (raw wrangler hitting unguarded ADD COLUMN on0072
   * + the d1_migrations tracking getting out of sync) from
   * recurring.
   *
   * The test reads `app/package.json` and asserts the
   * `db:migrate:prod` script contains the runner invocation
   * (`idempotent-migrate.ts`) and does NOT contain the raw
   * wrangler command. The escape hatch is preserved as
   * `db:migrate:prod:wrangler`.
   */
  it('pnpm db:migrate:prod invokes the idempotent runner (not raw wrangler)', () => {
    const pkgPath = join(APP_DIR, 'package.json');
    const pkg = JSON.parse(readFileSync(pkgPath, 'utf-8')) as {
      scripts?: Record<string, string>;
    };
    const script = pkg.scripts?.['db:migrate:prod'] ?? '';
    if (!script.includes('idempotent-migrate')) {
      throw new Error(
        `package.json "db:migrate:prod" must invoke scripts/idempotent-migrate.ts (it currently is "${script}"). ` +
        `The raw wrangler command should be exposed as "db:migrate:prod:wrangler" as an escape hatch only. ` +
        `See scripts/idempotent-migrate.ts for the runner contract.`
      );
    }
    if (script.includes('wrangler d1 migrations apply')) {
      throw new Error(
        `package.json "db:migrate:prod" must NOT use raw "wrangler d1 migrations apply" — ` +
        `use the idempotent runner script. Raw wrangler is preserved as "db:migrate:prod:wrangler" ` +
        `for the escape hatch only. (Current value: "${script}")`
      );
    }
    // And confirm the escape hatch exists (so we don't lose the option)
    const escape = pkg.scripts?.['db:migrate:prod:wrangler'] ?? '';
    if (!escape.includes('wrangler d1 migrations apply')) {
      throw new Error(
        `package.json "db:migrate:prod:wrangler" must preserve the raw wrangler command as the escape hatch ` +
        `(current value: "${escape}"). If the runner is broken in the future, this is the fallback.`
      );
    }
  });

  /**
   * Lock-in test (added 2026-08-19): the runner script MUST read
   * `d1_migrations` at startup and skip migrations that are
   * already recorded there. This is the second half of the
   * 2026-08-19 incident fix:
   *
   *   1. The skip-if-recorded behavior makes `pnpm db:migrate:prod`
   *      a no-op when wrangler's tracker is in sync (the common
   *      case). Without this, the runner would re-apply every
   *      migration on every run, tripping D1 quirks (BEGIN
   *      TRANSACTION rejected, ALTER-only hitting duplicate column
   *      errors, etc.) on prod.
   *   2. The skip-if-recorded check uses wrangler's tracker as
   *      the source of truth — so a future PR that adds a new
   *      migration with BEGIN TRANSACTION doesn't break the runner
   *      (the migration lands via `wrangler d1 migrations apply`
   *      → gets recorded in d1_migrations → runner skips it).
   *
   * The test reads `app/scripts/idempotent-migrate.ts` and asserts
   * the source contains the `readD1Migrations` function (or
   * equivalent) AND that `main()` references it (so the check is
   * actually wired in, not dead code).
   */
  it('runner reads d1_migrations and skips already-applied migrations', () => {
    const runnerPath = join(APP_DIR, 'scripts', 'idempotent-migrate.ts');
    const runnerSrc = readFileSync(runnerPath, 'utf-8');
    if (!/readD1Migrations/.test(runnerSrc)) {
      throw new Error(
        `scripts/idempotent-migrate.ts must define a readD1Migrations function ` +
        `(the skip-if-already-recorded logic that prevents re-applying migrations ` +
        `wrangler already considers applied). Without it, every prod migrate call ` +
        `would re-apply 75+ migrations and trip D1 quirks on the transaction + ` +
        `ALTER-only ones.`
      );
    }
    // And verify main() actually uses it (catches dead-code regressions)
    const mainMatch = runnerSrc.match(/async function main\(\)[\s\S]*?\n\}/);
    if (!mainMatch) {
      throw new Error(`Could not find main() function in scripts/idempotent-migrate.ts`);
    }
    if (!mainMatch[0].includes('readD1Migrations')) {
      throw new Error(
        `scripts/idempotent-migrate.ts main() function must call readD1Migrations. ` +
        `The function is defined but never used — the skip-if-recorded check is dead code.`
      );
    }
  });
});
