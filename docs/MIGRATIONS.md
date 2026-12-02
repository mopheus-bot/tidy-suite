# Migrations

This file is the reference for authoring and running database migrations in the TidySuite backend (`app/`, a pnpm project root running Hono on Cloudflare Workers with D1/SQLite and Drizzle ORM). Read it before running `pnpm db:generate`, `wrangler d1 migrations apply`, `pnpm tsx scripts/idempotent-migrate.ts`, or editing any file under `app/migrations/`.

> **Ask before you write.**Before running any command that writes to `meta/_journal.json`, or any command that executes SQL against the production D1 database, ask first. The cost of a wrong migration on production is high; the cost of asking is low.
>
> In the commands below, `<production-db>` stands for the production D1 database's binding name in `app/wrangler.toml`. All paths in this file are relative to `app/migrations/` unless stated otherwise.

## The journal is hand-managed

```
migrations/
├── 0000_*.sql                 # applied migrations (drizzle-kit-generated
│                               # OR hand-written for hot-fixes — see below)
├── 0011_*.sql
├── 0012_usage_events_llm_draft.sql   # intentionally a no-op
└── meta/
    └── _journal.json          # drizzle-kit's migration index (hand-managed)
```

`meta/_journal.json` is the canonical index of which migrations have been applied. drizzle-kit normally rewrites this file every time you run `pnpm db:generate`. **For this project, the journal is hand-managed.**

Why: many migrations were applied directly to production with `wrangler d1 execute <production-db> --file=...` over the weeks between the 2026-08-14 cutover and the 2026-08-18 propagation. drizzle-kit has no record of those `wrangler d1 execute` runs — if you let it regenerate the journal, it will produce brand-new migration entries with different SQL than what is actually in production, and the next `db:migrate` will try to re-apply schema that is already there.

**Current state (as of the 2026-08-19 snapshot):**the journal had 76 entries (idx 0–75) covering every `.sql` file in the directory. Every migration 0046–0075 had an `IF NOT EXISTS` guard on its CREATE statements, so re-running `wrangler d1 migrations apply` on an already-migrated DB is safe. The 23 ALTER-only migrations (no CREATE statements) were handled by the idempotent runner script, which became the default `pnpm db:migrate:prod` path. Migration 0075 was in a third category — table-recreation (table-copy + DROP + RENAME pattern from migration 0028) to widen the `email_log.type` CHECK constraint. See "CHECK-constraint widening" below.

The journal has continued to grow since that snapshot: it now carries 87 entries (idx 0–86), and the ALTER-only set has grown from 23 to 27 journal-tracked migrations (the four added since are 0044, 0057, 0086, and 0087). The `IF NOT EXISTS` guard on 0046–0075 still holds.

**Rule:**when adding a new migration, do ONE of:

1. **Hand-write the SQL file**(preferred for hot-fixes and small schema changes). Match the existing format: header comment with the rationale, a `drizzle-kit`-compatible filename like `NNNN_snake_name.sql`, then the SQL. Then **edit `meta/_journal.json` to add the new entry**— copy the last entry, bump `idx`, set the new `tag`, and set `when` to a Unix-ms timestamp greater than the previous entry. For hand-written migrations, **add `IF NOT EXISTS` guards**on all CREATE TABLE / INDEX / TRIGGER statements so re-running against an already-migrated DB is a no-op.

2. **Use `pnpm db:generate`**(only for changes driven by `schema.ts` that you want drizzle-kit to author for you). After it runs, the new entry will be appended to `_journal.json` automatically. DO NOT touch the rest of the journal — drizzle-kit rewrites the whole file but only the new entry will be new; the existing entries must remain byte-identical.

## Recovery if drizzle-kit overwrites the journal

If you accidentally ran `db:generate` and it produced a new journal that doesn't match production:

1. `git diff meta/_journal.json` — review the changes.
2. If any existing entries have changed SQL, that's drizzle-kit proposing to re-apply. Don't accept those.
3. Revert the journal to the previous version with `git checkout HEAD -- meta/_journal.json`, then re-add ONLY the new entry by hand.
4. The actual migration file drizzle-kit generated for you is fine to keep — it just needs to be re-indexed in the journal.

## Building a local database from scratch

```bash
pnpm db:bootstrap:local
```

This is the command a fresh clone needs. The two paths below it —
`pnpm db:migrate:local` and `pnpm db:migrate:local:wrangler` — are
designed for a database that already exists, and neither of them can
build one from an empty file:

