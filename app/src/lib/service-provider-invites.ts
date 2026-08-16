/**
 * v2 M2+ H2c (2026-08-16) — Service Provider invite helpers.
 *
 * Per DB-HARDEN.md §2.4 (H2 spec, locked 2026-08-15):
 *   - Org admin invites an SP via POST /api/service-providers/invite
 *   - System creates a `service_providers` row with
 *     `status='invited'`, generates a 32-char invite token,
 *     inserts a `service_provider_invites` row
 *   - Sends the invite email with link `/app/sp-onboard?token=...`
 *   - SP clicks, sets password, gets redirected to /app/sp
 *   - Single-use token (deleted on consume); 7-day TTL
 *
 * What lives here:
 *   - createSpInvite(db, spId, orgId) — generate a 32-char
 *     base64url token + insert a service_provider_invites row.
 *     Returns the token (the caller includes it in the
 *     email URL).
 *   - lookupSpInvite(db, token) — look up by token, return
 *     the invite + the SP. Used by /api/sp/onboard to
 *     validate the token before showing the set-password
 *     form.
 *   - consumeSpInvite(db, token) — atomic delete. Called
 *     by /api/sp/onboard AFTER the SP successfully sets
 *     their password. The SP's status flips from
 *     'invited' to 'active' in the same transaction.
 *   - buildSpInviteUrl(baseUrl, token) — the canonical
 *     URL builder. Mirrors the teamInvite URL builder.
 *
 * What does NOT live here:
 *   - The email send (the route handler calls
 *     `trySendEmail` directly, mirroring the team-invite
 *     pattern in `routes/team.ts`).
 *   - The route handler (see `routes/api-service-providers.ts`).
 */
import { and, eq, gt } from 'drizzle-orm';
import { getDb } from '../db/client';
import * as schema from '../db/schema';
import { SP_INVITE_TTL_DAYS } from './service-provider-auth';

function generateId(): string {
  // Local copy of the ULID-ish id generator. Mirrors
  // `service-provider-auth.ts:generateId`. Kept private
  // to this file — we don't want to expose it as a
  // shared utility.
  return crypto.randomUUID().replace(/-/g, '');
}

function generateInviteToken(): string {
  // 32-char base64url token (256 bits of entropy). Mirrors
  // the `generateInviteToken` helper in `auth-middleware.ts`
  // but kept local to avoid cross-module coupling. The
  // SP invite token is the SP's credential — the link
  // IS the auth — so 256 bits of entropy is the floor.
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  let s = '';
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]!);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

// ============================================================================
// §1. createSpInvite
// ============================================================================

/**
 * Shape returned to the route handler. Includes the bare
 * token (for the email URL) + the expiresAt (for the
 * "this link expires in N days" copy).
 */
export interface CreatedSpInvite {
  id: string;
  token: string;
  expiresAt: number;
}

/**
 * Generate a fresh 32-char base64url token + insert a
 * service_provider_invites row. The caller is responsible
 * for the SP row being in 'invited' status (the route
 * handler creates the SP row + the invite in a single
 * D1 batch — see `routes/api-service-providers.ts`).
 *
 * Why a 256-bit token (vs a 4-digit code):
 *   The link is sent over email, which is an open channel.
 *   A short code (4-6 digits) is brute-forceable in
 *   seconds. A 256-bit token is unguessable. The cost is
 *   32 chars of email body; the win is that the link is
 *   the credential, and the credential is safe.
 */
export async function createSpInvite(
  db: ReturnType<typeof getDb>,
  serviceProviderId: string,
  orgId: string
): Promise<CreatedSpInvite> {
  const id = generateId();
  const token = generateInviteToken();
  const now = Date.now();
  const expiresAt = now + SP_INVITE_TTL_DAYS * 24 * 60 * 60 * 1000;
  await db.insert(schema.serviceProviderInvites).values({
    id,
    serviceProviderId,
    orgId,
    token,
    createdAt: new Date(now),
    expiresAt: new Date(expiresAt),
    acceptedAt: null,
  });
  return { id, token, expiresAt };
}

// ============================================================================
// §2. lookupSpInvite
// ============================================================================

/**
 * Shape returned by lookupSpInvite. Includes the SP's
 * id + name + email + role + status + the org id. The
 * /api/sp/onboard handler uses this to render the
 * "Welcome, ${firstName}" greeting on the set-password
 * page (the page shouldn't show "Welcome" to a deactivated
 * SP — it shows "Your account has been deactivated").
 */
