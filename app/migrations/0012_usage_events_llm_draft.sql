-- Level 3 / LLM-SHIFT-PLAN.md: extend usage_events.type enum to
-- include 'llm_bid_draft'. The route layer uses this event type to
-- meter the per-tier monthly limit on the "Draft with AI" button.
--
-- Hand-written 2026-08-09 to keep the migration toolchain out of
-- the way. SQLite CHECK constraints on TEXT-as-enum columns are the
-- mechanism — recreate the column without the check to add the new
-- value, then add the new check.

-- SQLite doesn't support ALTER TABLE ... ALTER COLUMN for dropping
-- constraints. The standard pattern is:
--   1. Create a new table with the new constraint
--   2. Copy data over
--   3. Drop the old table
--   4. Rename the new table
--
-- For a tiny 6-row enum change on a column that's currently a TEXT
-- with no check constraint (we validate in TypeScript + the route
-- layer), the schema change is a no-op at the D1 level. The Drizzle
-- schema's enum is the source of truth for what values are valid.

-- This migration is intentionally a no-op at the SQL level. The
-- enum value is enforced in TypeScript (src/db/schema.ts) and at
-- the application boundary (the LLM route handler only inserts
-- the string 'llm_bid_draft'). D1 stores it as TEXT; no constraint
-- is added or removed.
SELECT 1;
