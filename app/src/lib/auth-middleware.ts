/**
 * Auth + org middleware for protected routes.
 *
 * The pattern: every org-scoped route needs (1) a session, (2) the user's
 * active org. We resolve both once and stash them in Hono context so handlers
 * can just call `c.get('user')` and `c.get('org')`.
 *
 * Multi-org support (v0.7+):
 *   The "active org" cookie (`tidy_active_org`) stores the org ID the user
 *   is currently viewing. On every request, we:
 *     1. Read the cookie.
 *     2. If it's set and matches one of the user's memberships, use it.
 *     3. Otherwise, use the user's first org and set the cookie (so the
 *        choice is sticky for next time).
 *
 *   Switching orgs: POST /api/orgs/switch sets the cookie and returns the
 *   new active org. The page reloads and all subsequent requests scope to
 *   the new org.
 *
 *   Security: the cookie is just an org ID; the user is already
 *   authenticated, and we re-verify the membership on every request. No
 *   org data is leaked to users who aren't members.
 */
import type { Context, MiddlewareHandler } from 'hono';
import { and, asc, eq, inArray } from 'drizzle-orm';
import { getCookie, setCookie } from 'hono/cookie';
import { createAuth } from './auth';
import { getDb } from '../db/client';
import * as schema from '../db/schema';
import type { Env } from './env';
import { isMfaRequiredForOrg, enrollmentStatus, type EnrollmentStatus } from './auth-mfa';
import { renderAuthRequiredPage, wantsHtml } from './auth-required-page';
import { isMfaExempt, safeParseOrgFeatures } from './org-features';

export type SessionUser = {
  id: string;
  email: string;
  name: string;
  image: string | null;
  /**
   * Per-operator forwarding email. When the operator triggers a
   * re-engage (or any other email) from Tidy, a copy is BCC'd to
   * this address so the operator has a record in their main inbox.
   *
   * Populated by `requireAuth` from the `user` table (one extra
   * SELECT per request, indexed by PK). For non-protected routes
   * that just read `c.get('user')` for rendering, this field is
   * optional and may be undefined — treat it as "unknown, fall
   * back to the user.email" if you need a value.
   */
  forwardingEmail?: string | null;
  /**
   * v2 M2+ H1b (2026-08-15) — email verification state. Read
   * by `lib/auth-email-verify.ts` `verificationGate()` to
   * decide whether to show the 7d-toast or the blocking modal
   * on /app. Optional because non-protected routes may not
   * load this field; treat undefined as "unknown — load from
   * the user table before checking the gate."
   */
  emailVerified?: boolean;
  /**
   * v2 M2+ H1b (2026-08-15) — user creation timestamp. Used
   * to compute the 7d window in the verification gate.
   * Optional for the same reason as emailVerified.
   */
  createdAt?: Date | number | null;
  /**
   * v2 M2+ H1c (2026-08-15) — TOTP MFA flag. Read by the
   * `requireMfaComplete` middleware + the /app/settings/security
   * UI. Optional for the same reason as emailVerified: a
   * route that doesn't go through `requireAuth` may have a
   * SessionUser without this field loaded; treat undefined
   * as "unknown — load from the user table before checking
   * the gate."
   */
  twoFactorEnabled?: boolean;
};

export type ActiveOrg = {
  id: string;
  name: string;
  role: 'owner' | 'admin' | 'manager' | 'accountant' | 'member' | 'crew' | 'viewer';
};

/**
 * v2 M2+ H0 (RBAC refactor, 2026-08-15) — 7-role enum.
 *
 * Per RBAC.md §1.3 + the locked CAPABILITY_MATRIX in
 * app/src/lib/permissions.ts:
 *   - owner (rank 6): full control. The org belongs to you.
 *   - admin (rank 5): all data + manage members + manage SPs.
 *     No billing / no org-delete.
 *   - manager (rank 4, NEW): regional manager. All customer/bid/
 *     contract ops. View-only on members. No role changes.
 *     Pro+ tier only.
 *   - accountant (rank 3, NEW): read+write on invoices,
 *     payments, contracts. Read-only on customers, bids.
 *     Pro+ tier only.
 *   - member (rank 2): day-to-day ops. Create customers, bids,
 *     contracts, schedule jobs.
 *   - viewer (rank 1, NEW): read-only on /app. For investors,
 *     board members, external auditors. Pro+ tier only.
 *   - crew (rank 0, NEW): the field worker. /app/crew only.
 *     Clock in/out. See assigned jobs. CREW IS A SEPARATE AXIS,
 *     not a tier below member — hasRoleAtLeast('member') returns
 *     false for crew. Use the capability matrix for fine-grained
 *     checks.
 *
 * The rank is for hierarchical UI checks (e.g. "show the admin
 * button to admin+"). For action-level checks, use the
 * can(role, capability) function in app/src/lib/permissions.ts.
 */
