-- Migration uses ALTER TABLE statements (no CREATE).
-- Idempotent: the runner script (scripts/idempotent-migrate.ts)
-- handles ALTER idempotency by catching "duplicate column name"
-- errors and treating them as success.

-- Per-org email FROM address (v2 of the email architecture).
-- User explicitly called out (2026-08-10): the lost-bids re-engage
-- flow should NOT route through the dev's Resend account — each
-- org should set their own FROM and send as themselves.
--
-- v2 stores the FROM string on the `organizations` table and uses
-- the env-global Resend API key. The org owner is responsible for
-- verifying their domain in Resend (Tidy does not enforce this at
-- write-time; Resend rejects the send with a clear 422 if the
-- domain isn't verified, and the route surfaces that error to
-- the operator). v3 will be per-org Resend API keys; see the
-- "Email architecture" section in AGENTS.md.
--
-- Format: "Name <email@domain>" (RFC 5322) or just "email@domain".
-- Validated at the application boundary (lib/email.ts + the org
-- PATCH route). No CHECK constraint — D1's TEXT-as-enum story
-- doesn't extend to email format validation, and the route layer
-- is the only writer.
--
-- Hand-written 2026-08-10. See migrations/AGENTS.md for the
-- journal protocol — you must also edit meta/_journal.json to
-- add idx 14.

ALTER TABLE organizations ADD COLUMN email_from TEXT;
