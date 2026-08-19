-- Migration hardened with IF NOT EXISTS guards (2026-08-19).
-- Idempotent: re-running against a DB with the schema already applied
-- is a no-op. See scripts/idempotent-migrate.ts for the runner.

-- Path 2 of the multi-tenant email architecture (DESIGN.md §10a.6,
-- shipped 2026-08-10). Each org can pick a slug; Tidy owns a domain
-- (e.g. `tidy.app`) with wildcard DKIM, and the email FROM is
-- auto-derived as `{Org Name} <hello@{slug}.tidy.app>`. Zero operator
-- DNS, zero Resend setup, fully zero-config on the operator's side.
--
-- The slug is unique across orgs (so two orgs can't both claim
-- `acme` and collide on `hello@acme.tidy.app`). The unique index
-- allows multiple NULLs (orgs not using Path 2), and rejects
-- duplicate non-null values.
--
-- Infrastructure required before this works in production (not part
-- of the migration; the user does this on Cloudflare + Resend):
--   1. Tidy owns the apex domain (e.g. `tidy.app`) — buy + DNS
--   2. Add `tidy.app` as a Resend domain with wildcard DKIM
--      (Resend supports this via `*.tidy.app` selector)
--   3. Verify the wildcard domain in Resend
--   4. Set env `TIDY_MAIL_DOMAIN=tidy.app` (and the optional
--      `TIDY_MAIL_FROM_PREFIX` if you don't want `hello@`)
-- Until step 4 is done, the "Path 2" option is hidden in the UI
-- (the org-settings page checks the env and shows nothing for
-- Path 2 if `TIDY_MAIL_DOMAIN` is unset).
--
-- Hand-written 2026-08-10. See migrations/AGENTS.md for the
-- journal protocol — you must also edit meta/_journal.json to
-- add idx 16.

ALTER TABLE organizations ADD COLUMN mail_slug TEXT;

-- Slugs must be unique across orgs. SQLite unique indexes allow
-- multiple NULLs, so the existing rows (no mail_slug) are unaffected.
CREATE UNIQUE INDEX IF NOT EXISTS organizations_mail_slug_unique_idx ON organizations(mail_slug) WHERE mail_slug IS NOT NULL;