export type Role = 'owner' | 'admin' | 'manager' | 'accountant' | 'member' | 'crew' | 'viewer';

/**
 * Numeric rank for "at-least-this-role" checks. The 6 hierarchical
 * roles rank 1-6; crew is rank 0 because it's a separate axis.
 * Use `hasRoleAtLeast(user.role, 'admin')` for hierarchical UI
 * checks (e.g. "show the admin button to admin+"). Use
 * `can(user.role, 'customers.delete')` for action-level checks.
 */
const ROLE_RANK: Record<Role, number> = {
  owner: 6,
  admin: 5,
  manager: 4,
  accountant: 3,
  member: 2,
  viewer: 1,
  crew: 0, // separate axis, NOT a tier below member
};

export function hasRoleAtLeast(role: string | null | undefined, min: Role): boolean {
  if (!role) return false;
  const r = ROLE_RANK[role as Role];
  if (typeof r !== 'number') return false;
  return r >= ROLE_RANK[min];
}

export function isValidRole(role: string | null | undefined): role is Role {
  return role === 'owner'
    || role === 'admin'
    || role === 'manager'
    || role === 'accountant'
    || role === 'member'
    || role === 'crew'
    || role === 'viewer';
}

export type AppContext = {
  Bindings: Env;
  Variables: {
    user: SessionUser;
    session: unknown;
    org: ActiveOrg;
    /**
     * v2 M2+ H1.1 v2 (2026-08-17) — Cloudflare Access SAML session
     * annotation. Set by `cfAccessMiddleware` (see
     * `middleware/cf-access.ts`) when the request has a valid
     * `CF_Authorization` cookie whose `aud` claim maps to a Tidy
     * org with SSO enabled AND whose `email` claim is in that
     * org's member list.
     *
     * `requireAuth` checks this FIRST (before better-auth) and
     * uses the SAML'd user as the request's authenticated user.
     * Falls through to better-auth if not set.
     *
     * The `cfAccessOrgId` is the SAML'd org (the org whose
     * CF Access app issued the cookie). It overrides the
     * `tidy_active_org` cookie so SAML'd users land in the
     * right org on first request.
     */
    cfAccessUser?: SessionUser;
    cfAccessOrgId?: string;
  };
};

/** Cookie name for the user's currently active org. */
export const ACTIVE_ORG_COOKIE = 'tidy_active_org';

/**
 * Resolve the active org for the current user, honoring the
 * `tidy_active_org` cookie. Falls back to the user's first org if the
 * cookie is unset, stale (membership revoked), or invalid.
 *
 * Returns the resolved org, plus the list of all orgs the user belongs to
 * (so handlers can render an org switcher in HTML pages).
 */
export async function resolveActiveOrg(
  c: Context<AppContext>,
  setCookieHeader: boolean = true
): Promise<{
  org: ActiveOrg;
  orgs: ActiveOrg[];
}> {
  const db = getDb(c.env.DB);
  const user = c.get('user');

  // All orgs the user is a member of.
  const rows = await db
    .select({
      id: schema.organizations.id,
      name: schema.organizations.name,
      role: schema.members.role,
    })
    .from(schema.members)
    .innerJoin(schema.organizations, eq(schema.members.orgId, schema.organizations.id))
    .where(eq(schema.members.userId, user.id))
    .orderBy(asc(schema.organizations.createdAt));

  const orgs = rows as ActiveOrg[];
  if (orgs.length === 0) {
    throw Object.assign(new Error('no_org'), { code: 'no_org' });
  }

  // Try the cookie first.
  const cookieOrgId = getCookie(c, ACTIVE_ORG_COOKIE);
  let active: ActiveOrg | undefined;
  if (cookieOrgId) {
    active = orgs.find((o) => o.id === cookieOrgId);
  }
  // Fall back to the first org.
  if (!active) {
    active = orgs[0]!;
  }

  // Set the cookie if it's missing or stale. Sticky choice: once we
  // resolve to a real org, the cookie reflects that. Only set on requests
  // where the response can carry headers (i.e. not for raw data fetches
  // where the caller can suppress it).
  if (setCookieHeader && getCookie(c, ACTIVE_ORG_COOKIE) !== active.id) {
    setCookie(c, ACTIVE_ORG_COOKIE, active.id, {
      path: '/',
      // 1 year. The user can re-join / leave orgs in the future and the
      // membership check is the source of truth — a stale cookie just
      // gets ignored.
      maxAge: 60 * 60 * 24 * 365,
      sameSite: 'Lax',
      // httpOnly is fine — the org switcher is server-rendered, no JS
      // needs to read the cookie value directly.
      httpOnly: true,
    });
  }

  return { org: active, orgs };
}

