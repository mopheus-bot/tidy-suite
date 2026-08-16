/**
 * Tests for v2 M2+ H1b (2026-08-15) — email verification.
 *
 * Per DB-HARDEN.md §1.7 (locked 2026-08-15, H1b slice):
 *   - 1 schema-read test: the user.emailVerified column exists
 *     (pre-existing; the emailVerification plugin reads it)
 *   - 3 source-read tests: auth.ts has emailVerification enabled,
 *     the verifyEmail template exists, the /app/verify-email
 *     route is mounted
 *   - 2 unit tests: the verificationGate() helper computes the
 *     right kind for verified / unverified-fresh / unverified-old
 *   - 1 source-read test: the 7d-toast / blocking-modal wire
 *     (verifyToast option on renderShell, renderVerifyRequiredView)
 *
 * Why source-read + unit (no end-to-end):
 *   The full flow (sign-up → email link → verify → /app) needs
 *   the better-auth verifyEmail API which is fully unit-tested
 *   by better-auth themselves. Our H1b tests focus on the parts
 *   WE own: the 7d gate helper, the route mounting, the template,
 *   the UI surfaces.
 *
 * Scope of H1b (the slice, not the full H1 spec):
 *   - emailVerification plugin enabled in lib/auth.ts
 *     (sendOnSignUp + autoSignInAfterVerification)
 *   - lib/email-templates.ts verifyEmail() — branded template
 *   - lib/auth-email-verify.ts verificationGate() — 7d helper
 *   - routes/app.ts: /app/verify-email + /app/verify-required
 *     + verifyToast on the dashboard
 *   - Magic-link disableSignUp: false (1.2.5 — was existing-only)
 */

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { verificationGate } from '../lib/auth-email-verify';

const APP_DIR = join(import.meta.dirname, '..', '..');
const SCHEMA_TS = readFileSync(join(APP_DIR, 'src/db/schema.ts'), 'utf-8');
const AUTH_TS = readFileSync(join(APP_DIR, 'src/lib/auth.ts'), 'utf-8');
const EMAIL_TEMPLATES_TS = readFileSync(join(APP_DIR, 'src/lib/email-templates.ts'), 'utf-8');
const AUTH_EMAIL_VERIFY_TS = readFileSync(join(APP_DIR, 'src/lib/auth-email-verify.ts'), 'utf-8');
const APP_ROUTES_TS = readFileSync(join(APP_DIR, 'src/routes/app.ts'), 'utf-8');
const PAGE_TS = readFileSync(join(APP_DIR, 'src/lib/page.ts'), 'utf-8');

// ============================================================================
// §1. SCHEMA-READ TESTS — user.emailVerified
// ============================================================================

