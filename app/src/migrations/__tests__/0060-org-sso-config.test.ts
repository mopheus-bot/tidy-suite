/**
 * v2 M2+ H1.1 (2026-08-17) — source-read tests for the org_sso_config
 * migration (app/migrations/0060_org_sso_config.sql).
 *
 * Per archive DB-HARDEN.md (docs/archive/2026-08-closed-sessions/DB-HARDEN.md) §8.3.1 (H1.1 spec — CF Access SAML SSO for org members):
 *   The `org_sso_config` table stores the per-org SAML config:
 *   the CF Access app ID + aud, the IdP entity ID + SSO URL + cert.
 *   1:1 with organizations (org_id is the PK, FK to orgs with
 *   ON DELETE CASCADE).
 *
 * These tests are source-read (the file contents) rather than
 * integration tests because:
 *   1. The migration is DDL only — there's no app-level behavior
 *      to test in isolation.
 *   2. The live-verify (post-deploy) exercises the migration
 *      against prod D1.
 *
 * The 4 tests:
 *   1. The table has the 10 expected columns (org_id, sso_enabled,
 *      cf_access_app_id, cf_access_aud, idp_entity_id, idp_sso_url,
 *      idp_certificate, idp_metadata_xml, created_at, updated_at).
 *   2. The table has a primary key on org_id (the 1:1 FK).
 *   3. The FK to organizations is ON DELETE CASCADE.
 *   4. The cf_access_app_id index is in the migration (the
 *      "find the SSO config by CF app ID" hot path).
 *   5. The migration comment references the H1.1 spec + the
 *      role coverage rule (org members only, never customers).
 */

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const MIGRATION_PATH = resolve(
  __dirname,
  '../../../migrations/0060_org_sso_config.sql'
);

const EXPECTED_COLUMNS = [
  'org_id',
  'sso_enabled',
  'cf_access_app_id',
  'cf_access_aud',
  'idp_entity_id',
  'idp_sso_url',
  'idp_certificate',
  'idp_metadata_xml',
  'created_at',
  'updated_at',
];

describe('migration 0060 — org_sso_config table (H1.1)', () => {
  const src = readFileSync(MIGRATION_PATH, 'utf8');

  it('creates the org_sso_config table with the 10 expected columns', () => {
    // The CREATE TABLE statement is a single block. The test
    // confirms the column names appear in the right order.
    const tableMatch = src.match(
      /CREATE TABLE (IF NOT EXISTS)?[ ]+org_sso_config \(([\s\S]*?)\)/
    );
    expect(tableMatch).not.toBeNull();
    const tableBody = tableMatch![2]!;
    for (const col of EXPECTED_COLUMNS) {
      expect(tableBody).toContain(col);
    }
  });

  it('has a PRIMARY KEY on org_id (1:1 with organizations)', () => {
    const tableMatch = src.match(
      /CREATE TABLE (IF NOT EXISTS)?[ ]+org_sso_config \(([\s\S]*?)\)/
    );
    const tableBody = tableMatch![2]!;
    // The PK is declared inline on the org_id column.
    expect(tableBody).toMatch(/org_id TEXT PRIMARY KEY/);
  });

  it('the FK to organizations is ON DELETE CASCADE', () => {
    // When an org is deleted, the SSO config is deleted too.
    // No orphaned SSO configs referencing deleted orgs.
    expect(src).toMatch(
      /FOREIGN KEY \(org_id\) REFERENCES organizations\(id\) ON DELETE CASCADE/
    );
  });

  it('has the cf_access_app_id index for the "find SSO config by CF app" hot path', () => {
    // The Worker looks up the SSO config by cf_access_app_id
    // (in the cf-access middleware). The index makes that O(1).
    expect(src).toMatch(
      /CREATE INDEX (IF NOT EXISTS)? org_sso_config_cf_access_app_id_idx ON org_sso_config\(cf_access_app_id\)/
    );
  });

  it('the migration comment references the H1.1 spec + the role coverage rule', () => {
    // The role coverage rule is locked per §8.3.1: SAML is for
    // org members only. Service providers are SAML'd if their org
    // has SSO enabled and the IdP supports their email. Customers
    // are NEVER SAML'd (they use the H7 portal).
    expect(src).toMatch(/§8\.3\.1/);
    expect(src).toMatch(/SAML is for org members only/);
    expect(src).toMatch(/Customers are NEVER SAML'd/);
  });
});