/**
 * Resolves the current session + active org, sets them on context.
 * Returns 401 if no session, 404 if user has no org (shouldn't happen post-signup).
 *
 * v2 M2+ H1.1 v2 (2026-08-17) — Cloudflare Access SAML short-circuit.
 * If `cfAccessMiddleware` (see `middleware/cf-access.ts`) has
 * already populated `c.get('cfAccessUser')` + `c.get('cfAccessOrgId')`
 * for this request, we trust that and skip better-auth's session
 * lookup. The SAML'd user is the request's user; the SAML'd org
 * is the active org (overrides the `tidy_active_org` cookie for
 * this request — the next request from the same user will go
 * through `cfAccessMiddleware` again and reset it).
 *
 * The break-glass rule (§8.3.1): if SAML is unavailable, the
 * user falls back to better-auth email+password. Each org member
 * gets a break-glass password auto-generated on SAML enable
 * (see the SAML enable flow in `routes/api-org-sso.ts` +
 * `lib/sso-break-glass.ts`).
 */
export const requireAuth: MiddlewareHandler<AppContext> = async (c, next) => {
  // Cloudflare Access short-circuit (H1.1 v2). When the CF
  // middleware has resolved a SAML user, we trust it and skip
  // the better-auth session lookup entirely. This is the
  // load-bearing piece of the H1.1 v2 integration: the v1
  // middleware wrote the cookie decoder + lookup function,
  // but didn't wire it into the request flow.
  const cfAccessUser = c.get('cfAccessUser');
  const cfAccessOrgId = c.get('cfAccessOrgId');
  if (cfAccessUser && cfAccessOrgId) {
    // SAML'd users always operate in the SAML'd org for the
    // duration of the request. Pin the `tidy_active_org` cookie
    // to the SAML'd org so subsequent requests (still SAML'd
    // via the same CF_Authorization cookie) see the same org
    // even if the user has memberships in other orgs.
    setCookie(c, ACTIVE_ORG_COOKIE, cfAccessOrgId, {
      path: '/',
      maxAge: 60 * 60 * 24 * 365,
      sameSite: 'Lax',
      httpOnly: true,
    });
    // Load the user's role in the SAML'd org + the org's
    // display name (so the topbar's org switcher renders
    // the right org even when the user has multiple).
    const db = getDb(c.env.DB);
    const memberRows = await db
      .select({
        orgId: schema.members.orgId,
        role: schema.members.role,
        orgName: schema.organizations.name,
      })
      .from(schema.members)
      .innerJoin(
        schema.organizations,
        eq(schema.organizations.id, schema.members.orgId)
      )
      .where(
        and(
          eq(schema.members.userId, cfAccessUser.id),
          eq(schema.members.orgId, cfAccessOrgId)
        )
      )
      .limit(1);
    if (memberRows.length === 0) {
      // The CF_Authorization cookie said this user is in the
      // org, but the DB doesn't agree (e.g. they were removed
      // from the org after the cookie was issued). Reject —
      // the user should re-authenticate to refresh.
      return c.json(
        {
          error: 'saml_stale_membership',
          message:
            'Your SSO session is for an org you are no longer a member of. Sign in again to refresh.',
        },
        403
      );
    }
    const m = memberRows[0]!;
    const org: ActiveOrg = { id: m.orgId, name: m.orgName, role: m.role as ActiveOrg['role'] };
    c.set('user', cfAccessUser);
    // SAML'd users don't have a better-auth session — the cookie
    // annotation is the session. Stash the CF org id in the
    // session slot so route handlers that introspect it (none
    // currently do) get a meaningful value.
    c.set('session', { source: 'cf-access', orgId: cfAccessOrgId });
    c.set('org', org);
    await next();
    return;
  }

  const ba = createAuth(c.env);
  const session = await ba.api.getSession({ headers: c.req.raw.headers });
  if (!session) {
    // v2 M2+ H8 (2026-08-16) — Tidy-branded 401 page for browser
    // navigations. API callers (fetch, curl, server-to-server)
    // still get JSON. The wantsHtml() helper does Accept-header
    // sniffing + a GET-fallback (a browser GET with no Accept
    // header still gets the branded page; see auth-required-page.ts
    // for the full rationale).
    if (wantsHtml(c)) {
      return c.html(
        renderAuthRequiredPage({
          title: 'Sign in to continue',
          lede: 'This page is only available to signed-in users. Sign in to your Tidy account to continue.',
          ctaLabel: 'Sign in',
          // v2 M2+ H1c.hotfix3 follow-up (2026-08-17) — the sign-in
          // form is at `/app` (the root of the appPage sub-app), not
          // `/app/sign-in`. The /app/sign-in path is now a 302→/app
          // alias (added in H1c.hotfix3); pointing this CTA at /app
          // directly saves the extra hop and is the correct target.
          ctaHref: '/app',
        }),
        401,
        { 'Cache-Control': 'no-store' }
      );
    }
    return c.json({ error: 'unauthorized', message: 'Sign in first.' }, 401);
  }
  // better-auth's session.user doesn't include our `forwardingEmail`
  // extension by default — we read it from the user table on every
  // authenticated request. One extra SELECT per request, but it's
  // indexed on `id` so it's a fast PK lookup. Future optimization:
  // cache via context locals and refresh on PATCH /api/me.
  //
  // v2 M2+ H1c (2026-08-15) — also load `twoFactorEnabled` so the
  // `requireMfaComplete` middleware can short-circuit without a
  // separate DB read. Same PK lookup, one extra column.
  const userRow = await getDb(c.env.DB)
    .select({
      forwardingEmail: schema.user.forwardingEmail,
      twoFactorEnabled: schema.user.twoFactorEnabled,
    })
    .from(schema.user)
    .where(eq(schema.user.id, session.user.id))
    .limit(1);
  const su = session.user as SessionUser;
  su.forwardingEmail = userRow[0]?.forwardingEmail ?? null;
  su.twoFactorEnabled = userRow[0]?.twoFactorEnabled ?? false;
  c.set('user', su);
  c.set('session', session.session);

  let resolved: { org: ActiveOrg; orgs: ActiveOrg[] };
  try {
    resolved = await resolveActiveOrg(c, true);
  } catch (err) {
    if (err && typeof err === 'object' && 'code' in err && (err as { code: string }).code === 'no_org') {
      return c.json(
        { error: 'no_org', message: 'User has no organization. POST /api/orgs to create one.' },
        404
      );
    }
    throw err;
  }
  c.set('org', resolved.org);

  await next();
};

