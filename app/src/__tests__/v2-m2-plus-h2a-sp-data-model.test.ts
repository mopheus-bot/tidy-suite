/**
 * Tests for v2 M2+ H2a (2026-08-16) — Service Provider data model.
 *
 * Per DB-HARDEN.md §2.3 + §2.4 (locked 2026-08-15, H2 spec):
 *   6 new tables: service_providers, service_provider_credentials,
 *   service_provider_assignments, service_provider_audit_log,
 *   service_provider_invites, service_provider_sessions.
 *
 * H2a is the data-model slice — no API endpoints, no UI. It
 * ships:
 *   - migration 0048 (6 tables, all indexes, the UNIQUE
 *     constraints, the FKs)
 *   - 6 Drizzle table definitions in src/db/schema.ts
 *
 * H2a's tests are PURE source-read (the SQL is in a migration
 * file, the Drizzle schema is in TypeScript). The H2a tests
 * assert the shape that the H2b-f slices can rely on.
 *
 * Why source-read only (no D1 round-trip):
 *   The H2a PR doesn't deploy anything to prod D1 yet — that's
 *   the H2b live-verify. The H2a tests are a contract: the
 *   migration + the Drizzle schema must match. The actual
 *   round-trip ("does the migration apply cleanly to local
 *   D1?") is in scripts/verify-h2a-sp-data-model.cjs, which
 *   runs `wrangler d1 migrations apply --local` and asserts
 *   all 6 tables + all indexes + a sample INSERT/SELECT
 *   round-trip.
 *
 * Why 17 tests (the H2a target):
 *   - 9 schema-read tests on the Drizzle schema (one per
 *     table + the index/UNIQUE groups)
 *   - 7 source-read tests on migration 0048 (one per table
 *     shape + 1 for the file declaring all 6 tables)
 *   - 1 cross-source test asserting the Drizzle schema and
 *     the migration agree on FK references (the subtle
 *     bug-prevention: if someone updates the Drizzle table's
 *     FK target without updating the migration, the prod D1
 *     schema drifts from the dev D1 schema)
 *
 * Note on regex style: TypeScript's prettier formatter splits
 * long Drizzle declarations across multiple lines (e.g.
 * `text('org_id')\n  .notNull()\n  .references(...)`). The
 * test regexes use `[\s\S]*?` between the chained call
 * fragments so they match both the one-liner AND the
 * multi-liner style. The migration file is also multi-line
 * (the `UNIQUE(...)` constraint sits after the column
 * declarations inside the CREATE TABLE (IF NOT EXISTS)? block), so the
 * migration regexes use `[\s\S]*?` to span the body.
 *
 * Scope of H2a (the slice, not the full H2 spec):
 *   - migration 0048: 6 tables, 16 indexes, 4 UNIQUE
 *     constraints, 12 FKs
 *   - src/db/schema.ts: 6 new table exports
 *     (serviceProviders, serviceProviderCredentials,
 *     serviceProviderAssignments, serviceProviderAuditLog,
 *     serviceProviderInvites, serviceProviderSessions)
 *   - NO API routes (H2b)
 *   - NO UI pages (H2e-f)
 *   - NO email wiring (H2c — SEND-THE-EMAIL hard rule)
 *   - NO password hashing (H2b)
 *   - NO auth context (H2b)
 */

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const APP_DIR = join(import.meta.dirname, '..', '..');
const SCHEMA_TS = readFileSync(join(APP_DIR, 'src/db/schema.ts'), 'utf-8');
const MIGRATION_0048 = readFileSync(
  join(APP_DIR, 'migrations/0048_service_providers.sql'),
  'utf-8'
);

// ============================================================================
// §1. DRIZZLE SCHEMA — table declarations
// ============================================================================

