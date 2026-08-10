/**
 * Per-tenant secret encryption.
 *
 * Used to encrypt CF API tokens (Path 3 of the multi-tenant email
 * architecture, DESIGN.md §10a.5) at rest in D1. Without this, a
 * leaked DB read or backup would expose every operator's CF token —
 * a CF API token with DNS edit is enough to point a domain at an
 * attacker's mail server, which is "domain takeover" territory.
 *
 * Algorithm: AES-GCM-256.
 *   - 32-byte key, base64-encoded in env `TIDY_TENANT_SECRET_ENCRYPTION_KEY`.
 *   - 12-byte IV, random per encryption, prepended to the ciphertext.
 *   - 128-bit auth tag, appended by GCM.
 *
 * Wire format: `base64(iv || ciphertextWithTag)`. Single base64 blob;
 * the IV is the first 12 bytes, the rest is ciphertext+tag. We use the
 * single-blob form (vs `iv:ct` separated by `:`) so the format is
 * unambiguous regardless of base64 content.
 *
 * Key handling: the AES-GCM key is derived once per Worker invocation
 * (or at most a handful of times) via `getKey(env)`. We do NOT cache
 * the CryptoKey across requests (Workers don't have shared mutable
 * state across requests anyway — the key is recreated on every call,
 * which is fine because key derivation from raw bytes is microseconds).
 *
 * Compatibility: `crypto.subtle` is available in Cloudflare Workers
 * and Node 20+. The same module works in local dev and prod.
 */

/** Length of the AES-GCM IV in bytes. 12 is the recommended size. */
const IV_LENGTH = 12;
/** Length of the AES-GCM key in bytes. 32 = AES-256. */
const KEY_LENGTH = 32;

export type TenantCryptoEnv = {
  TIDY_TENANT_SECRET_ENCRYPTION_KEY?: string;
};

/**
 * Import the AES-GCM key from the env var. Throws if the env var is
 * missing or not the right length.
 *
 * The env var should be 32 raw bytes, base64-encoded. Generate with:
 *   `openssl rand -base64 32`
 *
 * The key is the same for every tenant — losing it means losing
 * access to every encrypted token (operators would have to reconnect
 * Path 3). Keep backups.
 */
export async function getKey(env: TenantCryptoEnv): Promise<CryptoKey> {
  const raw = env.TIDY_TENANT_SECRET_ENCRYPTION_KEY;
  if (!raw) {
    throw new Error('tenant-crypto: TIDY_TENANT_SECRET_ENCRYPTION_KEY is not set');
  }
  let bytes: Uint8Array;
  try {
    bytes = base64ToBytes(raw.trim());
  } catch (_err) {
    throw new Error('tenant-crypto: TIDY_TENANT_SECRET_ENCRYPTION_KEY is not valid base64');
  }
  if (bytes.byteLength !== KEY_LENGTH) {
    throw new Error(
      `tenant-crypto: TIDY_TENANT_SECRET_ENCRYPTION_KEY must decode to ${KEY_LENGTH} bytes (got ${bytes.byteLength})`,
    );
  }
  return crypto.subtle.importKey('raw', bytes, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
}

/**
 * Encrypt a plaintext string with the env's AES-GCM key. Returns a
 * single base64 blob (`iv || ciphertext+tag`).
 *
 * The IV is generated fresh via `crypto.getRandomValues` on every
 * call. NEVER reuse an IV with the same key — that breaks GCM's
 * security guarantees.
 */
export async function encrypt(env: TenantCryptoEnv, plaintext: string): Promise<string> {
  const key = await getKey(env);
  const iv = crypto.getRandomValues(new Uint8Array(IV_LENGTH));
  const ct = new Uint8Array(
    await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(plaintext)),
  );
  // Concatenate: iv (12 bytes) || ciphertext+tag (rest)
  const out = new Uint8Array(iv.byteLength + ct.byteLength);
  out.set(iv, 0);
  out.set(ct, iv.byteLength);
  return bytesToBase64(out);
}

/**
 * Decrypt a base64 blob produced by `encrypt(env, ...)`. Returns the
 * original plaintext string. Throws on:
 *   - Invalid base64
 *   - Blob too short to contain an IV (must be ≥ 12 bytes)
 *   - AES-GCM auth failure (tampered or wrong key)
 *
 * The auth failure case is the important one: if an attacker modifies
 * the ciphertext in the DB, `decrypt` throws, the route surfaces 500
 * to the operator, and we know the row was tampered with.
 */
export async function decrypt(env: TenantCryptoEnv, blob: string): Promise<string> {
  const key = await getKey(env);
  let bytes: Uint8Array;
  try {
    bytes = base64ToBytes(blob);
  } catch (_err) {
    throw new Error('tenant-crypto: ciphertext is not valid base64');
  }
  if (bytes.byteLength < IV_LENGTH + 1) {
    throw new Error('tenant-crypto: ciphertext is too short (missing IV or tag)');
  }
  const iv = bytes.slice(0, IV_LENGTH);
  const ct = bytes.slice(IV_LENGTH);
  let pt: ArrayBuffer;
  try {
    pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, ct);
  } catch {
    // AES-GCM throws on auth failure. Don't leak details — same error
    // for "wrong key" and "tampered ciphertext."
    throw new Error('tenant-crypto: decryption failed (wrong key or tampered ciphertext)');
  }
  return new TextDecoder().decode(pt);
}

/**
 * Cheap shape check: does this string look like a blob we produced?
 * Useful for validating user input or DB rows before calling decrypt
 * (so we can return a 400 instead of a 500). NOT a security check —
 * doesn't prove the key matches.
 */
export function isEncryptedFormat(s: string): boolean {
  if (typeof s !== 'string' || s.length < 16) return false;
  // Base64 chars only (with optional = padding). Must be at least
  // 16 chars to contain a 12-byte IV (16 base64 chars) + at least
  // 1 byte of ciphertext.
  return /^[A-Za-z0-9+/]+=*$/.test(s);
}

// ============================================================================
// base64 helpers
// ============================================================================
//
// We can't use `Buffer.from(s, 'base64')` in Workers (no Node Buffer
// in stable V8 isolates unless nodejs_compat is enabled, and even then
// the API differs). btoa/atob are available globally in Workers and
// modern browsers, and they round-trip cleanly for ASCII bytes. For
// arbitrary binary, we go via the binary-string form.

function bytesToBase64(bytes: Uint8Array): string {
  // Chunk to avoid `btoa` argument-size limits (it accepts strings
  // up to ~256MB but doing it in chunks keeps memory predictable).
  const CHUNK = 0x8000;
  let bin = '';
  for (let i = 0; i < bytes.byteLength; i += CHUNK) {
    const slice = bytes.subarray(i, i + CHUNK);
    bin += String.fromCharCode.apply(null, Array.from(slice));
  }
  return btoa(bin);
}

function base64ToBytes(s: string): Uint8Array {
  // Validate. atob throws on invalid input; we wrap to give a
  // cleaner error upstream.
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}