/**
 * Helper: parse JSON body with a typed shape. Returns { ok: true, data } or
 * { ok: false, response: a 400 JSON response }.
 */
export async function parseJson<T>(
  c: Context<AppContext>,
  validator: (raw: unknown) => T | { error: string }
): Promise<{ ok: true; data: T } | { ok: false; response: Response }> {
  let raw: unknown;
  try {
    raw = await c.req.json();
  } catch {
    return { ok: false, response: c.json({ error: 'invalid_json', message: 'Body must be valid JSON.' }, 400) };
  }
  const result = validator(raw);
  if (result && typeof result === 'object' && 'error' in result) {
    return {
      ok: false,
      response: c.json({ error: 'validation_failed', message: (result as { error: string }).error }, 400),
    };
  }
  return { ok: true, data: result as T };
}

/** Generate a short random ID. Sufficient for our needs (not security-sensitive). */
export function generateId(): string {
  return crypto.randomUUID().replace(/-/g, '');
}

/**
 * Generate an unguessable invite token. 32 chars of base64url = 256 bits
 * of entropy. The invite email contains a /invite/:token link; the only
 * way to accept an invite is to know (or guess) the token. Brute-forcing
 * 256 bits is computationally infeasible.
 */
export function generateInviteToken(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  // base64url encode (RFC 4648 §5) — no padding, URL-safe.
  let s = '';
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]!);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/**
 * Middleware factory: require the caller to have one of the allowed
 * roles in the *active* org. Use AFTER `requireAuth` (which sets
 * `c.get('org')`).
 *
 *   app.delete('/api/orgs/:id/members/:userId', requireAuth, requireRole('owner'), handler)
 *
 * Returns 403 with `allowed: Role[]` so the UI can render a clear
 * "owner-only" message instead of a generic forbidden.
 */