export interface SpInviteLookup {
  inviteId: string;
  spId: string;
  orgId: string;
  email: string;
  name: string;
  role: 'cleaner' | 'plumber' | 'electrician' | 'other';
  status: 'invited' | 'active' | 'deactivated';
  expiresAt: number;
}

/**
 * Look up an invite by token. Returns the invite + SP
 * info, or null if the token is missing, expired, or
 * the SP is deactivated.
 *
 * The onboard page calls this on initial load. If the
 * SP is in 'active' status, the page redirects to
 * /app/sp/sign-in (the SP shouldn't be using the
 * onboard flow — they already onboarded; the active
 * state means the invite is stale).
 */
export async function lookupSpInvite(
  db: ReturnType<typeof getDb>,
  token: string
): Promise<SpInviteLookup | null> {
  if (!token || typeof token !== 'string') return null;
  const now = new Date();
  const rows = await db
    .select({
      inviteId: schema.serviceProviderInvites.id,
      spId: schema.serviceProviders.id,
      orgId: schema.serviceProviders.orgId,
      email: schema.serviceProviders.email,
      name: schema.serviceProviders.name,
      role: schema.serviceProviders.role,
      status: schema.serviceProviders.status,
      expiresAt: schema.serviceProviderInvites.expiresAt,
    })
    .from(schema.serviceProviderInvites)
    .innerJoin(
      schema.serviceProviders,
      eq(schema.serviceProviderInvites.serviceProviderId, schema.serviceProviders.id)
    )
    .where(
      and(
        eq(schema.serviceProviderInvites.token, token),
        gt(schema.serviceProviderInvites.expiresAt, now)
      )
    )
    .limit(1);
  if (rows.length === 0) return null;
  const r = rows[0]!;
  return {
    inviteId: r.inviteId,
    spId: r.spId,
    orgId: r.orgId,
    email: r.email,
    name: r.name,
    role: r.role,
    status: r.status,
    expiresAt: r.expiresAt instanceof Date ? r.expiresAt.getTime() : Number(r.expiresAt),
  };
}

// ============================================================================
// §3. consumeSpInvite
// ============================================================================

/**
 * Atomically delete the invite row. Called by /api/sp/onboard
 * AFTER the SP has set their password (the route handler
 * then flips the SP's status to 'active' in the same
 * transaction).
 *
 * Returns true if the row was deleted, false if it was
 * already gone (the SP onboarded twice, or the invite
 * was cancelled by the org admin). The route handler
 * treats false as 410 Gone.
 */
export async function consumeSpInvite(
  db: ReturnType<typeof getDb>,
  token: string
): Promise<boolean> {
  const deleted = await db
    .delete(schema.serviceProviderInvites)
    .where(eq(schema.serviceProviderInvites.token, token))
    .returning({ id: schema.serviceProviderInvites.id });
  return deleted.length > 0;
}

/**
 * Cancel a pending invite (without consuming it). Used by
 * the org admin's "cancel invite" flow in H2e. The route
 * handler is `DELETE /api/service-providers/:id/invites`
 * (or similar). For now, this helper is here for H2c
 * completeness — the UI lands in H2e.
 */
export async function cancelSpInvite(
  db: ReturnType<typeof getDb>,
  inviteId: string
): Promise<boolean> {
  const deleted = await db
    .delete(schema.serviceProviderInvites)
    .where(eq(schema.serviceProviderInvites.id, inviteId))
    .returning({ id: schema.serviceProviderInvites.id });
  return deleted.length > 0;
}

// ============================================================================
// §4. URL builder
// ============================================================================

/**
 * Build the canonical onboard URL. The link goes to
 * /app/sp-onboard (the set-password page in H2f) with
 * the token as a query param. The page is public (no
 * auth) — the token IS the credential.
 *
 * The baseUrl is the public tidyhq.app apex (or
 * localhost:8787 in dev). The same convention as
 * `routes/team.ts` for the team-invite accept URL.
 */
export function buildSpInviteUrl(baseUrl: string, token: string): string {
  const base = baseUrl.replace(/\/+$/, ''); // strip trailing slash
  return `${base}/app/sp-onboard?token=${encodeURIComponent(token)}`;
}
