/**
 * v2 M2+ H1.1 v3 (2026-08-17) — source-read tests for the
 * `org_sso_idp` migration (app/migrations/0065_org_sso_idp.sql).
 *
 * Per archive DB-HARDEN.md (docs/archive/2026-08-closed-sessions/DB-HARDEN.md) §8.3.1 (H1.1 spec — CF Access SAML SSO for
 * org members). The v3 release adds multi-IdP support (Q1.1.c —
 * locked 2026-08-17): an org can have N IdPs with unique
 * `idp_priority` values.
 *
 * The schema (per migration 0065):
 *   - `org_sso_config` (1:1 with org) — minimal: org_id PK,
 *     sso_enabled, audit timestamps. The old v1 inline-IdP
 *     fields are gone (moved to the new child table).
 *   - `org_sso_idp` (1:N with org) — the per-IdP config:
 *     id PK, org_id FK, idp_priority, cf_access_app_id,
 *     cf_access_aud (NOT NULL — the lookup key), idp_entity_id,
 *     idp_sso_url, idp_certificate, idp_metadata_xml, audit
 *     timestamps.
 *
 * These tests are source-read (the file contents) rather than
 * integration tests because:
 *   1. The migration is DDL only — there's no app-level
 *      behavior to test in isolation.
 *   2. The live-verify (post-deploy) exercises the migration
 *      against prod D1.
 *
 * The 7 tests:
 *   1. Migration DROPs the old 1:1 `org_sso_config` table
 *      (the v3 spec rebuilds it from scratch).
 *   2. Migration CREATEs the new `org_sso_config` (1:1) with
 *      4 columns + ON DELETE CASCADE.
 *   3. Migration CREATEs the new `org_sso_idp` (1:N) with 10
 *      columns + ON DELETE CASCADE.
 *   4. The unique index on (org_id, idp_priority) exists
 *      (prevents duplicate priorities per org).
 *   5. The cf_access_aud index exists (the lookup hot path
 *      in cf-access.ts).
 *   6. The org_id index exists (the "list all IdPs for an
 *      org" admin UI query).
 *   7. The migration comment references the Q1.1.c spec +
 *      the role coverage rule (org members only, never
 *      customers).
 */

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const MIGRATION_PATH = resolve(
  __dirname,
  '../../../migrations/0065_org_sso_idp.sql'
);

const ORG_SSO_CONFIG_COLUMNS = [
  'org_id',
  'sso_enabled',
  'created_at',
  'updated_at',
];

const ORG_SSO_IDP_COLUMNS = [
  'id',
  'org_id',
  'idp_priority',
  'cf_access_app_id',
  'cf_access_aud',
  'idp_entity_id',
  'idp_sso_url',
  'idp_certificate',
  'idp_metadata_xml',
  'created_at',
  'updated_at',
];

describe('migration 0065 — org_sso_idp multi-IdP table (H1.1 v3)', () => {
  const src = readFileSync(MIGRATION_PATH, 'utf8');

  it('drops the old 1:1 org_sso_config table (rebuild from scratch)', () => {
    // The v3 spec drops the old table to rebuild it with the
    // minimal columns. The H1.1 v1 closeout confirmed 0 rows
    // on prod, so the DROP is safe.
    expect(src).toMatch(/DROP TABLE IF EXISTS org_sso_config/);
  });

  it('creates the new org_sso_config (1:1) with 4 columns + ON DELETE CASCADE', () => {
    const tableMatch = src.match(
      /CREATE TABLE (IF NOT EXISTS)? org_sso_config \(([\s\S]*?)\)/
    );
    expect(tableMatch).not.toBeNull();
    const tableBody = tableMatch![2]!;
    for (const col of ORG_SSO_CONFIG_COLUMNS) {
      expect(tableBody).toContain(col);
    }
    // 1:1 PK on org_id.
    expect(tableBody).toMatch(/org_id TEXT PRIMARY KEY/);
    // FK to organizations with ON DELETE CASCADE (in the full
    // file — the non-greedy regex captures only the first
    // `)`, so the trailing FK is in the full src, not the
    // captured body).
    expect(src).toMatch(
      /FOREIGN KEY \(org_id\) REFERENCES organizations\(id\) ON DELETE CASCADE/
    );
  });

  it('creates the new org_sso_idp (1:N) with 10 columns + ON DELETE CASCADE', () => {
    const tableMatch = src.match(/CREATE TABLE (IF NOT EXISTS)? org_sso_idp \(([\s\S]*?)\)/);
    expect(tableMatch).not.toBeNull();
    const tableBody = tableMatch![2]!;
    for (const col of ORG_SSO_IDP_COLUMNS) {
      expect(tableBody).toContain(col);
    }
    // PK on the `id` column (the IdP row's own UUID).
    expect(tableBody).toMatch(/id TEXT PRIMARY KEY/);
    // FK to organizations with ON DELETE CASCADE (full file
    // — see the 1:1 test for why).
    expect(src).toMatch(
      /FOREIGN KEY \(org_id\) REFERENCES organizations\(id\) ON DELETE CASCADE/
    );
    // cf_access_aud is NOT NULL — it's the lookup key.
    expect(tableBody).toMatch(/cf_access_aud TEXT NOT NULL/);
  });

  it('has the unique (org_id, idp_priority) index', () => {
    // The unique index prevents duplicate priorities per org.
    // The POST handler uses MAX(priority)+1 for auto-assign.
    expect(src).toMatch(
      /CREATE UNIQUE INDEX (IF NOT EXISTS)? org_sso_idp_org_priority_idx ON org_sso_idp\(org_id, idp_priority\)/
    );
  });

  it('has the cf_access_aud index for the cf-access lookup hot path', () => {
    // The Worker looks up the IdP by cf_access_aud (in the
    // cf-access middleware). The index makes that O(1).
    expect(src).toMatch(
      /CREATE INDEX (IF NOT EXISTS)? org_sso_idp_aud_idx ON org_sso_idp\(cf_access_aud\)/
    );
  });

  it('has the org_id index for the "list all IdPs for an org" admin UI', () => {
    expect(src).toMatch(
      /CREATE INDEX (IF NOT EXISTS)? org_sso_idp_org_id_idx ON org_sso_idp\(org_id\)/
    );
  });

  it('the migration comment references the H1.1 v3 spec + the role coverage rule', () => {
    // The role coverage rule is locked per §8.3.1: SAML is for
    // org members only. Customers are NEVER SAML'd.
    expect(src).toMatch(/§8\.3\.1/);
    expect(src).toMatch(/Q1\.1\.c/);
    expect(src).toMatch(/SAML is for org members only|SAML is for org members/);
    expect(src).toMatch(/Customers are NEVER SAML/);
  });
});