export function requireRole(...allowed: Role[]): MiddlewareHandler<AppContext> {
  return async (c, next) => {
    const org = c.get('org');
    if (!org) {
      // requireAuth didn't run or didn't set org. Treat as 401, not 403.
      return c.json({ error: 'unauthorized', message: 'Sign in first.' }, 401);
    }
    if (!allowed.includes(org.role)) {
      return c.json(
        {
          error: 'forbidden',
          message: `This action requires one of these roles: ${allowed.join(', ')}. You are '${org.role}'.`,
          allowed,
        },
        403
      );
    }
    await next();
  };
}

/**
 * Middleware factory: require the active org to be at the given tier
 * (or higher). Use AFTER `requireAuth` (which sets `c.get('org')`).
 *
 *   app.post('/api/bids/:id/send', requireAuth, requireTier('business'), handler)
 *
 * Tier ordering: free < business < apex. Returns 402 Payment Required
 * with `{ error: 'insufficient_tier', required, current, message }`
 * so the UI can render an upgrade CTA instead of a generic forbidden.
 *
 * Used by §17.2 / PR B (tier-gating) and §20 (native e-sign Path 0/1).
 * The free tier is "do anything in the calculator"; business+ unlocks
 * share links, native e-sign envelopes, and the bid-send workflow.
 *
 * v0.9.1 (§6) — added 'solo' (rank 1) and 'pro' (rank 2) for the
 * new pricing model. Solo/Pro ship with Stripe in PR C; v1 code
 * only writes 'free' or 'business'. Forward-compat: this type
 * already accepts all 5 so adding new tier checks doesn't require
 * another refactor.
 */
export type Tier = 'free' | 'solo' | 'pro' | 'business' | 'corporate';

const TIER_RANK: Record<Tier, number> = {
  free: 0,
  solo: 1,
  pro: 2,
  business: 3,
  corporate: 4,
};

export function hasTierAtLeast(actual: string | null | undefined, min: Tier): boolean {
  if (!actual) return TIER_RANK.free >= TIER_RANK[min];
  const r = TIER_RANK[actual as Tier];
  if (typeof r !== 'number') return false;
  return r >= TIER_RANK[min];
}

/**
 * v3 propagation (2026-08-18, per PRICING-DECISION-LOG.md) —
 * `effectiveTier()` + `getOrgEffectiveTier()`.
 *
 * The v3 pricing revision adds a `free_tier_override` column on
 * `organizations` for internal TidySuite team accounts (Morgan's
 * `operator@example.com` org → lifetime Corporate, a collaborator's
 * `billing@example.com` org → lifetime Business). The
 * override is the "lifetime tier" — when set, the effective tier
 * is the override; the natural `tier` is unchanged.
 *
 * Use `effectiveTier(naturalTier, freeTierOverride)` for pure
 * computation (no DB) or `getOrgEffectiveTier(db, orgId)` for a
 * one-shot DB read.
 *
 * **SECURITY NOTE:** the 2FA gate (`requireMfaComplete`) checks
 * the NATURAL `tier` via `isMfaRequiredForOrg(orgTier)`, NOT the
 * effective tier. This is intentional — the override is for
 * feature access (what the user can do), not for security policy
 * application (whether MFA is enforced). So an org with
 * `tier='business'` + `free_tier_override='corporate'` would have
 * effective tier Corporate (gets Corporate features) but the 2FA
 * gate would still see `business` (no MFA required). Don't change
 * this without coordinating with the H1c + SECURITY-POSTURE.md
 * policy. a collaborator's org is set up correctly: `tier='business'` (no
 * MFA) + `free_tier_override='business'` (billing bypass).
 *
 * For Morgan: `tier='corporate'` (MFA required) +
 * `free_tier_override='corporate'` (billing bypass).
 */
export function effectiveTier(
  naturalTier: string | null | undefined,
  freeTierOverride: string | null | undefined
): Tier {
  if (freeTierOverride && freeTierOverride in TIER_RANK) {
    return freeTierOverride as Tier;
  }
  if (naturalTier && naturalTier in TIER_RANK) {
    return naturalTier as Tier;
  }
  return 'free';
}

/**
 * v3 propagation — DB read for the effective tier. Returns
 * `'free'` if the org doesn't exist (defensive — same default
 * as `hasTierAtLeast`).
 */
