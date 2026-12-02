-- Migration uses ALTER TABLE statements (no CREATE).
-- Idempotent: the runner script (scripts/idempotent-migrate.ts)
-- handles ALTER idempotency by catching "duplicate column name"
-- errors and treating them as success.

-- Multi-tenant email architecture, Path 1 (2026-08-10).
-- Each org can register a Resend domain for their own FROM address
-- (e.g. "Moes Cleaning Co <hello@moescleaning.com>"). When set, every
-- email Tidy sends on this org's behalf uses that FROM. The operator
-- adds the DNS records Resend returns to their DNS provider, Tidy
-- polls for verification, and the emailFrom field is populated when
-- status='verified'.
--
-- Nullable: most orgs will use the shared Resend free-tier sender
-- (env.RESEND_FROM) and never set this. The resendDomainId is just
-- the lookup key for GET /domains/{id} polling.
--
-- Storage note: the Resend API key is env-global (a future would
-- give each org their own Resend account). For now, all domains
-- live on TidySuite's Resend account — this is fine for the current
-- Scale (beta) but the seam for is documented in
-- Docs/DESIGN.md 9.
--
-- Hand-written 2026-08-10. See docs/MIGRATIONS.md for the
-- journal protocol — you must also edit meta/_journal.json to
-- add idx 15.

ALTER TABLE organizations ADD COLUMN resend_domain_id TEXT;
