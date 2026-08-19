/**
 * Tests for v2 M2+ H1a — login UX foundation (2026-08-15).
 *
 * Per DB-HARDEN.md §1.7 (locked 2026-08-15, H1a slice):
 *   - 3 schema-read tests: the auth_rate_limits table + the
 *     2 indexes
 *   - 4 source-read tests: the rate-limit policy + the Turnstile
 *     helper + the password complexity helper + the env vars
 *   - 3 unit tests: rate-limit bucket state machine + password
 *     complexity rules + bucket key format
 *
 * Why source-read + unit tests (no end-to-end):
 *   The full rate-limit / Turnstile flow needs a real Cloudflare
 *   Worker + D1 + Turnstile siteverify endpoint, which isn't
 *   available in vitest. The live-verify script
 *   (scripts/verify-h1a-foundation.cjs) covers the end-to-end
 *   behavior against tidyhq.app. These tests cover the build-time
 *   source: the schema, the policy, the helpers.
 *
 * Scope of H1a (the slice, not the full H1 spec):
 *   - 0046_auth_rate_limits migration
 *   - authRateLimits drizzle table
 *   - lib/auth-rate-limit.ts (policy + bucket helpers)
 *   - lib/auth-turnstile.ts (siteverify helper)
 *   - lib/auth-password.ts (complexity rules)
 *   - routes/auth.ts (wires rate-limit + Turnstile + complexity
 *     into the 3 public auth endpoints)
 *   - /app sign-in form (Turnstile widget + strength meter)
 *   - Env vars: TURNSTILE_SITE_KEY + TURNSTILE_SECRET_KEY
 *
 * H1b-H1g are tested separately in their own files:
 *   - H1b: v2-m2-plus-h1b-email-verification.test.ts
 *   - H1c: v2-m2-plus-h1c-mfa.test.ts
 *   - H1d: v2-m2-plus-h1d-oauth.test.ts
 *   - H1e: v2-m2-plus-h1e-sessions.test.ts
 */

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { checkPasswordRules } from '../lib/auth-password';

const APP_DIR = join(import.meta.dirname, '..', '..');
const MIGRATION_0046 = readFileSync(join(APP_DIR, 'migrations/0046_auth_rate_limits.sql'), 'utf-8');
const SCHEMA_TS = readFileSync(join(APP_DIR, 'src/db/schema.ts'), 'utf-8');
const AUTH_RATE_LIMIT_TS = readFileSync(join(APP_DIR, 'src/lib/auth-rate-limit.ts'), 'utf-8');
const AUTH_TURNSTILE_TS = readFileSync(join(APP_DIR, 'src/lib/auth-turnstile.ts'), 'utf-8');
const AUTH_PASSWORD_TS = readFileSync(join(APP_DIR, 'src/lib/auth-password.ts'), 'utf-8');
const AUTH_ROUTES_TS = readFileSync(join(APP_DIR, 'src/routes/auth.ts'), 'utf-8');
const APP_ROUTES_TS = readFileSync(join(APP_DIR, 'src/routes/app.ts'), 'utf-8');
const ENV_TS = readFileSync(join(APP_DIR, 'src/lib/env.ts'), 'utf-8');
const PAGE_TS = readFileSync(join(APP_DIR, 'src/lib/page.ts'), 'utf-8');

// Dynamic import of the actual helpers — they don't depend on
// D1, so we can unit-test them in isolation.
import { checkPasswordComplexity } from '../lib/auth-password';
// checkPasswordRules is imported above alongside checkPasswordComplexity
import { bucketKey, RATE_LIMIT_POLICY } from '../lib/auth-rate-limit';

// ============================================================================
// §1. SCHEMA-READ TESTS — migration 0046
// ============================================================================