export async function getOrgEffectiveTier(
  db: ReturnType<typeof getDb>,
  orgId: string
): Promise<Tier> {
  const rows = await db
    .select({
      tier: schema.organizations.tier,
      freeTierOverride: schema.organizations.freeTierOverride,
    })
    .from(schema.organizations)
    .where(eq(schema.organizations.id, orgId))
    .limit(1);
  if (rows.length === 0) return 'free';
  return effectiveTier(rows[0]!.tier, rows[0]!.freeTierOverride);
}

export function requireTier(min: Tier): MiddlewareHandler<AppContext> {
  return async (c, next) => {
    const org = c.get('org');
    if (!org) {
      return c.json({ error: 'unauthorized', message: 'Sign in first.' }, 401);
    }
    // v3 propagation (2026-08-19) — use the EFFECTIVE tier
    // (natural tier + free_tier_override) so orgs with an override
    // (e.g. internal TidySuite team accounts) get the right gate.
    // Before this fix, the raw natural tier was read and an org
    // with `tier='free'` + `free_tier_override='corporate'` would
    // fail any `requireTier('business')` check even though the
    // override is meant to grant those features.
    const tier = await getOrgEffectiveTier(getDb(c.env.DB), org.id);
    if (!hasTierAtLeast(tier, min)) {
      return c.json(
        {
          error: 'insufficient_tier',
          message: `This action requires the '${min}' tier or higher. Your current tier is '${tier}'.`,
          required: min,
          current: tier,
        },
        402
      );
    }
    await next();
  };
}

/** Invite tokens expire 14 days after creation. */
export const INVITE_TTL_DAYS = 14;

// Re-export inArray helper for callers that need it (used by the org switch
// endpoint to verify membership in a single query).
export { inArray };

/**
 * Load the user's orgs (with `isActive` honoring the cookie) for use in
 * HTML pages. The /app dashboard and detail pages use this to render the
 * org switcher in the topbar.
 *
 * API routes that already use `requireAuth` don't need this — they have
 * `c.get('org')` set and can ignore the user's other memberships. HTML
 * pages, however, want the full list to render a switcher.
 */
export async function loadUserOrgs(
  c: Context<{ Bindings: Env; Variables: { user: SessionUser | null } }>,
  user: SessionUser
): Promise<{ org: ActiveOrg; orgs: Array<ActiveOrg & { isActive: boolean }> }> {
  const db = getDb(c.env.DB);

  const rows = await db
    .select({
      id: schema.organizations.id,
      name: schema.organizations.name,
      role: schema.members.role,
    })
    .from(schema.members)
    .innerJoin(schema.organizations, eq(schema.members.orgId, schema.organizations.id))
    .where(eq(schema.members.userId, user.id))
    .orderBy(asc(schema.organizations.createdAt));

  const orgs = rows.map((r) => ({ ...r, isActive: false }));
  if (orgs.length === 0) {
    return {
      org: { id: '', name: '', role: 'owner' },
      orgs: [],
    };
  }

  const cookieOrgId = getCookie(c, ACTIVE_ORG_COOKIE);
  const active = (cookieOrgId && orgs.find((o) => o.id === cookieOrgId)) || orgs[0]!;
  for (const o of orgs) o.isActive = o.id === active.id;

  // Sticky choice.
  if (getCookie(c, ACTIVE_ORG_COOKIE) !== active.id) {
    setCookie(c, ACTIVE_ORG_COOKIE, active.id, {
      path: '/',
      maxAge: 60 * 60 * 24 * 365,
      sameSite: 'Lax',
      httpOnly: true,
    });
  }

  return { org: { id: active.id, name: active.name, role: active.role }, orgs };
}

/**
 * Trial state for a single org. Drives the /app trial countdown banner
 * and the upgrade CTA on every signed-in page.
 *
 * Rules:
 *   - `isActive: true`  — the org is currently in trial (Business tier,
 *                         trialEndsAt in the future, not yet converted).
 *                         Banner shows the days-remaining countdown.
 *   - `isActive: false` — converted, free, or expired. The banner is
 *                         hidden; converted/paying customers see nothing
 *                         extra on every page.
 *
 * `daysRemaining` rounds DOWN to whole days. So a trial with 2.7 days
 * left shows "Trial: 2 days remaining" and the cron will demote at
 * the exact epoch ms.
 */