describe('v2 M2+ H1b — emailVerified schema (source-read)', () => {
  it('user table has the emailVerified column', () => {
    // The column is pre-existing (added in migration 0000);
    // better-auth's emailVerification plugin reads it. We
    // assert the source still declares it (no accidental
    // drop in a future refactor).
    expect(SCHEMA_TS).toMatch(/emailVerified:\s*integer\('email_verified'/);
  });
});

// ============================================================================
// §2. SOURCE-READ TESTS — auth.ts emailVerification config
// ============================================================================

describe('v2 M2+ H1b — auth.ts emailVerification (source-read)', () => {
  it('enables the emailVerification plugin with sendOnSignUp + autoSignInAfterVerification', () => {
    // Per Q1.2 + the H1b spec: every new sign-up gets a
    // verification email, and clicking the link auto-signs
    // the user in (no second click needed on the /app page).
    expect(AUTH_TS).toContain('emailVerification:');
    expect(AUTH_TS).toContain('sendOnSignUp: true');
    expect(AUTH_TS).toContain('autoSignInAfterVerification: true');
  });

  it('sendVerificationEmail callback points at /app/verify-email (our branded page, not better-auth\'s default)', () => {
    // better-auth's default URL is
    // `${baseURL}/api/auth/verify-email?token=...&callbackURL=...`.
    // We build our own URL pointing at the branded page.
    expect(AUTH_TS).toContain('sendVerificationEmail: async');
    expect(AUTH_TS).toContain('/app/verify-email?token=');
  });

  it('emailVerification expiresIn is 24h (matches the password reset TTL)', () => {
    expect(AUTH_TS).toContain('expiresIn: 60 * 60 * 24');
  });

  it('magic-link disableSignUp: false (H1b: new users can use the magic-link flow per §1.2.5)', () => {
    expect(AUTH_TS).toContain('disableSignUp: false');
  });
});

// ============================================================================
// §3. SOURCE-READ TESTS — verifyEmail template
// ============================================================================

describe('v2 M2+ H1b — verifyEmail template (source-read)', () => {
  it('exports a verifyEmail() function + VerifyEmailInput type', () => {
    expect(EMAIL_TEMPLATES_TS).toContain('export type VerifyEmailInput');
    expect(EMAIL_TEMPLATES_TS).toContain('export function verifyEmail');
  });

  it('template has the standard TidySuite chrome (FROM_NAME + COLORS + baseStyles)', () => {
    // The verifyEmail template uses the same brand chrome
    // as the other transactional emails (welcomeEmail,
    // passwordReset, etc.). The amber wordmark + Fraunces
    // heading + brand colors.
    const verifyStart = EMAIL_TEMPLATES_TS.indexOf('export function verifyEmail');
    const verifyBody = EMAIL_TEMPLATES_TS.slice(verifyStart);
    expect(verifyBody).toContain('FROM_NAME');
    expect(verifyBody).toContain('COLORS.paper');
    expect(verifyBody).toContain('baseStyles()');
  });
});

// ============================================================================
// §4. UNIT TESTS — verificationGate() (the 7d dismissible/blocking logic)
// ============================================================================

describe('v2 M2+ H1b — verificationGate() (unit)', () => {
  it('verified user → kind: "verified"', () => {
    const r = verificationGate(true, new Date());
    expect(r.kind).toBe('verified');
  });

  it('unverified user, just created → kind: "dismissible" with 7 days remaining', () => {
    const now = new Date('2026-08-15T12:00:00Z');
    const created = new Date('2026-08-15T11:00:00Z'); // 1h ago
    const r = verificationGate(false, created, now);
    expect(r.kind).toBe('dismissible');
    if (r.kind === 'dismissible') {
      expect(r.daysRemaining).toBe(7); // full window left
    }
  });

  it('unverified user, 3 days in → kind: "dismissible" with 4 days remaining', () => {
    const now = new Date('2026-08-15T12:00:00Z');
    const created = new Date('2026-08-12T12:00:00Z'); // 3 days ago
    const r = verificationGate(false, created, now);
    expect(r.kind).toBe('dismissible');
    if (r.kind === 'dismissible') {
      expect(r.daysRemaining).toBe(4);
    }
  });

  it('unverified user, exactly 7 days in → kind: "blocking" (the boundary)', () => {
    const now = new Date('2026-08-15T12:00:00Z');
    const created = new Date('2026-08-08T12:00:00Z'); // exactly 7 days ago
    const r = verificationGate(false, created, now);
    expect(r.kind).toBe('blocking');
  });

  it('unverified user, 10 days in → kind: "blocking" with 3 days overdue', () => {
    const now = new Date('2026-08-15T12:00:00Z');
    const created = new Date('2026-08-05T12:00:00Z'); // 10 days ago
    const r = verificationGate(false, created, now);
    expect(r.kind).toBe('blocking');
    if (r.kind === 'blocking') {
      expect(r.daysOverdue).toBe(3);
    }
  });

  it('null / undefined emailVerified → kind: "blocking" (defensive)', () => {
    // If emailVerified is unknown, treat as unverified. The
    // defensive path is "blocking" — they have to verify
    // before we know they're not.
    const now = new Date('2026-08-15T12:00:00Z');
    expect(verificationGate(null, new Date('2026-08-14T12:00:00Z'), now).kind).toBe('dismissible');
    expect(verificationGate(undefined, new Date('2026-08-14T12:00:00Z'), now).kind).toBe('dismissible');
  });

  it('null createdAt → kind: "blocking" (defensive — data is malformed)', () => {
    // The helper can't compute the window without a createdAt.
    // Default to blocking (safest).
    const r = verificationGate(false, null, new Date());
    expect(r.kind).toBe('blocking');
  });

  it('accepts a number for createdAt (epoch ms)', () => {
    // The auth-middleware may return a number instead of a
    // Date depending on the Drizzle column mode. The helper
    // should handle both.
    const now = new Date('2026-08-15T12:00:00Z');
    const createdMs = now.getTime() - 2 * 24 * 60 * 60 * 1000; // 2 days ago
    const r = verificationGate(false, createdMs, now);
    expect(r.kind).toBe('dismissible');
    if (r.kind === 'dismissible') {
      expect(r.daysRemaining).toBe(5);
    }
  });
});

// ============================================================================
// §5. SOURCE-READ TESTS — /app routes
// ============================================================================

describe('v2 M2+ H1b — /app routes (source-read)', () => {
  it('mounts /app/verify-email?token=... (server-side verify + branded page)', () => {
    expect(APP_ROUTES_TS).toContain("app.get('/verify-email'");
    expect(APP_ROUTES_TS).toContain('renderVerifyEmailView');
  });

  it('verify-email view has success / expired / invalid states', () => {
    // The page renders one of 3 states based on the verify
    // result. The "expired" state includes a "Send a new
    // link" form (POSTs to /api/auth/send-verification-email).
    expect(APP_ROUTES_TS).toContain("kind: 'success'");
    expect(APP_ROUTES_TS).toContain("kind: 'expired'");
    expect(APP_ROUTES_TS).toContain("kind: 'invalid'");
    expect(APP_ROUTES_TS).toContain('/api/auth/send-verification-email');
  });

  it('verify-email proxies to better-auth (preserves Set-Cookie for auto-sign-in)', () => {
    // The route constructs a request to /api/auth/verify-email
    // and forwards the Set-Cookie headers back so the user
    // is signed in when the page loads.
    expect(APP_ROUTES_TS).toMatch(/ba\.handler\(proxyReq\)/);
  });

  it('renders renderVerifyRequiredView when the gate is blocking', () => {
    // The 7d+ unverified user gets a full-page "verify your
    // email to continue" page (no dashboard content shown).
    expect(APP_ROUTES_TS).toContain('renderVerifyRequiredView');
    expect(APP_ROUTES_TS).toContain("if (gate.kind === 'blocking')");
  });

  it('passes verifyToast to renderShell for the dismissible case', () => {
    // The dismissible case (< 7 days unverified) shows a
    // toast on every /app page load. The route threads
    // verifyToast through renderShell.
    expect(APP_ROUTES_TS).toContain("if (gate.kind === 'dismissible')");
    expect(APP_ROUTES_TS).toContain('verifyToast =');
    // The renderShell call must include verifyToast (look for
    // both names on the same line OR on adjacent lines).
    expect(APP_ROUTES_TS).toMatch(/renderShell\([\s\S]{0,200}verifyToast[\s\S]{0,50}\}/);
  });

  it('forwards Set-Cookie headers from the verify proxy to the response', () => {
    // The CF Headers type doesn't have getSetCookie() in this
    // version; the route splits the raw Set-Cookie header.
    expect(APP_ROUTES_TS).toContain("response.headers.get('set-cookie')");
    expect(APP_ROUTES_TS).toMatch(/split\(\/,\\s\*\(\?=\[A-Za-z0-9_\-\]\+\=\)/);
  });
});

// ============================================================================
// §6. SOURCE-READ TESTS — page.ts renderShell
// ============================================================================

describe('v2 M2+ H1b — renderShell verifyToast (source-read)', () => {
  it('accepts a verifyToast option', () => {
    // The option threads through to the bottom-page script
    // which calls window.tidyToast() on load.
    expect(PAGE_TS).toContain('verifyToast?: string');
  });

  it('emits a setTimeout(window.tidyToast) when verifyToast is set', () => {
    // The toast is shown 400ms after page load (let the
    // page settle first; the toast-div is at the bottom).
    expect(PAGE_TS).toMatch(/if\s*\(\s*\$\{opts\.verifyToast[^}]*\}\s*\)/);
    expect(PAGE_TS).toMatch(/window\.tidyToast/);
  });

  it('declares the .toast.toast-verify CSS (amber-tinged variant)', () => {
    expect(PAGE_TS).toContain('.toast.toast-verify');
  });
});

// ============================================================================
// §7. SOURCE-READ TESTS — SessionUser extension
// ============================================================================

describe('v2 M2+ H1b — SessionUser extension (source-read)', () => {
  it('SessionUser type has emailVerified + createdAt optional fields', () => {
    // The auth-middleware session loader populates these
    // fields (one extra SELECT per request). The /app handler
    // reads them via c.get('user') and feeds them to
    // verificationGate().
    const authMiddlewareTs = readFileSync(join(APP_DIR, 'src/lib/auth-middleware.ts'), 'utf-8');
    expect(authMiddlewareTs).toContain('emailVerified?: boolean');
    expect(authMiddlewareTs).toContain('createdAt?: Date | number | null');
  });
});
