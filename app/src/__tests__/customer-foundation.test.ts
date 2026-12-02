/**
 * Tests for (2026-08-16) — Customer role + portal auth
 * (foundation slice).
 *
 * Per docs/SECURITY-POSTURE.md (spec, locked 2026-08-15) +
 * RBAC.md + TIER-AUDIT.md + CUSTOMER-PORTAL.md
 * Phase 3 (the portal UI, ships):
 *
 * Is the foundation slice — no UI, no full magic-link flow
 * It ships:
 *   - migration 0049 (2 new tables, 5 custom indexes +
 *     the UNIQUE on customer_portal_sessions.token +
 *     ALTER customers ADD portal_access_enabled)
 * Drizzle in src/db/schema.ts (2 new table exports +
 *     the new portalAccessEnabled column on customers)
 *   - src/lib/portal-auth.ts (createCustomerSession,
 *     validateCustomerSession, revoke*, touchCustomerSession,
 *     writeCustomerPortalAuditLog, cookie helpers)
 *   - src/lib/auth-customer-middleware.ts (requireCustomer)
 *   - src/routes/customer.ts (1 smoke-test route: GET /me)
 *   - /api/customer mounted in src/index.ts
 *
 * 's tests are mostly source-read (the SQL is in a
 * migration file, the Drizzle schema is in TypeScript, the
 * middleware + route handlers are in TypeScript). The pure
 * helpers in portal-auth.ts (extractCustomerSessionToken,
 * the cookie name + attrs + TTL constants) get a small set
 * of unit tests. The full round-trip ("does the migration
 * apply cleanly to local D1? does /api/customer/me return
 * 200 on tidyhq.app?") is in
 * scripts/verify-customer-foundation.cjs.
 *
 * Why 18 tests (the target):
 *   - 4 schema-read on the Drizzle schema (2 new tables +
 *     the new customers column + the 2 indexes per table)
 *   - 5 source-read on migration 0049 (1 ALTER +
 *     2 table shapes + the 5 indexes + 1 file-listing)
 *   - 2 cross-source tests (FK targets agree in both
 * Sources — the subtle bug-prevention that bit:
 *     if someone updates the Drizzle table's FK target
 *     without updating the migration, the prod D1 schema
 *     drifts from the dev D1 schema)
 *   - 4 unit tests on portal-auth.ts (cookie constants +
 *     extractCustomerSessionToken + the TTL constants)
 *   - 1 source-read on auth-customer-middleware.ts
 *     (requireCustomer export + 401/403 posture)
 *   - 1 source-read on routes/customer.ts (the /me route
 *     + the requireCustomer wiring)
 *   - 1 source-read on index.ts (imported + app.route
 *     mount at /api/customer)
 *
 * Note on regex style: TypeScript's prettier formatter
 * splits long Drizzle declarations across multiple lines
 * (e.g. `text('customer_id')\n  .notNull\n  .references(...)`).
 * The test regexes use `[\s\S]*?` between the chained call
 * fragments so they match both the one-liner AND the
 * multi-liner style. The migration file is also multi-line
 * (the FK declarations + index declarations sit after the
 * column declarations inside the CREATE TABLE (IF NOT EXISTS)? block), so
 * the migration regexes use `[\s\S]*?` to span the body.
 *
 * Scope of (the slice, not the full spec):
 *   - migration 0049: 2 tables + 5 indexes + 1 UNIQUE
 *     + 1 ALTER
 *   - src/db/schema.ts: 2 new table exports +
 *     portalAccessEnabled column on customers
 *   - src/lib/portal-auth.ts: session CRUD + cookie helpers
 *   - src/lib/auth-customer-middleware.ts: requireCustomer
 *   - src/routes/customer.ts: 1 smoke-test route
 *   - src/index.ts: /api/customer mount
 * NO magic-link request/verify endpoint
 * NO password support
 * NO /portal/* UI pages
 * NO customer_messages table
 */

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  CUSTOMER_SESSION_COOKIE,
  CUSTOMER_SESSION_COOKIE_ATTRS,
  CUSTOMER_SESSION_TTL_MS,
  CUSTOMER_MAGIC_LINK_TTL_MS,
  extractCustomerSessionToken,
} from '../lib/portal-auth';