export type TrialState = {
  isActive: boolean;
  tier: 'free' | 'solo' | 'pro' | 'business' | 'corporate';
  /** epoch ms. Null when not in trial. */
  trialEndsAt: number | null;
  /** epoch ms. Null when not yet converted. */
  trialConvertedAt: number | null;
  /** Whole days remaining. 0 if expired but not yet demoted by the cron. */
  daysRemaining: number;
  /** Hours remaining (used when daysRemaining == 0). 0 if daysRemaining > 0. */
  hoursRemaining: number;
};

const DAY_MS = 24 * 60 * 60 * 1000;

/** Read the trial state for an org. */
export async function getTrialState(
  c: { env: Env },
  orgId: string
): Promise<TrialState> {
  const db = getDb(c.env.DB);
  const rows = await db
    .select({
      tier: schema.organizations.tier,
      trialEndsAt: schema.organizations.trialEndsAt,
      trialConvertedAt: schema.organizations.trialConvertedAt,
    })
    .from(schema.organizations)
    .where(eq(schema.organizations.id, orgId))
    .limit(1);

  if (rows.length === 0) {
    return { isActive: false, tier: 'free', trialEndsAt: null, trialConvertedAt: null, daysRemaining: 0, hoursRemaining: 0 };
  }
  const row = rows[0]!;
  const tier = (row.tier ?? 'free') as 'free' | 'solo' | 'pro' | 'business' | 'corporate';
  const trialEndsAt = row.trialEndsAt instanceof Date ? row.trialEndsAt.getTime() : (row.trialEndsAt ?? null);
  const trialConvertedAt = row.trialConvertedAt instanceof Date ? row.trialConvertedAt.getTime() : (row.trialConvertedAt ?? null);
  const now = Date.now();
  const isActive =
    tier !== 'free' &&
    trialEndsAt !== null &&
    trialEndsAt > now &&
    trialConvertedAt === null;
  const msRemaining = isActive && trialEndsAt !== null ? trialEndsAt - now : 0;
  const daysRemaining = Math.floor(msRemaining / DAY_MS);
  const hoursRemaining = Math.floor((msRemaining % DAY_MS) / (60 * 60 * 1000));
  return {
    isActive,
    tier,
    trialEndsAt,
    trialConvertedAt,
    daysRemaining: Math.max(0, daysRemaining),
    hoursRemaining: Math.max(0, hoursRemaining),
  };
}

// ============================================================================
// v2 M2+ H1c (2026-08-15) — MFA / TOTP gate
// ============================================================================

/**
 * v2 M2+ H1c — MFA gate state. Derived from the user's
 * `twoFactorEnabled` flag + the active org's tier. The
 * `requireMfaComplete` middleware reads this to decide
 * whether to short-circuit the request.
 *
 * Three states (the same three as `enrollmentStatus` in
 * `lib/auth-mfa.ts`):
 *   - 'not_required': the org tier doesn't require MFA.
 *     The request proceeds; the user can still OPT IN
 *     from /app/settings/security, but the gate doesn't
 *     fire.
 *   - 'required_pending': the org tier REQUIRES MFA but the
 *     user has not enabled it yet. The gate 302s to
 *     /app/2fa-enroll.
 *   - 'required_active': the user has enabled MFA. The gate
 *     passes; a 2FA challenge on sign-in (handled by
 *     better-auth's plugin) is still possible.
 */
export type MfaGateState = 'not_required' | 'required_pending' | 'required_active';

export function mfaGateState(
  orgTier: string | null | undefined,
  twoFactorEnabled: boolean | null | undefined
): MfaGateState {
  if (twoFactorEnabled) return 'required_active';
  if (isMfaRequiredForOrg(orgTier)) return 'required_pending';
  return 'not_required';
}

/**
 * v2 M2+ H1c (2026-08-15) — `requireMfaComplete` middleware.
 *
 * Per DB-HARDEN.md §1.12 + Q1.1 (locked 2026-08-15): TOTP MFA is
 * REQUIRED for the Corporate tier. This middleware enforces that
 * gate: if the active org is Corporate and the user has not yet
 * enabled MFA, the request is short-circuited with a 302 to
 * /app/2fa-enroll (for HTML page requests) or a 403 JSON (for
 * /api/* requests — the client can detect and redirect).
 *
 * Mount AFTER `requireAuth` (which sets `c.get('user')` and
 * `c.get('org')`). The middleware is a no-op if either is missing
 * (so it can be safely chained with the per-route `requireAuth`
 * pattern; on routes that don't call `requireAuth`, the user is
 * treated as anonymous and the gate just `next()`s).
 *
 * The middleware does NOT apply to:
 *   - /api/auth/* (better-auth's own twoFactor plugin endpoints
 *     handle their own challenge; the gate would deadlock the
 *     verify flow).
 *   - /app/2fa-enroll, /app/2fa-challenge (the gate itself — the
 *     user needs to reach these to complete the flow).
 *   - /app/sign-out (escape hatch — the user needs to be able to
 *     leave the gated area).
 *
 * The H1c spec says: "Mount it on every /api/* route except
 * /api/auth/* ... and on /app/*." We do both via the global
 * `app.use('/api/*', ...)` and the per-route `app.use('*', ...)`
 * in `routes/app.ts`. The path-skip logic lives in the caller,
 * not in this middleware, so this function is reusable.
 *
 * The redirect target is /app/2fa-enroll (not /api/auth/two-factor/enable)
 * because the user needs a UI surface to scan the QR code, enter
 * the 6-digit code, and save the backup codes. better-auth's raw
 * /api/auth/two-factor/enable endpoint returns JSON, which the
 * browser can't render without a JS client.
 */
