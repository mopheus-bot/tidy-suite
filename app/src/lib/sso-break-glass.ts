/**
 * v2 M2+ H1.1 v2 (2026-08-17) — SAML SSO break-glass password generation.
 *
 * Per DB-HARDEN.md §8.3.1 (H1.1 spec — CF Access SAML SSO for org members):
 *   The break-glass rule: if CF Access is down (or the IdP is
 *   unreachable), the user falls back to better-auth's email+password.
 *   Each org member should have a password set so the break-glass
 *   path actually works.
 *
 *   Per-member auto-generation: when SAML is enabled for an org,
 *   we auto-generate a strong random password for every existing
 *   org member and email it to them ONCE. The plaintext password
 *   is never re-sent and never persisted — we hash it via the
 *   same scrypt scheme better-auth uses (`hashPassword`), and we
 *   store the hash in the `account.password` column (the same
 *   column better-auth uses for email+password credentials).
 *
 *   The user's first sign-in after SAML enable will:
 *     1. Land on the SAML IdP (via CF Access).
 *     2. After the IdP redirect, the Tidy Worker sees the
 *        `CF_Authorization` cookie and short-circuits via
 *        `cfAccessMiddleware` → `requireAuth`.
 *     3. They use Tidy normally via SAML.
 *
 *   If SAML is broken (IdP outage, CF Access outage, etc.):
 *     1. They go to /app/sign-in.
 *     2. The `CF_Authorization` cookie isn't set (CF Access
 *        didn't issue one), so `cfAccessMiddleware` passes
 *        through and `requireAuth` falls through to better-auth.
 *     3. better-auth's emailAndPassword signs them in with the
 *        break-glass password we emailed them.
 *
 *   Re-enable flow: when SAML is disabled, the existing
 *   `org_sso_config` row keeps the cert for audit history but
 *   the `sso_enabled` flag flips to false. The break-glass
 *   passwords are NOT deleted — they stay valid for future
 *   re-enables. (We don't proactively rotate them either; the
 *   user can change their password via /app/settings/security
 *   if they want.)
 *
 * Why we don't reuse the existing hashPassword (service-provider-auth):
 *   SP passwords use PBKDF2 (100k iterations, self-describing
 *   `pbkdf2$...$...$...` format). better-auth uses scrypt
 *   (its own format). Mixing the two would break
 *   `ba.api.signInEmail` because better-auth's verifier only
 *   understands scrypt. So we hash with scrypt (same as
 *   `auth-mfa.ts`'s `hashBackupCode`) to stay consistent.
 */
import { and, eq } from 'drizzle-orm';
import { scryptSync, randomBytes } from 'node:crypto';
import type { Env } from './env';
import { getDb } from '../db/client';
import * as schema from '../db/schema';
import { trySendEmail } from './email';

// -----------------------------------------------------------------------------
// Constants
// -----------------------------------------------------------------------------

/**
 * Break-glass password length. 24 chars from a 64-char alphabet
 * = ~144 bits of entropy. Overkill for a one-time emailed
 * password, but ensures it survives copy-paste + password-manager
 * paste. Better-auth's min password length is 8; we go much
 * higher because this password is auto-generated and emailed
 * in plaintext (one-time, never re-sent).
 */
export const BREAK_GLASS_PASSWORD_LENGTH = 24;

/**
 * Better-auth's password hash format: `<salt-hex>:<derived-hex>`,
 * scrypt with a 32-byte derived key (256 bits). We use the
 * OpenSSL defaults (N=16384, r=8, p=1) to match better-auth's
 * `emailAndPassword` verifier + the `auth-mfa.ts` `hashBackupCode`
 * helper (which uses the same defaults).
 *
 * IMPORTANT: this is for break-glass credentials stored in the
 * better-auth `account` table. better-auth's verify path
 * (scrypt with the same parameters) round-trips with this.
 * If you change the parameters, the existing hashes become
 * unverifiable — a migration is needed.
 *
 * The `maxmem` is set explicitly to give scrypt enough room
 * (default 32MB is fine for our params, but the explicit
 * value makes the intent visible).
 */
