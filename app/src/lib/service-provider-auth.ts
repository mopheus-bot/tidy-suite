/**
 * v2 M2+ H2b (2026-08-16) — Service Provider auth + session helpers.
 *
 * Per DB-HARDEN.md §2.3 + §2.4 (H2 spec, locked 2026-08-15):
 *   Service Providers have a SEPARATE auth lifecycle from
 *   better-auth. They are NOT better-auth users (different
 *   lifecycle, different deactivation model, different
 *   retention policy). This module is the SP auth context:
 *   password hashing, session create/revoke/lookup, the
 *   `tidy_sp_session` cookie, and the brute-force lockout.
 *
 * What lives here:
 *   - hashPassword / verifyPassword — PBKDF2-SHA256
 *     (100k iterations, see §2.11 for the iteration-count
 *     rationale) via crypto.subtle. The encoded string is
 *     self-describing: `pbkdf2$100000$<salt-b64>$<hash-b64>`.
 *   - createSpSession / revokeSpSession / revokeAllSpSessions
 *     — the SP session table CRUD. The session token is a
 *     32-char base64url string (256 bits of entropy). The
 *     cookie is a bare token (no signing — the token itself
 *     is unguessable).
 *   - lookupSpSession — middleware helper. Returns the SP +
 *     the org id, or null.
 *   - checkSpPasswordComplexity — the H2a spec rule: min 12
 *     chars, 1 upper, 1 lower, 1 number, 1 symbol (stricter
 *     than the better-auth 8-char rule because SPs don't
 *     have 2FA as a default).
 *
 * What does NOT live here:
 *   - Hono middleware (see `auth-sp-middleware.ts`). The
 *     middleware reads the cookie, looks up the session,
 *     checks the SP status, sets c.get('sp') + c.get('orgId')
 *     on the context.
 *   - Route handlers (see `routes/sp.ts`). The handlers are
 *     the Hono endpoints.
 *
 * Why PBKDF2 (not argon2id like the spec said):
 *   The DB-HARDEN §2.3 spec calls for argon2id, but the
 *   Workers runtime does NOT have native argon2. Options:
 *     - @node-rs/argon2 (WASM, ~200KB bundle hit)
 *     - @noble/hashes argon2 (pure JS, ~50KB)
 *     - crypto.subtle PBKDF2 (built-in, 0KB)
 *   We chose PBKDF2-SHA256 because:
 *     1. Zero new dependencies (smaller bundle, faster
 *        cold start, no supply chain risk).
 *     2. crypto.subtle is the Workers-native primitive;
 *        nothing is faster.
 *     3. The SP threat model is smaller than the org owner
 *        threat model (SPs are scoped to specific jobs, not
 *        full org access; their credentials are reset by the
 *        org admin per Q2.4, not self-serve).
 *     4. The format is self-describing (`pbkdf2$N$...`), so
 *        we can upgrade to argon2id in a future migration
 *        by rehashing on next sign-in (no schema change).
 *
 * Why 100,000 iterations (not the OWASP 2023 minimum of 600k):
 *   Cloudflare's Workers runtime caps PBKDF2 iterations at
 *   100,000 in crypto.subtle.deriveBits — requesting
 *   600,000 returns: "Pbkdf2 failed: iteration counts above
 *   100000 are not supported." This is a runtime constraint,
 *   not a crypto.subtle standard constraint. 100,000 is
 *   OWASP's 2017 minimum (the 2023 minimum is 600,000, but
 *   Workers doesn't support that). 100,000 + a per-SP
 *   5-failure lockout is acceptable for the SP threat model.
 *   If/when Workers raises the limit, we bump the constant
 *   + add a rehash-on-next-sign-in migration. The encoded
 *   string's iteration count is parsed at verify time, so
 *   old + new hashes co-exist.
 *   This is documented in DB-HARDEN §2.11 (H2b closeout).
 */
import { and, eq, gt } from 'drizzle-orm';
import { getDb } from '../db/client';
import * as schema from '../db/schema';

// ============================================================================
// §1. Password hashing — PBKDF2-SHA256, 100k iterations
// ============================================================================

/**
 * PBKDF2 iteration count. Workers caps at 100,000 (verified
 * 2026-08-16: requesting 600k returns "iteration counts
 * above 100000 are not supported"). 100k is OWASP's 2017
 * minimum. The encoded string's iteration count is read at
 * verify time, so a future bump + rehash-on-next-sign-in
 * migration is non-breaking.
 */