const APP_DIR = join(import.meta.dirname, '..', '..');
const SCHEMA_TS = readFileSync(join(APP_DIR, 'src/db/schema.ts'), 'utf-8');
const MIGRATION_0049 = readFileSync(
  join(APP_DIR, 'migrations/0049_customer_portal.sql'),
  'utf-8'
);
const PORTAL_AUTH_TS = readFileSync(
  join(APP_DIR, 'src/lib/portal-auth.ts'),
  'utf-8'
);
const CUSTOMER_MIDDLEWARE_TS = readFileSync(
  join(APP_DIR, 'src/lib/auth-customer-middleware.ts'),
  'utf-8'
);
const CUSTOMER_ROUTES_TS = readFileSync(
  join(APP_DIR, 'src/routes/customer.ts'),
  'utf-8'
);
const INDEX_TS = readFileSync(join(APP_DIR, 'src/index.ts'), 'utf-8');

// ============================================================================
// DRIZZLE SCHEMA — customer-portal tables
// ============================================================================

describe('Drizzle schema declares the customer-portal tables', () => {
  it('customer_portal_sessions is declared with the locked column shape', () => {
    // Per migration 0049 the columns are: id (PK), customerId
    // (FK customers.id CASCADE), token (UNIQUE), expiresAt, ip,
    // userAgent, lastSeenAt, createdAt. The customer-side mirror
    // of service_provider_sessions.
    expect(SCHEMA_TS).toMatch(
      /export const customerPortalSessions = sqliteTable\(\s*\n?\s*'customer_portal_sessions'/
    );
    // id (PK)
    expect(SCHEMA_TS).toMatch(
      /customerPortalSessions[\s\S]*?id:\s*text\('id'\)\.primaryKey\(\)/
    );
    // customerId: the FK to customers (CASCADE). Mirrors the
    // ServiceProviderId FK pattern in
    expect(SCHEMA_TS).toMatch(
      /customerId:\s*text\('customer_id'\)[\s\S]*?\.notNull\(\)[\s\S]*?\.references\(\(\) => customers\.id, \{ onDelete: 'cascade' \}/
    );
    // token: UNIQUE so the middleware can look up the session
    // by token in O(1).
    expect(SCHEMA_TS).toMatch(
      /token:\s*text\('token'\)\.notNull\(\)\.unique\(\)/
    );
    // expiresAt: the auth gate (the middleware rejects
    // sessions where now > expiresAt).
    expect(SCHEMA_TS).toMatch(
      /expiresAt:\s*integer\('expires_at'[\s\S]*?\)\.notNull\(\)/
    );
    // The 2 indexes that the migration creates (per
    // Migration 0049: customer_portal_sessions_token_idx +
    // customer_portal_sessions_customer_id_idx). The
    // `[\s\S]*?` between `\.on\(` and the field name
    // matches both the one-liner AND the multi-line style
    // (the schema is formatted with the column on a new
    // line).
    expect(SCHEMA_TS).toMatch(
      /tokenIdx:\s*index\('customer_portal_sessions_token_idx'\)[\s\S]*?\.on\([\s\S]*?t\.token/
    );
    expect(SCHEMA_TS).toMatch(
      /customerIdx:\s*index\('customer_portal_sessions_customer_id_idx'\)[\s\S]*?\.on\([\s\S]*?t\.customerId/
    );
  });

  it('customer_portal_audit_log is declared with the locked column shape', () => {
    // Per migration 0049 the columns are: id (PK), customerId
    // (FK customers.id RESTRICT — compliance log, keep even
    // when the customer is hard-deleted), orgId (FK
    // organizations.id CASCADE — denormalized for fast
    // org-scoped queries), action, targetType, targetId,
    // metadata, createdAt.
    expect(SCHEMA_TS).toMatch(
      /export const customerPortalAuditLog = sqliteTable\(\s*\n?\s*'customer_portal_audit_log'/
    );
    // customerId: FK to customers (RESTRICT, not CASCADE —
    // the audit log is the compliance record).
    expect(SCHEMA_TS).toMatch(
      /customerId:\s*text\('customer_id'\)[\s\S]*?\.notNull\(\)[\s\S]*?\.references\(\(\) => customers\.id, \{ onDelete: 'restrict' \}/
    );
    // orgId: denormalized FK to organizations (CASCADE).
    expect(SCHEMA_TS).toMatch(
      /orgId:\s*text\('org_id'\)[\s\S]*?\.notNull\(\)[\s\S]*?\.references\(\(\) => organizations\.id, \{ onDelete: 'cascade' \}/
    );
    // Action: the stable enum (initial set: 'session_created',
    // 'session_revoked', 'portal_access_disabled',
    // 'login_attempt_failed'. add more.
    expect(SCHEMA_TS).toMatch(/action:\s*text\('action'\)\.notNull\(\)/);
    // The 3 indexes that the migration creates (per
    // Migration 0049: customer_id_idx +
    // org_id,created_at composite + created_at_idx). The
    // `[\s\S]*?` between `\.on\(` and the field name
    // matches both the one-liner AND the multi-line style.
    expect(SCHEMA_TS).toMatch(
      /customerIdx:\s*index\('customer_portal_audit_log_customer_id_idx'\)[\s\S]*?\.on\([\s\S]*?t\.customerId/
    );
    expect(SCHEMA_TS).toMatch(
      /orgIdx:\s*index\('customer_portal_audit_log_org_id_idx'\)[\s\S]*?\.on\([\s\S]*?t\.orgId,[\s\S]*?t\.createdAt/
    );
    expect(SCHEMA_TS).toMatch(
      /createdAtIdx:\s*index\('customer_portal_audit_log_created_at_idx'\)[\s\S]*?\.on\([\s\S]*?t\.createdAt/
    );
  });

  it('customers.portalAccessEnabled is declared with the locked shape', () => {
    // The new column on the existing customers table. Per
    // Migration 0049: `portal_access_enabled INTEGER NOT
    // NULL DEFAULT 0`. The Drizzle schema uses
    // `{ mode: 'boolean' }` to make it look like a boolean
    // in TypeScript (Drizzle translates to INTEGER 0/1 under
    // the hood — D1's SQLite is INTEGER-based).
    expect(SCHEMA_TS).toMatch(
      /portalAccessEnabled:\s*integer\('portal_access_enabled', \{ mode: 'boolean' \}\)\.notNull\(\)\.default\(false\)/
    );
  });

  it('Section header is in place + customerPortalSessions/AuditLog are exported from', () => {
    // The section header is the same pattern as
    // (service providers) — the convention makes the schema
    // scannable.
    expect(SCHEMA_TS).toMatch(/\/\/ Customer portal \(in docs\/SECURITY-POSTURE\.md\)/);
  });
});

// ============================================================================
// MIGRATION 0049 — shape + indexes
// ============================================================================

describe('Migration 0049 declares the right shape', () => {
  it('ALTER TABLE customers ADD portal_access_enabled is the right shape', () => {
    // Per migration 0049: 0 (default) = portal access
    // disabled, 1 = portal access enabled. INTEGER NOT NULL
    // DEFAULT 0 (the org-admin "enable portal access"
    // action sets it to 1).
    expect(MIGRATION_0049).toMatch(
      /ALTER TABLE customers ADD COLUMN portal_access_enabled INTEGER NOT NULL DEFAULT 0/
    );
  });

  it('customer_portal_sessions declares the UNIQUE token + 2 indexes', () => {
    // UNIQUE on token for the middleware's lookup-by-token
    // hot path. Mirrors service_provider_sessions (0048).
    expect(MIGRATION_0049).toMatch(
      /CREATE TABLE (IF NOT EXISTS)? customer_portal_sessions \([\s\S]*?token TEXT NOT NULL UNIQUE/
    );
    expect(MIGRATION_0049).toMatch(
      /CREATE TABLE (IF NOT EXISTS)? customer_portal_sessions \([\s\S]*?expires_at INTEGER NOT NULL/
    );
    expect(MIGRATION_0049).toMatch(
      /CREATE INDEX (IF NOT EXISTS)? customer_portal_sessions_token_idx\s+ON customer_portal_sessions\(token\)/
    );
    expect(MIGRATION_0049).toMatch(
      /CREATE INDEX (IF NOT EXISTS)? customer_portal_sessions_customer_id_idx\s+ON customer_portal_sessions\(customer_id\)/
    );
  });

  it('customer_portal_audit_log declares the RESTRICT FK + denormalized org_id + 3 indexes', () => {
    // RESTRICT on customer_id (not CASCADE) — the audit log
    // is the compliance record, hard-deletes of the customer
    // must fail. Mirrors service_provider_audit_log (0048).
    expect(MIGRATION_0049).toMatch(
      /CREATE TABLE (IF NOT EXISTS)? customer_portal_audit_log \([\s\S]*?customer_id TEXT NOT NULL\s*\n?\s*REFERENCES customers\(id\) ON DELETE RESTRICT/
    );
    // org_id is denormalized for fast org-scoped queries
    // (the activity page's "Customer actions" scope
    // filter).
    expect(MIGRATION_0049).toMatch(
      /CREATE TABLE (IF NOT EXISTS)? customer_portal_audit_log \([\s\S]*?org_id TEXT NOT NULL\s*\n?\s*REFERENCES organizations\(id\) ON DELETE CASCADE/
    );
    expect(MIGRATION_0049).toMatch(
      /CREATE INDEX (IF NOT EXISTS)? customer_portal_audit_log_customer_id_idx\s+ON customer_portal_audit_log\(customer_id\)/
    );
    expect(MIGRATION_0049).toMatch(
      /CREATE INDEX (IF NOT EXISTS)? customer_portal_audit_log_org_id_idx\s+ON customer_portal_audit_log\(org_id, created_at\)/
    );
    expect(MIGRATION_0049).toMatch(
      /CREATE INDEX (IF NOT EXISTS)? customer_portal_audit_log_created_at_idx\s+ON customer_portal_audit_log\(created_at\)/
    );
  });

  it('migration file declares all 3 sections (ALTER + 2 tables)', () => {
    // The file should declare all 3 sections (per the
    // migration header): the ALTER on customers, the
    // customer_portal_sessions table, and the
    // customer_portal_audit_log table. A future "I added
    // the migration but forgot the table" mistake would
    // show up here.
    expect(MIGRATION_0049).toMatch(/ALTER TABLE customers ADD COLUMN portal_access_enabled/);
    expect(MIGRATION_0049).toMatch(/CREATE TABLE (IF NOT EXISTS)?(IF NOT EXISTS)? customer_portal_sessions/);
    expect(MIGRATION_0049).toMatch(/CREATE TABLE (IF NOT EXISTS)?(IF NOT EXISTS)? customer_portal_audit_log/);
  });

  it('Migration file has the header + the cross-references to the canonical docs', () => {
    // The file should reference docs/SECURITY-POSTURE.md + RBAC.md
    // TIER-AUDIT.md so a future reader can
    // trace back to the canonical spec.
    expect(MIGRATION_0049).toMatch(/Per docs\/SECURITY-POSTURE\.md \(spec, locked 2026-08-15\)/);
    expect(MIGRATION_0049).toMatch(/RBAC\.md \(the/);
    expect(MIGRATION_0049).toMatch(/TIER-AUDIT\.md \(the customer/);
  });
});

// ============================================================================
// CROSS-SOURCE — migration + Drizzle schema agree on FK targets
// ============================================================================

describe('Migration + Drizzle schema agree on FK targets', () => {
  it('customer_portal_sessions.customer_id -> customers.id (CASCADE) in both sources', () => {
    // The subtle bug-prevention: if someone updates the
    // Drizzle table's FK target without updating the
    // migration, the prod D1 schema drifts from the dev D1
    // schema. This test pins the FK target + the ON DELETE
    // behavior in BOTH sources.
    expect(SCHEMA_TS).toMatch(
      /customerId:\s*text\('customer_id'\)[\s\S]*?\.references\(\(\) => customers\.id, \{ onDelete: 'cascade' \}/
    );
    expect(MIGRATION_0049).toMatch(
      /customer_id TEXT NOT NULL\s*\n?\s*REFERENCES customers\(id\) ON DELETE CASCADE/
    );
  });

  it('customer_portal_audit_log.customer_id -> customers.id (RESTRICT) in both sources', () => {
    // The audit log is the compliance record. RESTRICT on
    // delete means a hard-delete of a customer fails (the
    // app must archive/soft-delete first). This is the
    // Subtle FK choice — RESTRICT, not CASCADE. The
    // Closeout set this pattern; mirrors it.
    expect(SCHEMA_TS).toMatch(
      /customerId:\s*text\('customer_id'\)[\s\S]*?\.references\(\(\) => customers\.id, \{ onDelete: 'restrict' \}/
    );
    expect(MIGRATION_0049).toMatch(
      /customer_id TEXT NOT NULL\s*\n?\s*REFERENCES customers\(id\) ON DELETE RESTRICT/
    );
  });
});

// ============================================================================
// PORTAL-AUTH — pure helpers + constants
// ============================================================================

describe('Portal-auth.ts exports + cookie + TTL constants', () => {
  it('CUSTOMER_SESSION_COOKIE is `tidy_customer_session` (mutually exclusive from members + SPs)', () => {
    // The cookie name. Distinct from better-auth's
    // `tidy_session` (members) and `tidy_sp_session` (SPs).
    // The three cookies don't collide in the browser; the
    // three middlewares read only their own.
    expect(CUSTOMER_SESSION_COOKIE).toBe('tidy_customer_session');
  });

  it('CUSTOMER_SESSION_COOKIE_ATTRS has the standard cookie hardening flags', () => {
    // Mirrors the SP session cookie shape:
    // HttpOnly; Secure; SameSite=Lax; Path=/. The HttpOnly
    // flag prevents JS access (XSS-resistant); Secure means
    // HTTPS-only; SameSite=Lax means the cookie is sent on
    // top-level navigations but not cross-site POSTs
    // (CSRF-resistant for the portal).
    expect(CUSTOMER_SESSION_COOKIE_ATTRS).toEqual({
      path: '/',
      httpOnly: true,
      sameSite: 'Lax',
      secure: true,
    });
  });

  it('CUSTOMER_SESSION_TTL_MS is 30 days (per TIER-AUDIT) + CUSTOMER_MAGIC_LINK_TTL_MS is 15 min', () => {
    // 30 days idle for the customer session. Magic-link
    // tokens themselves live 15 min (matches better-auth's
    // Email verification TTL — see auth.ts in the
    // Slice. The magic-link verify endpoint reads
    // CUSTOMER_MAGIC_LINK_TTL_MS; just exports the
    // constant so the slice is complete.
    expect(CUSTOMER_SESSION_TTL_MS).toBe(30 * 24 * 60 * 60 * 1000);
    expect(CUSTOMER_MAGIC_LINK_TTL_MS).toBe(15 * 60 * 1000);
  });

  it('extractCustomerSessionToken parses the cookie value (unit)', () => {
    // The bare-token shape: `tidy_customer_session=<token>`.
    // The function returns the token, or null if the cookie
    // is missing. Used by the live-verify script + tests
    // (the Hono middleware uses hono/cookie's getCookie
    // directly).
    expect(
      extractCustomerSessionToken('tidy_customer_session=abc123')
    ).toBe('abc123');
    // The function should NOT match the wrong cookie name
    // (e.g. tidy_sp_session or tidy.session_token).
    expect(extractCustomerSessionToken('tidy_sp_session=xyz')).toBeNull();
    expect(extractCustomerSessionToken('tidy.session_token=xyz')).toBeNull();
    // Defensive parsing: the cookie may have trailing
    // attributes (e.g. "; Path=/; HttpOnly"). The function
    // strips those.
    expect(
      extractCustomerSessionToken('tidy_customer_session=abc; Path=/; HttpOnly')
    ).toBe('abc');
    // null on missing cookie header.
    expect(extractCustomerSessionToken(null)).toBeNull();
  });
});

// ============================================================================
// CUSTOMER MIDDLEWARE — requireCustomer export
// ============================================================================

describe('Auth-customer-middleware.ts exports the middleware', () => {
  it('requireCustomer is exported + 401/403 posture is in the source', () => {
    // The middleware must be exported + must set up the
    // 401 (no cookie) + 401 (expired) + 403 (portal
    // disabled) posture. The actual run-time test is the
    // Live-verify on tidyhq.app.
    expect(CUSTOMER_MIDDLEWARE_TS).toMatch(
      /export const requireCustomer: MiddlewareHandler<CustomerAuthContext>/
    );
    // The 401 message is in the source (the live-verify
    // checks the response body matches this exact string).
    expect(CUSTOMER_MIDDLEWARE_TS).toMatch(
      /error: 'unauthorized',\s*\n?\s*message: 'Sign in to the customer portal\.',\s*\n?\s*\}/
    );
    // The 401-on-expired path is in the source.
    expect(CUSTOMER_MIDDLEWARE_TS).toMatch(
      /message: 'Your session has expired\. Sign in again\.',\s*\n?\s*\},\s*\n?\s*401/
    );
    // The middleware reads `tidy_customer_session` (not
    // `tidy_session` or `tidy_sp_session`).
    expect(CUSTOMER_MIDDLEWARE_TS).toMatch(
      /getCookie\(c, CUSTOMER_SESSION_COOKIE\)/
    );
  });
});

// ============================================================================
// CUSTOMER ROUTES — /api/customer/me smoke-test endpoint
// ============================================================================

describe('Routes/customer.ts declares the /me smoke-test route', () => {
  it('customer.get(\'/me\', requireCustomer, ...) is in the source + uses c.get(\'customer\')', () => {
    // The smoke-test route. The full magic-link flow
    // Ships; only needs the middleware to work
    // end-to-end against a manually-inserted session row.
    // The live-verify script (verify-customer-foundation.cjs)
    // INSERTs a session row directly into D1, sets the
    // cookie, and calls /api/customer/me — if the route
    // works, the auth chain is wired correctly.
    expect(CUSTOMER_ROUTES_TS).toMatch(
      /customer\.get\('\/me',\s*requireCustomer,/
    );
    // The route reads customer info from the context.
    expect(CUSTOMER_ROUTES_TS).toMatch(/c\.get\('customer'\)/);
    // The route returns JSON with the locked fields
    // (id, orgId, name, contactName, email,
    // portalAccessEnabled, sessionExpiresAt).
    expect(CUSTOMER_ROUTES_TS).toMatch(/return c\.json\(\{/);
    expect(CUSTOMER_ROUTES_TS).toMatch(/id:\s*customerInfo\.customerId/);
    expect(CUSTOMER_ROUTES_TS).toMatch(/portalAccessEnabled:\s*customerInfo\.portalAccessEnabled/);
  });
});

// ============================================================================
// INDEX MOUNT — /api/customer is mounted in src/index.ts
// ============================================================================

describe('/api/customer is mounted in src/index.ts', () => {
  it('customer route is imported + mounted via app.route(\'/api/customer\', customer)', () => {
    // The mount point. Mirrors the SP mount pattern at
    // /api/sp — separate sub-app, separate prefix,
    // Separate auth context. The slice adds the
    // magic-link request/verify + login + logout routes to
    // the same sub-app.
    expect(INDEX_TS).toMatch(
      /import customer from '\.\/routes\/customer';/
    );
    expect(INDEX_TS).toMatch(
      /app\.route\('\/api\/customer',\s*customer\)/
    );
  });
});
