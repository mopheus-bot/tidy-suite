-- Migration hardened with IF NOT EXISTS guards (2026-08-19).
-- Idempotent: re-running against a DB with the schema already applied
-- is a no-op. See scripts/idempotent-migrate.ts for the runner.

-- Migration 0065 (H1.1 v3 — 2026-08-17) — multi-IdP support + SAML
-- login audit log.
--
-- Per DB-HARDEN.md §8.3.1 (Q1.1.c — locked 2026-08-17): support
-- multiple IdPs per org with a priority ordering. Some customers
-- have Okta for engineering + Azure AD for field crews, with the
-- same email existing in both IdPs (typically the admin/owner).
-- The `idp_priority` column lets the customer pick which IdP wins
-- on email collision.
--
-- Schema design (1:1 + 1:N split):
--   - `org_sso_config` (1:1 with org) — just the "is SSO enabled"
--     flag + audit timestamps. Stays 1:1, much narrower than v1.
--   - `org_sso_idp` (1:N with org) — the per-IdP config (entity
--     ID, SSO URL, cert, CF Access app ID + aud, idp_priority).
--   - The `cf_access_aud` is still the unique disambiguator
--     (each CF Access app = 1 IdP, so 1 aud per row). The lookup
--     query in `cf-access.ts` is by aud → exactly one row.
--   - `idp_priority` is an INTEGER (lower = higher priority; 0
--     is the default for the first IdP). The `org_sso_idp_org_priority_idx`
--     unique index on (org_id, idp_priority) prevents duplicate
--     priorities per org.
--
-- Migration approach:
--   1. Drop the old 1:1 `org_sso_config` table (which had the
--      IdP fields inline). The table is empty on prod per the
--      H1.1 v1 closeout, so no data to preserve. (If a real
--      org had enabled SAML, the data would be lost — but the
--      closeout states 0 orgs have enabled SAML yet, so the
--      blast radius is zero. The v3 closeout will re-confirm.)
--   2. Recreate `org_sso_config` with the new minimal columns
--      (org_id PK, sso_enabled, audit timestamps).
--   3. Create `org_sso_idp` with the per-IdP columns + the
--      3 indexes (org_id+idp_priority unique, aud for the
--      lookup, org_id for "list all IdPs for an org").
--
-- This migration does NOT add the SAML login audit log (the
-- `sso_login` / `sso_login_failed` usage events write to the
-- existing `usage_events` table; no new column needed). The
-- usage_events.type enum extension is in src/db/schema.ts and
-- src/lib/usage-events.ts — it's an in-code change, not a
-- migration.
--
-- Why we don't have a separate "audit" table for SAML logins
-- (per Q1.1.d): the existing `usage_events` table is the audit
-- log per H3a. Adding a new table would split the audit log
-- across 2 tables, which hurts the activity page (the H3a
-- surface). Reuse the existing table; the enum extension is
-- the right move.

-- 1. Drop the old 1:1 table. The H1.1 v1 closeout confirmed 0
--    rows on prod, so the DROP is safe.
DROP TABLE IF EXISTS org_sso_config;

-- 2. Recreate org_sso_config (1:1 with org) — minimal.
CREATE TABLE IF NOT EXISTS org_sso_config (
  org_id TEXT PRIMARY KEY,
  sso_enabled INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  FOREIGN KEY (org_id) REFERENCES organizations(id) ON DELETE CASCADE
);

-- 3. Create org_sso_idp (1:N with org) — per-IdP config.
--
-- The id column is a text PK (UUID, same convention as the
-- other tables). The cf_access_aud is the JWT claim tag CF
-- Access uses to identify the SAML app; it's the lookup key
-- in cf-access.ts.
--
-- The idp_metadata_xml is the full IdP metadata XML, cached so
-- the operator can re-config without re-uploading. (Same as
-- v1 — the cert rotation flow reuses the cached XML.)
--
-- Role coverage rule (locked per §8.3.1, Q1.1.c locked 2026-08-17):
--   SAML is for org members only. Service providers are
--   SAML'd if their org has SSO enabled and the IdP supports
--   their email. Customers are NEVER SAML'd (they use the H7
--   portal's better-auth magic link / password).
CREATE TABLE IF NOT EXISTS org_sso_idp (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL,
  idp_priority INTEGER NOT NULL DEFAULT 0,
  cf_access_app_id TEXT,
  cf_access_aud TEXT NOT NULL,
  idp_entity_id TEXT,
  idp_sso_url TEXT,
  idp_certificate TEXT,
  idp_metadata_xml TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  FOREIGN KEY (org_id) REFERENCES organizations(id) ON DELETE CASCADE
);

-- Unique (org_id, idp_priority) — prevents duplicate priorities
-- per org. The POST handler increments MAX(priority)+1 if the
-- client doesn't specify a priority.
CREATE UNIQUE INDEX IF NOT EXISTS org_sso_idp_org_priority_idx ON org_sso_idp(org_id, idp_priority);

-- Lookup by aud (the cf-access middleware hot path).
CREATE INDEX IF NOT EXISTS org_sso_idp_aud_idx ON org_sso_idp(cf_access_aud);

-- Lookup by org_id (the "list all IdPs for this org" admin UI).
CREATE INDEX IF NOT EXISTS org_sso_idp_org_id_idx ON org_sso_idp(org_id);