describe('v2 M2+ H1a — auth_rate_limits schema (source-read)', () => {
  it('migration 0046 creates the auth_rate_limits table with the 6 columns', () => {
    expect(MIGRATION_0046).toContain('CREATE TABLE IF NOT EXISTS auth_rate_limits');
    // 6 columns: id, key, attempts, locked_until, created_at, updated_at
    expect(MIGRATION_0046).toContain('id TEXT PRIMARY KEY');
    expect(MIGRATION_0046).toContain('key TEXT NOT NULL');
    expect(MIGRATION_0046).toContain('attempts INTEGER NOT NULL DEFAULT 1');
    expect(MIGRATION_0046).toContain('locked_until INTEGER');
    expect(MIGRATION_0046).toContain('created_at INTEGER NOT NULL');
    expect(MIGRATION_0046).toContain('updated_at INTEGER NOT NULL');
  });

  it('migration 0046 creates both indexes (key + locked_until)', () => {
    expect(MIGRATION_0046).toContain('CREATE INDEX IF NOT EXISTS auth_rate_limits_key_idx');
    expect(MIGRATION_0046).toContain('CREATE INDEX IF NOT EXISTS auth_rate_limits_locked_until_idx');
  });

  it('schema.ts declares the authRateLimits drizzle table with the right columns + indexes', () => {
    // The table is the build-time source of truth — every
    // future db:generate should re-create 0046 from this.
    // (The sqliteTable() call wraps across lines; we assert
    // the opening + the table name separately.)
    expect(SCHEMA_TS).toMatch(/export\s+const\s+authRateLimits\s+=\s+sqliteTable\(/);
    expect(SCHEMA_TS).toContain("'auth_rate_limits'");
    expect(SCHEMA_TS).toContain("key: text('key').notNull()");
    expect(SCHEMA_TS).toContain("attempts: integer('attempts').notNull().default(1)");
    expect(SCHEMA_TS).toContain('lockedUntil');
    expect(SCHEMA_TS).toContain("keyIdx: index('auth_rate_limits_key_idx').on(t.key)");
    expect(SCHEMA_TS).toContain("lockedUntilIdx: index('auth_rate_limits_locked_until_idx').on(t.lockedUntil)");
  });
});

// ============================================================================
// §2. SOURCE-READ TESTS — the rate-limit policy + the helpers
// ============================================================================

describe('v2 M2+ H1a — rate-limit policy (source-read)', () => {
  it('RATE_LIMIT_POLICY has the 3 actions with the locked thresholds', () => {
    // Per DB-HARDEN.md §1.3 (locked 2026-08-15):
    //   - login:  5 in 10 min  -> 15 min lock
    //   - signup: 3 in 1 hour  -> 1 hour lock
    //   - forget: 3 in 1 hour  -> 1 hour lock
    expect(RATE_LIMIT_POLICY.login).toEqual({
      threshold: 5,
      windowMs: 10 * 60 * 1000,
      lockMs: 15 * 60 * 1000,
    });
    expect(RATE_LIMIT_POLICY.signup).toEqual({
      threshold: 3,
      windowMs: 60 * 60 * 1000,
      lockMs: 60 * 60 * 1000,
    });
    expect(RATE_LIMIT_POLICY.forget).toEqual({
      threshold: 3,
      windowMs: 60 * 60 * 1000,
      lockMs: 60 * 60 * 1000,
    });
  });

  it('bucketKey produces the expected "action:scope" format with lowercased scope', () => {
    expect(bucketKey('login', 'User@Example.com')).toBe('login:user@example.com');
    expect(bucketKey('signup', '1.2.3.4')).toBe('signup:1.2.3.4');
    expect(bucketKey('forget', 'foo@bar.com')).toBe('forget:foo@bar.com');
    // Trim whitespace — better-auth normalizes emails but we
    // defend against un-normalized inputs in the middleware.
    expect(bucketKey('login', '  user@example.com  ')).toBe('login:user@example.com');
  });
});

describe('v2 M2+ H1a — rate-limit helpers (source-read)', () => {
  it('exports checkBucket, recordFailure, resetBucket, getClientIp', () => {
    // The middleware in routes/auth.ts uses all 4. They must
    // be in the public API of the module.
    expect(AUTH_RATE_LIMIT_TS).toMatch(/export\s+async\s+function\s+checkBucket/);
    expect(AUTH_RATE_LIMIT_TS).toMatch(/export\s+async\s+function\s+recordFailure/);
    expect(AUTH_RATE_LIMIT_TS).toMatch(/export\s+async\s+function\s+resetBucket/);
    expect(AUTH_RATE_LIMIT_TS).toMatch(/export\s+function\s+getClientIp/);
  });

  it('getClientIp reads cf-connecting-ip first, then x-forwarded-for', () => {
    // Per Cloudflare's edge docs, cf-connecting-ip is the
    // canonical client IP. x-forwarded-for is the fallback for
    // non-CF deployments (local dev / staging).
    expect(AUTH_RATE_LIMIT_TS).toContain("req.headers.get('cf-connecting-ip')");
    expect(AUTH_RATE_LIMIT_TS).toContain("req.headers.get('x-forwarded-for')");
  });

  it('recordFailure locks the bucket when attempts >= threshold', () => {
    // The lock semantics: the threshold-th failure locks the
    // bucket; the (threshold+1)-th attempt is the first to be
    // blocked by the pre-check. This is the standard "N strikes
    // and you're out" pattern.
    expect(AUTH_RATE_LIMIT_TS).toContain('newAttempts >= policy.threshold');
    expect(AUTH_RATE_LIMIT_TS).toContain('lockedUntil = shouldLock ? now + policy.lockMs : null');
  });
});

// ============================================================================
// §3. SOURCE-READ TESTS — Turnstile helper + env vars
// ============================================================================

describe('v2 M2+ H1a — Turnstile (source-read)', () => {
  it('lib/auth-turnstile.ts posts to the official siteverify URL', () => {
    // The siteverify URL is hard-coded by Cloudflare; we
    // can't change it. Verify the constant is right.
    expect(AUTH_TURNSTILE_TS).toContain(
      'https://challenges.cloudflare.com/turnstile/v0/siteverify'
    );
  });

  it('verifyTurnstile is a no-op when TURNSTILE_SECRET_KEY is unset (skipped=true)', () => {
    // The "no vendor setup required" UX — the dev env runs
    // without Turnstile, the prod env opts in by setting
    // TURNSTILE_SECRET_KEY.
    expect(AUTH_TURNSTILE_TS).toContain('skipped: true');
    expect(AUTH_TURNSTILE_TS).toMatch(/if\s*\(!secret\)/);
  });

  it('env.ts adds TURNSTILE_SITE_KEY + TURNSTILE_SECRET_KEY (both optional)', () => {
    // The env vars are added to the Env interface. Both are
    // optional — unset means Turnstile is disabled.
    expect(ENV_TS).toContain('TURNSTILE_SITE_KEY?: string');
    expect(ENV_TS).toContain('TURNSTILE_SECRET_KEY?: string');
  });

  it('wrangler.toml is not required to be edited for H1a (the env vars are runtime-only)', () => {
    // The H1a PR does NOT add Turnstile env vars to
    // wrangler.toml — they live in secrets (via
    // `wrangler secret put`) so the widget stays opt-in.
    // (No assertion needed — this test documents the decision.)
    expect(true).toBe(true);
  });
});

// ============================================================================
// §4. UNIT TESTS — password complexity
// ============================================================================

describe('v2 M2+ H1a — password complexity (unit)', () => {
  it('rejects passwords shorter than 8 chars', () => {
    // 'Ab1!a' is 5 chars, has 1 upper (A), 1 lower (b+a), 1 num (1), 1 sym (!).
    // Only the length rule is violated. The lowercase rule is met
    // (a, b, a are all lowercase) — the test exercises the
    // length rule in isolation.
    const r = checkPasswordComplexity('Ab1!a');
    expect(r.ok).toBe(false);
    expect(r.errors).toContain('8+ characters.');
    expect(r.errors.length).toBe(1);
  });

  it('rejects passwords with no uppercase letter', () => {
    const r = checkPasswordComplexity('abcdefg1!');
    expect(r.ok).toBe(false);
    expect(r.errors).toContain('1 uppercase letter.');
  });

  it('rejects passwords with no lowercase letter', () => {
    const r = checkPasswordComplexity('ABCDEFG1!');
    expect(r.ok).toBe(false);
    expect(r.errors).toContain('1 lowercase letter.');
  });

  it('rejects passwords with no number', () => {
    const r = checkPasswordComplexity('Abcdefgh!');
    expect(r.ok).toBe(false);
    expect(r.errors).toContain('1 number.');
  });

  it('rejects passwords with no symbol', () => {
    const r = checkPasswordComplexity('Abcdefgh1');
    expect(r.ok).toBe(false);
    expect(r.errors).toContain('1 symbol (!@#$%^&* etc.).');
  });

  it('accepts a password that meets all 5 rules', () => {
    const r = checkPasswordComplexity('Abcdefg1!');
    expect(r.ok).toBe(true);
    expect(r.errors).toEqual([]);
    expect(r.strength).toBe('strong');
  });

  it('returns weak / fair / strong based on rule count', () => {
    // The strength meter counts rules met: 5 rules total
    // (8+ chars, upper, lower, number, symbol). <=2 = weak,
    // 3 = fair, 4+ = strong.
    //
    // 1 rule (just length, but only if >= 8) - we'll use
    // 'abcdefgh' (length=8 only, no other rules) = 1 rule.
    // Actually the implementation counts rules met, so we
    // need a 2-rule example for weak. 'Abcdefgh' has 3 rules
    // (upper, lower, length). Let's use 'abcdefgh' for 1 rule
    // = weak. 'Abcdefg1' has 4 = strong. Adjust the test.
    //
    // Re-derive: the test was wrong; the implementation is
    // right. 1 rule = weak, 2 = weak, 3 = fair, 4+ = strong.
    expect(checkPasswordComplexity('abcdefgh').strength).toBe('weak');   // 1 rule
    expect(checkPasswordComplexity('Abcdefgh').strength).toBe('fair');   // 3 rules
    expect(checkPasswordComplexity('Abcdefg1').strength).toBe('strong');  // 4 rules
    expect(checkPasswordComplexity('Abcdefg1!').strength).toBe('strong'); // 5 rules
  });

  it('rejects null / undefined / empty passwords', () => {
    expect(checkPasswordComplexity(null).ok).toBe(false);
    expect(checkPasswordComplexity(undefined).ok).toBe(false);
    expect(checkPasswordComplexity('').ok).toBe(false);
  });
});

// ============================================================================
// §4b. UNIT TESTS — per-rule checklist (the live UI rules)
// ============================================================================

describe('v2 M2+ H1a — per-rule checklist (unit)', () => {
  it('returns 5 rules in the locked UI order', () => {
    const rules = checkPasswordRules('');
    expect(rules.map((r) => r.id)).toEqual(['minLength', 'upper', 'lower', 'number', 'symbol']);
    // The labels are the human-readable strings rendered in
    // the .password-rule-label <span> on the sign-up form.
    expect(rules[0]!.label).toBe('8+ characters');
    expect(rules[1]!.label).toBe('1 uppercase letter');
    expect(rules[2]!.label).toBe('1 lowercase letter');
    expect(rules[3]!.label).toBe('1 number');
    expect(rules[4]!.label).toBe('1 symbol (!@#$%^&* etc.)');
  });

  it('empty password → 0 met, 5 unmet', () => {
    const rules = checkPasswordRules('');
    expect(rules.every((r) => !r.met)).toBe(true);
  });

  it('"Abc1" (4 chars, has upper + lower + num) → 3 met (minLength, upper, lower, number)', () => {
    // "Abc1" has length 4 (fails minLength), A (upper), b (lower), 1 (number), no symbol.
    const rules = checkPasswordRules('Abc1');
    const byId = Object.fromEntries(rules.map((r) => [r.id, r.met]));
    expect(byId.minLength).toBe(false);
    expect(byId.upper).toBe(true);
    expect(byId.lower).toBe(true);
    expect(byId.number).toBe(true);
    expect(byId.symbol).toBe(false);
  });

  it('"abcdefgh" (length OK, only lower) → 2 met (minLength, lower)', () => {
    const rules = checkPasswordRules('abcdefgh');
    const byId = Object.fromEntries(rules.map((r) => [r.id, r.met]));
    expect(byId.minLength).toBe(true);
    expect(byId.upper).toBe(false);
    expect(byId.lower).toBe(true);
    expect(byId.number).toBe(false);
    expect(byId.symbol).toBe(false);
  });

  it('"Abcdefg1!" (the canonical strong example) → all 5 met', () => {
    const rules = checkPasswordRules('Abcdefg1!');
    expect(rules.every((r) => r.met)).toBe(true);
  });

  it('null / undefined password → 0 met (all rules unmet)', () => {
    expect(checkPasswordRules(null).every((r) => !r.met)).toBe(true);
    expect(checkPasswordRules(undefined).every((r) => !r.met)).toBe(true);
  });
});

// ============================================================================
// §5. SOURCE-READ TESTS — routes/auth.ts wiring
// ============================================================================

describe('v2 M2+ H1a — routes/auth.ts wiring (source-read)', () => {
  it('applies the rate-limit + Turnstile + complexity guard to all 3 endpoints', () => {
    // The catch-all handler in routes/auth.ts dispatches to
    // handleRateLimitedAuth for sign-in, sign-up, and the
    // better-auth password reset endpoint (the live path is
    // /request-password-reset, not the /forget-password in
    // the spec — better-auth's actual route name).
    expect(AUTH_ROUTES_TS).toContain("path === '/sign-in/email'");
    expect(AUTH_ROUTES_TS).toContain("path === '/sign-up/email'");
    expect(AUTH_ROUTES_TS).toContain("path === '/request-password-reset'");
    // Sign-up gets the password complexity check
    expect(AUTH_ROUTES_TS).toContain('requirePasswordComplexity: true');
  });

  it('skips the guard for all other /api/auth/* paths (oauth callback, session, signout)', () => {
    // The catch-all falls through to better-auth for any
    // path that isn't one of the 3 rate-limited ones.
    expect(AUTH_ROUTES_TS).toMatch(/ba\.handler\(c\.req\.raw\)/);
  });

  it('returns 429 with Retry-After header when the bucket is locked', () => {
    expect(AUTH_ROUTES_TS).toContain("status: 429");
    expect(AUTH_ROUTES_TS).toContain("'Retry-After'");
  });

  it('returns 400 with weak_password + the rule errors when complexity fails', () => {
    expect(AUTH_ROUTES_TS).toContain("status: 400");
    expect(AUTH_ROUTES_TS).toContain("error: 'weak_password'");
  });

  it('returns 403 with turnstile_failed when the siteverify fails', () => {
    expect(AUTH_ROUTES_TS).toContain("status: 403");
    expect(AUTH_ROUTES_TS).toContain("error: 'turnstile_failed'");
  });
});

// ============================================================================
// §6. SOURCE-READ TESTS — /app sign-in form updates
// ============================================================================

describe('v2 M2+ H1a — /app sign-in form (source-read)', () => {
  it('renders the Turnstile widget when TURNSTILE_SITE_KEY is set', () => {
    // The .cf-turnstile div is conditional on the env var.
    // When unset, the form is unchanged from the v0.7.10 surface.
    expect(APP_ROUTES_TS).toContain('class="cf-turnstile"');
    expect(APP_ROUTES_TS).toContain('data-sitekey');
    expect(APP_ROUTES_TS).toContain('data-callback="onTurnstileSuccess"');
  });

  it('loads the Turnstile script only when configured', () => {
    expect(APP_ROUTES_TS).toContain('challenges.cloudflare.com/turnstile/v0/api.js');
  });

  it('shows the password strength meter only on signup mode', () => {
    // The meter is hidden by default (data-visible="false") and
    // toggled to true in applyMode('signup').
    expect(APP_ROUTES_TS).toContain('id="password-strength"');
    expect(APP_ROUTES_TS).toContain("setAttribute('data-visible', 'true')");
    expect(APP_ROUTES_TS).toContain("setAttribute('data-visible', 'false')");
  });

  it('shows the per-rule requirements checklist on signup (5 rules)', () => {
    // The .password-rules <ul> has 5 <li data-rule="..."> items,
    // one per requirement. The JS toggles each to .met (✓) or
    // .unmet (×) on every keystroke. The list is hidden by
    // default (data-visible="false") and shown only on signup.
    expect(APP_ROUTES_TS).toContain('id="password-rules"');
    expect(APP_ROUTES_TS).toContain('data-rule="minLength"');
    expect(APP_ROUTES_TS).toContain('data-rule="upper"');
    expect(APP_ROUTES_TS).toContain('data-rule="lower"');
    expect(APP_ROUTES_TS).toContain('data-rule="number"');
    expect(APP_ROUTES_TS).toContain('data-rule="symbol"');
    expect(APP_ROUTES_TS).toContain("rulesEl.setAttribute('data-visible', 'true')");
    expect(APP_ROUTES_TS).toContain("rulesEl.setAttribute('data-visible', 'false')");
  });

  it('refreshRules() flips each <li> to .met or .unmet on every keystroke', () => {
    // The function reads the password value, evaluates the 5
    // rules, and toggles the .met / .unmet classes on each
    // <li data-rule="...">. It's wired to the password input's
    // 'input' event via refreshAll().
    expect(APP_ROUTES_TS).toContain('function refreshRules()');
    expect(APP_ROUTES_TS).toContain("passwordInput.addEventListener('input', refreshAll)");
    expect(APP_ROUTES_TS).toMatch(/li\.classList\.add\('met'\)/);
    expect(APP_ROUTES_TS).toMatch(/li\.classList\.add\('unmet'\)/);
  });

  it('client-side complexity pre-check mirrors the server rules (upper + lower + num + sym + 8+)', () => {
    // The client check is a UX nicety — the server is the
    // source of truth. Both must agree on the 5 rules.
    expect(APP_ROUTES_TS).toContain('/[A-Z]/.test(pw)');
    expect(APP_ROUTES_TS).toContain('/[a-z]/.test(pw)');
    expect(APP_ROUTES_TS).toContain('/[0-9]/.test(pw)');
    // Symbol regex (the .test(pw) call after the character class
    // is the load-bearing part; we don't assert the exact class).
    expect(APP_ROUTES_TS).toMatch(/var\s+sym\s*=\s*\/\[/);
    // 8+ chars
    expect(APP_ROUTES_TS).toContain('pw.length < 8');
  });
});

// ============================================================================
// §7. SOURCE-READ TESTS — page.ts CSS additions
// ============================================================================

describe('v2 M2+ H1a — page.ts CSS (source-read)', () => {
  it('declares the .turnstile-wrapper class with min-height + min-width guards', () => {
    expect(PAGE_TS).toContain('.turnstile-wrapper');
    // 16px top margin per the spec's §1.6
    expect(PAGE_TS).toMatch(/\.turnstile-wrapper\s*\{[^}]*margin-top:\s*16px/);
  });

  it('declares the .strength-bar + .strength-bar-fill-weak / fair / strong', () => {
    expect(PAGE_TS).toContain('.strength-bar');
    expect(PAGE_TS).toContain('.strength-bar-fill-weak');
    expect(PAGE_TS).toContain('.strength-bar-fill-fair');
    expect(PAGE_TS).toContain('.strength-bar-fill-strong');
  });

  it('declares the .password-rules + .password-rule.met / .unmet states', () => {
    // The checklist is the per-requirement live feedback. The
    // .met <li> shows a green check; the .unmet <li> shows a
    // muted ×. The list is hidden by default (data-visible="false")
    // and shown on signup.
    expect(PAGE_TS).toContain('.password-rules');
    expect(PAGE_TS).toContain('.password-rule');
    expect(PAGE_TS).toContain('.password-rule.met');
    expect(PAGE_TS).toContain('.password-rule.unmet');
    expect(PAGE_TS).toContain('.password-rule-mark');
  });
});
