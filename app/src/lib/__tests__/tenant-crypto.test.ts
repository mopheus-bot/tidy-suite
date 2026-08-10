/**
 * Tests for the per-tenant secret encryption (Path 3, DESIGN.md §10a.5).
 *
 * We use the real `crypto.subtle` (no mocking) because the whole point
 * of this module is the AES-GCM math. The dev key in .dev.vars is
 * stable, so tests are deterministic — encrypt then decrypt gives
 * back the plaintext, and tampered ciphertext throws.
 */
import { describe, it, expect } from 'vitest';
import { encrypt, decrypt, isEncryptedFormat, getKey } from '../tenant-crypto';

const ENV = {
  TIDY_TENANT_SECRET_ENCRYPTION_KEY: 'AQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQE==',
};

describe('tenant-crypto / encrypt + decrypt', () => {
  it('round-trips a short token', async () => {
    const ct = await encrypt(ENV, 'cfut_test000000000000000000000000000000000000000000000000000000');
    const pt = await decrypt(ENV, ct);
    expect(pt).toBe('cfut_test000000000000000000000000000000000000000000000000000000');
  });

  it('round-trips a long token (multi-block)', async () => {
    const long = 'a'.repeat(2000);
    const ct = await encrypt(ENV, long);
    const pt = await decrypt(ENV, ct);
    expect(pt).toBe(long);
  });

  it('round-trips unicode + emoji', async () => {
    const s = 'Tidy ✓ résumé 日本語 🎉';
    const ct = await encrypt(ENV, s);
    expect(await decrypt(ENV, ct)).toBe(s);
  });

  it('produces different ciphertext for the same plaintext (random IV)', async () => {
    const a = await encrypt(ENV, 'same');
    const b = await encrypt(ENV, 'same');
    expect(a).not.toBe(b);
    // But both decrypt to the same plaintext.
    expect(await decrypt(ENV, a)).toBe('same');
    expect(await decrypt(ENV, b)).toBe('same');
  });

  it('rejects tampered ciphertext (AES-GCM auth failure)', async () => {
    const ct = await encrypt(ENV, 'secret');
    // Flip a bit in the middle of the blob (not the IV — the auth
    // tag is at the end, so flipping middle bytes still trips it).
    const buf = Uint8Array.from(atob(ct), (c) => c.charCodeAt(0));
    buf[buf.length - 5]! ^= 0x01;
    const tampered = btoa(String.fromCharCode(...buf));
    await expect(decrypt(ENV, tampered)).rejects.toThrow(/decryption failed/);
  });

  it('rejects too-short ciphertext (no IV)', async () => {
    // 5 bytes of garbage — less than 12 (IV) + 1 (tag).
    const bad = btoa('short');
    await expect(decrypt(ENV, bad)).rejects.toThrow(/too short/);
  });

  it('rejects invalid base64', async () => {
    await expect(decrypt(ENV, '!!!not-base64!!!')).rejects.toThrow();
  });

  it('rejects wrong key', async () => {
    const ct = await encrypt(ENV, 'secret');
    const wrong = { TIDY_TENANT_SECRET_ENCRYPTION_KEY: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=' };
    await expect(decrypt(wrong, ct)).rejects.toThrow(/decryption failed/);
  });
});

describe('tenant-crypto / getKey', () => {
  it('throws when env var is missing', async () => {
    await expect(getKey({})).rejects.toThrow(/not set/);
  });

  it('throws when env var is wrong length', async () => {
    // 16 bytes instead of 32
    await expect(getKey({ TIDY_TENANT_SECRET_ENCRYPTION_KEY: 'AAAAAAAAAAAAAAAAAAAAAA==' })).rejects.toThrow(/32 bytes/);
  });

  it('throws when env var is not valid base64', async () => {
    await expect(getKey({ TIDY_TENANT_SECRET_ENCRYPTION_KEY: '!!!' })).rejects.toThrow(/not valid base64/);
  });

  it('returns a CryptoKey when the env var is valid', async () => {
    const key = await getKey(ENV);
    expect(key).toBeDefined();
    expect(key.type).toBe('secret');
  });
});

describe('tenant-crypto / isEncryptedFormat', () => {
  it('accepts a real encrypted blob', async () => {
    const ct = await encrypt(ENV, 'x');
    expect(isEncryptedFormat(ct)).toBe(true);
  });

  it('rejects empty / short strings', () => {
    expect(isEncryptedFormat('')).toBe(false);
    expect(isEncryptedFormat('abc')).toBe(false);
  });

  it('rejects non-base64 input', () => {
    expect(isEncryptedFormat('!!!not-base64!!!')).toBe(false);
  });

  it('rejects non-string input', () => {
    expect(isEncryptedFormat(null as unknown as string)).toBe(false);
    expect(isEncryptedFormat(undefined as unknown as string)).toBe(false);
    expect(isEncryptedFormat(42 as unknown as string)).toBe(false);
  });
});
