-- Migration hardened with IF NOT EXISTS guards (2026-08-19).
-- Idempotent: re-running against a DB with the schema already applied
-- is a no-op. See scripts/idempotent-migrate.ts for the runner.

-- PR C (§16.5) — Stripe webhook event idempotency log.
--
-- Stripe retries webhooks on 5xx. To avoid double-processing, the
-- webhook route writes a row keyed by `event.id` (the unique event
-- ID from Stripe) BEFORE doing the work. If the row already exists,
-- the route returns 200 immediately (Stripe considers the retry
-- delivered). If the work throws, the row is rolled back (no entry
-- written), Stripe retries, and the work runs again.
--
-- Hand-written 2026-08-10. See migrations/AGENTS.md for the
-- journal protocol — you must also edit meta/_journal.json to
-- add idx 19.

CREATE TABLE IF NOT EXISTS stripe_events (
  id TEXT PRIMARY KEY,
  type TEXT NOT NULL,
  org_id TEXT REFERENCES organizations(id) ON DELETE SET NULL,
  payload TEXT NOT NULL,
  processed_at INTEGER NOT NULL DEFAULT (unixepoch() * 1000)
);

CREATE INDEX IF NOT EXISTS stripe_events_org_idx ON stripe_events (org_id);