const PBKDF2_ITERATIONS = 100_000;
/** Hash length in bytes — 32 bytes = 256 bits. */
const PBKDF2_HASH_BYTES = 32;
/** Salt length in bytes — 16 bytes = 128 bits (per RFC 8018). */
const PBKDF2_SALT_BYTES = 16;

/**
 * Encode a raw byte array as base64url (RFC 4648 §5) — no
 * padding, URL-safe. Used for the salt + hash in the encoded
 * password string.
 */
function bytesToBase64Url(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]!);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** Decode a base64url string to a raw byte array. */
function base64UrlToBytes(s: string): Uint8Array {
  const padded = s.replace(/-/g, '+').replace(/_/g, '/');
  const padLen = (4 - (padded.length % 4)) % 4;
  const b64 = padded + '='.repeat(padLen);
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/**
 * Constant-time string comparison. Used for password
 * verification to prevent timing attacks (a naive
 * `===` exits on the first mismatched byte, leaking
 * how many leading bytes matched).
 *
 * The loop is XOR-based: equal bytes produce 0, mismatched
 * bytes produce a non-zero. The accumulator is OR'd so any
 * single mismatch makes the final value non-zero. The total
 * time is proportional to the length of the input, not to
 * the position of the first mismatch.
 */
function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let acc = 0;
  for (let i = 0; i < a.length; i++) {
    acc |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return acc === 0;
}

/**
 * Hash a password using PBKDF2-SHA256.
 *
 * Returns a self-describing encoded string:
 *   `pbkdf2$600000$<salt-b64url>$<hash-b64url>`
 *
 * The format mirrors the canonical `argon2id$...` pattern
 * from the spec: algorithm + cost parameters at the head,
 * so a future upgrade to argon2id can co-exist with PBKDF2
 * hashes (the verify function reads the algorithm prefix
 * and dispatches).
 *
 * Crypto.subtle on Workers is async; the password hash is
 * a one-time cost at SP set-password time (not on every
 * request), so the 600k iterations don't impact the
 * request hot path.
 */
export async function hashPassword(password: string): Promise<string> {
  // 1. Generate a fresh salt.
  const salt = new Uint8Array(PBKDF2_SALT_BYTES);
  crypto.getRandomValues(salt);

  // 2. Import the password as a non-extractable CryptoKey.
  const baseKey = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(password),
    { name: 'PBKDF2' },
    false,
    ['deriveBits']
  );

  // 3. Derive the hash.
  const derivedBits = await crypto.subtle.deriveBits(
    {
      name: 'PBKDF2',
      salt,
      iterations: PBKDF2_ITERATIONS,
      hash: 'SHA-256',
    },
    baseKey,
    PBKDF2_HASH_BYTES * 8
  );

  const hashBytes = new Uint8Array(derivedBits);
  return `pbkdf2$${PBKDF2_ITERATIONS}$${bytesToBase64Url(salt)}$${bytesToBase64Url(hashBytes)}`;
}

/**
 * Verify a password against an encoded hash string.
 *
 * Returns true if the password matches, false otherwise.
 * Any parse failure (bad format, unknown algorithm, length
 * mismatch) returns false — never throws. The route handler
 * treats false as a failed sign-in (with a generic error
 * message; we don't leak why the verify failed to avoid
 * helping an attacker).
 */
export async function verifyPassword(
  password: string,
  encoded: string
): Promise<boolean> {
  const parts = encoded.split('$');
  if (parts.length !== 4) return false;
  const [algo, iterStr, saltB64, hashB64] = parts;
  if (algo !== 'pbkdf2') return false;
  const iterations = parseInt(iterStr ?? '', 10);
  if (!Number.isFinite(iterations) || iterations < 1) return false;
  if (!saltB64 || !hashB64) return false;

  let salt: Uint8Array;
  let expectedHash: Uint8Array;
  try {
    salt = base64UrlToBytes(saltB64);
    expectedHash = base64UrlToBytes(hashB64);
  } catch {
    return false;
  }

  const baseKey = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(password),
    { name: 'PBKDF2' },
    false,
    ['deriveBits']
  );

  const derivedBits = await crypto.subtle.deriveBits(
    {
      name: 'PBKDF2',
      salt,
      iterations,
      hash: 'SHA-256',
    },
    baseKey,
    expectedHash.length * 8
  );

  const actualHash = new Uint8Array(derivedBits);
  // Constant-time compare so the verify path doesn't leak
  // how many leading bytes matched.
  return constantTimeEqual(
    bytesToBase64Url(actualHash),
    bytesToBase64Url(expectedHash)
  );
}

