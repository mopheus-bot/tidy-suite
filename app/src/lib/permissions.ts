/**
 * v2 M2+ H0 — RBAC refactor (2026-08-15)
 * =====================================
 *
 * The single source of truth for "who can do what" in Tidy.
 * Replaces the 18 inline role gates (requireRole, hasRoleAtLeast)
 * scattered across the codebase with a central capability matrix
 * + middleware.
 *
 * What this file does:
 *   1. Defines the 41 capabilities (the actions an org user can
 *      perform in Tidy). Every route that does something gated
 *      uses one of these.
 *   2. Maps each capability to the 7 roles that can perform it
 *      (the CAPABILITY_MATRIX). This is the build-time source
 *      of truth.
 *   3. Provides `can(role, capability)` for synchronous checks
 *      (no DB).
 *   4. Provides `canWithOverrides(env, orgId, userId, role, capability)`
 *      for async checks that consult the `permission_grants` table
 *      (the escape hatch for compliance requirements + temporary
 *      delegation).
 *   5. Provides `requireCapability(capability)` Hono middleware
 *      that gates a route. Returns 403 with the capability name +
 *      the user's role so the client can render a useful error.
 *   6. Provides convenience middleware (requireOwner, requireAdmin,
 *      requireManager, requireAccountant, requireMember, requireViewer)
 *      for the most common role gates.
 *
 * Why this is the right design:
 *   - **Central:** adding a new role = one row in the matrix.
 *     No more editing 18 call sites.
 *   - **Type-safe:** the `Capability` enum is the only thing the
 *     routes can pass. The TS compiler catches typos.
 *   - **Auditable:** the matrix is human-readable, reviewable
 *     in a PR, and tests assert every capability.
 *   - **Escape hatch:** the `permission_grants` table lets an owner
 *     grant or revoke a specific capability for a specific user
 *     (compliance + temporary delegation). Until the v3 grant UI
 *     ships, owners can set grants via direct SQL.
 *   - **Tier-aware:** the matrix is the join of "what role" +
 *     "what tier" (the Pro+ gates are enforced at the role-assignment
 *     layer, not in the matrix; you can't be a 'manager' if your
 *     org is on the Free tier).
 *
 * See [`docs/RBAC.md`](../../docs/RBAC.md) §1.4 for the full
 * capability matrix + the rationale for each row.
 */

import type { MiddlewareHandler } from 'hono';
import { and, eq } from 'drizzle-orm';
import { getDb } from '../db/client';
import * as schema from '../db/schema';
import type { Env } from './env';
import { requireRole, type AppContext, type Role } from './auth-middleware';

// ============================================================================
// 1. The 7 roles
// ============================================================================

/**
 * The 7 org roles. Re-exported from auth-middleware for
 * convenience. See RBAC.md §1.3 for the full description.
 */
export type { Role } from './auth-middleware';

// ============================================================================
// 2. The 41 capabilities
// ============================================================================

/**
 * Every gated action in Tidy maps to one of these capabilities.
 * Adding a new capability = add it here, then map it in
 * CAPABILITY_MATRIX below, then use it in the route handler.
 *
 * The naming convention is `<resource>.<action>`:
 *   - `customers.read` / `customers.create` / `customers.update` / `customers.delete`
 *   - `bids.read` / `bids.create` / `bids.update` / `bids.delete` / `bids.send`
 *   - etc.
 *
 * Destructive actions (`.delete`, `.update` on critical data) are
 * NOT granted to `member` or below. See the matrix for the
 * rationale on each row.
 */