- The runner applies each statement through `wrangler d1 execute`, and
  D1 rejects the explicit `BEGIN TRANSACTION` that migration `0043`
  uses for its table rebuild ("To execute a transaction, please use the
  state.storage.transaction APIs"). On a database that has never been
  migrated, `0043` is not in `d1_migrations`, so the runner tries to
  apply it and aborts.
- `wrangler d1 migrations apply` sends whole files, which is why it
  handles the trigger blocks — but D1's local emulator then reports
  migration `0033`'s trigger as referencing a missing column
  (`NEW.segment`) even though `0032` added it immediately before.

Neither is a data-loss bug. Production is migrated and healthy; this is
only about what a clone can do on a laptop.

`db:bootstrap:local` replays the journal against the local D1 file with
the `sqlite3` binary — which is what SQLite actually is underneath
miniflare, and what the migration sanity test already uses to prove the
journal applies cleanly to an empty database. It tolerates the same
idempotency errors the runner tolerates (`table already exists`,
`duplicate column name`, `index already exists`, `trigger already
exists`, `view already exists`) and fails on anything else, naming the
migration.

It also writes the `d1_migrations` rows for every migration it applied,
so `pnpm db:migrate:local` afterwards is a no-op. The two commands
compose instead of fighting.

## The idempotent runner script

For the ALTER-only migrations (0002, 0003, 0005, 0007, 0013, 0014, 0015, 0016, 0017, 0018, 0021, 0024, 0026, 0031, 0032, 0034, 0036, 0055, 0056, 0063, 0066, 0070, 0072 — and the four added since that snapshot, 0044, 0057, 0086, 0087) SQLite doesn't support `ALTER TABLE ADD COLUMN IF NOT EXISTS`. The runner script handles them:

```bash
pnpm tsx scripts/idempotent-migrate.ts              # local D1
pnpm tsx scripts/idempotent-migrate.ts --remote     # prod D1
pnpm tsx scripts/idempotent-migrate.ts --dry-run    # show plan, no changes
pnpm tsx scripts/idempotent-migrate.ts --from=0046  # start at a specific migration
```

The runner reads the journal plus each migration file, splits them into individual statements (respecting `BEGIN...END` block nesting in triggers and drizzle's `--> statement-breakpoint` separator), runs each statement via `pnpm wrangler d1 execute`, and treats these errors as idempotency violations (not failures):

- `table X already exists`
- `duplicate column name X`
- `index X already exists`
- `trigger X already exists`
- `view X already exists`

Anything else aborts with a clear error pointing at the failing migration. Use the runner instead of `pnpm db:migrate:local` on a dirty local D1 (i.e., one where some migrations were applied directly via `wrangler d1 execute --file=...` rather than via the journal).

**The runner is only safe for ALTER-only migrations.**Its `splitStatements` naively splits on `;`, which breaks any `CREATE TRIGGER ... BEGIN SELECT RAISE(ABORT, '...'); END` block (the `;` inside `BEGIN...END` confuses it). Migrations 0058, 0059, 0075, and others that have internal `;` in triggers must be applied via `wrangler d1 migrations apply --remote` (which sends the whole file as one).

**Incident — 2026-08-19, migration 0075.**The runner hit exactly that limit: it silently failed on the trigger recreations, because the `;` inside the `BEGIN SELECT RAISE(ABORT, ...); END` block broke the naive statement split. The migration appeared to succeed and the triggers were never recreated. `wrangler d1 migrations apply --remote` worked, because it sends the whole file as a single statement.

### d1_migrations tracking (the 2026-08-19 fix)

After every migration successfully applies (no real error), the runner also `INSERT OR IGNORE`s an entry into D1's internal `d1_migrations` table — the same table `wrangler d1 migrations apply` writes to. This keeps wrangler's tracker in sync with the runner's view, so the next `pnpm db:migrate:prod` reports "No migrations to apply" instead of trying to re-apply every migration (which on ALTER-only files = "duplicate column name").

The `name` column is UNIQUE, so the INSERT OR IGNORE makes the runner idempotent end-to-end (a second pass is a no-op, not an error).

### Skip-if-already-recorded (the second 2026-08-19 fix)

The runner also reads `d1_migrations` at startup and **skips**every migration that's already recorded there. This matters for two reasons:

- ALTER-only and BEGIN TRANSACTION migrations (0043, 0058, 0059) can't be re-applied via `wrangler d1 execute --command` — D1 rejects `BEGIN TRANSACTION` from external SQL ("To execute a transaction, please use the state.storage.transaction APIs"). They're already in `d1_migrations` on production, so the runner never tries to re-apply them.
- For all other migrations, "the schema is there and wrangler considers it applied" is the same condition the original runner was solving for. Skipping them avoids the entire class of "re-apply an already-applied migration and trip a D1 quirk" failure mode.

The runner only applies migrations that are in the journal but NOT in `d1_migrations` — i.e. migrations that were applied directly via `wrangler d1 execute --file` per the historical workflow and never made it into wrangler's tracker. For those, the runner applies and records (the `recordMigration` step).

**Incident — 2026-08-19, migration 0072.**This wiring was added in response to a production incident. `pnpm db:migrate:prod` was running raw `wrangler d1 migrations apply`, which hit `duplicate column name: size_override` on migration 0072, because a prior live-verify had applied the column without recording the migration in `d1_migrations`. The schema was correct but wrangler's tracker was stale, so every subsequent `db:migrate:prod` would fail until the missing rows were manually inserted. The fix was the two-part wiring above: the runner records what it applies, and it skips what is already recorded.

### Script wiring (locked 2026-08-19)

The `package.json` scripts are wired so the **only**default path to apply migrations against production goes through the runner:

- `pnpm db:migrate:prod` → `tsx scripts/idempotent-migrate.ts --remote` (the safe path)
- `pnpm db:migrate:prod:wrangler` → `wrangler d1 migrations apply <production-db> --remote` (escape hatch)
- `pnpm db:migrate:local` → `tsx scripts/idempotent-migrate.ts` (safe)
- `pnpm db:migrate:local:wrangler` → `wrangler d1 migrations apply <production-db> --local` (escape hatch)

The `:wrangler` variants are kept as escape hatches for the rare case where the runner is broken (script bug, wrangler API breakage) and we need to apply directly. They should NOT be the default — a test in `migration-idempotency.test.ts` locks this in by reading `app/package.json` and asserting `db:migrate:prod` invokes the runner.

## Rule for new ALTER-only migrations

If you add a new migration whose only statements are `ALTER TABLE ... ADD COLUMN` (no CREATE TABLE/INDEX/TRIGGER/VIEW):

1. **You MUST add the canonical header comment**naming the runner script. The lock-in test in `migration-idempotency.test.ts` ("every ALTER-only migration has the canonical 'runner-script' header") will fail the build if you forget. The canonical wording is:

   ```sql
   -- Migration uses ALTER TABLE statements (no CREATE).
   -- Idempotent: the runner script (scripts/idempotent-migrate.ts)
   -- handles ALTER idempotency by catching "duplicate column name"
   -- errors and treating them as success.
   ```

2. The migration will be applied automatically via `pnpm db:migrate:prod` (which now goes through the runner). Don't run `pnpm db:migrate:prod:wrangler` for new migrations unless the runner is broken — the manual INSERT into `d1_migrations` you'd have to do otherwise is exactly the bug this whole structure prevents.

## CHECK-constraint widening (table-recreate recipe)

SQLite doesn't support `ALTER TABLE ... MODIFY COLUMN` on a CHECK constraint — you must drop and recreate the table to widen the constraint's allowed values. The canonical recipe (from migrations 0028 and 0075):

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

The triggers MUST be recreated or the migration-idempotency test's `triggerCount > 70` floor fails (the per-table `org_id_required_*` triggers are the bulk of the trigger count; dropping one table silently drops 2 triggers).

**Verify the recipe worked**before declaring victory:

- `SELECT sql FROM sqlite_master WHERE type='table' AND name='<table>';` — confirm the new CHECK constraint is in place.
- `SELECT COUNT(*) FROM <table>;` — confirm the row count matches pre-migration.
- `SELECT name FROM sqlite_master WHERE type='trigger' AND name LIKE '<table>%';` — confirm the triggers are back.

**Incident — 2026-08-19, migration 0075.**A no-op `SELECT 1` migration shipped that claimed to widen the enum but didn't. Drizzle's `text('type', { enum: [...] })` is TypeScript-only and did not update the production SQLite CHECK constraint (which had been added by an unrecorded `wrangler d1 execute`). The no-op shipped, and the first real invite attempt then hit a D1 error. The proper fix was the table-recreate recipe above. **Always query the live production schema before writing a migration that touches a CHECK constraint**— the declared schema in `0000_sour_alex_wilder.sql` may not match what is actually running in production.

## d1_migrations drift repair

**The failure mode.**Two migrations were declared-applied in `d1_migrations` (via the runner at the time) but the actual `ALTER TABLE ADD COLUMN` never landed on production — verified 2026-08-20 via `SELECT sql FROM sqlite_master WHERE name='buildings'` (the `buildings` table was missing the `geocoded_at` column that migration 0071 should have added). The same shape hit migration 0075 earlier (see "CHECK-constraint widening" above). Cause: pre-runner-era manual `wrangler d1 execute --file=...` runs that recorded the migration without actually applying it — or the runner at the time classified it as already-applied without checking the real schema.

**Why the runner can't auto-recover.**The runner (`scripts/idempotent-migrate.ts`) is BY DESIGN a `d1_migrations`-as-source-of-truth consumer. It will SKIP a migration that's already in `d1_migrations`. Repairing drift would require the runner to compare the declared schema (every `.sql` file) against the actual schema (`sqlite_master` introspection), which is bigger scope than the runner was designed for.

**The recipe (locked 2026-08-20):**

1. Verify the drift first. Run
   `pnpm wrangler d1 execute <production-db> --remote --command="SELECT sql FROM sqlite_master WHERE type='table' AND name='<table>'"`.
   Compare against the migration file. If columns are missing, drift confirmed.
2. Write a NEW migration that re-applies the missing pieces. Use `IF NOT EXISTS` for indexes (D1 supports them). ALTER TABLE ADD COLUMN does NOT support `IF NOT EXISTS`, but the runner treats "duplicate column name" as an idempotency violation (= success), so writing the same ALTER unguarded is safe.
3. Add the new migration to `meta/_journal.json` (NOT to `d1_migrations` directly — the journal is hand-managed; the next `pnpm db:migrate:prod` will see it as un-applied and apply it via the runner).
4. Apply the migration to production MANUALLY via
   `pnpm wrangler d1 execute <production-db> --remote --file=app/migrations/00XX_*.sql`.
   The runner would skip it (because `d1_migrations` says the earlier migration is already applied); direct application ensures the column actually lands.
5. Verify post-apply with the same `SELECT sql FROM sqlite_master` query.

## The migration sanity test

`src/__tests__/migration-idempotency.test.ts` is the regression net that prevents the journal drift from recurring. It runs against in-memory SQLite and verifies:

- Every migration in the journal has a matching `.sql` file.
- Every hand-written CREATE TABLE / INDEX / TRIGGER has an `IF NOT EXISTS` guard (drizzle-generated files skipped).
- Every ALTER-only migration has the canonical "runner script" header comment (locked 2026-08-19 — prevents new ALTER-only migrations from being written without the header and breaking `pnpm db:migrate:prod`).
- `pnpm db:migrate:prod` (read from `app/package.json`) invokes the idempotent runner, not raw wrangler (locked 2026-08-19 — prevents a future change from reverting the wiring that caused the 0072 incident).
- The runner reads `d1_migrations` at startup and skips migrations that are already recorded there (locked 2026-08-19 — the second half of the same incident; prevents BEGIN TRANSACTION and ALTER-only migrations from being re-applied via `--command`).
- All migrations apply cleanly against a fresh empty DB.
- The resulting schema has the expected shape: 50+ tables, 20+ indexes, 70+ triggers.

The test is skipped if the `sqlite3` binary is unavailable (CI environments without it). To run locally: `pnpm vitest run src/__tests__/migration-idempotency.test.ts`.

## Notes on specific migrations

**Migration 0012 (`0012_usage_events_llm_draft.sql`) is intentionally a comment-only file.**It is there because the journal references idx 12, and removing the file would cause drizzle-kit to fail on the next generate. See the file's own header comment for the full story: the intent was to add a new `usage_events.type` value, but SQLite (and therefore D1) has no native enum type, so no DDL was required.

**Migration 0071 (`buildings_geocoded_at`)**was declared-applied in `d1_migrations` but the column didn't land on production. It was repaired by migration 0076 (`buildings_geocode_attempts`), shipped 2026-08-20: the 0076 SQL re-issues the 0071 ALTER plus the index creation, and it was applied directly to production via `wrangler d1 execute --file=`. 212 buildings were un-geocoded for roughly 24 hours until the cron ran.

**Migration 0075 (`email_log_team_types`)**was declared-applied but the CHECK-constraint widening never landed (the table-copy + DROP + RENAME pattern silently no-ops when the new table is skipped). The same recipe applies: ship a migration that re-runs the pattern, and apply it directly.

**Migration 0028 (`0028_email_log_signature_types.sql`) is a known open problem.**It recreates `email_log` with a widened `type` CHECK constraint and copies existing rows into the new table. Because the copy enforces the new constraint against live data, it fails on production rows whose `type` value is not in the allowed list. As a result the idempotent runner cannot get past 0028 on production, and recent migrations have had to be applied with a direct `wrangler d1 execute --file` instead of `pnpm db:migrate:prod`. This is tracked as a separate backend ticket.
