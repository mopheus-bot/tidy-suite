# AGENTS.md — migrations

> Read this before running `pnpm db:generate`, `wrangler d1 migrations apply`,
> `pnpm tsx scripts/idempotent-migrate.ts`, or editing files in this directory.

## File layout

```
migrations/
├── 0000_*.sql                 # applied migrations (drizzle-kit-generated
│                               # OR hand-written for hot-fixes — see below)
├── 0011_*.sql
├── 0012_usage_events_llm_draft.sql   # intentionally a no-op
└── meta/
    └── _journal.json          # drizzle-kit's migration index (hand-managed)
```

## The journal is hand-managed

`meta/_journal.json` is the canonical index of which migrations have been
applied. drizzle-kit normally rewrites this file every time you run
`pnpm db:generate`. **For this project, the journal is hand-managed.**

Why: many migrations were applied directly to production with
`wrangler d1 execute tidy-prod --file=...` over the weeks between
the v2 M1 cutover (2026-08-14) and the v3 propagation (2026-08-18). drizzle-kit
has no record of those `wrangler d1 execute` runs — if you let it
regenerate the journal, it will produce brand-new migration entries
with different SQL than what's actually in prod, and the next
`db:migrate` will try to re-apply schema that's already there.

**Current state (as of 2026-08-19):** the journal has 76 entries
(idx 0–75) covering every `.sql` file in this directory. Every
migration 0046–0075 has an `IF NOT EXISTS` guard on its CREATE
statements, so re-running `wrangler d1 migrations apply` on an
already-migrated DB is safe. The 8 ALTER-only migrations (no CREATE
statements — 0055, 0056, 0057, 0063, 0066, 0069, 0070, 0072) are
handled by the idempotent runner script (see below). **Migration
0075 is in a third category — table-recreation** (table-copy +
DROP + RENAME pattern from migration 0028) to widen the
`email_log.type` CHECK constraint. See the "CHECK-constraint
widening" rule below.

**Rule:** when adding a new migration, do ONE of:

1. **Hand-write the SQL file** (preferred for hot-fixes and small
   schema changes). Match the existing format: header comment with
   the rationale, a `drizzle-kit`-compatible filename like
   `NNNN_snake_name.sql`, then the SQL. Then **edit
   `meta/_journal.json` to add the new entry** — copy the last entry,
   bump `idx`, set the new `tag`, and set `when` to a Unix-ms
   timestamp greater than the previous entry. For hand-written
   migrations, **add `IF NOT EXISTS` guards** on all CREATE TABLE /
   INDEX / TRIGGER statements so re-running against an
   already-migrated DB is a no-op.

2. **Use `pnpm db:generate`** (only for changes driven by schema.ts
   that you want drizzle-kit to author for you). After it runs, the
   new entry will be appended to `_journal.json` automatically. DO
   NOT touch the rest of the journal — drizzle-kit rewrites the
   whole file but only the new entry will be new; the existing
   entries must remain byte-identical.

## Recovery if drizzle-kit overwrites the journal

If you accidentally ran `db:generate` and it produced a new journal
that doesn't match prod:

1. `git diff meta/_journal.json` — review the changes.
2. If any existing entries (idx 0–75) have changed SQL, that's
   drizzle-kit proposing to re-apply. Don't accept those.
3. Revert the journal to the previous version with
   `git checkout HEAD -- meta/_journal.json`, then re-add ONLY the
   new entry by hand.
4. The actual migration file drizzle-kit generated for you is fine
   to keep — it just needs to be re-indexed in the journal.

## The idempotent runner script