const SCRYPT_MAXMEM = 64 * 1024 * 1024; // 64 MB
const SCRYPT_KEY_LEN = 32; // bytes
const SCRYPT_SALT_LEN = 16; // bytes

// -----------------------------------------------------------------------------
// Password generation
// -----------------------------------------------------------------------------

/**
 * Generate a strong random break-glass password.
 *
 * 24 chars from a 64-char alphabet (a-z, A-Z, 0-9, + punctuation
 * that's URL-safe and doesn't need escaping in emails). The
 * result is plain text — only ever returned to the caller that
 * just generated it, and only ever emailed once.
 */
export function generateBreakGlassPassword(): string {
  // 64-char alphabet: a-z, A-Z, 0-9, -._~ (RFC 3986 unreserved
  // + the URL-safe symbols that don't need email escaping).
  const alphabet =
    'abcdefghijklmnopqrstuvwxyz' +
    'ABCDEFGHIJKLMNOPQRSTUVWXYZ' +
    '0123456789' +
    '-._~';
  const bytes = randomBytes(BREAK_GLASS_PASSWORD_LENGTH);
  let out = '';
  for (let i = 0; i < BREAK_GLASS_PASSWORD_LENGTH; i++) {
    out += alphabet[bytes[i]! % alphabet.length];
  }
  return out;
}

/**
 * Hash a break-glass password with scrypt. Mirrors the format
 * better-auth uses for the `account.password` column.
 *
 * Output format: `<saltHex>:<derivedHex>`. The salt is random
 * per password (two users with the same plaintext have different
 * hashes). The derived key is 32 bytes (256 bits).
 */
export function hashBreakGlassPassword(plaintext: string): string {
  const salt = randomBytes(SCRYPT_SALT_LEN);
  // Use the OpenSSL default scrypt params (N=16384, r=8, p=1)
  // — same as better-auth's password verifier + the team's
  // other scrypt helpers (`auth-mfa.ts` `hashBackupCode`).
  const derived = scryptSync(plaintext, salt, SCRYPT_KEY_LEN, {
    maxmem: SCRYPT_MAXMEM,
  });
  return `${salt.toString('hex')}:${derived.toString('hex')}`;
}

// -----------------------------------------------------------------------------
// DB helpers
// -----------------------------------------------------------------------------

/**
 * Set the break-glass password for a single user. Upserts the
 * `account` row with `providerId = 'credential'` + the hashed
 * password. If a `credential` row already exists for this
 * user, updates it in place (so re-runs of the break-glass
 * generator overwrite the previous password).
 *
 * Returns true if the row was written.
 */
export async function setBreakGlassPassword(
  env: Env,
  userId: string,
  hashed: string
): Promise<boolean> {
  const db = getDb(env.DB);
  // Look up the user's existing `credential` account row. The
  // better-auth convention is providerId='credential' with
  // accountId=userId (the credential is "owned" by the user).
  const existing = await db
    .select({ id: schema.account.id })
    .from(schema.account)
    .where(
      and(
        eq(schema.account.userId, userId),
        eq(schema.account.providerId, 'credential')
      )
    )
    .limit(1);

  const now = new Date();
  if (existing.length > 0) {
    await db
      .update(schema.account)
      .set({ password: hashed, updatedAt: now })
      .where(eq(schema.account.id, existing[0]!.id));
    return true;
  }
  // No existing credential row — insert a new one.
  //
  // /* @allow-raw */ — the `account` table is USER-scoped, not
  // org-scoped (the scope column is `userId`, not `orgId`). The
  // break-glass generator sets a credential for a user, not an
  // org. The user's memberships in multiple orgs are tracked
  // separately on the `members` table; the `account` row
  // belongs to the user, not to any one org. The CI guard's
  // org-scoping rule doesn't apply here.
  /* @allow-raw */
  await db.insert(schema.account).values({
    id: generateAccountId(),
    accountId: userId, // better-auth convention
    providerId: 'credential',
    userId,
    password: hashed,
    createdAt: now,
    updatedAt: now,
  });
  return true;
}

function generateAccountId(): string {
  return crypto.randomUUID().replace(/-/g, '');
}

