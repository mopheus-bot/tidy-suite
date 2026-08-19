-- Migration hardened with IF NOT EXISTS guards (2026-08-19).
-- Idempotent: re-running against a DB with the schema already applied
-- is a no-op. See scripts/idempotent-migrate.ts for the runner.

-- Migration 0068: notification_preferences table (H9.1 — 2026-08-18)
--
-- Per DB-HARDEN.md §12 (H9 plan) + UI-UX-ROADMAP.md §9.2:
--   The notification preferences are the per-user per-type
--   opt-in toggles. Each user has 1 row per notification type
--   (the 11 types from §9.4 — role_changed, crew_clocked_in,
--   crew_clocked_out, job_assigned, bid_signed, invoice_paid,
--   customer_message, subscription_past_due, subscription_canceled,
--   email_sent, email_failed, system).
--
-- Why a per-(user, type) UNIQUE constraint:
--   - The H9.4 GET endpoint reads the user's preferences.
--     The endpoint lazily creates the row if missing (with
--     tier-aware defaults per Q9.2 — Free + Solo get
--     email_enabled=0; Pro+ get email_enabled=1).
--   - The H9.4 PATCH endpoint updates the row in place. No
--     INSERT (would violate the unique constraint).
--   - The unique index also speeds up the per-user lookup
--     (the SETTINGS page is the H9.4 hot path).
--
-- Why `email_enabled` is a separate column (not derived
-- from org tier):
--   - The tier gate is a DEFAULT — the user can override
--     per-type (e.g. "I want bid_signed emails but not
--     customer_message emails"). The per-type toggle is
--     the user-facing preference; the tier gate is a
--     server-side default that the lazy-create applies.
--   - The H9.6 email fan-out helper (a future polish) checks
--     the user's email_enabled + the org's tier + the
--     `in_app_enabled` flag before sending.
--   - The `in_app_enabled` flag is always 1 by default
--     (in-app is always available for all tiers). The
--     user can opt out of a specific type in-app if
--     they want (e.g. "stop showing me role_changed
--     notifications").
--
-- Why the UNIQUE(user_id, type) (not the composite PK):
--   - The composite PK would be (user_id, type) — same
--     effect. The UNIQUE constraint with an `id` PK
--     allows the H9.4 PATCH endpoint to use the row's
--     `id` for the API URL (`/api/notification-preferences/:id`)
--     rather than encoding the (user_id, type) in the URL.
--     The URL is more user-friendly + matches the H8 / H3
--     pattern of `/:id` URLs.

CREATE TABLE IF NOT EXISTS notification_preferences (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  type TEXT NOT NULL,
  email_enabled INTEGER NOT NULL DEFAULT 1,
  in_app_enabled INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL DEFAULT (unixepoch() * 1000),
  updated_at INTEGER NOT NULL DEFAULT (unixepoch() * 1000),
  FOREIGN KEY (user_id) REFERENCES user(id) ON DELETE CASCADE,
  UNIQUE(user_id, type)
);

-- Per-user lookup hot path (the H9.4 settings page renders
-- all of the user's preferences in 1 query).
CREATE INDEX IF NOT EXISTS notification_preferences_user_idx ON notification_preferences(user_id);