For the 7 ALTER-only migrations (0055, 0056, 0057, 0063, 0066,
0069, 0070, 0072) SQLite doesn't support `ALTER TABLE ADD COLUMN
IF NOT EXISTS`. The runner script handles them:

```bash
pnpm tsx scripts/idempotent-migrate.ts              # local D1
pnpm tsx scripts/idempotent-migrate.ts --remote     # prod D1
pnpm tsx scripts/idempotent-migrate.ts --dry-run    # show plan, no changes
pnpm tsx scripts/idempotent-migrate.ts --from=0046  # start at a specific migration
```

The runner reads the journal + each migration file, splits into
individual statements (respecting BEGIN...END block nesting in
triggers + drizzle's `--> statement-breakpoint` separator), runs
each statement via `pnpm wrangler d1 execute`, and treats these
errors as idempotency violations (not failures):

- `table X already exists`
- `duplicate column name X`
- `index X already exists`
- `trigger X already exists`
- `view X already exists`

Anything else aborts with a clear error pointing at the failing
migration. Use the runner instead of `pnpm db:migrate:local` on
a dirty local D1 (i.e., one where some migrations were applied
directly via `wrangler d1 execute --file=...` rather than via the
journal).

**The runner is only safe for ALTER-only migrations.** Its
`splitStatements()` naively splits on `;`, which breaks any
`CREATE TRIGGER ... BEGIN SELECT RAISE(ABORT, '...'); END` block
(the `;` inside `BEGIN...END` confuses it). Migrations 0058, 0059,
0075, etc. that have internal `;` in triggers must be applied via
`wrangler d1 migrations apply --remote` (which sends the whole
file as one). The 0075 incident (2026-08-19) hit this: the runner
silently failed on the trigger recreations; `wrangler d1 migrations
apply --remote` worked.

## CHECK-constraint widening (migration 0028 + 0075 recipe)

SQLite doesn't support `ALTER TABLE ... MODIFY COLUMN` on a CHECK
constraint — you must drop + recreate the table to widen the
constraint's allowed values. The canonical recipe (from migrations
0028 and 0075):

```sql
PRAGMA foreign_keys = OFF;
CREATE TABLE IF NOT EXISTS <table>_new (
  ...same shape as <table>, with the wider CHECK constraint...
);
INSERT INTO <table>_new
  SELECT id, col1, col2, ... FROM <table>;
DROP TABLE <table>;
ALTER TABLE <table>_new RENAME TO <table>;
CREATE INDEX IF NOT EXISTS <table>_<idx> ON <table> (<cols>);
-- Recreate any triggers that referenced <table> — SQLite drops
-- triggers when the table is dropped, and the BEFORE INSERT/UPDATE
-- ON <table> references in the new trigger definitions resolve to
-- the renamed table. Look at migrations 0058 (insert triggers) +
-- 0059 (update triggers) for the trigger DDL to copy verbatim.
CREATE TRIGGER IF NOT EXISTS <table>_org_id_required_insert
BEFORE INSERT ON <table>
FOR EACH ROW WHEN NEW.org_id IS NULL
BEGIN SELECT RAISE(ABORT, 'org_id is required for <table>'); END;
CREATE TRIGGER IF NOT EXISTS <table>_org_id_required_update
BEFORE UPDATE ON <table>
FOR EACH ROW WHEN NEW.org_id IS NULL
BEGIN SELECT RAISE(ABORT, 'org_id is required for <table>'); END;
PRAGMA foreign_keys = ON;
```

The triggers MUST be recreated or the migration-idempotency test's
`triggerCount > 70` floor fails (the per-table `org_id_required_*`
triggers are the bulk of the trigger count; dropping one table
silently drops 2 triggers).

**Verify the recipe worked** before declaring victory:

- `SELECT sql FROM sqlite_master WHERE type='table' AND name='<table>';` — confirm the new CHECK constraint is in place.
- `SELECT COUNT(*) FROM <table>;` — confirm the row count matches pre-migration.
- `SELECT name FROM sqlite_master WHERE type='trigger' AND name LIKE '<table>%';` — confirm the triggers are back.

The 0075 incident (2026-08-19) shipped a no-op `SELECT 1` migration
that claimed to widen the enum but didn't — Drizzle's `text('type,
 { enum: [...] })` is TypeScript-only and didn't update the prod
SQLite CHECK constraint (which had been added by an unrecorded
`wrangler d1 execute`). The no-op shipped + the user hit a D1 error
on the first invite attempt. The proper fix is the table-recreate
recipe above. **Always query the live prod schema before writing a
migration that touches a CHECK constraint** — the declared schema
in `0000_sour_alex_wilder.sql` may not match what's actually
running in prod.

## The migration sanity test

`src/__tests__/migration-idempotency.test.ts` is the regression net
that prevents the journal drift from recurring. It runs against
in-memory SQLite and verifies:

- Every migration in the journal has a matching `.sql` file.
- Every hand-written CREATE TABLE / INDEX / TRIGGER has an
  `IF NOT EXISTS` guard (drizzle-generated files skipped).
- All 76 migrations apply cleanly against a fresh empty DB.
- The resulting schema has the expected shape: 50+ tables, 20+
  indexes, 70+ triggers.

The test is skipped if the `sqlite3` binary is unavailable (CI
environments without it). To run locally: `pnpm vitest run
src/__tests__/migration-idempotency.test.ts`.

## A note on migration 0012

0012 is intentionally a comment-only file. It's there because the
journal references idx 12, and removing the file would cause
drizzle-kit to fail on the next generate. See the file's own header
comment for the full story.

## When in doubt

ASK before running any command that writes to the journal or
executes SQL against `tidy-prod`. The cost of a wrong migration on
prod is high; the cost of asking is low.