/**
 * Generate + set break-glass passwords for every member of an
 * org. The plaintext is returned as a per-user map so the
 * caller can email each user their own password. The map is
 * NEVER persisted.
 *
 * Members who don't have a `user.email` yet (e.g. orphan rows)
 * are skipped — they can't receive the email anyway.
 *
 * Per §8.3.1 spec: each existing org member gets a password.
 * Returns the list of user IDs that were processed.
 */
export async function generateBreakGlassForOrgMembers(
  env: Env,
  orgId: string
): Promise<
  Array<{
    userId: string;
    email: string;
    name: string | null;
    password: string;
  }>
> {
  const db = getDb(env.DB);
  // 1) Pull every member + their user row for the org.
  const memberRows = await db
    .select({
      userId: schema.members.userId,
      email: schema.user.email,
      name: schema.user.name,
    })
    .from(schema.members)
    .innerJoin(schema.user, eq(schema.user.id, schema.members.userId))
    .where(eq(schema.members.orgId, orgId));

  const results: Array<{
    userId: string;
    email: string;
    name: string | null;
    password: string;
  }> = [];

  for (const m of memberRows) {
    if (!m.email) continue;
    const password = generateBreakGlassPassword();
    const hashed = hashBreakGlassPassword(password);
    await setBreakGlassPassword(env, m.userId, hashed);
    results.push({
      userId: m.userId,
      email: m.email,
      name: m.name,
      password,
    });
  }

  return results;
}

/**
 * Best-effort: send the break-glass email to a single user.
 * Logs and returns null on send failure (mirrors `trySendEmail`).
 *
 * The email subject + body are minimal — the user is in the
 * middle of a SAML rollout and needs the password in 5
 * seconds, not a brand-driven 600-word essay.
 */
export async function sendBreakGlassEmail(
  env: Env,
  args: {
    to: string;
    firstName: string;
    orgName: string;
    password: string;
  }
): Promise<boolean> {
  const subject = `Your Tidy sign-in password for ${args.orgName}`;
  const text = [
    `Hi ${args.firstName},`,
    ``,
    `Your organization ${args.orgName} just enabled single sign-on (SSO) with Tidy. From now on, you'll usually sign in to Tidy through your company's identity provider.`,
    ``,
    `As a backup, here's a one-time password for the rare case SSO is unavailable:`,
    ``,
    `    ${args.password}`,
    ``,
    `Save this in a password manager. We won't send it again. You can sign in with this password at https://tidyhq.app/app/sign-in if SSO is down.`,
    ``,
    `— Tidy`,
  ].join('\n');
  const html = `<!doctype html>
<html><body style="font-family:Inter,-apple-system,Segoe UI,sans-serif;max-width:560px;margin:0 auto;padding:24px;color:#241538;line-height:1.5;">
  <h1 style="font-family:'Fraunces',Georgia,serif;font-weight:500;font-size:24px;margin:0 0 16px;">Your Tidy sign-in password</h1>
  <p>Hi ${escapeHtml(args.firstName)},</p>
  <p>Your organization <strong>${escapeHtml(args.orgName)}</strong> just enabled single sign-on (SSO) with Tidy. From now on, you'll usually sign in to Tidy through your company's identity provider.</p>
  <p>As a backup, here's a one-time password for the rare case SSO is unavailable:</p>
  <pre style="background:#f5efe6;padding:14px 16px;border-radius:8px;font-family:ui-monospace,Menlo,monospace;font-size:15px;word-break:break-all;">${escapeHtml(args.password)}</pre>
  <p><strong>Save this in a password manager.</strong> We won't send it again. You can sign in with this password at <a href="https://tidyhq.app/app/sign-in">tidyhq.app/app/sign-in</a> if SSO is down.</p>
  <p style="margin-top:32px;color:#7a6c8b;font-size:13px;">— Tidy</p>
</body></html>`;

  const result = await trySendEmail(env, {
    to: args.to,
    subject,
    html,
    text,
    tags: [
      { name: 'type', value: 'sso_break_glass' },
      { name: 'org', value: args.orgName },
    ],
  });
  return result !== null;
}

// -----------------------------------------------------------------------------
// Internal helpers
// -----------------------------------------------------------------------------

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
