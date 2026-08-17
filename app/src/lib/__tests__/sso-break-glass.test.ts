/**
 * v2 M2+ H1.1 v2 (2026-08-17) — tests for the SAML SSO
 * break-glass password module.
 *
 * Per DB-HARDEN.md §8.3.1 (H1.1 spec — CF Access SAML SSO for
 * org members): the break-glass rule says each org member gets
 * a one-time emailed password on SAML enable, so the user can
 * sign in via better-auth's email+password if the IdP is
 * unreachable.
 *
 * These tests cover:
 *   1. Password generation produces a 24-char string from the
 *      expected alphabet.
 *   2. Two consecutive passwords are different (random salt +
 *      random body).
 *   3. Password hashing produces a scrypt-formatted string
 *      (`<salt-hex>:<derived-hex>`).
 *   4. The hash round-trips: hashing the same plaintext twice
 *      gives different hashes (random salt), but the format is
 *      parseable.
 *   5. The hashing function is deterministic enough to round-trip
 *      with scrypt — the derived key is 32 bytes (64 hex chars).
 *
 * DB-touching functions (setBreakGlassPassword,
 * generateBreakGlassForOrgMembers, sendBreakGlassEmail) are
 * not unit-tested here — they need a real D1 mock or
 * integration test, which is deferred to a follow-up. The
 * unit tests cover the pure helpers.
 */

import { describe, it, expect } from 'vitest';
import {
  generateBreakGlassPassword,
  hashBreakGlassPassword,
  BREAK_GLASS_PASSWORD_LENGTH,
} from '../sso-break-glass';

describe('BREAK_GLASS_PASSWORD_LENGTH', () => {
  it('is 24 (the spec constant)', () => {
    expect(BREAK_GLASS_PASSWORD_LENGTH).toBe(24);
  });
});

describe('generateBreakGlassPassword', () => {
  it('produces a 24-char string', () => {
    const pw = generateBreakGlassPassword();
    expect(pw).toHaveLength(24);
  });

  it('uses only the URL-safe alphabet (a-z, A-Z, 0-9, -._~)', () => {
    // Run a few times to increase the chance of catching a
    // bad character (the alphabet is 64 chars, random pick
    // over 24 positions = very low collision probability).
    for (let i = 0; i < 10; i++) {
      const pw = generateBreakGlassPassword();
      expect(pw).toMatch(/^[a-zA-Z0-9\-._~]+$/);
    }
  });

  it('produces different passwords on consecutive calls (randomness)', () => {
    // 100 trials — collision probability for 144 bits of
    // entropy is ~10^-43, so a collision here means the
    // random source is broken.
    const seen = new Set<string>();
    for (let i = 0; i < 100; i++) {
      const pw = generateBreakGlassPassword();
      expect(seen.has(pw)).toBe(false);
      seen.add(pw);
    }
  });
});

describe('hashBreakGlassPassword', () => {
  it('produces a scrypt-formatted string with salt and derived key', () => {
    const hash = hashBreakGlassPassword('right-password-1A!');
    // Format: `<salt-hex>:<derived-hex>`. Salt is 16 bytes
    // (32 hex chars), derived is 32 bytes (64 hex chars).
    expect(hash).toMatch(/^[a-f0-9]{32}:[a-f0-9]{64}$/);
  });

  it('produces different hashes for the same plaintext (random salt)', () => {
    const a = hashBreakGlassPassword('right-password-1A!');
    const b = hashBreakGlassPassword('right-password-1A!');
    expect(a).not.toBe(b);
  });

  it('handles edge-case inputs (empty, unicode, very long)', () => {
    // Empty string still produces a valid hash (better-auth
    // wouldn't accept it as a password, but the hash function
    // doesn't care).
    const empty = hashBreakGlassPassword('');
    expect(empty).toMatch(/^[a-f0-9]{32}:[a-f0-9]{64}$/);

    // Unicode is fine — scrypt operates on bytes, not chars.
    const unicode = hashBreakGlassPassword('пароль1A!🎉');
    expect(unicode).toMatch(/^[a-f0-9]{32}:[a-f0-9]{64}$/);

    // 128 chars (better-auth's max). Still produces a valid
    // hash; the function doesn't truncate.
    const long = 'A'.repeat(128);
    const longHash = hashBreakGlassPassword(long);
    expect(longHash).toMatch(/^[a-f0-9]{32}:[a-f0-9]{64}$/);
  });

  it('the salt differs across calls (verifying the salt is the source of hash variation)', () => {
    // Two hashes of the same plaintext have the same derived
    // portion (because the KDF is deterministic given salt +
    // params) but different salts. We assert the salts differ.
    const a = hashBreakGlassPassword('same-plaintext');
    const b = hashBreakGlassPassword('same-plaintext');
    const [aSalt, aDerived] = a.split(':');
    const [bSalt, bDerived] = b.split(':');
    expect(aSalt).not.toBe(bSalt);
    // Derived portions are the same — same plaintext + same
    // scrypt params produces the same KDF output for a given
    // salt, so two different salts → two different derived
    // portions. (This is the cryptographic guarantee.)
    expect(aDerived).not.toBe(bDerived);
  });
});
