#!/usr/bin/env node
// Create a local D1 database from the migration journal.
//
//   pnpm db:bootstrap:local
//
// Why this exists
// ---------------
// `pnpm db:migrate:local` (the idempotent runner) is the right command
// for reconciling a database that already exists — that is what it was
// built for, after the 2026-08-19 production incident. It is the wrong
// command for a clone that has never had a database: it applies every
// migration through `wrangler d1 execute`, and D1's local emulator
// rejects the explicit `BEGIN TRANSACTION` that migration 0043 uses for
// its table rebuild, and rejects the `d1_migrations` bookkeeping on a
// database where that table does not exist yet.
//
// `wrangler d1 migrations apply` has the same problem in a different
// place: D1's emulator reports a trigger's `NEW.segment` column as
// missing even though the migration before it added it.
//
// Neither is a data-loss bug — production is migrated and healthy — but
// it means a fresh clone cannot build a database with the documented
// commands, which is a bad first impression and a bad afternoon.
//
// This script sidesteps the emulator. It replays the journal against
// the local D1 file with the `sqlite3` binary, which is what SQLite
// actually is underneath, and what the migration sanity test
// (`src/__tests__/migration-idempotency.test.ts`) already uses to
// prove that the journal applies cleanly to an empty database.
//
// After this runs, `pnpm db:migrate:local` is a no-op: every migration
// is recorded in `d1_migrations`, which is the table the runner checks
// before applying anything.
//
// Requirements: `sqlite3` on PATH (macOS ships it; Linux runners
// usually have it), and `wrangler` for materialising the local file.

import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const APP_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const MIGRATIONS_DIR = join(APP_DIR, 'migrations');
const JOURNAL_PATH = join(MIGRATIONS_DIR, 'meta', '_journal.json');
const WRANGLER_STATE = join(APP_DIR, '.wrangler', 'state', 'v3', 'd1');

// The same categories the idempotent runner treats as "already applied".
// Anything else is a real failure and stops the script.
const IDEMPOTENT_ERROR_PATTERNS = [
  /table .* already exists/i,
  /duplicate column name/i,
  /index .* already exists/i,
  /trigger .* already exists/i,
  /view .* already exists/i,
];

function fail(message) {
  console.error('\x1b[31m' + message + '\x1b[0m');
  process.exit(1);
}

function have(cmd, args) {
  try {
    execFileSync(cmd, args, { stdio: 'pipe' });
    return true;
  } catch {
    return false;
  }
}

if (!have('sqlite3', ['--version'])) {
  fail('sqlite3 is not on PATH. Install it (macOS ships it at /usr/bin/sqlite3) and re-run.');
}

// ---------------------------------------------------------------- local file

// wrangler materialises the local database on first use, at a path that
// is derived from the database id. Ask wrangler to touch it, then find it.
if (!existsSync(WRANGLER_STATE)) {
  console.log('· materialising the local D1 database');
  try {
    execFileSync(
      'npx',
      ['wrangler', 'd1', 'execute', 'tidy-prod', '--local', '--command', 'SELECT 1'],
      { cwd: APP_DIR, stdio: 'pipe' }
    );
  } catch (err) {
    const detail = (err.stderr || err.stdout || '').toString().split('\n').slice(-4).join('\n');
    fail('could not materialise the local D1 database.\n' + detail);
  }
}

function findLocalDatabase() {
  const candidates = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir)) {
      const full = join(dir, entry);
      if (statSync(full).isDirectory()) walk(full);
      else if (entry.endsWith('.sqlite') && entry !== 'metadata.sqlite') candidates.push(full);
    }
  };
  if (existsSync(WRANGLER_STATE)) walk(WRANGLER_STATE);
  return candidates[0];
}

const dbFile = findLocalDatabase();
if (!dbFile) fail('could not find the local D1 sqlite file under .wrangler/state/v3/d1');

// ---------------------------------------------------------------- replay

const journal = JSON.parse(readFileSync(JOURNAL_PATH, 'utf8')).entries;

console.log('· replaying ' + journal.length + ' journal migrations with sqlite3');

let applied = 0;
let tolerated = 0;
const problems = [];

for (const entry of journal) {
  const file = join(MIGRATIONS_DIR, entry.tag + '.sql');
  if (!existsSync(file)) {
    problems.push(entry.tag + ': journal entry has no .sql file');
    continue;
  }
  const sql = readFileSync(file, 'utf8');

  let stderr = '';
  try {
    execFileSync('sqlite3', [dbFile], { input: sql, stdio: ['pipe', 'pipe', 'pipe'] });
  } catch (err) {
    stderr = (err.stderr || '').toString();
  }

  // sqlite3 reports errors on stderr and keeps going, so the exit code
  // is not the signal — the stderr text is.
  const errorLines = stderr
    .split('\n')
    .filter((line) => /^(Error|Parse error):/i.test(line.trim()));

  for (const line of errorLines) {
    if (IDEMPOTENT_ERROR_PATTERNS.some((p) => p.test(line))) {
      tolerated++;
    } else {
      problems.push(entry.tag + ': ' + line.trim());
    }
  }
  applied++;
}

// ---------------------------------------------------------------- bookkeeping

// Record what was applied so `pnpm db:migrate:local` skips it and the
// two commands compose instead of fighting.
//
// The `name` is the journal tag plus the `.sql` suffix — that is what
// `wrangler d1 migrations apply` writes into this table, and what the
// idempotent runner compares against (scripts/idempotent-migrate.ts
// looks for `m.tag + '.sql'`). Writing the bare tag here would leave
// the runner re-applying every migration.
const now = Date.now();
const rows = journal
  .map((e) => "('" + e.tag + ".sql', " + now + ")")
  .join(',\n  ');
execFileSync('sqlite3', [dbFile], {
  input:
    'CREATE TABLE IF NOT EXISTS d1_migrations (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE, applied_at INTEGER NOT NULL);\n' +
    'DELETE FROM d1_migrations;\n' +
    'INSERT INTO d1_migrations (name, applied_at) VALUES\n  ' +
    rows +
    ';\n',
  stdio: ['pipe', 'pipe', 'pipe'],
});

// ---------------------------------------------------------------- result

const tables = execFileSync('sqlite3', [dbFile, "SELECT count(*) FROM sqlite_master WHERE type='table';"], {
  encoding: 'utf8',
}).trim();
const triggers = execFileSync('sqlite3', [dbFile, "SELECT count(*) FROM sqlite_master WHERE type='trigger';"], {
  encoding: 'utf8',
}).trim();

console.log('\n· ' + applied + ' migrations applied, ' + tolerated + ' already-present statements tolerated');
console.log('· ' + tables + ' tables, ' + triggers + ' triggers');

if (problems.length) {
  console.error('\n\x1b[31m' + problems.length + ' migration(s) failed:\x1b[0m');
  for (const p of problems) console.error('  - ' + p);
  process.exit(1);
}

console.log('\n\x1b[32mLocal database ready.\x1b[0m');
console.log('Next: pnpm dev');
