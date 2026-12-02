# RBAC.md — Role-based access control refactor (H0)

> **Status (2026-08-15 → 2026-08-16):** **SHIPPED 2026-08-15 to `tidyhq.app` (Worker `deadbeef-0000-4000-8000-000000000001`).** 3 migrations applied (0043 expands the `members.role` CHECK to 7 values, 0044 backfills the `crew` type's role to `'crew'`, 0045 creates `permission_grants`). 9 call sites refactored from `requireRole/hasRoleAtLeast` to `requireCapability/can` (per §1.1). 33 source-read tests pass (1098/1098 total at the H0 ship; 1224/1224 at the H1 ship, +126 from H1a-g). Role chip in topbar + 41-capability matrix modal verified live. Role-change modal opens from the entity-popup's "Change role" button (owner-only, gated to `members.update_role`; hidden for self + last owner). The 7-role enum is enforced at the DB, schema, and validator layers (PATCH + invite). `app/scripts/verify-h0-rbac.cjs` is the live-verify (7/7 steps pass on `tidyhq.app`).
>
> **Companion work (2026-08-16):** H1 (login UX hardening) is SHIPPED on top of H0 — see [`DB-HARDEN.md`](./DB-HARDEN.md) §1.16. H1 uses H0's role model for the MFA tier gate (Q1.1: optional for all, required for Corporate — the org's tier is the source of truth; the user's `twoFactorEnabled` flag is the on/off state). H1 also uses H0's `requireCapability` helper for the Connected accounts card's "Disconnect" button (gated to the right role) and the Session management UI's per-row "Log out" buttons (any signed-in user can revoke their own sessions; the route handler uses `requireAuth` from H0's auth-middleware).
>
> **Earlier (2026-08-15):** PLAN, **all 5 open questions LOCKED 2026-08-15.** This is the H0 PR that ships BEFORE everything in [`DB-HARDEN.md`](./DB-HARDEN.md) (H1-H6). The role model must be locked before H1 (MFA) wires roles to feature gates, H2 (service providers) needs `requireManager`, and H3 (activity page) needs `requireActivityAccess`.
>
> **Author:** Morgan Getkin (AI-assisted; AI-assisted; direction: 2026-08-15).
> **Supersedes:** the `V2-PLAN.md` "Q4.2: per-org data isolation hardening" stub (this is the role model, not the isolation concern — those are separate PRs); the inline `requireRole(...)` calls scattered across 18 routes (replaced by a central `can()` helper + capability matrix).
> **Pairs with:** [`DB-HARDEN.md`](./DB-HARDEN.md) H1-H6 (H0 ships first; everything else depends on the role model); [`V2-M1.md`](./archive/2026-08-closed-sessions/V2-M1.md) (V2-M1 ships the contracts build-out; H0 ships after V2-M1 closes); [`archive/IA-V3.md`](./archive/IA-V3.md) §3.3 (the role-aware topnav); [`PRODUCT.md`](./PRODUCT.md) §4 (the tier model — `manager`, `accountant`, `viewer` are Pro+ features); [`DESIGN.md`](./DESIGN.md) §5 (brand tokens for the role chips + capability matrix display).
> **Brand:** Tidy / TidySuite. Not TidySuite.
> **Distribution:** INTERNAL — not for client distribution.

## 0. Context (read first)

### 0.1 What H0 is

A single-PR refactor that replaces Tidy's current 2-axis access model (`members.role` × `members.type`) with a single 7-role model + a central `can(role, capability)` helper. Every existing role gate in the codebase (18 call sites) gets rewritten to use the new model. The result is a clean capability matrix that maps roles to the actions they can perform, and that scales to future roles (e.g. `dispatcher`, `auditor`) without touching every route.

### 0.2 What H0 is NOT

- **NOT a UX redesign.** The `/app/team/roster` page gets a "Change role" dropdown (and a confirmation modal), but the page's overall structure stays the same. No new pages, no new topnav entries.
- **NOT a new tier gate.** The tier gates (Solo / Pro / Business / Corporate) are unchanged. The new roles (`manager`, `accountant`, `viewer`) are gated to Pro+ (the org needs Pro tier for these roles to be available), but the tier gates themselves are not new.
- **NOT a service provider model.** Service providers (H2 in DB-HARDEN) are a separate user type, not in the `members` table. H0 does NOT touch the service provider model.
- **NOT a permission grant UI.** The `permission_grants` table ships in H0 (the schema migration) but the UI for granting custom permissions is deferred to v3. Most orgs never need it. The table exists for the rare case where a customer asks "can my admin be blocked from deleting customers?"
- **NOT a SAML/OIDC change.** Auth providers are H1 in DB-HARDEN. H0 only changes the role model, not the login flow.

### 0.3 The 7 roles (final, locked)

| Role | Rank | Tier gate | One-liner |
|---|---|---|---|
| `owner` | 6 | All tiers | Full control. The org belongs to you. |
| `admin` | 5 | All tiers | All data + manage members + manage service providers. No billing. |
| `manager` (NEW) | 4 | Pro+ | Regional manager. All customer/bid/contract ops. View-only on members. No role changes. |
| `accountant` (NEW) | 3 | Pro+ | Read+write on invoices, payments, contracts. Read-only on customers, bids. |
| `member` | 2 | All tiers | Day-to-day ops. Create customers, bids, contracts, schedule jobs. |
| `crew` (was `member` + `type='crew'`) | 2 | All tiers | Field worker. `/app/crew` only. Clock in/out. See assigned jobs. |
| `viewer` (NEW) | 1 | Pro+ | Read-only on `/app`. For investors, board members, external auditors. |

Plus the **`service_provider`** user type from H2 (DB-HARDEN) — separate auth context, not in `members`.

### 0.4 Lock-in posture

Once the user signs off on this doc, the role model is locked. New roles discovered mid-PR go into a follow-up issue, not into H0. The v0.7.10–v0.7.12 churn in `AGENTS.md` is the cautionary tale — every lesson in that file is in force for H0.

### 0.5 Test posture

Current test count is 1060 (after V2-M1 PR4.4). H0 adds ~33 tests. Target running total: 1093.

Live verification per the v0.7.10–v0.7.12 lessons: H0 gets a `scripts/live-verify-rbac.ts` script that runs end-to-end against `tidyhq.app`. No "deploy and trust" — verify in a real browser session per the bfcache rule.

### 0.6 Brand CSS for this PR

The role chips + capability matrix display on `/app/team/roster` and `/app/settings/profile` use the locked brand system. Every UI change in H0 must use the shared tokens from `app/src/lib/page.ts` PAGE_CSS — **no hard-coded hexes**.

| Component | Shared class | Notes |
|---|---|---|
| Role chip | `.role-chip` | NEW — small pill, color-coded by role level (owner=indigo, admin=violet, manager=blue, accountant=teal, member=neutral, crew=amber, viewer=gray) |
| Capability matrix row | `.cap-matrix-row` | NEW — table row with a green check / red X per capability |
| Change role dropdown | `.role-select` | NEW — native `<select>` styled to match brand buttons |
| Confirmation modal | `.modal-shell` | existing on `/app/settings/profile` — reuse |
| Audit log entry (role change) | `.audit-log-row` | NEW — uses the existing `.event-pill` from H3 for the action type |

---

## 1. H0 — RBAC refactor

### 1.1 Current state (audit)

From `app/src/lib/auth-middleware.ts` + `app/src/db/schema.ts` + 18 call sites in `app/src/routes/`:

**The 2-axis model:**

```ts
// members.role — 3 values, hierarchical via hasRoleAtLeast()
type Role = 'owner' | 'admin' | 'member';

// members.type — 2 values, capability flag (office vs /app/crew)
type Type = 'office' | 'crew';
```

**The 18 gate call sites:**

| Route | Gate | Action |
|---|---|---|
| `crew.ts:88` | `requireRole('owner', 'admin')` + `requireTier('corporate')` | POST /api/crew/invite |
| `crew.ts:567` | `requireRole('owner', 'admin')` + `requireTier('corporate')` | POST /api/crew/force-clock-in |
| `team.ts:113` | `requireRole('owner', 'admin')` | POST /api/orgs/:id/invites |
| `team.ts:251` | `requireRole('owner', 'admin')` | GET /api/orgs/:id/invites |
| `team.ts:277` | `requireRole('owner', 'admin')` | DELETE /api/orgs/:id/invites/:id |
| `team.ts:347` | `requireRole('owner')` | PATCH /api/orgs/:id/members/:userId/role |
| `team.ts:403` | `requireRole('owner')` | DELETE /api/orgs/:id/members/:userId |
| `app.ts:1776` | `hasRoleAtLeast('admin')` | UI: show admin-only topbar items |
| `app.ts:1935` | `hasRoleAtLeast('admin')` | UI: enable "Edit" buttons on dashboard |
| `app-dashboard-api.ts:396` | `hasRoleAtLeast('admin')` | API: dashboard admin widgets |
| `app-team-roster.ts:17` | (reads role) | UI: show roster role column |
| `app-customers-building-templates.ts:27` | (reads role) | UI: show template editor |
| `building-templates.ts:42, 193` | `hasRoleAtLeast('owner')` | API: mutate building templates |
| `crew.ts:51` | (imports) | n/a — module-level import |
| `app-team-roster.ts:17` | (uses Role type) | n/a — type import |
| ... | ... | (3 more UI-level reads of `c.get('org').role` in page rendering) |

**The 7 inline-read call sites** (the ones that read `c.get('org').role` without using `hasRoleAtLeast`) are the most fragile — they work but the intent isn't documented.

### 1.2 Target state

After H0 ships, every role check in the codebase goes through one of three helpers:

```ts
// 1. Hierarchical (the existing hasRoleAtLeast, unchanged)
hasRoleAtLeast('admin')  // catches owner + admin

// 2. Capability-based (NEW — the central model)
can('customers.delete')  // returns true if the user's role grants this capability

// 3. Explicit role list (unchanged, for the rare cases where you need a specific list)
requireRole('owner', 'admin')  // only owner + admin, NOT a hierarchical check
```

The capability matrix (§1.4) is the single source of truth. Adding a new role = add a row to the matrix; no route changes needed.

### 1.3 Data model (3 migrations)

**Migration 0047 — expand the role enum:**

```sql
-- app/migrations/0047_members_role_expansion.sql

-- 1. Drop the existing CHECK constraint on members.role
-- SQLite stores CHECK constraints in the table schema; the only way
-- to drop them is to recreate the table. Use the standard
-- "rename + create new + copy + drop old" pattern.
PRAGMA foreign_keys = OFF;
BEGIN TRANSACTION;

ALTER TABLE members RENAME TO members_old;

CREATE TABLE members (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
  -- New enum: owner, admin, manager, accountant, member, crew, viewer
  role TEXT NOT NULL DEFAULT 'member' CHECK (role IN (
    'owner', 'admin', 'manager', 'accountant', 'member', 'crew', 'viewer'
  )),
  -- Keep type for now (backwards-compat with existing queries that
  -- filter on type='office' or type='crew'). Future v3 PR drops it.
  type TEXT NOT NULL DEFAULT 'office' CHECK (type IN ('office', 'crew')),
  invited_by TEXT REFERENCES user(id) ON DELETE SET NULL,
  invited_at INTEGER,
  accepted_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

INSERT INTO members (id, org_id, user_id, role, type, invited_by, invited_at, accepted_at, created_at, updated_at)
SELECT id, org_id, user_id, role, type, invited_by, invited_at, accepted_at, created_at, updated_at
FROM members_old;

DROP TABLE members_old;

-- Re-create the indexes
CREATE INDEX members_org_id_idx ON members(org_id);
CREATE INDEX members_user_id_idx ON members(user_id);
CREATE UNIQUE INDEX members_org_user_idx ON members(org_id, user_id);

COMMIT;
PRAGMA foreign_keys = ON;
```

**Migration 0048 — backfill `crew` rows to use the new `role='crew'`:**

```sql
-- app/migrations/0048_crew_role_backfill.sql

-- Every existing (role='member', type='crew') row gets role='crew'.
-- This unifies the two-axis model: crew is a role, not a type.
-- The type column is KEPT for backwards-compat with the
-- /app/crew vs /app surface split, but every role gate now uses
-- the new enum.

UPDATE members
SET role = 'crew',
    updated_at = CAST(strftime('%s', 'now') AS INTEGER) * 1000
WHERE role = 'member' AND type = 'crew';
```

**Migration 0049 — `permission_grants` table:**

```sql
-- app/migrations/0049_permission_grants.sql

-- Custom capability grants that override the role's default.
-- Sparse usage: most orgs never need this. But the table exists
-- for the rare case (e.g. "this admin shouldn't be able to delete
-- customers", "this member needs to manage service providers").
--
-- The (org_id, user_id, capability) UNIQUE constraint ensures one
-- row per (user, capability) per org. Updates replace.

CREATE TABLE permission_grants (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
  capability TEXT NOT NULL,            -- e.g. 'customers.delete'
  granted INTEGER NOT NULL,            -- 1 = grant (add), 0 = revoke (remove)
  granted_by_user_id TEXT REFERENCES user(id) ON DELETE SET NULL,
  expires_at INTEGER,                  -- epoch ms; null = permanent
  reason TEXT,                         -- why the grant was made (audit)
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE(org_id, user_id, capability)
);

CREATE INDEX permission_grants_org_user_idx ON permission_grants(org_id, user_id);
CREATE INDEX permission_grants_expires_at_idx ON permission_grants(expires_at);
```

### 1.4 The capability matrix (the single source of truth)

**This is the centerpiece of H0.** Every capability in the system maps to the roles that can perform it. The matrix is a TS constant, not a DB table — it's the build-time source of truth that the `can()` helper reads.

```ts
// app/src/lib/permissions.ts

export type Capability =
  | 'customers.read'
  | 'customers.create'
  | 'customers.update'
  | 'customers.delete'
  | 'bids.read'
  | 'bids.create'
  | 'bids.update'
  | 'bids.delete'
  | 'bids.send'
  | 'contracts.read'
  | 'contracts.create'
  | 'contracts.update'
  | 'contracts.delete'
  | 'contracts.renew'
  | 'invoices.read'
  | 'invoices.create'
  | 'invoices.update'
  | 'invoices.delete'
  | 'invoices.send'
  | 'payments.read'
  | 'payments.create'
  | 'payments.refund'
  | 'crews.read'
  | 'crews.create'
  | 'crews.update'
  | 'crews.delete'
  | 'crews.hot_swap'
  | 'crew.invite'
  | 'crew.force_clock_in'
  | 'crew.clock_in_out'                // the SP / crew action
  | 'schedules.read'
  | 'schedules.update'
  | 'service_providers.read'
  | 'service_providers.manage'         // H2: invite, deactivate, manage assignments
  | 'activity.read'                    // H3: the /app/team/activity page
  | 'activity.export'                  // H3: CSV export
  | 'members.read'
  | 'members.invite'
  | 'members.update_role'
  | 'members.remove'
  | 'billing.manage'                   // Stripe + plan changes
  | 'org.delete';

export const CAPABILITY_MATRIX: Record<Capability, ReadonlyArray<Role>> = {
  // ----- Customer data -----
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
  'crew.invite':       ['owner', 'admin', 'manager'],            // Pro+ for org tier
  'crew.force_clock_in': ['owner', 'admin', 'manager'],
  'crew.clock_in_out': ['crew', 'owner', 'admin', 'manager'],    // crew surface only
  'schedules.read':    ['owner', 'admin', 'manager', 'member', 'crew', 'viewer'],
  'schedules.update':  ['owner', 'admin', 'manager', 'member', 'crew'],

  // ----- Service providers (H2) -----
  'service_providers.read':   ['owner', 'admin', 'manager', 'member', 'viewer'],
  'service_providers.manage': ['owner', 'admin'],

  // ----- Activity log (H3) -----
  'activity.read':    ['owner', 'admin'],
  'activity.export':  ['owner', 'admin'],

  // ----- Members -----
  'members.read':     ['owner', 'admin', 'manager'],
  'members.invite':   ['owner', 'admin'],
  'members.update_role': ['owner'],
  'members.remove':   ['owner'],

  // ----- Billing + org -----
  'billing.manage':   ['owner'],
  'org.delete':       ['owner'],
};
```

### 1.5 The `can()` helper + middleware

```ts
// app/src/lib/permissions.ts (continued)

/**
 * Check if a role can perform a capability. Pure function — no DB.
 * The permission_grants table is consulted via `canWithOverrides`
 * (the async variant) for custom grants.
 */
export function can(role: Role, capability: Capability): boolean {
  return CAPABILITY_MATRIX[capability].includes(role);
}

/**
 * Async variant: also checks permission_grants for custom overrides.
 * Use this in route handlers where you've already done the org/user
 * lookup and want the full check.
 */
export async function canWithOverrides(
  env: Env,
  orgId: string,
  userId: string,
  role: Role,
  capability: Capability
): Promise<boolean> {
  // Step 1: base capability check
  if (can(role, capability)) return true;

  // Step 2: check for an explicit grant
  const grant = await getDb(env.DB)
    .select({ granted: schema.permissionGrants.granted, expiresAt: schema.permissionGrants.expiresAt })
    .from(schema.permissionGrants)
    .where(
      and(
        eq(schema.permissionGrants.orgId, orgId),
        eq(schema.permissionGrants.userId, userId),
        eq(schema.permissionGrants.capability, capability),
      )
    )
    .limit(1);

  if (grant.length === 0) return false;
  const row = grant[0]!;
  if (row.expiresAt && row.expiresAt < Date.now()) return false;  // expired
  return row.granted === 1;
}
```

**Middleware:**

```ts
// app/src/lib/permissions.ts (continued)

/**
 * Middleware: gate a route on a capability. Use AFTER requireAuth
 * (which sets user + org on context).
 *
 *   app.delete('/api/customers/:id', requireAuth, requireCapability('customers.delete'), handler)
 *
 * Returns 403 with the capability name + the user's role so the
 * client can render a useful error message.
 */
export function requireCapability(capability: Capability): MiddlewareHandler<AppContext> {
  return async (c, next) => {
    const org = c.get('org');
    const user = c.get('user');
    if (!org || !user) {
      return c.json({ error: 'unauthorized', message: 'Sign in first.' }, 401);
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

/**
 * Convenience middleware for the most common role gates.
 * Use requireCapability() for everything else.
 */
export const requireOwner    = requireCapability.bind(null, 'members.update_role');
export const requireAdmin    = requireRole.bind(null, 'admin');
export const requireManager  = requireCapability.bind(null, 'members.invite');
export const requireAccountant = requireCapability.bind(null, 'invoices.create');
export const requireMember   = requireRole.bind(null, 'member');
export const requireViewer   = requireRole.bind(null, 'viewer');
```

### 1.6 API surface changes (the 18 call sites)

Every gate in §1.1 gets rewritten. The mapping:

| Old gate | New gate | Why |
|---|---|---|
| `requireRole('owner', 'admin')` + `requireTier('corporate')` (crew invite) | `requireCapability('crew.invite')` + `requireTier('corporate')` | More specific capability. |
| `requireRole('owner', 'admin')` + `requireTier('corporate')` (force clock-in) | `requireCapability('crew.force_clock_in')` + `requireTier('corporate')` | Same. |
| `requireRole('owner', 'admin')` (invite list/create/delete) | `requireCapability('members.invite')` | More specific. |
| `requireRole('owner')` (change role) | `requireCapability('members.update_role')` | Same. |
| `requireRole('owner')` (remove member) | `requireCapability('members.remove')` | Same. |
| `hasRoleAtLeast('admin')` (topbar) | `hasRoleAtLeast('admin')` (unchanged) | The hierarchical check is right for UI rendering. |
| `hasRoleAtLeast('admin')` (dashboard edit buttons) | `hasRoleAtLeast('admin')` (unchanged) | Same. |
| `hasRoleAtLeast('admin')` (dashboard admin widgets) | `requireCapability('activity.read')` (H3-ready) | Forward-compat: when H3 ships, the same gate works. |
| `hasRoleAtLeast('owner')` (building templates) | `requireCapability('customers.update')` (templates are part of customer ops) | Capability, not role. |
| 7 inline reads of `c.get('org').role` | One of: `can(role, capability)`, `hasRoleAtLeast(...)`, or `requireCapability(...)` | Centralized. |

**New endpoints (H0 adds 4):**

```
GET    /api/orgs/:id/members/:userId/permissions  # returns the user's effective capabilities
PATCH  /api/orgs/:id/members/:userId/role         # already exists; updated to validate via the new enum
POST   /api/orgs/:id/permission-grants            # create a custom grant (owner only)
DELETE /api/orgs/:id/permission-grants/:grantId   # revoke a custom grant (owner only)
```

The `GET /api/orgs/:id/members/:userId/permissions` endpoint is the foundation for the UI in §1.7 — it returns the user's effective capabilities (base role + any overrides), which the UI uses to render the capability matrix on `/app/settings/profile`.

### 1.7 UI changes

**`/app/team/roster` (existing, updated):**

- The page uses a card-based layout (entity-cards; each card opens an entity-popup on click). The popup for a member shows their name, email, role pill, joined date, and an actions row.
- The actions row has a "Change role" button (owner-only; gated to `members.update_role`; hidden for self + last owner — the server enforces, but the client reflects the guard for clarity).
- Click "Change role" → opens a confirmation modal showing the 7 roles + a one-line description each (the 4 new roles — `manager`, `accountant`, `crew`, `viewer` — have tier-gated labels in the UI: "Manager (Pro+)", "Accountant (Pro+)", "Crew", "Viewer (Pro+)").
- Confirm → PATCH `/api/orgs/:id/members/:userId/role` with `{ role: <selected> }`
- The change is logged to `auditLog` (action: `role_changed`, metadata: `{ fromRole, toRole, byUserId }`) — audit log UI is H3.
- The new role takes effect on the user's next request (the `members` row is updated, the session middleware re-reads it on every request).
- The "Invite teammate" form (also in the actions row) exposes all 7 roles — owners can invite for any non-owner role; owner is set via the role PATCH after acceptance (intentional — promotes are separate from invites).
- **Implementation note (added 2026-08-15 during live-verify):** the original H0 plan said "each member row gets a Change role button". The live page uses a card layout, not a row layout, so the button is inside the entity-popup, not on the card. The capability matrix modal (topbar chip) is unchanged from the original plan.

**`/app/settings/profile` (existing, updated):**

- New section: "Your role" — shows the user's current role + a "View permissions" button
- Click → opens a popup with the capability matrix for their role (green check / red X per capability)
- For roles with custom grants (the `permission_grants` table), the popup shows a "Custom grants" section listing the overrides

**`/app/settings/security` (new in H1, gets a role-aware section in H0):**

- The MFA section (added in H1) shows a banner if the user's org tier is Corporate: "Your org requires MFA. [Set it up now.]"
- The role-aware parts of H1 (e.g. "admin can manage service providers") are wired here

**`/app/team/activity` (new in H3, H0 prepares the gate):**

- The page itself is H3. H0 just adds the `requireCapability('activity.read')` middleware so the page is gated correctly when it ships.

### 1.8 Tests

- 12 source-read tests:
  - The new role enum is in the schema
  - The `can()` helper has the 41 capabilities mapped
  - The `requireCapability` middleware is used in all 18 call sites
  - The 4 new endpoints exist
  - The `permissionGrants` table is in the schema
- 4 schema-read tests:
  - Migration 0047 expands the enum to 7 roles
  - Migration 0048 backfills `crew` rows correctly
  - Migration 0049 creates the `permission_grants` table with the UNIQUE constraint
  - All 3 migrations are in the journal
- 8 route smoke tests:
  - `requireCapability('customers.delete')` allows owner, admin, manager
  - `requireCapability('customers.delete')` blocks member, accountant, viewer, crew
  - `requireCapability('invoices.create')` allows owner, admin, accountant
  - `requireCapability('invoices.create')` blocks manager, member, viewer, crew
  - `requireCapability('crew.invite')` + `requireTier('corporate')` blocks the whole chain when tier is wrong
  - `requireCapability('members.update_role')` blocks all non-owner roles
  - `requireCapability('activity.read')` blocks member, accountant, viewer, crew, manager
  - `requireCapability('crew.clock_in_out')` allows crew + owner + admin + manager
- 5 end-to-end tests in Playwright:
  - Owner promotes member to manager, the member's UI changes (can see /app/team/roster, can edit customers, can't invite members)
  - Owner demotes admin to member, the admin loses access to /app/team/roster edit buttons
  - Accountant signs in, can create an invoice, can't edit a bid
  - Viewer signs in, can navigate but all write actions show as disabled
  - Crew signs in, lands on /app/crew, can't navigate to /app
- 4 security tests:
  - A `member` can't promote themselves to `admin` via direct API call
  - A `crew` user can't access `/app/*` even with their session cookie
  - An `accountant` can't see bid line items (the API returns 403)
  - A `viewer` can't write anything (all write endpoints return 403)
- ~33 total new tests; running total: 1093

### 1.9 Open questions for H0 (LOCKED 2026-08-15)

| # | Question | Default | Locked by |
|---|---|---|---|
| Q0.1 | `accountant` role ship in H0, or v2.5 follow-up? | **LOCKED 2026-08-15: Ship in H0.** The role is part of the premium tier story; deferring it means the marketing copy has to be revised. The effort is minimal (a row in the matrix + a few capability entries). | User |
| Q0.2 | `permission_grants` table in H0, or v3 follow-up? | **LOCKED 2026-08-15: Ship the table in H0 (the schema migration), defer the UI to v3.** Most orgs never need it, but the table is cheap. The UI for managing grants is the expensive part. | User |
| Q0.3 | Keep `type` column, or drop in H0? | **LOCKED 2026-08-15: Keep it.** Drop in a future v3 PR (small, low-risk). H0 keeps the column for backwards compat. | User |
| Q0.4 | 1 PR with all 3 migrations, or 3 separate? | **LOCKED 2026-08-15: 1 PR, all 3 migrations applied together.** Interdependent (0048 assumes 0047). Atomic deploy. | User |
| Q0.5 | `viewer` see their own activity in `/app/team/activity`? | **LOCKED 2026-08-15: No activity.** Activity page is admin+owner only (Q3.1 in DB-HARDEN). Viewer sees their own login history via `/app/settings/profile`. | User |

---

## 2. Migration plan

### 2.1 The order

H0 ships as a single PR with 3 migrations (0047 + 0048 + 0049) applied in sequence. The deploy is atomic — all 3 migrations run before the new code reads from the new schema. The PR does NOT need a feature flag because:
- The role enum expansion is backward-compatible (existing `member` rows still work)
- The `crew` backfill is a no-op for behavior (the old `(role='member', type='crew')` rows now have `role='crew'`, but the `/app/crew` rendering still checks `type='crew'` for now)
- The `permission_grants` table is new and unused until v3

### 2.2 The deploy

```
1. Apply migration 0047 (drop old CHECK, recreate table with new enum, copy data, recreate indexes)
2. Apply migration 0048 (backfill (role='member', type='crew') → role='crew')
3. Apply migration 0049 (create permission_grants table + indexes)
4. Deploy the new Worker (with the new role enum, capability matrix, 18 updated call sites)
5. Live-verify on tidyhq.app
```

The deploy script (`scripts/live-verify-rbac.ts`) walks through 5 scenarios:
- A `member` signs in, sees no admin UI
- An `admin` signs in, sees the admin UI
- An `admin` promotes a `member` to `manager` via the UI, the manager's next request shows the new permissions
- A `crew` user signs in, lands on `/app/crew`
- A `viewer` (test user created via SQL for the verification) signs in, all write buttons are disabled

### 2.3 The rollback

If H0 ships and breaks something, the rollback is:
- Revert the deploy (the new Worker is replaced with the previous version)
- The 3 migrations stay (SQLite doesn't have a clean "down" migration; we'd write a new migration to reverse the changes)
- A `0050_rbac_rollback.sql` migration would:
  - Re-add the old CHECK constraint
  - Move `role='crew'` rows back to `role='member'` + `type='crew'`
  - Drop the `permission_grants` table
  - Drop the new indexes

The rollback migration is committed in the same PR but NOT applied unless the deploy fails. This is the "expand + contract" pattern: H0 expands the enum (forward-compatible); a future rollback would contract it (the rollback migration is staged but unused).

### 2.4 Backward compat

The H0 PR is **backward-compatible** with existing clients:
- Existing API consumers that POST `{ role: 'admin' }` to `/api/orgs/:id/members/:userId/role` still work (the new validation accepts all 7 values; the old 3 still work)
- The topnav UI shows the same 4 subtabs (no new entries; the new roles are just options in the role-change dropdown)
- The `hasRoleAtLeast` check is unchanged; the new `can()` helper is additive

The H0 PR is **NOT backward-compatible** with the schema in one narrow case: a v0.7.x client (Hypothetical) that reads `members.type` and assumes the value is one of `'office' | 'crew'`. There is no such client today (the only `type` reads are in `/app/crew` page rendering, which is server-rendered). The change is safe.

---

## 3. The capability matrix (long form)

The §1.4 matrix is the build-time source of truth. This section is the rationale for each row — why each capability is assigned to each role. Use this when reviewing a PR that touches the matrix.

### 3.1 Customer data (`customers.*`)

| Capability | Roles | Why |
|---|---|---|
| `customers.read` | owner, admin, manager, accountant, member, viewer | Everyone in the org can see customers. Viewer reads only. |
| `customers.create` | owner, admin, manager, member | Day-to-day ops. No accountant (they're for billing). No viewer. |
| `customers.update` | owner, admin, manager, member | Same as create. |
| `customers.delete` | owner, admin, manager | Destructive; members shouldn't be able to delete. |

### 3.2 Bids (`bids.*`)

| Capability | Roles | Why |
|---|---|---|
| `bids.read` | owner, admin, manager, accountant, member, viewer | Same as customers. |
| `bids.create` | owner, admin, manager, member | Day-to-day ops. |
| `bids.update` | owner, admin, manager, member | Same. |
| `bids.delete` | owner, admin, manager | Destructive. |
| `bids.send` | owner, admin, manager, member | Anyone who can create a bid can send it. (Future: gate sending to manager+ for compliance.) |

### 3.3 Contracts (`contracts.*`)

| Capability | Roles | Why |
|---|---|---|
| `contracts.read` | owner, admin, manager, accountant, member, viewer | Everyone. |
| `contracts.create` | owner, admin, manager, member | Day-to-day ops. |
| `contracts.update` | owner, admin, manager, member | Same. |
| `contracts.delete` | owner, admin, manager | Destructive. |
| `contracts.renew` | owner, admin, manager | Renewals are a management action. |

### 3.4 Invoices + payments (`invoices.*`, `payments.*`)

| Capability | Roles | Why |
|---|---|---|
| `invoices.read` | owner, admin, manager, accountant, member, viewer | Everyone. |
| `invoices.create` | owner, admin, accountant | The accountant role is for billing. Managers and members don't write invoices. |
| `invoices.update` | owner, admin, accountant | Same. |
| `invoices.delete` | owner, admin, accountant | Destructive. |
| `invoices.send` | owner, admin, accountant | Same as create. |
| `payments.read` | owner, admin, manager, accountant, viewer | Manager can see payments for forecasting. Member + crew can't (not their job). |
| `payments.create` | owner, admin, accountant | Same as invoices. |
| `payments.refund` | owner, admin, accountant | Destructive financial action. |

### 3.5 Crews + scheduling (`crews.*`, `crew.*`, `schedules.*`)

| Capability | Roles | Why |
|---|---|---|
| `crews.read` | owner, admin, manager, member, viewer | Everyone. |
| `crews.create` | owner, admin, manager | Management action. |
| `crews.update` | owner, admin, manager | Same. |
| `crews.delete` | owner, admin, manager | Destructive. |
| `crews.hot_swap` | owner, admin, manager | Mid-day reassignment; needs authority. |
| `crew.invite` | owner, admin, manager | New crew members need vetting. |
| `crew.force_clock_in` | owner, admin, manager | If a crew member forgot to clock in, the manager can force it. |
| `crew.clock_in_out` | crew, owner, admin, manager | The crew's own action. Managers can also do it (for QA). |
| `schedules.read` | owner, admin, manager, member, crew, viewer | Everyone. |
| `schedules.update` | owner, admin, manager, member, crew | The crew updates their own schedule. |

### 3.6 Service providers (H2, `service_providers.*`)

| Capability | Roles | Why |
|---|---|---|
| `service_providers.read` | owner, admin, manager, member, viewer | Everyone. |
| `service_providers.manage` | owner, admin | Only admins+ can invite/deactivate SPs. |

### 3.7 Activity log (H3, `activity.*`)

| Capability | Roles | Why |
|---|---|---|
| `activity.read` | owner, admin | The activity log is admin+ only (Q3.1 in DB-HARDEN). |
| `activity.export` | owner, admin | Same. |

### 3.8 Members (`members.*`)

| Capability | Roles | Why |
|---|---|---|
| `members.read` | owner, admin, manager | Managers need to see who works at the org (for their region). |
| `members.invite` | owner, admin | Only admins+ can invite. |
| `members.update_role` | owner | Only the owner can promote/demote. |
| `members.remove` | owner | Same. |

### 3.9 Billing + org (`billing.*`, `org.*`)

| Capability | Roles | Why |
|---|---|---|
| `billing.manage` | owner | Billing is owner-only. |
| `org.delete` | owner | Destructive org action. |

---

## 4. Appendices

### 4.1 Why rank 4 for `manager` (not rank 3)?

The 7-role model uses ranks for `hasRoleAtLeast()`. Rank 4 puts `manager` between `admin` (5) and `accountant` (3). This matters for the UI:
- A `manager` should be able to do everything an `accountant` can do PLUS more
- A `manager` should NOT be able to do admin actions (invite members, manage SPs)
- A `manager` SHOULD be able to do member actions (create customers, bids, contracts)

If `manager` were rank 3 (same as `accountant`), then `hasRoleAtLeast('manager')` would catch `accountant` and `viewer` too — which is wrong. The rank-4 placement ensures `hasRoleAtLeast('manager')` catches only the management-tier roles.

### 4.2 Why drop the `type` column in a future v3 PR (not H0)?

The `type` column is redundant after H0: every `(role='member', type='crew')` row becomes `role='crew'`, and the `/app/crew` rendering could just check `role='crew'` instead of `type='crew'`. BUT:
- The rendering change is a separate UI PR (modify every `/app/crew` page + the topnav that decides "is this a crew user?")
- Keeping the `type` column is safe (it's just a denormalized copy of the role check)
- Dropping it in H0 would expand the PR scope and risk a render regression

The future v3 PR is: drop the `type` column, simplify the rendering, remove the redundant index. Small PR, low risk.

### 4.3 The `permission_grants` table rationale

Most RBAC systems don't need a `permission_grants` table — the role-based matrix is enough. But edge cases exist:
- "This admin shouldn't be able to delete customers" (compliance requirement)
- "This member needs to manage service providers for one specific account" (temporary delegation)
- "My intern needs to view bids but not customer data" (narrow access)

The `permission_grants` table is the escape hatch. The schema ships in H0 (cheap), the UI defers to v3 (expensive). The user can always set a custom grant via direct SQL until v3 ships the UI.

### 4.4 The migration pattern (rename + recreate)

SQLite doesn't support `ALTER TABLE ... DROP CONSTRAINT`. The only way to change a CHECK constraint is to:
1. Rename the old table
2. Create the new table with the new constraint
3. Copy the data
4. Drop the old table
5. Recreate the indexes

This is the standard SQLite pattern. The downside: it requires `PRAGMA foreign_keys = OFF` because the rename breaks foreign key references temporarily. The PR's migration has been written to handle this safely (the recreation happens inside a transaction).

The alternative — using Drizzle's `migration: { safeAlter: true }` option — doesn't help here because Drizzle still uses `ALTER TABLE` under the hood, and SQLite's `ALTER TABLE` can't change CHECK constraints.

### 4.5 Why no `dispatcher` role (yet)?

A real B2B SaaS at scale might want a `dispatcher` role — the person who runs the dispatch board all day, assigns jobs to crews, but doesn't touch customers or bids. The current model folds this into `manager` (the manager is the dispatcher for their region).

If a customer asks for a dedicated `dispatcher` role, it's a 1-row addition to the matrix + a small capability assignment. Defer until customer demand.

---

## 5. Sign-off

This doc is the scope for H0. Once the user signs off, the 5 open questions in §1.9 need defaults locked, then H0 ships as the first PR in the DB-HARDEN milestone (before H1-H6). The v0.7.10–v0.7.12 churn in `AGENTS.md` is the cautionary tale — every lesson in that file is in force for H0.

The capability matrix in §1.4 is the single source of truth for who can do what. Any PR that needs to change a role's access adds a row to the matrix (or changes an existing row). The 18 inline call sites in §1.1 are the last time we'll ever need to touch each one individually.

---

## 6. The customer role (third external user type)

> **Added 2026-08-15.** The customer is a new auth context, parallel to the `service_provider` (H2 in [`DB-HARDEN.md`](./DB-HARDEN.md)). This section captures the auth model. The UI side is in [`CUSTOMER-PORTAL.md`](./CUSTOMER-PORTAL.md) Phase 3. The data model + middleware + helpers ship in **H7** (new PR, added to DB-HARDEN.md after [`TIER-AUDIT.md`](./TIER-AUDIT.md) is locked).

### 6.1 Why customers are not a `members.role`

A customer is **not** a member of the operator's org. They are an **external user** with scoped access to their own service data. The `members` table is for org-internal users (owner/admin/manager/accountant/member/crew/viewer). The customer has:

- A different auth flow (magic link + optional password, not better-auth email+password)
- A different cookie (`tidy_customer_session`, not `tidy_session`)
- A different middleware (`requireCustomer`, not `requireRole` / `requireCapability`)
- A different data scope (their own `customerId`, not the org's `orgId`)
- A different audit log (`customer_portal_audit_log`, not `usageEvents` / `auditLog`)
- A different UI chrome (`/portal/*`, not `/app/*`)

Folding the customer into the `members` table would break all of this. The customer is a parallel user type, just like the service provider.

### 6.2 The 3 external user types (parallels)

| Type | In `members`? | Auth | Cookie | Middleware | Data scope | Auth doc |
|---|---|---|---|---|---|---|
| `member` (org user) | YES | better-auth session | `tidy_session` | `requireAuth` + `requireCapability` | Full org data (scoped by role) | This doc §1 |
| `service_provider` (H2) | NO | Password + session | `tidy_sp_session` | `requireServiceProvider` | Assigned jobs (`service_provider_assignments`) | [`DB-HARDEN.md`](./DB-HARDEN.md) H2 |
| **`customer` (H7, NEW)** | **NO** | **Magic link + password** | **`tidy_customer_session`** | **`requireCustomer`** | **Their own `customerId` (bids, invoices, messages, service schedule)** | **This doc §6 + [`CUSTOMER-PORTAL.md`](./CUSTOMER-PORTAL.md) Phase 3** |

### 6.3 The customer auth flow

1. Operator creates a `customers` row (existing flow at `/app/customers/new`).
2. Operator (or system, on creation) sends a "Set up your portal access" email with a magic link to `/portal/onboard?token=...`.
3. Customer clicks, confirms name + sets password (12+ chars, complexity rules, captcha — reuses the H1 surface).
4. Customer is redirected to `/portal/dashboard`.
5. Subsequent logins: `/portal/login` (email) → magic link OR password → session cookie set → `/portal/dashboard`.

### 6.4 The customer data scope (implicit, not in the `can()` matrix)

The customer's capabilities are **implicit in the data model**, not in the `can()` matrix. Every portal query scopes to `customerId`:

| Customer capability | What they can do | Implementation |
|---|---|---|
| View own customer record | Read their own row from `customers` | `queryForCustomer(env, customerId).where(eq(customers.id, customerId))` |
| View own bids | Read bids addressed to them (via share token) | Joins via `bidShareTokens` |
| Sign own bids | Write to `bidSignatures` (Phase 2 of CUSTOMER-PORTAL.md) | Native e-sign flow |
| View own invoices | Read invoices where `customerId = customerId` | `queryForCustomer(env, customerId).from(invoices)` |
| Pay own invoices | Stripe Payment Link redirect | The pay button hits a pre-generated Stripe link |
| View own service schedule | Read `scheduleEntries` where `customerId = customerId` | `queryForCustomer(env, customerId).from(scheduleEntries)` |
| Send/receive messages | Write to `customerMessages` where `customerId = customerId` | Thread-based |
| Cannot see other customers | Blocked at query level | The data model enforces it |

The customer has **exactly one role** ("customer") with no capability matrix. The data model is the capability list.

### 6.5 Why this matters for H0

H0 (RBAC refactor) does **not** touch the customer role. The customer is a separate auth context, parallel to the service provider, and ships in H7. H0's role model (the 7 roles + capability matrix) is for the org-internal user types only.

The only H0 consideration: when the `permissions` table (migration 0049) is created, the table is scoped to `org_id` (org-internal) — it does NOT apply to the customer. The customer's scope is enforced by the data model, not by `permission_grants`.

### 6.6 The H7 PR (customer role + portal auth)

**New PR, added to [`DB-HARDEN.md`](./DB-HARDEN.md) §7 PR table after [`TIER-AUDIT.md`](./TIER-AUDIT.md) is locked.**

- **Scope:** ~3-5 days
- **Tables:** `customer_portal_sessions`, `customer_messages`, `customer_portal_audit_log` + 1 line ALTER on `customers` (`portalAccessEnabled`)
- **Middleware:** `requireCustomer` (parallel to `requireServiceProvider`)
- **Helper:** `queryForCustomer(env, customerId)` (parallel to `queryByOrg` from H4)
- **Tier gate:** Corporate-only initially; Business+ after [`TIER-AUDIT.md`](./TIER-AUDIT.md) §3.4 fix (Customer Portal Lite on Business)
- **Dependencies:** None. Ships in parallel with H1.
- **Cross-ref:** The UI side is [`CUSTOMER-PORTAL.md`](./CUSTOMER-PORTAL.md) Phase 3 (which already exists). H7 ships the auth model that Phase 3 needs.
