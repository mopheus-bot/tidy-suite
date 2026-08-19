-- Migration uses ALTER TABLE statements (no CREATE).
-- Idempotent: the runner script (scripts/idempotent-migrate.ts)
-- handles ALTER idempotency by catching "duplicate column name"
-- errors and treating them as success.

-- Level 4 / lost-bids re-engage: per-operator "forwarding email" so
-- every re-engage email the operator sends gets a copy BCC'd to
-- their own inbox. Stored on the better-auth `user` table.
--
-- Nullable: a user without a forwarding email just doesn't get a
-- BCC. The re-engage endpoint handles null gracefully (skips the
-- BCC field in the Resend call).
--
-- Email format is loosely validated at the application boundary
-- (lib/email.ts / route handlers). D1 doesn't enforce a CHECK
-- constraint because email formats change over time (plus-Tags,
-- IDN, etc.) and we don't want a migration to reject existing
-- rows during a deploy.
--
-- Hand-written 2026-08-10 to skip drizzle-kit's broken journal
-- state. See migrations/AGENTS.md for the protocol — you must
-- also edit meta/_journal.json to add idx 13.

ALTER TABLE user ADD COLUMN forwarding_email TEXT;
