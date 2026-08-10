# AGENTS.md — migrations

> Read this before running `pnpm db:generate`, `wrangler d1 migrations apply`,
> or editing files in this directory.

## File layout

```
migrations/
├── 0000_*.sql                 # applied migrations (drizzle-kit-generated
│                               # OR hand-written for hot-fixes — see below)
├── 0011_*.sql
├── 0012_usage_events_llm_draft.sql   # intentionally a no-op
└── meta/
    └── _journal.json          # drizzle-kit's migration index
```

## The journal is hand-managed

`meta/_journal.json` is the canonical index of which migrations have been
applied. drizzle-kit normally rewrites this file every time you run
`pnpm db:generate`. **For this project, the journal is hand-managed.**

Why: migrations 0008–0010 were applied directly to production with
`wrangler d1 execute tidy-prod --file=...` before the Drizzle schema
caught up. drizzle-kit has no record of those `wrangler d1 execute`
runs — if you let it regenerate the journal, it will produce a brand
new 0008/0009/0010 with different SQL than what's actually in prod,
and the next `db:migrate` will try to re-apply schema that's already
there.

**Rule:** when adding a new migration, do ONE of:

1. **Hand-write the SQL file** (preferred for hot-fixes and small
   schema changes). Match the existing format: header comment with
   the rationale, a `drizzle-kit`-compatible filename like
   `NNNN_snake_name.sql`, then the SQL. Then **edit
   `meta/_journal.json` to add the new entry** — copy the last entry,
   bump `idx`, set the new `tag`, and set `when` to
   `Date.now()` (drizzle-kit uses Unix ms).

2. **Use `pnpm db:generate`** (only for changes driven by schema.ts
   that you want drizzle-kit to author for you). After it runs, the
   new entry will be appended to `_journal.json` automatically. DO
   NOT touch the rest of the journal — drizzle-kit rewrites the
   whole file but only the new entry will be new; the existing 12
   entries must remain byte-identical.

## Recovery if drizzle-kit overwrites the journal

If you accidentally ran `db:generate` and it produced a new journal
that doesn't match prod:

1. `git diff meta/_journal.json` — review the changes.
2. If any existing entries (idx 0–11) have changed SQL, that's
   drizzle-kit proposing to re-apply. Don't accept those.
3. Revert the journal to the previous version with
   `git checkout HEAD -- meta/_journal.json`, then re-add ONLY the
   new entry by hand.
4. The actual migration file drizzle-kit generated for you is fine
   to keep — it just needs to be re-indexed in the journal.

## A note on migration 0012

0012 is intentionally a comment-only file. It's there because the
journal references idx 12, and removing the file would cause
drizzle-kit to fail on the next generate. See the file's own header
comment for the full story.

## When in doubt

ASK before running any command that writes to the journal or
executes SQL against `tidy-prod`. The cost of a wrong migration on
prod is high; the cost of asking is low.