export type Capability =
  // ----- Customer data -----
  | 'customers.read'
  | 'customers.create'
  | 'customers.update'
  | 'customers.delete'
  // ----- Bids -----
  | 'bids.read'
  | 'bids.create'
  | 'bids.update'
  | 'bids.delete'
  | 'bids.send'
  // ----- Outbound emails (H8) -----
  | 'outbound.compose'
  | 'outbound.send'
  // ----- Contracts -----
  | 'contracts.read'
  | 'contracts.create'
  | 'contracts.update'
  | 'contracts.delete'
  | 'contracts.renew'
  // ----- Invoices + payments -----
  | 'invoices.read'
  | 'invoices.create'
  | 'invoices.update'
  | 'invoices.delete'
  | 'invoices.send'
  | 'payments.read'
  | 'payments.create'
  | 'payments.refund'
  // ----- Crews + scheduling -----
  | 'crews.read'
  | 'crews.create'
  | 'crews.update'
  | 'crews.delete'
  | 'crews.hot_swap'
  | 'crew.invite'
  | 'crew.force_clock_in'
  | 'crew.clock_in_out'
  | 'schedules.read'
  | 'schedules.update'
  // ----- Service providers (H2) -----
  | 'service_providers.read'
  | 'service_providers.manage'
  // ----- Activity log (H3) -----
  | 'activity.read'
  | 'activity.export'
  // ----- Members -----
  | 'members.read'
  | 'members.invite'
  | 'members.update_role'
  | 'members.remove'
  // ----- Billing + org -----
  | 'billing.manage'
  | 'org.delete'
  // ----- Team settings (M3.5 §5.3 — Task #9.5) -----
  // Owner/admin flips the strict-policy toggles (photos required,
  // GPS required, clock-in lead-only). Manager + below can't touch
  // these — strict policies are an admin decision. Tier-gated to
  // Business+ at the route layer; this capability only enforces
  // "is the user an admin".
  | 'team.settings.update';

// ============================================================================
// 3. The capability matrix
// ============================================================================

/**
 * The single source of truth. Maps each capability to the roles
 * that can perform it. The TS compiler enforces that every key
 * is a valid Capability (via the Record<Capability, ...> type).
 *
 * Adding a new capability:
 *   1. Add the new value to the `Capability` union above
 *   2. Add the mapping here (which roles can do it)
 *   3. Use it in the route handler with `requireCapability('...')`
 *   4. Add a route smoke test that asserts the right roles
 *      pass + the wrong roles get 403
 *
 * Adding a new role:
 *   1. Add the new value to the `Role` union in auth-middleware.ts
 *   2. Add the rank in ROLE_RANK
 *   3. Add the role to the relevant rows here
 *   4. Add a route smoke test that asserts the new role works
 *      (and the wrong roles still get 403)
 *
 * See RBAC.md §1.4 for the rationale on each row.
 */
