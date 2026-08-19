-- Migration hardened with IF NOT EXISTS guards (2026-08-19).
-- Idempotent: re-running against a DB with the schema already applied
-- is a no-op. See scripts/idempotent-migrate.ts for the runner.

-- Migration 0060: org_sso_config table (H1.1 — 2026-08-17)
--
-- Per DB-HARDEN.md §8.3.1 (H1.1 spec — CF Access SAML SSO for org members):
--   When a Tidy org enables SAML SSO via Cloudflare Access, we store
--   the IdP metadata (entity ID, SSO URL, signing certificate) +
--   the CF Access app ID. The Tidy Worker reads this config on every
--   request to validate the CF Access session cookie.
--
-- Why a separate table (not columns on `organizations`):
--   - 1:1 with orgs, but only set when SAML is enabled (most orgs
--     won't have this row). Keeps the orgs table narrow.
--   - The IdP certificate is multi-line PEM (~2-3 KB) — putting it
--     in the orgs table would bloat every org read.
--   - The CF Access app ID is sensitive (it's the account-level
--     handle for the org's SSO) — separating it makes the audit
--     story clearer.
--
-- Schema:
--   org_id: FK to organizations(id), 1:1 (PRIMARY KEY enforces it)
--   sso_enabled: boolean (mode: 'boolean' in Drizzle → 0/1 in SQLite)
--   cf_access_app_id: the CF Access app UUID for this org's SSO
--   idp_entity_id: the customer's IdP entity ID (from their metadata XML)
--   idp_sso_url: the customer's IdP SSO redirect endpoint
--   idp_certificate: the IdP signing certificate (PEM, multi-line)
--   idp_metadata_xml: the full IdP metadata XML (cached for re-config)
--   created_at, updated_at: standard audit timestamps
--
-- Role coverage rule (locked per §8.3.1):
--   SAML is for org members only. Service providers are SAML'd IF
--   their org has SSO enabled and the IdP supports their email.
--   Customers are NEVER SAML'd (they use the H7 portal's better-auth
--   magic link / password flow, separate auth context).

CREATE TABLE IF NOT EXISTS org_sso_config (
  org_id TEXT PRIMARY KEY,
  sso_enabled INTEGER NOT NULL DEFAULT 0,
  cf_access_app_id TEXT,
  cf_access_aud TEXT,
  idp_entity_id TEXT,
  idp_sso_url TEXT,
  idp_certificate TEXT,
  idp_metadata_xml TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  FOREIGN KEY (org_id) REFERENCES organizations(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS org_sso_config_cf_access_app_id_idx ON org_sso_config(cf_access_app_id);
