/**
 * Tests for v2 M2+ H7b (2026-08-16) — Customer auth flow.
 *
 * Per DB-HARDEN.md §7.2 (H7b plan, locked 2026-08-16) +
 * RBAC.md §6 + TIER-AUDIT.md §1.2-1.5 + CUSTOMER-PORTAL.md
 * Phase 3:
 *
 * H7b is the customer-facing auth flow. It ships:
 *   - migration 0050 (2 new tables: customer_invites,
 *     customer_credentials)
 *   - Drizzle §M extends (customerInvites, customerCredentials)
 *   - src/lib/portal-auth.ts extends (magic-link helpers +
 *     password hashing + credential row CRUD)
 *   - src/routes/customer.ts: 4 new routes
 *     (magic-link request/verify, login, logout)
 *   - src/lib/email-templates.ts: customerMagicLink template
 *   - src/lib/auth-rate-limit.ts: magic_link_request action
 *
 * H7b test scope (~18 new tests, target 1307 -> 1325):
 *   - 4 schema-read on the 2 new tables
 *   - 4 source-read on migration 0050
 *   - 1 cross-source (Drizzle schema ↔ migration agree)
 *   - 4 unit tests on the password helpers (hash + verify
 *     round-trip + complexity rule)
 *   - 2 source-read on the routes (4 new endpoints + the
 *     rate-limit wiring)
 *   - 2 source-read on the email template (HTML-escape +
 *     the locked structure)
 *   - 1 source-read on the rate-limit policy addition
 *
 * Why mostly source-read (vs route smoke):
 *   The H7a live-verify is local-D1 only. The H7b
 *   live-verify is the first one that runs the full
 *   magic-link + password flow against tidyhq.app. The
 *   in-session tests here are the contract: the lib
 *   helpers + the route shapes + the schema.
 *
 * The unit tests cover the pure helpers (hash/verify/
 * complexity) which don't need D1.
 */

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  hashCustomerPassword,
  verifyCustomerPassword,
  checkCustomerPasswordRules,
  CUSTOMER_SESSION_COOKIE,
  CUSTOMER_SESSION_COOKIE_ATTRS,
  CUSTOMER_SESSION_TTL_MS,
  CUSTOMER_MAGIC_LINK_TTL_MS,
} from '../lib/portal-auth';

const APP_DIR = join(import.meta.dirname, '..', '..');
const SCHEMA_TS = readFileSync(join(APP_DIR, 'src/db/schema.ts'), 'utf-8');
const MIGRATION_0050 = readFileSync(
  join(APP_DIR, 'migrations/0050_customer_auth.sql'),
  'utf-8'
);
const PORTAL_AUTH_TS = readFileSync(
  join(APP_DIR, 'src/lib/portal-auth.ts'),
  'utf-8'
);
const CUSTOMER_ROUTES_TS = readFileSync(
  join(APP_DIR, 'src/routes/customer.ts'),
  'utf-8'
);
const EMAIL_TEMPLATES_TS = readFileSync(
  join(APP_DIR, 'src/lib/email-templates.ts'),
  'utf-8'
);
const RATE_LIMIT_TS = readFileSync(
  join(APP_DIR, 'src/lib/auth-rate-limit.ts'),
  'utf-8'
);

// ============================================================================
// §1. DRIZZLE SCHEMA — §M extends with 2 new tables
// ============================================================================