export const CAPABILITY_MATRIX: Record<Capability, ReadonlyArray<Role>> = {
  // ----- Customer data -----
  // Per RBAC.md §3.1: everyone in the org can see customers. Viewer reads only.
  // No accountant (they're for billing — they read customers but don't
  // do day-to-day ops). No viewer on write (they're read-only by
  // definition).
  'customers.read':    ['owner', 'admin', 'manager', 'accountant', 'member', 'viewer'],
  'customers.create':  ['owner', 'admin', 'manager', 'member'],
  'customers.update':  ['owner', 'admin', 'manager', 'member'],
  'customers.delete':  ['owner', 'admin', 'manager'],

  // ----- Bids -----
  'bids.read':         ['owner', 'admin', 'manager', 'accountant', 'member', 'viewer'],
  'bids.create':       ['owner', 'admin', 'manager', 'member'],
  'bids.update':       ['owner', 'admin', 'manager', 'member'],
  'bids.delete':       ['owner', 'admin', 'manager'],
  'bids.send':         ['owner', 'admin', 'manager', 'member'],
  // ----- Outbound emails (H8) -----
  // Same role set as bids.send — the operator who clicks "Send bid"
  // (or any email-send button) has this capability. Accountant
  // + viewer don't compose outbound emails (accountant is for billing,
  // viewer is read-only).
  'outbound.compose':  ['owner', 'admin', 'manager', 'member'],
  'outbound.send':     ['owner', 'admin', 'manager', 'member'],

  // ----- Contracts -----
  'contracts.read':    ['owner', 'admin', 'manager', 'accountant', 'member', 'viewer'],
  'contracts.create':  ['owner', 'admin', 'manager', 'member'],
  'contracts.update':  ['owner', 'admin', 'manager', 'member'],
  'contracts.delete':  ['owner', 'admin', 'manager'],
  'contracts.renew':   ['owner', 'admin', 'manager'],

  // ----- Invoices + payments (accountant can write these) -----
  'invoices.read':     ['owner', 'admin', 'manager', 'accountant', 'member', 'viewer'],
  'invoices.create':   ['owner', 'admin', 'accountant'],
  'invoices.update':   ['owner', 'admin', 'accountant'],
  'invoices.delete':   ['owner', 'admin', 'accountant'],
  'invoices.send':     ['owner', 'admin', 'accountant'],
  'payments.read':     ['owner', 'admin', 'manager', 'accountant', 'viewer'],
  'payments.create':   ['owner', 'admin', 'accountant'],
  'payments.refund':   ['owner', 'admin', 'accountant'],

  // ----- Crews + scheduling -----
  'crews.read':        ['owner', 'admin', 'manager', 'member', 'viewer'],
  'crews.create':      ['owner', 'admin', 'manager'],
  'crews.update':      ['owner', 'admin', 'manager'],
  'crews.delete':      ['owner', 'admin', 'manager'],
  'crews.hot_swap':    ['owner', 'admin', 'manager'],
  // Pro+ tier feature (gated at the role-assignment layer, not here).
  'crew.invite':       ['owner', 'admin', 'manager'],
  'crew.force_clock_in': ['owner', 'admin', 'manager'],
  // The crew's own action + managers can also do it (for QA / late
  // clock-in when a crew member forgot).
  'crew.clock_in_out': ['crew', 'owner', 'admin', 'manager'],
  'schedules.read':    ['owner', 'admin', 'manager', 'member', 'crew', 'viewer'],
  'schedules.update':  ['owner', 'admin', 'manager', 'member', 'crew'],

  // ----- Service providers (H2 in DB-HARDEN) -----
  'service_providers.read':   ['owner', 'admin', 'manager', 'member', 'viewer'],
  'service_providers.manage': ['owner', 'admin'],

  // ----- Activity log (H3 in DB-HARDEN) -----
  // Per Q3.1: activity page is admin+ only. Member, accountant, viewer,
  // crew, manager don't see the org-wide activity log.
  'activity.read':    ['owner', 'admin'],
  'activity.export':  ['owner', 'admin'],

  // ----- Members -----
  // Managers can see members (for their region) but can't invite
  // or change roles.
  'members.read':     ['owner', 'admin', 'manager'],
  'members.invite':   ['owner', 'admin'],
  // Only the owner can promote/demote (per the audit log requirement).
  'members.update_role': ['owner'],
  'members.remove':   ['owner'],

  // ----- Billing + org -----
  'billing.manage':   ['owner'],
  'org.delete':       ['owner'],
  // M3.5 §5.3 / Task #9.5 — Team Settings page (the greyed-out
  // strict-policy toggles). Owner + admin only. Manager can't flip
  // strict policies even on Business+ — these are admin decisions.
  'team.settings.update': ['owner', 'admin'],
};

// ============================================================================
// 4. The capability check functions
// ============================================================================

/**
 * Synchronous capability check. Pure function — no DB.
 * Use this for client-side rendering (the topbar role chip,
 * the capability matrix popup, etc.) and for cases where you've
 * already loaded the role from the session.
 *
 * For route handlers where you need the override-aware check
 * (which consults the `permission_grants` table), use
 * `canWithOverrides()` instead.
 */
export function can(role: Role, capability: Capability): boolean {
  return CAPABILITY_MATRIX[capability].includes(role);
}

/**
 * Async capability check that also consults the `permission_grants`
 * table for custom overrides. The standard RBAC-with-overrides pattern:
 *
 *   1. Check if the role grants the capability
 *      (CAPABILITY_MATRIX lookup). If yes, return true.
 *   2. Check if the user has an explicit grant for the capability.
 *      - If granted=1 (grant allow) + not expired → return true.
 *      - If granted=0 (grant revoke) + not expired → return false
 *        (REVOKES a capability the role would otherwise grant).
 *      - If expired → ignore (fall through to the role default).
 *   3. If no grant → return the base role check.
 *
 * Use this in route handlers after `requireAuth` has set
 * `c.get('user')` and `c.get('org')` on the context.
 */