export const requireMfaComplete: MiddlewareHandler<AppContext> = async (c, next) => {
  const user = c.get('user');
  const org = c.get('org');
  // Defensive: if `requireAuth` didn't run, the user is anonymous.
  // The /app/* and /api/* routes that need auth call `requireAuth`
  // themselves; the public ones don't need MFA.
  if (!user || !org) {
    await next();
    return;
  }

  // We need the org tier + the user's twoFactorEnabled flag.
  // Both may have been pre-loaded by the caller (the /app/*
  // global middleware pre-loads these into the session user);
  // fall back to the DB if not.
  let twoFactorEnabled = user.twoFactorEnabled;
  let orgTier: string | null = null;

  if (twoFactorEnabled === undefined) {
    // Read both fields in one round-trip. The user PK is
    // indexed, so this is fast.
    const db = getDb(c.env.DB);
    const rows = await db
      .select({
        twoFactorEnabled: schema.user.twoFactorEnabled,
        tier: schema.organizations.tier,
        features: schema.organizations.features,
      })
      .from(schema.user)
      .innerJoin(schema.members, eq(schema.members.userId, schema.user.id))
      .innerJoin(schema.organizations, eq(schema.organizations.id, schema.members.orgId))
      .where(eq(schema.user.id, user.id))
      .limit(1);
    twoFactorEnabled = rows[0]?.twoFactorEnabled ?? false;
    orgTier = rows[0]?.tier ?? null;
    // v3 strict-policy (2026-08-19) — check the per-org MFA
    // exemption. The TidySuite test org (Tidy Demo Cleaning Co.)
    // has `features.mfa_exempt = true` so smoke tests don't
    // need the temp-demote dance. See migration 0070 +
    // `app/src/lib/org-features.ts`.
    if (isMfaExempt(safeParseOrgFeatures(rows[0]?.features))) {
      await next();
      return;
    }
  } else {
    // twoFactorEnabled was pre-loaded; we still need the org
    // tier (not on the SessionUser — it's a per-org field).
    const db = getDb(c.env.DB);
    const rows = await db
      .select({ tier: schema.organizations.tier, features: schema.organizations.features })
      .from(schema.organizations)
      .where(eq(schema.organizations.id, org.id))
      .limit(1);
    orgTier = rows[0]?.tier ?? null;
    if (isMfaExempt(safeParseOrgFeatures(rows[0]?.features))) {
      await next();
      return;
    }
  }

  const gate: EnrollmentStatus = enrollmentStatus(orgTier, twoFactorEnabled);
  if (gate !== 'pending') {
    // Either not required (not Corporate) or already enabled.
    // The 2FA challenge on sign-in is handled by better-auth
    // separately; this middleware only enforces enrollment.
    await next();
    return;
  }

  // Gate fires. The user is on a Corporate-tier org and has
  // not enabled MFA. 302 to the enroll page (HTML) or 403 JSON
  // (API) so the client can react.
  const path = c.req.path;
  if (path.startsWith('/api/')) {
    return c.json(
      {
        error: 'mfa_required',
        message: 'Two-factor authentication is required for your org tier. Complete enrollment at /app/2fa-enroll.',
        redirect: '/app/2fa-enroll',
      },
      403
    );
  }
  // bfcache-bust per the H1b lesson (AGENTS.md): append ?b=<ts>
  // to the redirect so a back-button restore doesn't show a
  // stale "MFA not required" page.
  return c.redirect(`/app/2fa-enroll?b=${Date.now()}`, 302);
};