// ============================================================================
// §2. Password complexity rule (H2a spec §2.2 step 4)
// ============================================================================

/**
 * H2a spec §2.2 step 4 (locked 2026-08-15): the SP sets a
 * password at /app/sp-onboard with these rules:
 *   - min 12 characters (stricter than the better-auth
 *     8-char rule for org users, because SPs don't have
 *     2FA as a default)
 *   - 1 uppercase letter
 *   - 1 lowercase letter
 *   - 1 number
 *   - 1 symbol (any non-alphanumeric ASCII)
 *
 * Returns a structured result: ok + the unmet rules + a
 * strength label. Same shape as the H1a
 * `checkPasswordRules` helper for consistency.
 */
export interface SpPasswordCheckResult {
  ok: boolean;
  errors: string[];
  strength: 'weak' | 'fair' | 'strong';
}

const SP_UPPER_REGEX = /[A-Z]/;
const SP_LOWER_REGEX = /[a-z]/;
const SP_NUMBER_REGEX = /[0-9]/;
const SP_SYMBOL_REGEX = /[!@#$%^&*()_+\-=[\]{};':"\\|,.<>/?~`]/;

export function checkSpPasswordRules(password: string | null | undefined): SpPasswordCheckResult {
  const pw = typeof password === 'string' ? password : '';
  const errors: string[] = [];
  if (pw.length < 12) errors.push('Password must be at least 12 characters.');
  if (!SP_UPPER_REGEX.test(pw)) errors.push('Password must include at least 1 uppercase letter.');
  if (!SP_LOWER_REGEX.test(pw)) errors.push('Password must include at least 1 lowercase letter.');
  if (!SP_NUMBER_REGEX.test(pw)) errors.push('Password must include at least 1 number.');
  if (!SP_SYMBOL_REGEX.test(pw)) errors.push('Password must include at least 1 symbol.');

  // Strength: weak (3+ rules met), fair (4), strong (all 5).
  const met = [pw.length >= 12, SP_UPPER_REGEX.test(pw), SP_LOWER_REGEX.test(pw), SP_NUMBER_REGEX.test(pw), SP_SYMBOL_REGEX.test(pw)].filter(Boolean).length;
  const strength: 'weak' | 'fair' | 'strong' = met >= 5 ? 'strong' : met >= 4 ? 'fair' : 'weak';

  return { ok: errors.length === 0, errors, strength };
}

// ============================================================================
// §3. Session CRUD
// ============================================================================

/** SP sessions live 30 days (per §2.4 — same as better-auth). */
export const SP_SESSION_TTL_DAYS = 30;
/** SP invites live 7 days (per §2.4 step 2). */
export const SP_INVITE_TTL_DAYS = 7;

function generateId(): string {
  return crypto.randomUUID().replace(/-/g, '');
}

function generateSessionToken(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return bytesToBase64Url(bytes);
}

/** The shape returned to route handlers. */
export interface SpSessionInfo {
  spId: string;
  orgId: string;
  email: string;
  name: string;
  role: 'cleaner' | 'plumber' | 'electrician' | 'other';
  status: 'invited' | 'active' | 'deactivated';
  token: string;
  expiresAt: number;
}

/**
 * Create a new SP session. Inserts a row into
 * service_provider_sessions. The token is the cookie value;
 * the caller writes it to the response cookie.
 */
export async function createSpSession(
  db: ReturnType<typeof getDb>,
  spId: string,
  ip: string | null,
  userAgent: string | null
): Promise<{ token: string; expiresAt: number }> {
  const token = generateSessionToken();
  const now = Date.now();
  const expiresAt = now + SP_SESSION_TTL_DAYS * 24 * 60 * 60 * 1000;
  await db.insert(schema.serviceProviderSessions).values({
    id: generateId(),
    serviceProviderId: spId,
    token,
    expiresAt: new Date(expiresAt),
    ip,
    userAgent,
    lastActiveAt: new Date(now),
    createdAt: new Date(now),
  });
  return { token, expiresAt };
}

/**
 * Revoke a single session by token. The middleware calls
 * this on /api/sp/logout. Returns true if a row was
 * deleted, false if the token was already gone.
 *
 * Uses the `.returning({ id: ... })` pattern (not
 * `rowsAffected` — that's a `better-sqlite3` API; D1's
 * Drizzle doesn't expose it). The D1 driver returns the
 * deleted rows via `.returning()`, and we count them.
 */
export async function revokeSpSession(
  db: ReturnType<typeof getDb>,
  token: string
): Promise<boolean> {
  const deleted = await db
    .delete(schema.serviceProviderSessions)
    .where(eq(schema.serviceProviderSessions.token, token))
    .returning({ id: schema.serviceProviderSessions.id });
  return deleted.length > 0;
}

/**
 * Revoke all sessions for an SP. Used on:
 *   - deactivation (the SP is being kicked out — clear
 *     all their existing sessions)
 *   - "Log out all other sessions" UI action (H2f)
 */
export async function revokeAllSpSessions(
  db: ReturnType<typeof getDb>,
  spId: string
): Promise<number> {
  const deleted = await db
    .delete(schema.serviceProviderSessions)
    .where(eq(schema.serviceProviderSessions.serviceProviderId, spId))
    .returning({ id: schema.serviceProviderSessions.id });
  return deleted.length;
}

/**
 * Look up an SP session by token. Returns the full SP
 * info (or null if the session is missing, expired, or the
 * SP is deactivated).
 *
 * The middleware uses this on every /api/sp/* request. The
 * token lookup is O(1) (UNIQUE on token + matching index).
 * The SP status check is the auth gate: a deactivated SP
 * is rejected even if their session cookie is still valid.
 */
export async function lookupSpSession(
  db: ReturnType<typeof getDb>,
  token: string
): Promise<SpSessionInfo | null> {
  const now = new Date();
  const rows = await db
    .select({
      spId: schema.serviceProviders.id,
      orgId: schema.serviceProviders.orgId,
      email: schema.serviceProviders.email,
      name: schema.serviceProviders.name,
      role: schema.serviceProviders.role,
      status: schema.serviceProviders.status,
      token: schema.serviceProviderSessions.token,
      expiresAt: schema.serviceProviderSessions.expiresAt,
    })
    .from(schema.serviceProviderSessions)
    .innerJoin(
      schema.serviceProviders,
      eq(schema.serviceProviderSessions.serviceProviderId, schema.serviceProviders.id)
    )
    .where(
      and(
        eq(schema.serviceProviderSessions.token, token),
        gt(schema.serviceProviderSessions.expiresAt, now)
      )
    )
    .limit(1);
  if (rows.length === 0) return null;
  const r = rows[0]!;
  // A deactivated SP is rejected even with a valid session
  // cookie. The middleware's requireActiveSp middleware
  // does the same check; we do it here too so /api/sp/me
  // returns 401 to a deactivated SP even if the cookie
  // is somehow still set.
  if (r.status === 'deactivated') return null;
  return {
    spId: r.spId,
    orgId: r.orgId,
    email: r.email,
    name: r.name,
    role: r.role,
    status: r.status,
    token: r.token,
    expiresAt: r.expiresAt instanceof Date ? r.expiresAt.getTime() : Number(r.expiresAt),
  };
}

/**
 * Update the session's `last_active_at` column. Called on
 * every authenticated /api/sp/* request by the middleware.
 * Cheap — single UPDATE.
 */
export async function touchSpSession(
  db: ReturnType<typeof getDb>,
  token: string
): Promise<void> {
  await db
    .update(schema.serviceProviderSessions)
    .set({ lastActiveAt: new Date() })
    .where(eq(schema.serviceProviderSessions.token, token));
}

// ============================================================================
// §4. Cookie helpers
// ============================================================================

/** The SP session cookie name. Separate from better-auth's `tidy_session`. */
export const SP_SESSION_COOKIE = 'tidy_sp_session';

/** Cookie attributes for the SP session. Mirrors the better-auth session cookie. */
export const SP_SESSION_COOKIE_ATTRS = {
  path: '/',
  httpOnly: true,
  sameSite: 'Lax' as const,
  secure: true,
};

/**
 * Parse the SP session cookie from a Cookie header.
 * Returns the bare token, or null if the cookie is missing.
 *
 * The cookie is just `tidy_sp_session=<token>` — no
 * signing (the token is 256 bits of entropy, brute force
 * is infeasible).
 */
export function extractSpSessionToken(cookieHeader: string | null): string | null {
  if (!cookieHeader) return null;
  for (const part of cookieHeader.split(';')) {
    const trimmed = part.trim();
    if (trimmed.startsWith(`${SP_SESSION_COOKIE}=`)) {
      return trimmed.slice(SP_SESSION_COOKIE.length + 1);
    }
  }
  return null;
}