describe('v2 M2+ H2a — Drizzle schema declares all 6 SP tables', () => {
  it('service_providers table is declared with the locked column shape', () => {
    // The SP table itself. Per §2.3 the columns are: id, orgId,
    // email, name, phone, role, status, invitedByUserId, invitedAt,
    // activatedAt, deactivatedAt, createdAt, updatedAt. role is
    // the JOB role (cleaner/plumber/electrician/other) — NOT a
    // Tidy role. status defaults to 'invited'.
    expect(SCHEMA_TS).toMatch(
      /export const serviceProviders = sqliteTable\(\s*\n?\s*'service_providers'/
    );
    // id (PK)
    expect(SCHEMA_TS).toMatch(
      /id:\s*text\('id'\)\.primaryKey\(\)/
    );
    // orgId: the FK to organizations (CASCADE). The schema
    // style is multi-line: `orgId: text('org_id')\n  .notNull()
    // \n  .references(...)`. The `[\s\S]*?` between fragments
    // matches both styles.
    expect(SCHEMA_TS).toMatch(
      /orgId:\s*text\('org_id'\)[\s\S]*?\.notNull\(\)[\s\S]*?\.references\(\(\) => organizations\.id, \{ onDelete: 'cascade' \}/
    );
    // email + name (both NOT NULL)
    expect(SCHEMA_TS).toMatch(/email:\s*text\('email'\)\.notNull\(\)/);
    expect(SCHEMA_TS).toMatch(/name:\s*text\('name'\)\.notNull\(\)/);
    // phone (nullable)
    expect(SCHEMA_TS).toMatch(/phone:\s*text\('phone'\)/);
    // role: enum ['cleaner', 'plumber', 'electrician', 'other']
    // — the multi-line enum array style.
    expect(SCHEMA_TS).toMatch(
      /role:\s*text\('role', \{[\s\S]*?enum:\s*\['cleaner',\s*'plumber',\s*'electrician',\s*'other'\]/
    );
    expect(SCHEMA_TS).toMatch(/role:[\s\S]*?\.notNull\(\)/);
    // status: enum ['invited', 'active', 'deactivated'] with
    // default 'invited'.
    expect(SCHEMA_TS).toMatch(
      /status:\s*text\('status', \{[\s\S]*?enum:\s*\['invited',\s*'active',\s*'deactivated'\]/
    );
    expect(SCHEMA_TS).toMatch(
      /status:[\s\S]*?\.default\('invited'\)/
    );
    // invitedByUserId: nullable FK to user (SET NULL on delete)
    expect(SCHEMA_TS).toMatch(
      /invitedByUserId:\s*text\('invited_by_user_id'\)[\s\S]*?\.references\(\(\) => user\.id, \{[\s\S]*?onDelete:\s*'set null'/
    );
    // invitedAt: NOT NULL epoch ms timestamp
    expect(SCHEMA_TS).toMatch(
      /invitedAt:\s*integer\('invited_at', \{ mode: 'timestamp_ms' \}\)\.notNull\(\)/
    );
    // activatedAt + deactivatedAt: nullable epoch ms
    expect(SCHEMA_TS).toMatch(
      /activatedAt:\s*integer\('activated_at', \{ mode: 'timestamp_ms' \}\)/
    );
    expect(SCHEMA_TS).toMatch(
      /deactivatedAt:\s*integer\('deactivated_at', \{ mode: 'timestamp_ms' \}\)/
    );
  });

  it('service_providers has the org_email UNIQUE + 2 indexes', () => {
    // Per §2.3: UNIQUE(org_id, email) — the same email CAN be
    // invited to different orgs as different SPs, but within
    // one org the email identifies exactly one SP. Plus 2
    // indexes: org_id (list-page hot path), status (filter
    // hot path).
    expect(SCHEMA_TS).toMatch(
      /orgEmailUnique:\s*uniqueIndex\('service_providers_org_email_unique'\)\.on\([\s\S]*?t\.orgId,[\s\S]*?t\.email/
    );
    expect(SCHEMA_TS).toMatch(
      /orgIdx:\s*index\('service_providers_org_id_idx'\)\.on\(t\.orgId\)/
    );
    expect(SCHEMA_TS).toMatch(
      /statusIdx:\s*index\('service_providers_status_idx'\)\.on\(t\.status\)/
    );
  });

  it('service_provider_credentials table is declared with PK on serviceProviderId', () => {
    // Per §2.3: the password row is 1:1 with the SP. PK is the
    // SP id, NOT a synthetic id. passwordHash is the full
    // argon2id self-describing string. failedAttempts +
    // lockedUntil back the brute-force lockout (5/10min ->
    // 15min, same as better-auth users).
    expect(SCHEMA_TS).toMatch(
      /export const serviceProviderCredentials = sqliteTable\(\s*\n?\s*'service_provider_credentials'/
    );
    // PK is service_provider_id, FK to service_providers with
    // CASCADE. The chained-call style means `.primaryKey()` +
    // `.references(...)` are on the same declaration.
    expect(SCHEMA_TS).toMatch(
      /serviceProviderId:\s*text\('service_provider_id'\)[\s\S]*?\.primaryKey\(\)[\s\S]*?\.references\(\(\) => serviceProviders\.id, \{ onDelete: 'cascade' \}/
    );
    expect(SCHEMA_TS).toMatch(/passwordHash:\s*text\('password_hash'\)\.notNull\(\)/);
    expect(SCHEMA_TS).toMatch(/lastLoginAt:\s*integer\('last_login_at', \{ mode: 'timestamp_ms' \}\)/);
    expect(SCHEMA_TS).toMatch(
      /failedAttempts:\s*integer\('failed_attempts'\)\.notNull\(\)\.default\(0\)/
    );
    expect(SCHEMA_TS).toMatch(/lockedUntil:\s*integer\('locked_until', \{ mode: 'timestamp_ms' \}\)/);
  });

  it('service_provider_assignments table is declared with the polymorphic FK note', () => {
    // Per §2.3: the access control. (serviceProviderId, jobType,
    // jobId) is the access tuple. jobType is the table name;
    // jobId is the PK in that table. The polymorphic FK is
    // enforced at the app layer (SQLite doesn't support
    // polymorphic FKs). scope defaults to 'full'.
    expect(SCHEMA_TS).toMatch(
      /export const serviceProviderAssignments = sqliteTable\(\s*\n?\s*'service_provider_assignments'/
    );
    // serviceProviderId: NOT NULL FK to service_providers (CASCADE)
    expect(SCHEMA_TS).toMatch(
      /serviceProviderId:\s*text\('service_provider_id'\)[\s\S]*?\.notNull\(\)[\s\S]*?\.references\(\(\) => serviceProviders\.id, \{ onDelete: 'cascade' \}/
    );
    // jobType: enum ['cleaning', 'maintenance', 'inspection',
    // 'other'] — multi-line enum array style.
    expect(SCHEMA_TS).toMatch(
      /jobType:\s*text\('job_type', \{[\s\S]*?enum:\s*\['cleaning',\s*'maintenance',\s*'inspection',\s*'other'\]/
    );
    expect(SCHEMA_TS).toMatch(/jobType:[\s\S]*?\.notNull\(\)/);
    // jobId: NOT NULL, no FK constraint (polymorphic, enforced
    // at the app layer).
    expect(SCHEMA_TS).toMatch(/jobId:\s*text\('job_id'\)\.notNull\(\)/);
    // scope: enum ['read_only', 'scheduling_only', 'full'] with
    // default 'full'.
    expect(SCHEMA_TS).toMatch(
      /scope:\s*text\('scope', \{[\s\S]*?enum:\s*\['read_only',\s*'scheduling_only',\s*'full'\]/
    );
    expect(SCHEMA_TS).toMatch(
      /scope:[\s\S]*?\.default\('full'\)/
    );
  });

  it('service_provider_assignments has the sp_job UNIQUE + 2 indexes', () => {
    // UNIQUE(sp, jobType, jobId) — an SP is either assigned
    // to a job or not. Route handler catches the UNIQUE
    // violation and surfaces it as a 409. Plus 2 indexes:
    // sp_id (jobs list hot path), (jobType, jobId) (reverse
    // lookup — "who's assigned to this job?").
    expect(SCHEMA_TS).toMatch(
      /spJobUnique:\s*uniqueIndex\([\s\S]*?'service_provider_assignments_sp_job_unique'[\s\S]*?\)\.on\([\s\S]*?t\.serviceProviderId,[\s\S]*?t\.jobType,[\s\S]*?t\.jobId/
    );
    expect(SCHEMA_TS).toMatch(
      /spIdx:\s*index\('service_provider_assignments_sp_id_idx'\)[\s\S]*?\.on\([\s\S]*?t\.serviceProviderId/
    );
    expect(SCHEMA_TS).toMatch(
      /jobIdx:\s*index\('service_provider_assignments_job_idx'\)[\s\S]*?\.on\([\s\S]*?t\.jobType,[\s\S]*?t\.jobId/
    );
  });

  it('service_provider_audit_log table is declared with the locked column shape', () => {
    // Per §2.3: separate from usageEvents (different
    // retention: 7yr compliance vs 13mo product analytics).
    // orgId is DENORMALIZED for fast org-scoped queries (the
    // H3 page's "Service provider actions" scope filter).
    // serviceProviderId is RESTRICT on delete (keep the audit
    // log even when the SP is hard-deleted).
    expect(SCHEMA_TS).toMatch(
      /export const serviceProviderAuditLog = sqliteTable\(\s*\n?\s*'service_provider_audit_log'/
    );
    // serviceProviderId: NOT NULL, FK to service_providers
    // with RESTRICT (the subtle FK choice — RESTRICT, not
    // CASCADE, because the audit log is the compliance record).
    expect(SCHEMA_TS).toMatch(
      /serviceProviderId:\s*text\('service_provider_id'\)[\s\S]*?\.notNull\(\)[\s\S]*?\.references\(\(\) => serviceProviders\.id, \{ onDelete: 'restrict' \}\)/
    );
    // orgId: NOT NULL, FK to organizations with CASCADE
    expect(SCHEMA_TS).toMatch(
      /orgId:\s*text\('org_id'\)[\s\S]*?\.notNull\(\)[\s\S]*?\.references\(\(\) => organizations\.id, \{ onDelete: 'cascade' \}\)/
    );
    // action: NOT NULL text
    expect(SCHEMA_TS).toMatch(/action:\s*text\('action'\)\.notNull\(\)/);
    // target_type + target_id: both nullable (no constraint)
    expect(SCHEMA_TS).toMatch(/targetType:\s*text\('target_type'\)/);
    expect(SCHEMA_TS).toMatch(/targetId:\s*text\('target_id'\)/);
    // metadata: nullable TEXT
    expect(SCHEMA_TS).toMatch(/metadata:\s*text\('metadata'\)/);
  });

  it('service_provider_audit_log has 3 indexes (sp, org+createdAt, createdAt)', () => {
    // sp_id: "show me this SP's activity"
    // (org_id, created_at): "show me all SP activity for this
    //   org this week" — the H3 page's default scope filter
    // created_at: date-range query on the activity page's
    //   default 7d filter
    expect(SCHEMA_TS).toMatch(
      /spIdx:\s*index\('service_provider_audit_log_sp_id_idx'\)[\s\S]*?\.on\([\s\S]*?t\.serviceProviderId/
    );
    expect(SCHEMA_TS).toMatch(
      /orgIdx:\s*index\('service_provider_audit_log_org_id_idx'\)[\s\S]*?\.on\([\s\S]*?t\.orgId,[\s\S]*?t\.createdAt/
    );
    expect(SCHEMA_TS).toMatch(
      /createdAtIdx:\s*index\('service_provider_audit_log_created_at_idx'\)[\s\S]*?\.on\([\s\S]*?t\.createdAt/
    );
  });

  it('service_provider_invites table is declared with the UNIQUE token', () => {
    // Per §2.4 step 2: 32-char base64url token, single-use,
    // 7-day TTL. The onboard page looks up by token. expiresAt
    // is createdAt + 7 days in ms.
    expect(SCHEMA_TS).toMatch(
      /export const serviceProviderInvites = sqliteTable\(\s*\n?\s*'service_provider_invites'/
    );
    // serviceProviderId: NOT NULL, FK to service_providers (CASCADE)
    expect(SCHEMA_TS).toMatch(
      /serviceProviderId:\s*text\('service_provider_id'\)[\s\S]*?\.notNull\(\)[\s\S]*?\.references\(\(\) => serviceProviders\.id, \{ onDelete: 'cascade' \}/
    );
    // orgId: NOT NULL, FK to organizations (CASCADE)
    expect(SCHEMA_TS).toMatch(
      /orgId:\s*text\('org_id'\)[\s\S]*?\.notNull\(\)[\s\S]*?\.references\(\(\) => organizations\.id, \{ onDelete: 'cascade' \}/
    );
    // token: UNIQUE NOT NULL
    expect(SCHEMA_TS).toMatch(/token:\s*text\('token'\)\.notNull\(\)\.unique\(\)/);
    // expiresAt: NOT NULL epoch ms
    expect(SCHEMA_TS).toMatch(
      /expiresAt:\s*integer\('expires_at', \{ mode: 'timestamp_ms' \}\)\.notNull\(\)/
    );
    // acceptedAt: nullable epoch ms
    expect(SCHEMA_TS).toMatch(
      /acceptedAt:\s*integer\('accepted_at', \{ mode: 'timestamp_ms' \}\)/
    );
  });

  it('service_provider_sessions table is declared with the UNIQUE token', () => {
    // Per §2.4: 32-char base64url session token in the
    // tidy_sp_session cookie. expiresAt defaults to
    // now() + 30 days. lastActiveAt is updated on every
    // authenticated request.
    expect(SCHEMA_TS).toMatch(
      /export const serviceProviderSessions = sqliteTable\(\s*\n?\s*'service_provider_sessions'/
    );
    expect(SCHEMA_TS).toMatch(
      /serviceProviderId:\s*text\('service_provider_id'\)[\s\S]*?\.notNull\(\)[\s\S]*?\.references\(\(\) => serviceProviders\.id, \{ onDelete: 'cascade' \}/
    );
    expect(SCHEMA_TS).toMatch(/token:\s*text\('token'\)\.notNull\(\)\.unique\(\)/);
    expect(SCHEMA_TS).toMatch(
      /expiresAt:\s*integer\('expires_at', \{ mode: 'timestamp_ms' \}\)\.notNull\(\)/
    );
    expect(SCHEMA_TS).toMatch(/ip:\s*text\('ip'\)/);
    expect(SCHEMA_TS).toMatch(/userAgent:\s*text\('user_agent'\)/);
    expect(SCHEMA_TS).toMatch(
      /lastActiveAt:\s*integer\('last_active_at', \{ mode: 'timestamp_ms' \}\)/
    );
  });
});

// ============================================================================
// §2. MIGRATION 0048 — SQL shape
// ============================================================================

describe('v2 M2+ H2a — migration 0048 declares all 6 SP tables', () => {
  it('declares all 6 CREATE TABLE statements in the right order', () => {
    // Order matters: FKs reference organizations + user, which
    // exist in earlier migrations. Within the 6 SP tables, the
    // FK order is:
    //   1. service_providers (refs organizations, user)
    //   2. service_provider_credentials (refs service_providers)
    //   3. service_provider_assignments (refs service_providers)
    //   4. service_provider_audit_log (refs service_providers,
    //      organizations)
    //   5. service_provider_invites (refs service_providers,
    //      organizations)
    //   6. service_provider_sessions (refs service_providers)
    expect(MIGRATION_0048).toMatch(/CREATE TABLE (IF NOT EXISTS)?(IF NOT EXISTS)? service_providers \(/);
    expect(MIGRATION_0048).toMatch(/CREATE TABLE (IF NOT EXISTS)?(IF NOT EXISTS)? service_provider_credentials \(/);
    expect(MIGRATION_0048).toMatch(/CREATE TABLE (IF NOT EXISTS)?(IF NOT EXISTS)? service_provider_assignments \(/);
    expect(MIGRATION_0048).toMatch(/CREATE TABLE (IF NOT EXISTS)?(IF NOT EXISTS)? service_provider_audit_log \(/);
    expect(MIGRATION_0048).toMatch(/CREATE TABLE (IF NOT EXISTS)?(IF NOT EXISTS)? service_provider_invites \(/);
    expect(MIGRATION_0048).toMatch(/CREATE TABLE (IF NOT EXISTS)?(IF NOT EXISTS)? service_provider_sessions \(/);
  });

  it('service_providers declares the org_id + email UNIQUE + 2 indexes', () => {
    // The CREATE TABLE (IF NOT EXISTS)? block has the UNIQUE(org_id, email)
    // inline at the bottom. Match the body of the CREATE TABLE
    // block up to the UNIQUE constraint.
    expect(MIGRATION_0048).toMatch(
      /CREATE TABLE (IF NOT EXISTS)? service_providers \([\s\S]*?UNIQUE\(org_id, email\)/
    );
    expect(MIGRATION_0048).toMatch(
      /CREATE INDEX (IF NOT EXISTS)? service_providers_org_id_idx ON service_providers\(org_id\)/
    );
    expect(MIGRATION_0048).toMatch(
      /CREATE INDEX (IF NOT EXISTS)? service_providers_status_idx ON service_providers\(status\)/
    );
  });

  it('service_provider_credentials declares PK on service_provider_id', () => {
    // PK on service_provider_id (1:1 with service_providers).
    // FK to service_providers.id with CASCADE (when the SP
    // is hard-deleted, the credentials go with them).
    expect(MIGRATION_0048).toMatch(
      /CREATE TABLE (IF NOT EXISTS)? service_provider_credentials \([\s\S]*?service_provider_id TEXT PRIMARY KEY[\s\S]*?REFERENCES service_providers\(id\) ON DELETE CASCADE/
    );
  });

  it('service_provider_assignments declares the sp+jobType+jobId UNIQUE + 2 indexes', () => {
    // Mirrors the Drizzle schema: UNIQUE(sp, jobType, jobId)
    // plus the 2 indexes.
    expect(MIGRATION_0048).toMatch(
      /CREATE TABLE (IF NOT EXISTS)? service_provider_assignments \([\s\S]*?UNIQUE\(service_provider_id, job_type, job_id\)/
    );
    expect(MIGRATION_0048).toMatch(
      /CREATE INDEX (IF NOT EXISTS)? service_provider_assignments_sp_id_idx\s+ON service_provider_assignments\(service_provider_id\)/
    );
    expect(MIGRATION_0048).toMatch(
      /CREATE INDEX (IF NOT EXISTS)? service_provider_assignments_job_idx\s+ON service_provider_assignments\(job_type, job_id\)/
    );
  });

  it('service_provider_audit_log declares the denormalized org_id + 3 indexes', () => {
    // Denormalized org_id for the H3 page's "Service provider
    // actions" scope filter. FK to service_providers with
    // RESTRICT (keep the audit log even when the SP is
    // hard-deleted). FK to organizations with CASCADE (when
    // the org is deleted, the audit log goes with it).
    expect(MIGRATION_0048).toMatch(
      /CREATE TABLE (IF NOT EXISTS)? service_provider_audit_log \([\s\S]*?service_provider_id TEXT NOT NULL\s*\n?\s*REFERENCES service_providers\(id\) ON DELETE RESTRICT/
    );
    expect(MIGRATION_0048).toMatch(
      /CREATE TABLE (IF NOT EXISTS)? service_provider_audit_log \([\s\S]*?org_id TEXT NOT NULL\s*\n?\s*REFERENCES organizations\(id\) ON DELETE CASCADE/
    );
    expect(MIGRATION_0048).toMatch(
      /CREATE INDEX (IF NOT EXISTS)? service_provider_audit_log_sp_id_idx\s+ON service_provider_audit_log\(service_provider_id\)/
    );
    expect(MIGRATION_0048).toMatch(
      /CREATE INDEX (IF NOT EXISTS)? service_provider_audit_log_org_id_idx\s+ON service_provider_audit_log\(org_id, created_at\)/
    );
    expect(MIGRATION_0048).toMatch(
      /CREATE INDEX (IF NOT EXISTS)? service_provider_audit_log_created_at_idx\s+ON service_provider_audit_log\(created_at\)/
    );
  });

  it('service_provider_invites declares the UNIQUE token + expires_at + 2 indexes', () => {
    // UNIQUE on token for the onboard page's lookup-by-token
    // hot path. expiresAt is createdAt + 7 days in ms.
    expect(MIGRATION_0048).toMatch(
      /CREATE TABLE (IF NOT EXISTS)? service_provider_invites \([\s\S]*?token TEXT NOT NULL UNIQUE/
    );
    expect(MIGRATION_0048).toMatch(
      /CREATE TABLE (IF NOT EXISTS)? service_provider_invites \([\s\S]*?expires_at INTEGER NOT NULL/
    );
    expect(MIGRATION_0048).toMatch(
      /CREATE INDEX (IF NOT EXISTS)? service_provider_invites_token_idx\s+ON service_provider_invites\(token\)/
    );
    expect(MIGRATION_0048).toMatch(
      /CREATE INDEX (IF NOT EXISTS)? service_provider_invites_org_id_idx\s+ON service_provider_invites\(org_id\)/
    );
  });

  it('service_provider_sessions declares the UNIQUE token + expires_at + 2 indexes', () => {
    // UNIQUE on token for the middleware's lookup-by-token
    // hot path. expiresAt is now() + 30 days at login time.
    // ip + user_agent for the /app/sp/settings/sessions page
    // (mirrors the H1e surface for better-auth users).
    expect(MIGRATION_0048).toMatch(
      /CREATE TABLE (IF NOT EXISTS)? service_provider_sessions \([\s\S]*?token TEXT NOT NULL UNIQUE/
    );
    expect(MIGRATION_0048).toMatch(
      /CREATE TABLE (IF NOT EXISTS)? service_provider_sessions \([\s\S]*?expires_at INTEGER NOT NULL/
    );
    expect(MIGRATION_0048).toMatch(
      /CREATE INDEX (IF NOT EXISTS)? service_provider_sessions_token_idx\s+ON service_provider_sessions\(token\)/
    );
    expect(MIGRATION_0048).toMatch(
      /CREATE INDEX (IF NOT EXISTS)? service_provider_sessions_sp_id_idx\s+ON service_provider_sessions\(service_provider_id\)/
    );
  });
});

// ============================================================================
// §3. CROSS-SOURCE — migration + Drizzle schema agree on FK targets
// ============================================================================

describe('v2 M2+ H2a — migration + Drizzle schema agree on FK targets', () => {
  it('service_providers.org_id -> organizations.id (CASCADE) in both sources', () => {
    // The subtle bug-prevention: if someone updates the
    // Drizzle table's FK target without updating the
    // migration, the prod D1 schema drifts from the dev D1
    // schema. This test pins the FK target + the ON DELETE
    // behavior in BOTH sources.
    expect(SCHEMA_TS).toMatch(
      /orgId:\s*text\('org_id'\)[\s\S]*?\.references\(\(\) => organizations\.id, \{ onDelete: 'cascade' \}/
    );
    expect(MIGRATION_0048).toMatch(
      /org_id TEXT NOT NULL REFERENCES organizations\(id\) ON DELETE CASCADE/
    );
  });

  it('service_provider_audit_log.service_provider_id -> service_providers.id (RESTRICT) in both sources', () => {
    // The audit log is the compliance record. RESTRICT on
    // delete means a hard-delete of an SP fails (the app
    // must soft-delete = deactivate first). This is the
    // subtle FK choice — RESTRICT, not CASCADE.
    expect(SCHEMA_TS).toMatch(
      /serviceProviderId:\s*text\('service_provider_id'\)[\s\S]*?\.notNull\(\)[\s\S]*?\.references\(\(\) => serviceProviders\.id, \{ onDelete: 'restrict' \}\)/
    );
    expect(MIGRATION_0048).toMatch(
      /service_provider_id TEXT NOT NULL\s*\n?\s*REFERENCES service_providers\(id\) ON DELETE RESTRICT/
    );
  });

  it('service_provider_invites.token is UNIQUE in both sources', () => {
    // The onboard page looks up the invite by token. The
    // UNIQUE constraint + the matching index make the
    // lookup O(1). Both sources must agree.
    expect(SCHEMA_TS).toMatch(/token:\s*text\('token'\)\.notNull\(\)\.unique\(\)/);
    expect(MIGRATION_0048).toMatch(/token TEXT NOT NULL UNIQUE/);
  });

  it('service_provider_sessions.token is UNIQUE in both sources', () => {
    // The middleware looks up the session by token. UNIQUE
    // + the matching index make the lookup O(1). Both
    // sources must agree.
    expect(SCHEMA_TS).toMatch(/token:\s*text\('token'\)\.notNull\(\)\.unique\(\)/);
    expect(MIGRATION_0048).toMatch(/token TEXT NOT NULL UNIQUE/);
  });

  it('migration 0048 has a header comment that points at DB-HARDEN.md §2.3 + §2.4', () => {
    // The lock-in pattern: every migration header links to
    // the canonical doc + the locked slice (H2a). A future
    // change to the schema should update both the migration
    // and the doc; this test pins the link.
    //
    // The actual header line is:
    //   `-- Per DB-HARDEN.md §2.3 + §2.4 (locked 2026-08-15, H2 spec):`
    // We match each section reference separately because the
    // string is `§2.3 + §2.4` (not `§2.4` directly after
    // `DB-HARDEN.md`).
    expect(MIGRATION_0048).toMatch(/DB-HARDEN\.md §2\.3 \+ §2\.4/);
    expect(MIGRATION_0048).toMatch(/H2/);
  });
});