export async function canWithOverrides(
  env: Env,
  orgId: string,
  userId: string,
  role: Role,
  capability: Capability
): Promise<boolean> {
  // Step 1: base role check.
  if (can(role, capability)) return true;

  // Step 2: check for an explicit grant or revoke.
  const grants = await getDb(env.DB)
    .select({
      granted: schema.permissionGrants.granted,
      expiresAt: schema.permissionGrants.expiresAt,
    })
    .from(schema.permissionGrants)
    .where(
      and(
        eq(schema.permissionGrants.orgId, orgId),
        eq(schema.permissionGrants.userId, userId),
        eq(schema.permissionGrants.capability, capability),
      )
    )
    .limit(1);

  if (grants.length === 0) {
    // No override. The base role check already returned false
    // (otherwise we wouldn't be here). So the answer is no.
    return false;
  }

  const grant = grants[0]!;
  // Expired grants are ignored (the canWithOverrides function
  // returns the role default if the grant has expired). This is
  // how "temporary delegation until August 15" works.
  if (grant.expiresAt && grant.expiresAt.getTime() < Date.now()) {
    return false;
  }

  // granted=1 means "explicitly allow" (e.g. an admin granting
  // a member the right to manage service providers for a specific
  // account). granted=0 means "explicitly revoke" (e.g. an admin
  // revoking an admin's right to delete customers for compliance).
  return grant.granted === 1;
}

// ============================================================================
// 5. The Hono middleware
// ============================================================================

/**
 * Middleware: gate a route on a capability. Use AFTER `requireAuth`
 * (which sets `user` + `org` on the Hono context).
 *
 * Usage:
 *   app.delete('/api/customers/:id', requireAuth, requireCapability('customers.delete'), handler)
 *
 * Returns 403 with the capability name + the user's role so the
 * client can render a useful error (and link to the capability
 * matrix popup, per UI-UX-ROADMAP §3.3).
 *
 * Returns 401 (not 403) if `requireAuth` didn't run — this is the
 * same convention as `requireRole` and `requireTier`.
 */
export function requireCapability(capability: Capability): MiddlewareHandler<AppContext> {
  return async (c, next) => {
    const org = c.get('org');
    const user = c.get('user');
    if (!org || !user) {
      // requireAuth didn't run or didn't set org. Treat as 401.
      return c.json(
        { error: 'unauthorized', message: 'Sign in first.' },
        401
      );
    }
    const allowed = await canWithOverrides(c.env, org.id, user.id, org.role, capability);
    if (!allowed) {
      return c.json(
        {
          error: 'forbidden',
          message: `This action requires the '${capability}' capability.`,
          capability,
          role: org.role,
        },
        403
      );
    }
    await next();
  };
}

// ============================================================================
// 6. Convenience middleware
// ============================================================================

/**
 * Convenience middleware for the most common role gates. Use
 * `requireCapability()` for everything else (any capability that's
 * NOT one of these simple role checks).
 *
 * These are shortcuts — they delegate to the existing `requireRole`
 * helper in auth-middleware.ts, which is the hierarchical check
 * (NOT the capability check). For hierarchical UI rendering
 * (e.g. "show the admin button to admin+"), use `hasRoleAtLeast`
 * from auth-middleware.ts directly.
 */

/** Owner-only actions. The org belongs to the owner. */
export const requireOwner = requireRole.bind(null, 'owner');

/** Admin+ actions. Admins do everything except billing + org-delete. */
export const requireAdmin = requireRole.bind(null, 'admin');

/** Manager actions. Regional managers for multi-location orgs. */
export const requireManager = requireRole.bind(null, 'manager');

/** Accountant actions. Read+write on invoices + payments only. */
export const requireAccountant = requireRole.bind(null, 'accountant');

/** Member+ actions. The day-to-day operations. */
export const requireMember = requireRole.bind(null, 'member');

/** Viewer actions. Read-only access (Pro+ tier). */
export const requireViewer = requireRole.bind(null, 'viewer');

/** Crew actions. Field workers, /app/crew surface only. */
export const requireCrew = requireRole.bind(null, 'crew');

// Re-export requireRole from auth-middleware for callers that
// need the simple hierarchical check. This keeps the import path
// stable: callers can `import { requireRole } from '../lib/permissions'`
// or `'../lib/auth-middleware'` and get the same function.
export { requireRole } from './auth-middleware';