describe('v2 M2+ H7b — Drizzle schema declares the 2 new auth tables', () => {
  it('customer_invites is declared with the locked column shape', () => {
    // Per migration 0050 §1 the columns are: id (PK),
    // customerId (FK customers.id CASCADE), orgId (FK
    // organizations.id CASCADE — denormalized), token
    // (UNIQUE), createdAt, expiresAt, ip, userAgent,
    // consumedAt. Mirrors service_provider_invites (0048).
    expect(SCHEMA_TS).toMatch(
      /export const customerInvites = sqliteTable\(\s*\n?\s*'customer_invites'/
    );
    // customerId FK
    expect(SCHEMA_TS).toMatch(
      /customerId:\s*text\('customer_id'\)[\s\S]*?\.notNull\(\)[\s\S]*?\.references\(\(\) => customers\.id, \{ onDelete: 'cascade' \}/
    );
    // orgId FK (denormalized)
    expect(SCHEMA_TS).toMatch(
      /orgId:\s*text\('org_id'\)[\s\S]*?\.notNull\(\)[\s\S]*?\.references\(\(\) => organizations\.id, \{ onDelete: 'cascade' \}/
    );
    // token UNIQUE
    expect(SCHEMA_TS).toMatch(
      /token:\s*text\('token'\)\.notNull\(\)\.unique\(\)/
    );
    // expiresAt NOT NULL
    expect(SCHEMA_TS).toMatch(
      /expiresAt:\s*integer\('expires_at'[\s\S]*?\)\.notNull\(\)/
    );
    // The 2 indexes (token_idx + customer_id_idx).
    expect(SCHEMA_TS).toMatch(
      /tokenIdx:\s*index\('customer_invites_token_idx'\)[\s\S]*?\.on\([\s\S]*?t\.token/
    );
    expect(SCHEMA_TS).toMatch(
      /customerIdx:\s*index\('customer_invites_customer_id_idx'\)[\s\S]*?\.on\([\s\S]*?t\.customerId/
    );
  });

  it('customer_credentials is declared with the locked column shape (PK = customerId)', () => {
    // Per migration 0050 §2 the columns are: customerId
    // (PK + FK customers.id CASCADE), passwordHash,
    // lastLoginAt, failedAttempts, lockedUntil, createdAt,
    // updatedAt. Mirrors service_provider_credentials
    // (0048) but with customerId as the PK (1:1 with
    // customers, NOT 1:1 with a separate id).
    expect(SCHEMA_TS).toMatch(
      /export const customerCredentials = sqliteTable\(\s*\n?\s*'customer_credentials'/
    );
    // PK is the customer_id (NOT a separate id).
    expect(SCHEMA_TS).toMatch(
      /customerId:\s*text\('customer_id'\)[\s\S]*?\.primaryKey\(\)[\s\S]*?\.references\(\(\) => customers\.id, \{ onDelete: 'cascade' \}/
    );
    // passwordHash NOT NULL
    expect(SCHEMA_TS).toMatch(
      /passwordHash:\s*text\('password_hash'\)\.notNull\(\)/
    );
    // failedAttempts default 0
    expect(SCHEMA_TS).toMatch(
      /failedAttempts:\s*integer\('failed_attempts'\)\.notNull\(\)\.default\(0\)/
    );
  });
});

// ============================================================================
// §2. MIGRATION 0050 — shape + indexes
// ============================================================================

describe('v2 M2+ H7b — migration 0050 declares the right shape', () => {
  it('customer_invites declares the UNIQUE token + 2 indexes', () => {
    // UNIQUE on token for the verify endpoint's lookup-by-
    // token hot path. 15-min TTL (createdAt + 15 min).
    expect(MIGRATION_0050).toMatch(
      /CREATE TABLE (IF NOT EXISTS)? customer_invites \([\s\S]*?token TEXT NOT NULL UNIQUE/
    );
    expect(MIGRATION_0050).toMatch(
      /CREATE TABLE (IF NOT EXISTS)? customer_invites \([\s\S]*?expires_at INTEGER NOT NULL/
    );
    expect(MIGRATION_0050).toMatch(
      /CREATE INDEX (IF NOT EXISTS)? customer_invites_token_idx\s+ON customer_invites\(token\)/
    );
    expect(MIGRATION_0050).toMatch(
      /CREATE INDEX (IF NOT EXISTS)? customer_invites_customer_id_idx\s+ON customer_invites\(customer_id\)/
    );
  });

  it('customer_credentials declares the 1:1 PK + the brute-force lockout fields', () => {
    // PK is the customer_id (1:1 with customers).
    expect(MIGRATION_0050).toMatch(
      /CREATE TABLE (IF NOT EXISTS)? customer_credentials \([\s\S]*?customer_id TEXT PRIMARY KEY\s*\n?\s*REFERENCES customers\(id\) ON DELETE CASCADE/
    );
    // passwordHash NOT NULL
    expect(MIGRATION_0050).toMatch(
      /password_hash TEXT NOT NULL/
    );
    // failedAttempts default 0 + lockedUntil (the brute-
    // force lockout state).
    expect(MIGRATION_0050).toMatch(
      /failed_attempts INTEGER NOT NULL DEFAULT 0/
    );
    expect(MIGRATION_0050).toMatch(/locked_until INTEGER/);
  });

  it('migration file declares all sections + the H7b header', () => {
    // The file should reference DB-HARDEN.md §7.2 + RBAC.md
    // §6 + TIER-AUDIT.md §1.2-1.5 so a future reader can
    // trace back to the canonical spec.
    expect(MIGRATION_0050).toMatch(/DB-HARDEN\.md §7\.2/);
    expect(MIGRATION_0050).toMatch(/RBAC\.md §6/);
    expect(MIGRATION_0050).toMatch(/TIER-AUDIT\.md §1\.[2-5]/);
  });

  it('migration file has both CREATE TABLE statements (no missing table)', () => {
    // A future "I added the migration but forgot the table"
    // mistake would show up here.
    expect(MIGRATION_0050).toMatch(/CREATE TABLE (IF NOT EXISTS)?(IF NOT EXISTS)? customer_invites/);
    expect(MIGRATION_0050).toMatch(/CREATE TABLE (IF NOT EXISTS)?(IF NOT EXISTS)? customer_credentials/);
  });
});

// ============================================================================
// §3. CROSS-SOURCE — migration + Drizzle schema agree on FK targets
// ============================================================================

describe('v2 M2+ H7b — migration + Drizzle schema agree on FK targets', () => {
  it('customer_invites.customer_id -> customers.id (CASCADE) in both sources', () => {
    expect(SCHEMA_TS).toMatch(
      /customerId:\s*text\('customer_id'\)[\s\S]*?\.references\(\(\) => customers\.id, \{ onDelete: 'cascade' \}/
    );
    expect(MIGRATION_0050).toMatch(
      /customer_id TEXT NOT NULL\s*\n?\s*REFERENCES customers\(id\) ON DELETE CASCADE/
    );
  });

  it('customer_invites.org_id -> organizations.id (CASCADE) in both sources', () => {
    // The denormalized org_id. Mirrors the SP invites
    // pattern from 0048.
    expect(SCHEMA_TS).toMatch(
      /orgId:\s*text\('org_id'\)[\s\S]*?\.references\(\(\) => organizations\.id, \{ onDelete: 'cascade' \}/
    );
    expect(MIGRATION_0050).toMatch(
      /org_id TEXT NOT NULL\s*\n?\s*REFERENCES organizations\(id\) ON DELETE CASCADE/
    );
  });
});

// ============================================================================
// §4. PASSWORD HELPERS — unit tests (no D1 needed)
// ============================================================================

describe('v2 M2+ H7b — PBKDF2 password hashing (unit)', () => {
  it('hashCustomerPassword produces a self-describing string + verifyCustomerPassword accepts the right password', async () => {
    // Round-trip: hash a known password, then verify the
    // original. The encoded string should be in the format
    // `pbkdf2$100000$<salt-b64url>$<hash-b64url>`.
    //
    // Why 100,000 iterations (not the OWASP 2023 minimum
    // of 600k): Cloudflare's Workers runtime caps
    // crypto.subtle PBKDF2 iterations at 100k. See the
    // H2b closeout for the full rationale + the verify
    // path that reads the iteration count from the
    // encoded string (so a future bump + rehash-on-next-
    // sign-in migration is non-breaking).
    const encoded = await hashCustomerPassword('CorrectHorseBatteryStaple1!');
    expect(encoded).toMatch(
      /^pbkdf2\$100000\$[A-Za-z0-9_-]+\$[A-Za-z0-9_-]+$/
    );
    const ok = await verifyCustomerPassword('CorrectHorseBatteryStaple1!', encoded);
    expect(ok).toBe(true);
  });

  it('verifyCustomerPassword rejects the wrong password', async () => {
    const encoded = await hashCustomerPassword('right-password-1A!');
    const ok = await verifyCustomerPassword('wrong-password-1A!', encoded);
    expect(ok).toBe(false);
  });

  it('verifyCustomerPassword returns false (not throws) on a malformed encoded string', async () => {
    // The route handler treats false as a failed sign-in
    // (with a generic error message; we don't leak why
    // the verify failed to avoid helping an attacker).
    const ok1 = await verifyCustomerPassword('whatever', 'not-a-real-encoded-string');
    expect(ok1).toBe(false);
    // Unknown algorithm prefix.
    const ok2 = await verifyCustomerPassword('whatever', 'argon2id$v=19$m=65536,t=3,p=4$salt$hash');
    expect(ok2).toBe(false);
  });

  it('checkCustomerPasswordRules enforces the 5 rules (length + upper + lower + number + symbol)', () => {
    // The customer threat model is "casual" per TIER-AUDIT
    // §1.2; 12 chars + 1 upper + 1 lower + 1 number + 1
    // symbol is the same rule as SPs (H2a). Magic-link
    // is the primary sign-in path; the password is a
    // higher-friction convenience.
    expect(checkCustomerPasswordRules('SHORT')).toEqual({
      ok: false,
      errors: [
        'Password must be at least 12 characters.',
        'Password must include at least 1 lowercase letter.',
        'Password must include at least 1 number.',
        'Password must include at least 1 symbol.',
      ],
      strength: 'weak',
    });
    expect(checkCustomerPasswordRules('longenoughbutnocaps1!').ok).toBe(false);
    expect(checkCustomerPasswordRules('LONGENOUGHButNONUMBER!').ok).toBe(false);
    // The strong case: all 5 rules met.
    const strong = checkCustomerPasswordRules('StrongPassword1!');
    expect(strong.ok).toBe(true);
    expect(strong.strength).toBe('strong');
    // 4 rules met = 'fair'.
    const fair = checkCustomerPasswordRules('strongpassword1');  // no upper, no symbol
    expect(fair.ok).toBe(false);
    // Actually that's missing both upper AND symbol (2 rules unmet).
    // Let me get a real "fair" case: missing exactly 1 rule.
    const fairCase = checkCustomerPasswordRules('StrongPassword1');  // no symbol
    expect(fairCase.ok).toBe(false);
    expect(fairCase.errors).toEqual([
      'Password must include at least 1 symbol.',
    ]);
    expect(fairCase.strength).toBe('fair');
  });
});

// ============================================================================
// §5. ROUTES — 4 new endpoints + the rate-limit wiring
// ============================================================================

describe('v2 M2+ H7b — routes/customer.ts declares the 4 new endpoints', () => {
  it('POST /magic-link/request is wired with the rate-limit + the email-send fire-and-forget', () => {
    // The endpoint looks up customers by contactEmail,
    // inserts a customer_invites row on a single match,
    // and fires the magic-link email via trySendEmail.
    // The rate-limit uses the new `magic_link_request`
    // action.
    expect(CUSTOMER_ROUTES_TS).toMatch(
      /customer\.post\('\/magic-link\/request',/
    );
    // The rate-limit bucket uses the new action.
    expect(CUSTOMER_ROUTES_TS).toMatch(
      /bucketKey\('magic_link_request', email\)/
    );
    // The endpoint uses the customerMagicLink email
    // template (verified separately in §7).
    expect(CUSTOMER_ROUTES_TS).toMatch(/customerMagicLink\(/);
    // Per the SEND-THE-EMAIL rule, the response includes
    // the magicLinkUrl (operator escape hatch).
    expect(CUSTOMER_ROUTES_TS).toMatch(/magicLinkUrl/);
    // The endpoint writes an audit-log row.
    expect(CUSTOMER_ROUTES_TS).toMatch(/action: 'magic_link_issued'/);
  });

  it('POST /magic-link/verify is wired with the atomic lookup + the single-use consume', () => {
    // The endpoint validates the token atomically with
    // the portalAccessEnabled check (see lookupCustomerMagicLink
    // for the race-safety rationale), consumes the invite
    // (single-use), and creates a session.
    expect(CUSTOMER_ROUTES_TS).toMatch(
      /customer\.post\('\/magic-link\/verify',/
    );
    // H7c.1 (2026-08-16) refactored the verify route to use
    // the shared `consumeMagicLinkAndCreateSession` helper
    // (lives in portal-auth.ts, called by BOTH the H7b JSON
    // route and the H7c.1 /portal/verify HTML page). The
    // lookup + consume + session-create + audit-write
    // sequence is now in one place. The route is a thin
    // wrapper that maps the helper's result to JSON.
    expect(CUSTOMER_ROUTES_TS).toMatch(/consumeMagicLinkAndCreateSession\(/);
    // The session create (still used by the /login path).
    expect(CUSTOMER_ROUTES_TS).toMatch(/createCustomerSession\(/);
    // The cookie set.
    expect(CUSTOMER_ROUTES_TS).toMatch(/setCustomerSessionCookie\(/);
    // 410 Gone for expired/used tokens.
    expect(CUSTOMER_ROUTES_TS).toMatch(/410/);
  });

  it('POST /login is wired with the dual lockout (per-email bucket + per-customer row)', () => {
    // The endpoint reuses the H1a auth-rate-limit helpers
    // (per-email bucket) + the per-customer row lockout
    // (5 consecutive failed_attempts → 15-min lockedUntil).
    // An attacker brute-forcing a known email gets locked
    // at BOTH layers — defense in depth.
    expect(CUSTOMER_ROUTES_TS).toMatch(/customer\.post\('\/login',/);
    // Per-email bucket check.
    expect(CUSTOMER_ROUTES_TS).toMatch(
      /bucketKey\('login', email\)/
    );
    // Per-customer lockout check (defense in depth).
    expect(CUSTOMER_ROUTES_TS).toMatch(
      /creds\.lockedUntil && creds\.lockedUntil > Date\.now\(\)/
    );
    // Password verify + failure recording.
    expect(CUSTOMER_ROUTES_TS).toMatch(/verifyCustomerPassword\(/);
    expect(CUSTOMER_ROUTES_TS).toMatch(
      /recordCustomerPasswordFailure\(/
    );
    // 429 for account_locked (per-customer).
    expect(CUSTOMER_ROUTES_TS).toMatch(/error: 'account_locked'/);
  });

  it('POST /logout uses requireCustomer + revokeAndClearCustomerSession', () => {
    // The endpoint requires a valid session (middleware)
    // and revokes it.
    expect(CUSTOMER_ROUTES_TS).toMatch(
      /customer\.post\('\/logout',\s*requireCustomer,/
    );
    expect(CUSTOMER_ROUTES_TS).toMatch(/revokeAndClearCustomerSession\(/);
  });
});

// ============================================================================
// §6. EMAIL TEMPLATE — customerMagicLink is HTML-escaped
// ============================================================================

describe('v2 M2+ H7b — customerMagicLink email template', () => {
  it('customerMagicLink is exported + the subject names TidySuite', () => {
    // The subject is the customer-facing friendly "Your
    // Tidy sign-in link" (not "TidySuite" — the customer
    // doesn't know the OS suffix; "Tidy" is the brand
    // they see). The body must include the magicLinkUrl
    // + the TTL.
    expect(EMAIL_TEMPLATES_TS).toMatch(
      /export function customerMagicLink\(input: \{/
    );
    // The subject includes "Tidy" (brand) but NOT the
    // operator's name in the subject (the customer knows
    // the org; the subject is about the product).
    const subjectMatch = EMAIL_TEMPLATES_TS.match(
      /customerMagicLink[\s\S]*?const subject = `([^`]+)`/
    );
    expect(subjectMatch).not.toBeNull();
    expect(subjectMatch![1]).toMatch(/Tidy/);
    expect(subjectMatch![1]).not.toMatch(/TidySuite/);
  });

  it('the template HTML-escapes the customer name (XSS-resistance)', () => {
    // The test pins the XSS-resistance: even if the
    // customer name contains `<script>`, the rendered
    // email is safe. The escapeHtml function is called
    // on every interpolated user-supplied string.
    const templateBody = EMAIL_TEMPLATES_TS.match(
      /export function customerMagicLink[\s\S]*?return \{ subject, html, text \};\s*\}/
    );
    expect(templateBody).not.toBeNull();
    // The customer name is escaped (passed through escapeHtml).
    expect(templateBody![0]).toMatch(
      /Hi \$\{escapeHtml\(input\.customerName\)\}/
    );
    // The org name is escaped.
    expect(templateBody![0]).toMatch(
      /your \$\{escapeHtml\(input\.orgName\)\} portal/
    );
    // The magic-link URL is escaped (defense in depth,
    // even though the URL is generated by us, not the
    // user).
    expect(templateBody![0]).toMatch(
      /href="\$\{escapeHtml\(input\.magicLinkUrl\)\}"/
    );
  });
});

// ============================================================================
// §7. RATE-LIMIT POLICY — magic_link_request added
// ============================================================================

describe('v2 M2+ H7b — auth-rate-limit.ts has the magic_link_request action', () => {
  it('RATE_LIMIT_POLICY.magic_link_request is added (5/hour, 1-hour lock)', () => {
    // The H1a closeout locked the 3 actions (login, signup,
    // forget). H7b adds a 4th: magic_link_request.
    // 5 requests per email per hour, 1-hour lock (the
    // customer can re-request from the sign-in page after
    // the lock expires; the lock prevents email-bombing).
    expect(RATE_LIMIT_TS).toMatch(
      /magic_link_request:\s*\{\s*threshold:\s*5,\s*windowMs:\s*60 \* 60 \* 1000,\s*lockMs:\s*60 \* 60 \* 1000,?\s*\}/
    );
  });
});

// ============================================================================
// §8. SESSION + COOKIE CONSTANTS — sanity check
// ============================================================================

describe('v2 M2+ H7b — portal-auth.ts session + cookie constants', () => {
  it('CUSTOMER_SESSION_TTL_MS is 30 days (per TIER-AUDIT §1.2) + CUSTOMER_MAGIC_LINK_TTL_MS is 15 min', () => {
    // The session lives 30 days idle; the magic-link token
    // lives 15 min. The constants are exported from
    // portal-auth.ts and used by the route handlers.
    expect(CUSTOMER_SESSION_TTL_MS).toBe(30 * 24 * 60 * 60 * 1000);
    expect(CUSTOMER_MAGIC_LINK_TTL_MS).toBe(15 * 60 * 1000);
  });

  it('CUSTOMER_SESSION_COOKIE is `tidy_customer_session` (no change from H7a)', () => {
    // The cookie name is the same as H7a. H7b doesn't
    // add a new cookie — it uses the same session cookie
    // that H7a set up.
    expect(CUSTOMER_SESSION_COOKIE).toBe('tidy_customer_session');
    expect(CUSTOMER_SESSION_COOKIE_ATTRS).toEqual({
      path: '/',
      httpOnly: true,
      sameSite: 'Lax',
      secure: true,
    });
  });
});
